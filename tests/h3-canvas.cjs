/** Run only via tools/smoke_h3_canvas.py with local weights and Chrome. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  const frames=Number(process.argv[3]),size=process.argv[4];
  const segments=Number(process.argv[5]),end=process.argv[6],steps=Number(process.argv[7]);
  const total=(frames-1)*segments+1;
  const remake=process.argv[12]==='remake';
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
    const h3=models.find(m=>m.kind==='H3-Video'&&m.ready&&(steps||m.turbo_available)&&
      (m.vae_precision==='INT8')===!!process.argv[9]);
    assert.ok(h3,'Expected local FL2VA and a compatible sampling mode');
    if(process.argv[2]){
      await page.setInputFiles('#file',process.argv[2]);
      if(remake)await page.locator('.reference .frame-pair').click();
      else await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    }else await page.click('#quickVideo');
    await page.locator('.gen.is-video [data-ui=model]').last().selectOption(h3.id);
    const card=page.locator('.gen.is-h3').last();
    const field=key=>card.locator('[data-ui='+key+']');
    await field('video_size').selectOption(size);
    await field('frames').selectOption(String(frames));
    await field('segments').selectOption(String(segments));
    if(process.argv[8]){
      await field('crop').click();
      const dialog=page.locator('#frameEditor[open]');
      await dialog.locator('.fc-apply:enabled').waitFor();
      for(const [key,amount] of [['zoom',105],['x',50],['y',12]]){
        await dialog.locator('.fc-'+key).evaluate((el,value)=>{
          el.value=String(value);
          for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
        },amount);
      }
      await page.screenshot({path:'crop.png'});
      await dialog.locator('.fc-apply').click();
    }
    if(end||remake){
      if(end)await field('end_file').setInputFiles(end);
      await field('end_preview').waitFor({state:'visible'});
      if(process.argv[8]){
        await field('end_crop').click();
        const dialog=page.locator('#frameEditor[open]');
        await dialog.locator('.fc-apply:enabled').waitFor();
        await dialog.locator('.fc-y').evaluate(el=>{
          el.value='8';
          for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
        });
        await page.screenshot({path:'end-crop.png'});
        await dialog.locator('.fc-apply').click();
      }
    }
    if(steps){
      if(await field('turbo').isChecked())await field('turbo').uncheck();
      await field('steps').fill(String(steps));
    }
    await field('seed').fill('2352');
    await field('prompt').fill('A cinematic coastal landscape. A red and white lighthouse on a rocky island at sunrise, foaming waves break on the rocks, the camera slowly pushes forward. The lighthouse remains still. Natural sounds of ocean waves and wind only. No music or dialogue.');
    assert.equal(await field('turbo').isChecked(),!steps);
    assert.equal(await field('steps').inputValue(),String(steps||8));
    await page.click('#fit');
    await save();
    await page.screenshot({path:'canvas.png'});
    const submit=async()=>{
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/jobs'),
        field('run').click()
      ]);
      const job=await response.json();
      assert.equal(response.status(),202,job.error);
      return job;
    };
    let job=await submit();
    assert.ok(job.h3);
    assert.equal(job.mode,process.argv[2]?'img2vid':'txt2vid');
    if(!process.argv[2])assert.ok(!job.image&&!job.input_url);
    assert.equal(job.turbo,!steps);
    assert.equal(job.frames,total);
    assert.equal(job.segment_frames,frames);
    if(end||remake)assert.ok(job.end_image);
    if(process.argv[8])assert.equal(job.image_crop.y,.12);
    if((end||remake)&&process.argv[8])assert.equal(job.end_image_crop.y,.08);
    if(process.argv[11]){
      assert.ok(segments>1);
      const path='/api/jobs/'+job.id;
      let part=job;
      while(['queued','running'].includes(part.status)&&!part.h3_completed){
        await page.waitForTimeout(300);
        part=await (await page.request.get(path)).json();
      }
      assert.equal(part.h3_completed,1,part.error);
      assert.ok((await page.request.post(path+'/cancel',{data:{}})).ok());
      await page.waitForFunction(async path=>(await (await fetch(path)).json()).status==='cancelled',path);
      console.log('Cancelled after first verified segment',part.gpu_peak_mb);
      await page.reload({waitUntil:'networkidle'});
      job=await submit();
    }
    let state=job;
    while(['queued','running'].includes(state.status)){
      await page.waitForTimeout(2000);
      const next=await (await page.request.get('/api/jobs/'+job.id)).json();
      if(next.progress!==state.progress)console.log(next.status,next.progress);
      state=next;
    }
    assert.equal(state.status,'done',state.error);
    if(process.argv[11])assert.equal(state.h3_resumed,1);
    console.log('Completed, resumed, GPU peak MiB',state.h3_completed,state.h3_resumed,state.gpu_peak_mb);
    await fs.writeFile('generated.mp4',await (await page.request.get(state.video_url)).body());
    await page.waitForFunction(size=>[...document.querySelectorAll('.result video')].some(v=>v.videoWidth+'x'+v.videoHeight===size),size);
    const split=!!process.argv[10]&&segments>1;
    await page.locator(split?'.result .split-sequence':'.result .toCut').last().click();
    await page.waitForFunction(count=>document.querySelector('#clipCount').textContent===String(count),split?segments:1);
    assert.equal(await page.locator('.tl-fps').inputValue(),'24');
    const doc=await save();
    assert.equal(doc.timeline.clips.length,split?segments:1);
    for(const [i,clip] of doc.timeline.clips.entries()){
      assert.equal(clip.url,state.video_url);
      const start=i?1+i*(frames-1):0;
      assert.ok(Math.abs(clip.start-start/24)<.001,JSON.stringify(clip));
      assert.ok(Math.abs(clip.duration-(split?frames-Number(i>0):total)/24)<.0011,JSON.stringify(clip));
    }
    const take=doc.nodes.find(n=>n.h3).versions.at(-1).params;
    assert.equal(take.turbo,!steps);
    assert.equal(take.frames,frames);
    assert.equal(take.segments||1,segments);
    assert.equal(take.end_image,job.end_image);
    assert.deepEqual(take.end_image_crop,job.end_image_crop);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await field('turbo').isChecked(),!steps);
    assert.equal(await field('segments').inputValue(),String(segments));
    if(end||remake)await field('end_preview').waitFor({state:'visible'});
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
    console.log('PASS H3 canvas, result, timeline playback, reload and export');
  }catch(e){
    await page.screenshot({path:'failure.png'});
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
