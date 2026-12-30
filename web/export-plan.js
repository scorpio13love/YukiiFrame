// Each export covers a half-open interval of its original project frames.
function describe(record,tag){
  const seq=record?.sequence;
  const {fps,width,height,clips}=seq??{};
  const fail=reason=>{throw Error(tag+' 版：'+reason);};
  if(!Number.isInteger(fps)||fps<1||fps>60)fail('成片帧率无效');
  if([width,height].some(n=>!Number.isInteger(n)||n<64||n>3840||n%2)||width*height>3840*2160)
    fail('成片尺寸无效');
  if(!Array.isArray(clips)||!clips.length||clips.length>64)fail('画面轨须有 1 至 64 个镜头');
  for(const clip of clips){
    if(!Number.isFinite(clip?.duration)||clip.duration<.05||clip.duration>600||
       (clip.kind!==undefined&&!['image','video'].includes(clip.kind)))fail('镜头类型或时长无效');
  }
  const transitions=globalThis.YukiiTransitions;
  const issue=transitions.validate(clips,fps);
  if(issue)fail(issue);
  const {spans,frames}=transitions.measure(clips,fps);
  const area=Object.hasOwn(seq,'workArea')?seq.workArea:{first:0,end:frames};
  if(!Number.isInteger(area?.first)||!Number.isInteger(area.end)||area.first<0||
     area.end<=area.first||area.end>frames)fail('成片工作区间无效');
  const points=[];
  spans.forEach((span,i)=>{
    const label=tag+' 镜头 '+(i+1);
    points.push({frame:span.first,label});
    if(clips[i].transition){
      const frame=Math.round(transitions.midpoint(spans,i,fps)*fps);
      points.push({frame,label:label+' 转场中点'});
    }
  });
  return {fps,first:area.first,end:area.end,points};
}

export function exportPlan(left,right,alignment='project'){
  if(!['project','relative'].includes(alignment))throw Error('成片对齐方式无效');
  const sides=[describe(left,'A'),describe(right,'B')];
  // fpsA * fpsB ticks per second gives an integer tick for every boundary.
  // Even a 10-minute pair at 60 fps fits in 2,160,000 ticks.
  const rate=sides[0].fps*sides[1].fps;
  for(const side of sides){
    side.step=rate/side.fps;
    side.origin=alignment==='relative'?side.first:0;
  }
  const start=Math.max(...sides.map(s=>(s.first-s.origin)*s.step));
  const stop=Math.min(...sides.map(s=>(s.end-s.origin)*s.step));
  if(stop<=start)return null;

  // The start can fall inside a frame on the other side. Advance only
  // whichever side reaches its next boundary, or both for a shared cut.
  const ticks=[];
  const [a,b]=sides.map(s=>s.step);
  for(let tick=start;tick<stop;){
    ticks.push(tick);
    tick=Math.min(tick+a-tick%a,tick+b-tick%b);
  }
  function indexAt(elapsed){
    let lo=0,hi=ticks.length;
    while(lo+1<hi){
      const mid=Math.floor((lo+hi)/2);
      if((ticks[mid]-start)/rate<=elapsed)lo=mid;
      else hi=mid;
    }
    return lo;
  }
  function at(index){
    const tick=ticks[Math.max(0,Math.min(ticks.length-1,Math.trunc(index)||0))];
    return {elapsed:(tick-start)/rate,sides:sides.map(s=>{
      const frame=s.origin+Math.floor(tick/s.step);
      return {frame,local:frame-s.first,fps:s.fps};
    })};
  }

  const labels=new Map([[0,[]]]);
  for(const side of sides){
    for(const {frame,label} of side.points){
      const tick=(frame-side.origin)*side.step;
      if(tick<start||tick>=stop)continue;
      const index=indexAt((tick-start)/rate);
      if(!labels.has(index))labels.set(index,[]);
      labels.get(index).push(label);
    }
  }
  const markers=Array.from(labels,([index,parts])=>({index,label:parts.join(' · ')||'对照起点'}))
    .sort((x,y)=>x.index-y.index);
  return {duration:(stop-start)/rate,frames:ticks.length,markers,at,indexAt};
}
