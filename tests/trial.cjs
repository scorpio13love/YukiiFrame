/** Isolated Chrome check. Real project storage and graph, deterministic local run receipts. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1400,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const picture={id:'still',name:'Sample LCM',kind:'LCM',ready:true,capability:'image'};
  const video={id:'motion',name:'Sample SVD',kind:'SVD',ready:true,capability:'video'};
  const gpu={name:'Test device',total_mb:8192,free_mb:6144};
  let models=[picture,video],editor=false;
  const errors=[],runs=[];
  const json=async path=>{
    const r=await page.request.get('/api/'+path);
    assert.equal(r.status(),200);
    return r.json();
  };
  const project=id=>json('projects/'+id);
  const count=async()=>(await json('projects')).projects.length;
  const current=()=>new URL(page.url()).searchParams.get('project');
  const trial=async()=>{
    await page.click('#gpu');
    await page.click('.mm-trial');
    await page.waitForSelector('.trial-dialog[open]');
  };
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if(new URL(r.url()).origin!==baseURL&&!r.url().startsWith('blob:'))errors.push('Unexpected origin');
    if(r.method()==='POST'&&r.url().endsWith('/api/jobs'))errors.push('Unexpected foreground job');
  });
  const records=new Map();
  function details(run){
    let available=0;
    const steps=run.steps.map((id,index)=>{
      const done=run.status==='done'||index===0;
      const params={model_id:picture.id,width:768,height:512,steps:7,seed:1829+index,
        prompt:index?'blue hour':'winter sunrise'};
      if(index){params.url=run.outputs[0].image_url;params.strength=.55;}
      if(done)available++;
      const waiting=index===1&&run.status==='running'&&!run.resumed;
      return {id,title:['文生图','图生图','图生视频'][index],video:index===2,count:1,
        completed:done?1:0,status:done?'done':index===2||run.status==='paused'?'waiting':'running',
        progress:done?1:run.status==='paused'?0:.25,
        activity:waiting?{stage:'waiting_gpu',elapsed:68,gpu_wait:{reason:'memory',free_mb:2100}}:null,
        results:done?[{job:run.outputs[index],params}]:[]};
    });
    return {...run,steps,available};
  }
  try{
    const pixel=Buffer.from(await page.evaluate(()=>{
      const canvas=document.createElement('canvas');
      canvas.width=24;canvas.height=16;
      return canvas.toDataURL().split(',')[1];
    }),'base64');
    await page.route('**/outputs/*.png',r=>r.fulfill({contentType:'image/png',body:pixel}));
    await page.route('**/api/models**',r=>r.fulfill({json:{models,gpu,editor_only:editor}}));
    await page.route('**/api/device',r=>r.fulfill({json:{gpu,loaded:[]}}));
    await page.route('**/api/runs**',async r=>{
      const req=r.request(),method=req.method(),path=new URL(req.url()).pathname;
      if(path==='/api/runs'){
        if(method==='GET')return r.fulfill({json:{runs:runs.map(details)}});
        const body=req.postDataJSON(),outputs=body.steps.map((_,i)=>{
          const id=(runs.length*10+i+1).toString(16).padStart(32,'0');
          return {id,image_url:'/outputs/'+id+'.png',video_url:null,seed:1829+i,status:'done'};
        });
        const run={...body,title:'本机试跑',created_at:Date.now()/1000,
          collected:false,status:'running',outputs,error:''};
        runs.push(run);records.set(run.id,run);
        if(runs.length===1)return r.abort('failed'); // First run accepted but acknowledgement lost.
        return r.fulfill({json:details(run)});
      }
      const [,id,action]=path.match(/^\/api\/runs\/([a-f0-9]{32})(?:\/(cancel|collect|pause|resume))?$/)||[];
      const run=records.get(id);
      if(!run){errors.push('Unknown trial ID');return r.fulfill({status:404});}
      if(method==='POST'&&action==='cancel')run.status='cancelled';
      if(method==='POST'&&action==='pause')Object.assign(run,{status:'pausing',pause_reason:'manual'});
      if(method==='POST'&&action==='resume'){
        if(run.status!=='paused')return r.fulfill({status:409,json:{error:'当前任务无法恢复'}});
        Object.assign(run,{status:'running',pause_reason:null,resumed:true});
        // The client must rediscover an accepted resume after losing its response.
        return r.abort('failed');
      }
      if(method==='POST'&&action==='collect')run.collected=true;
      return r.fulfill({json:details(run)});
    });
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#textNode textarea','Keep my original prompt');
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const owner=current(),before=await project(owner),n=await count();
    await trial();
    assert.equal(await page.getAttribute('.tr-mode[data-mode=film]','aria-pressed'),'true');
    assert.equal(await page.inputValue('.tr-image'),picture.id);
    assert.equal(await page.inputValue('.tr-video'),video.id);
    assert.equal(await count(),n);
    assert.equal(runs.length,0);
    await page.setViewportSize({width:390,height:740});
    assert.ok(await page.locator('.trial-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+2));
    await page.setViewportSize({width:1400,height:900});
    await page.fill('.tr-seed','-1');
    await page.click('.tr-submit');
    assert.match(await page.textContent('.tr-error'),/种子/);
    assert.equal(await count(),n);
    await page.fill('.tr-seed','1829');
    await page.click('.tr-submit');
    await page.waitForSelector('.tr-cancel:visible');
    assert.ok(await page.locator('.tr-step progress').evaluateAll(bars=>bars.length===3&&bars.every(bar=>{
      const box=bar.getBoundingClientRect(),step=bar.closest('.tr-step').getBoundingClientRect();
      return box.top>=step.top&&box.bottom<=step.bottom&&box.left>=step.left&&box.right<=step.right;
    })),'Each progress bar is inside its own step');
    assert.equal(runs.length,1);
    const film=runs[0];
    assert.equal(film.steps.length,3);
    assert.deepEqual(film.targets,film.steps);
    assert.equal(await count(),n+1);
    assert.notEqual(film.project_id,owner);
    assert.equal(current(),owner);
    const graph=(await project(film.project_id)).document;
    assert.deepEqual(graph.nodes.filter(v=>v.type==='gen').map(v=>v.model),['still','still','motion']);
    assert.match(await page.textContent('.tr-summary'),/等待显卡/);
    assert.match(await page.textContent('.tr-notes'),/可用显存不足.*2100.*1 分 8 秒/);
    const preview=await page.waitForSelector('.tr-step img');
    const cancelLeft=(await page.locator('.tr-cancel').boundingBox()).x;
    await page.click('.tr-pause');
    await page.waitForSelector('.trial-dialog[data-status=pausing]');
    assert.equal((await page.locator('.tr-cancel').boundingBox()).x,cancelLeft);
    assert.equal(await page.locator('.tr-resume:visible,.tr-collect:visible,.tr-pause:visible').count(),0);
    assert.doesNotMatch(await page.textContent('.tr-notes'),/显存/);
    film.status='paused';
    await page.waitForSelector('.tr-resume:visible');
    assert.equal(await page.locator('.tr-step[data-status=paused]').count(),2);
    assert.doesNotMatch(await page.textContent('.tr-notes'),/重启/);
    await page.setViewportSize({width:360,height:740});
    assert.ok(await page.locator('.tr-footer').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.click('.tr-resume');
    await page.waitForSelector('.tr-pause:enabled');
    assert.ok(film.resumed);
    assert.ok(await preview.evaluate(el=>el.isConnected&&el.naturalWidth>0));
    assert.equal(await count(),n+1);
    await page.setViewportSize({width:1400,height:900});
    await page.click('.tr-cancel');
    await page.waitForSelector('.tr-collect:visible');
    assert.equal(film.status,'cancelled');
    await page.click('.tr-close');
    await page.waitForSelector('.trial-dialog',{state:'detached'});
    assert.equal(current(),owner);
    assert.equal(film.collected,false);
    models=[picture,{...video,ready:false,checking:true}];
    await page.reload({waitUntil:'domcontentloaded'});
    await trial();
    assert.ok(await page.isDisabled('.tr-mode[data-mode=film]'));
    assert.equal(await page.getAttribute('.tr-mode[data-mode=remix]','aria-pressed'),'true');
    await page.fill('.tr-prompt','winter sunrise');
    await page.fill('.tr-variation','blue hour');
    models=[picture,video];
    await page.waitForSelector('.tr-mode[data-mode=film]:enabled');
    assert.equal(await page.getAttribute('.tr-mode[data-mode=remix]','aria-pressed'),'true');
    assert.equal(await page.inputValue('.tr-prompt'),'winter sunrise');
    assert.equal(await page.inputValue('.tr-variation'),'blue hour');
    await page.click('.tr-submit');
    await page.waitForSelector('.tr-cancel:visible');
    const remix=runs[1];
    assert.equal(remix.steps.length,2);
    remix.status='done';
    await page.waitForSelector('.tr-collect:visible');
    await page.waitForFunction(()=>[...document.querySelectorAll('.tr-step img')].filter(i=>i.naturalWidth).length===2);
    await page.click('.tr-collect');
    await page.waitForSelector('.trial-dialog',{state:'detached'});
    assert.equal(current(),remix.project_id);
    assert.equal(remix.collected,true);
    const draft=(await project(remix.project_id)).document;
    const gens=draft.nodes.filter(v=>v.type==='gen');
    assert.equal(gens.length,2);
    assert.deepEqual(gens.map(g=>g.versions.length),[1,1]);
    assert.equal(gens[1].versions[0].params.url,gens[0].versions[0].url);
    assert.equal(draft.assets.length,2);
    assert.deepEqual((await project(owner)).document,before.document);
    await page.click('#undo');
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    assert.equal((await project(remix.project_id)).document.assets.length,0);
    models=[];
    await page.reload({waitUntil:'networkidle'});
    await trial();
    assert.ok(!await page.locator('.tr-submit').isVisible()||await page.isDisabled('.tr-submit'));
    await page.keyboard.press('Escape');
    editor=true;
    await page.reload({waitUntil:'networkidle'});
    await page.click('#gpu');
    assert.equal(await page.locator('.mm-trial').count(),0);
    assert.equal(await count(),n+2);
    assert.equal(runs.length,2);
    assert.deepEqual(errors,[]);
    console.log('PASS model trial, project isolation, GPU wait, pause, lost resume receipt, cancel, collect, undo, missing models and editor');
  }catch(error){
    console.error(errors,await page.locator('.tr-error,#notice').allTextContents());
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
