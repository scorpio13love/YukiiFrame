/** Primary edit groups, cross-track trim snap, camera curves and project round trip. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1510,height:960}});
  const l=s=>page.locator(s),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(9000);
  try{
    const G=await import('../web/graph.js'),doc=G.createDocument(true);
    const picture=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=640;c.height=320;
      const ctx=c.getContext('2d');
      const gradient=ctx.createLinearGradient(0,0,640,320);
      gradient.addColorStop(0,'#072548');gradient.addColorStop(1,'#1faa91');
      ctx.fillStyle=gradient;ctx.fillRect(0,0,640,320);
      ctx.fillStyle='#ffd597';ctx.beginPath();ctx.arc(362,127,47,0,Math.PI*2);ctx.fill();
      ctx.fillStyle='#10253b';ctx.fillRect(0,172,640,148);
      return c.toDataURL().split(',')[1];
    });
    const asset=await (await page.request.post('/api/assets',{data:Buffer.from(picture,'base64'),headers:{'Content-Type':'image/png'}})).json();
    doc.assets.push(asset);
    const clips=['序幕','起风','浪潮','尾声'].map(name=>({kind:'image',name,url:asset.url,assetId:asset.id,
      start:0,id:randomUUID(),duration:1,fit:'cover'}));
    doc.timeline={clips,audio:[],width:640,height:360,fps:24,captions:[{id:randomUUID(),start:.5,end:1.5,text:'海岸',position:'bottom',style:'plain'}]};
    const response=await page.request.post('/api/projects',{data:{title:'Editorial',document:doc}});
    assert.ok(response.ok(),await response.text());
    const {id}=await response.json();
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const strip=l('.tl-visual .tl-clip');
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return (await page.request.get('/api/projects/'+id)).json();
    };
    await strip.first().click();await strip.nth(1).click({modifiers:['Shift']});
    assert.equal(await l('.tl-in-range').count(),2);
    await page.click('.tl-join');
    assert.equal(await l('.tl-linked').count(),2);
    await page.click('[data-action=right]');
    const seq=(await save()).document.timeline;
    assert.deepEqual(seq.clips.map(c=>c.name),['浪潮','序幕','起风','尾声']);
    assert.ok(seq.clips[1].editGroup&&seq.clips[1].editGroup===seq.clips[2].editGroup);
    await page.click('#undo');await page.click('#redo');
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    assert.equal(await l('.tl-linked').count(),2);
    const b=await strip.first().boundingBox(),h=await strip.first().locator('[data-trim=right]').boundingBox();
    const x=h.x+h.width/2,y=h.y+h.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+(b.width+2)*.5+3,y,{steps:6});
    assert.equal(await l('.tl-snap-guide').count(),1);
    await page.keyboard.down('Alt');assert.equal(await l('.tl-snap-guide').count(),0);
    await page.keyboard.up('Alt');await page.mouse.up();
    assert.equal((await save()).document.timeline.clips[0].duration,1.5);
    await strip.first().click();await page.click('.tl-camera');
    await page.click('.cam-push');await page.selectOption('.cam-curve select','smooth');
    if(process.env.YUKII_EDIT_CAPTURE)await page.screenshot({path:'.local/curve.png'});
    await page.click('.cam-apply');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:30000});
    const final=await save();
    assert.deepEqual(final.document.timeline.clips[0].camera[0].ease,[0,1]);
    assert.ok(final.document.exports[0].sequence.clips[1].editGroup);
    const zip=await page.request.get('/api/projects/'+id+'/bundle?version='+final.version);
    assert.ok(zip.ok(),zip.statusText());
    const restored=await page.request.post('/api/bundles',{data:await zip.body(),headers:{'Content-Type':'application/zip'}});
    assert.equal(restored.status(),201,await restored.text());
    assert.deepEqual((await restored.json()).document.timeline,final.document.timeline);
    await strip.nth(1).click();await page.click('.tl-join');
    assert.equal(await l('.tl-linked').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS group movement, undo, snap, camera curve, export and ZIP');
  }catch(e){
    if(process.env.YUKII_EDIT_CAPTURE)await page.screenshot({path:'.local/edit-failed.png'});
    console.error(errors);throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
