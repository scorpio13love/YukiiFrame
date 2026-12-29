/** Persist a shot group's rough cut order without changing the canvas layout. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function fixture(page){
  const G=await import('../web/graph.js');
  const doc=G.createDocument();
  for(const color of ['red','blue']){
    const bytes=await page.evaluate(fill=>{
      const canvas=document.createElement('canvas');
      canvas.width=160;canvas.height=90;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=fill;ctx.fillRect(0,0,160,90);
      return canvas.toDataURL().split(',')[1];
    },color);
    const response=await page.request.post('/api/assets',{data:Buffer.from(bytes,'base64'),
      headers:{'Content-Type':'image/png','X-File-Name':color+'.png'}});
    assert.ok(response.ok(),await response.text());
    doc.assets.push(await response.json());
  }
  const [text,gen,result]=doc.nodes;
  const [red,blue]=doc.assets;
  gen.versions=[{...red},{...blue}];
  result.pinned=red.id;
  // The two cards intentionally share a file and display name. Their node IDs
  // are the only way to retain a swap between those two occurrences.
  const left=G.addNode(doc,'asset',0,550,{asset:blue});
  const right=G.addNode(doc,'asset',365,550,{asset:blue});
  const empty=G.addNode(doc,'result',750,550);
  G.connect(doc,left,gen);
  const initial=[right.id,text.id,left.id,gen.id,result.id,empty.id];
  const saved=[result.id,text.id,left.id,gen.id,right.id,empty.id];
  G.group(doc,new Set(initial),'蓝色镜头');
  doc.timeline={width:1280,height:720,fps:24,audio:[],clips:[{
    id:G.uid(),kind:'image',url:blue.url,assetId:blue.id,name:blue.name,start:0,duration:1,
  }]};
  const response=await page.request.post('/api/projects',{data:{title:'Group order',document:doc}});
  assert.ok(response.ok(),await response.text());
  return {id:(await response.json()).id,initial,saved,red,blue};
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1520,height:960},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[],jobs=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',req=>{
      if(req.method()==='POST'&&new URL(req.url()).pathname.startsWith('/api/jobs'))jobs.push(req.url());
    });
    const {id,initial,saved,red,blue}=await fixture(page);
    const [right,,left,,result]=initial;
    const read=async()=>{
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok(),await response.text());
      return (await response.json()).document;
    };
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return read();
    };
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const before=await save();
    const dialog=page.locator('#roughcut[open]');
    const row=key=>dialog.locator('.rc-item[data-node="'+key+'"]');
    const order=()=>dialog.locator('.rc-list > .rc-item').evaluateAll(items=>items.map(el=>el.dataset.node));
    const persist=dialog.locator('.rc-save-order');
    const close=async()=>{
      await dialog.locator('.rc-cancel').click();
      await dialog.waitFor({state:'hidden'});
    };
    const open=async expected=>{
      await page.locator('#groups [data-group]').click({button:'right'});
      await page.locator('#menu').getByText('按组内顺序粗剪',{exact:true}).click();
      await persist.waitFor();
      assert.deepEqual(await order(),expected);
    };
    function checkGroup(doc,ids){
      assert.deepEqual(doc.groups,[{...before.groups[0],ids}]);
      assert.deepEqual(doc.nodes,before.nodes);
      assert.deepEqual(doc.edges,before.edges);
      assert.deepEqual(doc.assets,before.assets);
    }
    function onlyOrder(doc,ids){
      checkGroup(doc,ids);
      assert.deepEqual(doc.timeline,before.timeline);
    }

    await open([right,left,result]);
    assert.equal(await persist.innerText(),'保存组内顺序');
    await row(left).locator('.rc-up').click();
    assert.deepEqual(await order(),[left,right,result]);
    assert.ok(await persist.isEnabled(),'a swap of two identical assets must be observable');
    await row(result).locator('.rc-remove').click();
    assert.ok(await persist.isDisabled());
    await close();
    onlyOrder(await save(),initial);
    assert.ok(await page.isDisabled('#undo'));

    await open([right,left,result]);
    await row(right).locator('.rc-down').click();
    await row(result).locator('.rc-up').click();
    await row(result).locator('.rc-up').click();
    assert.deepEqual(await order(),[result,left,right]);
    await persist.click();
    assert.ok(await dialog.isVisible());
    assert.ok(await persist.isDisabled());
    assert.equal(await persist.innerText(),'顺序已保存');
    assert.deepEqual(await order(),[result,left,right]);
    await row(left).locator('.rc-remove').click();
    assert.ok(await persist.isDisabled());
    await dialog.locator('.rc-reset').click();
    assert.deepEqual(await order(),[result,left,right],'reset uses the new saved order');
    await row(result).locator('.rc-down').click();
    assert.ok(await persist.isEnabled(),'unsaved moves are discarded on close');
    await close();
    onlyOrder(await save(),saved);
    await page.click('#undo');
    onlyOrder(await save(),initial);
    assert.ok(await page.isDisabled('#undo'),'one undo must restore the complete group order');
    await page.click('#redo');
    onlyOrder(await save(),saved);

    await page.reload({waitUntil:'networkidle'});
    onlyOrder(await read(),saved);
    await open([result,left,right]);
    await dialog.locator('.rc-duration').fill('1.25');
    await dialog.locator('.rc-submit').click();
    await dialog.waitFor({state:'hidden'});
    const edit=await save();
    checkGroup(edit,saved);
    const [head,...appended]=edit.timeline.clips;
    assert.deepEqual(head,before.timeline.clips[0]);
    assert.deepEqual(appended.map(c=>c.originNodeId),[result,left,right]);
    assert.deepEqual(appended.map(c=>c.url),[red.url,blue.url,blue.url]);
    assert.deepEqual(appended.map(c=>c.assetId),[red.id,blue.id,blue.id]);
    assert.ok(appended.every(c=>c.duration===1.25));
    assert.equal(new Set(appended.map(c=>c.id)).size,3);
    await page.click('#undo');
    onlyOrder(await save(),saved);
    assert.deepEqual(jobs,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS group media order, identical files, undo/redo, reload and rough cut origins');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
