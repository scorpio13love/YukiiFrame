/** Opt-in real inference with no page or active frontend while the run executes. */
const assert=require('node:assert/strict');
const {request}=require('playwright');

module.exports=async function closeAndCollect(browser,before,errors,timeout){
  let url=before.url(), baseURL=new URL(url).origin;
  const viewport=before.viewportSize();
  const submitted=before.waitForResponse(r=>r.url().endsWith('/api/runs')&&r.request().method()==='POST');
  await before.click('#runPlan .rp-background');
  const receipt=await submitted;
  assert.equal(receipt.status(),202,await receipt.text());
  const {id,project_id}=await receipt.json();
  assert.equal(project_id,new URL(url).searchParams.get('project'));
  await before.close();
  assert.equal(browser.contexts().flatMap(ctx=>ctx.pages()).length,0);
  const path='/api/runs/'+id,deadline=Date.now()+timeout;
  if(process.env.YUKII_RESTART){
    const fs=require('node:fs/promises');
    let marker;
    while(Date.now()<deadline){
      try{marker=JSON.parse(await fs.readFile(process.env.YUKII_RESTART,'utf8'));break;}
      catch(e){if(e.code!=='ENOENT')throw e;}
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert.ok(marker,'no replacement service');
    baseURL=new URL(marker.url).origin;
    assert.match(baseURL,/^http:\/\/127\.0\.0\.1:\d+$/);
    url=baseURL+'/?project='+project_id;
    const resume=await browser.newPage({baseURL,viewport});
    await resume.goto(url,{waitUntil:'networkidle'});
    const paused=await (await resume.request.get(path)).json();
    assert.equal(paused.status,'paused');
    assert.equal(paused.available,2);
    assert.equal(paused.steps[1].results[0].job.id,marker.first);
    await resume.locator('.gen').last().locator('[data-ui=run]:enabled').waitFor();
    await resume.click('#background');
    if(process.env.YUKII_CAPTURE)await resume.screenshot({path:'.local/resume.png'});
    const restarted=resume.waitForResponse(r=>r.url().endsWith(path+'/resume'));
    await resume.click('.bg-run[data-id="'+id+'"] .bg-resume');
    const accepted=await restarted;
    assert.ok(accepted.ok(),await accepted.text());
    await resume.close();
    console.log('Resumed from the first saved segment on a fresh service',marker.first);
  }
  const check=await request.newContext({baseURL});
  let run;
  try{
    do{
      run=await (await check.get(path)).json();
      if(run.status==='done')break;
      assert.ok(['queued','running'].includes(run.status),run.error||run.status);
      await new Promise(resolve=>setTimeout(resolve,600));
    }while(Date.now()<deadline);
    assert.equal(run.status,'done');
    assert.equal(run.collected,false);
    const doc=(await (await check.get('/api/projects/'+project_id)).json()).document;
    assert.ok(doc.nodes.filter(n=>n.type==='gen').every(n=>!n.versions.length));
    assert.equal((await (await check.get('/api/jobs')).json()).jobs.length,run.available);
  }finally{await check.dispose();}
  const page=await browser.newPage({baseURL,viewport});
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(url,{waitUntil:'networkidle'});
  await page.click('#background');
  const card=page.locator('.bg-run[data-id="'+id+'"]');
  await card.locator('.bg-collect').waitFor();
  if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/collect.png'});
  const saved=page.waitForResponse(r=>r.url().endsWith(path+'/collect'));
  await card.locator('.bg-collect').click();
  const confirmation=await saved;
  assert.ok(confirmation.ok(),await confirmation.text());
  assert.equal((await confirmation.json()).collected,true);
  await card.locator('.bg-collect').waitFor({state:'hidden'});
  await page.click('.bg-close');
  console.log('Collected',run.available,'versions after closing the original page');
  return {page,jobs:run.steps.flatMap(step=>step.results.map(result=>result.job))};
};
