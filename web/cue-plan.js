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
        absolute=captions.filter(c=>ms(c.start)>=start);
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
  return {plan,lengths};
})();
