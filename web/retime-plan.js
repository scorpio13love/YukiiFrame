// Retime a contiguous caption range, optionally matching one shot per cue.
globalThis.YukiiRetimePlan=(()=>{
  'use strict';
  const ms=t=>Math.round(t*1000);
  const spacing='字幕间隔不足以切换画面，请延长间隔或提高帧率';

  const us=t=>Math.round(t*1e6);
  const speedError=i=>Error('第 '+(i+1)+' 个视频须保持原片入点和出点，播放速度需在 0.25 到 4 倍之间');
  const fadeError=i=>Error('第 '+(i+1)+' 个镜头的淡入与淡出总时长不能超过校时后的片段时长');
  function sourceSpan(clip,i){
    const {speed=1,start=0,sourceDuration}=clip;
    if(!Number.isFinite(speed)||speed<.25||speed>4)throw speedError(i);
    const consumed=clip.duration*speed;
    if(!Number.isFinite(start)||start<0||start>86400||
       (sourceDuration!==undefined&&(!Number.isFinite(sourceDuration)||sourceDuration<.05||
       sourceDuration>1e9||start+consumed>sourceDuration+1e-6)))
      throw Error('第 '+(i+1)+' 个视频的截取范围超出原片，请检查入点和源时长');
    return consumed;
  }

  // For a transition with n overlapping frames the incoming shot starts
  // floor(n/2) frames before the desired midpoint. Intersect both shots'
  // rounding windows to keep the exact overlap in seconds, even at odd n.
  function windows(target,overlap,fps,preferred){
    const ideal=overlap*fps,shift=us(overlap),choices=[];
    const min=f=>Math.floor((f-.5)*1e6/fps)+1;
    const max=f=>Math.ceil((f+.5)*1e6/fps)-1;
    for(let n=Math.floor(ideal);n<=Math.ceil(ideal);n++){
      if(overlap&&n<2)continue;
      const left=target-Math.floor(n/2),right=left+n;
      const low=Math.max(min(right),min(left)+shift);
      const high=Math.min(max(right),max(left)+shift,600e6);
      if(low>high)continue;
      const center=Math.round(((left+right)/fps+overlap)*5e5);
      choices.push({left,right,low,high,preferred:preferred??center,delta:Math.abs(n-ideal)});
    }
    return choices;
  }

  function motionLengths(clips,before,first,cues,ends,fps,fixed,anchor){
    const {overlap,nearest}=globalThis.YukiiTransitions;
    // Each cut has a window of microsecond timestamps that render on
    // the right frame. Propagate both ends: a video imposes a maximum
    // duration as well as a minimum when its source range is locked.
    const prior=first?before[first-1]:anchor;
    const origin=prior?.end??0;
    const right=prior?.endFrame??0;
    const rows=[[{low:us(origin),high:us(origin),right}]];
    for(const [j,target] of ends.entries()){
      const i=first+j,out=overlap(clips[i+1]),span=before[i];
      const locked=fixed&&j===ends.length-1;
      const time=cues[j+1]?.start??cues[j].end;
      const preferred=!out&&nearest(time*fps)===target?us(time):null;
      const choices=locked?[{left:before[i+1].first,right:span.endFrame,low:us(span.end),
        high:us(span.end),preferred:us(span.end),delta:0}]:windows(target,out,fps,preferred);
      const clip=clips[i],incoming=us(overlap(clip)),gap=50000+us(out);
      const fades=Math.ceil(((clip.fadeIn||0)+(clip.fadeOut||0))*1e6-1e-3)-incoming;
      const source=clip.kind==='video'?sourceSpan(clip,i)*1e6:null;
      const min=Math.max(gap,fades,source==null?0:Math.ceil(source/4-1e-7)-incoming);
      const max=source==null?600e6:Math.floor(source*4+1e-7)-incoming;
      let room=false,fadeFits=false;
      const viable=[];
      for(const choice of choices){
        const parts=[];
        for(const p of rows.at(-1)){
          if(p.right>=choice.left||p.low+gap>choice.high)continue;
          room=true;
          if(p.low+fades>choice.high)continue;
          fadeFits=true;
          const low=Math.max(choice.low,p.low+min),high=Math.min(choice.high,p.high+max);
          if(low<=high&&min<=max)parts.push({low,high});
        }
        // Merge only contiguous reachable intervals with the same two
        // frame boundaries, so backward selection cannot fall in a gap.
        let merged;
        for(const {low,high} of parts.sort((a,b)=>a.low-b.low)){
          if(merged&&low<=merged.high+1)merged.high=Math.max(merged.high,high);
          else{
            merged={...choice,low,high,min,max};
            viable.push(merged);
          }
          if(span&&us(span.end)>=merged.low&&us(span.end)<=merged.high){
            merged.preferred=us(span.end);
            merged.delta=-1;
          }
        }
      }
      if(!room)throw Error('镜头间隔不足，转场之外须保留至少 0.05 秒和一帧画面');
      if(!fadeFits)throw fadeError(i);
      if(!viable.length)throw speedError(i);
      rows.push(viable.sort((a,b)=>a.delta-b.delta));
    }
    const result=[];
    let low=0,high=Infinity,left=Infinity;
    for(let j=ends.length-1;j>=0;j--){
      const choice=rows[j+1].find(c=>c.right<left&&c.low<=high&&c.high>=low);
      if(!choice)throw Error(spacing);
      const end=Math.max(low,choice.low,Math.min(choice.preferred,choice.high,high));
      result[j]=end;
      low=end-choice.max;
      high=end-choice.min;
      left=choice.left;
    }
    return result.map((end,j)=>(end-(result[j-1]??us(origin))+us(overlap(clips[first+j])))/1e6);
  }

  function fit(sequence,cues,first,motion){
    const {clips,fps}=sequence;
    if(!Number.isInteger(fps)||fps<1||fps>60)throw Error('请检查时间线帧率');
    if(!Array.isArray(clips)||!Number.isInteger(first)||first<0||first+cues.length>clips.length)
      throw Error(motion?'连续镜头数量不足，请重新选择首镜':'连续图片数量不足，请重新选择首镜');
    const last=first+cues.length-1;
    for(let i=first;i<=last;i++){
      if(motion){
        if(!['video','image'].includes(clips[i]?.kind))throw Error('同步镜头只支持视频和图片');
        if(clips[i].kind==='video')sourceSpan(clips[i],i);
        continue;
      }
      if(clips[i]?.kind!=='image')throw Error('默认只支持连续静态图片，视频请勾选「允许视频变速与转场对齐」');
      if(clips[i].transition||clips[i+1]?.transition)throw Error('所选镜头涉及转场，请勾选「允许视频变速与转场对齐」');
    }
    if(clips.some(c=>!Number.isFinite(c?.duration)||c.duration<.05||c.duration>600))
      throw Error('请检查时间线镜头时长');
    const {measure,validate,midpoint}=globalThis.YukiiTransitions;
    if(motion){
      const issue=validate(clips,fps);
      if(issue)throw Error(issue);
    }
    const before=measure(clips,fps).spans;
    const start=before[first],fixed=last+1<clips.length?before[last]:null;
    const cut=(spans,i)=>clips[i]?.transition?Math.round(midpoint(spans,i,fps)*fps):
      i?spans[i-1].endFrame:0;
    const frame=t=>globalThis.YukiiCaptions.frameAt(t,fps);
    const head=cues[0].start,tail=cues.at(-1).end;
    // A cue at 2.010 s and its fitted shot at 2.041667 s both start on
    // frame 49 at 24 fps. Compare display frames, not the raw timestamps.
    if(frame(head)<cut(before,first))
      throw Error('首句不能早于所选镜头的起点');
    if(fixed&&frame(tail)>cut(before,last+1))
      throw Error('末句不能超过所选镜头的结束位置');
    if(cues.some(c=>frame(c.start)>=frame(c.end)))throw Error(spacing);
    const ends=cues.map((cue,i)=>i+1<cues.length?frame(cues[i+1].start):
      fixed?cut(before,last+1):frame(cue.end));
    if(ends.every((end,i)=>end===cut(before,first+i+1)))return false;

    const lengths=motion?motionLengths(clips,before,first,cues,ends,fps,fixed):
      globalThis.YukiiCuePlan.lengths(cues,start.start,fps,fixed);
    if(!lengths)throw Error(spacing);
    lengths.forEach((duration,i)=>{
      const clip=clips[first+i],{fadeIn=0,fadeOut=0}=clip;
      if(![fadeIn,fadeOut].every(value=>Number.isFinite(value)&&value>=0&&value<=600)||
         fadeIn+fadeOut>duration+1e-9)
        throw fadeError(first+i);
      const old=before[first+i];
      if(motion&&us(old.end-old.start)===us(duration))return;
      if(clip.kind==='video'){
        const speed=sourceSpan(clip,first+i)/duration;
        if(speed<.25-1e-12||speed>4+1e-12)throw speedError(first+i);
        clip.speed=Math.min(4,Math.max(.25,speed));
      }
      clip.duration=duration;
    });
    const issue=validate(clips,fps);
    if(issue)throw Error(issue);
    const after=measure(clips,fps).spans;
    if(ends.some((end,i)=>cut(after,first+i+1)!==end))throw Error(spacing);
    // A floating-point sum at a half-frame tie can still move a later
    // boundary, even when both cuts have the same microsecond timestamp.
    if(fixed&&(after[last].endFrame!==fixed.endFrame||
       before.some((s,i)=>i>last&&(after[i].first!==s.first||after[i].endFrame!==s.endFrame))))
      throw Error('校时会移动后续镜头，请调整字幕时间');
    return true;
  }

  function plan(sequence,options){
    const {first,last,startMs,endMs,clipStart=null}=options??{};
    const captions=sequence?.captions;
    const {validate}=globalThis.YukiiCaptions;
    validate(captions);
    if(!captions?.length||!Number.isInteger(first)||!Number.isInteger(last)||
       first<0||last<first||last>=captions.length)throw Error('请选择有效的连续字幕范围');
    if(!Number.isInteger(startMs)||!Number.isInteger(endMs)||startMs<0||endMs>600000||endMs<=startMs)
      throw Error('校时起止须在 0 至 600 秒之间，精确到毫秒，结束须晚于开始');
    const origin=ms(captions[first].start),span=ms(captions[last].end)-origin;
    // Each endpoint rounds once from the original millisecond clock.
    const time=t=>(startMs+Math.round((ms(t)-origin)*(endMs-startMs)/span))/1000;
    const output=structuredClone(sequence);
    for(let i=first;i<=last;i++){
      const cue=output.captions[i];
      cue.start=time(cue.start);
      cue.end=time(cue.end);
    }
    validate(output.captions);
    const changed=clipStart!==null&&fit(output,output.captions.slice(first,last+1),clipStart,options.adaptMotion===true);
    return {sequence:output,changed:changed||origin!==startMs||origin+span!==endMs};
  }
  // An appended batch has a fixed left boundary but no old edit points
  // to prefer. Do not use unretimed source lengths as timeline positions.
  function appendLengths(clips,anchor,cues,fps){
    const ends=cues.map((cue,i)=>globalThis.YukiiCaptions.frameAt(cues[i+1]?.start??cue.end,fps));
    return motionLengths(clips,[],0,cues,ends,fps,null,anchor);
  }
  return {plan,appendLengths};
})();
