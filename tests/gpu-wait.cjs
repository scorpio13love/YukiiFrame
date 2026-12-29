/** Isolated Chrome regression. Only project and asset storage reach the temporary service. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {png}=require('./svd-queue.cjs');
const baseURL=process.env.YUKII_URL;
const gpu={name:'Offline test',free_mb:3000,total_mb:12288,utilization:92};
const wait=reason=>({stage:'waiting_gpu',step:0,steps:25,elapsed:185,quiet:180,
  gpu_wait:{...gpu,reason,required_mb:6500,clear_samples:1,required_samples:3}});

async function mockQueue(page,errors){
  const models=[{id:'motion',name:'Test SVD',kind:'SVD',capability:'video',ready:true}];
  const state={submitted:0,starts:[],cancelled:[],job:null,run:null};
  await page.route('**/api/**',route=>{
    const req=route.request(),method=req.method(),path=new URL(req.url()).pathname;
    const reply=(json,status=200)=>route.fulfill({json,status});
    const {job,run}=state;
    if(path.startsWith('/api/projects')||path.startsWith('/api/assets'))return route.continue();
    if(method==='GET'){
      if(path==='/api/models')return reply({gpu,models,editor_only:false});
      if(path==='/api/device')return reply({gpu,loaded:[]});
      if(path==='/api/jobs')return reply({jobs:job?[job]:[]});
      if(job&&path==='/api/jobs/'+job.id)return reply(job);
      if(path==='/api/runs')return reply({runs:run?[run]:[]});
      if(path==='/api/inference'){
        const active=job?.status==='running'?{id:job.id,mode:job.mode,progress:job.progress,...job.activity}:
          run?.status==='running'?{id:'c'.repeat(32),mode:'img2vid',progress:0,...run.steps[1].activity}:null;
        return reply({gpu,active,queued:0,profile:'auto',gpu_guard:true,idle_minutes:5,loaded:false,
          loaded_ids:[],override:null,releasing:false,release_in:null,active_chunk:null});
      }
    }else if(method==='POST'){
      if(path==='/api/jobs'){
        const {seed,steps,submission_id,model_id}=req.postDataJSON();
        const id=String(++state.submitted).repeat(32);
        state.job={id,submission_id,model_id,mode:'img2vid',seed,steps,status:'running',progress:0,
          activity:wait(state.submitted===1?'both':'memory')};
        return reply(state.job,202);
      }
      if(job&&path==='/api/jobs/'+job.id+'/start-now'){
        assert.deepEqual(req.postDataJSON(),{});
        state.starts.push(job.id);
        job.progress=.16;
        job.activity={stage:'sampling',step:4,steps:25,elapsed:5,quiet:0};
        return reply({started:true});
      }
      if(job&&path==='/api/jobs/'+job.id+'/cancel'){
        state.cancelled.push(job.id);
        job.cancel_requested=true;
        return reply(job);
      }
      if(run&&path==='/api/runs/'+run.id+'/cancel'){
        state.cancelled.push(run.id);
        run.status='cancelled';
        run.steps[1].status='cancelled'; // Deliberately leave stale wait details.
        return reply(run);
      }
    }
    errors.push('Unexpected request '+method+' '+path);
    return reply({error:'Unexpected route'},404);
  });
  return state;
}

(async()=>{
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use tools/test_browser.py with its isolated temporary service');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1650,height:1020},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const state=await mockQueue(page,errors);
    await page.goto('/',{waitUntil:'networkidle'});
    await page.setInputFiles('#file',{name:'sample.png',mimeType:'image/png',buffer:png});
    await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    const gen=page.locator('.node.gen').last();
    const run=gen.locator('[data-ui=run]'),cancel=gen.locator('.cancel-task');
    const panel=gen.locator('.job-progress'),device=panel.locator('.jp-device');
    const monitor=page.locator('#panel .mm-gpu-wait');
    const stage=phase=>gen.locator('.job-progress[data-stage="'+phase+'"]').waitFor();
    const closePanel=()=>page.click('#panel h2 button');
    const height=()=>gen.evaluate(n=>n.offsetHeight);
    const stop=async()=>{
      await cancel.click();
      await stage('cancelling');
      assert.equal(await device.count(),0);
      assert.ok(await cancel.isDisabled());
      state.job.status='cancelled';
      await panel.waitFor({state:'detached'});
    };

    await run.click();
    await stage('waiting_gpu');
    const initialHeight=await height();
    assert.match(await run.innerText(),/等待显卡/);
    assert.match(await panel.innerText(),/显卡忙.*显存不足/);
    assert.match(await panel.innerText(),/已等 3 分 5 秒/);
    assert.doesNotMatch(await panel.innerText(),/0\s*\/\s*25|加载|采样|用时较长|失败/);
    assert.ok(await cancel.isEnabled());
    assert.ok(await panel.locator('span,button').evaluateAll(items=>
      items.every(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1)));
    await device.click();
    await monitor.waitFor();
    await monitor.locator('.mm-start-now').click();
    await monitor.locator('.mm-start-back').click();
    assert.deepEqual(state.starts,[]);
    await closePanel();
    state.job.activity=wait('recovering');
    await panel.locator('.jp-hint').filter({hasText:/恢复检查中.*1\/3/}).waitFor();
    assert.equal(await height(),initialHeight);
    await device.click();
    await monitor.locator('.mm-start-now').click();
    await monitor.locator('.mm-start-confirm').click();
    await stage('sampling');
    assert.deepEqual(state.starts,[state.job.id]);
    assert.equal(await device.count(),0);
    assert.equal(await panel.locator('.jp-step').innerText(),'4 / 25 步');
    assert.equal(await height(),initialHeight);
    await closePanel();
    await stop();

    await run.click();
    await stage('waiting_gpu');
    assert.match(await panel.innerText(),/可用显存不足/);
    await stop();
    assert.deepEqual(state.cancelled,['1'.repeat(32),'2'.repeat(32)]);
    assert.equal(state.starts.length,1);

    state.run={id:'a'.repeat(32),project_id:'b'.repeat(32),title:'后台试拍',status:'running',
      created_at:Date.now()/1000,available:1,collected:false,steps:[
        {id:'still',video:false,count:1,completed:1,status:'done',progress:1},
        {id:'shot',video:true,count:2,completed:0,status:'running',progress:0,activity:wait('busy')}
      ]};
    const dialog=page.locator('#backgroundRuns[open]'),card=dialog.locator('.bg-run');
    await page.click('#background');
    await card.locator('.bg-device').waitFor();
    assert.equal(await card.locator('.bg-status').innerText(),'等待显卡');
    assert.match(await card.locator('.bg-wait').innerText(),/显卡忙/);
    assert.match(await card.locator('.bg-wait').innerText(),/已等 3 分 5 秒/);
    assert.equal(await card.locator('.bg-percent').innerText(),'33%');
    assert.match(await card.locator('.bg-step').last().innerText(),/等待显卡/);
    assert.ok(await card.locator('.bg-cancel').isEnabled());
    await card.locator('summary').click();
    state.run.steps[1].activity=wait('checking');
    await dialog.locator('.bg-refresh').click();
    await card.locator('.bg-wait-reason').filter({hasText:'检查显卡'}).waitFor();
    await page.setViewportSize({width:360,height:760});
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await card.locator('.bg-device').click();
    await monitor.waitFor();
    assert.equal(await dialog.count(),0);
    assert.ok(await monitor.locator('.mm-start-now').isVisible());
    await closePanel();
    await page.click('#background');
    await card.locator('.bg-cancel').click();
    await card.locator('.bg-status').filter({hasText:'已取消'}).waitFor();
    assert.ok(await card.locator('.bg-wait').isHidden());
    assert.equal(state.cancelled.at(-1),state.run.id);
    assert.equal(state.submitted,2);
    assert.equal(state.starts.length,1);
    assert.deepEqual(errors,[]);
    console.log('PASS GPU wait reasons, timing, device shortcut, explicit start and cancellation in both queues');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
