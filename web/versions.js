import {compareMedia} from './library.js';
import {videoFrames,videoOptions,videoSize} from './graph.js';

function element(parent,tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}

function action(parent,cls,text,fn){
  const btn=element(parent,'button',cls,text);
  btn.type='button';
  btn.onclick=fn;
  return btn;
}

function media(parent,item,large=false){
  const video=item.kind==='video';
  const el=element(parent,video?'video':'img');
  if(video){
    el.muted=true;
    el.controls=large;
    el.playsInline=true;
    el.preload='metadata';
    el.setAttribute('aria-label',item.name||'预览视频');
  }else{
    el.alt=large?item.name||'预览图片':'';
    el.decoding='async';
    el.draggable=false;
  }
  el.onerror=()=>{
    el.hidden=true;
    element(parent,'small','vp-unavailable','无法预览');
  };
  return el;
}

function release(parent){
  for(const el of parent.querySelectorAll('img,video')){
    el.onerror=null;
    el.removeAttribute('src');
    if(el.tagName==='VIDEO'){el.pause();el.load();}
  }
}

function motionLabel(video){
  if(video.h3)return (video.turbo?'H3 Turbo':'H3')+' · 立体声';
  return '运动 '+video.motion_bucket_id+' · 首帧扰动 '+video.noise_aug_strength;
}

// Preview and A/B selection are temporary. Changes use the same guarded
// callbacks whether initiated here or from the side-by-side comparison.
export function openVersions({items,current,pinned,choose,append,selectRanges,join,canJoin,applyMotion,notify=()=>{}}){
  if(!items?.length){notify('暂无可选版本');return null;}
  const existing=document.getElementById('versionPicker');
  if(existing)return existing;
  const takes=items.slice();
  const original=takes.find(item=>item.id===current)||takes.at(-1);
  let selected=original;
  const previous=document.activeElement;
  const dialog=element(document.body,'dialog','version-picker');
  dialog.id='versionPicker';
  dialog.setAttribute('aria-labelledby','vp-title');
  const header=element(dialog,'header','vp-header');
  element(header,'strong',null,'选择版本').id='vp-title';
  const mode=pinned?'已固定':'跟随最新';
  element(header,'small',null,takes.length+' 版 · '+mode);
  const close=action(header,'vp-close','×',()=>dialog.close());
  close.setAttribute('aria-label','关闭版本选择');
  const body=element(dialog,'div','vp-body');
  const detail=element(body,'div','vp-detail');
  const stage=element(detail,'div','vp-stage');
  const summary=element(detail,'div','vp-summary');
  const name=element(summary,'strong','vp-name');
  const metadata=element(summary,'div','vp-meta');
  const prompt=element(summary,'div','vp-prompt');
  prompt.tabIndex=0;
  prompt.setAttribute('aria-label','提示词');
  const gallery=element(body,'div','vp-gallery');
  const tray=element(gallery,'div','vp-tray');
  const status=element(tray,'small');
  status.setAttribute('role','status');
  const pair=[];
  const compare=action(tray,'vp-compare','对比',()=>{
    stage.querySelector('video')?.pause();
    const sides=pair.map(item=>{
      if(item.kind!=='video')return item;
      const video=videoOptions(item.params||{});
      return {...item,name:version(item)+' · '+seed(item),params:{...item.params,...video},
        meta:[motionLabel(video),item.params?.steps&&item.params.steps+' 步',
          videoSize(video).join(' × '),video.segments&&video.segments+' 段'].filter(Boolean).join(' · ')};
    });
    compareMedia(sides[0],sides[1],{notify:text=>status.textContent=text,
      choose:id=>submit(choose,id),append:id=>submit(append,id)});
  });
  const grid=element(gallery,'div','vp-grid');
  const footer=element(dialog,'footer','vp-footer');
  action(footer,'vp-follow','跟随最新',()=>submit(choose,null));
  const motion=typeof applyMotion==='function'&&action(footer,'vp-motion-apply','套用运动',
    ()=>submit(applyMotion,selected.id));
  if(motion)motion.title='把选中版本的种子、步数、帧率、运动强度和首帧扰动套用到生成器，保留当前首帧、模型、取景和段数';
  const ranges=selectRanges&&action(footer,'vp-selects','挑片段',()=>submit(selectRanges,selected.id));
  const seam=join&&action(footer,'vp-join','续拍入轨',()=>submit(join,selected.id));
  action(footer,'vp-append','加入时间线',()=>submit(append,selected.id));
  action(footer,'vp-pin','固定此版本',()=>submit(choose,selected.id));

  const cards=new Map();
  const thumbnails=new IntersectionObserver(entries=>{
    for(const {isIntersecting,target} of entries){
      if(!isIntersecting||!dialog.open)continue;
      thumbnails.unobserve(target);
      target.src=target.dataset.src;
    }
  },{root:grid,rootMargin:'200px 0px'});
  const version=item=>'版本 '+(takes.indexOf(item)+1);
  const seed=item=>'Seed '+(item.params?.seed??'—');
  for(let i=takes.length-1;i>=0;i--){
    const item=takes[i];
    const video=item.kind==='video'&&videoOptions(item.params||{});
    const segments=video?.segments;
    const label=(segments?segments+' 段 · ':'')+seed(item);
    const card=element(grid,'div','vp-card');
    card.dataset.id=item.id;
    const select=action(card,'vp-select',null,()=>preview(item));
    const details=video&&motionLabel(video)+' · '+video.fps+' fps';
    select.setAttribute('aria-label','预览版本 '+(i+1)+' · '+label+(video?' · '+details:''));
    const frame=element(select,'span','vp-frame');
    const thumb=media(frame,item);
    thumb.dataset.src=item.url;
    thumbnails.observe(thumb);
    if(item===original)element(frame,'span','vp-current','当前');
    else if(i===takes.length-1)element(frame,'span','vp-current','最新');
    const info=element(select,'span','vp-info');
    element(info,'strong',null,'V'+String(i+1).padStart(2,'0'));
    element(info,'small',null,label);
    if(video)element(select,'span','vp-motion',details);
    const mark=action(card,'vp-mark','对比',()=>toggle(item));
    mark.setAttribute('aria-label','选择版本 '+(i+1)+' 对比');
    cards.set(item,{select,mark});
  }
  function preview(item){
    if(selected!==item)cards.get(selected).select.setAttribute('aria-pressed','false');
    selected=item;
    if(ranges)ranges.hidden=item.kind!=='video';
    if(seam)seam.hidden=!canJoin?.(item.id);
    if(motion)motion.hidden=item.kind!=='video'||!!item.params?.h3||!Number.isInteger(item.params?.seed)||!Number.isInteger(item.params?.steps);
    cards.get(item).select.setAttribute('aria-pressed','true');
    release(stage);
    stage.replaceChildren();
    media(stage,item,true).src=item.url;
    name.textContent=version(item)+(item.name?' · '+item.name:'');
    name.title=name.textContent;
    const p=item.params||{};
    const video=item.kind==='video'?videoOptions(p):null;
    const frames=video&&videoFrames(video);
    metadata.textContent=[
      (video?.segments?'起始 ':'')+seed(item),
      video&&(video.segments||1)+' 段',video&&frames+' 帧',video&&video.fps+' fps',
      video&&Number((frames/video.fps).toFixed(2))+' 秒',
      p.steps!=null&&p.steps+' 步',video?videoSize(video).join(' × '):p.width&&p.height&&p.width+' × '+p.height,
      p.strength!=null&&'强度 '+p.strength,
      video&&motionLabel(video),
      video?.end_image&&(video.end_image_crop?'尾帧取景 '+Math.round(100*video.end_image_crop.zoom)+'%':'指定尾帧'),
      video&&(video.h3&&!p.url?'文生视频':video.image_crop?'自定取景 '+Math.round(100*video.image_crop.zoom)+'%':
        video.image_fit==='contain'?'完整画面':'居中裁剪')
    ].filter(Boolean).join('  ·  ');
    if(video?.segments&&Number.isInteger(p.seed)){
      const seeds=Array.from({length:video.segments},(_,i)=>(p.seed+i)%2147483648);
      prompt.setAttribute('aria-label',video.h3?'提示词与各段种子':'各段种子');
      prompt.textContent=(video.h3?p.prompt+'\n':'')+'各段种子 '+seeds.join(' → ');
    }else{
      prompt.setAttribute('aria-label','提示词');
      prompt.textContent=p.prompt||(video?'图生视频 · 无提示词':'未记录提示词');
    }
    prompt.scrollTop=0;
  }
  function toggle(item){
    const index=pair.indexOf(item);
    if(index>=0)pair.splice(index,1);
    else if(pair.length===2){status.textContent='先取消 A 或 B，再选择其他版本';return;}
    else if(pair.length&&pair[0].kind!==item.kind){status.textContent='请选择相同类型的版本';return;}
    else if(pair.length&&pair[0].url===item.url){status.textContent='这两版引用了同一份素材';return;}
    else pair.push(item);
    updatePair();
  }
  function updatePair(){
    for(const [item,{mark}] of cards){
      const index=pair.indexOf(item);
      mark.setAttribute('aria-pressed',index!==-1);
      mark.textContent=index===0?'A':index===1?'B':'对比';
      mark.title=index===-1?'加入对比':'取消选择 '+mark.textContent;
    }
    status.textContent=pair.length?pair.map((item,i)=>(i?'B · ':'A · ')+version(item)).join('　'):'选择两版进行对比';
    compare.disabled=pair.length!==2;
    compare.textContent='对比 '+pair.length+' / 2';
  }
  function submit(fn,id){
    if(!dialog.open)return;
    dialog.close();
    try{Promise.resolve(fn(id)).catch(error=>notify(error.message));}
    catch(error){notify(error.message);}
  }
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(!e.target.matches('.vp-select'))return;
    const offset={ArrowLeft:1,ArrowRight:-1,Home:takes.length,End:-takes.length}[e.key];
    if(!offset)return;
    e.preventDefault();
    const next=takes[Math.min(takes.length-1,Math.max(0,takes.indexOf(selected)+offset))];
    if(next!==selected)preview(next);
    cards.get(next).select.focus();
  };
  dialog.onclose=()=>{
    thumbnails.disconnect();
    release(dialog);
    dialog.remove();
    if(previous?.isConnected)previous.focus({preventScroll:true});
  };
  dialog.showModal();
  preview(original);
  updatePair();
  const focus=cards.get(original).select;
  focus.focus({preventScroll:true});
  focus.scrollIntoView({block:'nearest'});
  return dialog;
}
