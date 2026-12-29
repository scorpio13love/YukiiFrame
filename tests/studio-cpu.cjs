/** Opt-in, real CPU pipelines in the isolated studio prepared by the Python runner. */
const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {chromium}=require('playwright');

const {YUKII_URL:baseURL,YUKII_PROJECT:projectId,YUKII_FILM_BUNDLE:bundle,YUKII_CAPTURE:capture}=process.env;
const project='/api/projects/'+projectId;

async function checked(response){
  if(!response.ok()){
    const body=await response.json().catch(()=>null);
    throw Error(new URL(response.url()).pathname+' HTTP '+response.status()+' '+(body?.error||response.statusText()));
  }
  return response;
}

// The second video job is held by the runner inside its first sampling callback.
// A published first clip alone is not proof that we have reached that callback.
async function waitForRun(api,id,goal){
  const deadline=Date.now()+180000;
  let last='';
  while(Date.now()<deadline){
    const {runs}=await api('/api/runs');
    const run=runs.find(r=>r.id===id);
    assert.ok(run,'Missing submitted background run');
    last=run.status+' ('+run.available+'/4)';
    if(goal==='sampling'&&run.status==='running'&&run.available===3){
      const {jobs}=await api('/api/jobs');
      const current=jobs.find(j=>j.mode==='img2vid'&&j.submission_index===1&&j.status==='running');
      if(current?.progress>=.45)return current;
      if(current)last+=' progress '+current.progress;
    }else if(run.status===goal)return api('/api/runs/'+id);
    if(!['queued','running','pausing'].includes(run.status))
      throw Error('Expected '+goal+', got '+last+' '+(run.error||''));
    await delay(200);
  }
  throw Error('Timeout waiting for '+goal+', last state '+last);
}

(async()=>{
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Run only against the temporary local CPU test server');
  assert.match(projectId||'',/^[a-f0-9]{32}$/);
  assert.ok(bundle,'Missing output path YUKII_FILM_BUNDLE');
  if(capture)assert.ok(path.isAbsolute(capture),'YUKII_CAPTURE must be an absolute directory');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1720,height:1040},serviceWorkers:'block'});
    page.setDefaultTimeout(20000);
    const errors=[],actions=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      const route=new URL(r.url()).pathname;
      if(r.method()==='POST'&&/^\/api\/(runs|jobs)(\/|$)/.test(route))actions.push(route);
    });
    const api=async route=>(await checked(await page.request.get(route))).json();
    async function post(route,button){
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===baseURL+route),
        button.click()
      ]);
      return (await checked(response)).json();
    }
    async function snapshot(name){
      if(capture)await page.screenshot({path:path.join(capture,name+'.png')});
    }
    await page.goto('/?project='+projectId,{waitUntil:'networkidle'});
    assert.equal(new URL(page.url()).searchParams.get('project'),projectId);
    const generators=(await api(project)).document.nodes.filter(n=>n.type==='gen').map(n=>n.id);
    assert.equal(generators.length,3);
    await page.click('#fit');
    for(const [i,key] of generators.entries())
      await page.locator('.gen[id="'+key+'"] h2').click({modifiers:i?['Shift']:[]});
    await page.click('#selection .run-selection');
    const plan=page.locator('#runPlan[open]');
    await plan.waitFor();
    assert.deepEqual(await plan.locator('.rp-error').allTextContents(),[]);
    assert.deepEqual(await plan.locator('.rp-step[data-run=true]').evaluateAll(nodes=>nodes.map(n=>n.dataset.id)),generators);
    const submitted=await post('/api/runs',plan.locator('.rp-background'));
    assert.equal(submitted.project_id,projectId);
    assert.deepEqual(submitted.steps.map(step=>step.id),generators);
    const {id}=submitted,route='/api/runs/'+id;
    const card=page.locator('.bg-run[data-id="'+id+'"]');
    const status=phase=>page.locator('.bg-run[data-id="'+id+'"][data-status="'+phase+'"]').waitFor();
    const command=key=>post(route+'/'+key,card.locator('.bg-'+key));
    await page.click('#background');
    const interrupted=await waitForRun(api,id,'sampling');
    await command('pause');
    const paused=await waitForRun(api,id,'paused');
    assert.equal(paused.pause_reason,'manual');
    assert.equal(paused.available,3);
    assert.deepEqual(paused.steps.map(s=>s.completed),[1,1,1]);
    const prefix=paused.steps.flatMap(s=>s.results.map(r=>r.job.id));
    assert.equal(prefix.length,3);
    await status('paused');
    console.log('Paused during second video segment, preserved three completed versions');

    await page.reload({waitUntil:'networkidle'});
    await page.click('#background');
    await status('paused');
    assert.match(await card.locator('.bg-pause-note').innerText(),/手动暂停/);
    if(!await card.locator('.bg-details').evaluate(el=>el.open))await card.locator('summary').click();
    await snapshot('paused');
    await command('resume');
    const done=await waitForRun(api,id,'done');
    assert.equal(done.available,4);
    assert.deepEqual(done.steps.map(s=>s.completed),[1,1,2]);
    const jobs=done.steps.flatMap(s=>s.results.map(r=>r.job));
    assert.deepEqual(jobs.slice(0,3).map(j=>j.id),prefix,'Resuming must reuse the three completed versions');
    assert.notEqual(jobs[3].id,interrupted.id);
    assert.deepEqual(jobs.map(j=>j.mode),['txt2img','img2img','img2vid','img2vid']);
    assert.deepEqual(jobs.map(j=>j.seed),[41,42,43,43]);
    assert.deepEqual(jobs.map(j=>j.steps),[2,2,2,2]);
    assert.deepEqual(jobs.slice(2).map(j=>[j.segment_seed,j.frames,j.fps]),[[43,14,7],[44,27,7]]);
    await status('done');
    assert.equal((await command('collect')).collected,true);
    await card.locator('.bg-collect').waitFor({state:'hidden'});
    await page.click('.bg-close');
    const {document:doc}=await api(project);
    const versions=generators.map(key=>doc.nodes.find(n=>n.id===key).versions);
    assert.deepEqual(versions.map(v=>v.length),[1,1,2]);
    assert.deepEqual(versions.flat().map(v=>v.id),jobs.map(j=>j.id));
    assert.equal(versions[1][0].params.url,versions[0][0].url);
    assert.deepEqual(versions[2].map(v=>[v.params.url,v.params.segments||1]),[[versions[1][0].url,1],[versions[1][0].url,2]]);
    const results=generators.map(key=>doc.edges.find(e=>e.from===key&&e.port==='result').to);
    await page.click('#fit');
    await page.waitForFunction(({results,url})=>{
      const stills=results.slice(0,2).map(id=>document.getElementById(id).querySelector('[data-ui=result]'));
      const video=document.getElementById(results[2]).querySelector('video');
      return stills.every(img=>img?.naturalWidth===256&&img.naturalHeight===256)&&
        video?.currentSrc.endsWith(url)&&video.readyState>=2&&video.videoWidth===32&&video.videoHeight===16;
    },{results,url:jobs[3].video_url});
    await page.locator('.result[id="'+results[2]+'"] .toCut').click();
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='1');
    await page.click('#fit');
    await page.click('#timeline [data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const movie=await page.getAttribute('.tl-download','href');
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const final=await api(project),{timeline,exports}=final.document;
    assert.deepEqual([timeline.width,timeline.height,timeline.fps],[1280,720,24]);
    assert.equal(timeline.clips.length,1);
    const [clip]=timeline.clips;
    assert.equal(clip.originNodeId,results[2]);
    assert.equal(clip.url,jobs[3].video_url);
    assert.ok(clip.duration>=3.8,'Expected the full 27-frame version');
    assert.equal(exports[0].url,movie);
    assert.deepEqual(exports[0].sequence,timeline);
    await snapshot('finished');
    const zip=await checked(await page.request.get(project+'/bundle?version='+final.version));
    assert.deepEqual(actions,['/api/runs',route+'/pause',route+'/resume',route+'/collect']);
    assert.deepEqual(errors,[]);
    await writeFile(bundle,await zip.body(),{flag:'wx'});
    console.log('PASS CPU studio: real generation, pause, reload, resume, collection, timeline, export and bundle');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
