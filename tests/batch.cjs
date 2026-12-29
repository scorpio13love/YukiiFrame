/** Ordered recovery, cancellation and concurrent canvas edits during image batches. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {randomUUID}=require('node:crypto');

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';
  const page=await browser.newPage({baseURL,viewport:{width:1500,height:950},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const errors=[],groups=[],cancelled=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/models**',route=>route.fulfill({json:{
    models:[{id:'offline',name:'Offline SD',kind:'SD',ready:true,capability:'image'}],
    gpu:{name:'Offline test',total_mb:0,free_mb:0}
  }}));
  await page.route('**/outputs/*.png',route=>route.fulfill({contentType:'image/png',
    body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')}));
  let full=false;
  await page.route('**/api/jobs**',route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path==='/api/jobs/batch'&&req.method()==='POST'){
      if(full)return route.fulfill({status:429,json:{error:'等待队列空位不足'}});
      const {count,seed,prompt,submission_id}=req.postDataJSON();
      assert.match(submission_id,/^[a-f0-9]{32}$/);
      const jobs=Array.from({length:count},(_,i)=>{
        const id=randomUUID().replaceAll('-','');
        return {id,submission_id,seed:(seed+i)%2147483648,prompt,status:'running',progress:.3,image_url:'/outputs/'+id+'.png'};
      });
      groups.push(jobs);
      return route.fulfill({status:202,json:{jobs}});
    }
    const group=groups.find(g=>path==='/api/jobs/submissions/'+g[0].submission_id+'/cancel');
    if(group&&req.method()==='POST'){
      for(const job of group)if(job.status==='running'){
        job.status='cancelled';
        cancelled.push(job.id);
      }
      return route.fulfill({json:{jobs:group}});
    }
    const job=groups.flat().find(j=>path.split('/')[3]===j.id);
    if(job&&req.method()==='GET'){
      if(job.missing)return route.fulfill({status:404,json:{error:'未找到任务'}});
      return route.fulfill({json:job});
    }
    errors.push(req.method()+' '+path);
    return route.fulfill({status:400,json:{error:'Unexpected request'}});
  });
  const start=async count=>{
    await page.click('#genNode .run-batch');
    await page.click('#menu .batch-'+count);
    if(!full)await page.locator('#run').filter({hasText:'试拍 1 / '+count}).waitFor();
  };
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    const doc=(await (await page.request.get('/api/projects/'+id)).json()).document;
    const gen=doc.nodes.find(n=>n.id==='genNode');
    return {doc,gen,versions:gen.versions,task:doc.pending.genNode};
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title','连续种子 · 独立回归');
    await page.fill('#seed','2147483647');
    await start(4);
    const batch=groups[0];
    batch[0].status='done';
    await page.locator('#run').filter({hasText:'试拍 2 / 4'}).waitFor();
    const partial=await save();
    assert.equal(partial.task.id,batch[1].id);
    assert.equal(partial.versions.length,1);
    await page.reload({waitUntil:'networkidle'});
    await page.locator('#run').filter({hasText:'试拍 2 / 4'}).waitFor();
    // The completed first take matches the current settings but is still provisional.
    await page.locator('#imageNode h2').click({button:'right'});
    await page.locator('#menu').getByText('新建图生图分支',{exact:true}).click();
    await page.locator('.gen .run-branch').click();
    await page.locator('#notice').filter({hasText:'上游仍在生成'}).waitFor();
    assert.deepEqual(errors,[]);
    // One task was lost in a worker restart, the following jobs survived.
    batch[1].missing=true;
    batch[2].status='done';
    batch[3].status='done';
    await page.waitForSelector('#run:enabled');
    const completed=await save();
    assert.equal(groups.length,1,'No resubmission on reload');
    assert.deepEqual(completed.versions.map(v=>v.params.seed),[2147483647,1,2]);
    assert.equal(completed.gen.seed,2);
    assert.deepEqual(completed.doc.pending,{});
    assert.equal(completed.doc.assets.length,3);
    assert.equal(await page.locator('.gen').last().locator('[data-ui=sourceImage]').getAttribute('src'),batch[3].image_url);
    assert.equal(await page.textContent('#genNode .jobnote'),'');
    await page.click('#imageNode .prev');
    await start(3);
    const prompt=page.locator('#textNode textarea');
    await prompt.fill('editing another scene');
    groups[1][0].status='done';
    await page.locator('#run').filter({hasText:'试拍 2 / 3'}).waitFor();
    assert.ok(await prompt.evaluate(el=>document.activeElement===el),'An arriving image must not steal the prompt caret');
    await page.fill('#seed','999');
    groups[1][1].status='done';
    await page.locator('#run').filter({hasText:'试拍 3 / 3'}).waitFor();
    await page.click('#genNode .cancel-task');
    await page.waitForSelector('#run:enabled');
    const edited=await save();
    assert.equal(edited.gen.seed,999);
    assert.equal(edited.versions.length,5);
    assert.equal(edited.versions.at(-1).params.seed,3);
    assert.equal(edited.versions.at(-1).params.prompt,batch[0].prompt);
    assert.equal(edited.doc.nodes.find(n=>n.id==='imageNode').pinned,batch[2].id);
    assert.deepEqual(cancelled,[groups[1][2].id]);
    await start(2);
    await page.click('#genNode .cancel-task');
    await page.waitForSelector('#run:enabled');
    assert.deepEqual(cancelled.slice(1).sort(),groups[2].map(j=>j.id).sort());
    full=true;
    await start(4);
    await page.locator('#notice').filter({hasText:'等待队列空位不足'}).waitFor();
    const final=await save();
    assert.deepEqual(final.doc.pending,{});
    assert.deepEqual(final.versions,edited.versions);
    assert.equal(groups.length,3);
    assert.deepEqual(errors,[]);
    console.log('Batch recovery, partial loss, edited inputs, pinned preview, cancellation and capacity passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
