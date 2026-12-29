/** Source video I/O and reordered selections through the actual editor and encoder. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,windowsHide:true,timeout:25000,maxBuffer:8*1024*1024});
}
function source(){
  // One brightness level per source frame, like a 14-frame SVD take.
  const input=Buffer.concat(Array.from({length:14},(_,i)=>Buffer.alloc(160*90*3,10+18*i)));
  return ffmpeg(['-f','rawvideo','-s','160x90','-pix_fmt','rgb24','-framerate','7','-i','pipe:0',
    '-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov',
    '-bf','0','-f','mp4','pipe:1'],input);
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1560,height:980},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const ok=async response=>{
      if(!response.ok())throw Error(await response.text());
      return response.json();
    };
    const {createDocument,addNode}=await import('../web/graph.js');
    const video=await ok(await page.request.post('/api/assets',{data:source(),
      headers:{'Content-Type':'video/mp4','X-File-Name':'source.mp4'}}));
    const doc=createDocument(true);
    doc.assets=[video];
    const node=addNode(doc,'asset',0,0,{asset:video});
    const {id}=await ok(await page.request.post('/api/projects',{data:{title:'Source ranges',document:doc}}));
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      return (await ok(await page.request.get('/api/projects/'+id))).document;
    };
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const dialog=page.locator('#selects');
    const first=dialog.locator('.sl-first'),last=dialog.locator('.sl-last');
    const click=cls=>dialog.locator('.sl-'+cls).click();
    const show=async selector=>{
      await page.locator(selector).click();
      await page.waitForSelector('#selects .sl-first:enabled');
    };
    const range=async(a,b)=>{
      await first.fill(String(a));
      await last.fill(String(b));
    };
    await show('.reference .pick-ranges');
    assert.match(await dialog.locator('.sl-rate').innerText(),/源视频 7 fps/);
    assert.equal(await last.inputValue(),'14');
    await click('next');
    await page.keyboard.press('i');
    await page.keyboard.press('o');
    assert.equal(await first.inputValue(),'2');
    assert.equal(await last.inputValue(),'2');
    await click('add');
    assert.ok(await dialog.locator('.sl-one').isHidden());
    await range(11,8);
    assert.ok(await dialog.locator('.sl-add').isDisabled());
    await range(9,10);
    await click('add');
    const rows=dialog.locator('.sl-row');
    await rows.last().locator('.sl-up').click();
    await rows.first().locator('.sl-edit').click();
    await last.fill('11');
    await click('add');
    await range(10,13);
    await click('add');
    await rows.last().locator('.sl-remove').click();
    assert.equal(await rows.count(),2);
    await click('submit');
    await dialog.waitFor({state:'detached'});
    const saved=await save();
    const clips=saved.timeline.clips;
    assert.equal(clips.length,2);
    assert.deepEqual(clips.map(c=>[c.start,c.duration]),[[1.142858,.428571],[.142858,.142857]]);
    assert.ok(clips.every(c=>c.url===video.url&&c.assetId===video.id&&c.originNodeId===node.id));
    assert.equal(new Set(clips.map(c=>c.id)).size,2);
    assert.equal(saved.assets.length,1);
    await page.click('#undo');
    assert.equal((await save()).timeline?.clips?.length||0,0);
    await page.click('#redo');
    assert.deepEqual((await save()).timeline.clips,clips);
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const movie=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.ok(movie.ok());
    // Compare the same central pixel in RGB. Downscaling the whole picture
    // to a single gray pixel introduces a size-dependent brightness bias.
    const pixels=ffmpeg(['-i','pipe:0','-an','-vf','crop=8:8','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],await movie.body());
    const decoded=Array.from(pixels.filter((_,i)=>i%(8*8*3)===0),v=>Math.round((v-10)/18));
    assert.deepEqual(decoded,[8,8,8,8,9,9,9,10,10,10,1,1,1,1]);

    await page.reload({waitUntil:'networkidle'});
    await page.click('#assets');
    await show('.lib-selects');
    await click('loop');
    await click('play');
    await page.waitForFunction(()=>!document.querySelector('.sl-video').paused);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    assert.deepEqual((await save()).timeline.clips,clips);

    // Even without FFprobe, a playable file can be marked on the project clock.
    await page.route('**/api/video-info',r=>r.fulfill({status:503,json:{error:'Unavailable'}}));
    await show('.lib-selects');
    assert.match(await dialog.locator('.sl-rate').innerText(),/项目帧率 24 fps/);
    await range(13,24);
    await click('one');
    await dialog.waitFor({state:'detached'});
    const third=(await save()).timeline.clips.at(-1);
    assert.deepEqual([third.start,third.duration],[.5,.5]);
    assert.deepEqual(errors,[]);
    console.log('Source in/out, list editing, frame-accurate MP4, undo, library, fallback and reload passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
