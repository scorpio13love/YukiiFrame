/** Opt-in GPU test. One branch starts at an empty text-to-image template and
 * finishes with an SVD clip, a rendered edit and a portable project. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1760,height:960}});
  page.setDefaultTimeout(10000);
  const errors=[],jobs=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',async response=>{
    if(response.url().endsWith('/api/jobs')&&response.request().method()==='POST'){
      const job=await response.json();
      console.log('Job',job.mode,job.id,job.error||'');
      jobs.push(job);
    }
  });
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await page.request.get('/api/projects/'+id)).json();
  }
  const capture=async name=>{
    if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/'+name+'.png'});
  };
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title','松林晨光 · 从提示词到短片');
    const select=async (gen,re)=>{
      const option=(await gen.locator('[data-ui=model] option').allTextContents()).find(name=>re.test(name));
      assert.ok(option,'Install the local pipeline matching '+re);
      await gen.locator('[data-ui=model]').selectOption({label:option});
    };
    await select(page.locator('#genNode'),/LCM_Dreamshaper/);
    await page.click('#imageNode h2',{button:'right'});
    await page.locator('#menu').getByText('新建图生视频分支',{exact:true}).click();
    const target=page.locator('.gen').last();
    await select(target,/stable-video-diffusion/);
    const start=Date.now();
    const project=await save();
    console.log('Project',project.id);
    await target.locator('h2').click({button:'right'});
    await page.locator('#menu').getByText('运行到这里',{exact:true}).click();
    await page.waitForSelector('#branchProgress:visible');
    await page.waitForSelector('#branchProgress',{state:'hidden',timeout:600000});
    console.log('Branch',Math.round((Date.now()-start)/1000),'s',await page.textContent('#notice'));
    assert.deepEqual(jobs.map(j=>j.mode),['txt2img','img2vid']);
    await page.waitForFunction(()=>document.querySelector('.result video')?.videoWidth===1024);
    const generated=await save();
    const generators=generated.document.nodes.filter(n=>n.type==='gen');
    assert.equal(generators[1].versions[0].params.url,generators[0].versions[0].url);
    await page.locator('.result .toCut').first().click();
    await page.getByLabel('画面适配').selectOption('cover');
    const duration=page.getByLabel('时长 (秒)');
    await duration.fill('1');
    await duration.press('Tab');
    await page.locator('.result .toCut').last().click();
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='2');
    await page.click('#fit');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const movie=await page.getAttribute('.tl-download','href');
    const final=await save();
    const sequence=final.document.timeline;
    assert.equal(sequence.clips[0].fit,'cover');
    assert.deepEqual(sequence.clips.map(c=>c.duration),[1,2]);
    assert.equal(final.document.exports[0].url,movie);
    const packageResponse=await page.request.get('/api/projects/'+final.id+'/bundle?version='+final.version);
    assert.equal(packageResponse.status(),200);
    assert.ok((await packageResponse.body()).length>50000);
    console.log('Film',movie,'Project',final.id,'version',final.version);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.textContent('#clipCount'),'2');
    await page.click('#cut');
    await page.click('#fit');
    await page.locator('.tl-visual .tl-clip').last().click();
    await page.waitForTimeout(750);
    await capture('film');
    await page.click('#gpu');
    const released=page.waitForResponse(r=>r.url().endsWith('/api/unload'));
    await page.click('#unload');
    assert.ok((await released).ok());
    assert.deepEqual(errors,[]);
  }catch(e){
    console.error('Notice',await page.textContent('#notice'));
    await capture('film-error');
    throw e;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
