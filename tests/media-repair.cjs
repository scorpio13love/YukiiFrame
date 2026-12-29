// Run via tools/test_browser.py, with its isolated editor and byte-for-byte fixtures.
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {join,dirname}=require('node:path');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  const fixture=process.env.YUKII_TEST_REPAIR;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821'&&fixture);
  const {assets,data,archive}=JSON.parse(await readFile(fixture,'utf8'));
  const [red,blue,green,extra]=assets;
  const bytes=i=>Buffer.from(data[i],'base64');
  const backup={name:'older.yukii.zip',mimeType:'application/zip',
    buffer:await readFile(join(dirname(fixture),archive))};
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1410,height:870}});
    const errors=[],writes=[],confirmations=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if(/\/recover(-bundle)?\?/.test(r.url()))writes.push(r.headers());
      if(r.method()==='POST'&&/\/api\/(bundles|jobs)/.test(r.url()))errors.push('Unexpected import or generation');
    });
    let accept=false;
    page.on('dialog',async d=>{
      confirmations.push(d.message());
      if(accept)await d.accept();else await d.dismiss();
    });
    page.setDefaultTimeout(12000);
    await page.addInitScript(()=>{window.showSaveFilePicker=async()=>({});});
    const G=await import('../web/graph.js');
    const doc=G.createDocument(true);
    doc.assets=[red,blue,green];
    doc.assetInfo[red.url]={name:'修订后的第一镜',favorite:true,tags:['当前剪辑']};
    const original=G.addNode(doc,'asset',45,70,{asset:red});
    doc.timeline={width:320,height:180,fps:24,clips:[green,red].map((v,i)=>({
      id:'shot'+i,kind:'image',url:v.url,assetId:v.id,name:v.name,start:0,duration:.5,
      ...(i?{originNodeId:original.id}:{})
    })),audio:[]};
    async function json(response){
      if(!response.ok())throw Error(await response.text());
      return response.json();
    }
    const {id}=await json(await page.request.post('/api/projects',{data:{title:'After revisions',document:doc}}));
    const url='/api/projects/'+id;
    const read=async()=>json(await page.request.get(url));
    const count=async()=>(await json(await page.request.get('/api/projects'))).projects.length;
    const total=await count();
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const dialog=page.locator('#mediaCheck');
    const ready=mode=>page.locator('#mediaCheck[data-mode='+mode+'] .mh-deep:visible').waitFor();
    const states=()=>dialog.locator('.mh-row').evaluateAll(rows=>rows.map(r=>r.dataset.state).sort());
    const before=await read();
    await page.click('#assets');
    await page.click('.lib-check');
    await ready('quick');
    assert.deepEqual(await states(),['missing','ready','ready']);
    await page.click('.mh-deep');
    await ready('deep');
    assert.deepEqual(await states(),['changed','changed','missing']);
    await page.setViewportSize({width:355,height:645});
    assert.ok(await dialog.evaluate(d=>[d,...d.querySelectorAll('.mh-body,.mh-list,footer')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    await page.setViewportSize({width:1410,height:870});
    await page.setInputFiles('.mh-zip',backup);
    assert.equal(confirmations.length,1);
    assert.match(confirmations[0],/recovery\//);
    assert.equal(writes.length,0);
    assert.deepEqual(await (await page.request.get(red.url)).body(),bytes(3));
    await page.click('.mh-close');
    // A failed download should lead back to the same saved edit in deep mode.
    await page.click('#projects');
    await page.getByRole('button',{name:'导出项目包',exact:true}).click();
    await page.click('.transfer-check');
    await ready('deep');
    assert.deepEqual(await states(),['changed','changed','missing']);
    accept=true;
    const pick=dialog.locator('.mh-row').filter({hasText:'修订后的第一镜'}).locator('.mh-pick');
    await pick.check();
    await page.fill('.mh-query','limegreen');
    await dialog.locator('.mh-selected').filter({hasText:'1'}).waitFor();
    await page.fill('.mh-query','');
    assert.ok(await pick.isChecked());
    // The valid but unchecked missing file comes first in the selection.
    await page.setInputFiles('.mh-files',[
      {name:'not-selected.png',mimeType:'image/png',buffer:bytes(2)},
      {name:'alternate.png',mimeType:'image/png',buffer:bytes(0)}]);
    await dialog.locator('.mh-log').filter({hasText:'已找回 1'}).waitFor();
    assert.deepEqual(await states(),['changed','missing','verified']);
    assert.equal((await page.request.get(green.url)).status(),404);
    await page.setInputFiles('.mh-zip',backup);
    await dialog.locator('.mh-log').filter({hasText:'已找回 2'}).waitFor();
    assert.deepEqual(await states(),['verified','verified','verified']);
    assert.equal(confirmations.length,3);
    assert.equal(writes.length,3);
    assert.equal(writes[0]['x-yukii-missing'],'-');
    assert.equal(writes[0]['x-yukii-repair'],red.id);
    assert.equal(writes[2]['x-yukii-repair'],blue.id);
    assert.equal(writes[2]['x-yukii-missing'],green.id);
    assert.equal(await count(),total);
    assert.deepEqual(await read(),before);
    assert.equal((await page.request.get(extra.url)).status(),404);
    for(let i=0;i<3;i++)assert.deepEqual(await (await page.request.get(assets[i].url)).body(),bytes(i));
    await page.click('.mh-close');
    await page.waitForFunction(()=>{
      const img=document.querySelector('.reference img');
      if(!img?.naturalWidth)return false;
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(img,0,0);
      const [red,,blue]=ctx.getImageData(0,0,1,1).data;
      return red>200&&blue<90;
    });
    const packed=await page.request.get(url+'/bundle?version='+before.version);
    assert.equal(packed.status(),200);
    assert.equal(packed.headers()['content-type'],'application/zip');
    assert.deepEqual(errors,[]);
    console.log('Deep audit, cancel, retry from package failure, individual and ZIP repair, refreshed pixels and unchanged edit passed');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
