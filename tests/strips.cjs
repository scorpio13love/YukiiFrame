/** Offline Chrome. Real VP8 decoding, deterministic synthetic waveform responses. */
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

async function setup(page){
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url());
    if(origin!=='http://localhost')return route.abort();
    if(pathname==='/')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio.css">'+
        '<link rel="stylesheet" href="/timeline.css"><link rel="stylesheet" href="/strips.css">'+
        '<script src="/strips.js"></script><body><div id="timeline" style="display:block">'+
        '<div class="tl-scroll" style="width:320px;height:175px"><div class="tl-strip" style="width:60000px">'+
        '<div class="tl-visual"></div><div class="tl-audio" style="height:300px"></div></div></div></div>'});
    if(!['/studio.css','/timeline.css','/strips.css','/strips.js'].includes(pathname))return route.abort();
    return route.fulfill({path:path.join(__dirname,'..','web',pathname.slice(1))});
  });
  await page.goto('http://localhost/');
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=192;canvas.height=108;
    const ctx=canvas.getContext('2d'),stream=canvas.captureStream(20);
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    const result=new Promise((resolve,reject)=>{
      recorder.ondataavailable=e=>resolve(URL.createObjectURL(e.data));
      recorder.onerror=e=>reject(e.error);
    });
    recorder.start();
    for(let i=0;i<14;i++){
      ctx.fillStyle=i<6?'#e6843c':'#319cf5';
      ctx.fillRect(0,0,192,108);
      await new Promise(resolve=>setTimeout(resolve,60));
    }
    recorder.stop();
    const url=await result;
    stream.getTracks().forEach(t=>t.stop());

    const scroller=document.querySelector('.tl-scroll');
    const strips=YukiiStrips.create(scroller);
    const requests=[],videos=[],times=[];
    const create=document.createElement.bind(document);
    document.createElement=(tag,...args)=>{
      const el=create(tag,...args);
      if(tag==='video'){
        videos.push(el);
        const clock=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
        Object.defineProperty(el,'currentTime',{get:clock.get,set(t){times.push(t);clock.set.call(this,t);}});
      }
      return el;
    };
    window.fetch=async(path,options)=>{
      const body=JSON.parse(options.body);
      const req={path,method:options.method,body,signal:options.signal};
      requests.push(req);
      if(body.url.startsWith('/slow'))return new Promise(resolve=>{req.finish=()=>resolve(Response.json({peaks:[1]}));});
      if(body.url==='/invalid')return Response.json({peaks:[NaN,2]});
      return Response.json({peaks:[0,.25,.75,1]});
    };
    function add(id,kind,left,width,extra={},top=0){
      const button=document.createElement('button');
      button.className='tl-clip';
      button.id=id;
      button.setAttribute('aria-pressed','true');
      button.style.cssText='left:'+left+'px;width:'+width+'px;top:'+top+'px';
      button.innerHTML='<svg></svg><span>画面序列</span><i class="tl-fade-start"></i>'+
        '<i class="tl-handle" data-trim="left"></i><i class="tl-handle" data-trim="right"></i>';
      document.querySelector(kind==='audio'?'.tl-audio':'.tl-visual').append(button);
      const clip=Object.freeze({kind,url:kind==='audio'?'/tone':url,start:.1,duration:.2,speed:2,...extra});
      strips.attach(button,clip);
      return {button,clip};
    }
    function reset(){
      strips.clear();
      scroller.scrollLeft=scroller.scrollTop=0;
      document.querySelectorAll('.tl-clip').forEach(el=>el.remove());
    }
    window.f={strips,url,scroller,add,reset,requests,videos,times};
    const shot=add('shot','video',0,266);
    shot.button.focus();
    add('sound','audio',0,266);
    add('copy','audio',0,266,{},36);
    add('offscreen','video',800,90,{start:.3,duration:.5,speed:.5});
    add('far','audio',800,90,{start:4,duration:3,speed:.5});
    add('below','audio',0,260,{url:'/below'},216);
    add('picture','image',276,32);
  });
}

async function checkVisible(page){
  await page.waitForFunction(()=>document.querySelectorAll('.tl-film').length===3&&
    document.querySelectorAll('.tl-wave').length===2);
  const data=await page.evaluate(()=>{
    const button=document.querySelector('#shot'),rect=button.getBoundingClientRect();
    const hit=x=>document.elementFromPoint(x,rect.top+15);
    const wave=document.querySelector('#sound .tl-wave').getContext('2d');
    return {
      focus:document.activeElement.id,label:button.innerText,selected:button.getAttribute('aria-pressed'),
      hits:[hit(rect.left+4).dataset.trim,hit(rect.right-4).dataset.trim,hit(rect.left+70).id],
      requests:f.requests.map(({path,method,body})=>({path,method,body})),
      times:f.times,muted:f.videos.every(v=>v.muted&&v.paused&&!v.isConnected&&!v.hasAttribute('src')),
      pixels:[wave.getImageData(10,2,1,1).data[3],wave.getImageData(480,2,1,1).data[3]],
      quiet:wave.getImageData(200,10,1,1).data[3],
      tiles:Array.from(document.querySelectorAll('.tl-film'),c=>[c.parentElement.id,c.width,c.height,
        c.getContext('2d').getImageData(10,10,1,1).data[3],c.getAttribute('aria-hidden')]),
      ignored:document.querySelectorAll('#picture canvas,#below canvas,#far canvas,#offscreen canvas').length
    };
  });
  assert.deepEqual(data.requests,[{path:'/api/waveform',method:'POST',body:{url:'/tone',start:.1,duration:.4}}]);
  assert.deepEqual(data.times.map(t=>Math.round(t*1000)),[167,300,433]);
  assert.equal(data.muted,true);
  assert.equal(data.quiet,255);
  assert.equal(data.ignored,0);
  assert.equal(data.focus,'shot');
  assert.equal(data.label,'画面序列');
  assert.equal(data.selected,'true');
  assert.deepEqual(data.pixels,[0,255]);
  assert.deepEqual(data.hits,['left','right','shot']);
  for(const [id,w,h,alpha,hidden] of data.tiles){
    assert.equal(id,'shot');
    assert(w<=168&&h<=112);
    assert.equal(alpha,255);
    assert.equal(hidden,'true');
  }
  await page.evaluate(()=>{f.scroller.scrollLeft=800;});
  await page.waitForSelector('#offscreen .tl-film');
  await page.waitForSelector('#far .tl-wave');
  assert.equal(await page.locator('#shot canvas,#sound canvas').count(),0);
  assert.deepEqual(await page.evaluate(()=>f.requests[1].body),{url:'/tone',start:4,duration:1.5});
  assert.equal(await page.evaluate(()=>Math.round(f.times.at(-1)*1000)),425);
  await page.evaluate(()=>{f.scroller.scrollLeft=0;f.scroller.scrollTop=230;});
  await page.waitForSelector('#below .tl-wave');
  await page.evaluate(()=>{
    f.reset();
    f.add('again','video',0,266);
    f.add('againSound','audio',0,266);
  });
  await page.waitForSelector('#again .tl-film');
  await page.waitForSelector('#againSound .tl-wave');
  assert.deepEqual(await page.evaluate(()=>[f.times.length,f.requests.length]),[4,3],'redraw uses cached previews');
}

async function checkZoom(page){
  await page.evaluate(()=>{
    f.reset();
    f.add('wide','video',0,50002);
    f.add('long','audio',0,50002);
    f.scroller.scrollLeft=24000;
  });
  await page.waitForSelector('#wide .tl-film');
  await page.waitForSelector('#long .tl-wave');
  await page.waitForFunction(()=>f.videos.every(v=>!v.hasAttribute('src')));
  const result=await page.evaluate(()=>({
    samples:f.times.slice(4),width:document.querySelector('#long .tl-wave').width,
    requests:f.requests.length,tiles:document.querySelectorAll('#wide .tl-film').length
  }));
  assert(result.tiles>=3&&result.tiles<=5);
  assert.equal(result.samples.length,result.tiles);
  assert(result.samples.every(t=>t>.29&&t<.30));
  assert(result.width<1800);
  assert.equal(result.requests,3);
}

async function checkFailureAndRelease(page){
  await page.evaluate(()=>{
    f.reset();
    f.add('bad','video',0,210,{url:URL.createObjectURL(new Blob(['not a movie']))});
    f.add('invalid','audio',0,230,{url:'/invalid'});
  });
  await page.waitForFunction(()=>f.requests.length===4&&f.videos.length===4&&!f.videos.at(-1).hasAttribute('src'));
  assert.equal(await page.locator('.tl-preview').count(),0);
  assert.equal(await page.locator('#bad .tl-handle,#invalid .tl-handle').count(),4);
  const interrupted=await page.evaluate(async()=>{
    f.reset();
    f.add('decoding','video',0,220,{start:.03,duration:.4});
    f.add('queued','video',220,60,{url:URL.createObjectURL(new Blob(['queued']))});
    // The first RAF starts metadata loading. Clear before it can complete and
    // before the queued source has acquired its own decoder.
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const decoder=f.videos.at(-1);
    const loading=decoder.muted&&decoder.paused&&decoder.hasAttribute('src');
    f.strips.clear();
    await new Promise(resolve=>requestAnimationFrame(resolve));
    return [loading,!decoder.hasAttribute('src'),f.videos.length,document.querySelectorAll('.tl-film').length];
  });
  assert.deepEqual(interrupted,[true,true,5,0]);
  await page.evaluate(()=>{
    f.reset();
    for(let i=0;i<3;i++)f.add('slow'+i,'audio',100*i,90,{url:'/slow'+i});
  });
  await page.waitForFunction(()=>f.requests.length>=6);
  assert.equal(await page.evaluate(()=>f.requests.length),6,'at most two concurrent requests');
  await page.evaluate(async()=>{
    f.strips.destroy();
    f.requests.slice(4).forEach(req=>req.finish());
    f.add('gone','video',0,180);
    f.scroller.scrollLeft=24;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.deepEqual(await page.evaluate(()=>[f.requests.length,f.requests.slice(4).every(req=>req.signal.aborted),
    document.querySelectorAll('.tl-preview').length,f.videos.length]),[6,true,0,5]);
}

async function checkWaveTiming(page){
  // Drive the queue and decoder deadline without a minute-long sleep.
  await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:05Z'));
  const tick=async ms=>{
    await page.clock.fastForward(ms);
    await page.clock.runFor(40);
  };
  await page.evaluate(()=>{
    f.reset();
    const strips=YukiiStrips.create(f.scroller),counts={},slow=[];
    window.fetch=async(path,{body,signal})=>{
      const {url}=JSON.parse(body);
      counts[url]=(counts[url]||0)+1;
      if(url==='slow')return new Promise(resolve=>slow.push({signal,finish:()=>resolve(Response.json({peaks:[1]}))}));
      if(url==='available'&&counts[url]>1)return Response.json({peaks:[.7]});
      return new Response('',{status:url==='full'?429:url==='invalid'?400:503});
    };
    function add(url,left=0){
      const button=document.createElement('button');
      button.className='tl-clip';
      button.style.cssText='left:'+left+'px;width:75px';
      document.querySelector('.tl-audio').append(button);
      strips.attach(button,{kind:'audio',url,start:1,duration:3});
    }
    window.queue={counts,slow,add,strips};
    add('available');add('full',90);add('invalid',180);
  });
  const counts=()=>page.evaluate(()=>queue.counts);
  await tick(60);
  // Scroll updates must not bypass the retry delay.
  await page.evaluate(()=>f.scroller.dispatchEvent(new Event('scroll')));
  await tick(1000);
  assert.deepEqual(await counts(),{available:1,full:1,invalid:1});
  await tick(1100);
  assert.deepEqual(await counts(),{available:2,full:2,invalid:1});
  assert.equal(await page.locator('.tl-wave').count(),1);
  await tick(5000);
  assert.equal((await counts()).full,2);
  await tick(1100);
  await tick(60000);
  assert.deepEqual(await counts(),{available:2,full:3,invalid:1},'bounded backoff, no retries on bad input');

  await page.evaluate(()=>{queue.strips.clear();queue.add('off');});
  await tick(50);
  await page.evaluate(()=>{f.scroller.scrollLeft=900;});
  await tick(8000);
  assert.equal((await counts()).off,1,'off-screen clips do not retry');
  await page.evaluate(()=>{
    queue.strips.clear();
    f.scroller.scrollLeft=0;
    queue.add('slow');
    queue.add('cancel',90);
  });
  await tick(50);
  await page.evaluate(()=>{queue.strips.clear();queue.add('slow');});
  await tick(50);
  await tick(54000);
  const aborted=()=>page.evaluate(()=>queue.slow.map(request=>request.signal.aborted));
  assert.deepEqual(await aborted(),[true,false],'new request survives the queue and decode budget');
  assert.equal((await counts()).cancel,1,'clear cancels the scheduled retry');
  await tick(1100);
  assert.deepEqual(await aborted(),[true,true]);
  await page.evaluate(()=>{
    queue.slow.forEach(request=>request.finish());
    queue.add('closing');
  });
  await tick(50);
  await page.evaluate(()=>queue.strips.destroy());
  await tick(60000);
  assert.equal((await counts()).closing,1);
  assert.equal(await page.locator('.tl-wave').count(),0);
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:[
    '--disable-gpu','--disable-accelerated-video-decode','--disable-accelerated-video-encode'
  ]});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:820}});
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await setup(page);
    await checkVisible(page);
    await checkZoom(page);
    await checkFailureAndRelease(page);
    await checkWaveTiming(page);
    assert.deepEqual(errors,[]);
    console.log('Timeline strips: visible frames, waveform range, zoom, cache and disposal passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
