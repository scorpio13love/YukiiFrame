/** Run through tools/test_browser.py. Simulate the queue, persist the actual project. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {png}=require('./svd-queue.cjs');

const id=()=>randomUUID().replaceAll('-','');
const baseURL=process.env.YUKII_URL;
const image={id:'still',name:'Offline SD',kind:'SD',ready:true,capability:'image'};
const video={id:'motion',name:'Offline SVD',kind:'SVD',ready:true,capability:'video'};
const gpu={name:'Simulated device',free_mb:3500,total_mb:12288,utilization:96};

async function queue(page,errors){
  const {trialGraph}=await import('../web/trial-graph.js');
  const {settings}=await import('../web/graph.js');
  const {document,steps}=trialGraph({mode:'film',image,video});
  const title='后台暂停测试 · 同项目多条任务';
  const response=await page.request.post('/api/projects',{data:{title,document}});
  assert.equal(response.status(),201,await response.text());
  const project=await response.json();
  const read=async()=>{
    const result=await page.request.get('/api/projects/'+project.id);
    assert.ok(result.ok());
    return (await result.json()).document;
  };
  // The final SVD job has not produced a version. Only the two completed
  // stills can be collected if the user decides to cancel while pausing.
  const completed=[];
  for(const step of steps.slice(0,2)){
    const params=settings(document,document.nodes.find(n=>n.id===step));
    if(completed.length)params.url=completed[0].job.image_url;
    const key=id(),image_url='/outputs/'+key+'.png';
    await page.route(baseURL+image_url,r=>r.fulfill({contentType:'image/png',body:png}));
    completed.push({params,job:{...params,id:key,image_url,video_url:null,status:'done',
      progress:1,mode:completed.length?'img2img':'txt2img'}});
  }
  const shared={project_id:project.id,title,version:project.version,error:'',collected:false};
  const main={...shared,id:id(),status:'running',created_at:Date.now()/1000,targets:steps,available:2};
  const previous={...shared,id:id(),status:'paused',pause_reason:'restart',
    created_at:main.created_at-30,targets:[steps[0]],available:0};
  const state={main,previous,read,completed,events:[],waiting:true,offline:false};
  function view(run,details=false){
    const rows=run.targets.map((key,i)=>{
      const success=run===main&&i<completed.length;
      const active=run===main&&!success&&['running','pausing','cancelling'].includes(run.status);
      const status=success?'done':active?'running':['cancelled','failed'].includes(run.status)?run.status:'waiting';
      const fraction=active&&!state.waiting ? .4 : 0;
      const row={id:key,title:['文生图','图生图','图生视频'][i],video:i===2,count:1,
        status,completed:success?1:0,progress:success?1:fraction};
      // A stale wait sample must not hide the new pause status or invite
      // a device override after the user has asked the job to stop.
      if(active&&state.waiting)row.activity={stage:'waiting_gpu',step:0,steps:25,elapsed:121,quiet:120,
        gpu_wait:{...gpu,reason:'both',required_mb:6500,clear_samples:0,required_samples:3}};
      if(details)row.results=success?[completed[i]]:[];
      return row;
    });
    return {...run,steps:rows};
  }
  await page.route(baseURL+'/api/models**',r=>r.fulfill({json:{gpu,models:[image,video]}}));
  await page.route(baseURL+'/api/jobs**',r=>{
    if(r.request().method()==='GET')return r.fulfill({json:{jobs:[]}});
    errors.push('Unexpected foreground job');
    return r.abort();
  });
  let rejectPause=true,conflict=true;
  await page.route(baseURL+'/api/runs**',async route=>{
    const request=route.request(),method=request.method();
    const path=new URL(request.url()).pathname;
    const reply=(json,status=200)=>route.fulfill({json,status});
    if(method==='GET'&&path==='/api/runs'){
      if(state.offline)return reply({error:'读取暂时失败'},503);
      return reply({runs:[view(main),view(previous)]});
    }
    if(method==='GET'&&path==='/api/runs/'+main.id)return reply(view(main,true));
    const [, , ,key,action]=path.split('/');
    const run=[main,previous].find(item=>item.id===key);
    if(method==='POST'&&run&&path==='/api/runs/'+key+'/'+action){
      if(JSON.stringify(request.postDataJSON())!=='{}')errors.push('Unexpected body for '+action);
      state.events.push((run===main?'main:':'previous:')+action);
      if(action==='pause'&&run===main&&run.status==='running'){
        if(rejectPause){
          rejectPause=false;
          state.offline=true;
          return reply({error:'暂停请求暂未送达'},503);
        }
        Object.assign(run,{status:'pausing',pause_reason:'manual'});
      }else if(action==='resume'&&run===main&&['paused','failed'].includes(run.status)){
        if(run.status==='paused'&&conflict){
          // Another tab just resumed an older task in the same project.
          conflict=false;
          previous.status='queued';
          delete previous.pause_reason;
          return reply({error:'该项目已有后台任务'},409);
        }
        state.waiting=false;
        run.status='running';
        run.error='';
        delete run.pause_reason;
      }else if(action==='pause'&&run===previous&&run.status==='queued'){
        Object.assign(run,{status:'paused',pause_reason:'manual'});
      }else if(action==='cancel'&&run===main&&run.status==='pausing'){
        run.status='cancelling';
        delete run.pause_reason;
      }else if(action==='collect'&&run===main&&['cancelled','failed'].includes(run.status)&&!run.collected){
        run.collected=true;
      }else errors.push('Invalid transition '+run.status+' -> '+action);
      return reply(view(run,true));
    }
    errors.push(method+' '+path);
    return reply({error:'Unexpected run request'},404);
  });
  return state;
}

(async()=>{
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated temporary server from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1440,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const state=await queue(page,errors);
    const {main,previous,events}=state;
    const dialog=page.locator('#backgroundRuns[open]');
    const card=run=>dialog.locator('.bg-run[data-id="'+run.id+'"]');
    const ui=(key,run=main)=>card(run).locator('.bg-'+key);
    const status=(value,run=main)=>dialog.locator('.bg-run[data-id="'+run.id+'"][data-status="'+value+'"]').waitFor();
    const warning=text=>dialog.locator('.bg-warning').filter({hasText:text}).waitFor();
    async function open(){
      await page.click('#background');
      await status(main.status);
      await status(previous.status,previous);
    }
    async function narrow(){
      const spill=await dialog.evaluate(root=>[root,...root.querySelectorAll('.bg-body,.bg-run,.bg-actions,.bg-actions button')]
        .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.id));
      assert.deepEqual(spill,[]);
    }
    await page.goto('/?project='+main.project_id,{waitUntil:'networkidle'});
    await open();
    assert.match(await ui('status').innerText(),/等待显卡/);
    assert.match(await ui('pause-note',previous).innerText(),/服务已重启/);
    assert.ok(await ui('resume',previous).isDisabled());
    assert.ok(await ui('pause').isEnabled());
    await page.setViewportSize({width:360,height:720});
    await narrow();

    // Failed POST plus failed status read must not falsely report success.
    // Actions stay locked offline, then recover on a fresh read, no replay.
    await ui('pause').click();
    await warning('暂停请求暂未送达');
    assert.ok(await ui('pause').isDisabled());
    assert.ok(await ui('cancel').isDisabled());
    assert.match(await ui('status').innerText(),/等待显卡/);
    state.offline=false;
    await dialog.locator('.bg-refresh').click();
    await card(main).locator('.bg-pause:enabled').waitFor();
    assert.deepEqual(events,['main:pause']);
    await ui('pause').click();
    await status('pausing');
    assert.match(await ui('status').innerText(),/暂停中/);
    assert.match(await ui('step-state').last().textContent(),/暂停中/);
    assert.match(await dialog.locator('.bg-stats').innerText(),/1 项进行中/);
    assert.ok(await ui('wait').isHidden());
    assert.ok(await ui('device').isHidden());
    assert.ok(await ui('pause').isHidden());
    assert.ok(await ui('collect').isHidden());
    assert.ok(await ui('resume',previous).isDisabled());
    await narrow();

    // Allow ordinary active-run polling to observe the completed pause.
    main.status='paused';
    await status('paused');
    assert.match(await ui('step-state').last().textContent(),/已暂停/);
    assert.equal(await ui('percent').innerText(),'66%');
    assert.ok(await ui('resume',previous).isEnabled());
    await page.setViewportSize({width:1440,height:900});
    await page.reload({waitUntil:'networkidle'});
    await open();
    assert.match(await ui('pause-note').innerText(),/手动暂停/);
    assert.doesNotMatch(await card(main).innerText(),/服务已重启|等待显卡/);
    assert.match(await ui('pause-note',previous).innerText(),/服务已重启/);
    assert.ok(await ui('collect').isHidden());
    assert.deepEqual(events,['main:pause','main:pause']);
    assert.deepEqual((await state.read()).assets,[]);

    await ui('resume').click();
    await warning('该项目已有后台任务');
    await status('queued',previous);
    assert.ok(await ui('resume').isDisabled());
    await ui('pause',previous).click();
    await status('paused',previous);
    await ui('resume').click();
    await status('running');
    assert.match(await ui('status').innerText(),/运行中/);
    assert.ok(await ui('resume',previous).isDisabled());
    assert.ok(await ui('pause-note').isHidden());
    assert.match(await ui('available').innerText(),/2 个版本/);
    await ui('pause').click();
    await status('pausing');
    await ui('cancel').click();
    await status('cancelling');
    assert.ok(await ui('resume',previous).isDisabled());
    assert.ok(await ui('collect').isHidden());
    main.status='cancelled';
    await dialog.locator('.bg-refresh').click();
    await status('cancelled');
    assert.ok(await ui('resume',previous).isEnabled());
    await ui('collect').click();
    await ui('available').filter({hasText:'已收取 2'}).waitFor();
    const saved=await state.read(),ids=state.completed.map(r=>r.job.id);
    assert.deepEqual(saved.assets.map(a=>a.id),ids);
    assert.deepEqual(main.targets.map(key=>saved.nodes.find(n=>n.id===key).versions.map(v=>v.id)),
      [[ids[0]],[ids[1]],[]]);
    assert.deepEqual(events,['main:pause','main:pause','main:resume','previous:pause',
      'main:resume','main:pause','main:cancel','main:collect']);
    await failedRun(browser,errors);
    assert.deepEqual(errors,[]);
    console.log('PASS GPU wait, pause, offline recovery, conflicts, reload, failed run retry and partial collection');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

async function failedRun(browser,errors){
  const page=await browser.newPage({baseURL,viewport:{width:360,height:720},serviceWorkers:'block'});
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));
  const state=await queue(page,errors);
  const {main,previous,events}=state;
  const fail=()=>Object.assign(main,{status:'failed',error:'显存不足'});
  fail();
  await page.goto('/?project='+main.project_id,{waitUntil:'networkidle'});
  await page.click('#background');
  const card=page.locator('.bg-run[data-id="'+main.id+'"]');
  const ui=key=>card.locator('.bg-'+key);
  const refresh=()=>page.click('.bg-refresh');
  await ui('recovery').waitFor();
  assert.match(await ui('recovery').innerText(),/第 3 步「图生视频」失败。已保留 2 个版本/);
  assert.match(await page.locator('.bg-stats').innerText(),/0 项待收取 · 2 项可恢复/);
  assert.equal(await page.locator('.bg-badge').innerText(),'2');
  await ui('collect').click();
  assert.match(await ui('review').innerText(),/2 个版本.*无法恢复/);
  assert.ok(await ui('back').evaluate(b=>b===document.activeElement));
  assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.keyboard.press('Escape');
  await ui('review').waitFor({state:'hidden'});
  assert.ok(await ui('collect').evaluate(b=>b===document.activeElement));
  assert.deepEqual(events,[]);
  assert.deepEqual((await state.read()).assets,[]);
  previous.status='running';
  await refresh();
  await ui('recovery').filter({hasText:'同一项目'}).waitFor();
  assert.ok(await ui('resume').isDisabled());
  previous.status='paused';
  await refresh();
  await ui('resume').click();
  await ui('pause').waitFor();
  assert.ok(await ui('recovery').isHidden());
  assert.deepEqual(events,['main:resume']);
  fail();
  await refresh();
  await ui('collect').click();
  state.offline=true;
  await refresh();
  await ui('review').waitFor({state:'hidden'});
  state.offline=false;
  await refresh();
  await ui('collect').click();
  await ui('confirm').click();
  await ui('available').filter({hasText:'已收取 2'}).waitFor();
  assert.ok(await ui('resume').isHidden());
  assert.ok(await ui('recovery').isHidden());
  assert.deepEqual(events,['main:resume','main:collect']);
  assert.deepEqual((await state.read()).assets.map(a=>a.id),state.completed.map(c=>c.job.id));
  await page.close();
}
