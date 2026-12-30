/** Parameter previews and graph edits must never initiate inference. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1400,height:900}});
    page.setDefaultTimeout(5500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const jobs=[];
    const still=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
    await page.route('**/outputs/*.png',r=>r.fulfill({contentType:'image/png',body:still}));
    await page.route('**/api/jobs**',r=>{
      const req=r.request(),path=new URL(req.url()).pathname;
      if(req.method()==='POST'&&path==='/api/jobs'){
        const job={...req.postDataJSON(),id:randomUUID().replaceAll('-',''),mode:'txt2img',status:'queued',progress:0};
        jobs.push(job);return r.fulfill({status:202,json:job});
      }
      if(path==='/api/jobs')return r.fulfill({json:{jobs}});
      const job=jobs.find(j=>path==='/api/jobs/'+j.id);
      if(!job)return r.abort();
      return r.fulfill({json:{...job,status:'done',progress:1,image_url:'/outputs/'+job.id+'.png'}});
    });
    await page.route('**/api/models**',r=>r.fulfill({json:{gpu:{name:'Test'},models:[
      {id:'lab-local',name:'Local Studio',kind:'SD',ready:true,capability:'image'},
      {id:'lab-ph3',name:'Test P-H3',kind:'P-H3',ready:true,capability:'image'}
    ]}}));
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#genNode .run-batch');
    await page.click('#menu .mx-open');
    const items=page.locator('.mx-items label');
    assert.equal(await items.count(),2);
    await page.fill('#mx-prompt','{{光线}} 下的海岸，远处是灯塔');
    assert.ok(await page.isDisabled('.mx-apply'));
    await page.fill('.mx-vars input','夕阳 | 清晨');
    await page.fill('#mx-steps','4, 8');
    assert.equal(await items.count(),8);
    await page.fill('#mx-seed','1,2,3,4,5,6,7');
    assert.ok(await page.isDisabled('.mx-apply'));
    await page.fill('#mx-seed','11, 11');
    assert.equal(await items.count(),4);
    await items.nth(1).click();
    if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/matrix.png'});
    await page.click('.mx-apply');
    assert.equal(await page.locator('.node.gen.selected').count(),3);
    assert.equal(await page.locator('.node.result.selected').count(),3);
    await page.click('#selection .run-selection');
    assert.equal(await page.locator('#runPlan .rp-targets li').count(),3);
    await page.click('.rp-dismiss');
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    const doc=(await (await page.request.get('/api/projects/'+id)).json()).document;
    const G=await import('../web/graph.js');
    const gens=doc.nodes.filter(n=>n.type==='gen');
    assert.deepEqual(gens.slice(1).map(n=>G.settings(doc,n).prompt),['夕阳 下的海岸，远处是灯塔','清晨 下的海岸，远处是灯塔','清晨 下的海岸，远处是灯塔']);
    assert.deepEqual(gens.slice(1).map(n=>[n.steps,n.seed]),[[4,11],[4,11],[8,11]]);
    assert.equal(doc.groups.at(-1).ids.length,9);
    await page.click('#undo');
    assert.equal(await page.locator('.node.gen').count(),1);
    await page.click('#fit');
    await page.selectOption('#genNode [data-ui=model]','lab-ph3');
    await page.click('#genNode .more');
    await page.click('#menu .mx-open');
    assert.ok(await page.isDisabled('#mx-steps'));
    await page.setViewportSize({width:390,height:760});
    assert.ok(await page.locator('#matrix').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await page.click('.mx-insert');
    await page.fill('.mx-vars input','a|b');
    assert.equal(await items.count(),4);
    await page.keyboard.press('Escape');
    assert.equal(jobs.length,0);
    await page.setViewportSize({width:1400,height:900});
    await page.click('#genNode .more');
    await page.click('#menu .mx-open');
    await page.fill('#mx-prompt','coast at {{time}}');
    await page.fill('.mx-vars input','dawn | dusk');
    await page.fill('#mx-seed','112');
    await page.click('.mx-apply');
    await page.click('.run-selection');
    await page.click('.rp-start');
    await page.waitForFunction(()=>document.querySelector('#board b').textContent==='2',null,{timeout:12000});
    assert.deepEqual(jobs.map(j=>[j.seed,j.prompt,j.steps]),[[112,'coast at dawn',8],[112,'coast at dusk',8]]);
    await page.click('#board');
    assert.equal(await page.locator('.rb-card').count(),2);
    assert.deepEqual(errors,[]);
    console.log('PASS matrix previews, subset, branches, run preflight, persistence, undo, P-H3, mobile and result board');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
