/** Opt-in only via tools/test_browser.py --trial. No model or job mocks. */
const {chromium}=require('playwright');
const {writeFile}=require('node:fs/promises');
const assert=require('node:assert/strict');
const {YUKII_URL:baseURL,YUKII_FILM_BUNDLE:bundle,YUKII_CAPTURE:capture}=process.env;

async function checked(response,action){
  if(!response.ok()){
    const body=await response.json().catch(()=>null);
    throw Error(action+' failed ('+response.status()+'): '+(body?.error||response.statusText()));
  }
  return response;
}

async function chooseModels(api){
  // A cold CUDA check may outlive the first catalogue response. Finish it
  // before opening the dialog, which snapshots the ready models on entry.
  const deadline=Date.now()+60000;
  while(true){
    const {models,editor_only}=await api('/api/models');
    if(editor_only)throw Error('--trial needs a generation-enabled service');
    if(models.some(m=>m.checking)){
      if(Date.now()>deadline)throw Error('Timed out checking CUDA for the SVD trial');
      await new Promise(resolve=>setTimeout(resolve,1000));
      continue;
    }
    function choose(capability,kinds){
      const candidates=models.filter(m=>m.capability===capability&&kinds.includes(m.kind));
      for(const kind of kinds){
        const ready=candidates.find(m=>m.kind===kind&&m.ready);
        if(ready)return ready;
      }
      const reason=candidates.find(m=>m.reason)?.reason||'no matching Diffusers pipeline found';
      throw Error('No ready '+kinds.join('/')+' model for --trial. Check --models. '+reason);
    }
    return {image:choose('image',['LCM','SD','SDXL']),video:choose('video',['SVD'])};
  }
}

(async()=>{
  assert.ok(bundle&&baseURL,'Start this test with tools/test_browser.py --trial');
  const endpoint=new URL(baseURL);
  assert.ok(endpoint.protocol==='http:'&&endpoint.hostname==='127.0.0.1'&&endpoint.port&&endpoint.port!=='7821',
    'A temporary local test server is required');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1660,height:1060},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(20000);
  const api=async path=>(await checked(await page.request.get(path),path)).json();
  const screenshot=async name=>{
    if(capture)await page.screenshot({path:'.local/trial-'+name+'.png'});
  };
  try{
    await page.route('**/*',r=>new URL(r.request().url()).origin===endpoint.origin?r.continue():r.abort());
    const {image,video}=await chooseModels(api);
    console.log('Running local trial with',image.kind,'and',video.kind);
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const projectId=()=>new URL(page.url()).searchParams.get('project');
    const original=projectId();
    assert.ok(original,'Expected a separate initial project');
    await page.click('#gpu');
    await page.click('.mm-trial');
    await page.click('.trial-dialog[open] .tr-mode[data-mode=film]');
    await page.selectOption('.tr-image',image.id);
    await page.selectOption('.tr-video',video.id);
    const seed=Number(await page.inputValue('.tr-seed'));
    const prompts=await Promise.all(['.tr-prompt','.tr-variation'].map(s=>page.inputValue(s)));
    assert.ok(prompts.every(s=>s.trim())&&prompts[0]!==prompts[1]);
    await screenshot('setup');
    const [submission]=await Promise.all([
      page.waitForResponse(r=>r.url()===baseURL+'/api/runs'&&r.request().method()==='POST'),
      page.click('.tr-submit')
    ]);
    const run=await (await checked(submission,'Submitting trial')).json();
    assert.notEqual(run.project_id,original);
    assert.equal(run.steps.length,3);
    assert.deepEqual(run.steps.map(s=>s.id),run.targets);
    const runPath='/api/runs/'+run.id;
    await page.waitForFunction(()=>['done','failed','paused','cancelled'].includes(
      document.querySelector('.trial-dialog')?.dataset.status),null,{timeout:600000});
    const receipt=await api(runPath);
    assert.equal(receipt.status,'done',receipt.error||'Trial ended in state '+receipt.status);
    assert.equal(receipt.available,3);
    const jobs=receipt.steps.map(s=>{
      assert.equal(s.status,'done');
      assert.equal(s.results.length,1);
      return s.results[0].job;
    });
    assert.deepEqual(jobs.map(j=>j.mode),['txt2img','img2img','img2vid']);
    assert.deepEqual(jobs.map(j=>j.model_id),[image.id,image.id,video.id]);
    assert.deepEqual(jobs.map(j=>j.seed),[0,1,2].map(i=>(seed+i)%2147483648));
    assert.deepEqual(jobs.slice(0,2).map(j=>j.prompt),prompts);
    assert.equal(receipt.steps[1].results[0].params.url,jobs[0].image_url);
    assert.equal(receipt.steps[2].results[0].params.url,jobs[1].image_url);
    assert.equal((await api('/api/jobs')).jobs.length,3);
    await page.waitForFunction(()=>{
      const images=[...document.querySelectorAll('.tr-step img')];
      const movie=document.querySelector('.tr-step video');
      return images.length===2&&images.every(m=>m.naturalWidth===768&&m.naturalHeight===512)&&
        movie?.videoWidth===1024&&movie.videoHeight===576&&movie.readyState>=2&&movie.paused;
    });
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(projectId(),original);
    await screenshot('results');

    await page.click('.tr-collect');
    await page.locator('.trial-dialog').waitFor({state:'detached'});
    assert.equal(projectId(),run.project_id);
    assert.equal((await api(runPath)).collected,true);
    const project='/api/projects/'+run.project_id;
    const {document:doc}=await api(project);
    const results=[];
    for(const [i,step] of receipt.steps.entries()){
      const gen=doc.nodes.find(n=>n.id===step.id);
      assert.equal(gen.versions.length,1);
      assert.equal(gen.versions[0].id,jobs[i].id);
      assert.equal(gen.versions[0].url,jobs[i].image_url||jobs[i].video_url);
      if(i)assert.ok(doc.edges.some(e=>e.from===results[i-1]&&e.to===gen.id&&e.port==='image'));
      results.push(doc.edges.find(e=>e.from===gen.id&&e.port==='result').to);
    }
    await page.click('#fit');
    await screenshot('canvas');
    await page.click('.result[id="'+results[2]+'"] .toCut');
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='1');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const movie=await page.getAttribute('.tl-download','href');
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const final=await api(project);
    const {timeline,exports}=final.document;
    assert.deepEqual([timeline.width,timeline.height,timeline.fps],[1280,720,24]);
    assert.equal(timeline.clips.length,1);
    const [clip]=timeline.clips;
    assert.equal(clip.originNodeId,results[2]);
    assert.equal(clip.url,jobs[2].video_url);
    assert.equal(clip.duration,2);
    assert.equal(exports[0].url,movie);
    assert.deepEqual(exports[0].sequence,timeline);
    await screenshot('edit');
    const response=await checked(await page.request.get(project+'/bundle?version='+final.version),'Saving trial ZIP');
    await writeFile(bundle,await response.body(),{flag:'wx'});
    assert.deepEqual(errors,[]);
    console.log('PASS three-step trial, live previews, collection, video-only edit and project export');
  }catch(error){
    if(!page.isClosed()){
      console.error('Trial status',await page.locator('.tr-error,.tr-summary,.tr-notes,#notice').allTextContents());
      await screenshot('error');
    }
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
