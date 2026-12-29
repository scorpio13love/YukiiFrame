/** Lost submission receipts. Run with the isolated service in tools/test_browser.py. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const baseURL=process.env.YUKII_URL;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');

async function check(browser,count){
  const page=await browser.newPage({baseURL,viewport:{width:1440,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const batch=count>1, endpoint=batch?'/api/jobs/batch':'/api/jobs';
  const receipts=[],polls=[],errors=[];
  const prompt='receipt recovery '+count, seed=2147483647;
  let jobs=[],posts=0,editorOnly=false,offline=batch,release,accept;
  const hold=new Promise(resolve=>{release=resolve});
  const queued=new Promise(resolve=>{accept=resolve});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/models**',route=>route.fulfill({json:{
    editor_only:editorOnly,
    models:editorOnly?[]:[{id:'offline',name:'Offline SD',kind:'SD',ready:true,capability:'image'}],
    gpu:{name:'Offline test',total_mb:0,free_mb:0},
  }}));
  await page.route('**/outputs/*.png',route=>route.fulfill({contentType:'image/png',body:png}));
  await page.route('**/api/jobs**',async route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    if(req.method()==='POST'&&['/api/jobs','/api/jobs/batch'].includes(path)){
      const body=req.postDataJSON();
      if(++posts>1)return route.fulfill({status:409,json:{error:'重复提交'}});
      jobs=Array.from({length:count},(_,index)=>({
        id:randomUUID().replaceAll('-',''),submission_id:body.submission_id,submission_index:index,
        seed:(body.seed+index)%2147483648,prompt:body.prompt,mode:'txt2img',status:'queued',progress:0,
      }));
      // The server has accepted every job. Only the response goes missing.
      accept();
      if(batch)await hold;
      return route.abort('failed');
    }
    if(req.method()==='GET'){
      if(path==='/api/jobs')return route.fulfill({json:{jobs:[]}});
      if(path.startsWith('/api/jobs/submissions/')){
        const submissionId=path.split('/').at(-1);
        receipts.push({submissionId,offline,editorOnly});
        if(submissionId!==jobs[0]?.submission_id)return route.fulfill({status:404,json:{error:'未知提交编号'}});
        if(offline)return route.fulfill({status:503,json:{error:'模拟查询服务离线'}});
        return route.fulfill({json:{jobs}});
      }
      const job=jobs.find(item=>path==='/api/jobs/'+item.id);
      if(job){
        polls.push(job.id);
        return route.fulfill({json:{...job,status:'done',progress:1,image_url:'/outputs/'+job.id+'.png'}});
      }
    }
    errors.push(req.method()+' '+path);
    return route.fulfill({status:400,json:{error:'Unexpected request'}});
  });
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    assert.match(id,/^[a-f0-9]{32}$/);
    return id;
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#textNode textarea',prompt);
    await page.fill('#seed',String(seed));
    const project=await save();
    const submitting=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname===endpoint);
    if(batch){
      await page.click('#genNode .run-batch');
      await page.click('#menu .batch-'+count);
    }else await page.click('#run');
    const request=await submitting;
    await queued;
    const submissionId=request.postDataJSON().submission_id;
    assert.match(submissionId,/^[a-f0-9]{32}$/);
    assert.equal(request.postDataJSON().count??1,count);
    if(batch){
      // Reload while the first POST is still in flight. The editing-only build
      // must recover without a runnable model or access to the old JS state.
      editorOnly=true;
      await page.reload({waitUntil:'domcontentloaded'});
      release();
      const resume=page.locator('#genNode').getByRole('button',{name:'恢复进度'});
      await resume.waitFor({timeout:16000});
      assert.ok(await page.isDisabled('#genNode [data-ui=model]'));
      assert.ok(await resume.isEnabled());
      assert.ok(receipts.length>=2&&receipts.every(r=>r.offline&&r.editorOnly));
      assert.deepEqual(polls,[],'job IDs must come from a successful receipt lookup');
      assert.equal(posts,1);
      offline=false;
      await resume.click();
    }
    // A single abort with a reachable lookup service needs no manual action.
    await page.waitForFunction(last=>{
      const img=document.querySelector('#result');
      return img?.naturalWidth===1&&new URL(img.src).pathname==='/outputs/'+last+'.png';
    },jobs.at(-1).id);
    assert.equal(await save(),project);
    const saved=await page.request.get('/api/projects/'+project);
    assert.ok(saved.ok());
    const {document:doc}=await saved.json();
    const versions=doc.nodes.find(n=>n.id==='genNode').versions;
    assert.deepEqual(doc.pending,{});
    assert.deepEqual(versions.map(v=>v.id),jobs.map(j=>j.id));
    assert.deepEqual(versions.map(v=>v.params.seed),Array.from({length:count},(_,i)=>(seed+i)%2147483648));
    assert.ok(versions.every(v=>v.params.prompt===prompt));
    assert.ok(receipts.some(r=>!r.offline)&&receipts.every(r=>r.submissionId===submissionId));
    assert.deepEqual([...new Set(polls)],jobs.map(j=>j.id));
    const lookups=receipts.length;
    await page.reload({waitUntil:'networkidle'});
    assert.equal(receipts.length,lookups,'a completed submission must not be recovered again');
    assert.equal(posts,1,'recover by submissionId without generating a second time');
    assert.deepEqual(errors,[]);
  }finally{
    release();
    await page.close();
  }
}

(async()=>{
  assert.ok(baseURL,'Run via tools/test_browser.py with an isolated YUKII_URL');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    await check(browser,3);
    await check(browser,1);
    console.log('Lost batch and single receipts recovered in order, with no resubmission.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
