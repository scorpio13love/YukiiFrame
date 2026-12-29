/** Isolated Chrome with in-memory media. No workspace service or model required. */
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

async function setup(page,errors){
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url());
    if(origin==='http://localhost'){
      if(pathname==='/')return route.fulfill({contentType:'text/html',
        body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio.css">'+
          '<link rel="stylesheet" href="/roughcut.css"><script src="/transitions.js"></script><script src="/roughcut.js"></script>'+
          '<button id="open">整理素材</button>'});
      if(['/studio.css','/roughcut.css','/roughcut.js','/transitions.js'].includes(pathname))
        return route.fulfill({path:path.join(__dirname,'..','web',pathname.slice(1))});
    }
    errors.push('Unexpected request '+pathname);
    return route.abort();
  });
  await page.goto('http://localhost/');
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=160;canvas.height=90;
    const ctx=canvas.getContext('2d');
    const stream=canvas.captureStream(12),recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    const clip=new Promise((resolve,reject)=>{
      recorder.ondataavailable=e=>resolve(URL.createObjectURL(e.data));
      recorder.onerror=e=>reject(e.error);
    });
    recorder.start();
    for(const color of ['#4477aa','#774477','#326b5e']){
      ctx.fillStyle=color;ctx.fillRect(0,0,160,90);
      await new Promise(resolve=>setTimeout(resolve,120));
    }
    recorder.stop();
    const url=await clip;
    stream.getTracks().forEach(t=>t.stop());
    const image=Object.freeze({id:'still',url:canvas.toDataURL(),kind:'image',name:'clip10.png',originNodeId:'a'});
    const video=Object.freeze({id:'movie',url,kind:'video',name:'clip2.mp4',originNodeId:'b'});
    const audio=Object.freeze({id:'song',url:'/unused.wav',kind:'audio',name:'sound1.wav',originNodeId:'c'});
    const batch=Object.freeze([image,video,audio,Object.freeze({...image,originNodeId:'d'})]);
    async function submit(ordered,options){
      f.calls.push({ordered,options});
      if(f.mode==='throw')throw Error('素材文件不可读取 <img src=bad>');
      if(f.mode==='hold')return new Promise(resolve=>{f.finish=resolve;});
      return f.mode==='accept';
    }
    window.f={image,audio,video,batch,items:batch,calls:[],mode:'reject'};
    document.querySelector('#open').onclick=()=>{
      f.close=YukiiRoughcut.open({items:f.items,submit});
      f.media=[...document.querySelectorAll('#roughcut :is(img,video)')];
    };
  });
}

async function reorder(page){
  const dialog=page.locator('#roughcut');
  const row=id=>dialog.locator('[data-node="'+id+'"]');
  const order=()=>dialog.locator('.rc-list > .rc-item').evaluateAll(rows=>rows.map(r=>r.dataset.node).join(''));
  const commit=dialog.locator('.rc-submit');
  await page.click('#open');
  await page.waitForFunction(()=>document.querySelector('#roughcut video')?.videoWidth===160);
  assert(await dialog.evaluate(el=>el.matches(':modal')));
  assert.equal(await dialog.locator('img').count(),2);
  assert(await row('c').locator('.rc-thumb svg').isVisible());
  assert.match(await dialog.innerText(),/独立轨道/);
  assert.match(await dialog.innerText(),/音频 待确认/);
  assert(await dialog.locator('.rc-match').isHidden());
  assert.deepEqual(await page.evaluate(()=>[f.media[1].paused,f.media[1].muted]),[true,true]);
  assert.equal(await order(),'abcd');
  assert(await row('a').locator('.rc-up').isDisabled());
  assert(await row('d').locator('.rc-down').isDisabled());
  await row('b').locator('.rc-up').click();
  assert.equal(await order(),'bacd');
  await row('b').locator('.rc-down').click();
  assert.equal(await order(),'abcd');
  await row('a').locator('.rc-drag').dragTo(row('c'));
  assert.equal(await order(),'bcad');
  await row('a').locator('.rc-remove').click();
  assert.equal(await order(),'bcd');
  assert(await page.evaluate(()=>!f.media[0].hasAttribute('src')));
  await dialog.locator('.rc-reset').click();
  assert.equal(await order(),'abcd');
  await dialog.locator('.rc-sort').click();
  assert.equal(await order(),'badc','numeric name sorting, retaining repeated occurrences');
  const duration=dialog.locator('.rc-duration');
  assert.equal(await duration.inputValue(),'3');
  assert.equal(await dialog.locator('.rc-fit').inputValue(),'contain');
  await dialog.locator('.rc-fit').selectOption('blur');
  assert.equal(await dialog.locator('.rc-fit').inputValue(),'blur');
  for(const invalid of ['','0.04','600.01']){
    await duration.fill(invalid);
    assert(await commit.isDisabled());
    assert.match(await dialog.locator('.rc-error').innerText(),/600/);
  }
  for(const valid of ['0.05','600','2.75']){
    await duration.fill(valid);
    assert(await commit.isEnabled());
  }
  await dialog.locator('.rc-fit').selectOption('cover');
  await commit.click();
  assert.match(await dialog.locator('.rc-error').innerText(),/预检失败/);
  assert.equal(await order(),'badc');
  await page.evaluate(()=>{f.mode='throw';});
  await commit.click();
  assert.match(await dialog.locator('.rc-error').innerText(),/素材文件不可读取 <img src=bad>/);
  assert.equal(await dialog.locator('.rc-error img').count(),0);
  await page.evaluate(()=>{f.mode='accept';});
  await commit.click();
  await dialog.waitFor({state:'detached'});
  const receipt=await page.evaluate(()=>{
    const {ordered,options}=f.calls.at(-1);
    return [ordered.map(i=>i.originNodeId).join(''),ordered.every(i=>f.batch.includes(i)),options.imageDuration,
      options.fit,options.signal.aborted,f.media.every(el=>!el.hasAttribute('src')),document.activeElement.id];
  });
  assert.deepEqual(receipt,['badc',true,2.75,'cover',false,true,'open']);
}

async function cancelAndRecover(page){
  const modal=page.locator('#roughcut'),commit=modal.locator('.rc-submit');
  const count=()=>page.evaluate(()=>f.calls.length);
  const initial=await count();
  await page.click('#open');
  await modal.locator('.rc-cancel').click();
  assert.equal(await count(),initial);
  await page.evaluate(()=>{f.mode='hold';});
  await page.click('#open');
  await commit.click();
  assert(await commit.isDisabled());
  assert(await modal.locator('.rc-remove').first().isDisabled());
  await commit.evaluate(el=>el.click());
  assert.equal(await count(),initial+1);
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'detached'});
  assert(await page.evaluate(()=>f.calls.at(-1).options.signal.aborted&&f.media.every(el=>!el.hasAttribute('src'))));
  assert.equal(await page.evaluate(()=>document.activeElement.id),'open');
  await page.click('#open');
  await page.evaluate(()=>f.finish(true));
  assert(await commit.isEnabled(),'late completion cannot dismiss the new rough cut');
  await commit.click();
  await modal.locator('.rc-cancel').click();
  assert(await page.evaluate(()=>f.calls.at(-1).options.signal.aborted));
  await page.evaluate(()=>{f.finish(false);f.items=[f.audio];f.mode='accept';});
  await page.click('#open');
  assert(await modal.locator('.rc-duration').isDisabled());
  assert(await modal.locator('.rc-fit').isDisabled());
  await commit.click();
  await modal.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>f.calls.at(-1).ordered.map(a=>a.kind)),['audio']);
}

async function limits(page){
  await page.evaluate(()=>{
    const longName='<img src=bad>'+'长文件名'.repeat(90);
    const many=(item,n)=>Array.from({length:n},(_,i)=>({...item,name:longName,originNodeId:item.kind+i}));
    f.items=[...many(f.image,65),...many(f.audio,17)];
  });
  await page.click('#open');
  const modal=page.locator('#roughcut'),commit=modal.locator('.rc-submit');
  assert(await commit.isDisabled());
  assert.match(await modal.locator('.rc-error').innerText(),/64.*16/);
  assert.equal(await modal.locator('.rc-name img').count(),0);
  await page.waitForSelector('.rc-thumb img[src]');
  assert.equal(await modal.locator('[data-node=image64] img').getAttribute('src'),null);
  await modal.locator('[data-node=image64] .rc-remove').click();
  assert(await commit.isDisabled());
  await modal.locator('[data-node=audio16] .rc-remove').click();
  assert(await commit.isEnabled());
  for(const [width,height] of [[360,700],[320,520],[280,390]]){
    await page.setViewportSize({width,height});
    assert(await modal.evaluate(el=>[el,...el.querySelectorAll('.rc-body,.rc-list,.rc-footer')]
      .every(part=>part.scrollWidth<=part.clientWidth+1)));
    assert(await modal.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1));
  }
  await page.evaluate(()=>f.close());
  assert(await page.evaluate(()=>f.media.every(el=>!el.hasAttribute('src'))));
  await page.evaluate(()=>{f.items=[f.image];});
  await page.click('#open');
  await modal.locator('.rc-remove').click();
  assert(await commit.isDisabled());
  await modal.locator('.rc-reset').click();
  assert(await commit.isEnabled());
  await modal.locator('.rc-close').click();
  assert.equal(await page.locator('#roughcut').count(),0);
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:[
    '--disable-gpu','--disable-accelerated-video-decode','--disable-accelerated-video-encode'
  ]});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:840}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await setup(page,errors);
    await reorder(page);
    await cancelAndRecover(page);
    await limits(page);
    assert.deepEqual(errors,[]);
    console.log('Rough cut staging, ordering, duplicate sources, preflight, cancellation and cleanup passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
