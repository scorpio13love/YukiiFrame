/** Cross-project templates must carry the recipe but never the source assets. */
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1520,height:970},serviceWorkers:'block'});
  const errors=[],jobs=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if(r.method()==='POST'&&/^\/api\/(jobs|runs)(\/|$)/.test(new URL(r.url()).pathname))jobs.push(r.url());
  });
  let localModel='source';
  await page.route('**/api/models**',r=>r.fulfill({json:{models:[
    {id:localModel,name:'Local '+localModel,kind:'SD',ready:true,capability:'image'},
    {id:'motion',name:'Video',kind:'SVD',ready:true,capability:'video'}
  ],gpu:{name:'Test device',free_mb:0,total_mb:0}}}));
  const button=name=>page.getByRole('button',{name,exact:true});
  const list=async()=>(await (await page.request.get('/api/templates')).json()).templates;
  const ready=()=>page.waitForSelector('#templateLibrary[open]:not([aria-busy]) .tpl-insert');
  async function project(name){
    await page.click('#projects');
    await button(name).click();
    await page.waitForSelector(name==='空白项目'?'#empty:visible':'.node.gen');
  }
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await page.request.get('/api/projects/'+id)).json();
  }
  async function load(buffer){
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.click('.tpl-import')]);
    const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/templates/validate')),
      chooser.setFiles({name:'scene.json',mimeType:'application/json',buffer})]);
    return res.status();
  }
  async function download(){
    await page.click('.tpl-export');
    const [item]=await Promise.all([page.waitForEvent('download'),page.click('.tpl-download')]);
    assert.match(item.suggestedFilename(),/\.yukii-template\.json$/);
    return readFile(await item.path());
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await project('分镜模板');
    const source=await save();
    assert.equal(source.document.nodes.length,9);
    const group=page.locator('#groups [data-group]');
    await group.click({button:'right'});
    await button('存为模板').click();
    await page.waitForSelector('.tpl-prompts');
    assert.equal(await page.isChecked('.tpl-prompts'),false);
    assert.deepEqual(await page.locator('.tp-prompt-text').allTextContents(),['（空）','（空）']);
    await page.check('.tpl-prompts');
    assert.match(await page.locator('.tp-prompt-text').first().textContent(),/dawn/);
    await page.uncheck('.tpl-prompts');
    await page.fill('.tpl-name','两种光线');
    await page.click('.tpl-submit');
    await ready();
    assert.ok(await page.isDisabled('.tpl-insert'),'reference must be bound before insertion');
    assert.equal(await page.locator('.tp-node').count(),7);
    assert.equal(await page.locator('.tp-image').count(),1);
    const bytes=await download();
    const data=JSON.parse(bytes);
    assert.equal(data.name,'两种光线');
    assert.equal(data.groups.length,1);
    assert.equal(data.groups[0].ids.length,6);
    assert.deepEqual(data.nodes.filter(n=>n.type==='text').map(n=>n.prompt),['','']);
    assert.doesNotMatch(bytes.toString(),/dawn|twilight|model|versions|\/api\/|\/outputs\/|source|pinned|pending/i);
    assert.ok(source.document.nodes.every(n=>!bytes.includes(n.id)));
    const before=(await list()).length;
    const invalid=structuredClone(data);
    invalid.nodes[0].url='/api/assets/test';
    assert.equal(await load(Buffer.from(JSON.stringify(invalid))),400);
    const duplicate=bytes.toString().replace('{"format":','{"format":"bad","format":');
    assert.notEqual(duplicate,bytes.toString());
    assert.equal(await load(Buffer.from(duplicate)),400);
    assert.equal((await list()).length,before);
    await page.click('.tpl-close');
    assert.deepEqual((await save()).document.nodes,source.document.nodes);

    await project('空白项目');
    localModel='target';
    const blank=await save();
    assert.notEqual(blank.id,source.id);
    await page.reload({waitUntil:'networkidle'});
    await page.click('#projects');
    await page.click('#panel .tpl-projects');
    await ready();
    assert.equal(await load(bytes),200);
    await page.waitForSelector('.tpl-submit');
    assert.equal((await list()).length,before);
    await page.fill('.tpl-name','新项目 · 两种光线');
    await page.click('.tpl-submit');
    await ready();
    assert.equal((await list()).length,before+1);
    await page.click('.tpl-rename');
    await page.fill('.tpl-name',' <b>日出与日落</b> ');
    await page.locator('.tpl-name').press('Enter');
    await ready();
    assert.equal(await page.textContent('.tpl-heading strong'),'<b>日出与日落</b>');
    assert.equal(await page.locator('.tpl-heading b').count(),0);
    await page.fill('.tpl-query','日落');
    assert.equal(await page.locator('.tpl-entry').count(),1);
    const picture=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=80;c.height=40;
      const ctx=c.getContext('2d');ctx.fillStyle='#62cdb6';ctx.fillRect(0,0,80,40);
      return c.toDataURL().split(',')[1];
    });
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.click('.tp-upload')]);
    await picker.setFiles({name:'shared.png',mimeType:'image/png',buffer:Buffer.from(picture,'base64')});
    await page.waitForSelector('.tpl-insert:enabled');
    const texts=page.locator('.tp-prompt');
    await texts.first().fill('morning haze');
    await texts.last().fill('late evening');
    const url=await page.inputValue('.tp-image');
    const exported=JSON.parse(await download());
    assert.equal(exported.name,'<b>日出与日落</b>');
    assert.deepEqual(exported.nodes,data.nodes,'export must exclude uncommitted project inputs');
    await page.fill('.tpl-query','');
    await page.locator('.tpl-entry').filter({hasText:'两种光线'}).click();
    await ready();
    assert.equal(await texts.first().inputValue(),'');
    assert.ok(await page.isDisabled('.tpl-insert'));
    await page.locator('.tpl-entry').filter({hasText:'日出与日落'}).click();
    await ready();
    assert.equal(await texts.first().inputValue(),'morning haze');
    assert.equal(await page.inputValue('.tp-image'),url);
    await page.setViewportSize({width:390,height:760});
    await page.waitForFunction(()=>document.querySelector('.tpl-content').clientWidth<400);
    for(const selector of ['#templateLibrary','.tpl-body','.tpl-detail','.tpl-content','.tpl-footer']){
      assert.ok(await page.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector);
    }
    await page.click('.tpl-insert');
    await page.setViewportSize({width:1520,height:970});
    await page.waitForSelector('#empty',{state:'hidden'});
    const first=await save(), doc=first.document;
    assert.equal(doc.nodes.length,7);
    assert.equal(doc.assets.length,1);
    assert.equal(doc.groups.length,1);
    assert.equal(doc.groups[0].ids.length,6);
    assert.deepEqual(doc.nodes.filter(n=>n.type==='text').map(n=>n.prompt),['morning haze','late evening']);
    const asset=doc.nodes.find(n=>n.type==='asset');
    assert.equal(doc.assets[0].url,asset.asset.url);
    assert.equal(doc.edges.filter(e=>e.from===asset.id&&e.port==='image').length,2);
    for(const n of doc.nodes.filter(n=>n.type==='gen')){
      assert.equal(n.model,'target');
      assert.deepEqual(n.versions,[]);
    }
    await page.click('#undo');
    assert.equal((await save()).document.assets.length,0);
    await page.waitForSelector('#empty:visible');
    await page.click('#redo');
    assert.deepEqual((await save()).document.nodes,doc.nodes);
    await page.click('#templates');
    await ready();
    assert.equal(await page.inputValue('.tp-image'),asset.asset.url);
    assert.equal(await texts.first().inputValue(),'');
    await page.click('.tpl-insert');
    const again=(await save()).document;
    assert.equal(again.nodes.length,14);
    assert.equal(again.assets.length,1);
    assert.equal(new Set(again.nodes.map(n=>n.id)).size,14);
    const prior=new Set(doc.nodes.map(n=>n.id));
    assert.ok(again.edges.every(e=>prior.has(e.from)===prior.has(e.to)));
    assert.deepEqual(again.nodes.slice(0,7),doc.nodes);
    await page.click('#templates');
    await ready();
    await page.click('.tpl-delete');
    await button('取消').click();
    assert.equal((await list()).length,before+1);
    await page.click('.tpl-delete');
    await page.click('.tpl-confirm-delete');
    await ready();
    assert.equal((await list()).length,before);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#templateLibrary',{state:'detached'});
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.locator('.node').count(),14);
    const saved=await save();
    const bundle=await page.request.get('/api/projects/'+saved.id+'/bundle?version='+saved.version);
    assert.equal(bundle.status(),200);
    assert.equal((await page.request.post('/api/bundles',{headers:{'Content-Type':'application/zip'},
      data:await bundle.body()})).status(),201);
    assert.deepEqual(jobs,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS template privacy, file validation, slot upload, rebinding, insertion, undo and portable graph');
  }catch(e){
    console.error(errors,await page.locator('.tpl-message').allTextContents());
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
