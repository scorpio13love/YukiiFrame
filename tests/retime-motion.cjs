/** Run against a disposable editor with tools/test_browser.py or YUKII_URL. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG||'ffmpeg',['-nostdin','-v','error',...args],
    {input,timeout:30000,windowsHide:true,maxBuffer:12*1024*1024});
}

async function video(){
  const dir=await mkdtemp(join(tmpdir(),'yukii-retime-')),file=join(dir,'source.mp4');
  try{
    // The selected [0.5, 4.625) range has a color and frequency change
    // at 2.5 s. Bright green and 1200 Hz lie outside both trim points.
    ffmpeg(['-f','lavfi','-i','color=lime:s=320x180:r=24:d=5,'+
      "drawbox=c=blue:t=fill:enable='between(n,12,59)',"+
      "drawbox=c=magenta:t=fill:enable='between(n,60,110)'",
      '-f','lavfi','-i',"aevalsrc='0.15*sin(2*PI*t*if(between(t,0.5,4.625),if(lt(t,2.5),400,800),1200))':s=48000:d=5",
      '-c:v','libx264','-threads','1','-bf','0','-g','24','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',file]);
    return await readFile(file);
  }finally{await rm(file,{force:true});await rmdir(dir);}
}

async function fixture(page){
  const {createDocument,addNode,uid}=await import('../web/graph.js');
  async function post(route,data,headers){
    const response=await page.request.post('/api/'+route,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  }
  const doc=createDocument(true);
  const still=color=>ffmpeg(['-f','lavfi','-i','color='+color+':s=320x180','-frames:v','1','-threads','1',
    '-c:v','png','-f','image2pipe','pipe:1']);
  const clips=[];
  for(const color of ['red',null,'black']){
    const asset=await post('assets',color?still(color):await video(),{
      'Content-Type':color?'image/png':'video/mp4','X-File-Name':color?color+'.png':'source.mp4'});
    doc.assets.push(asset);
    const node=addNode(doc,'asset',clips.length*340,0,{asset});
    const clip={id:uid(),kind:asset.kind,url:asset.url,assetId:asset.id,originNodeId:node.id,
      name:asset.name,start:0,duration:clips.length ? .75 : 1.5,fit:'cover'};
    if(!color)Object.assign(clip,{start:.5,duration:2.0625,speed:2,sourceDuration:5,muted:false,volume:.65});
    if(clips.length)clip.transition={type:'dissolve',duration:.5};
    clips.push(clip);
  }
  const cue=(start,end,text)=>({id:uid(),start,end,text,position:'bottom',style:'plain'});
  doc.timeline={width:1280,height:720,fps:24,clips,audio:[],captions:[
    cue(.25,.75,'早霞 Dawn'),cue(1.25,2,'海岸 Coast'),cue(2.75,3.25,'夜色 Night')
  ]};
  return (await post('projects',{title:'Mixed shot timing',document:doc})).id;
}

const width=192,height=108,stride=width*height*3;
function pixels(bytes){
  return ffmpeg(['-i','pipe:0','-an','-vf','scale='+width+':'+height,
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],bytes);
}
function colorAt(frame,index){
  const enter=Math.min(1,Math.max(0,(index-36)/12));
  const exit=Math.min(1,Math.max(0,(index-90)/12));
  const target=[index<68?1-enter:1-exit,0,enter*(1-exit)].map(c=>255*c);
  const offset=(width*54+96)*3;
  const pixel=[...frame.subarray(offset,offset+3)];
  assert.ok(pixel.every((v,i)=>Math.abs(v-target[i])<=20),'Frame '+index+' RGB '+pixel+' expected '+target);
}

function checkAudio(bytes){
  const pcm=ffmpeg(['-i','pipe:0','-vn','-ac','1','-ar','24000','-f','s16le','pipe:1'],bytes);
  // Project a 100 ms window on each expected pitch. A speed change must
  // move the boundary in time without changing the original pitches.
  function amplitude(time,hz){
    const start=Math.round(time*24000)-1200;
    let x=0,y=0;
    for(let i=0;i<2400;i++){
      const v=pcm.readInt16LE(2*(start+i)),phase=2*Math.PI*hz*i/24000;
      x+=v*Math.cos(phase);
      y+=v*Math.sin(phase);
    }
    return Math.hypot(x,y)/1200;
  }
  for(const [hz,solo,mid,edge,other] of [[400,2.25,1.75,2.7,800],[800,3.5,4,3,400]]){
    const level=amplitude(solo,hz);
    assert.ok(level>500,'Missing '+hz+' Hz source audio');
    assert.ok(Math.abs(amplitude(mid,hz)/level-.5)<.12,'Incorrect transition gain at '+mid);
    assert.ok(amplitude(edge,hz)>level*.7&&amplitude(edge,other)<level*.1,'Wrong tone at '+edge);
    assert.ok(amplitude(mid,1200)<level*.05,'Out-of-range audio at '+mid);
    assert.ok(amplitude(1,hz)<level*.02&&amplitude(4.5,hz)<level*.02,'Audio leaked into a still');
  }
}

async function verifyMovie(page){
  await page.click('#timeline [data-action=export]');
  const download=page.locator('.tl-download');
  await download.waitFor({timeout:60000});
  const response=await page.request.get(await download.getAttribute('href'));
  assert.ok(response.ok());
  const movie=await response.body(),raw=pixels(movie);
  assert.equal(raw.length,114*stride);
  for(let i=0;i<114;i++){
    const frame=raw.subarray(i*stride,(i+1)*stride);
    colorAt(frame,i);
    // All in-range colors have zero green. The caption glyphs add white.
    let ink=0;
    for(let p=84*width*3+1;p<stride;p+=3)if(frame[p]>100)ink++;
    const visible=(i>=6&&i<24)||(i>=42&&i<69)||i>=96;
    assert.ok(visible?ink>10:ink===0,'Caption mismatch at frame '+i);
  }
  checkAudio(movie);
}

async function watchFrames(page){
  // A paused seek can report its new currentTime while the compositor
  // still shows the previous frame. Subscribe before the click, including
  // video elements created on demand for the incoming transition layer.
  return page.evaluateHandle(()=>{
    const screen=document.querySelector('.tl-frame'),frames=new WeakMap();
    function watch(){
      for(const video of screen.querySelectorAll('video')){
        if(frames.has(video))continue;
        frames.set(video,null);
        video.requestVideoFrameCallback(function presented(now,metadata){
          frames.set(video,metadata);
          if(screen.contains(video))video.requestVideoFrameCallback(presented);
        });
      }
    }
    new MutationObserver(watch).observe(screen,{childList:true,subtree:true});
    watch();
    return frames;
  });
}

async function preview(page,index,frame,time,frames){
  await page.locator('.tl-captions .tl-caption').nth(index).click();
  assert.equal(await page.textContent('.tl-counter'),(frame+1)+' / 114 帧');
  await page.waitForFunction(({time,frames})=>[...document.querySelectorAll('.tl-frame video')].some(v=>{
    const shown=frames.get(v);
    return v.getClientRects().length&&v.readyState>=2&&!v.seeking&&Math.abs(v.currentTime-time)<.01&&
      shown&&Math.abs(shown.mediaTime-time)<.01&&performance.now()>=shown.expectedDisplayTime;
  }),{time,frames});
  const media=await page.locator('.tl-frame video:visible').evaluate(v=>[v.playbackRate,v.volume,v.muted]);
  assert.equal(media[0],1.5);
  assert.ok(Math.abs(media[1]-.325)<.01&&!media[2]);
  assert.ok(await page.locator('.tl-caption-overlay').isVisible());
  colorAt(pixels(await page.locator('.tl-frame').screenshot({animations:'disabled'})),frame);
}

module.exports={fixture};

if(require.main===module)(async()=>{
  const baseURL=process.env.YUKII_URL?.replace(/\/$/,'');
  assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use a temporary local editor, not the workspace service');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1640,height:1020},serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const id=await fixture(page);
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      return (await response.json()).document.timeline;
    }
    const before=await save();
    const dialog=page.locator('#retime[open]'),ui=name=>dialog.locator('.rt-'+name);
    await page.click('#timeline [data-action=retime]');
    await ui('fit').check();
    assert.ok(!await ui('motion').isChecked());
    assert.match(await ui('error').textContent(),/转场|连续静态图片/);
    assert.ok(await ui('apply').isDisabled());
    await ui('motion').check();
    await ui('end').fill('33000');
    assert.match(await ui('error').textContent(),/速度.*0\.25.*4/);
    assert.ok(await ui('apply').isDisabled());
    await ui('end').fill('1000');
    assert.match(await ui('error').textContent(),/转场/);
    assert.ok(await ui('apply').isDisabled());
    await ui('end').fill('4750');
    const row=i=>dialog.locator('.rt-row[data-index="'+i+'"]');
    assert.equal(await row(1).locator('.rt-speed').textContent(),'2× → 1.5×');
    assert.match(await row(1).locator('.rt-source').innerText(),/00:00\.500.*00:04\.625/);
    for(const [i,n] of [[1,43],[2,97]]){
      const label=await row(i).locator('.rt-transition').innerText();
      assert.ok(label.includes('中点第 '+n+' 帧'),label);
    }
    await ui('apply').click();
    await dialog.waitFor({state:'hidden'});
    const updated=await save(),expected=structuredClone(before);
    for(const [i,duration] of [2,2.75,1].entries())expected.clips[i].duration=duration;
    expected.clips[1].speed=1.5;
    for(const [i,[start,end]] of [[.25,1],[1.75,2.875],[4,4.75]].entries())
      Object.assign(expected.captions[i],{start,end});
    assert.deepEqual(updated,expected);
    const clip=updated.clips[1];
    assert.equal(clip.start+clip.speed*clip.duration,4.625);
    await page.click('#undo');
    assert.deepEqual(await save(),before);
    await page.click('#redo');
    assert.deepEqual(await save(),updated);
    await page.reload({waitUntil:'networkidle'});
    if(await page.isHidden('#timeline'))await page.click('#cut');
    assert.deepEqual(await save(),updated);
    const frames=await watchFrames(page);
    await preview(page,1,42,.875,frames);
    await preview(page,2,96,4.25,frames);
    await frames.dispose();
    await verifyMovie(page);
    assert.deepEqual(errors,[]);
    console.log('PASS mixed retime, 114 frames, transition midpoints, source trim, audio pitch and gain');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
