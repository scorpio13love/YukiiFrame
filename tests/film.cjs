/** Opt-in GPU test. One branch starts at an empty text-to-image template and
 * finishes with an SVD clip, a rendered edit and a portable project. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';
const motion=process.env.YUKII_MOTION==='1';
const segments=motion?Number(process.env.YUKII_SEGMENTS||1):1;
const seconds=(14+13*(segments-1))/(motion?5:7);
const takes=process.env.YUKII_TAKES==='1';
const videoSize=process.env.YUKII_VIDEO_SIZE||'1024x576';
const native=videoSize.split('x').map(Number);
const edit=(process.env.YUKII_EDIT_SIZE||'1280x720').split('x').map(Number);
const crop=process.env.YUKII_CROP==='1'?{x:.5,y:.56,zoom:1.1}:undefined;
const fit=crop?'cover':'contain';
const storedSize=videoSize==='1024x576'?undefined:videoSize;

(async()=>{
  assert.equal(native[0]*edit[1],native[1]*edit[0],'timeline preset must match the SVD aspect ratio');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const background=process.env.YUKII_BACKGROUND==='1';
  let page=await browser.newPage({baseURL,viewport:{width:1760,height:960}});
  page.setDefaultTimeout(10000);
  const errors=[],jobs=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',async response=>{
    if((response.url().endsWith('/api/jobs/batch')||response.url().endsWith('/api/jobs/sequence'))&&response.ok()){
      jobs.push(...(await response.json()).jobs);
    }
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
  async function frame(dialog,prefix){
    await dialog.locator('.'+prefix+'-apply:enabled').waitFor();
    for(const key of ['zoom','x','y']){
      const slider=dialog.locator('.'+prefix+'-'+key);
      const amount=Math.round(crop[key]*100);
      await slider.evaluate((el,n)=>{
        el.value=String(n);
        for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
      },amount);
      assert.equal(Number(await slider.inputValue()),amount);
    }
    if(prefix==='fc')await capture('film-crop');
    await dialog.locator('.'+prefix+'-apply').click();
    await dialog.waitFor({state:'hidden'});
  }
  function checkMotion(config){
    assert.equal(config.fps,5);
    assert.equal(config.motion_bucket_id,90);
    assert.equal(config.noise_aug_strength,.04);
    assert.equal(config.image_fit??'cover',fit);
    assert.equal(config.video_size,storedSize);
    assert.deepEqual(config.image_crop,crop);
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title','松林晨光 · 从提示词到短片');
    const select=async (gen,re)=>{
      await gen.locator('[data-ui=model] option').filter({hasText:re}).first().waitFor({state:'attached',timeout:30000});
      const option=(await gen.locator('[data-ui=model] option').allTextContents()).find(name=>re.test(name));
      assert.ok(option,'Install the local pipeline matching '+re);
      await gen.locator('[data-ui=model]').selectOption({label:option});
    };
    await select(page.locator('#genNode'),/LCM_Dreamshaper/);
    if(takes){
      await page.click('#genNode .run-batch');
      await page.click('#menu .batch-4');
      await page.waitForSelector('#imageNode .version:has-text("4 / 4")',{timeout:240000});
      const state=(await save()).document;
      assert.deepEqual(state.pending,{});
      const versions=state.nodes.find(n=>n.id==='genNode').versions;
      assert.deepEqual(versions.map(v=>v.params.seed),[42,43,44,45]);
      const files=await Promise.all(versions.map(async v=>(await page.request.get(v.url)).body()));
      assert.equal(new Set(files.map(b=>b.toString('base64'))).size,4);
      await page.click('#imageNode .versions');
      await page.click('.vp-card[data-id="'+versions[0].id+'"] .vp-select');
      await page.waitForFunction(()=>[...document.querySelectorAll('#versionPicker img')].filter(img=>img.naturalWidth===512).length===5);
      await capture('film-takes');
      await page.click('.vp-pin');
      assert.equal((await save()).document.nodes.find(n=>n.id==='imageNode').pinned,versions[0].id);
      console.log('Four distinct images, pinned first take');
    }else if(crop){
      // Framing needs real pixels. The downstream run should reuse this take.
      await page.click('#genNode [data-ui=run]');
      await page.waitForSelector('#imageNode .version:has-text("1 / 1")',{timeout:240000});
      assert.deepEqual((await save()).document.pending,{});
    }
    await page.click('#imageNode h2',{button:'right'});
    await page.locator('#menu').getByText('新建图生视频分支',{exact:true}).click();
    let target=page.locator('.gen').last();
    await select(target,/stable-video-diffusion/);
    if(motion){
      await target.locator('select[data-ui=video_size]').selectOption(videoSize);
      await target.locator('[data-ui=image_fit]').selectOption(fit);
      if(crop){
        await target.locator('button[data-ui=crop]').click();
        await frame(page.locator('#frameEditor[open]'),'fc');
      }
      await target.locator('[data-ui=segments]').selectOption(String(segments));
      await target.locator('[data-ui=fps]').selectOption('5');
      for(const [key,value] of [['motion_bucket_id',90],['noise_aug_strength',.04]]){
        await target.locator('[data-ui='+key+']').evaluate((el,value)=>{
          el.value=value;
          el.dispatchEvent(new Event('input',{bubbles:true}));
        },value);
      }
      await capture('film-controls');
    }
    const start=Date.now();
    const project=await save();
    if(motion)checkMotion(project.document.nodes.find(n=>n.video&&n.type==='gen'));
    console.log('Project',project.id,'SVD',videoSize,'first frame',crop||fit);
    const selection=motion&&!takes&&!crop;
    if(selection){
      await page.locator('#genNode h2').click();
      await target.locator('h2').click({modifiers:['Shift']});
      await page.click('#selection .run-selection');
      assert.equal(await page.locator('#runPlan .rp-step[data-run=true]').count(),2);
      assert.ok((await page.textContent('#rp-summary')).includes((1+segments)+' 个任务'));
      await capture('film-plan');
      if(background){
        const collected=await require('./collect.cjs')(browser,page,errors,600000*segments);
        page=collected.page;
        jobs.push(...collected.jobs);
        target=page.locator('.gen').last();
      }else await page.click('#runPlan .rp-start');
    }else{
      await target.locator('h2').click({button:'right'});
      await page.locator('#menu').getByText('运行到这里',{exact:true}).click();
    }
    if(!background){
      await page.waitForSelector('#branchProgress:visible');
      await page.waitForSelector('#branchProgress',{state:'hidden',timeout:600000*segments});
    }
    console.log('Branch',Math.round((Date.now()-start)/1000),'s',await page.textContent('#notice'));
    assert.deepEqual(jobs.map(j=>j.mode),[...Array(takes?4:1).fill('txt2img'),...Array(segments).fill('img2vid')]);
    await page.waitForFunction(([width,height])=>{
      const video=document.querySelector('.result video');
      return video?.videoWidth===width&&video.videoHeight===height;
    },native);
    const generated=await save();
    const generators=generated.document.nodes.filter(n=>n.type==='gen');
    assert.equal(generators[1].versions[0].params.url,generators[0].versions[0].url);
    assert.equal(generators[1].versions.length,segments);
    for(const [i,take] of generators[1].versions.entries()){
      assert.equal(take.params.segments||1,i+1);
      assert.equal(take.params.seed,generators[1].seed);
      const submitted=jobs.at(i-segments);
      assert.equal(take.id,submitted.id);
      assert.equal(submitted.frames,14+13*i);
      assert.deepEqual([submitted.width,submitted.height],native);
      if(motion){
        checkMotion(submitted);
        checkMotion(take.params);
      }
      if(segments>1)assert.equal(submitted.segment_seed,(submitted.seed+i)%2**31);
    }
    if(motion){
      checkMotion(generators[1]);
      assert.ok((await page.locator('.result [data-ui=meta]').last().innerText()).includes('5 fps · '+seconds+' 秒'));
    }
    if(motion){
      if(selection){
        await page.click('#selection .run-selection');
        assert.equal(await page.locator('#runPlan .rp-step[data-run=false]').count(),2);
        assert.ok(await page.locator('#runPlan .rp-start').isDisabled());
        await page.click('#runPlan .rp-cancel');
        if(!background)await page.click('#selection .select-results');
      }else{
        await page.locator('.result h2').first().click();
        await page.locator('.result h2').last().click({modifiers:['Shift']});
      }
      await page.click('#selection .batch-cut');
      await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='2');
      await page.keyboard.press('Escape');
    }else await page.locator('.result .toCut').first().click();
    if(motion){
      assert.equal(await page.locator('.tl-size').inputValue(),edit.join(' × '),'initial aspect from the take');
      if(crop){
        const [still,video]=(await save()).document.timeline.clips;
        assert.deepEqual(still.camera,[{t:0,...crop}],'source still should inherit the same crop');
        assert.equal(video.camera,undefined);
      }
    }
    if(!motion)await page.getByLabel('画面适配').selectOption('cover');
    const duration=page.getByLabel('时长 (秒)');
    await duration.fill('1');
    await duration.press('Tab');
    if(!motion)await page.locator('.result .toCut').last().click();
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='2');
    await page.click('#fit');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const movie=await page.getAttribute('.tl-download','href');
    const final=await save();
    const sequence=final.document.timeline;
    assert.deepEqual([sequence.width,sequence.height],edit);
    assert.equal(sequence.clips[0].fit,motion&&!crop?'blur':'cover');
    if(crop)assert.deepEqual(sequence.clips[0].camera,[{t:0,...crop}]);
    assert.equal(sequence.clips[0].url,generators[0].versions[0].url);
    assert.deepEqual(sequence.clips.map(c=>c.duration),[1,seconds]);
    assert.equal(sequence.clips[1].url,generators[1].versions.at(-1).url);
    assert.equal(sequence.clips[1].camera,undefined,'native video must not be cropped twice');
    assert.equal(final.document.exports[0].url,movie);
    assert.deepEqual(final.document.exports[0].sequence,sequence);
    const packageResponse=await page.request.get('/api/projects/'+final.id+'/bundle?version='+final.version);
    assert.equal(packageResponse.status(),200);
    const bundle=await packageResponse.body();
    assert.ok(bundle.length>50000);
    if(process.env.YUKII_FILM_BUNDLE){
      await require('node:fs/promises').writeFile(process.env.YUKII_FILM_BUNDLE,bundle,{flag:'wx'});
    }
    console.log('Film',movie,'Project',final.id,'version',final.version);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.textContent('#clipCount'),'2');
    if(await page.isHidden('#timeline'))await page.click('#cut');
    await page.click('#fit');
    assert.equal(await page.locator('.tl-size').inputValue(),edit.join(' × '));
    await page.locator('.tl-visual .tl-clip').last().click();
    await page.waitForTimeout(750);
    await capture('film');
    if(motion){
      assert.equal(await target.locator('select[data-ui=video_size]').inputValue(),videoSize);
      assert.equal(await target.locator('[data-ui=image_fit]').inputValue(),fit);
      const reopened=await save();
      const video=reopened.document.nodes.find(n=>n.type==='gen'&&n.video);
      checkMotion(video);
      checkMotion(video.versions.at(-1).params);
      assert.deepEqual(reopened.document.timeline,sequence);
      // The tail belongs to the generated take, even after further parameter edits.
      await target.locator('[data-ui=fps]').selectOption('14');
      if(storedSize)await target.locator('select[data-ui=video_size]').selectOption('1024x576');
      await page.click('[data-action=continue]');
      await page.waitForSelector('.frame');
      const continued=await save();
      const next=continued.document.nodes.filter(n=>n.video&&n.type==='gen').at(-1);
      assert.equal(next.fps,5);
      assert.equal(next.motion_bucket_id,90);
      assert.equal(next.noise_aug_strength,.04);
      assert.equal(next.image_fit??'cover',fit);
      assert.equal(next.video_size,storedSize);
      assert.equal(next.image_crop,undefined,'continuation starts from an already framed video');
      assert.equal(next.segments||1,segments);
      assert.deepEqual(continued.document.timeline,sequence);
      assert.equal(jobs.length,(takes?4:1)+segments,'continuation should wait for manual generation');
    }
    await page.click('#gpu');
    if(motion){
      await page.locator('.mm-card .mm-loaded').first().waitFor();
      const visible=(await (await page.request.get('/api/models')).json()).models;
      assert.deepEqual(visible.filter(m=>m.loaded).map(m=>m.id),[jobs.at(-1).model_id]);
      assert.equal(visible.find(m=>m.loaded).components.filter(c=>c.ready).length,5);
      await capture('film-models');
    }
    const released=page.waitForResponse(r=>r.url().endsWith('/api/unload'));
    await page.click('#unload');
    assert.ok((await released).ok());
    assert.deepEqual((await (await page.request.get('/api/device')).json()).loaded,[]);
    assert.deepEqual(errors,[]);
  }catch(e){
    if(!page.isClosed()){
      console.error('Notice',await page.textContent('#notice'));
      await capture('film-error');
    }
    throw e;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
