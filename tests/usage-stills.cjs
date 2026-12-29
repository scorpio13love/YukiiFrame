/** Cancel an in-flight image probe, then replace a single use of a namesake.
 * Use tools/test_browser.py with an isolated project library. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function fixture(page){
  const {createDocument,addNode}=await import('../web/graph.js');
  const doc=createDocument(true);
  for(const color of ['red','lime','blue','orange']){
    const png=await page.evaluate(color=>{
      const canvas=document.createElement('canvas');
      canvas.width=160;canvas.height=90;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;
      ctx.fillRect(0,0,160,90);
      return canvas.toDataURL().split(',')[1];
    },color);
    const response=await page.request.post('/api/assets',{data:Buffer.from(png,'base64'),
      headers:{'Content-Type':'image/png','X-File-Name':'frame.png'}});
    assert.ok(response.ok(),await response.text());
    doc.assets.push(await response.json());
  }
  const historical=doc.assets.pop();
  const [red,,blue]=doc.assets;
  doc.assetInfo={[blue.url]:{name:'海岸 · 蓝调'}};
  const source=addNode(doc,'asset',0,0,{asset:red});
  // Two equally good references. Neither is a unique replacement source.
  addNode(doc,'asset',380,0,{asset:blue});
  addNode(doc,'asset',760,0,{asset:blue});
  const clip={kind:'image',assetId:red.id,url:red.url,name:red.name,
    originNodeId:source.id,start:0,duration:2};
  doc.timeline={width:1280,height:720,fps:24,audio:[],clips:[
    {...clip,id:'first',fit:'contain'},
    {...clip,id:'second',fit:'cover',camera:[{t:0,x:.2,y:.7,zoom:1.6}]},
    {id:'historic',url:historical.url,assetId:historical.id,name:'老镜头',kind:'image',start:0,duration:1},
  ]};
  const response=await page.request.post('/api/projects',{data:{title:'Image usage',document:doc}});
  assert.ok(response.ok(),await response.text());
  return {id:(await response.json()).id,assets:doc.assets,historical};
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1400,height:920},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const {id,assets:[red,slow,blue],historical}=await fixture(page);
    assert.equal(red.name,slow.name);
    assert.notEqual(red.url,slow.url);
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      const {document:{view,...doc}}=await response.json();
      return doc;
    };
    await page.route('**'+slow.url,async route=>{await gate;await route.continue();});
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.tl-clip[data-id=second]');
    const before=await save();
    const dialog=page.locator('#usageReview');
    const candidate=a=>dialog.locator('.ur-candidate[data-url="'+a.url+'"]');
    const open=async()=>{
      await page.click('.tl-clip[data-id=second]');
      await page.click('.tl-usage');
      await dialog.waitFor();
      assert.equal(await dialog.locator('.ur-row').count(),2);
      assert.equal(await dialog.locator('.ur-check:checked').count(),1);
      assert.ok(await dialog.locator('[data-key="clips:1"] .ur-check').isChecked());
      assert.ok(await dialog.locator('.ur-apply').isDisabled());
      assert.equal(await candidate(red).count(),0);
      assert.equal(await candidate(blue).count(),1);
    };

    await open();
    await page.fill('.ur-search','FRAME.PNG');
    const requested=page.waitForRequest(r=>r.url()===baseURL+slow.url);
    await candidate(slow).click();
    await requested;
    assert.equal(await candidate(slow).getAttribute('aria-pressed'),'true');
    assert.equal(await page.getAttribute('.ur-target img','src'),slow.url);
    await page.click('.ur-apply');
    await page.waitForSelector('.ur-apply:disabled:has-text("检查中")');
    await page.click('.ur-cancel');
    await dialog.waitFor({state:'hidden'});
    release();
    // Wait for a real, successful decode of the previously held URL. No sleep
    // or playback clock determines when the cancelled probe can finish.
    await page.evaluate(async url=>{
      const image=new Image();
      image.src=url;
      await image.decode();
    },slow.url);
    assert.deepEqual(await save(),before);
    assert.ok(await page.locator('#undo').isDisabled());

    await open();
    await page.fill('.ur-search','蓝调');
    assert.ok(await candidate(slow).isHidden());
    await candidate(blue).click();
    await dialog.locator('.ur-target img').evaluate(img=>img.decode());
    assert.equal(await candidate(blue).getAttribute('aria-pressed'),'true');
    await page.click('.ur-apply');
    await dialog.waitFor({state:'hidden'});
    const expected=structuredClone(before);
    const second=expected.timeline.clips[1];
    Object.assign(second,{assetId:blue.id,url:blue.url,name:'海岸 · 蓝调'});
    delete second.originNodeId;
    assert.deepEqual(await save(),expected);
    await page.setViewportSize({width:840,height:840});
    await page.click('#assets');
    await page.waitForSelector('.lib-usage-filter');
    assert.ok(await page.locator('.lib-usage-filter').evaluate(select=>{
      const rect=select.getBoundingClientRect(),panel=select.closest('#panel').getBoundingClientRect();
      return rect.width>0&&rect.left>=Math.max(0,panel.left)-1&&rect.right<=Math.min(innerWidth,panel.right)+1;
    }),'Usage filter must fit the narrow library panel');
    // A job added directly from history may have no asset record or node.
    // Removing the last occurrence must not make the original unreachable.
    await page.setViewportSize({width:1400,height:920});
    await page.locator('.lib-card').filter({hasText:'老镜头'}).locator('.lib-usage').click();
    await candidate(blue).click();
    await page.click('.ur-apply');
    await dialog.waitFor({state:'hidden'});
    const changed=await save();
    assert.equal(changed.timeline.clips[2].url,blue.url);
    assert.equal(changed.assets.filter(a=>a.url===historical.url).length,1);
    await page.click('#undo');
    assert.deepEqual(await save(),expected);
    await page.click('#redo');
    assert.deepEqual(await save(),changed);
    await page.reload({waitUntil:'networkidle'});
    await page.click('.tl-clip[data-id=historic]');
    await page.click('.tl-usage');
    await candidate(historical).click();
    await page.click('.ur-apply');
    await dialog.waitFor({state:'hidden'});
    const restored=await save();
    assert.deepEqual(restored.timeline,expected.timeline);
    assert.deepEqual(restored.assets,changed.assets);
    assert.deepEqual(errors,[]);
    console.log('Image probe cancellation, duplicate names, aliases and ambiguous canvas references passed.');
  }finally{release();await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
