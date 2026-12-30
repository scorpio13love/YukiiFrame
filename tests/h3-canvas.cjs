/** Run only via tools/smoke_h3_canvas.py with local weights and Chrome. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  const frames=Number(process.argv[3]),size=process.argv[4];
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1550,height:1000},serviceWorkers:'block'});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.on('response',r=>{if(r.status()>=400)console.log(r.status(),new URL(r.url()).pathname.split('/')[1]);});
  const save=async()=>{
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await (await page.request.get('/api/projects/'+id)).json()).document;
  };
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    const models=(await (await page.request.get('/api/models')).json()).models;
    const h3=models.find(m=>m.kind==='H3-Video'&&m.ready&&m.turbo_available);
    assert.ok(h3,'Expected local FL2VA and Turbo LoRA');
    await page.setInputFiles('#file',process.argv[2]);
    await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    await page.locator('.gen.is-video [data-ui=model]').last().selectOption(h3.id);
    const card=page.locator('.gen.is-h3').last();
    const field=key=>card.locator('[data-ui='+key+']');
    await field('video_size').selectOption(size);
    await field('frames').selectOption(String(frames));
    await field('seed').fill('2352');
    await field('prompt').fill('A cinematic coastal landscape. A red and white lighthouse on a rocky island at sunrise, foaming waves break on the rocks, the camera slowly pushes forward. The lighthouse remains still. Natural sounds of ocean waves and wind only. No music or dialogue.');
    assert.ok(await field('turbo').isChecked());
    assert.equal(await field('steps').inputValue(),'8');
    await page.click('#fit');
    await save();
    await page.screenshot({path:'canvas.png'});
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/jobs'),
      field('run').click()
    ]);
    const job=await response.json();
    assert.equal(response.status(),202,job.error);
    assert.ok(job.h3&&job.turbo);
    let state=job;
    while(['queued','running'].includes(state.status)){
      await page.waitForTimeout(2000);
      const next=await (await page.request.get('/api/jobs/'+job.id)).json();
      if(next.progress!==state.progress)console.log(next.status,next.progress);
      state=next;
    }
    assert.equal(state.status,'done',state.error);
    await fs.writeFile('generated.mp4',await (await page.request.get(state.video_url)).body());
    await page.waitForFunction(size=>[...document.querySelectorAll('.result video')].some(v=>v.videoWidth+'x'+v.videoHeight===size),size);
    await page.locator('.result .toCut').last().click();
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='1');
    assert.equal(await page.locator('.tl-fps').inputValue(),'24');
    const doc=await save();
    const clip=doc.timeline.clips[0];
    assert.equal(clip.url,state.video_url);
    assert.ok(Math.abs(clip.duration-frames/24)<.001,JSON.stringify(clip));
    assert.ok(doc.nodes.some(n=>n.h3&&n.versions.at(-1)?.params.turbo));
    await page.reload({waitUntil:'networkidle'});
    assert.ok(await field('turbo').isChecked());
    await page.click('#fit');
    await page.screenshot({path:'timeline.png'});
    await page.click('[data-action=play]');
    await page.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>v.currentTime>0));
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const url=await page.getAttribute('.tl-download','href');
    await fs.writeFile('export.mp4',await (await page.request.get(url)).body());
    await save();
    const id=new URL(page.url()).searchParams.get('project');
    const project=await (await page.request.get('/api/projects/'+id)).json();
    assert.equal(project.document.exports[0].url,url);
    const bundle=await page.request.get('/api/projects/'+id+'/bundle?version='+project.version);
    assert.equal(bundle.status(),200);
    await fs.writeFile('scene.yukii.zip',await bundle.body());
    assert.deepEqual(errors,[]);
    console.log('PASS H3 Turbo canvas, result, timeline playback, reload and export');
  }catch(e){
    await page.screenshot({path:'failure.png'});
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
