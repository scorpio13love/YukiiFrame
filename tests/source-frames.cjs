/** Pick a VFR frame, make a shot, then return to the original marks. No model is run. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {source,identify,visibleFrame}=require('./variable.cjs');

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
    page.on('request',request=>{
      if(request.method()==='POST'&&/\/api\/(jobs|runs)(\/|$)/.test(request.url()))errors.push(request.url());
    });
    async function ok(response){
      if(!response.ok())throw Error(await response.text());
      return response.json();
    }
    const {createDocument,addNode}=await import('../web/graph.js');
    const video=await ok(await page.request.post('/api/assets',{data:source(),
      headers:{'Content-Type':'video/mp4','X-File-Name':'source.mp4'}}));
    const doc=createDocument(true);
    doc.assets.push(video);
    const origin=addNode(doc,'asset',0,0,{asset:video});
    const {id}=await ok(await page.request.post('/api/projects',{data:{title:'Frame source',document:doc}}));
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      return (await ok(await page.request.get('/api/projects/'+id))).document;
    };
    const dialog=page.locator('#selects');
    const open=async selector=>{
      await page.locator(selector).last().click();
      await page.waitForSelector('.sl-first:enabled');
    };
    const action=async cls=>{
      await page.click('.sl-'+cls);
      await dialog.waitFor({state:'detached'});
      return save();
    };
    const marks=async()=>{
      assert.equal(await page.inputValue('.sl-first'),'3');
      assert.equal(await page.inputValue('.sl-last'),'4');
    };
    async function extracted(still,number){
      assert.equal(still.frameSource.assetId,video.id);
      assert.deepEqual(still.frameSource.selection,{first:2,last:3,start:.375,end:2,index:number-1,originNodeId:origin.id});
      const sample=await page.evaluate(async url=>{
        const img=await createImageBitmap(await (await fetch(url)).blob());
        const ctx=document.createElement('canvas').getContext('2d');
        ctx.drawImage(img,0,0);
        return [img.width,img.height,...ctx.getImageData(80,45,1,1).data];
      },still.asset.url);
      assert.deepEqual(sample.slice(0,2),[160,90]);
      assert.equal(identify(sample.slice(2),'Saved PNG'),number);
    }
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const before=await save();
    await open('.pick-ranges');
    await page.fill('.sl-first','3');
    await page.fill('.sl-last','4');
    await page.click('.sl-add');
    assert.ok(await page.locator('.sl-continue').isHidden());
    await page.click('.sl-remove');
    await marks();
    // The same selection must remain available after a failed save.
    await page.route('**/api/assets',r=>r.fulfill({status:503,json:{error:'Try again'}}),{times:1});
    await page.click('.sl-grab-first');
    await dialog.locator('.sl-error').filter({hasText:'Try again'}).waitFor();
    await marks();
    const first=await action('grab-first');
    assert.equal(first.nodes.length,2);
    await extracted(first.nodes[1],3);
    await page.reload({waitUntil:'networkidle'});
    await open('.reopen-range');
    await marks();
    await visibleFrame(dialog.locator('.sl-video'),3);
    const last=await action('grab-last');
    await extracted(last.nodes[2],4);
    await open('.reopen-range');
    await marks();
    await visibleFrame(dialog.locator('.sl-video'),4);
    const shot=await action('continue');
    assert.equal(shot.nodes.length,6);
    assert.equal(shot.assets.length,3,'Two PNGs of the same frame share their file');
    assert.deepEqual(shot.timeline,before.timeline);
    assert.deepEqual(shot.pending,{});
    const [still,gen,result]=shot.nodes.slice(-3);
    await extracted(still,4);
    assert.equal(gen.video,true);
    assert.equal(result.type,'result');
    assert.ok(shot.edges.some(e=>e.from===still.id&&e.to===gen.id&&e.port==='image'));
    assert.ok(shot.edges.some(e=>e.from===gen.id&&e.to===result.id&&e.port==='result'));
    assert.deepEqual(new Set(shot.groups.at(-1).ids),new Set([still.id,gen.id,result.id]));
    await page.click('#undo');
    assert.deepEqual((await save()).nodes,last.nodes);
    await page.click('#redo');
    assert.deepEqual((await save()).nodes,shot.nodes);
    await open('.reopen-range');
    await marks();
    await page.click('.sl-reset');
    assert.equal(await page.inputValue('.sl-last'),'9');
    // A cancelled HTTP upload cannot attach a still to this or a later project.
    let intercepted,release;
    const started=new Promise(resolve=>{intercepted=resolve;});
    const blocked=new Promise(resolve=>{release=resolve;});
    await page.route('**/api/assets',async route=>{
      intercepted();
      await blocked;
      await route.abort();
    },{times:1});
    await page.click('.sl-grab-first');
    await started;
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    release();
    assert.deepEqual((await save()).nodes,shot.nodes);
    await page.route('**/api/video-index',r=>r.fulfill({json:{edges_us:[0,10,5],variable:true}}));
    await open('.reopen-range');
    assert.match(await page.textContent('.sl-rate'),/估算/);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors,[]);
    console.log('PASS selected VFR PNG pixels, retry, marks, continuation, undo, cancel and timing fallback');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
