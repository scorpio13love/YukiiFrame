// The caller supplies only the main track. An object from an older timeline
// (even one with an identical ID) cannot select a clip in a new snapshot.
globalThis.YukiiTakePlan=(()=>{
  'use strict';
  const text=value=>typeof value==='string'&&!!value.trim();
  const visual=c=>c?.kind==='image'||c?.kind==='video';
  const indexOf=(clips,clip)=>Array.isArray(clips)&&visual(clip)?clips.indexOf(clip):-1;
  const round=value=>Math.round(value*1e6)/1e6;

  function targets(clips,clip,all=false){
    if(indexOf(clips,clip)<0||!text(clip.originNodeId)||!text(clip.url))return [];
    if(all!==true)return [clip];
    return clips.filter(c=>c?.originNodeId===clip.originNodeId&&c.kind===clip.kind&&c.url===clip.url&&
      (c.assetId==null||clip.assetId==null||c.assetId===clip.assetId));
  }

  function required(clip,label){
    const start=clip.start??0;
    if(!Number.isFinite(start)||start<0||!Number.isFinite(clip.duration)||clip.duration<=0)
      throw Error(label+'的入点或时长无效');
    // Match timeline.js sourceEnd. Playback duration is on the timeline,
    // whereas the in-point and decoded media duration are on the source.
    const speed=Number.isFinite(clip.speed)&&clip.speed>=.25&&clip.speed<=4?clip.speed:1;
    return Math.max(.05,round(start+clip.duration*speed));
  }

  function plan(clips,clip,candidate,all=false,duration=null){
    const selected=new Set(targets(clips,clip,all));
    if(!selected.size)throw Error('请重新选择有来源的画面轨片段');
    const sourceDuration=Number.isFinite(duration)?round(duration):null;
    return clips.map((c,i)=>{
      if(!selected.has(c))return c;
      const label='第 '+(i+1)+' 个片段';
      if(candidate?.kind!==c.kind)
        throw Error(label+'需要'+(c.kind==='image'?'图片':'视频')+'，所选版本的素材类型不同');
      if(!text(candidate.id)||!text(candidate.url)||(candidate.name!=null&&typeof candidate.name!=='string'))
        throw Error(label+'的候选版本信息无效，请重新选择');
      if(c.kind==='video'){
        const end=required(c,label);
        if(!Number.isFinite(sourceDuration)||sourceDuration<0)
          throw Error(label+'需要到 '+end+' 秒，无法读取新版视频时长');
        if(sourceDuration<end)
          throw Error(label+'需要到 '+end+' 秒，新版只有 '+sourceDuration+' 秒');
      }
      const next=structuredClone(c);
      next.assetId=candidate.id;
      next.name=candidate.name||candidate.kind;
      next.url=candidate.url;
      if(c.kind==='video')next.sourceDuration=sourceDuration;
      else delete next.sourceDuration;
      return next;
    });
  }

  function range(clips,clip,fps){
    const index=indexOf(clips,clip);
    if(index<0)throw Error('请重新选择画面轨片段');
    if(!Number.isInteger(fps)||fps<1||fps>60)throw Error('请检查时间线帧率');
    // Both overlapping handles belong to this shot, including the part where
    // its successor has entered. Never substitute the next clip's first frame.
    const {first,endFrame:end}=globalThis.YukiiTransitions.measure(clips,fps).spans[index];
    if(!Number.isInteger(first)||first<0||!Number.isInteger(end)||end<=first)
      throw Error('所选片段没有可预览的画面，请检查时长和转场');
    return {first,end};
  }

  return {targets,plan,range};
})();
