/** Compare real full-length and range exports in the isolated Chrome runner. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {chromium}=require('playwright');

async function fixture(page){
  const {createDocument,addNode,uid}=await import('../web/graph.js');
  async function post(route,data,headers){
    const response=await page.request.post('/api/'+route,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  }
  const dir=await mkdtemp(join(tmpdir(),'yukii-compare-')),path=join(dir,'shots.mp4');
  try{
    // Both the film start (0) and the range start (12) change color after
    // exactly one frame. The second clip begins on a third color at 24.
    const source=['color=red:s=320x180:r=24:d=2',
      "drawbox=c=yellow:t=fill:enable='between(n,1,11)'",
      "drawbox=c=blue:t=fill:enable='eq(n,12)'",
      "drawbox=c=magenta:t=fill:enable='between(n,13,23)'",
      "drawbox=c=lime:t=fill:enable='between(n,24,34)'",
      "drawbox=c=cyan:t=fill:enable='gte(n,35)'"].join(',');
    execFileSync(process.env.YUKII_FFMPEG||'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',source,
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=2',
      '-c:v','libx264','-threads','1','-bf','0','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',path],
    {timeout:30000,windowsHide:true});
    const asset=await post('assets',await readFile(path),{'X-File-Name':'shots.mp4','Content-Type':'video/mp4'});
    const doc=createDocument(true),node=addNode(doc,'asset',0,0,{asset});
    doc.assets.push(asset);
    doc.timeline={width:320,height:180,fps:24,workArea:{first:0,end:24},audio:[],
      clips:[0,1].map(start=>({id:uid(),kind:'video',assetId:asset.id,name:asset.name,url:asset.url,
        originNodeId:node.id,start,sourceDuration:2,duration:1}))};
    const {id}=await post('projects',{title:'Compare MP4 exports',document:doc});
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    return '/api/projects/'+id;
  }finally{await rm(path,{force:true});await rmdir(dir);}
}

// currentTime may already point to the seek target before Chrome presents
// its pixels. Follow each new load, including swaps, retries and reopens.
async function trackFrames(page){
  return page.evaluateHandle(()=>{
    const delivered=new WeakMap();
    document.addEventListener('loadstart',event=>{
      const video=event.target;
      if(!video.matches?.('#exportCompare video'))return;
      const state={};
      delivered.set(video,state);
      video.requestVideoFrameCallback(function frame(now,metadata){
        if(!video.isConnected||delivered.get(video)!==state)return;
        state.frame=metadata;
        video.requestVideoFrameCallback(frame);
      });
    },true);
    return delivered;
  });
}

const red=[255,0,0],yellow=[255,255,0],blue=[0,0,255],magenta=[255,0,255],green=[0,255,0],cyan=[0,255,255];

(async()=>{
  const baseURL=process.env.YUKII_URL?.replace(/\/$/,'');
  assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated local test server');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1600,height:1000},serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    const errors=[],exports=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',r=>{
      if(r.method()==='POST'&&r.url()===baseURL+'/api/exports')exports.push(r.postDataJSON());
    });
    const path=await fixture(page);
    const action=key=>page.locator('#timeline [data-action='+key+']').click();
    const counter=page.locator('#timeline .tl-counter');
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      const response=await page.request.get(path);
      assert.ok(response.ok());
      const {document:{view,...doc}}=await response.json();
      return doc;
    }
    async function render(key){
      const previous=await page.getAttribute('.tl-download','href');
      await action(key);
      await page.waitForFunction(previous=>{
        const link=document.querySelector('.tl-download');
        return !link.hidden&&link.getAttribute('href')!==previous;
      },previous,{timeout:45000});
      return page.getAttribute('.tl-download','href');
    }
    const older=await render('rangeExport'),full=await render('export');
    await action('rangeEdit');
    await page.fill('.tl-range-first','13');
    await page.fill('.tl-range-last','36');
    await action('rangeApply');
    const partial=await render('rangeExport');
    await action('rangeClear');
    await action('first');
    await action('nextFrame');
    const before=await save();
    assert.deepEqual(before.exports.map(e=>e.url),[partial,full,older]);
    assert.deepEqual(before.exports[0].sequence.workArea,{first:12,end:36});
    assert.equal(before.timeline.workArea,undefined);
    assert.equal(await counter.textContent(),'2 / 48 帧');

    const dialog=page.locator('#exportCompare[open]'),ui=key=>dialog.locator('.ec-'+key);
    const pressed=key=>ui(key).getAttribute('aria-pressed');
    const frames=await trackFrames(page);
    async function open(){
      await page.click('#history');
      await page.click('#panel .export-history');
      await page.click('#panel .export-compare');
      await dialog.waitFor();
    }
    async function pair(a,b){
      assert.equal(await ui('a').inputValue(),String(a));
      assert.equal(await ui('b').inputValue(),String(b));
    }
    async function display(left,right){
      for(const [side,index] of [['a',left],['b',right]]){
        const entry=before.exports[Number(await ui(side).inputValue())];
        const local=index-(entry.sequence.workArea?.first??0);
        const video=ui('video-'+side);
        await page.waitForFunction(({side,frames,url,local})=>{
          const v=document.querySelector('#exportCompare .ec-video-'+side),shown=frames.get(v)?.frame;
          return v.paused&&!v.seeking&&v.readyState>=2&&v.currentSrc.endsWith(url)&&shown&&
            Math.abs(shown.mediaTime-local/24)<.001&&performance.now()>=shown.expectedDisplayTime;
        },{side,frames,url:entry.url,local});
        assert.ok((await ui('frame-'+side).textContent()).includes('第 '+(index+1)+' 帧'));
        const pixel=await video.evaluate(v=>{
          const ctx=document.createElement('canvas').getContext('2d');
          ctx.drawImage(v,0,0,1,1);
          return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
        });
        const expected=index===0?red:index<12?yellow:index===12?blue:index<24?magenta:index<35?green:cyan;
        assert.ok(pixel.every((v,i)=>Math.abs(v-expected[i])<20),'Side '+side+' frame '+index+' RGB '+pixel);
      }
    }
    async function audio(key,muted){
      await ui(key).click();
      assert.equal(await pressed(key),'true');
      assert.deepEqual(await Promise.all(['a','b'].map(s=>ui('video-'+s).evaluate(v=>v.muted))),muted);
    }
    // Damage only the older comparison candidate, including its panel
    // thumbnail. Remove the route before retrying the original MP4 URL.
    const failure=route=>route.fulfill({status:503,body:''});
    await page.route(baseURL+older,failure);
    await open();
    await pair(1,0);
    for(const key of ['pair','mute','project'])assert.equal(await pressed(key),'true');
    await display(12,12);
    await ui('next').click();
    await display(13,13);
    await ui('prev').click();
    await display(12,12);
    await ui('marker').selectOption({value:'12'});
    await display(24,24);
    await ui('last').click();
    await display(35,35);
    await ui('first').click();
    await display(12,12);
    await ui('a').selectOption({value:'2'});
    await ui('retry').waitFor();
    assert.ok(await ui('error').isVisible());
    assert.ok(await ui('play').isDisabled()&&await ui('restore-a').isDisabled());
    await page.unroute(baseURL+older,failure);
    await ui('retry').click();
    await pair(2,0);
    await display(12,12);
    assert.equal(await ui('seek').getAttribute('max'),'11');
    await ui('swap').click();
    await pair(0,2);
    await display(12,12);
    await ui('swap').click();
    await display(12,12);
    await ui('a').selectOption({value:'1'});
    await pair(1,0);
    await display(12,12);
    await ui('relative').click();
    await display(0,12);
    await ui('next').click();
    await display(1,13);
    await ui('wipe').click();
    const divider=ui('divider');
    await divider.waitFor();
    const {x,y,width,height}=await divider.boundingBox();
    await page.mouse.move(x+width/2,y+height/2);
    await page.mouse.down();
    await page.mouse.move(x+width*.65,y+height/2,{steps:6});
    await page.mouse.up();
    const split=Number(await divider.inputValue());
    assert.ok(split>62&&split<68,'Divider did not move: '+split);
    assert.equal(await ui('stage').evaluate(el=>parseFloat(el.style.getPropertyValue('--ec-split'))),split);
    await display(1,13);
    // At 57%, the pixel was on side B before the drag. Inspect the
    // composite as well as the two decoders, so a detached mask fails.
    const strip=execFileSync(process.env.YUKII_FFMPEG||'ffmpeg',['-nostdin','-v','error','-i','pipe:0',
      '-vf','scale=100:1:flags=neighbor','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
    {input:await ui('stage').screenshot({animations:'disabled'}),timeout:15000,windowsHide:true});
    for(const [x,color] of [[57,yellow],[74,magenta]]){
      const pixel=Array.from(strip.subarray(x*3,x*3+3));
      assert.ok(color.every((v,i)=>Math.abs(v-pixel[i])<20),'Wipe '+x+'%: '+pixel);
    }
    await ui('pair').click();
    await audio('audio-a',[false,true]);
    await audio('audio-b',[true,false]);
    await audio('mute',[true,true]);
    await ui('play').click();
    await page.waitForFunction(()=>document.querySelector('#exportCompare .ec-seek').valueAsNumber>=4);
    await ui('play').click();
    assert.equal(await pressed('play'),'false');
    for(const side of ['a','b'])assert.ok(await ui('video-'+side).evaluate(v=>v.paused));
    await ui('close').click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await counter.textContent(),'2 / 48 帧');
    assert.deepEqual(await save(),before);

    await action('compareExports');
    await dialog.waitFor();
    await pair(1,0);
    await display(12,12);
    await ui('relative').click();
    await display(0,12);
    await ui('next').click();
    await display(1,13);
    await ui('restore-b').click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await counter.textContent(),'14 / 48 帧','Restore uses the selected side’s absolute frame');
    assert.deepEqual(await save(),{...before,timeline:before.exports[0].sequence});
    await page.click('#undo');
    assert.deepEqual(await save(),before);
    assert.equal(exports.length,3,'Comparison and restore do not submit exports');
    assert.deepEqual(errors,[]);
    await frames.dispose();
    console.log('PASS real MP4 comparison, overlap, relative frames, markers, wipe, audio, retry and restore');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
