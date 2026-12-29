// A playhead follows a shot through edits. An explicit link always addresses
// an absolute output frame. Neither needs to retain any source media data.
globalThis.YukiiPositionPlan=(()=>{
  'use strict';
  const tracks=['clips','overlays','audio','cutaways'];
  const maxFrames=600*60;
  const validFrame=value=>Number.isInteger(value)&&value>=0&&value<maxFrames;
  const validRate=value=>Number.isInteger(value)&&value>=1&&value<=60;
  const validProject=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
  const validId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value)&&
    !['__proto__','prototype','constructor'].includes(value);
  const clamp=(value,first,end)=>Math.max(first,Math.min(end-1,value));

  function timing(sequence){
    if(!validRate(sequence?.fps)||!Array.isArray(sequence.clips)||!sequence.clips.length||
       sequence.clips.some(c=>!Number.isFinite(c?.duration)||c.duration<=0||
         !Number.isFinite(c.transition?.duration??0)))return null;
    const result=globalThis.YukiiTransitions.measure(sequence.clips,sequence.fps);
    if(!validFrame(result.frames-1)||result.spans.some(s=>s.first<0||s.first>=s.endFrame))return null;
    return result;
  }

  // Older drafts may have ambiguous IDs. A track is part of the selection
  // key, and an ambiguous match on that track is never guessed.
  function unique(items,id){
    if(!Array.isArray(items)||!validId(id))return -1;
    const i=items.findIndex(item=>item?.id===id);
    return i>=0&&!items.some((item,j)=>j!==i&&item?.id===id)?i:-1;
  }

  function capture(sequence,index,selected){
    const timingData=timing(sequence);
    if(!timingData||!Number.isSafeInteger(index))return null;
    const {clips,fps}=sequence,{spans,frames}=timingData;
    const frame=clamp(index,0,frames), saved={frame,fps};
    const track=selected&&tracks.find(key=>Array.isArray(sequence[key])&&sequence[key].includes(selected));
    if(track&&unique(sequence[track],selected.id)>=0)saved.selection={track,id:selected.id};

    let i=spans.findIndex(span=>frame<span.endFrame);
    const next=spans[i+1];
    if(next&&frame>=next.first){
      // Match the incoming share in YukiiTransitions.sample, including ties.
      const incoming=2*(frame-next.first)>=spans[i].endFrame-next.first;
      if(clips[i+1]===selected||(clips[i]!==selected&&incoming))i++;
    }
    if(unique(clips,clips[i].id)===i){
      saved.anchor=clips[i].id;
      saved.offset=frame-spans[i].first;
    }
    return saved;
  }

  function resolve(sequence,saved){
    const timingData=timing(sequence);
    if(!timingData||!validRate(saved?.fps)||!validFrame(saved.frame))return {frame:0,selected:null};
    const convert=n=>globalThis.YukiiTransitions.nearest(n*sequence.fps/saved.fps);
    const span=timingData.spans[unique(sequence.clips,saved.anchor)];
    const frame=span&&validFrame(saved.offset)&&saved.offset<=saved.frame
      ?clamp(span.first+convert(saved.offset),span.first,span.endFrame)
      :clamp(convert(saved.frame),0,timingData.frames);
    const {track,id}=saved.selection??{};
    const items=tracks.includes(track)?sequence[track]:null;
    const i=unique(items,id);
    return {frame,selected:i>=0?items[i]:null};
  }

  function link(project,frame){
    if(!validProject(project)||!validFrame(frame))return null;
    return '/?project='+project+'&timeline=1&frame='+(frame+1);
  }

  function parse(query){
    if(typeof query?.getAll!=='function')return null;
    const single=key=>{
      const values=query.getAll(key);
      return values.length===1?values[0]:null;
    };
    const frame=single('frame');
    if(!validProject(single('project'))||single('timeline')!=='1'||
       !/^[1-9][0-9]{0,4}$/.test(frame)||Number(frame)>maxFrames)return null;
    return Number(frame)-1;
  }

  return {capture,resolve,link,parse};
})();
