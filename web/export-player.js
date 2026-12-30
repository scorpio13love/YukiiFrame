import {exportPlan} from './export-plan.js';

const localMovie=url=>typeof url==='string'&&/^\/exports\/[a-f0-9]{32}\.mp4$/.test(url);
const label=i=>i?'B':'A';

// Use an output file as the clock. Seeks use the exact frame interval of
// the pair, including when one file begins inside a frame of the other.
export function exportPlayer({videos,onPlan,onFrame,onError}){
  let plan,offsets,controller,timer,raf,epoch=0,index=0;
  let ready=false,playing=false,closed=false,failed=false,sound=-1;

  function report(){
    onFrame({...plan.at(index),index,playing});
  }
  function halt(){
    ++epoch;
    playing=false;
    cancelAnimationFrame(raf);
    for(const v of videos){
      v.pause();
      v.playbackRate=1;
    }
  }
  function release(){
    controller?.abort();
    clearTimeout(timer);
    halt();
    ready=false;
    sound=-1;
    for(const v of videos){
      v.muted=true;
      v.removeAttribute('src');
      v.load();
    }
  }
  function fail(message){
    if(closed||failed)return;
    failed=true;
    release();
    if(plan)report();
    onError(message);
  }
  function position(){
    if(!ready)return;
    const {elapsed}=plan.at(index);
    const end=index+1<plan.frames?plan.at(index+1).elapsed:plan.duration;
    // Avoid seeking to the preceding frame due to a rounded time stamp.
    const t=elapsed+Math.min(.001,(end-elapsed)/2);
    videos.forEach((v,i)=>{v.currentTime=offsets[i]+t;});
  }
  function seek(next){
    if(closed||failed||!plan||!Number.isFinite(next))return;
    halt();
    index=Math.min(plan.frames-1,Math.max(0,Math.trunc(next)));
    position();
    report();
  }
  function tick(){
    if(!playing)return;
    const master=sound===1?1:0,other=1-master;
    const elapsed=videos[master].currentTime-offsets[master];
    if(elapsed>=plan.duration||videos.some(v=>v.ended))return seek(plan.frames-1);
    const follower=videos[other];
    const drift=follower.currentTime-offsets[other]-elapsed;
    // Do not stall the audio clock when a decoder is catching up. A soft
    // correction handles small differences without a stream of seek events.
    if(!follower.seeking){
      if(Math.abs(drift)>.08){
        follower.currentTime=offsets[other]+Math.max(0,elapsed);
        follower.playbackRate=1;
      }else{
        const rate=Math.abs(drift)<.008?1:1-drift;
        if(Math.abs(rate-follower.playbackRate)>.004)follower.playbackRate=rate;
      }
    }
    const next=plan.indexAt(elapsed);
    if(index!==next){index=next;report();}
    raf=requestAnimationFrame(tick);
  }
  function start(){
    if(!ready||!playing)return;
    const token=++epoch;
    Promise.all(videos.map(v=>v.play())).then(()=>{
      if(token===epoch)tick();
    }).catch(()=>{
      if(token===epoch)fail('无法同步播放，请重试或检查浏览器的媒体支持。');
    });
  }
  function toggle(){
    if(closed||failed||!plan||plan.frames===1)return;
    if(playing)return seek(index);
    if(index===plan.frames-1)seek(0);
    playing=true;
    report();
    start();
  }
  function audio(side){
    if(closed||failed||![-1,0,1].includes(side))return;
    sound=side;
    for(const v of videos)v.muted=true;
    if(side>=0){
      videos[side].playbackRate=1;
      videos[side].muted=false;
    }
  }
  function load(entries,alignment){
    if(closed)return;
    release();
    plan=null;
    index=0;
    failed=false;
    onError('');
    try{
      if(entries.length!==2||!entries.every(e=>localMovie(e?.url))||entries[0].url===entries[1].url)
        throw Error('请选择两条不同的本机成片。');
      plan=exportPlan(...entries,alignment);
      if(!plan){
        alignment='relative';
        plan=exportPlan(...entries,alignment);
      }
      const first=plan.at(0).sides;
      const startTime=Math.max(...first.map(s=>s.frame/s.fps));
      offsets=first.map(s=>alignment==='relative'?0:Math.max(0,startTime-(s.frame-s.local)/s.fps));
      onPlan(plan,alignment);
      report();
      controller=new AbortController();
      const {signal}=controller;
      const loaded=new Set();
      timer=setTimeout(()=>fail('读取成片超时，请检查文件后重试。'),15000);
      videos.forEach((v,i)=>{
        v.addEventListener('error',()=>{
          if(v.error)fail('无法读取 '+label(i)+' 版成片，请检查本机文件或选择其他版本。');
        },{signal});
        v.addEventListener('loadedmetadata',()=>{
          if(v.readyState<1||loaded.has(v))return;
          if(!v.videoWidth||!Number.isFinite(v.duration)||v.duration+.002<offsets[i]+plan.duration)
            return fail(label(i)+' 版成片时长或画面与剪辑快照不符。');
          loaded.add(v);
          if(loaded.size===2){
            clearTimeout(timer);
            ready=true;
            position();
            start();
          }
        },{signal});
        v.playsInline=true;
        v.preload='auto';
        v.src=entries[i].url;
      });
    }catch(error){fail(error.message);}
  }
  function close(){
    if(closed)return;
    closed=true;
    release();
    plan=null;
  }
  return {load,seek,step:delta=>seek(index+delta),audio,toggle,close};
}
