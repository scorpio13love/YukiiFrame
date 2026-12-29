/** Isolated Playwright check. Jobs, hardware and policy are entirely simulated. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const baseURL=process.env.YUKII_URL;

async function mockInference(page,errors){
  const model={id:'trial-sd',name:'Test SD',kind:'SD',capability:'image',ready:true};
  const gpu={name:'Simulated device',free_mb:4096,total_mb:8192};
  const mock={submitted:0,cancelled:0,reads:0,writes:[],release:47};
  const policy={profile:'auto',idle_minutes:5};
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
    if(url==='/api/inference'&&['GET','POST'].includes(method)){
      const active=job?.status==='running'?{id,mode:job.mode,progress:job.progress,...job.activity}:null;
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

    await closePanel();
    const closed=mock.reads;
    // Active release countdown uses a one-second poll. Wait through two ticks.
    await page.waitForTimeout(2200);
    assert.equal(mock.reads,closed,'Closing the model panel must stop polling');
    assert.deepEqual(errors,[]);
    console.log('PASS generator activity, long steps, cancellation, device polling and inference settings');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
