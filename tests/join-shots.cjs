/** Exercise a saved continuation with a VFR source, without needing a model. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const {source,visibleFrame,identify}=require('./variable.cjs');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,windowsHide:true,timeout:25000,maxBuffer:8*1024*1024});
}
function continuation(){
  const frame=rgb=>Buffer.alloc(160*90*3,Buffer.from(rgb));
  return ffmpeg(['-f','rawvideo','-s','160x90','-pix_fmt','rgb24','-framerate','8','-i','pipe:0',
    '-an','-c:v','libx264','-threads','1','-bf','0','-pix_fmt','yuv420p',
    '-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    Buffer.concat([frame([220,25,30]),...Array(13).fill(frame([15,200,50]))]));
}

// Stand-alone review against the same uploaded assets; no model or timeline mutation.
async function recovery(page,source,take){
  await page.route('**/join-recovery',r=>r.fulfill({contentType:'text/html',
    body:'<!doctype html><link rel="stylesheet" href="/studio.css"><link rel="stylesheet" href="/join-shots.css">'}));
  await page.goto('/join-recovery');
  const original=page.locator('.js-shot[data-side=source]');
  const next=page.locator('.js-shot[data-side=take]');
  const hold=async url=>{
    let resume;
    const gate=new Promise(resolve=>{resume=resolve;});
    await page.route(url,async route=>{await gate;await route.continue();},{times:1});
    return resume;
  };
  const release=await hold(source.url);
  await page.evaluate(async({source,take})=>{
    const {openJoinShots}=await import('/join-shots.js');
    window.submitted=[];
    window.review=()=>openJoinShots({source,take,start:.375,end:2,fps:8,tailId:'tail',
      async submit(value){submitted.push(value);return true;}});
    review();
  },{source,take});
  await next.locator('.js-load').waitFor({state:'hidden'});
  assert.ok(await page.isDisabled('.js-apply'));
  await original.locator('.js-retry').waitFor({state:'visible',timeout:15000});
  assert.match(await original.locator('.js-load').textContent(),/原片/);
  assert.equal(await original.getAttribute('data-state'),'slow');
  release(); // A slow request can recover on its own, without a click.
  await page.waitForSelector('.js-apply:enabled');
  await visibleFrame(page.locator('.js-source'),4);
  await page.uncheck('.js-reuse');
  await page.check('.js-skip');
  await page.check('.js-dissolve');
  await page.fill('.js-duration','0.3125');

  // A decoder can also fail after the initial preview succeeded.
  await page.route('**/broken-take.mp4',r=>r.fulfill({contentType:'video/mp4',body:'not an MP4'}));
  await page.evaluate(()=>{
    window.good=document.querySelector('.js-source');
    window.old=document.querySelector('.js-take');
    old.src='/broken-take.mp4';
  });
  await next.locator('.js-retry').waitFor();
  assert.match(await page.textContent('.js-error'),/续拍/);
  assert.equal(await next.getAttribute('data-state'),'failed');
  assert.ok(await page.isDisabled('.js-apply'));
  const resume=await hold(take.url);
  await next.locator('.js-retry').click();
  assert.equal(await next.getAttribute('data-state'),'waiting');
  assert.ok(await page.isDisabled('.js-play'));
  assert.ok(await page.isDisabled('.js-apply'));
  assert.ok(await page.evaluate(()=>good===document.querySelector('.js-source')&&
    old!==document.querySelector('.js-take')&&!old.hasAttribute('src')));
  resume();
  await page.waitForSelector('.js-apply:enabled');
  await page.evaluate(()=>old.dispatchEvent(new Event('error')));
  await visibleFrame(page.locator('.js-take'),2);
  assert.ok(await page.isEnabled('.js-apply'));
  assert.equal(await page.textContent('.js-error'),'');
  assert.equal(await page.inputValue('.js-duration'),'0.3125');
  assert.deepEqual(await page.evaluate(()=>submitted),[]);
  await page.evaluate(()=>{const b=document.querySelector('.js-apply');b.click();b.click();});
  assert.deepEqual(await page.evaluate(()=>submitted),[
    {skip:.125,tailId:null,transition:{type:'dissolve',duration:.3125}}
  ]);

  const cancel=await hold(take.url);
  await page.evaluate(()=>{review();});
  await original.locator('.js-load').waitFor({state:'hidden'});
  assert.ok(await page.isDisabled('.js-apply'));
  await page.keyboard.press('Escape');
  await page.locator('#joinShots').waitFor({state:'detached'});
  cancel();
  assert.equal(await page.evaluate(()=>submitted.length),1);
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1580,height:980},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    async function ok(response){
      if(!response.ok())throw Error(await response.text());
      return response.json();
    }
    async function upload(name,data,type='video/mp4'){
      return ok(await page.request.post('/api/assets',{data,headers:{'Content-Type':type,'X-File-Name':name}}));
    }
    const G=await import('../web/graph.js');
    const video=await upload('source.mp4',source());
    const take=await upload('next.mp4',continuation());
    await recovery(page,video,take);
    const png=await upload('out.png',ffmpeg(['-i','pipe:0','-vf','trim=start_frame=3',
      '-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'],source()),'image/png');
    const doc=G.createDocument(true);
    doc.assets.push(video,png);
    const origin=G.addNode(doc,'asset',0,0,{asset:video});
    const frameSource={assetId:video.id,time:.5,selection:{first:2,last:3,index:3,start:.375,end:2,originNodeId:origin.id}};
    const still=G.addNode(doc,'asset',370,0,{asset:png,frameSource});
    const gen=G.addNode(doc,'gen',740,0,{video:true});
    const result=G.addNode(doc,'result',1110,0);
    G.connect(doc,still,gen);
    G.connect(doc,gen,result);
    const params={url:png.url,steps:12,seed:42,fps:8};
    G.record(doc,gen,{id:take.id,video_url:take.url},params,false,G.continuationCut(frameSource));
    let id;
    const open=async()=>{
      ({id}=await ok(await page.request.post('/api/projects',{data:{title:'Join',document:doc}})));
      await page.goto('/?project='+id,{waitUntil:'networkidle'});
    };
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      return (await ok(await page.request.get('/api/projects/'+id))).document;
    };
    const apply=async()=>{
      await page.click('.js-apply');
      await page.locator('#joinShots').waitFor({state:'detached'});
      return (await save()).timeline.clips;
    };
    const render=async()=>{
      await page.click('[data-action=export]');
      await page.waitForSelector('.tl-download:visible',{timeout:40000});
      const movie=await page.request.get(await page.getAttribute('.tl-download','href'));
      assert.ok(movie.ok());
      const pixels=ffmpeg(['-i','pipe:0','-an','-vf','crop=8:8','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],await movie.body());
      const stride=8*8*3;
      assert.equal(pixels.length%stride,0);
      return Array.from({length:pixels.length/stride},(_,i)=>pixels.subarray(i*stride,i*stride+3));
    };
    await open();
    const launch=async()=>{
      await page.click('.result .join-shots');
      await page.waitForSelector('.js-apply:enabled');
    };
    await launch();
    assert.ok(await page.locator('.js-reuse').isHidden());
    await visibleFrame(page.locator('.js-source'),4);
    await visibleFrame(page.locator('.js-take'),1);
    await page.click('.js-play');
    await page.waitForSelector('.js-playing');
    await page.keyboard.press('Escape');
    await page.locator('#joinShots').waitFor({state:'detached'});
    assert.equal((await save()).timeline?.clips?.length||0,0);
    await launch();
    const clips=await apply();
    assert.deepEqual(clips.map(c=>[c.assetId,c.originNodeId,c.start,c.duration]),[
      [video.id,origin.id,.375,1.625],[take.id,result.id,0,1.75]
    ]);
    await page.click('#undo');
    assert.equal((await save()).timeline?.clips?.length||0,0);
    await page.click('#redo');
    assert.deepEqual((await save()).timeline.clips,clips);
    const hard=await render();
    assert.deepEqual(hard.map((v,i)=>identify(v,'Hard cut '+i)),[
      ...Array(3).fill(3),...Array(36).fill(4),...Array(3).fill(1),...Array(39).fill(2)
    ]);

    // The new take has the same PNG but does not originate from a marked shot.
    doc.timeline={...(await save()).timeline,clips:[clips[0]]};
    G.record(doc,gen,{id:'different',video_url:take.url},{...params,seed:43},false,null);
    await open();
    assert.equal(await page.locator('.result .join-shots').count(),0);
    await page.click('.result .versions');
    assert.ok(await page.locator('.vp-join').isHidden());
    await page.locator('.vp-select').last().click();
    await page.click('.vp-join');
    await page.waitForSelector('.js-apply:enabled');
    assert.ok(await page.isChecked('.js-reuse'));
    await page.check('.js-skip');
    await visibleFrame(page.locator('.js-take'),2);
    await page.check('.js-dissolve');
    await page.fill('.js-duration','2');
    assert.ok(await page.isDisabled('.js-apply'));
    await page.fill('.js-duration','0.25');
    const joined=await apply();
    assert.equal(joined.length,2);
    assert.deepEqual(joined[0],clips[0]);
    const last=joined[1];
    assert.deepEqual([last.assetId,last.start,last.duration],[take.id,.125,1.625]);
    assert.deepEqual(last.transition,{type:'dissolve',duration:.25});
    await page.click('#undo');
    assert.deepEqual((await save()).timeline.clips,[clips[0]]);
    await page.click('#redo');
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual((await save()).timeline.clips,joined);
    if(!await page.isVisible('[data-action=export]'))await page.click('#cut');
    const blend=await render();
    assert.equal(blend.length,72);
    assert.equal(identify(blend[32],'Before dissolve'),4);
    assert.ok(blend[36][0]>35&&blend[36][0]<215,'partial blend');
    assert.equal(identify(blend[39],'After dissolve'),2);

    // The same operation is available with just two imported files, no model.
    doc.nodes=[origin,still];
    doc.edges=[];
    delete doc.timeline;
    const card=G.addNode(doc,'asset',740,0,{asset:take});
    await open();
    await page.click('.join-existing');
    assert.equal(await page.locator('.jp-item').count(),1);
    await page.fill('.jp-search','absent');
    assert.ok(await page.isDisabled('.jp-apply'));
    await page.fill('.jp-search','next');
    await page.click('.jp-apply');
    await page.check('.js-skip');
    await visibleFrame(page.locator('.js-take'),2);
    const imported=await apply();
    assert.deepEqual(imported.map(c=>[c.assetId,c.originNodeId,c.start]),[
      [video.id,origin.id,.375],[take.id,card.id,.125]
    ]);
    assert.equal((await save()).nodes.length,3);
    await page.click('#undo');
    assert.equal((await save()).timeline?.clips?.length||0,0);
    await page.reload({waitUntil:'networkidle'});
    await page.route('**/api/video-index',r=>r.fulfill({status:503,json:{error:'Unavailable'}}));
    await page.click('.join-existing');
    await page.click('.jp-apply');
    await page.waitForSelector('.js-apply:enabled');
    assert.ok(await page.isDisabled('.js-skip'));
    assert.equal((await apply())[1].start,0);
    // Reload a project whose generator was removed during an unfinished job.
    // Keep completed footage available for manual joins without restoring nodes.
    const task='9'.repeat(32);
    doc.nodes=[origin,still];
    doc.assets=[video,png];
    doc.pending={[gen.id]:{id:task,params,count:1,sourceCut:G.continuationCut(frameSource)}};
    await page.route('**/api/jobs/'+task,r=>r.fulfill({json:{
      id:task,status:'done',video_url:take.url,seed:42,progress:1
    }}));
    await open();
    const recovered=await save();
    assert.equal(recovered.nodes.length,2);
    assert.deepEqual(recovered.pending,{});
    assert.ok(recovered.assets.some(v=>v.id===task&&v.url===take.url));
    await page.click('.join-existing');
    await page.click('.jp-apply');
    assert.equal((await apply())[1].assetId,task);
    assert.deepEqual(errors,[]);
    console.log('Continuation review, VFR cuts, previous versions, tail reuse, undo and rendered RGB OK');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
