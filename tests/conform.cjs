/** Canvas take sync, real media and a persisted timeline. Run via tools/test_browser.py. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,windowsHide:true,timeout:30000,maxBuffer:8*1024*1024});
}

async function fixture(page){
  const {createDocument,addNode,connect,group}=await import('../web/graph.js');
  const post=async(endpoint,data,headers)=>{
    const response=await page.request.post('/api/'+endpoint,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  };
  const doc=createDocument(true);
  async function upload(name,seconds){
    const ext=name.split('.').at(-1);
    const audio=ext==='wav',image=ext==='png';
    const source=audio?'anullsrc=r=24000:cl=mono':'color='+name.split('.')[0]+':s=320x180:r=24';
    const encode=audio?['-t',String(seconds),'-c:a','pcm_s16le']:
      image?['-frames:v','1','-threads','1']:['-t',String(seconds),'-c:v','libx264',
        '-threads','1','-bf','0','-pix_fmt','yuv420p','-movflags','+faststart'];
    const dir=await mkdtemp(path.join(tmpdir(),'yukii-conform-')),file=path.join(dir,name);
    try{
      ffmpeg(['-f','lavfi','-i',source,...encode,file]);
      const item=await post('assets',await readFile(file),{'X-File-Name':name,
        'Content-Type':audio?'audio/wav':image?'image/png':'video/mp4'});
      doc.assets.push(item);
      return item;
    }finally{await rm(file,{force:true});await rmdir(dir);}
  }
  const red=await upload('red.mp4',5),green=await upload('lime.mp4',6),blue=await upload('blue.mp4',4);
  const short=await upload('magenta.mp4',1);
  const dark=await upload('black.png'),yellow=await upload('yellow.png');
  const oldAudio=await upload('room.wav',5),audio=await upload('silence.wav',7);
  // The old recording now only exists in the edit. Replacing it should
  // keep a recoverable copy in the project's asset list, in the same undo.
  doc.assets=doc.assets.filter(a=>a.id!==oldAudio.id);
  function output(row,items,pinned=null){
    const versions=items.map((asset,i)=>({...asset,params:{seed:40+i,steps:12}}));
    const gen=addNode(doc,'gen',0,row*620,{video:items[0].kind==='video',steps:12,versions});
    const result=addNode(doc,'result',400,row*620,{pinned});
    connect(doc,gen,result);
    return result.id;
  }
  // The very same red.mp4 is used by independent results. The first one is
  // pinned to green despite its generator's newest version being blue.
  const lock=output(0,[red,green,blue],green.id);
  const follow=output(1,[red,blue]);
  group(doc,new Set([lock,follow]),'Selected outputs');
  const changed=output(2,[green]);
  const tiny=output(3,[red,short]);
  const still=output(4,[dark,yellow]);
  const voice=addNode(doc,'asset',840,0,{asset:audio});
  const base={kind:'video',assetId:red.id,url:red.url,name:red.name,start:0,sourceDuration:5};
  doc.timeline={width:1280,height:720,fps:24,workArea:{first:6,end:122},
    clips:[
      {...base,id:'pinned',originNodeId:lock,start:.5,duration:1.25,speed:.5,volume:.3,fadeIn:.125,
        fit:'cover',camera:[{t:0,x:0,y:.25,zoom:1.2},{t:1,x:1,y:1,zoom:2}]},
      {...base,id:'latest',originNodeId:follow,start:.25,duration:1.25,
        transition:{type:'dissolve',duration:.25},fit:'contain'},
      {...base,id:'split',originNodeId:lock,start:3,duration:.75,muted:true},
      {...base,id:'rewired',originNodeId:changed,duration:.75},
      {...base,id:'lost',originNodeId:'missing',duration:.5},
      {...base,id:'wrong-type',originNodeId:still,duration:.5},
      {...base,id:'detached',duration:.5}
    ],
    overlays:[
      {...base,id:'inset',originNodeId:follow,at:.25,start:.25,duration:.5,x:.05,y:.1,scale:.3,opacity:1},
      {...base,id:'too-short',originNodeId:tiny,at:3.25,start:2,duration:.5,x:1,y:1,scale:.2,opacity:.8}
    ],
    cutaways:[{id:'flash',kind:'image',assetId:dark.id,name:dark.name,url:dark.url,originNodeId:still,
      at:1.5,start:0,duration:.5,fit:'cover',fadeIn:.125}],
    audio:[{id:'voice',kind:'audio',assetId:oldAudio.id,name:oldAudio.name,url:oldAudio.url,
      originNodeId:voice.id,at:.5,start:.125,duration:3,speed:1.25,volume:.45,fadeOut:.25,sourceDuration:5}]};
  const {id}=await post('projects',{title:'Sync canvas takes',document:doc});
  return {id,red,blue,green,yellow,audio,lock};
}

async function checkMovie(page){
  await page.click('#timeline [data-action=export]');
  const download=page.locator('.tl-download');
  await download.waitFor({timeout:40000});
  const movie=await page.request.get(await download.getAttribute('href'));
  assert.ok(movie.ok());
  const pixels=ffmpeg(['-i','pipe:0','-an','-vf','scale=64:36:flags=neighbor',
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],await movie.body());
  assert.equal(pixels.length,126*64*36*3);
  function colour(frame,expected,x=32,y=18){
    const i=((frame*36+y)*64+x)*3;
    const rgb=[...pixels.subarray(i,i+3)];
    assert.ok(rgb.every((v,j)=>Math.abs(v-expected[j])<32),'Frame '+frame+' pixel '+x+','+y+' was '+rgb);
  }
  colour(12,[0,255,0]); // pinned main video
  colour(12,[0,0,255],7,6); // a different result feeds the inset
  colour(32,[0,0,255]); // following the latest, after the dissolve
  colour(42,[255,255,0]); // replacement image
  colour(60,[255,0,0]); // an intentionally unchecked split
  colour(80,[0,255,0]); // manually approved rewire
  for(const frame of [94,106,118])colour(frame,[255,0,0]);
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
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',r=>{
      if(r.method()==='POST'&&/\/api\/(jobs|runs)(\/|$)/.test(r.url()))errors.push(r.url());
    });
    const {id,red,blue,green,yellow,audio,lock}=await fixture(page);
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const read=async()=>{
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      const {document:{view,...doc}}=await response.json();
      return doc;
    };
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return read();
    };
    const before=await save();
    const dialog=page.locator('#conform[open]');
    const ui=key=>dialog.locator('.cf-'+key);
    const row=key=>dialog.locator('.cf-row[data-key="'+key+'"]');
    const check=key=>row(key).locator('.cf-check');
    async function open(){
      await page.click('#timeline [data-action=conform]');
      await dialog.waitFor();
    }
    async function close(key){
      await ui(key).click();
      await dialog.waitFor({state:'hidden'});
    }
    const selected=()=>dialog.locator('.cf-row:has(.cf-check:checked)')
      .evaluateAll(nodes=>nodes.map(n=>n.dataset.key).sort());
    const safe=['clips:0','clips:1','clips:2','cutaways:0','overlays:0','overlays:1'];
    async function picture(asset,channel){
      // Inspect only the active comparison player, never a row thumbnail.
      await page.waitForFunction(({url,channel})=>{
        const video=[...document.querySelectorAll('#conform .cf-mount video')]
          .find(v=>v.getClientRects().length&&v.currentSrc.endsWith(url));
        if(!video||video.readyState<2||video.seeking)return false;
        const ctx=document.createElement('canvas').getContext('2d');
        ctx.drawImage(video,0,0,1,1);
        const pixel=ctx.getImageData(0,0,1,1).data;
        return pixel[channel]>220&&pixel[(channel+1)%3]<30&&pixel[(channel+2)%3]<30;
      },{url:asset.url,channel});
    }
    // The group's context action is scoped to its exact node IDs even
    // when other results elsewhere on the board share the old media.
    await page.locator('#groups [data-group]').click({button:'right'});
    await page.locator('#menu').getByText('同步组内剪辑',{exact:true}).click();
    await dialog.waitFor();
    assert.equal(await ui('row').count(),4);
    assert.deepEqual(await selected(),['clips:0','clips:1','clips:2','overlays:0']);
    await close('cancel');
    await open();
    assert.equal(await ui('row').count(),10);
    assert.deepEqual(await selected(),safe);
    for(const key of ['clips:4','clips:5'])assert.ok(await check(key).isDisabled());
    assert.equal(await row('clips:6').count(),0);
    assert.match(await row('clips:4').innerText(),/缺失|失联|找不到|不存在/);
    assert.match(await row('clips:5').innerText(),/类型/);
    await picture(green,1);
    assert.equal(await ui('new').getAttribute('aria-pressed'),'true');
    assert.equal(await ui('frame').textContent(),'第 1 帧');
    await ui('next').click();
    assert.equal(await ui('frame').textContent(),'第 2 帧');
    assert.equal(await ui('time').textContent(),'00:00.042');
    await ui('original').click();
    await picture(red,0);
    assert.equal(await ui('original').getAttribute('aria-pressed'),'true');
    assert.equal(await ui('frame').textContent(),'第 2 帧');
    await ui('prev').click();
    assert.equal(await ui('frame').textContent(),'第 1 帧');
    await ui('new').click();
    await picture(green,1);
    await ui('play').click();
    await page.waitForFunction(()=>document.querySelector('#conform .cf-frame').textContent!=='第 1 帧');
    assert.equal(await ui('play').getAttribute('aria-pressed'),'true');
    await ui('play').click();
    assert.equal(await ui('play').getAttribute('aria-pressed'),'false');
    await row('overlays:0').locator('.cf-preview').click();
    await picture(blue,2);
    assert.equal(await ui('frame').textContent(),'第 7 帧');
    // Fail only this one probe. A retry should load the real image without
    // changing the checked rows or falling back to a different frame.
    await page.route(baseURL+yellow.url,r=>r.fulfill({status:503,body:''}),{times:1});
    await row('cutaways:0').locator('.cf-preview').click();
    await ui('retry').waitFor();
    assert.match(await ui('error').innerText(),/解码|不可用/);
    await ui('retry').click();
    await page.waitForFunction(url=>[...document.querySelectorAll('#conform .cf-mount img')]
      .some(img=>img.getClientRects().length&&img.currentSrc.endsWith(url)&&img.naturalWidth),yellow.url);
    assert.equal(await ui('frame').textContent(),'第 37 帧');
    assert.ok(await ui('retry').isHidden());
    assert.deepEqual(await selected(),safe);
    await ui('clear').click();
    assert.deepEqual(await selected(),[]);
    assert.ok(await ui('apply').isDisabled());
    await check('clips:3').check();
    await check('audio:0').check();
    await close('cancel');
    assert.deepEqual(await save(),before);
    assert.ok(await page.locator('#undo').isDisabled());

    await open();
    await close('locate');
    assert.deepEqual(await page.locator('.node.selected').evaluateAll(nodes=>nodes.map(n=>n.id)),[lock]);
    assert.deepEqual(await save(),before);
    await open();
    await ui('clear').click();
    await ui('all').click();
    assert.deepEqual(await selected(),safe);
    // The last selected inset needs source time 2.5 s. Its replacement
    // is only a second long, so even the safe pinned shot must not change.
    await ui('apply').click();
    await ui('error').filter({hasText:/不足|时长|短|超出|需要/}).waitFor();
    assert.deepEqual(await selected(),safe);
    assert.deepEqual(await read(),before);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await save(),before);
    assert.ok(await page.locator('#undo').isDisabled());

    await open();
    await check('overlays:1').uncheck();
    await check('clips:2').uncheck();
    await check('clips:3').check();
    await check('audio:0').check();
    assert.deepEqual(await selected(),['audio:0','clips:0','clips:1','clips:3','cutaways:0','overlays:0']);
    // Whole-cut review must use both the edited primary and the edited
    // overlay in the same frame. Changing a check updates only that layer.
    await ui('batch').click();
    const seek=ui('seek');
    await page.waitForFunction(()=>document.querySelector('#conform .cf-seek:enabled')?.max==='125');
    await seek.evaluate(el=>{el.value='12';el.dispatchEvent(new Event('input',{bubbles:true}));});
    await picture(green,1);
    await picture(blue,2);
    assert.equal(await ui('frame').textContent(),'第 13 帧');
    await check('overlays:0').uncheck();
    await picture(red,0);
    await picture(green,1);
    assert.equal(await ui('frame').textContent(),'第 13 帧');
    await check('overlays:0').check();
    await picture(blue,2);
    assert.deepEqual(await read(),before);
    await close('apply');
    const expected=structuredClone(before),cut=expected.timeline;
    function swap(c,asset,duration){
      Object.assign(c,{assetId:asset.id,url:asset.url,name:asset.name});
      if(duration!=null)c.sourceDuration=duration;
    }
    swap(cut.clips[0],green,6);
    swap(cut.clips[1],blue,4);
    swap(cut.clips[3],green,6);
    swap(cut.overlays[0],blue,4);
    swap(cut.cutaways[0],yellow);
    const {assetId,url,kind,name}=cut.audio[0];
    expected.assets.push({id:assetId,url,kind,name});
    swap(cut.audio[0],audio,7);
    const updated=await save();
    assert.equal(updated.nodes.find(n=>n.id===lock).pinned,green.id);
    // Compare all tracks, work area, IDs, camera, fades, speed, transition
    // and the full original canvas, including source assets and every edge.
    assert.deepEqual(updated,expected);
    await page.click('#undo');
    assert.deepEqual(await save(),before);
    assert.ok(await page.locator('#undo').isDisabled());
    await page.click('#redo');
    assert.deepEqual(await save(),expected);
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual(await save(),expected);
    await open();
    assert.deepEqual(await selected(),['clips:2','overlays:1']);
    assert.equal(await ui('row').count(),4);
    await close('cancel');
    await checkMovie(page);
    assert.deepEqual(errors,[]);
    console.log('PASS per-source timeline sync, mixed tracks, preview, duration guard, undo, reload and rendered pixels');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
