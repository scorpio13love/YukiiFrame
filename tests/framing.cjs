/** SVD first-frame editor, preview and project ZIP. No models or jobs required. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {readFile}=require('node:fs/promises');
const {chromium}=require('playwright');

const landscape='1024x576',portrait='576x1024',square='768x768';
const formats=[landscape,portrait,square];
const crop={zoom:1.5,x:1,y:.6};
const desktop={width:1580,height:1000};
async function panorama(page){
  const png=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=960;canvas.height=180;
    const ctx=canvas.getContext('2d');
    for(const [i,color] of ['red','lime','blue'].entries()){
      ctx.fillStyle=color;
      ctx.fillRect(i*320,0,320,180);
    }
    return canvas.toDataURL().split(',')[1];
  });
  return {name:'三色全景.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')};
}
// Read the composited screenshot, not the source image or its CSS transform.
async function color(page,locator,channel,x=.5,y=.5,level=255){
  const shot=await locator.screenshot({animations:'disabled'});
  const rgb=await page.evaluate(async ([png,x,y])=>{
    const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.drawImage(bitmap,Math.floor(bitmap.width*x),Math.floor(bitmap.height*y),1,1,0,0,1,1);
    bitmap.close();
    return [...ctx.getImageData(0,0,1,1).data].slice(0,3);
  },[shot.toString('base64'),x,y]);
  assert.ok(rgb.every((v,i)=>i===channel?Math.abs(v-level)<35:v<35),
    locator+' expected channel '+channel+' at '+level+' got '+rgb);
}
async function drag(page,from,toX){
  await page.mouse.move(from.x+from.width/2,from.y+from.height/2);
  await page.mouse.down();
  await page.mouse.move(toX,from.y+from.height/2,{steps:8});
  await page.mouse.up();
}

// A separate project with a pre-existing take. The editable generator has
// since changed to square/contain, but the take still owns its portrait crop.
async function initialVideoEdit(page,save){
  async function upload({name,mimeType,buffer}){
    const reply=await page.request.post('/api/assets',{data:buffer,
      headers:{'Content-Type':mimeType,'X-File-Name':encodeURIComponent(name)}});
    assert.equal(reply.status(),200);
    return reply.json();
  }
  const image=await upload(await panorama(page));
  const video=await upload({name:'portrait.mp4',mimeType:'video/mp4',
    buffer:execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error','-f','lavfi',
      '-i','color=blue:s=576x1024:r=7:d=2','-c:v','libx264','-threads','1','-bf','0',
      '-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    {timeout:20000,windowsHide:true})});
  const take={...video,params:{url:image.url,video_size:portrait,image_crop:crop,seed:42,steps:25}};
  const doc={schema:2,timeline:null,groups:[],assets:[image,video],nodes:[
    {id:'stillShot',type:'asset',x:0,y:0,asset:image},
    {id:'movieGen',type:'gen',x:370,y:0,video:true,model:'',size:'512x512',steps:25,seed:42,
      strength:.65,video_size:square,image_fit:'contain',versions:[take]},
    {id:'movieShot',type:'result',x:800,y:0,pinned:take.id},
  ],edges:[
    {id:'sourceEdge',from:'stillShot',to:'movieGen',port:'image'},
    {id:'takeEdge',from:'movieGen',to:'movieShot',port:'result'},
  ]};
  async function openExisting(title,source){
    const created=await page.request.post('/api/projects',{data:{title,document:source}});
    assert.equal(created.status(),201,await created.text());
    const {id}=await created.json();
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    await page.waitForFunction(()=>document.querySelector('#movieShot video')?.videoHeight===1024);
    assert.equal(await page.inputValue('#movieGen [data-ui=video_size]'),square);
  }
  const size=page.locator('.tl-size');
  async function undo(){
    await page.click('#undo');
    assert.equal((await save()).document.timeline,null,'one undo should restore the untouched edit');
    assert.equal(await size.inputValue(),'1280 × 720');
  }
  async function batch(){
    await page.click('#stillShot h2');
    await page.click('#movieShot h2',{modifiers:['Shift']});
    await page.click('#selection .batch-cut');
    await page.waitForFunction(()=>document.querySelectorAll('.tl-visual .tl-clip').length===2);
    const {timeline}=(await save()).document;
    assert.deepEqual(timeline.clips.map(c=>c.url),[image.url,video.url]);
    assert.equal(timeline.clips[1].camera,undefined,'never reapply the first-frame crop to the video');
    return timeline;
  }
  await openExisting('首次入轨 · 已有竖屏版本',doc);
  await page.click('#movieShot .toCut');
  await page.waitForSelector('.tl-visual .tl-clip');
  const single=(await save()).document.timeline;
  assert.equal(await size.inputValue(),'720 × 1280');
  assert.deepEqual([single.width,single.height],[720,1280]);
  assert.equal(single.clips[0].url,video.url);
  assert.equal(single.clips[0].camera,undefined);
  await undo();
  const matched=await batch();
  assert.deepEqual([matched.width,matched.height],[720,1280]);
  assert.equal(matched.clips[0].fit,'cover');
  assert.deepEqual(matched.clips[0].camera,[{t:0,...crop}]);
  await undo();
  await size.selectOption('1920 × 1080');
  const manual=await batch();
  assert.deepEqual([manual.width,manual.height],[1920,1080]);
  assert.equal(manual.clips[0].camera,undefined);
  assert.equal(manual.clips[0].fit??'contain','contain');

  // The saved take used SVD's full-image mode, while the generator has
  // since switched to a crop. Only the matching introductory still needs
  // a blurred backdrop; the generated video already includes its own.
  const full=structuredClone(doc), gen=full.nodes.find(n=>n.video);
  delete gen.image_fit;
  gen.image_crop=crop;
  delete gen.versions[0].params.image_crop;
  gen.versions[0].params.image_fit='contain';
  await openExisting('首次入轨 · 完整画面',full);
  const padded=await batch();
  assert.deepEqual([padded.width,padded.height],[720,1280]);
  assert.equal(padded.clips[0].fit,'blur');
  assert.equal(padded.clips[0].camera,undefined);
  assert.equal(padded.clips[1].fit??'contain','contain');
  const clips=page.locator('.tl-visual .tl-clip'),fit=page.locator('.tl-fit');
  const background=page.locator('.tl-screen .tl-blur:visible');
  async function checkBackground(enabled){
    await background.waitFor({state:enabled?'visible':'hidden'});
    if(enabled)assert.equal(await fit.inputValue(),'blur');
  }
  await clips.first().press('Enter');
  await checkBackground(true);
  const preview=page.locator('.tl-frame');
  await color(page,preview,1,.5,.2,133);
  await color(page,preview,1);
  await fit.selectOption('cover');
  await checkBackground(false);
  assert.equal((await save()).document.timeline.clips[0].fit,'cover');
  await page.click('#undo');
  assert.deepEqual((await save()).document.timeline,padded);
  await page.reload({waitUntil:'networkidle'});
  if(!await size.isVisible())await page.click('#cut');
  await clips.first().press('Enter');
  await checkBackground(true);
  await clips.last().press('Enter');
  assert.equal(await fit.inputValue(),'contain');
  await checkBackground(false);
  // Give the portrait clip actual side margins and opt in independently.
  await size.selectOption('1280 × 720');
  await fit.selectOption('blur');
  await checkBackground(true);
  await color(page,preview,2,.12,.5,133);
  await color(page,preview,2);
  const both=(await save()).document.timeline;
  assert.deepEqual(both.clips.map(c=>c.fit),['blur','blur']);
  await page.click('#undo');
  await clips.last().press('Enter');
  assert.equal(await fit.inputValue(),'contain');
  await checkBackground(false);
  assert.deepEqual((await save()).document.timeline.clips,padded.clips);
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Run through the isolated tools/test_browser.py server');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:desktop,serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('request',req=>{
      if(req.method()==='POST'&&new URL(req.url()).pathname.startsWith('/api/jobs'))errors.push('Unexpected generation');
    });
    await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});
    const button=name=>page.getByRole('button',{name,exact:true});
    const gen=page.locator('.node.gen').last();
    const size=gen.locator('select[data-ui=video_size]'),fit=gen.locator('[data-ui=image_fit]');
    const thumb=gen.locator('.svd-frame');
    const editor=page.locator('#frameEditor[open]'),view=editor.locator('.cam-view');
    const format=id=>editor.locator('.cam-format[value="'+id+'"]');
    const field=key=>editor.locator('.fc-'+key);
    const value=async key=>Number(await field(key).inputValue());
    const set=(key,n)=>field(key).evaluate((el,n)=>{
      el.value=String(n);
      for(const event of ['input','change'])el.dispatchEvent(new Event(event,{bubbles:true}));
    },n);
    const config=project=>project.document.nodes.find(n=>n.type==='gen'&&n.video);
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      const id=new URL(page.url()).searchParams.get('project');
      const res=await page.request.get('/api/projects/'+id);
      assert.equal(res.status(),200);
      return res.json();
    }
    async function open(){
      await gen.locator('button[data-ui=crop]').click();
      await editor.locator('.fc-apply:enabled').waitFor();
      assert.equal(await editor.locator('.cam-format[aria-pressed=true]').getAttribute('value'),await size.inputValue());
    }
    async function checkCrop(){
      assert.equal(await size.inputValue(),portrait);
      assert.equal(await fit.inputValue(),'cover');
      const node=config(await save());
      assert.equal(node.video_size,portrait);
      assert.deepEqual(node.image_crop,crop);
      assert.equal(node.image_fit??'cover','cover');
    }
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await button('空白项目').click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','首帧取景回归 '+Date.now());
    await page.setInputFiles('#file',await panorama(page));
    await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    assert.deepEqual(await size.evaluate(el=>Array.from(el.options,o=>o.value).sort()),formats.slice().sort());
    assert.equal(await size.inputValue(),landscape);
    await page.waitForFunction(()=>document.querySelector('.svd-frame img')?.naturalWidth===960);
    for(const id of [square,portrait,landscape]){
      await size.selectOption(id);
      const [w,h]=id.split('x').map(Number),box=await thumb.boundingBox();
      assert.ok(Math.abs(box.width/box.height-w/h)<.05,'unexpected thumbnail aspect for '+id);
    }
    const initial=config(await save());
    assert.equal(initial.video_size,undefined);
    assert.equal(initial.image_crop,undefined);
    await open();
    assert.equal(await editor.locator('.cam-format').count(),3);
    await format(square).click();
    await format(portrait).click();
    await editor.locator('.cam-undo').click();
    assert.equal(await format(square).getAttribute('aria-pressed'),'true');
    await editor.locator('.cam-redo').click();
    assert.equal(await format(portrait).getAttribute('aria-pressed'),'true');
    await format(landscape).click();
    await color(page,view,1);
    await set('x',0);
    await color(page,view,0);
    const map=await editor.locator('.cam-overview').boundingBox();
    const area=await editor.locator('.cam-area').boundingBox();
    assert.ok(Math.abs(area.width/map.width-1/3)<.02);
    await drag(page,area,map.x+map.width-1);
    assert.equal(await value('x'),100);
    await color(page,view,2);
    await editor.locator('.cam-undo').click();
    assert.equal(await value('x'),0,'one overview drag must undo in one step');
    await editor.locator('.cam-redo').click();
    const box=await view.boundingBox();
    await drag(page,box,box.x+box.width*.8);
    const moved=await value('x');
    assert.ok(moved>50&&moved<100);
    await view.press('ArrowLeft');
    assert.equal(await value('x'),moved-1);
    await view.press('Shift+ArrowLeft');
    assert.equal(await value('x'),moved-11);
    await view.hover();
    await page.mouse.wheel(0,-100);
    await page.waitForFunction(()=>document.querySelector('.fc-zoom').valueAsNumber>100);
    await view.press('Control+z');
    assert.equal(await value('zoom'),100);
    await editor.locator('.cam-cancel').click();
    assert.deepEqual(config(await save()),initial,'cancel must not change the generator');

    await open();
    await format(portrait).click();
    for(const width of [390,768,820]){
      await page.setViewportSize({width,height:720});
      assert.ok(await editor.evaluate(el=>{
        const rect=el.getBoundingClientRect();
        return rect.left>=0&&rect.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1;
      }),'horizontal overflow at '+width);
      await field('apply').scrollIntoViewIfNeeded();
      const box=await field('apply').boundingBox();
      assert.ok(box.x>=0&&box.x+box.width<=width&&box.y+box.height<=721);
    }
    await page.setViewportSize(desktop);
    await set('zoom',150);await set('x',100);await set('y',60);
    await color(page,view,2);
    await field('apply').click();
    await checkCrop();
    await page.click('#undo');
    assert.deepEqual(config(await save()),initial,'a single undo restores both format and crop');
    await page.click('#redo');
    await checkCrop();
    await color(page,thumb,2);
    await thumb.click();
    const light=page.locator('#light[open]');
    await color(page,light,2);
    const enlarged=await light.boundingBox();
    assert.ok(Math.abs(enlarged.width/enlarged.height-9/16)<.02);
    await light.click();
    await fit.selectOption('contain');
    const contained=config(await save());
    assert.equal(contained.image_fit,'contain');
    assert.equal(contained.image_crop,undefined);
    assert.equal(contained.video_size,portrait);
    await color(page,thumb,1);
    await page.click('#undo');
    await checkCrop();
    const original=await save();
    await page.reload({waitUntil:'networkidle'});
    await checkCrop();
    await open();
    assert.deepEqual(await Promise.all(['zoom','x','y'].map(value)),[150,100,60]);
    await editor.locator('.cam-cancel').click();

    await page.click('#projects');
    const [zip]=await Promise.all([page.waitForEvent('download'),button('导出项目包').click()]);
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),button('导入项目包').click()]);
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/bundles')&&r.request().method()==='POST'),
      picker.setFiles({name:zip.suggestedFilename(),mimeType:'application/zip',buffer:await readFile(await zip.path())}),
    ]);
    assert.equal(response.status(),201,await response.text());
    const {id}=await response.json();
    assert.notEqual(id,original.id);
    await page.waitForFunction(id=>new URL(location.href).searchParams.get('project')===id,id);
    await checkCrop();
    await color(page,thumb,2);
    // A connected but not yet generated result cannot be used for framing.
    await page.click('#projects');
    await button('短片模板').click();
    await gen.locator('.pending-frame').waitFor();
    assert.ok(await gen.locator('[data-ui=crop]').isDisabled());
    assert.equal(await editor.count(),0);
    await initialVideoEdit(page,save);
    assert.deepEqual(errors,[]);
    console.log('PASS SVD formats, crop gestures, narrow layout, previews, undo, reload, ZIP migration and first edit');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
