// Timeline seconds stay editable. Convert absolute boundaries to frame numbers
// only after subtracting overlaps, matching the FFmpeg plan in render.py.
globalThis.YukiiTransitions=(()=>{
  'use strict';
  const names=Object.freeze({dissolve:'叠化',wipeleft:'向左擦除',wiperight:'向右擦除'});
  const overlap=clip=>clip?.transition?.duration??0;
  function nearest(value){
    const lo=Math.floor(value);
    return value-lo===.5&&lo%2===0?lo:Math.round(value);
  }
  // Match Python round(seconds, 6). Scaling a binary float can create
  // a false half-microsecond tie. Only multiples of 1/128 can be exact
  // ties (10^6 contains 2^6); toFixed checks the unscaled value otherwise.
  function seconds(value){
    const us=value*1e6;
    if(us-Math.floor(us)===.5&&!Number.isInteger(value*128))return Number(value.toFixed(6));
    return nearest(us)/1e6;
  }
  function measure(clips,fps){
    let duration=0;
    const spans=clips.map(clip=>{
      const start=duration-overlap(clip);
      // The compositor rounds each duration to microseconds before snapping
      // cumulative frame boundaries, including hard cuts and retimed shots.
      duration=start+seconds(clip.duration);
      return {start,end:duration,first:nearest(start*fps),endFrame:nearest(duration*fps)};
    });
    return {spans,duration,frames:nearest(duration*fps)};
  }
  function validate(clips,fps){
    const {spans,duration}=measure(clips,fps);
    if(spans.some(s=>s.endFrame<=s.first))return '视觉片段不足一帧，请增加时长或提高帧率';
    for(const [i,clip] of clips.entries()){
      if(!Object.hasOwn(clip,'transition'))continue;
      const t=clip.transition;
      if(!i||!t||!Object.hasOwn(names,t.type)||typeof t.type!=='string'||
         !Number.isFinite(t.duration)||t.duration<.1||t.duration>5||
         Math.abs(t.duration*1e6-Math.round(t.duration*1e6))>1e-6){
        return '请为第二个及以后的画面设置 0.1 至 5 秒的转场';
      }
      if(spans[i-1].endFrame-spans[i].first<2)return '转场应至少保留两帧，请延长转场或提高帧率';
    }
    for(const [i,clip] of clips.entries()){
      const used=overlap(clip)+overlap(clips[i+1]);
      if(!used)continue;
      const from=clip.transition?spans[i-1].endFrame:spans[i].first;
      const to=clips[i+1]?.transition?spans[i+1].first:spans[i].endFrame;
      if(clip.duration-used<.05-1e-9||to<=from){
        return '第 '+(i+1)+' 个画面过短，转场之外需保留至少 0.05 秒和一帧画面';
      }
    }
    if(Math.round(duration*1e6)>600e6)return '调整后将超过 10 分钟，请先缩短其他片段';
    return '';
  }
  function midpoint(spans,i,fps){
    const start=spans[i].first;
    return (start+Math.floor((spans[i-1].endFrame-start)/2))/fps;
  }
  function sample(clips,fps,time){
    const {spans,frames}=measure(clips,fps);
    const frame=Math.min(frames-1,Math.floor((time+.5e-6)*fps));
    // Hard cuts and dissolves switch on the same output frames as FFmpeg.
    const index=spans.findIndex(s=>frame<s.endFrame);
    if(index<0)return {};
    const span=spans[index], next=spans[index+1];
    const active=clips[index+1]?.transition&&frame>=next.first;
    const local=(s)=>Math.max(0,time-s.first/fps);
    const result={clip:clips[index],elapsed:local(span),span};
    if(active){
      const length=span.endFrame-next.first;
      result.incoming=clips[index+1];
      result.incomingSpan=next;
      result.incomingTime=local(next);
      result.progress=(frame-next.first)/length;
      result.audioProgress=Math.min(1,result.incomingTime*fps/length);
    }else if(clips[index+1]?.transition&&next.first/fps-time<=.5){
      result.upcoming=clips[index+1];
    }
    return result;
  }
  return {names,overlap,measure,validate,midpoint,sample,nearest};
})();
