const seconds=n=>Number(n.toFixed(3))+' 秒';
function timecode(seconds){
  const ms=Math.round(seconds*1000);
  return String(Math.floor(ms/60000)).padStart(2,'0')+':'+
    String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
}
function controls(prefix){
  function el(parent,tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className=prefix+cls;
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(parent,cls,text,fn){
    const b=el(parent,'button',cls,text);
    b.type='button';
    b.onclick=fn;
    return b;
  }
  return {el,button};
}

export function openJoinPicker({items,choose,close}){
  const {el,button}=controls('jp-');
  const dialog=el(document.body,'dialog');
  dialog.id='joinPicker';
  dialog.setAttribute('aria-labelledby','jp-title');
  const header=el(dialog,'header','header');
  el(header,'strong',null,'选择续拍视频').id='jp-title';
  const count=el(header,'span','count');
  count.setAttribute('role','status');
  button(header,'close','×',dispose).ariaLabel='关闭选片';
  const body=el(dialog,'div','body');
  const library=el(body,'div','library');
  const search=el(library,'input','search');
  search.placeholder=search.ariaLabel='按视频名称搜索';
  search.autocomplete='off';
  search.autofocus=true;
  const list=el(library,'div','list');
  const preview=el(body,'div','preview');
  const video=el(preview,'video','video');
  video.controls=video.muted=video.playsInline=true;
  video.disablePictureInPicture=true;
  const label=el(preview,'div','label');
  label.dir='auto';
  const meta=el(preview,'div','meta');
  const footer=el(dialog,'footer','footer');
  el(footer,'span','note','下一步预览与原选段的接点。');
  button(footer,'cancel','取消',dispose);
  const apply=button(footer,'apply','预览接点',()=>{
    if(!selected||closed)return;
    const item=selected;
    dispose();
    choose(item);
  });
  let selected,closed=false,active;
  const name=item=>item.name||'未命名视频';
  function release(){
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  function select(item,row){
    active?.setAttribute('aria-pressed','false');
    active=row;
    active?.setAttribute('aria-pressed','true');
    apply.disabled=video.hidden=!item;
    if(item===selected&&item)return;
    selected=item;
    label.textContent=label.title=item?name(item):'';
    meta.textContent=item?'读取视频中…':'';
    if(item){
      video.pause();
      video.ariaLabel='预览 '+name(item);
      video.src=item.url;
    }else release();
  }
  video.onloadedmetadata=()=>{
    if(!selected||video.readyState<1)return;
    meta.textContent=video.videoWidth+' × '+video.videoHeight+
      (Number.isFinite(video.duration)?' · '+timecode(video.duration):'');
  };
  video.onerror=()=>{
    if(selected&&video.error)meta.textContent='无法预览此视频，请检查文件或更换素材。';
  };
  function filter(){
    const query=search.value.trim().toLowerCase();
    const found=items.filter(item=>name(item).toLowerCase().includes(query));
    count.textContent=found.length+' 个视频';
    list.replaceChildren();
    const current=found.includes(selected)?selected:found[0];
    let currentRow;
    for(const item of found){
      const row=button(list,'item',null,()=>select(item,row));
      row.title=name(item);
      row.setAttribute('aria-pressed','false');
      el(row,'span',null,name(item)).dir='auto';
      if(item===current)currentRow=row;
    }
    select(current,currentRow);
    if(!current)el(list,'div','empty',items.length?'没有匹配视频，试试其他名称。':'暂无可用视频。');
    else if(dialog.open)currentRow.scrollIntoView({block:'nearest'});
  }
  function dispose(){
    if(closed)return;
    closed=true;
    video.onloadedmetadata=video.onerror=null;
    release();
    dialog.close();
    dialog.remove();
    close?.();
  }
  search.oninput=filter;
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.isComposing||(!e.target.matches('.jp-item')&&e.target!==search))return;
    if(e.key==='Enter'&&e.target===search){e.preventDefault();apply.click();}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();
      const row=e.key==='ArrowDown'?active?.nextElementSibling:active?.previousElementSibling;
      if(!row)return;
      row.click();
      row.scrollIntoView({block:'nearest'});
      if(e.target!==search)row.focus();
    }
  };
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();dispose();};
  dialog.onclose=dispose;
  filter();
  dialog.showModal();
  return {close:dispose};
}

// Reuse the two boundary-frame decoders for the silent, real-time review.
// Keep the timeline untouched until the owner accepts the entire operation.
export function openJoinShots({source,take,start,end,fps,getFirstFrame,tailId,submit,close}){
  const {el,button}=controls('js-');
  const probe=getFirstFrame?new AbortController():null;
  let frame=!probe&&Number.isFinite(fps)&&fps>0?Math.ceil(1e6/fps)/1e6:0;
  let ready=false,closed=false,request,playback,raf,edited=false;
  let stop=end,available=0,skip=0,overlap=0;
  const dialog=el(document.body,'dialog');
  dialog.id='joinShots';
  dialog.setAttribute('aria-labelledby','js-title');
  const header=el(dialog,'header','header');
  el(header,'strong',null,'续拍入轨').id='js-title';
  el(header,'span','track','主画面');
  button(header,'close','×',dispose).ariaLabel='关闭续拍入轨';
  const body=el(dialog,'div','body');
  const preview=el(body,'div','preview');
  function shot(asset,cls,name,title){
    const card=el(preview,'div','shot');
    card.dataset.side=cls;
    const badge=el(card,'span','badge',title);
    const box=el(card,'div','load');
    const note=el(box,'span');
    note.setAttribute('role','status');
    const side={asset,cls,name,card,badge,box,note,state:'waiting'};
    const retry=button(box,'retry','重试',()=>load(side));
    retry.ariaLabel='重试加载'+name;
    side.retry=retry;
    return side;
  }
  const original=shot(source,'source','原片','原选段 · 末帧');
  const next=shot(take,'take','续拍','续拍 · 首帧');
  const sides=[original,next];
  let left,right;
  const labels=el(body,'div','labels');
  function details(asset,label){
    const info=el(labels,'div');
    const name=el(info,'strong',null,asset.name||label);
    name.title=name.textContent;
    name.dir='auto';
    return el(info,'span');
  }
  const sourceTime=details(source,'原选段'),takeTime=details(take,'续拍');
  const tools=el(body,'div','toolbar');
  const play=button(tools,'play','播放接点',toggle);
  play.setAttribute('aria-pressed','false');
  play.setAttribute('aria-keyshortcuts','Space');
  const hint=el(tools,'span','hint','正在读取两段视频…');
  const bar=el(body,'div','bar');
  const mark=el(bar,'div','mark');
  const head=el(bar,'div','head');
  const settings=el(body,'div','settings');
  function option(cls,title,text){
    const cell=el(settings,'div','option');
    const label=el(cell,'label');
    const input=el(label,'input',cls);
    input.type='checkbox';
    input.onchange=refresh;
    el(label,'strong',null,title);
    const note=el(cell,'span','note',text);
    return {cell,input,note};
  }
  const reuse=option('reuse','复用主轨尾段','');
  reuse.cell.hidden=!tailId;
  reuse.input.checked=!!tailId;
  const omit=option('skip','跳过续拍首帧','');
  omit.input.disabled=true;
  function showFrame(){
    omit.input.disabled=!ready||!frame||available-frame<.05-1e-9;
    omit.note.textContent=!frame?'无法确认首帧时长，将保留首帧。':
      ready&&omit.input.disabled?'跳过首帧后不足 0.05 秒。':
      (probe?'':fps+' fps · ')+'跳过 '+seconds(frame);
    omit.note.title=frame?Number(frame.toFixed(6))+' 秒':'';
  }
  async function readFrame(){
    omit.note.textContent='正在读取首帧时长…';
    try{
      const value=await getFirstFrame(probe.signal);
      if(Number.isFinite(value)&&value>0)frame=Math.round(value*1e6)/1e6;
    }catch{/* Hard cuts and dissolves still work without a frame index. */}
    // Resolving the optional index must not rewind a review in progress.
    if(!closed)showFrame();
  }
  const blend=option('dissolve','接点叠化','');
  const field=el(blend.cell,'label','duration-field');
  const duration=el(field,'input','duration');
  duration.type='number';
  duration.min='.1';
  duration.max='5';
  duration.step='any';
  duration.value='0.25';
  duration.ariaLabel='叠化时长（秒）';
  duration.oninput=()=>{edited=true;refresh();};
  field.append('秒');
  const error=el(dialog,'div','error');
  error.setAttribute('role','alert');
  const footer=el(dialog,'footer','footer');
  const status=el(footer,'span','status');
  status.setAttribute('role','status');
  const actions=el(footer,'div','actions');
  button(actions,'cancel','取消',dispose);
  const apply=button(actions,'apply','加入时间线',send);
  settings.inert=apply.disabled=play.disabled=true;

  function problem(){
    if(available-skip<.05-1e-9)return '剩余续拍不足 0.05 秒，请保留首帧。';
    if(!blend.input.checked)return '';
    if(!Number.isFinite(overlap)||overlap<.1||overlap>5||
      Math.abs(overlap*1e6-Math.round(overlap*1e6))>1e-6)
      return '叠化时长应为 0.1 至 5 秒，最多 6 位小数。';
    if(overlap>maximum()+1e-9)return '叠化后两段各需保留至少 0.05 秒，请缩短叠化时长。';
    return '';
  }
  function maximum(){
    return Math.min(5,Math.floor((Math.min(end-start,available-skip)-.05)*1e6+1e-6)/1e6);
  }
  function clipTimes(){
    const before=Math.min(stop-start,Math.max(1,overlap+.35));
    const after=Math.min(available-skip,Math.max(1,overlap+.35));
    return {before,after,total:before+after-overlap};
  }
  function position(video,t){
    if(Math.abs(video.currentTime-t)>1e-6)video.currentTime=t;
  }
  function still(side){
    if(side===original)position(left,stop-Math.min(.001,(stop-start)/2));
    else{
      position(right,Math.min(available-.0001,skip+.0002));
      next.badge.textContent=skip?'续拍 · 第 2 帧':'续拍 · 首帧';
    }
  }
  function reset(){
    playback=null;
    cancelAnimationFrame(raf);
    left.pause();right.pause();
    preview.classList.remove('js-playing');
    right.parentElement.style.opacity='';
    play.setAttribute('aria-pressed','false');
    play.textContent='播放接点';
    head.hidden=true;
    if(ready&&!closed)sides.forEach(still);
  }
  function refresh(){
    if(!ready||closed||request)return;
    skip=omit.input.checked?frame:0;
    if(!edited)duration.value=String(Math.max(.1,Math.min(.25,maximum())));
    duration.disabled=!blend.input.checked;
    overlap=blend.input.checked?duration.valueAsNumber:0;
    reset();
    const issue=problem();
    error.textContent=issue;
    apply.disabled=play.disabled=!!issue;
    const retain=reuse.input.checked&&!!tailId;
    reuse.note.textContent=retain?'原选段已在轨尾，本次仅追加续拍。':'保留现有轨尾，再追加原选段和续拍。';
    blend.note.textContent=blend.input.checked?'按项目帧率校验，至少重叠 2 帧。':'关闭时使用硬切。';
    sourceTime.textContent=timecode(start)+' – '+timecode(end);
    takeTime.textContent=timecode(skip)+' – '+timecode(available);
    const added=available-skip+(retain?0:end-start)-overlap;
    status.textContent=(retain?'追加续拍 1 段':'追加原选段与续拍 2 段')+(issue?'':' · 增加 '+seconds(added));
    bar.hidden=!!issue;
    if(issue){hint.textContent='请先调整接点设置。';return;}
    const {before,after,total}=clipTimes();
    mark.style.left=100*(before-overlap)/total+'%';
    mark.style.width=100*overlap/total+'%';
    hint.textContent='静音'+(overlap?'叠化':'硬切')+'预览 · 原片末 '+seconds(before)+' / 续拍前 '+seconds(after);
  }

  function toggle(){
    if(!ready||request||closed||play.disabled)return;
    if(playback){reset();return;}
    const {before,after,total}=clipTimes();
    const from=stop-before,join=stop-overlap;
    const session=playback={};
    let incoming=false;
    function run(video){
      video.play().catch(()=>{
        if(playback!==session)return;
        state(video===left?original:next,'failed','播放失败');
      });
    }
    function tick(){
      if(playback!==session)return;
      const outgoing=left.ended?stop:left.currentTime;
      if(!incoming&&outgoing>=join){
        incoming=true;
        position(right,skip+Math.min(overlap,Math.max(0,outgoing-join)));
        run(right);
      }
      if(incoming){
        const elapsed=right.currentTime-skip;
        if(right.ended||elapsed>=after){reset();return;}
        const opacity=overlap?Math.min(1,Math.max(0,elapsed/overlap)):1;
        right.parentElement.style.opacity=String(opacity);
        if(outgoing>=stop&&!left.paused)left.pause();
        head.style.left=100*(before-overlap+elapsed)/total+'%';
      }else head.style.left=100*Math.max(0,outgoing-from)/total+'%';
      raf=requestAnimationFrame(tick);
    }
    preview.classList.add('js-playing');
    right.parentElement.style.opacity='0';
    play.textContent='停止预览';
    play.setAttribute('aria-pressed','true');
    head.style.left='0%';
    head.hidden=false;
    position(left,from);
    run(left);
    raf=requestAnimationFrame(tick);
  }
  async function send(){
    if(!ready||closed||request||problem()||left.error||right.error)return;
    reset();
    request=new AbortController();
    body.inert=apply.disabled=true;
    apply.textContent='加入中…';
    error.textContent='';
    try{
      const transition=overlap?{type:'dissolve',duration:overlap}:null;
      const ok=await submit({skip,tailId:reuse.input.checked?tailId:null,transition},request.signal);
      if(closed)return;
      if(ok===true){request=null;dispose();return;}
      error.textContent='未加入时间线，接点设置已保留。';
    }catch(e){
      if(!closed)error.textContent=e?.message||'加入时间线失败，请重试。';
    }finally{
      if(!closed){
        request=null;
        body.inert=false;
        apply.disabled=!ready||!!problem();
        apply.textContent='加入时间线';
      }
    }
  }
  function state(side,value,reason=''){
    clearTimeout(side.timer);
    side.state=side.card.dataset.state=value;
    side.box.hidden=value==='ready';
    side.retry.hidden=value!=='slow'&&value!=='failed';
    side.note.textContent=value==='ready'?'':side.name+(reason||
      (value==='slow'?'仍在加载':'加载中…'));
    const pending=sides.filter(s=>s.state!=='ready');
    settings.inert=!!pending.length;
    ready=!pending.length;
    if(ready){
      if(frame||!probe)showFrame();
      refresh();
      return;
    }
    if(playback)reset();
    bar.hidden=play.disabled=apply.disabled=true;
    const failed=pending.filter(s=>s.state==='failed');
    status.textContent=failed.length?'接点未就绪':'等待'+pending.map(s=>s.name).join('和');
    hint.textContent=failed.length?'请重试加载或取消，接点设置已保留。':
      pending.some(s=>s.state==='slow')?'可以继续等待，或只重试较慢的视频。':'正在读取接点画面…';
    error.textContent=failed.map(s=>s.note.textContent+'。').join('');
  }
  function release(side){
    clearTimeout(side.timer);
    const video=side.video;
    if(!video)return;
    side.video=null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
  function load(side){
    if(closed||request||side.video&&side.retry.hidden)return;
    release(side);
    const video=side.video=document.createElement('video');
    if(side===original)left=video;
    else right=video;
    side.card.prepend(video);
    video.className='js-'+side.cls;
    video.ariaLabel=side.badge.textContent;
    video.muted=video.playsInline=true;
    video.disablePictureInPicture=true;
    video.preload='auto';
    // Each attempt owns a new decoder. Old media events and delayed timers
    // cannot complete or invalidate a more recent retry.
    const current=()=>!closed&&side.video===video&&side.state!=='failed';
    function wait(){
      state(side,'waiting');
      // A slow request may still complete. Do not abort it or resubmit edits.
      side.timer=setTimeout(()=>{if(current())state(side,'slow');},6000);
    }
    let positioned=false;
    function decoded(){
      if(!current()||!positioned||video.seeking||video.readyState<2||video.error)return;
      clearTimeout(side.timer);
      if(side.state!=='ready')state(side,'ready');
    }
    video.onloadedmetadata=()=>{
      if(!current())return;
      if(!video.videoWidth||!video.videoHeight||!Number.isFinite(video.duration)||Math.round(video.duration*1e6)<50000)
        return state(side,'failed','画面或时长无效');
      if(side===original){
        // Match the timeline's microsecond range checks and older millisecond marks.
        const limit=Math.round(left.duration*1e6),out=Math.round(end*1e6);
        if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||
            out-Math.round(start*1e6)<50000||start>=left.duration||
            (out>limit+1&&out!==Math.round(left.duration*1000)*1000))
          return state(side,'failed','选段超出范围或不足 0.05 秒');
        stop=Math.min(end,left.duration);
      }else available=Math.round(right.duration*1e6)/1e6;
      still(side);
      positioned=true;
      decoded();
    };
    video.onloadeddata=video.onseeked=video.oncanplay=video.onplaying=decoded;
    video.onwaiting=video.onseeking=()=>{
      if(!current()||side.state!=='ready'||request)return;
      if(!playback){
        if(video.seeking||video.readyState<2)wait();
        return;
      }
      // Do not interrupt normal seeks while auditioning the join.
      clearTimeout(side.timer);
      side.timer=setTimeout(()=>{
        if(current()&&playback&&(video.seeking||video.readyState<3))state(side,'slow');
      },6000);
    };
    video.onerror=()=>{
      if(current())state(side,'failed',video.error?.code===2?'读取失败':'无法解码');
    };
    wait();
    video.src=side.asset.url;
  }
  function dispose(){
    if(closed)return;
    closed=true;
    request?.abort();
    probe?.abort();
    reset();
    document.removeEventListener('visibilitychange',visibility);
    sides.forEach(release);
    dialog.close();
    dialog.remove();
    close?.();
  }
  function visibility(){if(document.hidden&&playback)reset();}
  document.addEventListener('visibilitychange',visibility);
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(!e.isComposing&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key===' '&&!e.target.matches('input,button:not(.js-play)')){
      e.preventDefault();
      if(!e.repeat)toggle();
    }
  };
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();dispose();};
  dialog.onclose=dispose;
  head.hidden=bar.hidden=true;
  dialog.showModal();
  sides.forEach(load);
  if(probe)readFrame();
  return {close:dispose};
}
