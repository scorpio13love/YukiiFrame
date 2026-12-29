// Timeline decoration only. Neither the playback elements nor clip objects are modified.
window.YukiiStrips=(()=>{
  'use strict';
  const waveTimeout=55000,backoff=[2000,6000];

  async function waveform({url,start,duration},signal){
    const response=await fetch('/api/waveform',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({url,start,duration}),signal
    });
    if(response.status===429||response.status===503)return null;
    if(!response.ok)throw Error('音频预览不可用');
    const {peaks}=await response.json();
    if(!Array.isArray(peaks)||!peaks.length||peaks.length>2048||
       peaks.some(p=>!Number.isFinite(p)||p<0||p>1))throw Error('音频波形无效');
    return Float32Array.from(peaks);
  }

  // Draw at most one viewport plus the partially visible blocks at each edge.
  function paintWave(canvas,peaks,{left,right,width}){
    canvas.width=(right-left)*2;
    canvas.height=36;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#91b8ff55';
    ctx.fillRect(0,17,canvas.width,2);
    ctx.fillStyle='#9ebfff';
    for(let x=left;x<right;x+=2){
      const from=Math.floor(x/width*peaks.length);
      const to=Math.min(peaks.length,Math.ceil((x+2)/width*peaks.length));
      let peak=0;
      for(let i=from;i<to;i++)peak=Math.max(peak,peaks[i]);
      // A quiet background track should still be legible in a 16 px lane.
      // Compress the display range only. Exact silence stays on the baseline.
      const h=Math.round(Math.sqrt(peak)*18);
      ctx.fillRect((x-left)*2,18-h,3,h*2);
    }
  }

  // Reuse a silent, detached decoder for all visible cells of this source.
  function decode(video,event,signal){
    return new Promise((resolve,reject)=>{
      function finish(){
        clearTimeout(timer);
        video.removeEventListener(event,ready);
        video.removeEventListener('error',failed);
        signal.removeEventListener('abort',failed);
      }
      function ready(){finish();resolve();}
      function failed(){finish();reject(Error('视频缩略图不可用'));}
      const timer=setTimeout(failed,6000);
      signal.addEventListener('abort',failed,{once:true});
      video.addEventListener('error',failed);
      video.addEventListener(event,ready);
    });
  }
  async function film(url,signal,next,publish){
    const video=document.createElement('video');
    video.preload='auto';
    video.muted=true;
    video.playsInline=true;
    try{
      video.src=url;
      await decode(video,'loadedmetadata',signal);
      if(!video.videoWidth||!video.videoHeight)throw Error('视频预览不可用');
      const scale=Math.min(168/video.videoWidth,112/video.videoHeight,1);
      while(!signal.aborted){
        const sample=next();
        if(!sample)break;
        const stop=Number.isFinite(video.duration)?video.duration:Infinity;
        video.currentTime=Math.max(0,Math.min(sample.time,stop-.001));
        await decode(video,'seeked',signal);
        if(signal.aborted)break;
        const frame=document.createElement('canvas');
        frame.width=Math.max(1,Math.round(video.videoWidth*scale));
        frame.height=Math.max(1,Math.round(video.videoHeight*scale));
        frame.getContext('2d').drawImage(video,0,0,frame.width,frame.height);
        publish(sample.key,frame);
      }
    }finally{
      video.removeAttribute('src');
      video.load();
    }
  }

  function display(entry,slot,data){
    const canvas=document.createElement('canvas');
    canvas.className=entry.audio?'tl-wave':'tl-film';
    canvas.setAttribute('aria-hidden','true');
    canvas.style.left=slot.left+'px';
    canvas.style.width=slot.right-slot.left+'px';
    if(entry.audio)paintWave(canvas,data,slot);
    else{
      canvas.width=data.width;
      canvas.height=data.height;
      canvas.getContext('2d').drawImage(data,0,0);
    }
    entry.cells.set(slot.id,canvas);
    entry.button.prepend(canvas);
    entry.button.classList.add('tl-preview');
  }
  function prune({button,cells},keep){
    for(const [id,canvas] of cells){
      if(keep?.has(id))continue;
      canvas.remove();
      cells.delete(id);
    }
    if(!cells.size)button.classList.remove('tl-preview');
  }

  function slots(entry,view){
    const {button,audio,start,duration,source}=entry;
    const rect=button.getBoundingClientRect(),width=button.clientWidth;
    const origin=rect.left+button.clientLeft;
    const left=Math.max(0,view.left-origin),right=Math.min(width,view.right-origin);
    const result=new Map();
    if(width<6||right<=left||rect.bottom<=view.top||rect.top>=view.bottom)return result;
    if(audio){
      const a=Math.floor(left/256)*256,b=Math.min(width,Math.ceil(right/256)*256);
      const id=[width,a,b].join(':');
      result.set(id,{id,key:source,left:a,right:b,width});
    }else{
      // Sample the centre of each tile, in source time. No thumbnail outside
      // the viewport is decoded, even when a long shot is zoomed all the way in.
      const count=Math.max(1,Math.round(width/88)),step=width/count;
      const end=Math.min(count,Math.ceil(right/step));
      for(let i=Math.floor(left/step);i<end;i++){
        const time=start+(i+.5)/count*duration;
        const key=source+'@'+time,id=width+':'+i;
        result.set(id,{id,key,time,left:Math.round(i*step),right:Math.round((i+1)*step)});
      }
    }
    return result;
  }

  function create(scroller){
    const entries=new Map(),cache=new Map(),active=new Map(),failed=new Set(),retries=new Map();
    let pending=new Map(),raf=0,destroyed=false;
    function schedule(){
      if(!destroyed&&!raf&&entries.size)raf=requestAnimationFrame(update);
    }
    function retry(source){
      const attempt=retries.get(source)?.attempt||0;
      if(attempt>=backoff.length){failed.add(source);return;}
      // Recheck visibility at wake-up instead of retaining stale DOM targets
      // or occupying a request slot while waiting for the decoder queue.
      const state={attempt:attempt+1,timer:setTimeout(()=>{
        state.timer=0;
        schedule();
      },backoff[attempt])};
      retries.set(source,state);
    }
    function remember(key,data){
      cache.delete(key);
      cache.set(key,data);
      // 96 frames of at most 168×112 RGBA pixels, or smaller peak arrays.
      if(cache.size>96)cache.delete(cache.keys().next().value);
    }
    function update(){
      raf=0;
      const view=scroller.getBoundingClientRect();
      const viewport={left:view.left,top:view.top,right:view.left+scroller.clientWidth,
        bottom:view.top+scroller.clientHeight};
      // Read layout before changing the DOM. The project limits tracks to
      // 64 shots and 16 sounds, independent of timeline duration and zoom.
      const visible=Array.from(entries.values(),entry=>[entry,slots(entry,viewport)]);
      pending=new Map();
      for(const [entry,wanted] of visible){
        prune(entry,wanted);
        const {source,cells}=entry;
        for(const slot of wanted.values()){
          if(cells.has(slot.id))continue;
          const cached=cache.get(slot.key);
          if(cached){
            remember(slot.key,cached);
            display(entry,slot,cached);
            continue;
          }
          if(failed.has(source)||retries.get(source)?.timer)continue;
          if(!pending.has(source))pending.set(source,{entry,samples:new Map()});
          const {samples}=pending.get(source);
          if(!samples.has(slot.key))samples.set(slot.key,{...slot,targets:[]});
          samples.get(slot.key).targets.push({entry,slot});
        }
      }
      for(const [source,controller] of active)if(!pending.has(source))controller.abort();
      pump();
    }
    function pump(){
      // At most one detached video and two local waveform requests.
      let films=0,sounds=0;
      for(const source of active.keys())source.startsWith('a:')?sounds++:films++;
      for(const [source,{entry}] of pending){
        if(active.has(source)||failed.has(source))continue;
        if(entry.audio?sounds>=2:films>=1)continue;
        if(entry.audio)sounds++;else films++;
        run(entry);
      }
    }
    async function run(entry){
      const {source,audio,url}=entry,controller=new AbortController();
      const {signal}=controller;
      active.set(source,controller);
      function publish(key,data){
        if(signal.aborted)return;
        remember(key,data);
        const samples=pending.get(source)?.samples,sample=samples?.get(key);
        if(!sample)return;
        samples.delete(key);
        for(const target of sample.targets)display(target.entry,target.slot,data);
      }
      const timeout=audio?setTimeout(()=>{
        if(!signal.aborted){failed.add(source);controller.abort();}
      },waveTimeout):null;
      if(audio)signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
      try{
        if(audio){
          const peaks=await waveform(entry,signal);
          if(signal.aborted)return;
          if(peaks){retries.delete(source);publish(source,peaks);}
          else retry(source);
        }
        else await film(url,signal,()=>pending.get(source)?.samples.values().next().value,publish);
      }catch{
        // Keep the original icon, title and trim controls when a preview fails.
        if(!signal.aborted)failed.add(source);
      }finally{
        clearTimeout(timeout);
        if(active.get(source)===controller){
          active.delete(source);
          if(!signal.aborted||failed.has(source))pending.delete(source);
          pump();
        }
      }
    }
    function attach(button,clip){
      if(destroyed||!['video','audio'].includes(clip.kind)||!clip.url)return;
      const {url,start=0}=clip,duration=clip.duration*(clip.speed??1);
      if(!Number.isFinite(start)||!Number.isFinite(duration)||start<0||duration<=0)return;
      const audio=clip.kind==='audio';
      const source=audio?'a:'+JSON.stringify([url,start,duration]):'v:'+url;
      entries.set(button,{button,audio,url,start,duration,source,cells:new Map()});
      schedule();
    }
    function clear(){
      cancelAnimationFrame(raf);
      raf=0;
      pending.clear();
      for(const controller of active.values())controller.abort();
      active.clear();
      for(const {timer} of retries.values())clearTimeout(timer);
      retries.clear();
      for(const entry of entries.values())prune(entry);
      entries.clear();
      failed.clear();
    }
    const resize=new ResizeObserver(schedule);
    resize.observe(scroller);
    scroller.addEventListener('scroll',schedule,{passive:true});
    function destroy(){
      destroyed=true;
      clear();
      cache.clear();
      resize.disconnect();
      scroller.removeEventListener('scroll',schedule);
    }
    return {attach,clear,destroy};
  }
  return {create};
})();
