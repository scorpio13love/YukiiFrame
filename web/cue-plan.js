// Plan a rough cut without moving, retiming or otherwise editing existing captions.
globalThis.YukiiCuePlan=(()=>{
  'use strict';
  const ms=t=>Math.round(t*1000);
  const us=t=>Math.round(t*1e6);
  const minimum=50000;

  // Subtitles first appear on ceil(t*fps), but the compositor rounds visual
  // cuts to the nearest frame. Keep the original time where both agree.
  // Bound the other cuts in integer microseconds inside their desired frame;
  // reserve 50 ms per remaining shot before choosing the final positions.
  function lengths(cues,offset,fps,fixedEnd=null){
    const windows=cues.map((cue,i)=>{
      if(i===cues.length-1&&fixedEnd){
        // An interior retime must leave the next shot's absolute start
        // untouched, not merely place it somewhere on the same frame.
        const end=us(fixedEnd.end);
        return {frame:fixedEnd.endFrame,preferred:end,min:end,max:end};
      }
      const cut=cues[i+1]?.start??cue.end;
      const t=ms(cut);
      const frame=globalThis.YukiiCaptions.frameAt(cut,fps);
      const preferred=globalThis.YukiiTransitions.nearest(t*fps/1000)===frame?t*1000:Math.round(frame*1e6/fps);
      return {frame,preferred,min:Math.floor((frame-.5)*1e6/fps)+1,max:Math.ceil((frame+.5)*1e6/fps)-1};
    });
    let limit=600e6;
    for(let i=windows.length-1;i>=0;--i){
      const window=windows[i];
      window.max=Math.min(window.max,limit);
      limit=window.max-minimum;
    }
    let previous=us(offset),last=globalThis.YukiiTransitions.nearest(offset*fps);
    const result=[];
    for(const {frame,preferred,min,max} of windows){
      const end=Math.max(min,previous+minimum,Math.min(preferred,max));
      if(end>max||frame<=last)return null;
      result.push((end-previous)/1e6);
      previous=end;
      last=frame;
    }
    return result;
  }

  function plan(items,context={},extraCues=null){
    const {captions=[],fps=24}=context;
    const visuals=items.filter(item=>item.kind!=='audio');
    const offset=(!visuals.length?context.audioOffset:null)??context.offset??0;
    const result={cues:[],durations:null,reason:'',error:'',track:null};
    try{
      if(!Number.isFinite(offset)||offset<0||offset>600||!Number.isInteger(fps)||fps<1||fps>60)
        throw Error('请检查时间线时长和帧率');
      const {validate}=globalThis.YukiiCaptions;
      validate(captions);
      const start=ms(offset);
      let absolute;
      if(extraCues!=null){
        validate(extraCues);
        if(!extraCues.length)throw Error('未读取到 SRT 字幕');
        result.cues=extraCues.map(c=>({...c}));
        absolute=extraCues.map(c=>({...c,start:(start+ms(c.start))/1000,end:(start+ms(c.end))/1000}));
        if(absolute.at(-1).end>600)throw Error('追加字幕后将超过 10 分钟，请缩短字幕或时间线');
        const merged=[...captions,...absolute].sort((a,b)=>a.start-b.start);
        if(merged.some((c,i)=>i&&c.start<merged[i-1].end))
          throw Error('新字幕与原字幕重叠，请移除 SRT 或调整时间后重试');
        validate(merged);
        result.track=merged;
      }else{
        // An earlier batch ending at 1.010 s may occupy 25 frames at
        // 24 fps (1.041667 s). A cue starting at 1.010 s first appears
        // on frame 25 and still belongs to the new batch.
        const {measure,nearest}=globalThis.YukiiTransitions;
        const boundary=Array.isArray(context.clips)?measure(context.clips,fps).frames:nearest(offset*fps);
        const frame=t=>globalThis.YukiiCaptions.frameAt(t,fps);
        absolute=captions.filter(c=>ms(c.start)>=start||
          (visuals.length&&frame(c.start)===boundary&&frame(c.end)>boundary));
        result.cues=absolute.map(c=>({...c,start:(ms(c.start)-start)/1000,end:(ms(c.end)-start)/1000}));
      }
      if(!absolute.length)result.reason='本批起点之后没有可配图的字幕';
      else if(visuals.some(a=>a.kind!=='image'))result.reason='按字幕配图只支持图片，可同时添加音频';
      else if(visuals.length!==absolute.length)
        result.reason='一张图片对应一条字幕，当前有 '+visuals.length+' 张图片、'+absolute.length+' 条字幕';
      else{
        result.durations=lengths(absolute,offset,fps);
        if(!result.durations)result.reason='字幕间隔不足以切换画面，请延长间隔或提高帧率';
      }
    }catch(e){result.error=e.message;}
    return result;
  }
  // Matching is optional. Keep errors in the subtitle import separate from
  // reasons a particular choice of shots cannot be fitted to those cues.
  function match(items,context={},extraCues=null,{first=0,transition=null}={}){
    const {cues,track,error}=plan(items,context,extraCues);
    const result={cues,track,error,reason:'',shots:null,total:0};
    if(error)return result;
    try{
      const {fps=24,offset=0}=context;
      const {measure,validate,midpoint,names}=globalThis.YukiiTransitions;
      const frame=t=>globalThis.YukiiCaptions.frameAt(t,fps);
      const visuals=items.filter(item=>item.kind!=='audio');
      if(!visuals.length)throw Error('按字幕配镜需要至少一个画面');
      if(!Number.isInteger(first)||first<0)throw Error('请选择有效的起始字幕');
      if(first+visuals.length>cues.length)
        throw Error('字幕不足，请为 '+visuals.length+' 个画面选择连续的字幕');
      const prefix=context.clips??(offset?[{duration:offset}]:[]);
      if(!Array.isArray(prefix)||prefix.some(c=>!Number.isFinite(c?.duration)||c.duration<=0))
        throw Error('请检查已有时间线的镜头时长');
      if(prefix.length+visuals.length>64)throw Error('画面轨最多容纳 64 个片段');
      const {spans:before,duration}=measure(prefix,fps);
      if(us(duration)!==us(offset))throw Error('时间线起点已改变，请重新打开快速粗剪');
      const anchor=before.at(-1);
      if(transition!==null&&(!Object.hasOwn(names,transition.type)||typeof transition.type!=='string'||
        !Number.isFinite(transition.duration)||transition.duration<.1||transition.duration>5||
        Math.abs(transition.duration*1e6-us(transition.duration))>1e-6))
        throw Error('请设置有效的转场类型和 0.1 至 5 秒的转场时长');

      // Restore absolute milliseconds before snapping. Rounding the relative
      // frame then adding the prefix's frame count is off by one at some cuts.
      const base=ms(offset);
      const chosen=cues.slice(first,first+visuals.length).map(c=>({
        start:(base+ms(c.start))/1000,end:(base+ms(c.end))/1000
      }));
      if(frame(chosen[0].start)<(anchor?.endFrame??0)||chosen.some(c=>frame(c.start)>=frame(c.end)))
        throw Error('字幕间隔不足，请延长间隔或提高帧率');
      const batch=visuals.map(({kind,duration},i)=>{
        if(kind!=='video'&&kind!=='image')throw Error('按字幕配镜只支持图片和视频');
        if(kind==='video'&&(!Number.isFinite(duration)||duration<.05||duration>1e9))
          throw Error('第 '+(i+1)+' 个视频缺少有效的源时长，请检查素材');
        return {kind,duration,...(i&&transition?{transition}:{})};
      });
      const lengths=globalThis.YukiiRetimePlan.appendLengths(batch,anchor,chosen,fps);
      const clips=[...prefix,...batch.map((c,i)=>({...c,duration:lengths[i]}))];
      const issue=validate(clips,fps);
      if(issue)throw Error(issue);
      const after=measure(clips,fps);
      if(after.frames!==frame(chosen.at(-1).end))throw Error('末镜未能对齐字幕结束帧');
      const shots=batch.map((item,i)=>{
        const index=prefix.length+i;
        const {first:firstFrame,endFrame}=after.spans[index];
        const cutFrame=item.transition?Math.round(midpoint(after.spans,index,fps)*fps):firstFrame;
        if(i&&cutFrame!==frame(chosen[i].start))throw Error('画面未能对齐字幕起始帧');
        const duration=lengths[i],speed=item.kind==='video'?item.duration/duration:1;
        if(speed<.25-1e-12||speed>4+1e-12)throw Error('视频速度须为 0.25 到 4 倍');
        return {duration,speed:Math.min(4,Math.max(.25,speed)),firstFrame,endFrame,cutFrame};
      });
      result.shots=shots;
      result.total=(us(after.duration)-us(duration))/1e6;
    }catch(e){result.reason=e.message;}
    return result;
  }
  return {plan,lengths,match};
})();
