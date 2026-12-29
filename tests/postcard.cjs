/** Opt-in GPU check for the sample template. Uses the runner's disposable library. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {join}=require('node:path');
const {writeFile}=require('node:fs/promises');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&process.env.YUKII_FILM_BUNDLE&&new URL(baseURL).port!=='7821',
    'Use tools/test_browser.py --postcard with local LCM and SVD models');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1760,height:1100}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  async function capture(name){
    if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/postcard-'+name+'.png'});
  }
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await page.request.get('/api/projects/'+id)).json();
  }
  try{
    const until=Date.now()+45000;
    let inventory;
    do{
      inventory=(await (await page.request.get('/api/models')).json()).models;
      if(!inventory.some(m=>m.checking))break;
      await new Promise(r=>setTimeout(r,500));
    }while(Date.now()<until);
    const lcm=inventory.find(m=>m.ready&&/LCM_Dreamshaper/i.test(m.name));
    const svd=inventory.find(m=>m.ready&&m.capability==='video'&&/stable-video-diffusion-img2vid$/i.test(m.name));
    assert.ok(lcm&&svd,'Expected ready LCM DreamShaper and SVD pipelines');
    await page.addInitScript(([a,b])=>{
      localStorage.setItem('yukiiframe.default.image',a);
      localStorage.setItem('yukiiframe.default.video',b);
    },[lcm.id,svd.id]);
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#prompt','A lighthouse on a coastal headland at dawn, scarlet roof, rolling ocean waves, amber sunrise, landscape photograph');
    await page.selectOption('#size','512x768');
    await page.fill('#steps','7');
    await page.click('#run');
    await page.waitForFunction(()=>document.getElementById('result').naturalHeight===768,null,{timeout:240000});
    const original=await save();
    const image=original.document.nodes.find(n=>n.type==='gen').versions[0];
    const photo=await page.request.get(image.url);
    assert.ok(photo.ok());
    await page.click('#projects');
    await page.locator('#panel').getByText('空白项目',{exact:true}).click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','海岬晨光 · 动态明信片');
    await page.click('#templates');
    await page.setInputFiles('.tpl-file',join(__dirname,'../examples/portrait-postcard.yukii-template.json'));
    await page.click('.tpl-submit');
    await page.waitForSelector('.tp-upload');
    assert.ok(await page.isDisabled('.tpl-insert'));
    await page.setInputFiles('.tp-file',{name:'海岬.png',mimeType:'image/png',buffer:await photo.body()});
    await page.waitForSelector('.tpl-insert:enabled');
    await page.waitForFunction(()=>document.querySelector('.tp-thumb')?.naturalHeight===768);
    await capture('template');
    await page.click('.tpl-insert');
    assert.equal(await page.locator('.node.selected').count(),6);
    const inserted=await save();
    assert.notEqual(inserted.id,original.id);
    assert.equal(inserted.document.groups.length,2);
    assert.deepEqual(inserted.document.nodes.filter(n=>n.type==='gen').map(n=>n.model),[lcm.id,svd.id]);
    await page.click('#selection .run-selection');
    await page.waitForSelector('#runPlan[open]');
    assert.equal(await page.locator('#runPlan .rp-step[data-run=true]').count(),2);
    await page.click('#runPlan .rp-start');
    await page.waitForSelector('#branchProgress:visible');
    await page.waitForSelector('#branchProgress',{state:'hidden',timeout:600000});
    const doc=(await save()).document;
    const [still,video]=doc.nodes.filter(n=>n.type==='gen').map(n=>n.versions[0]);
    assert.ok(still&&video,await page.textContent('#notice'));
    assert.equal(still.params.url,doc.assets.find(a=>a.name==='海岬.png').url);
    assert.equal(video.params.url,still.url);
    assert.deepEqual([video.params.video_size,video.params.motion_bucket_id,video.params.fps],['576x1024',95,5]);
    assert.equal((await (await page.request.get('/api/jobs')).json()).jobs.length,3);
    await page.click('#selection .select-results');
    await page.click('#selection .batch-cut');
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='2');
    await page.keyboard.press('Escape');
    await page.locator('.tl-visual .tl-clip').first().click();
    const duration=page.getByLabel('时长 (秒)');
    await duration.fill('1');
    await duration.press('Tab');
    await page.click('#fit');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const final=await save();
    const timeline=final.document.timeline;
    assert.deepEqual([timeline.width,timeline.height],[720,1280]);
    assert.deepEqual(timeline.clips.map(c=>[c.url,c.duration]),[[still.url,1],[video.url,2.8]]);
    assert.deepEqual(final.document.exports[0].sequence,timeline);
    await page.locator('.tl-visual .tl-clip').last().click();
    await capture('studio');
    const bundle=await page.request.get('/api/projects/'+final.id+'/bundle?version='+final.version);
    assert.ok(bundle.ok());
    await writeFile(process.env.YUKII_FILM_BUNDLE,await bundle.body(),{flag:'wx'});
    await page.click('#gpu');
    await page.locator('.mm-card .mm-loaded').first().waitFor();
    const released=page.waitForResponse(r=>r.url().endsWith('/api/unload'));
    await page.click('#unload');
    assert.ok((await released).ok());
    assert.deepEqual((await (await page.request.get('/api/device')).json()).loaded,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS generated reference, imported portrait template, local image and video branch, two-shot export');
  }catch(e){
    console.error(await page.locator('#notice,.tpl-message').allTextContents(),errors);
    await capture('error');
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
