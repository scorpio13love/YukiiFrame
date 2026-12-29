// Temporary staging area. Canvas nodes and timeline edits stay with the caller.
window.YukiiRoughcut=(()=>{
  'use strict';
  const kinds={image:'图片',video:'视频',audio:'音频'};
  const names=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
  const paths={
    audio:'M3 10v4 M7 6v12 M12 3v18 M17 7v10 M21 10v4',
    up:'M5 15l7-7 7 7',down:'M5 9l7 7 7-7',
    remove:'M5 12h14',close:'M6 6l12 12M6 18L18 6',
    sort:'M4 6h10M4 12h7M4 18h4M17 5v14m-4-4 4 4 4-4',
    reset:'M4 10a8 8 0 1 1 1 7M4 4v6h6'
  };
  function add(parent,tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className='rc-'+cls;
    if(text!=null)el.textContent=text;
    parent.append(el);
    return el;
  }
  function icon(parent,key){
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    path.setAttribute('d',paths[key]);
    svg.append(path);
    parent.append(svg);
  }
  function button(parent,cls,label,click,symbol=false){
    const el=add(parent,'button',cls);
    el.type='button';
    if(paths[cls])icon(el,cls);
    if(symbol){
      el.title=label;
      el.setAttribute('aria-label',label);
    }else el.append(label);
    el.onclick=click;
    return el;
  }
  function release(media){
    if(!media?.hasAttribute('src'))return;
    media.onerror=null;
    media.removeAttribute('src');
    if(media.tagName==='VIDEO'){media.pause();media.load();}
  }

  let current;
  function open({items,submit,getMedia,groupName,saveOrder,
    captionContext={offset:0,captions:[],hidden:false},extraCues=null}){
    current?.();
    const previous=document.activeElement;
    let closed=false,request=null,drag=null,raf=0;
    const dialog=add(document.body,'dialog');
    dialog.id='roughcut';
    dialog.setAttribute('aria-labelledby','rc-title');
    const header=add(dialog,'header','head');
    const title=add(header,'h2','',groupName?'粗剪 · '+groupName:'快速粗剪');
    if(groupName)title.title=title.textContent;
    title.id='rc-title';
    title.tabIndex=-1;
    const count=add(header,'span','count');
    count.setAttribute('role','status');
    button(header,'close','关闭快速粗剪',close,true);
    const body=add(dialog,'div','body');
    const toolbar=add(body,'div','toolbar');
    add(toolbar,'span','help','拖动画面或音频调整顺序');
    const sort=button(toolbar,'sort','按名称排序',()=>{
      order.sort((a,b)=>names.compare(a.name,b.name));
      render();
    });
    const reset=button(toolbar,'reset','恢复原序',()=>{
      order=original.slice();
      render();
    });
    reset.title='恢复最初的顺序，包括已从列表移除的素材';
    const persist=saveOrder&&button(toolbar,'save-order','保存组内顺序',()=>{
      if(request||closed||persist.disabled)return;
      stopDrag();
      try{
        saveOrder(order.map(entry=>entry.item));
        original=order.slice();
        refresh();
        persist.textContent='顺序已保存';
      }catch(err){refresh(err.message);}
    });
    const list=add(body,'ol','list');
    list.setAttribute('aria-label','粗剪顺序');
    const empty=add(body,'div','empty','列表已清空，可恢复原序或只留画布。');
    const controls=add(body,'div','options');
    const cues=add(controls,'section','cues');
    cues.setAttribute('aria-label','字幕配时');
    const cueBar=add(cues,'div','cue-bar');
    const cueToggle=add(cueBar,'label','cue-toggle');
    cueToggle.title='根据字幕逐张配时，暂不使用转场、统一图片时长或音频配时';
    const cueFit=add(cueToggle,'input','cue-fit');
    cueFit.type='checkbox';
    cueFit.setAttribute('aria-describedby','rc-cue-note');
    cueToggle.append('按字幕配图');
    const motionToggle=add(cueBar,'label','cue-toggle');
    motionToggle.title='按所选字幕调整图片时长或视频速度，可叠加转场';
    const motionFit=add(motionToggle,'input','motion-fit');
    motionFit.type='checkbox';
    motionFit.setAttribute('aria-describedby','rc-cue-note');
    motionToggle.append('按字幕配镜');
    const cueCount=add(cueBar,'span','cue-count');
    const removeSrt=button(cueBar,'remove-srt','移除 SRT',()=>{
      if(request||closed)return;
      extraCues=null;
      cueFit.checked=motionFit.checked=false;
      motionFirst.replaceChildren();
      refresh();
      (cues.hidden?title:cueFit.disabled?motionFit:cueFit).focus({preventScroll:true});
    });
    removeSrt.title='本次不加入 SRT，时间线上已有的字幕不变';
    const motionBar=add(cues,'div','motion-bar');
    const motionFirst=add(add(motionBar,'label','motion-select','起始字幕'),'select','motion-first');
    const motionRange=add(motionBar,'span','motion-range');
    const retry=button(motionBar,'motion-retry','重试读取',()=>{
      for(const {item,media} of order){
        if(item.kind!=='video'||!failed.has(item.url)||!media.hidden)continue;
        media.parentNode.querySelector('small')?.remove();
        media.hidden=false;
        thumbnails.observe(media);
      }
      failed.clear();
      refresh();
    });
    const cueNote=add(cues,'div','cue-note');
    cueNote.id='rc-cue-note';
    cueNote.setAttribute('role','status');
    const settings=add(controls,'div','settings');
    const still=add(settings,'label','still','每张图片时长');
    const duration=add(still,'input','duration');
    Object.assign(duration,{type:'number',min:'.05',max:'600',step:'any',value:'3',required:true});
    duration.setAttribute('aria-label','每张图片时长（秒）');
    still.append('秒');
    const framing=add(settings,'label','framing','画面适配');
    const fit=add(framing,'select','fit');
    fit.add(new Option('完整画面','contain'));
    fit.add(new Option('居中裁剪','cover'));
    fit.add(new Option('模糊补边','blur'));
    const join=add(settings,'label','join','镜头转场');
    const effect=add(join,'select','transition');
    effect.title='只在本批相邻画面之间添加转场，缩短成片总时长';
    effect.add(new Option('硬切','cut'));
    for(const [key,name] of Object.entries(window.YukiiTransitions.names))effect.add(new Option(name,key));
    const length=add(settings,'label','overlap','重叠时长');
    const seconds=add(length,'input','seconds');
    Object.assign(seconds,{type:'number',min:'.1',max:'5',step:'any',value:'.5',required:true});
    length.append('秒');
    const match=button(settings,'match','按音频调整图片时长',()=>{
      duration.value=match.dataset.seconds;
      refresh();
    });
    const note=add(body,'div','note');
    const summary=add(note,'div','summary');
    const hint=add(note,'div','hint');
    const previews=new AbortController();
    const footer=add(dialog,'footer','footer');
    const error=add(footer,'div','error');
    error.setAttribute('role','alert');
    button(footer,'cancel','只留画布',close);
    const preview=button(footer,'motion-preview','试播',()=>apply(true));
    const confirm=button(footer,'submit','加入时间线',()=>apply(false));
    const thumbnails=new IntersectionObserver(entries=>{
      for(const {target:media,isIntersecting} of entries){
        if(closed||!list.contains(media))continue;
        if(!isIntersecting){release(media);continue;}
        if(media.hasAttribute('src'))continue;
        media.onerror=()=>{
          thumbnails.unobserve(media);
          release(media);
          media.hidden=true;
          add(media.parentNode,'small','','无法预览');
        };
        media.src=media.dataset.src;
      }
    },{root:list,rootMargin:'90px 0px'});
    function makeRow(item){
      const name=item.name||'未命名'+kinds[item.kind];
      const row=add(list,'li','item');
      row.dataset.node=item.originNodeId;
      row.dataset.kind=item.kind;
      const handle=add(row,'span','drag');
      handle.title='拖动排序';
      const number=add(row,'span','index');
      const thumb=add(row,'div','thumb');
      let media;
      if(item.kind==='audio')icon(thumb,'audio');
      else{
        media=add(thumb,item.kind==='video'?'video':'img');
        media.draggable=false;
        media.setAttribute('aria-hidden','true');
        if(item.kind==='video'){
          Object.assign(media,{preload:'metadata',muted:true,playsInline:true});
          media.addEventListener('loadedmetadata',()=>readDuration(item,media),{signal:previews.signal});
        }
        else Object.assign(media,{alt:'',decoding:'async'});
        media.dataset.src=item.url;
      }
      const detail=add(row,'div','detail');
      add(detail,'div','name',name).title=name;
      const meta=add(detail,'small','meta');
      const actions=add(row,'div','actions');
      const cut=item.kind!=='audio'?add(detail,'small','cut'):null;
      const cueText=item.kind!=='audio'?add(detail,'div','cue-text'):null;
      const entry={item,row,media,name,number,meta,cueText,cut};
      entry.up=button(actions,'up','上移',()=>move(entry,order.indexOf(entry)-1),true);
      entry.down=button(actions,'down','下移',()=>move(entry,order.indexOf(entry)+1),true);
      entry.remove=button(actions,'remove','从列表移除',()=>{
        const i=order.indexOf(entry);
        if(i<0||request)return;
        order.splice(i,1);
        if(media){thumbnails.unobserve(media);release(media);}
        row.remove();
        render();
        (order[Math.min(i,order.length-1)]?.remove||reset).focus();
      },true);
      return entry;
    }
    // Index by occurrence: different canvas nodes may refer to the same asset.
    let original=items.map(makeRow);
    let order=original.slice();
    const probes=new Map(),failed=new Set();
    let metadataFrame=0;
    function readDuration(item,media){
      if(closed||media.getAttribute('src')!==item.url||!Number.isFinite(media.duration)||media.duration<=0)return;
      const duration=Math.round(media.duration*1e6)/1e6;
      let changed=false;
      for(const entry of original){
        if(entry.item.kind===item.kind&&entry.item.url===item.url&&!entry.seconds){
          entry.seconds=duration;
          changed=true;
        }
      }
      if(!changed)return;
      if(item.kind==='video'){
        failed.delete(item.url);
        probes.get(item.url)?.();
      }
      if(!metadataFrame)metadataFrame=requestAnimationFrame(()=>{
        metadataFrame=0;
        if(closed||request)return;
        if(motionFit.checked&&!cuePlan?.shots)refresh();
        else timing();
      });
    }
    // Reuse metadata already requested by the canvas. The actual timeline
    // still probes every item at commit, even when a preview was unavailable.
    for(const entry of original){
      if(entry.item.kind==='image')continue;
      const media=getMedia?.(entry.item);
      if(!media)continue;
      readDuration(entry.item,media);
      if(!entry.seconds)media.addEventListener('loadedmetadata',()=>readDuration(entry.item,media),
        {once:true,signal:previews.signal});
    }
    // Off-screen videos never need a decoded thumbnail. Probe metadata on
    // demand, with at most two extra elements regardless of batch size.
    function probe(item){
      const {url}=item;
      const media=document.createElement('video');
      media.preload='metadata';
      media.muted=true;
      const timer=setTimeout(fail,12000);
      function cancel(){
        clearTimeout(timer);
        probes.delete(url);
        media.onloadedmetadata=null;
        release(media);
      }
      function fail(){
        if(closed||probes.get(url)!==cancel)return;
        cancel();
        failed.add(url);
        refresh();
      }
      probes.set(url,cancel);
      media.onerror=fail;
      media.onloadedmetadata=()=>{
        if(probes.get(url)!==cancel)return;
        readDuration(item,media);
        if(probes.has(url))fail();
      };
      media.src=url;
    }
    function syncProbes(enabled){
      const missing=new Map();
      if(enabled){
        for(const {item,seconds} of order){
          if(item.kind==='video'&&!seconds)missing.set(item.url,item);
        }
      }
      for(const [url,stop] of probes)if(!missing.has(url))stop();
      for(const [url,item] of missing){
        if(probes.size>=2)break;
        if(!probes.has(url)&&!failed.has(url))probe(item);
      }
      retry.hidden=![...missing.keys()].some(url=>failed.has(url));
      retry.disabled=!!request;
    }
    const format=n=>Math.round(n*1000)/1000+' 秒';
    let cuePlan=null;
    const transition=()=>length.hidden?null:{type:effect.value,duration:Math.round(seconds.valueAsNumber*1e6)/1e6};
    function updateCues(busy,visual){
      cues.hidden=!extraCues&&!captionContext.captions?.length;
      motionBar.hidden=!motionFit.checked;
      if(cues.hidden){
        syncProbes(false);
        cuePlan=null;
        return '';
      }
      cuePlan=window.YukiiCuePlan.plan(order.map(entry=>entry.item),captionContext,extraCues);
      const {cues:available,durations,reason,error}=cuePlan;
      const invalid=error||(!durations&&(reason||'图片与字幕无法一一对应。'));
      cueFit.disabled=busy||(!cueFit.checked&&!!invalid);
      motionFit.disabled=busy||(!visual&&!motionFit.checked);
      motionFirst.disabled=busy||!available.length;
      removeSrt.hidden=!extraCues;
      removeSrt.disabled=busy;
      const end=available.at(-1)?.end;
      cueCount.textContent=end?'本批 '+available.length+' 条字幕 · 末句至 '+format(end):
        extraCues?'SRT · '+extraCues.length+' 条字幕':'已有 '+captionContext.captions.length+' 条字幕 · 本批 0 条';
      const notes=[];
      if(extraCues)notes.push(error?'移除 SRT 可单独加入素材。':'SRT 全部字幕将随素材入轨。');
      if(captionContext.hidden)notes.push('字幕轨已隐藏，入轨后仍隐藏。');
      let problem=error||(cueFit.checked&&invalid)||'';
      if(motionFit.checked){
        if(motionFirst.length!==available.length){
          const value=+motionFirst.value;
          motionFirst.replaceChildren(...available.map((c,i)=>new Option('第 '+(i+1)+' 句 · '+c.text.replace(/\s+/g,' '),i)));
          if(value<available.length)motionFirst.value=value;
        }
        const first=+motionFirst.value,enough=first+visual<=available.length;
        motionRange.textContent=!visual?'暂无画面':enough?'第 '+(first+1)+'–'+(first+visual)+' 句 · '+visual+' 个画面':
          '还差 '+(first+visual-available.length)+' 句';
        syncProbes(!error&&enough&&visual<=64);
        cuePlan=window.YukiiCuePlan.match(order.map(({item,seconds})=>({...item,duration:seconds})),
          captionContext,extraCues,{first,transition:transition()});
        problem=cuePlan.error||cuePlan.reason||(!cuePlan.shots?'请检查字幕和镜头。':'');
        if(!error){
          notes.push('首镜从本批开头显示，后续切点或转场中点对齐字幕，末镜至所选末句结束。');
          if(probes.size)notes.push('正在读取视频源时长…');
          if(!retry.hidden)notes.push('有视频无法读取时长，可重试或移除。');
        }
      }else{
        syncProbes(false);
        if(!error)notes.push(invalid?(cueFit.checked?'请调整图片数量或取消「按字幕配图」。':invalid):
          '一图一句，首图从本批开头显示，按字幕起始帧硬切，末图保留至字幕结束。');
        if(!error&&visual&&!cueFit.checked&&available.length)notes.push('配镜可选首句，支持视频变速和转场。');
      }
      const message=notes.join(' ');
      if(cueNote.textContent!==message)cueNote.textContent=message;
      cues.classList.toggle('rc-fitted',(motionFit.checked||cueFit.checked)&&!problem);
      return problem;
    }
    function timing(){
      let images=0,videos=0,audio=0;
      for(const {item,seconds,meta} of order){
        if(item.kind==='image'){images++;continue;}
        // A missing duration must never be counted as zero or used to fit.
        if(item.kind==='video')videos+=seconds??NaN;
        else audio+=seconds??NaN;
        if(item.kind==='audio'||!motionFit.checked)meta.textContent=kinds[item.kind]+(seconds?' · '+format(seconds):' · 原时长');
      }
      const joins=Math.max(0,order.filter(entry=>entry.item.kind!=='audio').length-1);
      const overlap=!cueFit.checked&&joins&&effect.value!=='cut'?joins*seconds.valueAsNumber:0;
      const visual=motionFit.checked?(cuePlan.shots?cuePlan.total:undefined):
        cueFit.checked?cuePlan.durations?.reduce((sum,n)=>sum+n,0):
        videos+(images?images*duration.valueAsNumber:0)-overlap;
      const tracks=[];
      if(videos!==0||images)tracks.push((motionFit.checked?'本批净时长 ':'本批画面 ')+(Number.isFinite(visual)?format(visual):'待确认'));
      if(overlap>0&&(!motionFit.checked||cuePlan.shots))tracks.push('已扣除转场 '+format(overlap));
      if(audio!==0)tracks.push('音频 '+(Number.isFinite(audio)?format(audio):'待确认'));
      if(visual>0&&audio>0){
        const delta=Math.round((visual-audio)*1000)/1000;
        tracks.push(delta===0?'时长一致':(delta>0?'画面':'音频')+'长 '+format(Math.abs(delta)));
      }
      summary.textContent=tracks.join(' · ');
      hint.textContent=motionFit.checked&&videos!==0?'视频保留原片范围，原声随画面变速，独立音轨不变速。':
        audio===0?'仅在本地预览，不会上传素材或触发生成。':
        images||videos!==0?'音频从本批画面起点依次铺入独立轨道，超出成片的部分不会导出。':
        '音频从播放头依次铺入独立轨道，播放头在片尾时从零开始。';
      const target=images?Math.round((audio+overlap-videos)*1e6/images)/1e6:0;
      match.hidden=motionFit.checked||cueFit.checked||!(audio>0&&target>=.05&&target<=600&&audio<=600);
      match.disabled=!!request||match.hidden||Math.abs(duration.valueAsNumber-target)<.0000005;
      match.dataset.seconds=String(target);
      match.title=match.hidden?'':'保留视频原长，每张图片设为 '+format(target);
    }
    function move(entry,to){
      const from=order.indexOf(entry);
      if(request||from===to||from<0||to<0||to>=order.length)return;
      order.splice(from,1);
      order.splice(to,0,entry);
      render();
      const control=from<to?entry.down:entry.up;
      (control.disabled?(from<to?entry.up:entry.down):control).focus({preventScroll:true});
      entry.row.scrollIntoView({block:'nearest'});
    }
    function render(){
      order.forEach(({row,media},i)=>{
        if(list.children[i]!==row)list.insertBefore(row,list.children[i]||null);
        if(media&&!media.hidden)thumbnails.observe(media);
      });
      list.hidden=!order.length;
      empty.hidden=!!order.length;
      refresh();
    }
    function refresh(message=''){
      const busy=!!request;
      const motion=motionFit.checked,fitting=cueFit.checked||motion;
      const audio=order.filter(entry=>entry.item.kind==='audio').length;
      const visual=order.length-audio;
      join.hidden=cueFit.checked||visual<2;
      effect.disabled=busy||join.hidden;
      length.hidden=join.hidden||effect.value==='cut';
      seconds.disabled=busy||length.hidden;
      const cueError=updateCues(busy,visual);
      let images=0,index=0;
      order.forEach((entry,i)=>{
        const kind=entry.item.kind;
        if(kind==='image')images++;
        entry.number.textContent=String(i+1).padStart(2,'0');
        if(kind!=='audio'){
          const k=(motion?+motionFirst.value:0)+index;
          const cue=fitting&&(motion||!cueError)?cuePlan.cues[k]:null;
          const shot=motion&&cuePlan.shots?.[index];
          entry.cueText.hidden=!cue;
          entry.cueText.title=entry.cueText.textContent=cue?.text||'';
          entry.cut.hidden=!shot;
          entry.cut.textContent=shot?((index&&!length.hidden?'转场中点':'切点')+'第 '+(shot.cutFrame+1)+
            ' 帧 · 画面第 '+(shot.firstFrame+1)+'–'+shot.endFrame+' 帧'):'';
          if(motion){
            const unknown=kind==='video'&&!entry.seconds;
            const detail=shot?format(shot.duration):unknown?(failed.has(entry.item.url)?'无法读取时长':'源时长待确认'):'等待匹配';
            entry.meta.textContent=(cue?'第 '+(k+1)+' 句':'缺少字幕')+' · '+detail;
            if(shot&&kind==='video'){
              const speed=add(entry.meta,'span','speed',Number(shot.speed.toFixed(6))+'×');
              speed.title='原片 '+format(entry.seconds);
            }
          }else if(kind==='image'){
            entry.meta.textContent=cueFit.checked?(cue?'第 '+(k+1)+' 句 · '+format(cuePlan.durations[index]):'等待匹配'):
              kinds[kind]+(duration.validity.valid?' · '+duration.valueAsNumber+' 秒':'');
          }
          index++;
        }
        entry.up.disabled=busy||!i;
        entry.down.disabled=busy||i===order.length-1;
        entry.remove.disabled=busy;
      });
      timing();
      count.textContent=visual+' 个画面 · '+audio+' 段音频';
      still.hidden=fitting;
      duration.disabled=busy||!images||fitting;
      fit.disabled=busy||!visual;
      sort.disabled=busy||order.length<2;
      reset.disabled=busy||(order.length===original.length&&order.every((row,i)=>row===original[i]));
      if(persist){
        const incomplete=order.length!==original.length;
        persist.disabled=busy||incomplete||reset.disabled;
        if(!reset.disabled)persist.textContent='保存组内顺序';
        persist.title=incomplete?'请先恢复移除的镜头再保存排序':'只保存镜头组的顺序，保留画布位置和已有剪辑';
      }
      const badTime=!fitting&&images&&!duration.validity.valid;
      duration.setAttribute('aria-invalid',String(!!badTime));
      const problem=cueError||(visual>64||audio>16?'每批最多 64 个画面和 16 段音频，请移除多余素材。':
        !length.hidden&&!seconds.validity.valid?'重叠时长应为 0.1 至 5 秒。':
        badTime?'每张图片时长应为 0.05 至 600 秒。':'');
      error.textContent=problem||message;
      preview.hidden=!motion;
      preview.disabled=confirm.disabled=busy||!!problem||!order.length;
      confirm.textContent=busy?'正在检查…':'加入时间线';
      dialog.setAttribute('aria-busy',String(busy));
    }
    cueFit.onchange=()=>{if(cueFit.checked)motionFit.checked=false;refresh();};
    motionFit.onchange=()=>{if(motionFit.checked)cueFit.checked=false;refresh();};
    motionFirst.onchange=duration.oninput=fit.onchange=effect.onchange=seconds.oninput=()=>refresh();
    async function apply(watch){
      if(closed||request||confirm.disabled)return;
      stopDrag();
      const options={extraCues,fitCues:cueFit.checked,imageDuration:duration.disabled?3:duration.valueAsNumber,
        fit:fit.disabled?'contain':fit.value};
      if(!length.hidden)options.transition=transition();
      if(motionFit.checked)Object.assign(options,{motionFit:true,motionFirst:+motionFirst.value,motionShots:cuePlan.shots});
      if(watch)options.preview=true;
      request=new AbortController();
      refresh();
      let accepted=false,message=watch?'':'预检失败，请调整素材或设置后重试。';
      try{accepted=await submit(order.map(entry=>entry.item),{...options,signal:request.signal});}
      catch(err){message=err?.message||(watch?'试播失败，请检查素材。':message);}
      if(closed)return;
      request=null;
      if(!watch&&accepted===true)return close();
      refresh(message);
      if(!watch)confirm.focus({preventScroll:true});
    }

    function markDrop(){
      raf=0;
      if(!drag?.moving)return;
      const bounds=list.getBoundingClientRect();
      const dy=drag.y<bounds.top+20?-8:drag.y>bounds.bottom-20?8:0;
      if(dy){
        const before=list.scrollTop;
        list.scrollTop+=dy;
        if(list.scrollTop!==before)raf=requestAnimationFrame(markDrop);
      }
      const pos=order.findIndex(entry=>entry.row.getBoundingClientRect().bottom>drag.y);
      const to=pos<0?order.length-1:pos;
      if(drag.to===to)return;
      order[drag.to]?.row.classList.remove('rc-before','rc-after');
      drag.to=to;
      if(to!==drag.from)order[to].row.classList.add(to<drag.from?'rc-before':'rc-after');
    }
    function stopDrag(){
      cancelAnimationFrame(raf);
      raf=0;
      if(!drag)return;
      const {from,to,pointer}=drag;
      drag=null;
      order[from]?.row.classList.remove('rc-moving');
      order[to]?.row.classList.remove('rc-before','rc-after');
      if(list.hasPointerCapture(pointer))list.releasePointerCapture(pointer);
    }
    list.onpointerdown=e=>{
      if(request||drag||e.button!==0||e.target.closest('button')||
         (e.pointerType==='touch'&&!e.target.closest('.rc-drag')))return;
      const row=e.target.closest('.rc-item');
      if(!row)return;
      const from=order.findIndex(entry=>entry.row===row);
      list.setPointerCapture(e.pointerId);
      drag={from,to:from,pointer:e.pointerId,y:e.clientY};
    };
    list.onpointermove=e=>{
      if(!drag||e.pointerId!==drag.pointer)return;
      if(!drag.moving&&Math.abs(e.clientY-drag.y)<4)return;
      drag.moving=true;
      order[drag.from].row.classList.add('rc-moving');
      drag.y=e.clientY;
      if(!raf)markDrop();
    };
    list.onpointerup=e=>{
      if(!drag||e.pointerId!==drag.pointer)return;
      const {from,to,moving}=drag;
      stopDrag();
      if(moving)move(order[from],to);
    };
    list.onlostpointercapture=list.onpointercancel=stopDrag;
    function close(){
      if(closed)return;
      closed=true;
      current=null;
      request?.abort();
      previews.abort();
      cancelAnimationFrame(metadataFrame);
      for(const stop of probes.values())stop();
      stopDrag();
      thumbnails.disconnect();
      for(const entry of original)release(entry.media);
      if(dialog.open)dialog.close();
      dialog.remove();
      if(previous?.isConnected)previous.focus({preventScroll:true});
    }
    dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.onclose=close;
    current=close;
    render();
    dialog.showModal();
    title.focus({preventScroll:true});
    return close;
  }
  return {open};
})();
