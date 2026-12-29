// Keep the selection local. Only the timeline can verify and commit a change.
globalThis.YukiiUsageReview=(()=>{
  'use strict';
  const tracks={clips:'画面轨',overlays:'画中画',cutaways:'替换镜头',audio:'音频轨'};
  const kinds={image:'图片',video:'视频',audio:'音频'};
  const seconds=n=>Math.round(n*1e6)/1e6+' 秒';
  function clock(t){
    const ms=Math.round(t*1000);
    return String(Math.floor(ms/60000)).padStart(2,'0')+':'+
      String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
  }
  function el(parent,tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className='ur-'+cls;
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(parent,cls,label,action){
    const b=el(parent,'button',cls,label);
    b.type='button';
    b.onclick=action;
    return b;
  }
  function check(parent,cls){
    const input=el(parent,'input',cls);
    input.type='checkbox';
    return input;
  }
  function nameOf(asset){
    return asset.name||'未命名'+kinds[asset.kind];
  }

  // Compare raw sources on one occurrence's clock. The checkboxes only
  // control what will be written to the timeline, never this transport.
  function compareClips(pair,items,fps,active){
    const tools=el(pair,'div','sync');
    const ref=el(tools,'select','reference');
    ref.ariaLabel='选择对照片段，不改变勾选范围';
    for(const item of items){
      const name=tracks[item.track]+' '+(item.index+1)+' · '+item.speed+'×';
      ref.add(new Option(name,item.key));
    }
    ref.value=active.key;
    const play=button(tools,'play','播放',toggle);
    const slider=el(tools,'input','seek');
    slider.type='range';
    slider.min=0;
    slider.step=1;
    slider.ariaLabel='同步查看原视频和新视频';
    const clockLabel=el(tools,'output','frame');
    let row,frame=0,last=0,playing=false,raf,start;
    function render(index){
      frame=Math.min(last,Math.max(0,index));
      const time=frame/fps+(row.track==='overlays'?Math.max(0,row.first/fps-row.at):0);
      const source=row.start+Math.min(time*row.speed,Math.max(0,row.duration*row.speed-.001));
      slider.value=frame;
      const text=row.end>row.first?'第 '+(row.first+frame+1)+' 帧':'不足一帧';
      if(clockLabel.textContent!==text)clockLabel.textContent=text;
      clockLabel.title=slider.title=text+' · 源位置 '+seconds(source)+' · 静音对照素材';
      slider.setAttribute('aria-valuetext',clockLabel.title);
      for(const video of pair.querySelectorAll('video')){
        if(!video.readyState)continue;
        const outside=source>=video.duration;
        video.parentElement.classList.toggle('ur-over',outside);
        if(outside){video.pause();continue;}
        video.playbackRate=row.speed;
        if(Math.abs(video.currentTime-source)>(playing&&!video.paused ? .08*row.speed : .0001))
          video.currentTime=source;
        if(playing&&video.paused&&!video.ended)video.play().catch(e=>{
          if(playing&&e.name!=='AbortError')stop();
        });
      }
    }
    function stop(){
      cancelAnimationFrame(raf);
      playing=false;
      play.textContent='播放';
      play.ariaLabel='静音播放对照';
      for(const video of pair.querySelectorAll('video'))video.pause();
    }
    function tick(){
      if(!playing)return;
      const next=Math.floor((performance.now()-start)*fps/1000);
      if(next>last)stop();
      if(!playing||next!==frame)render(next);
      if(playing)raf=requestAnimationFrame(tick);
    }
    function toggle(){
      if(playing){stop();render(frame);return;}
      if(frame===last)render(0);
      playing=true;
      play.textContent=play.ariaLabel='暂停';
      start=performance.now()-frame*1000/fps;
      render(frame);
      raf=requestAnimationFrame(tick);
    }
    function reset(){
      stop();
      row=items.find(item=>item.key===ref.value);
      last=Math.max(0,row.end-row.first-1);
      ref.title=row.name+' · '+clock(row.at);
      slider.max=last;
      play.disabled=slider.disabled=!last;
      render(Math.floor(last/2));
    }
    ref.onchange=reset;
    slider.oninput=()=>{stop();render(slider.valueAsNumber);};
    reset();
    return {stop,align(){render(frame);}};
  }

  // Candidates are text only. At most two media elements exist, even for
  // long libraries. Release the previous player before changing its source.
  function player(parent,cls,label,onDuration){
    const card=el(parent,'div',cls);
    const head=el(card,'div','media-head');
    el(head,'strong',null,label);
    const info=el(head,'span');
    const box=el(card,'div','media');
    const name=el(card,'div','name');
    let media;
    function release(){
      box.classList.remove('ur-over');
      if(!media)return;
      media.onplay=media.onerror=media.onloadedmetadata=media.onload=null;
      media.pause?.();
      media.removeAttribute('src');
      media.load?.();
      media.remove();
      media=null;
    }
    function show(asset){
      release();
      name.title=name.textContent=asset?nameOf(asset):'尚未选择';
      info.textContent='';
      box.textContent=asset?'':'从下方选择素材';
      if(!asset)return;
      const image=asset.kind==='image';
      const node=media=el(box,image?'img':asset.kind==='audio'?'audio':'video');
      node.setAttribute('aria-label',label+' · '+name.textContent);
      if(image){
        node.alt=name.textContent;
        node.onload=()=>{info.textContent=node.naturalWidth+' × '+node.naturalHeight;};
      }else{
        node.controls=asset.kind==='audio';
        node.muted=asset.kind==='video';
        node.preload='metadata';
        node.playsInline=true;
        node.onloadedmetadata=()=>{
          if(!Number.isFinite(node.duration))return;
          info.textContent=seconds(node.duration);
          onDuration?.(Math.round(node.duration*1e6)/1e6);
        };
        if(asset.kind==='audio')node.onplay=()=>{
          for(const other of parent.querySelectorAll('audio,video'))if(other!==node)other.pause();
        };
      }
      node.onerror=()=>{
        release();
        info.textContent='';
        box.textContent='无法预览此素材';
      };
      node.src=asset.url;
    }
    return {show,release};
  }

  function open({asset,items,candidates,fps,initial,locate,apply,cancel}){
    const dialog=el(document.body,'dialog');
    dialog.id='usageReview';
    dialog.setAttribute('aria-labelledby','ur-title');
    const timed=asset.kind!=='image';
    let selected=null,busy=false,closed=false;
    const header=el(dialog,'header','header');
    el(header,'strong',null,'时间线用量').id='ur-title';
    el(header,'span','kind',kinds[asset.kind]);
    const assetName=el(header,'span','asset',nameOf(asset));
    assetName.title=assetName.textContent;
    button(header,'close','×',()=>cancel()).ariaLabel='关闭用量';

    const body=el(dialog,'div','body');
    const left=el(body,'section','left');
    const heading=el(left,'div','heading');
    el(heading,'strong',null,'引用片段');
    el(heading,'span','count',items.length+' 处');
    const toggle=el(heading,'label','toggle');
    const all=check(toggle,'all');
    toggle.append('全选');
    const list=el(left,'div','list');
    list.setAttribute('role','group');
    list.setAttribute('aria-label','时间线引用片段');
    list.setAttribute('aria-description','按上下方向键移动，空格勾选，Tab 切换到定位或素材预览');
    const active=items.find(item=>item.key===initial)||items[0];
    let tabRow;
    const rows=items.map(item=>{
      const row=el(list,'div','row');
      row.dataset.key=item.key;
      row.dataset.track=item.track;
      const label=el(row,'label','label');
      const input=check(label,'check');
      input.checked=item===active;
      input.onchange=refresh;
      const details=el(label,'span','details');
      const top=el(details,'span','top');
      const track=tracks[item.track]+' '+(item.index+1);
      el(top,'span','track',track);
      const title=el(top,'span','title',item.name||nameOf(asset));
      title.title=title.textContent;
      const when=el(details,'span','time',clock(item.at)+' · '+seconds(item.duration));
      when.title='时间线起点 · 片段长度';
      if(item.end>item.first)when.title+='，第 '+(item.first+1)+'–'+item.end+' 帧，'+fps+' fps';
      if(timed){
        const parts=['源入点 '+seconds(item.start||0)];
        if(item.speed&&item.speed!==1)parts.push(item.speed+'×');
        parts.push('需 '+seconds(item.required));
        el(details,'span','source',parts.join(' · '));
      }
      if(item.disabled||item.muted||item.outside){
        const flags=el(details,'span','flags');
        if(item.disabled)el(flags,'span',null,'已停用');
        if(item.muted)el(flags,'span',null,'静音');
        if(item.outside)el(flags,'span',null,'超出主画面');
      }
      const jump=button(row,'locate','定位',()=>perform(()=>locate(item.key)));
      jump.ariaLabel='定位到'+track+' '+title.textContent;
      input.tabIndex=jump.tabIndex=item===active?0:-1;
      if(item===active)tabRow={input,jump};
      row.addEventListener('focusin',()=>{
        if(tabRow.input===input)return;
        tabRow.input.tabIndex=tabRow.jump.tabIndex=-1;
        input.tabIndex=jump.tabIndex=0;
        tabRow={input,jump};
      });
      return {item,input,jump};
    });
    if(!rows.length)el(list,'div','empty','时间线上未使用此素材');
    all.onchange=()=>{
      for(const {input} of rows)input.checked=all.checked;
      refresh();
    };
    const right=el(body,'section','right');
    const pair=el(right,'div','pair');
    pair.dataset.kind=asset.kind;
    const original=player(pair,'original','原素材',()=>sync?.align());
    let available=null,needed=0;
    const target=player(pair,'target','新素材',duration=>{
      available=duration;
      describeLength();
      sync?.align();
    });
    const sync=asset.kind==='video'&&active?compareClips(pair,items,fps,active):null;
    original.show(asset);
    target.show(null);
    const required=el(right,'div','required');
    required.setAttribute('role','status');
    const finder=el(right,'div','finder');
    const choices=el(finder,'strong');
    const search=el(finder,'input','search');
    search.type='search';
    search.ariaLabel=search.placeholder='查找'+kinds[asset.kind]+'素材';
    const results=el(right,'div','results');
    results.setAttribute('role','group');
    results.setAttribute('aria-label','替换素材');
    results.setAttribute('aria-description','按上下方向键移动，回车选中素材，Tab 切换到下方操作');
    let tabOption;
    function focusOption(option){
      if(tabOption)tabOption.tabIndex=-1;
      tabOption=option;
      if(option)option.tabIndex=0;
    }
    const fragment=document.createDocumentFragment();
    const options=candidates.map((candidate,index)=>{
      const name=nameOf(candidate);
      const option=button(fragment,'candidate','',()=>select(candidate));
      option.dataset.url=candidate.url;
      option.title=name;
      option.setAttribute('aria-pressed','false');
      option.tabIndex=-1;
      option.onfocus=()=>focusOption(option);
      el(option,'span','number',String(index+1).padStart(2,'0'));
      el(option,'span','title',name);
      return {candidate,option,match:name.toLowerCase()};
    });
    results.append(fragment);
    const empty=el(results,'div','empty',candidates.length?'没有匹配的素材':'暂无其他'+kinds[asset.kind]+'，可先在素材库导入');
    function select(candidate){
      if(busy||closed||candidate===selected)return;
      selected=candidate;
      available=null;
      sync?.stop();
      target.show(candidate);
      for(const item of options)item.option.setAttribute('aria-pressed',String(item.candidate===candidate));
      refresh();
    }
    function filter(){
      const term=search.value.trim().toLowerCase();
      let count=0;
      for(const {candidate,option,match} of options){
        option.hidden=!match.includes(term);
        if(!option.hidden)count++;
        else if(selected===candidate)select(null);
      }
      choices.textContent='可替换素材 ('+count+')';
      empty.hidden=!!count;
      focusOption(options.find(o=>!o.option.hidden)?.option);
    }
    search.oninput=filter;
    filter();

    const footer=el(dialog,'footer','footer');
    const summary=el(footer,'div','summary');
    const totals=el(summary,'strong','total');
    el(summary,'span','hint','仅替换勾选的时间线片段，不影响画布');
    const error=el(summary,'div','error');
    error.setAttribute('role','alert');
    const actions=el(footer,'div','actions');
    button(actions,'cancel','取消',()=>cancel());
    const submit=button(actions,'apply','替换所选',()=>{
      const keys=rows.filter(r=>r.input.checked).map(r=>r.item.key);
      if(keys.length&&selected)perform(()=>apply(keys,selected),true);
    });
    function refresh(){
      error.textContent='';
      let count=0,need=0;
      for(const {item,input} of rows){
        if(!input.checked)continue;
        count++;
        if(timed)need=Math.max(need,item.required);
      }
      totals.textContent='已勾选 '+count+' / '+rows.length;
      all.disabled=busy||!rows.length;
      all.indeterminate=count>0&&count<rows.length;
      all.checked=!!count&&count===rows.length;
      needed=count?need:null;
      describeLength();
      submit.disabled=busy||!count||!selected;
    }
    function describeLength(){
      const short=available!==null&&needed!==null&&available<needed;
      required.classList.toggle('ur-short',short);
      required.textContent=needed===null?'请先勾选要替换的片段':!timed?'保留所选片段的时长和位置':
        '新'+kinds[asset.kind]+'至少需要 '+seconds(needed)+(short?'，当前素材时长不足':'（含源入点和变速）');
    }
    function lock(value,applying){
      busy=value;
      body.inert=value;
      submit.textContent=value&&applying?'检查中…':'替换所选';
      refresh();
    }
    async function perform(action,applying=false){
      if(busy||closed)return;
      sync?.stop();
      const trigger=document.activeElement;
      lock(true,applying);
      try{
        await action();
        if(!closed)lock(false);
      }catch(e){
        if(closed)return;
        lock(false);
        error.textContent=e?.message||'操作失败，请重试';
        if(!dialog.contains(document.activeElement))trigger?.focus({preventScroll:true});
      }
    }

    // Arrow keys move within either list without changing any checkboxes.
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if(e.isComposing||e.metaKey||e.ctrlKey||e.altKey)return;
      if(!['ArrowUp','ArrowDown'].includes(e.key))return;
      const step=e.key==='ArrowDown'?1:-1;
      let next;
      if(e.target===search||e.target.matches('.ur-candidate')){
        const shown=options.filter(o=>!o.option.hidden);
        const i=shown.findIndex(o=>o.option===e.target);
        next=shown[i+step]?.option;
        if(i===0&&step<0)next=search;
      }else if(e.target.matches('.ur-check,.ur-locate')){
        const field=e.target.matches('.ur-check')?'input':'jump';
        const i=rows.findIndex(row=>row[field]===e.target);
        next=rows[i+step]?.[field];
      }else return;
      e.preventDefault();
      next?.focus();
    };
    dialog.onkeyup=e=>e.stopPropagation();
    dialog.oncancel=e=>{e.preventDefault();cancel();};
    function close(){
      if(closed)return;
      closed=true;
      sync?.stop();
      original.release();
      target.release();
      dialog.close();
      dialog.remove();
    }
    refresh();
    dialog.showModal();
    const current=rows.find(r=>r.input.checked);
    if(current){
      current.input.focus({preventScroll:true});
      current.input.closest('.ur-row').scrollIntoView({block:'nearest'});
    }
    return {close};
  }
  return {open};
})();
