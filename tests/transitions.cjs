/** Real preview, MP4 and project-package checks. Run via tools/test_browser.py. */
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
async function fixtures(){
  const dir=await mkdtemp(path.join(tmpdir(),'yukii-transitions-'));
  const files=[];
  try{
    for(const [color,hz] of [['red',400],['blue',800]]){
      const name=color+'.mp4', file=path.join(dir,name);
      try{
        ffmpeg(['-f','lavfi','-i','color='+color+':s=320x180:r=24:d=2',
          '-f','lavfi','-i','sine=frequency='+hz+':duration=2:sample_rate=48000',
          '-c:v','libx264','-threads','1','-bf','0','-g','24','-pix_fmt','yuv420p',
          '-c:a','aac','-movflags','+faststart',file]);
        files.push([name,(await readFile(file)).toString('base64')]);
      }finally{await rm(file,{force:true});}
    }
    return files;
  }finally{await rmdir(dir);}
}

// Sample the rendered browser screenshot and decoded H.264 frames identically.
// The point on either side of the wipe stays clear of its moving edge.
const red=[255,0,0],blue=[0,0,255],purple=[127,0,127];
const colors={dissolve:[purple,purple],wipeleft:[red,blue],wiperight:[blue,red]};
const frameBytes=32*18*3;
function pixels(bytes){
  return ffmpeg(['-i','pipe:0','-an','-vf','scale=32:18','-pix_fmt','rgb24',
    '-fps_mode','passthrough','-f','rawvideo','pipe:1'],bytes);
}
function checkFrame(raw,n,expected,where){
  for(const [i,x] of [8,24].entries()){
    const offset=n*frameBytes+(9*32+x)*3;
    const rgb=Array.from(raw.subarray(offset,offset+3));
    assert.ok(expected[i].every((v,j)=>Math.abs(v-rgb[j])<=20),
      where+' frame '+n+' x='+x+' expected '+expected[i]+' got '+rgb);
  }
}
function checkSound(bytes,type){
  const pcm=ffmpeg(['-i','pipe:0','-vn','-ac','1','-ar','24000','-f','s16le','pipe:1'],bytes);
  // Each clip has its own tone. Compare against that same tone outside the
  // overlap so a constant mix or an equal-power fade cannot pass as linear.
  function amplitude(at,hz){
    const start=Math.round(at*24000)-1200;
    let re=0,im=0;
    for(let i=0;i<2400;i++){
      const phase=2*Math.PI*hz*i/24000,value=pcm.readInt16LE(2*(start+i));
      re+=value*Math.cos(phase);
      im+=value*Math.sin(phase);
    }
    return Math.hypot(re,im)/1200;
  }
  for(const [hz,solo] of [[400,.5],[800,2.5]]){
    const reference=amplitude(solo,hz);
    assert.ok(reference>200,type+' missing '+hz+' Hz tone');
    for(const t of [.25,.5,.75]){
      const gain=amplitude(1+t,hz)/reference;
      assert.ok(Math.abs(gain-(hz===400?1-t:t))<.1,type+' '+hz+' Hz gain at '+t+' = '+gain);
    }
  }
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated browser test runner');
  const files=await fixtures();
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1580,height:1000},serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});
  const second=page.locator('.tl-visual .tl-clip').nth(1);
  const effect=page.locator('.tl-transition'),length=page.locator('.tl-transition-duration');
  const button=name=>page.getByRole('button',{name,exact:true});
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    const response=await page.request.get('/api/projects/'+id);
    assert.equal(response.status(),200);
    return response.json();
  }
  async function preview(type){
    assert.equal(await effect.inputValue(),type);
    assert.equal(Number(await length.inputValue()),1);
    await page.click('.tl-transition-preview');
    await page.waitForSelector('.tl-visual .tl-transition-band:visible');
    await page.waitForSelector('.tl-frame .tl-incoming:visible');
    await page.waitForFunction(()=>{
      const videos=[...document.querySelectorAll('.tl-frame video')];
      return videos.length===2&&videos.every(v=>v.readyState>=2&&!v.seeking&&v.paused);
    });
    assert.match(await page.textContent('.tl-counter'),/37\s*\/\s*72\s*帧/);
    const videos=await page.locator('.tl-frame video').evaluateAll(list=>list.map(v=>[v.currentTime,v.volume,v.muted]));
    for(const [i,[t,gain,muted]] of videos.entries()){
      assert.ok(Math.abs(t-[1.5,.5][i])<.05,type+' incorrect media time '+t);
      assert.ok(!muted&&Math.abs(gain-.5)<.01,type+' incorrect preview gain '+gain);
    }
    const shot=await page.locator('.tl-frame').screenshot({animations:'disabled'});
    checkFrame(pixels(shot),0,colors[type],'preview '+type);
  }
  async function render(type){
    const previous=await page.getAttribute('.tl-download','href');
    await page.click('[data-action=export]');
    await page.waitForFunction(old=>{
      const link=document.querySelector('.tl-download');
      return !link.hidden&&link.getAttribute('href')!==old;
    },previous,{timeout:40000});
    const response=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.equal(response.status(),200);
    const mp4=await response.body(), raw=pixels(mp4);
    assert.equal(raw.length,72*frameBytes,type+' should yield 2 + 2 - 1 seconds at 24 fps');
    checkFrame(raw,12,[red,red],type);
    checkFrame(raw,36,colors[type],type);
    checkFrame(raw,60,[blue,blue],type);
    checkSound(mp4,type);
    const {document:doc}=await save();
    for(const sequence of [doc.timeline,doc.exports[0].sequence]){
      assert.equal(sequence.clips.length,2);
      assert.equal(sequence.clips[0].transition,undefined);
      assert.deepEqual(sequence.clips[1].transition,{type,duration:1});
    }
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await button('空白项目').click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','转场回归 '+Date.now());
    await page.locator('#canvas').evaluate((target,files)=>{
      const dataTransfer=new DataTransfer();
      for(const [name,encoded] of files){
        const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
        dataTransfer.items.add(new File([bytes],name,{type:'video/mp4'}));
      }
      for(const type of ['dragover','drop']){
        target.dispatchEvent(new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true,clientX:420,clientY:280}));
      }
    },files);
    for(let i=0;i<2;i++){
      await page.locator('.reference .toCut').nth(i).click();
      await page.locator('.tl-visual .tl-clip').nth(i).click();
      await page.locator('.tl-mute input').uncheck();
    }
    assert.equal(await effect.inputValue(),'cut');
    assert.match(await page.textContent('.tl-counter'),/\/\s*96\s*帧/);
    for(const type of Object.keys(colors)){
      await effect.selectOption(type);
      if(type==='dissolve')assert.equal(Number(await length.inputValue()),.5);
      if(Number(await length.inputValue())!==1){
        await length.fill('1');
        await length.press('Tab');
      }
      await preview(type);
      await render(type);
    }
    // Play across both boundaries and ensure the incoming decoder survives
    // the transition without starting over, even when both shots are videos.
    await page.click('[data-action=first]');
    await page.click('[data-action=play]');
    await page.waitForFunction(()=>document.querySelector('.tl-incoming video')?.paused===false);
    const player=await page.locator('.tl-incoming video').elementHandle();
    await page.waitForFunction(v=>v.isConnected&&!v.closest('.tl-incoming')&&v.currentTime>1,player);
    assert.equal(await page.locator('.tl-frame video[src]').count(),1);
    await page.click('[data-action=close]');
    assert.ok(await player.evaluate(v=>v.paused&&!v.hasAttribute('src')));
    await player.dispose();
    await page.click('#cut');
    await effect.selectOption('cut');
    assert.equal((await save()).document.timeline.clips[1].transition,undefined);
    assert.equal(await page.locator('.tl-transition-band').count(),0);
    await page.click('#undo');
    const original=await save();
    assert.deepEqual(original.document.timeline.clips[1].transition,{type:'wiperight',duration:1});
    await page.goto('/?project='+original.id+'&timeline=1',{waitUntil:'networkidle'});
    await second.click();
    await preview('wiperight');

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
    const copy=await save();
    assert.equal(copy.id,id);
    assert.deepEqual(copy.document.timeline,original.document.timeline);
    await second.click();
    await preview('wiperight');
    assert.deepEqual(errors,[]);
    console.log('PASS dissolve and directional wipes, preview, decoded frames and audio, undo, reload and ZIP migration');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
