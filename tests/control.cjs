/**
 * Local integration test for cancellation and image-port gestures. Requires Chrome,
 * Playwright, and a running YukiiFrame. The test saves one named project and an
 * image asset. Every generation, status, cancellation and job list request is mocked.
 */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');

async function mockJobs(page){
  const jobs=[], cancelled=[], unexpected=[];
  // Reuse a real inventory if possible. Empty installations can still test the UI.
  let probes=0;
  await page.route('**/api/models',async route=>{
    const response=await route.fetch();
    const body=await response.json();
    probes++;
    body.models.push({id:'probe-only',name:'Test SVD',kind:'SVD',capability:'video',size_bytes:0,
      checking:probes===1,ready:probes>1,reason:'正在检测 CUDA'});
    if(!body.models.some(m=>m.ready&&m.capability!=='video')){
      body.models.unshift({id:'test-only',name:'Mock SD',kind:'SD',ready:true});
    }
    return route.fulfill({response,json:body});
  });
  await page.route('**/api/jobs**',route=>{
    const request=route.request(),method=request.method();
    const path=new URL(request.url()).pathname;
    if(path==='/api/jobs'&&method==='GET')return route.fulfill({json:{jobs}});
    if(path==='/api/jobs'&&method==='POST'){
      const {prompt,seed}=request.postDataJSON();
      const job={id:'mock-'+(jobs.length+1),mode:'txt2img',status:'queued',prompt,seed,progress:0};
      jobs.push(job);
      return route.fulfill({status:202,json:job});
    }
    const job=jobs.find(j=>path==='/api/jobs/'+j.id||path==='/api/jobs/'+j.id+'/cancel');
    if(job&&method==='POST'&&path.endsWith('/cancel')){
      cancelled.push(job.id);
      job.cancel_requested=true;
      if(job.status==='queued')job.status='cancelled';
      return route.fulfill({json:job});
    }
    if(job&&method==='GET'&&!path.endsWith('/cancel')){
      if(job.cancel_requested)job.status='cancelled';
      else if(job.id==='mock-1')Object.assign(job,{status:'running',progress:0.35});
      return route.fulfill({json:job});
    }
    unexpected.push([method,path]);
    return route.fulfill({status:404,json:{error:'Unexpected test route'}});
  });
  return {jobs,cancelled,unexpected};
}

async function cancellation(page,mock){
  const cancel=page.locator('#genNode .cancel-task');
  async function idle(){
    await page.waitForSelector('#run:enabled');
    assert.ok(await cancel.isHidden());
    assert.equal((await page.textContent('#run')).trim(),'生成图片');
    assert.equal(mock.jobs.at(-1).status,'cancelled');
  }
  await page.click('#run');
  await page.locator('#run').filter({hasText:'35%'}).waitFor();
  assert.ok(await page.isDisabled('#run'));
  await cancel.click();
  await idle();
  await page.click('#run');
  await page.locator('#run').filter({hasText:'等待调度'}).waitFor();
  await page.click('#history');
  const row=page.locator('#panel [data-job="mock-2"]');
  await row.getByRole('button',{name:'取消任务'}).click();
  await idle();
  assert.deepEqual(mock.cancelled,['mock-1','mock-2']);
  assert.deepEqual(mock.unexpected,[]);
  await page.keyboard.press('Escape');
  await page.click('#history');
  await row.getByText(/已取消/).waitFor();
  assert.equal(await row.getByRole('button',{name:'取消任务'}).count(),0);
  await page.keyboard.press('Escape');
}

async function openInputMenu(page,selector='#imagePort'){
  const port=await page.locator(selector).boundingBox();
  assert.ok(port,'image input is visible');
  const end=await page.evaluate(()=>{
    for(let y=145;y<innerHeight-100;y+=55){
      for(let x=180;x<innerWidth-200;x+=90){
        const el=document.elementFromPoint(x,y);
        if(el?.closest('#canvas')&&!el.closest('.node,button,.frame,svg'))return {x,y};
      }
    }
  });
  assert.ok(end,'blank canvas location');
  await page.mouse.move(port.x+port.width/2,port.y+port.height/2);
  await page.mouse.down();
  await page.mouse.move(end.x,end.y,{steps:14});
  await page.mouse.up();
  await page.locator('#menu').waitFor();
}

async function chooseImage(page){
  await openInputMenu(page);
  const [chooser]=await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('#menu').getByText('导入图片并连接',{exact:true}).click(),
  ]);
  assert.equal(await chooser.element().getAttribute('id'),null,'the port uses a dynamic chooser');
  await chooser.setFiles({name:'端口回归.png',mimeType:'image/png',buffer:png});
}

async function imageInput(page){
  await chooseImage(page);
  const source=page.locator('#genNode #sourceImage');
  await source.waitFor();
  await source.evaluate(img=>img.decode());
  const url=await source.getAttribute('src');
  const id=await page.locator('.reference').getAttribute('id');
  assert.match(url,/\/api\/assets\/[a-f0-9]{64}$/);
  await openInputMenu(page,'.reference .out');
  await page.locator('#menu').getByText('连接到图生图',{exact:true}).waitFor();
  await page.keyboard.press('Control+z');
  await page.locator('#menu').waitFor({state:'hidden'});
  assert.equal(await page.locator('#menu button').count(),0);
  assert.equal(await page.locator('.reference').count(),0);
  assert.ok(await source.isHidden());
  await page.click('#redo');
  await source.waitFor();
  assert.equal(await source.getAttribute('src'),url);
  assert.equal(await page.locator('.reference').getAttribute('id'),id);

  await page.click('#clearInput');
  assert.ok(await source.isHidden());
  await openInputMenu(page);
  await page.locator('#menu').getByText('选择画布图片',{exact:true}).click();
  await page.locator('#panel .item').getByRole('button',{name:'连接为输入'}).click();
  await source.waitFor();
  assert.equal(await source.getAttribute('src'),url);
  assert.equal(await page.locator('.reference').count(),1);
  for(const restore of [false,true]){
    let resume;
    const started=new Promise(resolve=>{
      resume=resolve;
    });
    await page.route('**/api/assets',route=>resume(route),{times:1});
    await chooseImage(page);
    const upload=await started;
    await page.click('#clearInput');
    if(restore)await page.click('#undo');
    await upload.continue();
    await page.waitForFunction(()=>document.querySelectorAll('.reference').length===2);
    // A changed port stays empty. Undo restores the same edge, even though
    // its node is now a different JS object, so auto-connect should proceed.
    assert.equal(await source.isVisible(),restore);
    if(restore)assert.notEqual(await page.locator('.reference.used').getAttribute('id'),id);
    await page.click('#undo');
    if(!restore)await page.click('#undo');
    assert.equal(await page.locator('.reference.used').getAttribute('id'),id);
  }
  return id;
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1440,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const mock=await mockJobs(page);
    const title='控件回归 · '+Date.now();
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#gpu');
    await page.locator('#panel .item').filter({hasText:'Test SVD'}).getByRole('button',{name:'选用模型'}).waitFor();
    await page.keyboard.press('Escape');
    await page.fill('#title',title);
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    }
    await save();
    const id=await page.evaluate(()=>JSON.parse(localStorage.getItem('yukiiframe.current.v2')));
    assert.ok(id);
    console.log('Project:',title,id);
    await cancellation(page,mock);
    const ref=await imageInput(page);
    await save();
    const project=await (await page.request.get('/api/projects/'+id)).json();
    assert.equal(project.title,title);
    const doc=project.document;
    assert.deepEqual(doc.pending,{});
    const edges=doc.edges.filter(e=>e.port==='image');
    assert.equal(edges.length,1);
    assert.equal(edges[0].from,ref);
    assert.equal(edges[0].to,'genNode');
    await page.route('**/api/models',r=>r.fulfill({json:{
      editor_only:true,models:[],gpu:{name:'仅编辑模式',total_mb:0,free_mb:0}
    }}));
    await page.reload({waitUntil:'networkidle'});
    assert.ok(await page.isDisabled('#genNode [data-ui=model]'));
    assert.ok(await page.isDisabled('#genNode [data-ui=run]'));
    assert.ok(await page.isHidden('#genNode [data-ui=warning]'));
    await page.click('#gpu');
    assert.match(await page.locator('#panel').innerText(),/剪辑版可继续编辑和导出/);
    assert.equal(await page.locator('#unload').count(),0);
    assert.deepEqual(errors,[]);
    console.log('Node and history cancellation, file chooser, auto-connect, undo, redo and reuse passed.');
  }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
