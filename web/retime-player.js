// Review both timeline snapshots with the same compositor and audio clock.
globalThis.YukiiRetimePlayer=(()=>{
  'use strict';
  function open({host,screen,original,edit,first,last,transport,cancel,rough=false}){
    const dialog=document.createElement('dialog');
    dialog.id='retimePlayer';
    dialog.ariaLabel='字幕校时试播';
    dialog.innerHTML=`
      <div class="rp-heading">
        <strong>校时试播</strong>
        <div class="rp-versions" role="group" aria-label="同帧对照">
          <button class="rp-before">校时前</button><button class="rp-after">校时后</button>
        </div>
        <button class="rp-close">返回调整</button>
      </div>
      <div class="rp-monitor"></div>
      <div class="rp-tools">
        <div class="rp-status">
          <select class="rp-jump" aria-label="跳到字幕首帧"></select>
          <span class="rp-label"></span><output class="rp-index" aria-live="off"></output>
        </div>
        <div class="rp-strip" aria-hidden="true"></div>
        <input type="range" aria-label="试播帧" class="rp-scrub" min="0" step="1">
        <div class="rp-actions">
          <button class="rp-prev" title="←">上一帧</button>
          <button class="rp-play" title="空格"></button>
          <button class="rp-next" title="→">下一帧</button>
          <span class="rp-help">左右键逐帧 · 空格播放 · Esc 返回</span>
        </div>
        <div role="alert" class="rp-warning"></div>
      </div>`;
    const find=name=>dialog.querySelector('.rp-'+name);
    if(rough){
      dialog.ariaLabel='配镜试播';
      dialog.querySelector('strong').textContent='配镜试播 · 尚未入轨';
      find('versions').hidden=true;
      find('close').textContent='返回粗剪';
    }
    const before=find('before'),after=find('after'),scrub=find('scrub'),jump=find('jump');
    const strip=find('strip'),label=find('label'),warning=find('warning'),counter=find('index');
    const prev=find('prev'),next=find('next'),play=find('play');
    const previous=document.activeElement;
    const fps=edit.fps,toFrame=t=>globalThis.YukiiCaptions.frameAt(t,fps);
    let active,frames,shown,rolling;
    function select(snapshot){
      active=snapshot;
      before.ariaPressed=String(snapshot===original);
      after.ariaPressed=String(snapshot===edit);
      frames=globalThis.YukiiTransitions.measure(snapshot.clips,fps).frames;
      scrub.max=frames-1;
      jump.replaceChildren(new Option('跳到字幕…',''));
      jump.options[0].disabled=true;
      strip.replaceChildren();
      snapshot.captions.forEach((cue,i)=>{
        const start=toFrame(cue.start),end=Math.min(frames,toFrame(cue.end));
        const inside=i>=first&&i<=last;
        if(inside){
          const caption=new Option((i+1)+' · '+cue.text.replace(/\s+/g,' '),start);
          caption.disabled=start>=end;
          jump.add(caption);
        }
        if(start>=end)return;
        const band=document.createElement('i');
        band.classList.toggle('selected',inside);
        band.style.left=(100*start/frames)+'%';
        band.style.width=(100*(end-start)/frames)+'%';
        strip.append(band);
      });
      jump.value='';
      warning.textContent='';
    }
    function frame(index,playing,changed){
      const snapshot=changed?edit:original;
      if(snapshot===active&&index===shown&&playing===rolling)return;
      if(snapshot!==active)select(snapshot);
      rolling=playing;
      shown=index;
      const cue=active.captions.findIndex(c=>index>=toFrame(c.start)&&index<toFrame(c.end));
      label.textContent=active.captionsHidden?'字幕轨已隐藏':cue<0?'字幕间隔':(cue+1)+' · '+active.captions[cue].text;
      label.title=label.textContent;
      counter.textContent=(index+1)+' / '+frames+' 帧';
      scrub.value=index;
      scrub.ariaValueText='第 '+(index+1)+' 帧';
      prev.disabled=index===0;
      next.disabled=index===frames-1;
      play.textContent=playing?'暂停':next.disabled?'重播':'播放';
    }
    function step(action,value){
      warning.textContent='';
      transport(action,value);
    }
    before.onclick=()=>step('version',false);
    after.onclick=()=>step('version',true);
    scrub.oninput=()=>step('seek',scrub.valueAsNumber);
    jump.onchange=()=>{step('seek',Number(jump.value));jump.value='';};
    play.onclick=()=>step('play');
    prev.onclick=()=>step('prev');
    next.onclick=()=>step('next');
    find('close').onclick=cancel;
    dialog.oncancel=e=>{e.preventDefault();cancel();};
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.target===jump)return;
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        e.preventDefault();step(e.key==='ArrowLeft'?'prev':'next');
      }else if(e.key===' '&&!e.target.closest('button')){
        e.preventDefault();if(!e.repeat)step('play');
      }
    };
    dialog.onkeyup=e=>e.stopPropagation();
    find('monitor').append(screen);
    host.append(dialog);
    try{dialog.showModal();}catch(e){dialog.remove();throw e;}
    screen.focus({preventScroll:true});
    return {frame,error(message){
      warning.textContent=message;
      rolling=false;
      play.textContent='播放';
    },close(){
      dialog.close();
      dialog.remove();
      if(previous?.isConnected)previous.focus({preventScroll:true});
    }};
  }
  return {open};
})();
