/** Run via tools/smoke_multi_ref.py with local P-H3 weights. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1520,height:960}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(10000);
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    const {models}=await (await page.request.get('/api/models')).json();
    const model=models.find(m=>m.kind==='P-H3'&&m.ready);
    assert.ok(model,'Expected P-H3 Image');
    const field=key=>page.locator('.node.gen [data-ui='+key+']');
    await field('model').selectOption(model.id);
    await page.fill('.node.text textarea',process.argv[4]);
    await page.setInputFiles('#file',process.argv[2]);
    await page.waitForSelector('.reference');
    await page.click('#fit');
    if(!await page.locator('.reference.used').count())await page.click('.reference .use');
    await page.click('.mr-open');
    await page.setInputFiles('#multiRef input[type=file]',process.argv[3]);
    await page.waitForSelector('#multiRef .mr-extra');
    await page.screenshot({path:'references.png'});
    await page.click('#multiRef .mr-apply');
    await field('seed').fill('2352');
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/jobs'),
      field('run').click()
    ]);
    let job=await response.json();
    assert.equal(response.status(),202,job.error);
    const body=response.request().postDataJSON();
    assert.equal(body.extra_images.length,1);
    assert.ok(body.image&&body.extra_images[0]!==body.image);
    while(['running','queued'].includes(job.status)){
      await page.waitForTimeout(1500);
      const next=await (await page.request.get('/api/jobs/'+job.id)).json();
      if(next.progress!==job.progress)console.log(next.status,next.progress);
      job=next;
    }
    assert.equal(job.status,'done',job.error);
    await fs.writeFile('result.png',await (await page.request.get(job.image_url)).body());
    await page.waitForSelector('.result [data-ui=result]:visible');
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    await page.reload({waitUntil:'networkidle'});
    await page.click('#fit');
    await page.screenshot({path:'canvas.png'});
    const id=new URL(page.url()).searchParams.get('project');
    const project=await (await page.request.get('/api/projects/'+id)).json();
    const gen=project.document.nodes.find(n=>n.type==='gen');
    assert.deepEqual(gen.extra_images,body.extra_images);
    assert.deepEqual(gen.versions.at(-1).params.extra_images,body.extra_images);
    const zip=await page.request.get('/api/projects/'+id+'/bundle?version='+project.version);
    assert.equal(zip.status(),200);
    await fs.writeFile('scene.yukii.zip',await zip.body());
    assert.deepEqual(errors,[]);
  }catch(e){
    await page.screenshot({path:'failure.png'});throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
