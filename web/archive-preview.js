import {mountNavigation} from './archive-navigation.js';

// The compositor accepts a single frame request at a time, even across
// dialogs. Let an obsolete frame drain while coalescing newer positions.
let slot=Promise.resolve();
function serialize(request){
  const result=slot.then(request);
  // Keep only the completion signal. A resolved promise would retain a
  // potentially full-resolution PNG after both preview URLs are revoked.
  slot=result.then(()=>{},()=>{});
  return result;
}

function element(parent,tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}

function button(parent,cls,label,fn){
  const b=element(parent,'button',cls);
  b.type='button';
  b.title=b.ariaLabel=label;
  b.onclick=fn;
  return b;
}

function source(doc){
  const seq=doc?.timeline;
  if(!seq?.clips?.length)return {note:'还没有主画面'};
  try{
    const {fps,width,height}=seq;
    const {frames}=window.YukiiTransitions.measure(seq.clips,fps);
    if(![width,height,frames,fps].every(n=>Number.isInteger(n)&&n>0)||fps>60||frames>600*fps)
      return {note:'时间线参数无效，无法预览'};
    // Compare the whole cut, regardless of the selected export interval.
    const body=structuredClone(seq);
    delete body.workArea;
    delete body.captionImages;
    return {frames,fps,width,height,body};
  }catch{
    return {note:'无法读取时间线，请检查存档或刷新页面'};
  }
}

function clearImage(side){
  side.image.hidden=side.link.hidden=true;
  side.image.removeAttribute('src');
  side.link.removeAttribute('href');
  if(side.url)URL.revokeObjectURL(side.url);
  side.url=null;
}

function status(side,message,retry=false){
  side.status.hidden=!message;
  side.message.textContent=message;
  side.retry.hidden=!retry;
  side.card.setAttribute('aria-busy',String(!!side.task));
}

export function mountArchivePreview({host,saved,current,projectId,cues,cursor={}}){
  const root=element(host,'section','ap-preview');
  root.setAttribute('aria-label','存档与当前成片逐帧对比');
  const pair=element(root,'div','ap-pair');
  const controller=new AbortController(),{signal}=controller;
  let position=-1,timer,active=false;

  function panel(doc,key,label){
    const data=source(doc);
    const card=element(pair,'figure','ap-side ap-'+key);
    const heading=element(card,'figcaption','ap-heading');
    element(heading,'strong',null,label);
    if(data.frames)element(heading,'span','ap-spec',data.width+' × '+data.height+' · '+data.fps+' fps');
    const link=element(heading,'a','ap-download','下载 PNG');
    link.hidden=true;
    const stage=element(card,'div','ap-stage');
    const image=element(stage,'img','ap-image');
    image.hidden=true;
    image.alt=label+'画面';
    const state=element(stage,'div','ap-status');
    state.setAttribute('role','status');
    const message=element(state,'span');
    const retry=button(state,'ap-retry','重新合成'+label+'画面',()=>{
      request(side,side.index);
      schedule(0);
    });
    retry.textContent='重试';
    const meta=element(card,'div','ap-meta');
    const side={...data,key,label,card,link,image,status:state,message,retry,meta};
    status(side,data.note);
    return side;
  }
  const sides=[panel(saved,'saved','存档'),panel(current,'current','当前')];
  const playable=sides.filter(side=>side.frames);
  // The fastest clock visits every source frame. Integer products avoid
  // selecting the prior frame at a shared boundary, e.g. 24 vs 30 fps.
  const rate=Math.max(1,...playable.map(s=>s.fps));
  const total=Math.max(0,...playable.map(s=>Math.ceil(s.frames*rate/s.fps)));
  const controls=element(root,'div','ap-controls');
  const transport=element(controls,'div','ap-transport');
  function step(cls,title,path,fn){
    const b=button(transport,'ap-'+cls,title,fn);
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg'),icon=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    icon.setAttribute('d',path);
    svg.append(icon);
    b.append(svg);
    return b;
  }
  const first=step('first','首帧','M5 5v14M18 5L9 12l9 7Z',()=>seek(0));
  const prev=step('prev','上一帧','M15 6l-6 6 6 6',()=>seek(position-1));
  const next=step('next','下一帧','M9 6l6 6-6 6',()=>seek(position+1));
  const last=step('last','末帧','M19 5v14M6 5l9 7-9 7Z',()=>seek(total-1));
  const slider=element(controls,'input','ap-scrub');
  slider.type='range';slider.min=0;slider.max=Math.max(0,total-1);slider.step=1;
  slider.disabled=total<2;
  slider.setAttribute('aria-label','对比时间轴');
  slider.oninput=()=>seek(slider.valueAsNumber,140);
  slider.onchange=()=>seek(slider.valueAsNumber);
  const clock=element(controls,'span','ap-clock');
  const label=element(controls,'label','ap-count');
  const input=element(label,'input','ap-frame');
  input.type='number';input.min=total?1:0;input.max=total;input.step=1;input.disabled=!total;
  input.setAttribute('aria-label','对比帧号');
  label.append(' / '+total+' 帧');
  input.onchange=()=>seek(input.valueAsNumber-1);
  input.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();input.blur();}
    if(e.key==='Escape'){
      e.preventDefault();e.stopPropagation();
      input.value=position+1;
    }
  };
  if(playable.some(s=>s.fps!==rate))
    element(root,'div','ap-note','对比时间轴按 '+rate+' fps 步进，两侧显示同一时刻各自的帧号。');

  const navigation=cues?.items.length?mountNavigation({
    host:root,cues,seek:(frame,item)=>seek(frame,0,item)
  }):null;

  function request(side,index){
    clearImage(side);
    side.index=index;
    side.card.dataset.index=index;
    if(index>=side.frames){
      side.task=null;
      side.meta.textContent='共 '+side.frames+' 帧 · '+(side.frames/side.fps).toFixed(3)+' 秒';
      status(side,'已超过'+side.label+'片尾');
      return;
    }
    side.task={index};
    side.meta.textContent='第 '+(index+1)+' / '+side.frames+' 帧 · '+(index/side.fps).toFixed(3)+' 秒';
    status(side,'正在合成…');
  }

  function seek(value,delay=0,item){
    if(signal.aborted)return;
    const index=total?Math.max(0,Math.min(total-1,Number.isInteger(value)?value:position)):-1;
    position=index;
    cursor.frame=index;
    if(item)cursor.item=item;
    navigation?.update(index,item);
    slider.value=Math.max(0,index);
    input.value=index+1;
    first.disabled=prev.disabled=index<=0;
    last.disabled=next.disabled=index>=total-1;
    clock.textContent=total?(index/rate).toFixed(3)+' 秒':'—';
    slider.setAttribute('aria-valuetext',clock.textContent+'，第 '+(index+1)+' 帧');
    for(const side of playable){
      const frame=Math.floor(index*side.fps/rate);
      if(side.index!==frame)request(side,frame);
    }
    schedule(delay);
  }
  function schedule(delay){
    clearTimeout(timer);
    timer=null;
    root.setAttribute('aria-busy',String(playable.some(s=>s.task)));
    if(delay)timer=setTimeout(()=>{timer=null;drain();},delay);
    else drain();
  }
  async function render(side,task){
    const valid=()=>!signal.aborted&&side.task===task;
    const load=()=>{
      if(!valid())return;
      if(!window.YukiiComposite?.frame)throw Error('合成组件未加载，请刷新页面');
      return window.YukiiComposite.frame({...side.body},task.index,async()=>projectId,signal);
    };
    try{
      let blob;
      try{blob=await serialize(load);}
      catch(error){
        // A recently closed dialog can leave the server releasing its lock.
        if(!valid()||!error?.message?.includes('正在提取其他帧'))throw error;
        await new Promise(resolve=>setTimeout(resolve,250));
        blob=await serialize(load);
      }
      if(!valid())return;
      const url=side.url=URL.createObjectURL(blob);
      side.image.src=url;
      await side.image.decode();
      if(!valid())return;
      if(side.image.naturalWidth!==side.width||side.image.naturalHeight!==side.height)
        throw Error('合成画面尺寸不匹配');
      side.image.alt=side.label+'第 '+(task.index+1)+' 帧';
      side.link.href=url;
      side.link.download='YukiiFrame-'+side.key+'-'+String(task.index+1).padStart(5,'0')+'.png';
      side.link.setAttribute('aria-label','下载'+side.image.alt+' PNG');
      side.image.hidden=side.link.hidden=false;
      side.task=null;
      status(side,'');
    }catch(error){
      if(!valid())return;
      clearImage(side);
      side.task=null;
      status(side,error?.message||'无法读取合成画面，请重试',true);
    }
  }
  async function drain(){
    if(signal.aborted||active)return;
    active=true;
    while(!signal.aborted&&!timer){
      const side=playable.find(s=>s.task);
      if(!side)break;
      await render(side,side.task);
    }
    active=false;
    if(!signal.aborted)root.setAttribute('aria-busy',String(playable.some(s=>s.task)));
  }
  seek(cursor.frame??0,0,cursor.item);
  return {
    destroy(){
      controller.abort();
      clearTimeout(timer);
      for(const side of sides)clearImage(side);
      root.remove();
    }
  };
}
