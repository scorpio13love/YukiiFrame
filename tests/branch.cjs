/** Test canvas branch execution with mocked jobs and distinct local image fixtures. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1600,height:960},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const errors=[],jobs=[],events=[];
  let hold=false,fixtures;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/models**',route=>route.fulfill({json:{
    models:[{id:'offline',name:'Offline SD',kind:'SD',ready:true,capability:'image'},
      {id:'movie',name:'Offline SVD',kind:'SVD',ready:true,capability:'video'}],
    gpu:{name:'Offline test',free_mb:0,total_mb:0}
  }}));
  await page.route('**/api/jobs**',route=>{
    const request=route.request(),path=new URL(request.url()).pathname;
    if(request.method()==='POST'&&path==='/api/jobs'){
      const params=request.postDataJSON();
      const id=randomUUID().replaceAll('-','');
      const job={...params,id,mode:params.image?'img2img':'txt2img',status:'queued',progress:0};
      jobs.push(job);
      events.push('submit '+jobs.length);
      return route.fulfill({status:202,json:job});
    }
    if(request.method()==='GET'&&path==='/api/jobs')return route.fulfill({json:{jobs}});
    if(request.method()==='POST'&&path==='/api/jobs/'+jobs.at(-1)?.id+'/cancel'){
      const cancelled=jobs.at(-1);
      cancelled.status='cancelled';
      return route.fulfill({json:cancelled});
    }
    const job=jobs.find(j=>path==='/api/jobs/'+j.id);
    if(!job||request.method()!=='GET'){
      errors.push(request.method()+' '+path);
      return route.fulfill({status:404,json:{error:'Unexpected request'}});
    }
    if(job.status==='cancelled')return route.fulfill({json:job});
    if(hold)return route.fulfill({json:{...job,status:'running',progress:0.4}});
    if(job.status!=='done')events.push('done '+(jobs.indexOf(job)+1));
    Object.assign(job,{status:'done',progress:1,image_url:'/outputs/'+job.id+'.png'});
    return route.fulfill({json:job});
  });
  await page.route('**/outputs/*.png',route=>{
    const index=jobs.findIndex(job=>job.image_url===new URL(route.request().url()).pathname);
    if(!fixtures[index])return route.abort();
    return route.fulfill({contentType:'image/png',body:Buffer.from(fixtures[index].png,'base64')});
  });

  const menu=label=>page.locator('#menu').getByText(label,{exact:true});
  const target=page.locator('.node.gen').nth(1);
  const prompt=page.locator('#textNode textarea');
  async function start(){
    await target.locator('h2').click({button:'right'});
    await menu('运行到这里').click();
  }
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    assert.match(id,/^[a-f0-9]{32}$/);
    const response=await page.request.get('/api/projects/'+id);
    assert.equal(response.status(),200);
    return (await response.json()).document;
  }
  async function run(modes,source,expectedPrompt){
    const before=jobs.length;
    const previous=jobs.at(-1)?.image_url||null;
    await start();
    await page.waitForFunction(old=>{
      const img=document.querySelectorAll('.result [data-ui="result"]')[1];
      return img?.naturalWidth>0&&img.getAttribute('src')!==old&&document.querySelector('#branchProgress').hidden;
    },previous);
    assert.deepEqual(jobs.slice(before).map(job=>job.mode),modes);
    for(const job of jobs.slice(before))assert.equal(job.prompt,expectedPrompt);
    assert.equal(jobs.at(-1).image,fixtures[source].jpeg,'Input must come from the expected upstream version');
    const doc=await save();
    assert.deepEqual(doc.pending,{});
    const [upstream,downstream]=doc.nodes.filter(n=>n.type==='gen');
    assert.deepEqual(upstream.versions.map(v=>v.id),jobs.filter(j=>j.mode==='txt2img').map(j=>j.id));
    assert.deepEqual(downstream.versions.map(v=>v.id),jobs.filter(j=>j.mode==='img2img').map(j=>j.id));
    assert.equal(downstream.versions.at(-1).params.url,jobs[source].image_url);
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    // Encoding a different solid color per version makes stale inputs detectable.
    fixtures=await page.evaluate(()=>['#f44','#c91','#8cc','#1b4','#aaa','#91b','#457'].map(color=>{
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=16;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,16,16);
      return {png:canvas.toDataURL().split(',')[1],jpeg:canvas.toDataURL('image/jpeg',.92)};
    }));
    await page.fill('#title','分支执行回归 '+Date.now());
    await prompt.fill('morning light');
    await page.locator('#imageNode h2').click({button:'right'});
    await menu('新建图生图分支').click();
    await target.waitFor();
    await run(['txt2img','img2img'],0,'morning light');
    await run(['img2img'],0,'morning light');
    await prompt.fill('evening light');
    await run(['txt2img','img2img'],3,'evening light');
    assert.deepEqual(events,[
      'submit 1','done 1','submit 2','done 2','submit 3','done 3',
      'submit 4','done 4','submit 5','done 5'
    ]);

    // Change inputs while the upstream job is still being polled.
    await prompt.fill('overcast sky');
    hold=true;
    await start();
    await page.locator('#branchProgress').waitFor();
    await page.locator('#run').filter({hasText:'40%'}).waitFor();
    assert.equal(jobs.length,6);
    assert.equal(jobs[5].mode,'txt2img');
    assert.equal(jobs[5].prompt,'overcast sky');
    await prompt.fill('rainy sky');
    hold=false;
    await page.locator('#notice').filter({hasText:'分支已停止'}).waitFor();
    await page.locator('#branchProgress').waitFor({state:'hidden'});
    await page.waitForFunction(()=>!document.querySelector('#run').disabled);
    const doc=await save();
    assert.equal(jobs.length,6,'Edited inputs must stop downstream execution');
    assert.equal(doc.nodes.find(n=>n.type==='text').prompt,'rainy sky');
    assert.deepEqual(doc.pending,{});
    const downstream=doc.nodes.filter(n=>n.type==='gen')[1];
    assert.deepEqual(downstream.versions.map(v=>v.id),[jobs[1].id,jobs[2].id,jobs[4].id]);
    hold=true;
    await start();
    await page.locator('#run').filter({hasText:'40%'}).waitFor();
    await page.getByRole('button',{name:'停止分支'}).click();
    await page.locator('#branchProgress').waitFor({state:'hidden'});
    assert.equal(jobs.length,7);
    assert.equal(jobs[6].status,'cancelled');
    const afterStop=await save();
    assert.deepEqual(afterStop.pending,{});
    assert.deepEqual(afterStop.nodes,doc.nodes,'Cancellation must leave previous versions intact');
    assert.ok(await target.locator('[data-ui=run]').isEnabled());
    await page.click('#projects');
    await page.getByRole('button',{name:'短片模板'}).click();
    await page.locator('.gen .run-branch').waitFor();
    const template=await save();
    assert.equal(template.nodes.length,5);
    assert.equal(template.nodes.filter(n=>n.type==='gen')[1].model,'movie');
    assert.equal(await page.locator('.gen .run-branch').textContent(),'运行到这里');
    assert.equal(jobs.length,7,'Creating a template never starts inference');
    assert.deepEqual(errors,[]);
    console.log('Branch order, reuse, mid-run edits and cancellation OK',page.url());
  }catch(error){
    console.error('Page',page.url(),'Notice',await page.locator('#notice').textContent(),events,errors);
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
