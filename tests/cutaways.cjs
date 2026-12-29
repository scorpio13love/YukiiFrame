/** Run via tools/test_browser.py with a disposable project directory. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,maxBuffer:8*1024*1024,timeout:30000,windowsHide:true});
}
async function video(audioOnly=false){
  const dir=await mkdtemp(path.join(tmpdir(),'yukii-cutaway-')),file=path.join(dir,'lime.mp4');
  try{
    if(audioOnly)ffmpeg(['-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','2','-c:a','aac',file]);
    else ffmpeg(['-f','lavfi','-i','color=lime:s=320x180:r=24:d=2',
      '-c:v','libx264','-threads','1','-bf','0','-pix_fmt','yuv420p','-movflags','+faststart',file]);
    return {name:'lime.mp4',mimeType:'video/mp4',buffer:await readFile(file)};
  }finally{await rm(file,{force:true});await rmdir(dir);}
}
const stride=64*36*3;
const decode=buffer=>ffmpeg(['-i','pipe:0','-an','-vf','scale=64:36','-pix_fmt','rgb24',
    '-fps_mode','passthrough','-f','rawvideo','pipe:1'],buffer);
function sample(raw,frame,x,y,expected){
  const off=stride*frame+(y*64+x)*3,got=Array.from(raw.subarray(off,off+3));
  assert.ok(expected.every((n,i)=>Math.abs(got[i]-n)<22),
    'frame '+frame+' at '+x+','+y+' expected '+expected+' got '+got);
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1580,height:1000},serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const tracks=page.locator('.tl-cutaway-track .tl-clip');
  const action=key=>page.locator('#timeline [data-action='+key+']').click();
  const field=key=>page.locator('.tl-cutaway-props input[data-field='+key+']');
  const set=async(key,value)=>{
    await field(key).fill(String(value));
    await field(key).press('Enter');
    assert.equal(Number(await field(key).inputValue()),value);
  };
  const count=n=>page.waitForFunction(n=>document.querySelectorAll('.tl-cutaway-track .tl-clip').length===n,n);
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await page.request.get('/api/projects/'+id)).json();
  }
  async function drag(locator,dx,dy,cancel=false){
    await locator.scrollIntoViewIfNeeded();
    const {x,y,width,height}=await locator.boundingBox();
    await page.mouse.move(x+width/2,y+height/2);
    await page.mouse.down();
    await page.mouse.move(x+width/2+dx,y+height/2+dy,{steps:5});
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up();
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByRole('button',{name:'空白项目',exact:true}).click();
    await page.waitForSelector('#empty:visible');
    const stills=await page.evaluate(()=>['blue','red'].map(color=>{
      const canvas=document.createElement('canvas');
      canvas.width=320;canvas.height=180;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;
      ctx.fillRect(0,0,320,180);
      return {color,bytes:canvas.toDataURL().split(',')[1]};
    }));
    await page.setInputFiles('#file',stills.map(({color,bytes})=>({
      name:color+'.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64')
    })));
    const node=name=>page.locator('.reference').filter({hasText:name+'.png'});
    await node('blue').locator('.toCut').click();
    const base=(await save()).document.timeline;
    await action('rangeEdit');
    await page.fill('.tl-range-first','13');
    await page.fill('.tl-range-last','60');
    await action('rangeApply');
    await action('addCutaway');
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.click('#panel .lib-import')]);
    await chooser.setFiles(await video());
    const apply=page.locator('.rs-apply');
    await page.waitForSelector('.rs-view img:visible');
    assert.equal(await page.inputValue('.rs-first'),'13');
    assert.equal(await page.inputValue('.rs-last'),'60');
    await page.fill('.rs-start','0.5');
    assert.equal(await apply.isDisabled(),true);
    await page.selectOption('.rs-mode','stretch');
    assert.match(await page.textContent('.rs-summary'),/0.75×/);
    await page.locator('.rs-scrub').focus();
    await page.keyboard.press('End');
    await page.waitForSelector('.rs-view img:visible');
    assert.equal(await page.textContent('.rs-pos'),'第 60 帧');
    assert.ok(await page.locator('.rs-candidate video').evaluate(v=>v.currentTime>1.95&&v.muted));
    await apply.click();
    await count(1);
    const first=(await save()).document;
    const c=first.timeline.cutaways[0];
    assert.deepEqual(first.timeline.clips,base.clips);
    assert.deepEqual([c.at,c.duration,c.start,c.speed,c.sourceDuration],[.5,2,.5,.75,2]);
    assert.equal(first.nodes.length,2);
    assert.equal(first.assets.some(a=>a.url===c.url),true);
    await page.waitForSelector('.tl-cutaway-preview video:visible');
    await action('cutawayToggle');
    assert.equal(await page.isVisible('.tl-cutaway-preview'),false);
    assert.equal((await save()).document.timeline.cutaways[0].disabled,true);
    await action('cutawayToggle');
    await action('cutawaySeek');
    await action('rangeFrame');
    async function frame(){
      await page.waitForSelector('.cf-pin:enabled');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('.cf-download')]);
      return decode(await readFile(await file.path()));
    }
    sample(await frame(),0,20,12,[0,255,0]);
    await page.uncheck('.cf-cutaways');
    sample(await frame(),0,20,12,[0,0,255]);
    await page.click('.cf-close');
    const left=tracks.locator('[data-trim=left]');
    await drag(left,40,0,true);
    assert.equal(await field('first').inputValue(),'13');
    await drag(left,40,0);
    const trimmed=(await save()).document.timeline.cutaways[0];
    assert.ok(trimmed.at>.5);
    assert.equal(Math.round(trimmed.at*24),trimmed.at*24);
    assert.ok(Math.abs(trimmed.start+trimmed.duration*.75-2)<1e-6);
    await page.click('#undo');
    assert.deepEqual((await save()).document.timeline.cutaways[0],c);
    await tracks.click();
    await set('fadeOut',.25);
    await action('cutawayMark');
    await action('cutawayReplace');
    await page.locator('.lib-card').filter({hasText:'red.png'}).locator('.lib-cutaway').click();
    await page.waitForSelector('.rs-apply:enabled');
    await page.keyboard.press('Escape');
    assert.equal((await save()).document.timeline.cutaways[0].url,c.url);
    await node('red').locator('h2').click({button:'right'});
    await page.locator('#menu').getByText('替换镜头',{exact:true}).click();
    await apply.click();
    await count(1);
    const swap=(await save()).document.timeline.cutaways[0];
    assert.equal(swap.kind,'image');
    assert.equal(swap.id,c.id);
    assert.equal(swap.fadeOut,.25);
    assert.ok(!('speed' in swap||'sourceDuration' in swap));
    await page.click('#undo');
    await action('rangeClear');
    await page.click('#assets');
    await page.locator('.lib-card').filter({hasText:'red.png'}).locator('.lib-cutaway').click();
    await page.waitForSelector('.rs-summary.rs-error');
    assert.match(await page.textContent('.rs-summary'),/重叠/);
    await page.fill('.rs-first','61');
    await page.fill('.rs-last','72');
    await apply.click();
    await count(2);
    await field('first').fill('59');
    await field('first').press('Enter');
    assert.equal(await field('first').inputValue(),'61');
    await action('cutawayDelete');
    await count(1);
    await page.click('#undo');
    await count(2);
    await action('export');
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const mp4=await page.request.get(await page.getAttribute('.tl-download','href'));
    const raw=decode(await mp4.body());
    assert.equal(raw.length,72*stride);
    sample(raw,11,20,12,[0,0,255]);
    sample(raw,12,20,12,[0,255,0]);
    sample(raw,57,20,12,[0,128,128]);
    sample(raw,60,20,12,[255,0,0]);
    const original=await save();
    const seq=original.document.timeline;
    assert.deepEqual(seq.clips,base.clips);
    assert.deepEqual(seq.cutaways,original.document.exports[0].sequence.cutaways);
    const zip=await page.request.get('/api/projects/'+original.id+'/bundle?version='+original.version);
    assert.equal(zip.status(),200);
    const res=await page.request.post('/api/bundles',{data:await zip.body(),headers:{'Content-Type':'application/zip'}});
    assert.equal(res.status(),201,await res.text());
    const copy=await res.json();
    assert.notEqual(copy.id,original.id);
    await page.goto('/?project='+copy.id+'&timeline=1',{waitUntil:'networkidle'});
    await count(2);
    await tracks.first().click();
    await action('cutawaySeek');
    await page.waitForSelector('.tl-cutaway-preview video:visible');
    assert.deepEqual((await save()).document.timeline,seq);
    // Stepping to the end and then playing to total() must keep the last
    // visible replacement in sync with the frame counter and downloaded PNG.
    await tracks.last().click();
    await action('cutawaySeek');
    await action('play');
    await page.waitForFunction(()=>document.querySelector('[data-action=play]').title==='播放');
    assert.match(await page.textContent('.tl-counter'),/^72 \/ 72/);
    assert.ok(await page.isVisible('.tl-cutaway-preview img'));
    await page.click('.tl-visual .tl-clip');
    const duration=page.getByLabel('时长 (秒)',{exact:true});
    await duration.fill('2');await duration.press('Tab');
    await tracks.last().click();
    await action('cutawayReplace');
    await page.locator('.lib-card').filter({hasText:'blue.png'}).locator('.lib-cutaway').click();
    await page.waitForSelector('.rs-summary.rs-error');
    assert.equal(await apply.isDisabled(),true);
    assert.equal(await page.inputValue('.rs-first'),'61');
    assert.equal(await page.inputValue('.rs-last'),'72');
    await page.keyboard.press('Escape');
    await action('addCutaway');
    const [sound]=await Promise.all([page.waitForEvent('filechooser'),page.click('#panel .lib-import')]);
    await sound.setFiles(await video(true));
    await page.waitForSelector('.rs-summary.rs-error');
    assert.equal(await apply.isDisabled(),true);
    await page.keyboard.press('Escape');
    assert.deepEqual((await save()).document.timeline.cutaways,seq.cutaways);
    await page.selectOption('.tl-size','720 × 1280');
    await action('addCutaway');
    await page.locator('.lib-card').filter({hasText:'blue.png'}).locator('.lib-cutaway').click();
    const view=await page.locator('.rs-candidate').boundingBox();
    assert.ok(Math.abs(view.width/view.height-9/16)<.005);
    await page.keyboard.press('Escape');
    await action('close');
    assert.equal(await page.locator('.tl-cutaway-preview video').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS replacements, source alignment, toggling, trim, conflicts, restores, composite PNG and MP4');
  }catch(error){
    if(errors.length)console.error(errors);
    throw error;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
