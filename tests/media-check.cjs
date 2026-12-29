/** Recover exact missing originals and keep a project's edits and identities. */
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
function makeVideo(colour){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error','-f','lavfi',
    '-i','color=c='+colour+':s=144x80:d=1:r=24','-an','-c:v','libx264','-threads','1',
    '-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-bf','0','-f','mp4','pipe:1'],
    {windowsHide:true,timeout:25000});
}
function asset(name,data){
  const id=createHash('sha256').update(data).digest('hex');
  return {id,kind:'video',name,url:'/api/assets/'+id,size_bytes:data.length};
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1456,height:910},serviceWorkers:'block'});
    const errors=[],attempts=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.url().includes('/recover?'))attempts.push(r.status());});
    page.setDefaultTimeout(11000);
    async function ok(r){
      if(!r.ok())throw Error(await r.text());
      return r.json();
    }
    const G=await import('../web/graph.js');
    const a=makeVideo('0xe45633'),b=makeVideo('0x076b4d'),wrong=makeVideo('0x4e3cc8');
    const left=asset('A.mp4',a),right=asset('B.mp4',b);
    const doc=G.createDocument(true);
    doc.assets=[left,right];
    doc.assetInfo[left.url]={name:'红色镜头',favorite:true,tags:['第一场']};
    const original=G.addNode(doc,'asset',0,0,{asset:left});
    doc.timeline={width:1280,height:720,fps:24,audio:[],clips:[left,right].map((v,i)=>({
      id:'clip'+i,kind:'video',name:v.name,url:v.url,assetId:v.id,start:.25,duration:.5,
      sourceDuration:1,...(!i?{originNodeId:original.id}:{})
    }))};
    const {id}=await ok(await page.request.post('/api/projects',{data:{title:'Missing reels',document:doc}}));
    const path='/api/projects/'+id;
    const read=async()=>ok(await page.request.get(path));
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const dialog=page.locator('#mediaCheck');
    async function open(){
      if(!await page.isVisible('.lib-check'))await page.click('#assets');
      await page.click('.lib-check');
      await dialog.waitFor();
    }
    const row=name=>dialog.locator('.mh-row').filter({hasText:name});
    await open();
    await page.waitForSelector('.mh-restore:visible');
    assert.equal(await dialog.locator('.mh-row[data-state=missing]').count(),2);
    assert.match(await row('红色镜头').innerText(),/画布/);
    assert.match(await row('B.mp4').innerText(),/时间线/);
    await page.fill('.mh-query','红色');
    assert.equal(await dialog.locator('.mh-row').count(),1);
    await page.fill('.mh-query','');
    await page.setViewportSize({width:355,height:645});
    assert.ok(await dialog.evaluate(d=>[d,...d.querySelectorAll('.mh-body,.mh-list,footer')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    await page.setViewportSize({width:1456,height:910});
    const file=(name,buffer)=>({name,buffer,mimeType:'video/mp4'});
    await page.setInputFiles('.mh-files',file('A.mp4',wrong));
    await dialog.locator('.mh-log').filter({hasText:'未匹配 1'}).waitFor();
    assert.deepEqual(attempts,[422]);
    assert.equal((await page.request.get(asset('',wrong).url)).status(),404);
    const before=await read();
    await page.setInputFiles('.mh-files',[file('renamed.mp4',b),file('copy.mp4',b),file('other.mp4',a)]);
    await dialog.locator('.mh-log').filter({hasText:'已找回 2'}).waitFor();
    assert.deepEqual(attempts,[422,201,409,201]);
    assert.match(await page.innerText('.mh-log'),/跳过 1 个已有文件/);
    assert.equal(await dialog.locator('[data-state=restored]').count(),2);
    assert.deepEqual(await read(),before);
    for(const [record,expected] of [[left,a],[right,b]]){
      assert.deepEqual(await (await page.request.get(record.url)).body(),expected);
    }
    await page.click('.mh-close');
    await page.waitForFunction(()=>document.querySelector('.reference video')?.readyState>=1);
    await page.click('#panel h2 button');
    if(!await page.isVisible('[data-action=export]'))await page.click('#cut');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const movie=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.ok(movie.ok());
    const decoded=execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error','-i','pipe:0','-an',
      '-vf','crop=8:8','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{input:await movie.body(),windowsHide:true});
    const stride=8*8*3;
    assert.equal(decoded.length,24*stride);
    for(let i=0;i<24;i++)assert.equal(decoded[i*stride]>160,i<12);
    assert.deepEqual((await read()).document.timeline.clips,doc.timeline.clips);
    // Transport errors are retryable, not permission to restore a file.
    let unavailable=true;
    await page.route('**'+left.url,r=>unavailable&&r.request().headers().range==='bytes=0-0'
      ?r.fulfill({status:503}):r.continue());
    await open();
    await row('红色镜头').locator('.mh-badge').filter({hasText:'读取失败'}).waitFor();
    await page.waitForSelector('.mh-retry:visible');
    assert.ok(await page.isHidden('.mh-restore'));
    unavailable=false;
    await page.click('.mh-retry');
    await row('红色镜头').locator('.mh-badge').filter({hasText:'可读取'}).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    const archived=await page.request.get(path+'/bundle?version='+(await read()).version);
    assert.ok(archived.ok());
    const restored=await ok(await page.request.post('/api/bundles',{data:await archived.body(),
      headers:{'Content-Type':'application/zip'}}));
    assert.deepEqual(restored.document.assetInfo[left.url],doc.assetInfo[left.url]);
    assert.deepEqual(restored.document.timeline.clips,doc.timeline.clips);
    assert.deepEqual(errors,[]);
    console.log('Media audit, wrong original, batch restore, preview refresh, export, retry and bundle passed');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
