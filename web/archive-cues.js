// Match the full-cut preview. The export work area does not trim this clock.
function source(doc){
  const seq=doc?.timeline;
  if(!seq?.clips?.length)return null;
  try{
    const {width,height,fps}=seq;
    const {frames,spans}=globalThis.YukiiTransitions.measure(seq.clips,fps);
    if(![width,height,fps,frames].every(n=>Number.isInteger(n)&&n>0)||fps>60||frames>600*fps)
      return null;
    return {seq,spans,frames,fps};
  }catch{
    return null;
  }
}

// Preview samples source frame floor(tick * fps / rate). Its inverse is
// ceil(frame * rate / fps) for both boundaries of a half-open interval.
const tick=(frame,rate,fps)=>Math.ceil(frame*rate/fps);
function intervals(side,rate){
  const ranges=new Map();
  if(!side)return ranges;
  const {seq,spans,frames,fps}=side;
  function add(section,id,first,end){
    first=Math.max(0,first);
    end=Math.min(frames,end);
    if(!(first<end))return;
    const range={first:tick(first,rate,fps),end:tick(end,rate,fps)};
    ranges.set(section+':'+id,range);
    if(section==='captions'&&range.first<(ranges.get('timeline:captionsHidden')?.first??Infinity))
      ranges.set('timeline:captionsHidden',range);
  }
  spans.forEach(({first,endFrame},i)=>add('clips',seq.clips[i].id??'slot-'+i,first,endFrame));

  // Snap on the original output grid first, exactly as render._plan does.
  const overlay=t=>Math.ceil(t*fps-1e-9);
  for(const c of seq.overlays??[]){
    add('overlays',c.id,overlay(c.at),overlay(c.at+c.duration));
  }
  for(const c of seq.cutaways??[]){
    if(c.disabled)continue;
    const {first,end}=globalThis.YukiiReplace.bounds(c,fps,seq.cutaways);
    add('cutaways',c.id,first,end);
  }
  if(!seq.captionsHidden){
    const subtitle=t=>Math.ceil(Math.round(t*1000)*fps/1000);
    for(const c of seq.captions??[])add('captions',c.id,subtitle(c.start),subtitle(c.end));
  }
  return ranges;
}

export function archiveCues(saved,current,diff){
  const sides=[source(saved),source(current)];
  const playable=sides.filter(Boolean);
  const rate=Math.max(1,...playable.map(s=>s.fps));
  const total=Math.max(0,...playable.map(s=>tick(s.frames,rate,s.fps)));
  const [a,b]=sides.map(side=>intervals(side,rate));
  const toggle=!!saved?.timeline?.captionsHidden!==!!current?.timeline?.captionsHidden;
  const items=[];
  for(const {id:section,rows} of diff.sections){
    if(!['clips','overlays','cutaways','captions','timeline'].includes(section))continue;
    let originals;
    for(const [index,{id,label,state,pictureUnchanged}] of rows.entries()){
      if(state==='same'||pictureUnchanged)continue;
      let key=section+':'+id;
      // archive-diff masks nonstandard IDs in imported documents. Resolve
      // those by the same saved-first union, keeping the public ID masked.
      if(section!=='timeline'&&id==='~'+section+'-'+index){
        originals??=[...new Set([saved,current].flatMap(doc=>
          (doc?.timeline?.[section]??[]).map((c,i)=>c.id??'slot-'+i)))];
        key=section+':'+originals[index];
      }
      const visibility=key==='timeline:captionsHidden';
      if(visibility&&!toggle)continue;
      const before=a.get(key)??null,after=b.get(key)??null;
      if(before||after)items.push({section,id,label:visibility?'字幕显示 · 首条字幕':label,state,before,after});
    }
  }
  const earliest=c=>Math.min(c.before?.first??Infinity,c.after?.first??Infinity);
  items.sort((x,y)=>earliest(x)-earliest(y));
  return {rate,total,items};
}
