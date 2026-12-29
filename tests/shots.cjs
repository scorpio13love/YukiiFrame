/** Extract full-resolution PNGs from a real local H.264 movie, without inference. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

const W=352,H=198;
async function fixture(){
  const ffmpeg=process.env.YUKII_FFMPEG;
  assert(ffmpeg&&path.isAbsolute(ffmpeg),'Set YUKII_FFMPEG to the absolute FFmpeg executable');
  const directory=await mkdtemp(path.join(tmpdir(),'yukii-shots-'));
  const file=path.join(directory,'colors.mp4');
  try{
    const streams=['red','lime','blue'].flatMap(color=>[
      '-f','lavfi','-i','color=c='+color+':s='+W+'x'+H+':r=24:d=1'
    ]);
    execFileSync(ffmpeg,['-nostdin','-v','error',...streams,
      '-filter_complex','[0:v][1:v][2:v]concat=n=3:v=1:a=0[film]','-map','[film]',
      '-an','-c:v','libx264','-threads','1','-g','24','-bf','0','-pix_fmt','yuv420p',
      '-movflags','+faststart',file],{timeout:30000,windowsHide:true});
    return {name:'三色测试.mp4',mimeType:'video/mp4',buffer:await readFile(file)};
  }finally{
    await rm(file,{force:true});
    await rmdir(directory);
  }
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert(baseURL&&new URL(baseURL).port!=='7821','Use an isolated test server via tools/test_browser.py');
  const movie=await fixture();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1680,height:1040},serviceWorkers:'block'});
  const errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/jobs**',route=>{
    if(route.request().method()==='GET')return route.continue();
    errors.push('Frame controls unexpectedly submitted a model job');
    return route.abort();
  });

  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const key=new URL(page.url()).searchParams.get('project');
    assert.match(key,/^[a-f0-9]{32}$/);
    const result=await page.request.get('/api/projects/'+key);
    assert.equal(result.status(),200);
    return (await result.json()).document;
  }
  function branch(doc){
    const group=doc.groups.at(-1);
    assert.equal(group.ids.length,3);
    const members=doc.nodes.filter(n=>group.ids.includes(n.id));
    assert.equal(members.length,3);
    const still=members.find(n=>n.type==='asset');
    const gen=members.find(n=>n.type==='gen'&&n.video);
    const result=members.find(n=>n.type==='result');
    assert(still&&gen&&result,'The group must contain the starting frame, video generator and result');
    assert.equal(gen.versions.length,0);
    assert(doc.edges.some(e=>e.from===still.id&&e.to===gen.id&&e.port==='image'));
    assert(doc.edges.some(e=>e.from===gen.id&&e.to===result.id&&e.port==='result'));
    assert.deepEqual(doc.pending,{});
    return still;
  }
  async function checkFrame(node,origin,seconds,channel){
    assert.equal(node.asset.kind,'image');
    assert.equal(node.frameSource.assetId,origin.asset.id);
    assert(Math.abs(node.frameSource.time-seconds)<.01,'Unexpected source time '+node.frameSource.time);
    const png=await page.evaluate(async url=>{
      const response=await fetch(url);
      const data=await response.blob();
      const image=await createImageBitmap(data);
      const canvas=document.createElement('canvas');
      canvas.width=image.width;
      canvas.height=image.height;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      image.close();
      const pixels=[[2,2],[canvas.width/2,canvas.height/2],[canvas.width-3,canvas.height-3]]
        .map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data));
      return {type:data.type,width:canvas.width,height:canvas.height,pixels};
    },node.asset.url);
    assert.equal(png.type,'image/png');
    assert.deepEqual([png.width,png.height],[W,H]);
    for(const rgba of png.pixels){
      assert(rgba[channel]>225&&rgba[3]===255,'Incorrect dominant channel '+rgba);
      assert(rgba.slice(0,3).every((v,i)=>i===channel||v<25),'Unexpected colors '+rgba);
    }
  }
  async function undoTo(previous){
    await page.click('#undo');
    const restored=await save();
    for(const key of ['nodes','assets','edges','groups','timeline']){
      assert.deepEqual(restored[key],previous[key],'One undo should restore '+key);
    }
    await page.click('#fit');
  }
  async function edit(label,value){
    const field=page.getByLabel(label,{exact:true});
    await field.fill(value);
    await field.press('Tab');
    assert.equal(Number(await field.inputValue()),Number(value));
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByText('空白项目',{exact:true}).click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','取帧与续拍 '+Date.now());
    await page.setInputFiles('#file',movie);
    await page.waitForFunction(()=>{
      const video=document.querySelector('.reference video');
      return video?.readyState>=1&&Math.abs(video.duration-3)<.01;
    });
    const base=await save();
    assert.equal(base.nodes.length,1);
    const original=base.nodes[0];
    assert.equal(original.asset.kind,'video');
    const source=page.locator('.reference:has(video)');

    // The canvas controls use the original video, independent of any edit.
    await source.locator('video').evaluate(el=>{el.currentTime=2.5;});
    await page.waitForFunction(()=>{
      const video=document.querySelector('.reference video');
      return !video.seeking&&video.readyState>=2&&Math.abs(video.currentTime-2.5)<.01;
    });
    await source.locator('.media-tools .capture').click();
    await page.waitForSelector('.reference img');
    await checkFrame((await save()).nodes.at(-1),original,2.5,2);
    await undoTo(base);
    await source.locator('.media-tools .continue').click();
    await page.waitForSelector('.frame');
    await checkFrame(branch(await save()),original,2.999,2);
    await undoTo(base);

    // A trimmed, portrait-framed clip must still yield uncropped source PNGs.
    await source.locator('.toCut').click();
    await page.locator('.tl-visual .tl-clip').click();
    await edit('时长 (秒)','1.5');
    await edit('入点 (秒)','0.5');
    await page.getByLabel('播放速度').selectOption('0.5');
    assert.equal(await page.getByLabel('时长 (秒)').inputValue(),'3');
    await page.locator('.tl-size').selectOption({label:'720 × 1280'});
    await page.locator('.tl-fit').selectOption('cover');
    await page.click('[data-action=first]');
    await page.click('[data-action=capture]');
    await page.waitForSelector('.reference img');
    const captured=await save();
    assert.equal(captured.nodes.length,2);
    assert.equal(captured.timeline.clips[0].fit,'cover');
    assert.equal(captured.timeline.clips[0].speed,.5);
    assert.equal(captured.timeline.clips[0].duration,3);
    assert.equal(captured.timeline.width,720);
    await checkFrame(captured.nodes.at(-1),original,.5,0);

    // End = 2s is a cut to blue. The last included frame is still green.
    await page.click('[data-action=continue]');
    await page.waitForSelector('.frame');
    const extended=await save();
    assert.equal(extended.nodes.length,5);
    assert.deepEqual(extended.timeline,captured.timeline);
    assert.deepEqual(extended.nodes[0],original);
    await checkFrame(branch(extended),original,1.999,1);
    await undoTo(captured);
    await page.click('#redo');
    await page.waitForSelector('.frame');
    const redone=await save();
    assert.deepEqual(redone.nodes,extended.nodes);
    await page.reload({waitUntil:'networkidle'});
    await page.waitForSelector('.frame');
    const reopened=await save();
    for(const key of ['nodes','assets','edges','groups','timeline']){
      assert.deepEqual(reopened[key],extended[key],'Reload must preserve '+key);
    }
    await checkFrame(branch(reopened),original,1.999,1);
    // Speed changes presentation time only. Restore a fast edit and check
    // that the same source interval still ends on the green frame.
    if(!await page.locator('#timeline').isVisible())await page.click('#cut');
    await page.locator('.tl-visual .tl-clip').first().click();
    await page.getByLabel('播放速度').selectOption('2');
    const fast=await save();
    assert.equal(fast.timeline.clips[0].duration,.75);
    await page.click('[data-action=continue]');
    await page.waitForFunction(()=>document.querySelectorAll('.frame').length===2);
    await checkFrame(branch(await save()),original,1.999,1);
    await undoTo(fast);
    await undoTo(reopened);
    // Batch a real H.264 source with a captured PNG in reverse canvas order.
    const photo=reopened.nodes[1], asset=page.locator('[id="'+photo.id+'"]');
    await page.click('#fit');
    await asset.locator('h2').click({position:{x:22,y:15}});
    await source.locator('h2').click({modifiers:['Shift'],position:{x:22,y:15}});
    assert.equal(await asset.getAttribute('data-cut-order'),'1');
    assert.equal(await source.getAttribute('data-cut-order'),'2');
    await page.click('#selection .batch-cut');
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='3');
    const batched=await save();
    assert.deepEqual(batched.timeline.clips.slice(-2).map(c=>[c.kind,c.duration,c.originNodeId,c.url]),
      [['image',3,photo.id,photo.asset.url],['video',3,original.id,original.asset.url]]);
    await undoTo(reopened);
    await page.click('#redo');
    assert.deepEqual((await save()).timeline,batched.timeline);
    await undoTo(reopened);

    // The library has an independent selection order and no live node link.
    await page.click('#assets');
    await page.click('.lib-multi');
    const pick=entry=>page.locator('.lib-select[data-url="'+entry.asset.url+'"]');
    await pick(original).click();
    await pick(photo).click();
    await page.click('.lib-insert');
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='3');
    const libraryBatch=await save();
    assert.deepEqual(libraryBatch.timeline.clips.slice(-2).map(c=>[c.kind,c.duration,c.url]),
      [['video',3,original.asset.url],['image',3,photo.asset.url]]);
    await undoTo(reopened);
    const generator=page.locator('.gen').last();
    const fit=generator.getByLabel('首帧取景');
    const thumb=generator.locator('[data-ui=sourceImage]');
    assert.equal(await fit.inputValue(),'cover');
    assert.equal(await thumb.evaluate(img=>getComputedStyle(img).objectFit),'cover');
    await fit.selectOption('contain');
    assert.equal(await thumb.evaluate(img=>getComputedStyle(img).objectFit),'contain');
    await thumb.click();
    const light=page.locator('#light[open]');
    await light.locator('.svd-back').waitFor();
    const area=await light.boundingBox();
    assert.ok(Math.abs(area.width/area.height-16/9)<.01);
    await page.keyboard.press('Escape');
    await page.click('#undo');
    assert.equal(await fit.inputValue(),'cover');
    assert.equal(await generator.locator('.svd-back').count(),0);
    await page.click('#redo');
    assert.equal(await fit.inputValue(),'contain');
    assert.equal(await generator.locator('[data-ui=fps]').inputValue(),'7');
    await generator.locator('[data-ui=fps]').selectOption('4');
    assert.match(await page.locator('.result [data-ui=meta]').last().innerText(),/4 fps · 3.5 秒/);
    await generator.locator('[data-ui=motion_bucket_id]').press('End');
    await generator.locator('[data-ui=noise_aug_strength]').press('Home');
    await save();
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await generator.locator('[data-ui=fps]').inputValue(),'4');
    assert.equal(await fit.inputValue(),'contain');
    await page.locator('.reference img').last().click();
    await light.waitFor();
    assert.equal(await light.locator('.svd-back').count(),0,'Plain image previews cannot inherit the framing effect');
    await page.keyboard.press('Escape');
    assert.equal(await generator.locator('[data-ui=motion_bucket_id]').inputValue(),'255');
    assert.equal(await generator.locator('[data-ui=noise_aug_strength]').inputValue(),'0');
    assert.deepEqual(errors,[]);
    console.log('Real H.264 frame extraction, continuation, batch edits, motion settings, undo and reload OK');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
