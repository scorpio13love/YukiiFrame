/** Run a selection against the real project store with simulated local jobs. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');

// Two independent prompts/targets follow the same unpinned reference.
function sharedGraph(){
  const doc={schema:2,nodes:[],edges:[],groups:[],assets:[],timeline:null,view:null};
  function edge(from,to,port){doc.edges.push({id:randomUUID(),from,to,port});}
  function shot(id,x,y,prompt,seed){
    doc.nodes.push({id:id+'Text',type:'text',x,y,prompt},
      {id:id+'Gen',type:'gen',x:x+350,y,model:'offline',size:'512x512',steps:4,seed,strength:.65,versions:[]},
      {id:id+'Result',type:'result',x:x+720,y,pinned:null});
    edge(id+'Text',id+'Gen','text');
    edge(id+'Gen',id+'Result','result');
    if(id!=='base')edge('baseResult',id+'Gen','image');
  }
  shot('base',0,240,'mountain cabin',101);
  shot('left',1090,0,'sunrise',202);
  shot('right',1090,490,'',303);
  return doc;
}

async function mockJobs(page,errors){
  const jobs=[],events=[];
  const state={jobs,events,hold:-1};
  // Solid colors make the exact upstream version observable in every upload.
  const images=await page.evaluate(()=>Array.from({length:16},(_,i)=>{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=16;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='hsl('+i*21+', 80%, 45%)';
    ctx.fillRect(0,0,16,16);
    return {png:canvas.toDataURL().split(',')[1],jpeg:canvas.toDataURL('image/jpeg',.92)};
  }));
  state.images=images;
  await page.route('**/api/models**',route=>route.fulfill({json:{
    models:[{id:'offline',name:'Offline SD',kind:'SD',ready:true,capability:'image'}],
    gpu:{name:'Offline test',free_mb:0,total_mb:0}
  }}));
  await page.route('**/outputs/*.png',route=>{
    const url=new URL(route.request().url()).pathname;
    const index=jobs.findIndex(job=>job.image_url===url);
    if(!images[index]){
      errors.push('Missing image '+url);
      return route.abort();
    }
    return route.fulfill({contentType:'image/png',body:Buffer.from(images[index].png,'base64')});
  });
  await page.route('**/api/jobs**',route=>{
    const req=route.request(),method=req.method(),path=new URL(req.url()).pathname;
    if(method==='POST'&&path==='/api/jobs'){
      const data=req.postDataJSON();
      const job={...data,id:randomUUID().replaceAll('-',''),mode:data.image?'img2img':'txt2img',
        status:'queued',progress:0};
      events.push('submit '+job.seed);
      jobs.push(job);
      return route.fulfill({status:202,json:job});
    }
    if(method==='GET'&&path==='/api/jobs')return route.fulfill({json:{jobs}});
    const index=jobs.findIndex(job=>path==='/api/jobs/'+job.id);
    if(method==='GET'&&index!==-1){
      const job=jobs[index];
      if(job.status==='queued'){
        if(index===state.hold)return route.fulfill({json:{...job,status:'running',progress:.4}});
        Object.assign(job,{status:'done',progress:1,image_url:'/outputs/'+job.id+'.png'});
        events.push('done '+job.seed);
      }
      return route.fulfill({json:job});
    }
    const active=jobs.at(-1);
    if(method==='POST'&&active&&path==='/api/jobs/'+active.id+'/cancel'){
      events.push('cancel '+active.seed);
      active.status='cancelled';
      return route.fulfill({json:active});
    }
    errors.push(method+' '+path);
    return route.fulfill({status:404,json:{error:'Unexpected job API request'}});
  });
  return state;
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated tools/test_browser.py server');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1740,height:1060},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(10000);
  const plan=page.locator('#runPlan[open]'), start=plan.locator('.rp-start');
  const targets=plan.locator('.rp-target'), steps=plan.locator('.rp-step');
  const stepList=()=>steps.evaluateAll(rows=>rows.map(row=>[row.dataset.id,row.dataset.run==='true']));
  const progress=page.locator('#branchProgress');
  const open=async()=>{
    await page.click('#selection .run-selection');
    await plan.waitFor();
  };
  const select=async()=>{
    await page.keyboard.press('Escape');
    await page.click('#leftGen h2');
    await page.click('#rightGen h2',{modifiers:['Shift']});
    await open();
  };
  const selected=async()=>assert.deepEqual(
    await page.locator('.node.selected').evaluateAll(nodes=>nodes.map(n=>n.id).sort()),['leftGen','rightGen']);
  const prompt=target=>page.locator('#'+target+'Text textarea');
  let mock,project;
  async function saved(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const response=await page.request.get('/api/projects/'+project);
    assert.equal(response.status(),200);
    const {document:doc}=await response.json();
    assert.deepEqual(doc.pending,{});
    for(const n of doc.nodes.filter(n=>n.type==='gen')){
      const completed=mock.jobs.filter(j=>j.seed===n.seed&&j.status==='done');
      assert.deepEqual(n.versions.map(v=>v.id),completed.map(j=>j.id),'saved versions for '+n.id);
    }
    return doc;
  }
  async function submit(){
    assert.ok(await start.isEnabled());
    const posted=page.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname==='/api/jobs');
    await start.click();
    await posted;
    await plan.waitFor({state:'hidden'});
  }
  async function finish(){
    await progress.waitFor({state:'hidden'});
    await selected();
    return saved();
  }
  async function run(seeds){
    const count=mock.jobs.length,offset=mock.events.length;
    await submit();
    await finish();
    assert.deepEqual(mock.events.slice(offset),seeds.flatMap(s=>['submit '+s,'done '+s]));
    assert.deepEqual(mock.jobs.slice(count).map(job=>job.seed),seeds);
    const source=mock.jobs.findLastIndex(j=>j.mode==='txt2img'&&j.status==='done');
    for(const job of mock.jobs.slice(count)){
      if(job.seed===101)assert.equal(job.mode,'txt2img');
      else assert.equal(job.image,mock.images[source].jpeg,'children must use the same completed reference');
    }
  }
  try{
    mock=await mockJobs(page,errors);
    const response=await page.request.post('/api/projects',{data:{title:'选区执行回归',document:sharedGraph()}});
    assert.equal(response.status(),201,await response.text());
    project=(await response.json()).id;
    await page.goto('/?project='+project,{waitUntil:'networkidle'});

    // A valid first target cannot start if the final one has no prompt.
    await select();
    assert.match(await plan.locator('.rp-error').innerText(),/提示词/);
    assert.ok(await start.isDisabled());
    await plan.locator('.rp-cancel').click();
    assert.equal(mock.jobs.length,0);

    await prompt('right').fill('moonlight');
    await select();
    assert.equal(await targets.count(),2);
    assert.equal(await steps.count(),3);
    await targets.first().locator('.rp-down').click();
    await targets.last().locator('.rp-up').click();
    await targets.first().locator('.rp-down').click();
    assert.deepEqual(await targets.evaluateAll(rows=>rows.map(row=>row.dataset.id)),['rightGen','leftGen']);
    assert.deepEqual(await stepList(),[['baseGen',true],['rightGen',true],['leftGen',true]]);
    await run([101,303,202]);
    assert.deepEqual(mock.jobs.map(j=>j.prompt),['mountain cabin','moonlight','sunrise']);
    await page.click('#selection .select-results');
    assert.deepEqual(await page.locator('.node.selected').evaluateAll(nodes=>
      nodes.sort((a,b)=>a.dataset.cutOrder-b.dataset.cutOrder).map(n=>[n.id,n.dataset.cutOrder])),
      [['rightResult','1'],['leftResult','2']]);

    // The cache covers selected targets too. Force refreshes only the two
    // selected shots, keeping their unselected, current parent.
    await select();
    assert.deepEqual(await stepList(),[['baseGen',false],['leftGen',false],['rightGen',false]]);
    assert.ok(await start.isDisabled());
    await plan.locator('.rp-force').check();
    assert.deepEqual(await stepList(),[['baseGen',false],['leftGen',true],['rightGen',true]]);
    assert.ok(await start.isEnabled());
    await plan.locator('.rp-cancel').click();
    assert.equal(mock.jobs.length,3,'cancelling the review must not submit any job');
    await select();
    await plan.locator('.rp-force').check();
    await run([202,303]);
    await prompt('left').fill('golden hour');
    await select();
    assert.deepEqual(await stepList(),[['baseGen',false],['leftGen',true],['rightGen',false]]);
    await run([202]);

    // Change a future target, not the running job. Only the newly completed
    // upstream result should survive; the original plan must stop here.
    await prompt('base').fill('cabin after snowfall');
    await select();
    const before=mock.jobs.length;
    mock.hold=before;
    await submit();
    await progress.waitFor();
    await page.locator('#baseGen [data-ui=run]').filter({hasText:'40%'}).waitFor();
    await prompt('right').fill('starlight');
    mock.hold=-1;
    const edited=await finish();
    assert.equal(edited.nodes.find(n=>n.id==='rightText').prompt,'starlight');
    assert.deepEqual(mock.jobs.slice(before).map(j=>[j.seed,j.status]),[[101,'done']]);

    // Stop after one successful step, with the next running and a third
    // waiting. The completed prefix stays visible and cancellation is durable.
    await prompt('base').fill('pine forest');
    await select();
    const offset=mock.events.length;
    mock.hold=mock.jobs.length+1;
    await submit();
    await progress.waitFor();
    await page.locator('#leftGen [data-ui=run]').filter({hasText:'40%'}).waitFor();
    await progress.locator('button').click();
    const stopped=await finish();
    assert.deepEqual(mock.events.slice(offset),['submit 101','done 101','submit 202','cancel 202']);
    const upstream=stopped.nodes.find(n=>n.id==='baseGen').versions.at(-1);
    assert.equal(upstream.id,mock.jobs.at(-2).id);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.getAttribute('#baseResult [data-ui=result]','src'),upstream.url);
    assert.deepEqual((await saved()).nodes,stopped.nodes);
    assert.equal(mock.jobs.at(-1).status,'cancelled');

    const count=mock.jobs.length;
    await page.click('#projects');
    await page.getByRole('button',{name:'分镜模板'}).click();
    await page.locator('#groups [data-group]').click({button:'right'});
    await page.getByRole('button',{name:'运行镜头组'}).click();
    await plan.waitFor();
    assert.equal(await targets.count(),2,'the group contains both generators and their live results');
    assert.equal(await steps.count(),3);
    await page.keyboard.press('Escape');
    await plan.waitFor({state:'hidden'});
    await page.keyboard.press('Control+Shift+Enter');
    await plan.waitFor();
    assert.equal(await steps.count(),3);
    await plan.locator('.rp-cancel').click();
    assert.equal(mock.jobs.length,count,'creating or reviewing a group must not run it');
    assert.deepEqual(errors,[]);
    console.log('PASS selection preflight, order, shared inputs, reuse, force, in-flight edits and stop');
  }catch(error){
    console.error('Run plan',await plan.textContent({timeout:300}).catch(()=>''),mock?.events,errors);
    throw error;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
