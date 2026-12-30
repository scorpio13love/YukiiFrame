/** Reopen an actual ZIP against a second, path-dependent inventory. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&new URL(baseURL).port!=='7821','Use an isolated server');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1650,height:1040},serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let moved=false;
  const pair=(capability,kind)=>['a','b'].map(suffix=>({
    id:capability+'-'+suffix+(moved&&suffix==='a'?'-moved':''),
    name:kind+' '+(moved?'a':suffix),kind,capability,ready:true,size_bytes:2**31
  }));
  await page.route('**/api/models',route=>route.fulfill({json:{
    models:[...pair('image','LCM'),...pair('video','SVD'),
      {id:'ph3',kind:'P-H3',name:'P-H3 Image',ready:true,capability:'image'}],gpu:{name:'Test'}
  }}));
  await page.route('**/api/jobs',route=>{
    if(route.request().method()==='GET')return route.continue();
    errors.push('Binding must never launch inference');
    return route.abort();
  });
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    const result=await page.request.get('/api/projects/'+id);
    assert.equal(result.status(),200);
    return result.json();
  }
  const main=page.locator('#genNode [data-ui=model]');
  const card=id=>page.locator('.mm-card[data-id="'+id+'"]');
  const issue=page.locator('.mm-missing [data-node=genNode]');
  async function create(name){
    await page.click('#create');
    await page.locator('#menu').getByText(name,{exact:true}).click();
    return page.locator('.gen [data-ui=model]').last().inputValue();
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    assert.equal(await main.inputValue(),'image-a');
    await page.click('#gpu');
    for(const id of ['image-b','video-b']){
      await card(id).locator('.mm-default').click();
      await card(id).locator('.mm-chosen').waitFor();
    }
    await page.keyboard.press('Escape');
    assert.equal(await main.inputValue(),'image-a');
    assert.equal(await create('图片生成'),'image-b');
    assert.equal(await create('图生视频'),'video-b');
    await page.click('#fit');
    const before=await save();
    assert.equal(before.document.nodes.find(n=>n.id==='genNode').modelName,'LCM a');
    const file=await page.request.get('/api/projects/'+before.id+'/bundle?version='+before.version);
    assert.equal(file.status(),200);
    moved=true;
    await page.click('#gpu');
    await page.locator('.mm-refresh').click();
    await issue.waitFor();
    assert.equal(await main.inputValue(),'image-a');
    const bundle=await page.request.post('/api/bundles',{
      data:await file.body(),headers:{'Content-Type':'application/zip'}
    });
    assert.equal(bundle.status(),201);
    const copy=await bundle.json();
    assert.notEqual(copy.id,before.id);
    await page.goto('/?project='+copy.id,{waitUntil:'networkidle'});
    assert.equal(await main.inputValue(),'image-a');
    assert.match(await main.locator('option:checked').innerText(),/原模型不可用.*LCM a/);
    assert.ok(await page.isDisabled('#genNode [data-ui=run]'));
    await page.click('#gpu');
    await card('image-b').locator('.mm-chosen').waitFor();
    const choice=issue.locator('select');
    assert.equal(await choice.inputValue(),'');
    assert.equal(await choice.locator('option').count(),4);
    assert.equal(new Set(await choice.locator('option').allTextContents()).size,4);
    assert.notEqual(await card('image-b').locator('.mm-name').innerText(),
      await card('image-a-moved').locator('.mm-name').innerText());
    assert.ok(await issue.locator('.mm-bind').isDisabled());
    await choice.selectOption('image-a-moved');
    await issue.locator('.mm-bind').click();
    await issue.waitFor({state:'detached'});
    assert.equal(await main.inputValue(),'image-a-moved');
    assert.ok(await page.isEnabled('#genNode [data-ui=run]'));
    await page.keyboard.press('Escape');
    await page.click('#undo');
    assert.equal(await main.inputValue(),'image-a');
    await page.click('#redo');
    assert.equal(await main.inputValue(),'image-a-moved');
    const after=await save();
    assert.deepEqual(after.document.nodes.map(n=>n.id==='genNode'?{...n,model:'image-a'}:n),copy.document.nodes);
    assert.deepEqual(after.document.edges,copy.document.edges);
    const steps=page.locator('#genNode [data-ui=steps]');
    await main.selectOption('ph3');
    assert.equal(await steps.inputValue(),'8');
    assert.ok(await steps.isDisabled());
    assert.ok(await page.locator('#genNode .stepper button').first().isDisabled());
    assert.equal((await save()).document.nodes.find(n=>n.id==='genNode').steps,8);
    await main.selectOption('image-b');
    assert.ok(await steps.isEnabled());
    assert.deepEqual(errors,[]);
    console.log('PASS per-capability defaults, project transfer, explicit model binding and undo');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
