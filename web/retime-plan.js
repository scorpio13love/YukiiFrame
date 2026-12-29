// Retime a contiguous caption range, optionally matching one still per cue.
globalThis.YukiiRetimePlan=(()=>{
  'use strict';
  const ms=t=>Math.round(t*1000);
  const spacing='字幕间隔不足以切换画面，请延长间隔或提高帧率';

  function fit(sequence,cues,first){
    const {clips,fps}=sequence;
    if(!Number.isInteger(fps)||fps<1||fps>60)throw Error('请检查时间线帧率');
    if(!Array.isArray(clips)||!Number.isInteger(first)||first<0||first+cues.length>clips.length)
      throw Error('连续图片数量不足，请重新选择首镜');
    const last=first+cues.length-1;
    for(let i=first;i<=last;i++){
      if(clips[i]?.kind!=='image')throw Error('同步镜头只支持连续静态图片');
      if(clips[i].transition||clips[i+1]?.transition)throw Error('所选镜头涉及转场，请先移除相邻转场');
    }
    if(clips.some(c=>!Number.isFinite(c?.duration)||c.duration<.05||c.duration>600))
      throw Error('请检查时间线镜头时长');
    const {measure,validate}=globalThis.YukiiTransitions;
    const before=measure(clips,fps).spans;
    const start=before[first],fixed=last+1<clips.length?before[last]:null;
    const frame=t=>globalThis.YukiiCaptions.frameAt(t,fps);
    const head=cues[0].start,tail=cues.at(-1).end;
    // A cue at 2.010 s and its fitted shot at 2.041667 s both start on
    // frame 49 at 24 fps. Compare display frames, not the raw timestamps.
    if(frame(head)<start.first)
      throw Error('首句不能早于所选镜头的起点');
    if(fixed&&frame(tail)>fixed.endFrame)
      throw Error('末句不能超过所选镜头的结束位置');
    if(cues.some(c=>frame(c.start)>=frame(c.end)))throw Error(spacing);
    const ends=cues.map((cue,i)=>i+1<cues.length?frame(cues[i+1].start):fixed?.endFrame??frame(cue.end));
    if(ends.every((end,i)=>end===before[first+i].endFrame))return false;

    const lengths=globalThis.YukiiCuePlan.lengths(cues,start.start,fps,fixed);
    if(!lengths)throw Error(spacing);
    lengths.forEach((duration,i)=>{
      const clip=clips[first+i],{fadeIn=0,fadeOut=0}=clip;
      if(![fadeIn,fadeOut].every(value=>Number.isFinite(value)&&value>=0&&value<=600)||
         fadeIn+fadeOut>duration+1e-9)
        throw Error('第 '+(first+i+1)+' 个镜头的淡入与淡出总时长不能超过校时后的片段时长');
      clip.duration=duration;
    });
    const issue=validate(clips,fps);
    if(issue)throw Error(issue);
    const after=measure(clips,fps).spans;
    if(ends.some((end,i)=>after[first+i].endFrame!==end))throw Error(spacing);
    // A floating-point sum at a half-frame tie can still move a later
    // boundary, even when both cuts have the same microsecond timestamp.
    if(fixed&&before.some((s,i)=>i>last&&(after[i].first!==s.first||after[i].endFrame!==s.endFrame)))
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
    const changed=clipStart!==null&&fit(output,output.captions.slice(first,last+1),clipStart);
    return {sequence:output,changed:changed||origin!==startMs||origin+span!==endMs};
  }
  return {plan};
})();
