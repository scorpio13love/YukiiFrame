/** Multi-track A/V with a real local sine-wave movie, loaded in an isolated test studio. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

const ffmpeg=(args,input)=>execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
  {input,maxBuffer:8*1024*1024,timeout:30000,windowsHide:true});
async function video(){
  const dir=await mkdtemp(path.join(tmpdir(),'yukii-tracks-')),file=path.join(dir,'green.mp4');
  try{
    ffmpeg(['-f','lavfi','-i','color=lime:s=320x180:r=24:d=2',
      '-f','lavfi','-i','sine=f=640:r=48000:d=2','-c:a','aac','-c:v','libx264','-threads','1',
      '-bf','0','-pix_fmt','yuv420p','-movflags','+faststart',file]);
    return await readFile(file);
  }finally{await rm(file,{force:true});await rmdir(dir);}
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1500,height:960}});
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const upload=async(name,data)=>{
    const response=await page.request.post('/api/assets',{data,headers:{'X-File-Name':name}});
    assert.ok(response.ok(),await response.text());
    return response.json();
  };
  const action=key=>page.locator('#timeline [data-action='+key+']').click();
  const tracks=page.locator('.tl-overlay-track .tl-clip');
  const row=i=>page.locator('.vt-card[data-track="'+i+'"]');
  const ctrl=(i,key)=>row(i).locator('.vt-'+key);
  const media=page.locator('.tl-overlay-stack video');
  const save=async()=>{
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await page.request.get('/api/projects/'+id)).json();
  };
  const set=async(key,num)=>{
    const field=page.locator('.tl-overlay-props input[data-field='+key+']');
    await field.fill(String(num));await field.press('Enter');
    assert.equal(Number(await field.inputValue()),num);
  };
  const snap=async name=>{
    if(!process.env.YUKII_TRACK_SCREEN)return;
    await page.locator('#notice').waitFor({state:'hidden'});
    await page.screenshot({path:'.local/'+name+'.png'});
  };
  try{
    const still=await upload('blue.png',ffmpeg(['-f','lavfi','-i','color=blue:s=320x180','-frames:v','1','-f','image2pipe','-vcodec','png','-']));
    const movie=await upload('green.mp4',await video());
    const G=await import('../web/graph.js');
    const doc=G.createDocument(true);
    doc.assets.push(still,movie);
    doc.timeline={width:320,height:180,fps:24,clips:[{id:'main',kind:'image',name:still.name,
      url:still.url,assetId:still.id,start:0,duration:3}],audio:[]};
    const res=await page.request.post('/api/projects',{data:{title:'Tracks',document:doc}});
    assert.equal(res.status(),201,await res.text());
    const {id}=await res.json();
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    await action('videoTracks');
    await page.click('.vt-new');
    await row(0).locator('input').fill('海岸');
    await row(0).locator('input').press('Enter');
    await ctrl(0,'add').click();
    await page.locator('.lib-card').filter({hasText:'green.mp4'}).locator('.lib-overlay').click();
    await media.waitFor({state:'visible'});
    assert.ok(await media.evaluate(v=>v.muted));
    await set('duration',1);
    await tracks.first().click();
    await action('overlaySplit');
    assert.equal(await tracks.count(),2);
    const halves=(await save()).document.timeline.overlays;
    assert.equal(halves[0].duration,halves[1].start);
    assert.equal(halves[1].at,halves[0].duration);
    await page.click('#undo');
    await page.waitForFunction(()=>document.querySelectorAll('.tl-overlay-track .tl-clip').length===1);
    await tracks.first().click();
    await action('first');
    await action('videoTracks');
    await ctrl(0,'muted').click();
    assert.equal(await media.evaluate(v=>v.muted),false);
    await ctrl(0,'hidden').click();assert.equal(await media.count(),0);
    await ctrl(0,'hidden').click();await media.waitFor({state:'visible'});
    await ctrl(0,'locked').click();
    assert.ok(await ctrl(0,'add').isDisabled());
    assert.equal(await page.locator('.tl-overlay-transform:visible').count(),0);
    await tracks.first().click();
    assert.ok(await ctrl(0,'add').isDisabled());
    await ctrl(0,'locked').click();
    await page.click('.vt-new');
    await ctrl(1,'move').click();
    assert.equal((await save()).document.timeline.overlays[0].track,1);
    await ctrl(1,'muted').click();
    await ctrl(-1,'main').click();
    await ctrl(0,'add').click();
    await page.locator('.lib-card').filter({hasText:'blue.png'}).locator('.lib-overlay').click();
    await page.waitForFunction(()=>document.querySelectorAll('.tl-overlay-track .tl-clip').length===2);
    await action('videoTracks');
    assert.ok(await ctrl(1,'move').isDisabled());
    await page.click('.vt-back');
    await set('duration',1);await set('at',1.5);
    await action('videoTracks');await ctrl(1,'move').click();
    assert.equal((await save()).document.timeline.overlays[1].track,1);
    await snap('video-tracks');
    await page.setViewportSize({width:390,height:780});
    await snap('video-tracks-small');
    await page.setViewportSize({width:1500,height:960});
    await page.click('.vt-back');
    const relocate=async(dy,target)=>{
      const b=await tracks.filter({hasText:'blue.png'}).boundingBox();
      await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
      await page.mouse.down();
      await page.mouse.move(b.x+b.width/2,b.y+b.height/2+dy,{steps:6});
      await page.mouse.up();
      const cut=(await save()).document.timeline;
      const moved=cut.overlays.find(c=>c.kind==='image');
      assert.deepEqual([moved.track,moved.at],[target,1.5]);
    };
    await relocate(36,0);
    await relocate(-36,1);
    await action('videoTracks');
    await ctrl(0,'delete').click();
    assert.equal((await save()).document.timeline.videoTracks.length,1);
    await page.click('#undo');
    assert.equal((await save()).document.timeline.videoTracks.length,2);
    await action('videoTracks');await ctrl(1,'down').click();
    await page.click('.vt-back');
    await action('export');
    await page.waitForSelector('.tl-download:visible',{timeout:45000});
    const binary=await (await page.request.get(await page.getAttribute('.tl-download','href'))).body();
    const raw=ffmpeg(['-i','pipe:0','-an','-vf','scale=16:10','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],binary);
    assert.equal(raw.length,72*16*10*3);
    const color=f=>Array.from(raw.subarray(f*480,f*480+3));
    assert.ok(color(9)[1]>230&&color(27)[2]>230);
    const samples=ffmpeg(['-i','pipe:0','-ac','1','-ar','8000','-f','s16le','-'],binary);
    const pcm=new Int16Array(samples.buffer,samples.byteOffset,samples.byteLength/2);
    assert.ok(Math.max(...pcm.slice(1400,3600))>1000);
    assert.ok(Math.max(...pcm.slice(11000,16000))<50);
    const saved=await save(),seq=saved.document.timeline;
    assert.deepEqual(seq.overlays.map(x=>x.track),[0,0]);
    assert.equal(seq.mainMuted,true);assert.equal(seq.videoTracks[1].name,'海岸');
    assert.deepEqual(seq.videoTracks,saved.document.exports[0].sequence.videoTracks);
    const zip=await page.request.get('/api/projects/'+id+'/bundle?version='+saved.version);
    assert.equal(zip.status(),200);
    const copy=await page.request.post('/api/bundles',{data:await zip.body(),headers:{'Content-Type':'application/zip'}});
    assert.equal(copy.status(),201,await copy.text());
    await page.goto('/?project='+(await copy.json()).id+'&timeline=1',{waitUntil:'networkidle'});
    assert.deepEqual((await save()).document.timeline,seq);
    assert.deepEqual(errors,[]);
    console.log('PASS track locks, hide, unmute, overlap guard, relocate, undo, FFmpeg video/audio and ZIP');
  }catch(e){
    await snap('video-tracks-fail');
    console.error(errors);throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
