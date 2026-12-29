/** Real VFR timestamps, browser seeks, timeline persistence and rendered frame colours. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

// Ticks are 1/8 second, exactly three frames on the 24 fps edit clock.
// Source frame 4 is held from 0.5 to 2 s. The final tick is the exclusive end.
const edges=[0,1,3,4,16,18,23,25,26,27];
const edges_us=edges.map(tick=>tick*125000);
const colours=[
  [220,25,30],[15,200,50],[25,75,220],[235,190,35],[170,45,215],
  [25,185,210],[240,245,245],[25,25,35],[200,110,70]
];
function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,windowsHide:true,timeout:25000,maxBuffer:8*1024*1024});
}
function source(){
  const input=Buffer.concat(colours.map(rgb=>Buffer.alloc(160*90*3,Buffer.from(rgb))));
  const pts=edges.slice(0,-1).map((tick,i)=>tick+'*eq(N\\,'+i+')').join('+');
  return ffmpeg(['-f','rawvideo','-s','160x90','-pix_fmt','rgb24','-framerate','8','-i','pipe:0',
    '-vf','setpts='+pts,'-fps_mode','passthrough','-enc_time_base','1:8','-an',
    '-c:v','libx264','-threads','1','-bf','0','-pix_fmt','yuv420p','-video_track_timescale','8000',
    '-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],input);
}

// Use a single centre pixel, not a screenshot of controls or a scaled crop.
function identify(pixel,where){
  const index=colours.findIndex(rgb=>rgb.every((v,i)=>Math.abs(v-pixel[i])<=18));
  assert.ok(index>=0,where+' has unexpected RGB '+Array.from(pixel).join(','));
  return index+1;
}
async function visibleFrame(video,expected){
  const rgb=await video.evaluate(async v=>{
    const deadline=performance.now()+5000;
    do{
      await new Promise(requestAnimationFrame);
      if(performance.now()>deadline)throw Error('Video seek timed out at '+v.currentTime);
    }while(v.seeking||v.readyState<2);
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=1;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(v,v.videoWidth>>1,v.videoHeight>>1,1,1,0,0,1,1);
    return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
  });
  assert.equal(identify(rgb,'Preview'),expected,'Wrong source frame in preview');
}
function exportedFrames(movie){
  const pixels=ffmpeg(['-i','pipe:0','-an','-vf','crop=8:8','-fps_mode','passthrough',
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],movie);
  const stride=8*8*3;
  assert.equal(pixels.length%stride,0);
  return Array.from({length:pixels.length/stride},(_,i)=>
    identify(pixels.subarray(i*stride,i*stride+3),'Output frame '+(i+1)));
}

module.exports={source,edges_us,colours,identify,visibleFrame};

if(require.main===module)(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated temporary service from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1560,height:980},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    async function ok(response){
      if(!response.ok())throw Error(response.status()+' '+await response.text());
      return response.json();
    }
    const asset=await ok(await page.request.post('/api/assets',{data:source(),
      headers:{'Content-Type':'video/mp4','X-File-Name':'variable.mp4'}}));
    const index=await ok(await page.request.post('/api/video-index',{data:{url:asset.url}}));
    assert.equal(index.variable,true);
    assert.deepEqual(index.edges_us,edges_us);
    const {createDocument,addNode}=await import('../web/graph.js');
    const doc=createDocument(true);
    doc.assets.push(asset);
    const node=addNode(doc,'asset',0,0,{asset});
    const {id}=await ok(await page.request.post('/api/projects',{data:{title:'VFR source',document:doc}}));
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return (await ok(await page.request.get('/api/projects/'+id))).document;
    }
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    await page.click('.reference .pick-ranges');
    const dialog=page.locator('#selects[open]');
    const el=cls=>dialog.locator('.sl-'+cls);
    const press=key=>page.keyboard.press(key);
    const frame=async n=>{
      assert.equal(await el('seek').inputValue(),String(n));
      const time='00:'+String(edges[n-1]/8).split('.')[0].padStart(2,'0')+'.'+
        String(edges[n-1]%8*125).padStart(3,'0');
      assert.ok((await el('frame').innerText()).includes(time),'Expected source time '+time);
      await visibleFrame(el('video'),n);
    };
    await dialog.locator('.sl-first:enabled').waitFor();
    assert.match(await el('rate').innerText(),/变帧率/);
    assert.equal(await el('last').inputValue(),'9');
    await frame(1);
    await el('next').click();
    await frame(2);
    await press('ArrowRight');
    await frame(3);
    await press('i');
    await press('ArrowRight');
    await frame(4);
    await press('o');
    assert.equal(await el('first').inputValue(),'3');
    assert.equal(await el('last').inputValue(),'4');
    assert.match(await el('length').innerText(),/1\.625 秒/);
    await el('add').click();
    for(let n=5;n<=9;n++){
      await press('ArrowRight');
      await frame(n);
      if(n===5)await press('i');
    }
    await el('prev').click();
    await frame(8);
    await press('ArrowLeft');
    await frame(7);
    await press('o');
    await el('add').click();
    await el('row').last().locator('.sl-up').click();
    await press('ArrowRight');
    await press('ArrowRight');
    await press('i');
    await press('o');
    await el('add').click();
    assert.equal(await el('row').count(),3);
    assert.match(await el('row').first().innerText(),/1\.125 秒/);
    assert.match(await el('row').last().innerText(),/0\.125 秒/);
    await el('submit').click();
    await dialog.waitFor({state:'detached'});
    const saved=await save(),{clips,fps}=saved.timeline;
    assert.equal(fps,24);
    assert.deepEqual(clips.map(c=>[c.start,c.duration]),[[2,1.125],[.375,1.625],[3.25,.125]]);
    assert.ok(clips.every(c=>c.assetId===asset.id&&c.url===asset.url&&c.originNodeId===node.id));
    assert.equal(saved.assets.length,1);
    await page.reload({waitUntil:'networkidle'});
    if(!await page.locator('#timeline').isVisible())await page.click('#cut');
    assert.deepEqual((await save()).timeline.clips,clips);
    const track=page.locator('.tl-visual .tl-clip');
    assert.equal(await track.count(),3);
    for(const [i,n] of [5,3,9].entries()){
      await track.nth(i).press('Enter');
      await visibleFrame(page.locator('.tl-picture:not(.tl-incoming) video'),n);
    }
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const movie=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.ok(movie.ok());
    const expected=[5,6,7,3,4,9].flatMap(n=>Array((edges[n]-edges[n-1])*3).fill(n));
    assert.deepEqual(exportedFrames(await movie.body()),expected);
    assert.deepEqual(errors,[]);
    console.log('PASS variable-rate index, VFR stepping, source I/O, reordering, reload and all 69 MP4 frames');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
