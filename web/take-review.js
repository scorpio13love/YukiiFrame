// The timeline owns playback, validation and the real preview screen. This
// dialog holds only the user's tentative take, scope and comparison mode.
globalThis.YukiiTakeReview=(()=>{
  'use strict';
  const paths={
    prev:'M5 5v14M18 5L9 12l9 7Z',next:'M19 5v14M6 5l9 7-9 7Z',
    play:'M6 4l13 8-13 8Z',pause:'M8 5v14M16 5v14',
    loop:'M4 11V8a3 3 0 0 1 3-3h13m-3-3 3 3-3 3m3 5v3a3 3 0 0 1-3 3H4m3-3-3 3 3 3',
    compare:'M12 3v18M9 5H4v14h5m6 0h5V5h-5'
  };
  function el(parent,tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  function write(node,text){
    if(node.textContent!==text)node.textContent=text;
  }
  function icon(button,name){
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg');
    const path=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    path.setAttribute('d',paths[name]);
    svg.append(path);
    button.prepend(svg);
    return path;
  }
  function button(parent,cls,label,fn){
    const b=el(parent,'button','tk-'+cls,label);
    b.type='button';
    b.onclick=fn;
    return b;
  }
  const version=i=>'V'+String(i+1).padStart(2,'0');
  function metadata(item){
    const p=item.params;
    if(!p)return item.name||'未记录参数';
    if(p.h3)return [p.turbo?'H3 Turbo':'H3',(1+((p.frames??22)-1)*(p.segments??1))+' 帧','24 fps',p.steps+' 步'].join(' · ');
    if(item.kind==='video')return [p.motion_bucket_id!=null&&'运动 '+p.motion_bucket_id,
      p.noise_aug_strength!=null&&'扰动 '+p.noise_aug_strength,p.fps!=null&&p.fps+' fps']
      .filter(Boolean).join(' · ')||item.name||'未记录参数';
    return [p.width&&p.height&&p.width+' × '+p.height,p.steps&&p.steps+' 步',
      p.strength!=null&&'强度 '+p.strength].filter(Boolean).join(' · ')||item.name||'图片';
  }

  // Limit the number of decoders even when a long history is scrolled from
  // one end to the other. Only the gallery owns these thumbnail elements.
  function thumbnail(box,item,onDuration){
    const video=item.kind==='video';
    const media=el(box,video?'video':'img');
    if(video){
      media.preload='metadata';
      media.playsInline=media.muted=true;
      media.tabIndex=-1;
      // Takes can share the same conditioning frame. Seek once, without
      // playing, to make the motion and the length of each take visible.
      media.onloadedmetadata=()=>{
        const seconds=media.duration;
        if(media.parentNode!==box||!Number.isFinite(seconds)||seconds<=0)return;
        media.onloadedmetadata=null;
        el(box,'span','tk-duration',Number(seconds.toFixed(2))+' 秒');
        onDuration(seconds);
        if(item.params?.segments>1)el(box,'span','tk-segments',item.params.segments+' 段');
        try{media.currentTime=seconds*2/3;}catch{/* Leave unseekable media on the first frame. */}
      };
    }else{
      media.alt='';
      media.draggable=false;
      media.decoding='async';
    }
    media.onerror=()=>{
      if(media.parentNode!==box)return;
      onDuration(null);
      release(box);
      box.textContent='无法预览';
    };
    media.src=item.url;
  }
  function release(box){
    const media=box.firstElementChild;
    if(!media)return;
    media.onerror=media.onloadedmetadata=null;
    box.replaceChildren();
    media.pause?.();
    media.removeAttribute('src');
    media.load?.();
  }

  const seconds=t=>Number(t.toFixed(3))+' 秒';
  function open({host,items,original,current,selected=original,count,clip,clips,rate,slot,sourceEnd,
    choose,transport,apply,cancel}){
    const previous=document.activeElement;
    const events=new AbortController();
    const video=clip.kind==='video';
    // Check the exact source out-points of the affected cuts, not the sum
    // of their playback durations. The timeline still validates on preview.
    const required=c=>Math.max(.05,sourceEnd(c.start==null?{...c,start:0}:c));
    const minLength=video?required(clip):0;
    const batchLength=video?window.YukiiTakePlan.targets(clips,clip,true)
      .reduce((max,c)=>Math.max(max,required(c)),minLength):0;
    const dialog=el(host,'dialog');
    dialog.id='takeReview';
    dialog.setAttribute('aria-labelledby','tk-title');
    const header=el(dialog,'header','tk-header');
    el(header,'strong',null,'时间线选片').id='tk-title';
    const speed=video&&clip.speed&&clip.speed!==1?' · '+clip.speed+'×':'';
    el(header,'span','tk-count','片段 '+(slot+1)+' · '+seconds(clip.duration)+speed);
    el(header,'span','tk-keys','↑ ↓ 选版　　← → 逐帧　　空格 播放　　按住 A 对照原片');
    button(header,'close','×',()=>cancel()).ariaLabel='关闭选片';

    const body=el(dialog,'div','tk-body');
    const preview=el(body,'div','tk-preview');
    const bar=el(preview,'div','tk-view');
    const viewing=el(bar,'span','tk-viewing');
    const title=el(bar,'strong','tk-name');
    const compare=button(bar,'original','',e=>{
      if(e.detail&&skipClick)return;
      change(index,all,!originalOnly);
    });
    compare.title='点击切换原片和候选，长按或按住 A 临时查看原片';
    compare.setAttribute('aria-keyshortcuts','A');
    icon(compare,'compare');
    const compareLabel=el(compare,'span');
    el(compare,'kbd',null,'A');
    const mount=el(preview,'div','tk-mount');
    const controls=el(preview,'div','tk-controls');
    const playback=el(controls,'div','tk-playback');
    function command(name,label,fn=()=>transport(name)){
      const b=button(playback,name,'',fn);
      b.title=b.ariaLabel=label;
      icon(b,name);
      return b;
    }
    const prev=command('prev','上一帧');
    const play=command('play','播放');
    play.setAttribute('aria-pressed','false');
    const next=command('next','下一帧');
    const repeat=command('loop','循环播放',()=>transport('loop',repeat.getAttribute('aria-pressed')!=='true'));
    repeat.append('循环');
    repeat.setAttribute('aria-pressed','true');
    const seek=el(controls,'input','tk-seek');
    seek.type='range';
    seek.step='1';
    seek.setAttribute('aria-label','片段逐帧定位');
    seek.title='← → 逐帧，Shift + ← → 跳转一秒，Home / End 定位首尾';
    seek.oninput=()=>transport('seek',seek.valueAsNumber);
    const position=el(controls,'div','tk-position');
    const frame=el(position,'span','tk-frame');
    const relative=el(position,'span','tk-relative');

    const rail=el(body,'div','tk-rail');
    const caption=el(rail,'div','tk-caption');
    el(caption,'strong',null,items.length+' 个版本');
    const need=el(caption,'span','tk-need');
    const gallery=el(rail,'div','tk-gallery');
    gallery.setAttribute('role','group');
    gallery.setAttribute('aria-label','候选版本，从新到旧');
    const cards=[],lengths=new Map();
    function checkLength(i,duration){
      const status=cards[i].querySelector('.tk-length');
      if(!status)return;
      if(duration===null){
        lengths.delete(i);
        status.textContent='';
        return;
      }
      const available=Math.round(duration*1e6)/1e6;
      lengths.set(i,available);
      const missing=(all?batchLength:minLength)-available;
      status.classList.toggle('tk-short',missing>0);
      write(status,missing<=0?'时长足够':missing<.001?'时长不足':'短 '+seconds(missing));
    }
    function describeScope(){
      write(need,video?'源视频至少 '+seconds(all?batchLength:minLength):'图片沿用剪辑时长');
      if(video)need.title='原片入点 '+seconds(clip.start??0)+'，按入点和播放速度计算'+
        (all?'所有同源片段所需的最远出点':'当前片段的出点');
      for(const [i,duration] of lengths)checkLength(i,duration);
    }
    let all=false,originalOnly=false,closed=false;
    const initial=items.findIndex(item=>item.id===selected);
    const source=items.findIndex(item=>item.id===original);
    let index=initial>=0?initial:source>=0?source:items.length-1;
    const observer=new IntersectionObserver(entries=>{
      if(closed)return;
      for(const entry of entries){
        const box=entry.target;
        if(!entry.isIntersecting)release(box);
        else if(!box.hasChildNodes()){
          const i=Number(box.dataset.index);
          thumbnail(box,items[i],duration=>checkLength(i,duration));
        }
      }
    },{root:gallery});
    const fragment=document.createDocumentFragment();
    for(let i=items.length-1;i>=0;i--){
      const item=items[i],p=item.params;
      const card=cards[i]=button(fragment,'card','',()=>change(i,all,false));
      card.dataset.id=item.id;
      card.tabIndex=-1;
      card.setAttribute('aria-pressed','false');
      const box=el(card,'span','tk-thumb');
      box.dataset.index=i;
      box.setAttribute('aria-hidden','true');
      observer.observe(box);
      const details=el(card,'span','tk-info');
      const tags=el(details,'span','tk-tags');
      el(tags,'strong',null,version(i));
      if(item.id===original)el(tags,'span','tk-source','原片');
      if(item.id===current)el(tags,'span','tk-current','画布');
      if(video&&item.id!==original)el(tags,'span','tk-length');
      const label=p?.seed!=null?'Seed '+p.seed:item.name||'未命名版本';
      el(details,'span','tk-seed',label);
      const meta=metadata(item);
      if(meta!==label)el(details,'span','tk-meta',meta);
      card.title=[version(i),item.name,label,meta].filter(Boolean).join(' · ');
    }
    gallery.append(fragment);
    const footer=el(dialog,'footer','tk-footer');
    const scope=el(footer,'div','tk-scope');
    scope.setAttribute('role','group');
    scope.setAttribute('aria-label','替换范围');
    const single=button(scope,'single','仅此片段',()=>change(index,false,false));
    const multiple=button(scope,'all','同步同源 ('+count+')',()=>change(index,true,false));
    multiple.disabled=count<=1;
    multiple.title=count>1?'同时替换 '+count+' 个同源片段':'主画面中没有其他同源片段';
    const note=el(footer,'span','tk-note');
    note.setAttribute('role','status');
    const actions=el(footer,'div','tk-actions');
    button(actions,'cancel','取消',()=>cancel());
    const confirm=button(actions,'apply','应用',()=>apply());
    confirm.disabled=true;
    function describeScreen(busy=false,error=''){
      const isOriginal=busy||originalOnly||index===source;
      const shown=isOriginal?source:index;
      bar.classList.toggle('tk-show-original',isOriginal);
      bar.classList.toggle('tk-invalid',!!error);
      write(viewing,busy?'原片 · 检查中':error?'不可用':isOriginal?'A · 原片':'B · 候选');
      const name=shown<0?'原片':version(shown)+' · '+(items[shown].name||'未命名版本');
      if(title.textContent!==name)title.textContent=title.title=name;
    }
    function describe(){
      const card=cards[index];
      card.setAttribute('aria-pressed','true');
      card.tabIndex=0;
      describeScreen();
      compare.disabled=index===source;
      compare.setAttribute('aria-pressed',String(originalOnly));
      compareLabel.textContent=originalOnly?'返回候选':'对照原片';
      single.setAttribute('aria-pressed',String(!all));
      multiple.setAttribute('aria-pressed',String(all));
    }
    function change(i,group,originalView){
      if(closed||!cards[i])return;
      held=null;
      cards[index].setAttribute('aria-pressed','false');
      cards[index].tabIndex=-1;
      index=i;
      if(all!==group){all=group;describeScope();}
      originalOnly=originalView;
      describe();
      confirm.disabled=true;
      choose(items[index].id,all,originalOnly);
    }
    // A short click latches A. A hold is a temporary peek. Both modes use
    // the live timeline compositor, including trims, speed and transitions.
    let held=null,skipClick=false,downAt;
    function peek(key){
      if(closed||held!==null||originalOnly||confirm.disabled)return false;
      change(index,all,true);
      held=key;
      return true;
    }
    function releasePeek(key,latch=false){
      if(closed||held===null||held!==key)return;
      held=null;
      if(!latch)change(index,all,false);
    }
    compare.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0)return;
      skipClick=peek(e.pointerId);
      if(skipClick){
        downAt=e.timeStamp;
        compare.setPointerCapture(e.pointerId);
      }
    };
    compare.onpointerup=e=>{
      const rect=compare.getBoundingClientRect();
      const inside=e.clientX>=rect.left&&e.clientX<=rect.right&&e.clientY>=rect.top&&e.clientY<=rect.bottom;
      releasePeek(e.pointerId,inside&&e.timeStamp-downAt<250);
    };
    compare.onpointercancel=compare.onlostpointercapture=e=>releasePeek(e.pointerId);
    compare.oncontextmenu=e=>e.preventDefault();
    const {signal}=events;
    window.addEventListener('blur',()=>releasePeek(held),{signal});
    window.addEventListener('keyup',e=>{
      if(e.code==='KeyA')releasePeek('A');
    },{capture:true,signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)releasePeek(held);},{signal});
    function update({first,end,index:at,playing,loop=true,busy,error,canApply}){
      if(closed)return;
      const length=end-first,blocked=!!(busy||error)||length<1;
      describeScreen(busy,error);
      if(playing!==(play.getAttribute('aria-pressed')==='true')){
        play.setAttribute('aria-pressed',String(playing));
        play.title=play.ariaLabel=playing?'暂停':'播放';
        play.querySelector('path').setAttribute('d',paths[playing?'pause':'play']);
      }
      repeat.setAttribute('aria-pressed',String(loop));
      play.disabled=blocked&&!playing;
      prev.disabled=blocked||at<=first;
      next.disabled=blocked||at>=end-1;
      seek.disabled=blocked||length<2;
      if(seek.min!==String(first))seek.min=first;
      if(seek.max!==String(end-1))seek.max=end-1;
      if(seek.valueAsNumber!==at)seek.value=at;
      write(frame,'第 '+(at+1)+' 帧');
      write(relative,'片段 '+(at-first+1)+' / '+length);
      seek.setAttribute('aria-valuetext',frame.textContent+'，'+relative.textContent);
      note.classList.toggle('tk-error',!!error);
      write(note,error||(busy?'正在检查素材…':originalOnly?'对照原片中，已保留候选 '+version(index):
        index===source?'请选择候选版本，长按对照按钮查看原片':
        all?'将替换 '+count+' 个同源片段':'仅更新当前片段'));
      confirm.disabled=blocked||!canApply||originalOnly;
    }
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if(e.defaultPrevented||e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
      if(e.code==='KeyA'){
        e.preventDefault();
        if(!e.repeat)peek('A');
      }else if(e.key==='ArrowUp'||e.key==='ArrowDown'){
        e.preventDefault();
        const i=index+(e.key==='ArrowUp'?1:-1);
        if(!cards[i])return;
        change(i,all,false);
        cards[i].focus({preventScroll:true});
        cards[i].scrollIntoView({block:'nearest',inline:'nearest'});
      }else if(e.key==='Home'||e.key==='End'||e.shiftKey&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
        e.preventDefault();
        if(seek.disabled)return;
        const delta=e.key==='ArrowLeft'?-rate:rate;
        transport('seek',e.key==='Home'?+seek.min:e.key==='End'?+seek.max:seek.valueAsNumber+delta);
      }else if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        e.preventDefault();
        (e.key==='ArrowLeft'?prev:next).click();
      }else if(e.code==='Space'||e.key===' '){
        e.preventDefault();
        if(!e.repeat)play.click();
      }
    };
    dialog.onkeyup=e=>e.stopPropagation();
    dialog.oncancel=e=>{e.preventDefault();cancel();};
    // Rotating a phone can turn the vertical list into a horizontal strip.
    // Keep the same take in sight without overriding ordinary scrolling.
    const resize=new ResizeObserver(()=>{
      if(!closed)cards[index].scrollIntoView({block:'nearest',inline:'nearest'});
    });
    function close(){
      if(closed)return;
      closed=true;
      events.abort();
      observer.disconnect();
      resize.disconnect();
      gallery.querySelectorAll('.tk-thumb').forEach(release);
      dialog.close();
      dialog.remove();
      if(previous?.isConnected)previous.focus({preventScroll:true});
    }
    describeScope();
    describe();
    dialog.showModal();
    resize.observe(gallery);
    cards[index].focus({preventScroll:true});
    return {mount,update,close};
  }
  return {open};
})();
