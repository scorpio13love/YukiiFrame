/** Real image → SVD → timeline → H.264. Requires a running studio and the verified local SVD model. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const url=process.env.YUKII_URL||'http://127.0.0.1:7821';
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL:url,viewport:{width:1600,height:1000}});
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e)});
  const snap=async name=>{if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/'+name+'.png'});};
  const get=async path=>(await page.request.get(path)).json();
  try{
    page.setDefaultTimeout(12000);
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title','冬日小屋 · 视频测试');
    await page.click('#history');
    const source=process.env.YUKII_SOURCE_ID;
    const input=source?page.locator('[data-job="'+source+'"]:has(img)'):page.locator('#panel .item:has(img)').first();
    await input.getByText('固定到画布',{exact:true}).click();
    await page.locator('.reference').getByText('图生视频',{exact:true}).click();
    const gen=page.locator('.node.gen').last();
    assert.match(await gen.locator('select').first().innerText(),/stable-video-diffusion/);
    const submitted=page.waitForResponse(r=>r.url().endsWith('/api/jobs')&&r.request().method()==='POST');
    const start=Date.now();
    await gen.locator('[data-ui=run]').click();
    const response=await submitted;
    let job=await response.json();
    assert.equal(job.mode,'img2vid',job.error);
    console.log('Started',job.id);
    let last=0;
    while(!['done','error','cancelled'].includes(job.status)){
      if(Date.now()-start>450000)throw new Error('Video timeout');
      await page.waitForTimeout(1000);
      job=await get('/api/jobs/'+job.id);
      if(job.progress-last>.15){last=job.progress;console.log('SVD',last);}
    }
    assert.equal(job.status,'done',job.error);
    console.log('Generated',job.video_url,(Date.now()-start)/1000,'s');
    await page.locator('.result video').waitFor();
    await page.locator('.reference .toCut').click();
    await page.locator('.tl-props input').first().fill('1');
    await page.locator('.tl-props input').first().press('Enter');
    await page.locator('.tl-props input').first().blur();
    await page.click('#fit');
    await page.locator('.result .toCut').last().click();
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='2');
    await page.click('#fit');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:120000});
    const path=await page.getAttribute('.tl-download','href');
    assert.ok((await page.request.get(path)).ok());
    console.log('Exported',path);
    await page.waitForTimeout(3700);
    await snap('export');
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.textContent('#clipCount'),'2');
    assert.equal(await page.locator('.result video').count(),1);
    await page.click('#gpu');
    const released=page.waitForResponse(r=>r.url().endsWith('/api/unload'));
    await page.click('#unload');
    assert.ok((await released).ok());
    assert.deepEqual(errors,[]);
  }catch(e){await snap('failure');throw e;}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
