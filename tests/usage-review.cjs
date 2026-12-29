/** Same-file timeline references, real media durations and the project store.
 * Run via tools/test_browser.py against its temporary localhost server. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

async function fixture(page){
  const {createDocument,addNode}=await import('../web/graph.js');
  const post=async(endpoint,data,headers)=>{
    const response=await page.request.post('/api/'+endpoint,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  };
  async function upload(key,seconds,audio=false){
    const dir=await mkdtemp(path.join(tmpdir(),'yukii-usage-'));
    const name=key+(audio?'.wav':'.mp4'),file=path.join(dir,name);
    const source=audio?'anullsrc=r=24000:cl=mono':'color='+key+':s=320x180:r=24';
    const encode=audio?['-c:a','pcm_s16le']:
      ['-c:v','libx264','-bf','0','-threads','1','-pix_fmt','yuv420p','-movflags','+faststart'];
    try{
      execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error','-f','lavfi','-i',source,
        '-t',String(seconds),...encode,file],{timeout:30000,windowsHide:true});
      return await post('assets',await readFile(file),
        {'Content-Type':audio?'audio/wav':'video/mp4','X-File-Name':name});
    }finally{await rm(file,{force:true});await rmdir(dir);}
  }
  const red=await upload('red',6),blue=await upload('blue',2),lime=await upload('lime',7);
  const sound=await upload('room',5,true),other=await upload('quiet',8,true);
  const doc=createDocument(true);
  doc.assets=[red,blue,lime,sound,other];
  const old=addNode(doc,'asset',0,0,{asset:red});
  const target=addNode(doc,'asset',420,0,{asset:lime});
  const voice=addNode(doc,'asset',0,450,{asset:sound});
  const base={assetId:red.id,url:red.url,name:red.name,originNodeId:old.id,kind:'video',sourceDuration:6};
  const audio={assetId:sound.id,url:sound.url,name:sound.name,originNodeId:voice.id,kind:'audio',sourceDuration:5};
  doc.timeline={width:1280,height:720,fps:24,workArea:{first:4,end:91},
    clips:[
      {...base,id:'intro',start:.25,duration:2,fit:'contain',volume:.7},
      {...base,id:'slow',start:.5,duration:2,speed:.5,muted:true,fadeIn:.2,fadeOut:.35,fit:'cover',
        transition:{type:'dissolve',duration:.2},camera:[{t:0,x:0,y:.25,zoom:1.5},{t:1,x:1,y:1,zoom:2}]},
    ],
    cutaways:[{...base,id:'insert',at:.5,start:.25,duration:1,speed:1.5,fit:'cover',fadeOut:.25}],
    overlays:[{...base,id:'window',at:1.5,start:3,duration:1.5,x:.9,y:.1,scale:.35,opacity:.8,fadeIn:.4}],
    audio:[
      {...audio,id:'room',at:.3,start:.25,duration:2,speed:1.25,volume:.4,fadeIn:.3,fadeOut:.2},
      {...audio,id:'echo',at:2.5,start:2,duration:1,volume:.6},
    ]};
  const {id}=await post('projects',{title:'Timeline references',document:doc});
  return {id,red,blue,lime,sound,other,target};
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1620,height:1020},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    // Timeline audio elements are detached. Observe actual playing events
    // without replacing the decoder or the native play/pause methods.
    await page.addInitScript(()=>{
      window.playedVoices=[];
      window.Audio=new Proxy(window.Audio,{
        construct(target,args,newTarget){
          const player=Reflect.construct(target,args,newTarget);
          player.addEventListener('playing',()=>{
            window.playedVoices.push({url:new URL(player.currentSrc).pathname,speed:player.playbackRate});
          });
          return player;
        },
      });
    });
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if(r.method()==='POST'&&/\/api\/(jobs|runs|exports)(\/|$)/.test(r.url()))errors.push(r.url());
    });
    const {id,red,blue,lime,sound,other,target}=await fixture(page);
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const read=async()=>{
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      const {document:{view,...doc}}=await response.json();
      return doc; // locating a reference can re-center the canvas viewport
    };
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return read();
    };
    const before=await save();
    const dialog=page.locator('#usageReview');
    const ui=key=>dialog.locator('.ur-'+key);
    const row=key=>dialog.locator('.ur-row[data-key="'+key+'"]');
    const check=key=>row(key).locator('.ur-check');
    const candidate=asset=>dialog.locator('.ur-candidate[data-url="'+asset.url+'"]');
    const hear=async asset=>{
      await page.click('#timeline [data-action=first]');
      await page.evaluate(()=>window.playedVoices.length=0);
      const play=page.locator('#timeline [data-action=play]');
      await play.click();
      await page.waitForFunction(()=>window.playedVoices.length>0);
      await play.click();
      assert.deepEqual(await page.evaluate(()=>window.playedVoices[0]),{url:asset.url,speed:1.25});
    };
    const library=async (asset,counts)=>{
      await page.click('#assets');
      const filter=page.locator('.lib-usage-filter');
      for(const [value,count] of Object.entries(counts)){
        await filter.selectOption(value);
        await page.waitForFunction(n=>document.querySelectorAll('.lib-card:not([hidden])').length===n,count);
      }
      await page.locator('.lib-card').filter({hasText:asset.name}).locator('.lib-usage').click();
      await dialog.waitFor();
    };
    const close=async key=>{
      await ui(key).click();
      await dialog.waitFor({state:'hidden'});
    };
    async function locate(key,clip){
      await row(key).locator('.ur-locate').click();
      await dialog.waitFor({state:'hidden'});
      await page.waitForSelector('.tl-clip[data-id="'+clip+'"][aria-pressed=true]:visible');
      await page.click('.tl-usage');
      await dialog.waitFor();
      assert.ok(await check(key).isChecked());
      assert.equal(await dialog.locator('.ur-check:checked').count(),1);
    }

    // Walk all three visual tracks without changing the saved cut.
    await library(red,{unused:3,used:2,multiple:2,'':5});
    assert.equal(await ui('row').count(),4);
    assert.equal(await candidate(other).count(),0);
    await locate('cutaways:0','insert');
    await locate('overlays:0','window');
    await locate('clips:1','slow');
    await ui('search').fill('blue');
    await candidate(blue).click();
    assert.ok(await candidate(lime).isHidden());
    // The two previews use the selected occurrence's trimmed source window.
    // The separate reference selector must never change the edit targets.
    const aligned=async t=>page.waitForFunction(seconds=>{
      const videos=[...document.querySelectorAll('#usageReview video')];
      return videos.length===2&&videos.every(v=>v.readyState>=2&&v.muted&&v.paused&&!v.seeking&&
        Math.abs(v.currentTime-seconds)<.002);
    },t);
    assert.equal(await ui('reference').inputValue(),'clips:1');
    await ui('seek').fill('12');
    await aligned(.75);
    await ui('play').click();
    await page.waitForFunction(()=>document.querySelector('.ur-seek').valueAsNumber>14);
    await ui('play').click();
    await ui('reference').selectOption('overlays:0');
    await ui('target').locator('.ur-over').waitFor();
    assert.equal(await dialog.locator('.ur-check:checked').count(),1);
    assert.ok(await check('clips:1').isChecked());
    await ui('reference').selectOption('cutaways:0');
    await ui('seek').fill('8');
    await aligned(.75);
    // The trimmed slow shot fits 2s on its own. Adding the overlay
    // requires 3 + 1.5 seconds, so none of the changes can be committed.
    await dialog.locator('.ur-apply:enabled').waitFor();
    assert.match(await ui('required').innerText(),/1\.5/);
    await check('overlays:0').check();
    assert.match(await ui('required').innerText(),/4\.5/);
    await ui('apply').click();
    await ui('error').waitFor();
    assert.match(await ui('error').innerText(),/不足|时长|长度|短|超出|需要/);
    assert.deepEqual(await read(),before);
    await close('cancel');
    assert.deepEqual(await save(),before);
    assert.ok(await page.locator('#undo').isDisabled());

    await page.click('.tl-usage');
    await ui('all').check();
    assert.equal(await dialog.locator('.ur-check:checked').count(),4);
    await check('clips:0').uncheck();
    await candidate(lime).click();
    await close('apply');
    const expected=structuredClone(before);
    const cut=expected.timeline;
    for(const item of [cut.clips[1],cut.cutaways[0],cut.overlays[0]]){
      Object.assign(item,{assetId:lime.id,name:lime.name,url:lime.url,sourceDuration:7,originNodeId:target.id});
    }
    // Full document equality covers untouched clips, edits, sources,
    // work area, model/asset data, node positions and connections.
    assert.deepEqual(await save(),expected);
    await page.click('#undo');
    assert.deepEqual(await save(),before);
    await page.click('#redo');
    assert.deepEqual(await save(),expected);

    await hear(sound);
    await library(sound,{used:3,multiple:2,unused:2,'':5});
    assert.equal(await ui('row').count(),2);
    assert.equal(await candidate(lime).count(),0);
    await locate('audio:0','room');
    await candidate(other).click();
    await close('apply');
    await hear(other);
    // No canvas node owns the new audio file. Never retain the old link.
    const voice=cut.audio[0];
    Object.assign(voice,{assetId:other.id,name:other.name,url:other.url,sourceDuration:8});
    delete voice.originNodeId;
    assert.deepEqual(await save(),expected);
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual(await save(),expected);
    assert.deepEqual(errors,[]);
    console.log('Cross-track usage, selective replacement, timing, origin, undo, redo and reload passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
