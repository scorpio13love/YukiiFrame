/** Isolated Playwright check. Jobs, hardware and policy are entirely simulated. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const baseURL=process.env.YUKII_URL;

async function mockInference(page,errors){
  const model={id:'trial-sd',name:'Test SD',kind:'SD',capability:'image',ready:true};
  const gpu={name:'Simulated device',free_mb:4096,total_mb:8192};
  const policy={profile:'auto',idle_minutes:5};
  const mock={submitted:0,cancelled:0,reads:0,writes:[],release:47,policy,gpu,starts:[]};
  const id='a'.repeat(32),path='/api/jobs/'+id;
  let job;
  mock.stage=(stage,activity,progress=0)=>{
    job.status=stage==='queued'?'queued':'running';
    job.activity={stage,step:0,steps:job.steps,elapsed:0,quiet:0,...activity};
    job.progress=progress;
  };
  mock.finish=()=>{
    job.status='cancelled';
    delete job.activity;
  };
  await page.route('**/api/**',route=>{
    const req=route.request(),method=req.method(),url=new URL(req.url()).pathname;
    const reply=(json,status=200)=>route.fulfill({json,status});
    if(url.startsWith('/api/projects'))return route.continue();
    if(url==='/api/models'&&method==='GET')return reply({models:[model],gpu,editor_only:false});
    if(url==='/api/device'&&method==='GET')return reply({loaded:[],gpu});
    if(url==='/api/runs'&&method==='GET')return reply({runs:[]});
    if(url==='/api/jobs'&&method==='GET')return reply({jobs:job?[job]:[]});
    if(url==='/api/jobs'&&method==='POST'){
      mock.submitted++;
      job={...req.postDataJSON(),id,mode:'txt2img',cancel_requested:false};
      mock.stage('queued',{ahead:2});
      return reply(job,202);
    }
    if(job&&method==='GET'&&url===path)return reply(job);
    if(job&&method==='POST'&&url===path+'/cancel'){
      mock.cancelled++;
      job.cancel_requested=true;
      job.activity.stage='cancelling';
      return reply(job);
    }
    const start=/^\/api\/jobs\/([a-f0-9]{32})\/start-now$/.exec(url);
    if(start&&method==='POST'){
      mock.starts.push({id:start[1],body:req.postDataJSON()});
      if(mock.rejectStart||mock.external?.id!==start[1]||mock.external.stage!=='waiting_gpu')
        return reply({error:'请重新确认等待中的任务'},409);
      mock.external.stage='loading';
      delete mock.external.gpu_wait;
      return reply({started:true});
    }
    if(url==='/api/inference'&&['GET','POST'].includes(method)){
      const active=mock.external??(job?.status==='running'?{id,mode:job.mode,progress:job.progress,...job.activity}:null);
      const queued=job?.status==='queued'?job.activity.ahead+1:0;
      if(method==='POST'){
        mock.writes.push(req.postDataJSON());
        if(active||queued)return reply({error:'busy'},409);
        Object.assign(policy,mock.writes.at(-1));
      }else mock.reads++;
      return reply({...policy,gpu,active,queued,loaded:true,loaded_ids:[model.id],
        releasing:false,release_in:active||queued?null:mock.release,override:null,active_chunk:null});
    }
    errors.push('Unexpected request '+method+' '+url);
    return reply({error:'Unexpected test route'},404);
  });
  return mock;
}

// Simulate video work from a different project. The user can inspect the
// device and start a waiting job even when its generator isn't on this canvas.
async function gpuGuard(page,mock){
  const field=key=>page.locator('#panel .mm-'+key);
  const guard=field('guard'),configure=field('configure'),start=field('start-now');
  const confirm=field('start-confirm'),back=field('start-back'),box=field('gpu-wait');
  const reason=text=>field('wait-reason').filter({hasText:text}).waitFor();
  const waiting=(id,why,details={})=>{
    const gpu_wait={free_mb:mock.gpu.free_mb,total_mb:mock.gpu.total_mb,utilization:mock.gpu.utilization,
      required_mb:6554,reason:why,clear_samples:0,required_samples:2,...details};
    mock.external={id,stage:'waiting_gpu',mode:'img2vid',elapsed:73,quiet:3,progress:0,step:0,steps:25,gpu_wait};
  };
  mock.policy.gpu_guard=true;
  mock.gpu.utilization=0;
  await guard.waitFor();
  assert.ok(await guard.isChecked());
  assert.match(await field('utilization').innerText(),/0%/);
  await guard.uncheck();
  await configure.click();
  await field('feedback').filter({hasText:'已应用'}).waitFor();
  assert.deepEqual(mock.writes.at(-1),{profile:'lean',idle_minutes:1,gpu_guard:false});
  await guard.check();
  await configure.click();
  await field('feedback').filter({hasText:'已应用'}).waitFor();
  assert.deepEqual(mock.writes.at(-1),{profile:'lean',idle_minutes:1,gpu_guard:true});

  const first='b'.repeat(32),second='c'.repeat(32);
  mock.gpu.free_mb=7098;
  mock.gpu.utilization=91;
  waiting(first,'busy');
  await reason('显卡繁忙');
  assert.match(await field('stage').innerText(),/图生视频.*等待显卡/);
  assert.equal(await field('wait-time').innerText(),'已等待 1:13');
  assert.ok(await field('progress').isHidden());
  assert.match(await field('utilization').innerText(),/91%/);
  assert.equal(await field('memory').evaluate(m=>m.value),7098);
  assert.match(await field('wait-hint').innerText(),/自动运行.*取消/);
  await guard.uncheck();
  assert.ok(await configure.isDisabled());
  await start.focus();
  mock.gpu.free_mb=1220;
  waiting(first,'both');
  await reason(/繁忙.*显存不足/);
  assert.ok(await start.evaluate(b=>document.activeElement===b),'Polling should keep the start action focused');
  assert.match(await field('wait-details').innerText(),/1220.*6554/);
  assert.ok(!await guard.isChecked(),'Pending checkbox edits survive active polling');
  await start.click();
  await back.click();
  assert.deepEqual(mock.starts,[]);
  await start.click();
  await confirm.focus();
  mock.gpu.free_mb=7400;
  mock.gpu.utilization=62;
  waiting(first,'recovering',{clear_samples:1});
  await reason(/空闲/);
  assert.ok(await confirm.evaluate(b=>document.activeElement===b));
  assert.match(await field('wait-hint').innerText(),/1\s*\/\s*2/);
  assert.match(await field('start-verify').innerText(),/变慢/);

  // The confirmation for job B cannot be used to authorize job C.
  mock.gpu.utilization=null;
  waiting(second,'checking',{free_mb:null,total_mb:null,required_mb:null});
  await reason('重新检测');
  assert.ok(await start.isVisible()&&await confirm.isHidden());
  assert.ok(await field('utilization').isHidden());
  await page.keyboard.press('Enter');
  assert.deepEqual(mock.starts,[]);
  assert.doesNotMatch(await box.innerText(),/null|undefined|NaN|%/);
  mock.gpu.free_mb=4600;
  waiting(second,'memory');
  await reason(/可用显存不足/);
  await page.setViewportSize({width:285,height:590});
  await start.click();
  assert.ok(await page.locator('#panel section').evaluate(s=>s.scrollWidth<=s.clientWidth+1));
  mock.rejectStart=true;
  await confirm.click();
  await field('start-error').filter({hasText:'请重新确认'}).waitFor();
  assert.deepEqual(mock.starts,[{id:second,body:{}}]);
  mock.rejectStart=false;
  await start.click();
  await confirm.evaluate(button=>{button.click();button.click();});
  await field('stage').filter({hasText:'加载模型'}).waitFor();
  assert.deepEqual(mock.starts,[{id:second,body:{}},{id:second,body:{}}]);
  assert.ok(await box.isHidden());
  assert.ok(mock.policy.gpu_guard,'Starting one job does not change the saved policy');
  assert.equal(mock.writes.length,3);
  await page.setViewportSize({width:1550,height:990});
}

(async()=>{
  const url=new URL(baseURL);
  assert.ok(url.hostname==='127.0.0.1'&&url.port&&url.port!=='7821'&&url.protocol==='http:',
    'Use the temporary YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1550,height:990},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const mock=await mockInference(page,errors);
    await page.goto('/',{waitUntil:'networkidle'});
    const root=page.locator('#genNode'),panel=root.locator('.job-progress');
    const monitor=page.locator('#panel .mm-inference');
    const waitText=(node,selector,text)=>node.locator(selector).filter({hasText:text}).waitFor();
    const stage=name=>root.locator('.job-progress[data-stage="'+name+'"]').waitFor();
    const height=()=>root.evaluate(node=>node.offsetHeight);
    const closePanel=async()=>{
      await page.click('#panel h2 button');
      await page.waitForSelector('#panel',{state:'hidden'});
    };
    await page.fill('#steps','7');
    await page.press('#steps','Tab');
    assert.equal(await panel.count(),0);
    await page.click('#run');
    await stage('queued');
    assert.equal(await panel.locator('.jp-stage').textContent(),'排队中');
    assert.match(await panel.locator('.jp-hint').textContent(),/前面有 2 个任务/);
    assert.equal(await panel.locator('.jp-elapsed').textContent(),'');
    assert.ok(await page.isDisabled('#run'));
    const runningHeight=await height();

    mock.stage('loading',{elapsed:4});
    await stage('loading');
    assert.match(await panel.locator('.jp-stage').textContent(),/加载模型/);
    mock.stage('sampling',{step:2,elapsed:18,quiet:1},.28);
    await stage('sampling');
    assert.equal(await panel.locator('.jp-step').textContent(),'2 / 7 步');
    assert.equal(await panel.locator('.jp-elapsed').textContent(),'已用 18 秒');
    assert.doesNotMatch(await panel.locator('.jp-hint').textContent(),/取消|失败/);
    assert.equal(await height(),runningHeight);
    assert.equal(mock.reads,0,'Device polling should start only when the panel opens');
    await page.click('#gpu');
    await waitText(monitor,'.mm-stage',/文生图.*采样/);
    assert.equal(await monitor.locator('.mm-steps').textContent(),'2 / 7 步');
    assert.equal(await monitor.locator('.mm-elapsed').textContent(),'用时 0:18');
    assert.equal(await monitor.locator('.mm-progress').evaluate(el=>el.value),.28);
    assert.ok(await page.isDisabled('#unload'));
    const profile=monitor.locator('.mm-profile'),idle=monitor.locator('.mm-idle');
    const configure=monitor.locator('.mm-configure');
    await monitor.locator('.mm-settings > summary').click();
    assert.ok(await monitor.locator('.mm-guard').isHidden(),'Old services expose only two settings');
    await profile.selectOption('lean');
    await idle.selectOption('1');
    assert.ok(await configure.isDisabled(),'Cannot update policy while inference is running');

    // The server clock, not a timeout in the test, signals a long step.
    const opened=mock.reads;
    mock.stage('sampling',{step:2,elapsed:93,quiet:76},.28);
    await waitText(panel,'.jp-hint',/继续等待.*取消/);
    assert.equal(await panel.locator('.jp-elapsed').textContent(),'已用 1 分 33 秒');
    assert.doesNotMatch(await panel.textContent(),/失败|预计|超时/);
    assert.equal(await panel.count(),1);
    assert.equal(await height(),runningHeight);
    await waitText(monitor,'.mm-quiet',/1:16/);
    assert.ok(mock.reads>opened,'Expected live inference polling');
    assert.equal(await profile.inputValue(),'lean','Polling must preserve unsubmitted edits');
    assert.equal(await idle.inputValue(),'1');
    assert.deepEqual(mock.writes,[]);
    await closePanel();

    const cancel=root.locator('.cancel-task');
    await cancel.click();
    await stage('cancelling');
    assert.ok(await cancel.isDisabled());
    assert.match(await panel.locator('.jp-hint').textContent(),/已请求取消/);
    assert.equal(await height(),runningHeight);
    mock.finish();
    await panel.waitFor({state:'detached'});
    await page.waitForSelector('#run:enabled');
    assert.ok(await cancel.isHidden());
    assert.equal(mock.cancelled,1);
    assert.equal(mock.submitted,1);
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    assert.ok(id);
    const {document}=await (await page.request.get('/api/projects/'+id)).json();
    assert.deepEqual(document.pending,{});
    assert.deepEqual(document.assets,[]);

    await page.click('#gpu');
    await waitText(monitor,'.mm-stage',/空闲/);
    await waitText(monitor,'.mm-release',/0:47/);
    assert.ok(await monitor.locator('.mm-progress').isHidden());
    await monitor.locator('.mm-settings > summary').click();
    await profile.selectOption('lean');
    await idle.selectOption('1');
    await configure.click();
    await waitText(monitor,'.mm-feedback',/已应用/);
    assert.deepEqual(mock.writes,[{profile:'lean',idle_minutes:1}]);
    assert.match(await monitor.locator('.mm-current').textContent(),/省显存.*1 分钟释放/);
    assert.ok(await configure.isDisabled());
    mock.release=39;
    await waitText(monitor,'.mm-release',/0:39/);
    assert.equal(await profile.inputValue(),'lean');
    assert.equal(await idle.inputValue(),'1');

    await gpuGuard(page,mock);
    await closePanel();
    const closed=mock.reads;
    // Active release countdown uses a one-second poll. Wait through two ticks.
    await page.waitForTimeout(2200);
    assert.equal(mock.reads,closed,'Closing the model panel must stop polling');
    assert.deepEqual(errors,[]);
    console.log('PASS generator activity, cancellation, device polling, inference settings, GPU waits and one-job overrides');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
