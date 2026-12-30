/** A 30 fps range begins inside the first frame of a 24 fps movie. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function prepare(page){
  await page.goto('/',{waitUntil:'networkidle'});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  await page.setInputFiles('#file',{name:'rates.png',mimeType:'image/png',buffer:png});
  await page.click('.reference .toCut');
  await page.click('.tl-visual .tl-clip');
  const duration=page.getByLabel('时长 (秒)');
  await duration.fill('1');
  await duration.press('Tab');
  const action=key=>page.locator('#timeline [data-action='+key+']').click();
  async function render(key){
    const prior=await page.getAttribute('.tl-download','href');
    await action(key);
    await page.waitForFunction(prior=>{
      const link=document.querySelector('.tl-download');
      return !link.hidden&&link.getAttribute('href')!==prior;
    },prior,{timeout:45000});
    return page.getAttribute('.tl-download','href');
  }
  await page.selectOption('.tl-fps','24');
  const full=await render('export');
  await page.selectOption('.tl-fps','30');
  await action('rangeEdit');
  await page.fill('.tl-range-first','2');
  await page.fill('.tl-range-last','16');
  await action('rangeApply');
  return [full,await render('rangeExport')];
}

(async()=>{
  const baseURL=process.env.YUKII_URL?.replace(/\/$/,'');
  assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated local test server');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1600,height:1000}});
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const [full,range]=await prepare(page);
    // Inspect decoded presentation timestamps, independent of currentTime or UI labels.
    await page.evaluate(()=>{
      document.addEventListener('loadstart',({target:v})=>{
        if(!v.matches?.('#exportCompare video'))return;
        const state=v.presentation={};
        v.requestVideoFrameCallback(function frame(now,metadata){
          if(!v.isConnected||v.presentation!==state)return;
          state.time=metadata.mediaTime;
          v.requestVideoFrameCallback(frame);
        });
      },true);
    });
    await page.click('#timeline [data-action=compareExports]');
    const dialog=page.locator('#exportCompare[open]'),ui=key=>dialog.locator('.ec-'+key);
    await dialog.waitFor();
    async function pair(a,b,swap=false){
      const sides=[[full,a,a,24],[range,b,b-1,30]];
      if(swap)sides.reverse();
      for(const [i,[url,project,local,fps]] of sides.entries()){
        const key=i?'b':'a';
        await page.waitForFunction(({key,url,time})=>{
          const v=document.querySelector('#exportCompare .ec-video-'+key);
          return v.paused&&!v.seeking&&v.readyState>=2&&v.currentSrc.endsWith(url)&&
            Math.abs(v.presentation?.time-time)<.001;
        },{key,url,time:local/fps});
        assert.equal(await ui('frame-'+key).textContent(),'项目第 '+(project+1)+' 帧');
        assert.equal(await ui('local').nth(i).textContent(),'文件第 '+(local+1)+' 帧');
      }
    }
    await pair(0,1);
    // A shared boundary at 1/6 second advances both sides exactly once.
    for(const [a,b] of [[1,1],[1,2],[2,2],[2,3],[3,3],[3,4],[4,5]]){
      await ui('next').click();
      await pair(a,b);
    }
    await ui('prev').click();
    await pair(3,4);
    await ui('last').click();
    await pair(12,15);
    await ui('relative').click();
    await pair(0,1);
    await ui('next').click();
    await pair(0,2);
    await ui('last').click();
    await pair(11,15);
    await ui('swap').click();
    await pair(11,15,true);
    await ui('restore-b').click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await page.inputValue('.tl-fps'),'24');
    assert.equal(await page.textContent('#timeline .tl-counter'),'12 / 24 帧');
    await page.click('#undo');
    assert.equal(await page.inputValue('.tl-fps'),'30');
    assert.deepEqual(errors,[]);
    console.log('PASS real 24/30 fps comparison, shared cuts, range offsets, swap, restore and undo');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
