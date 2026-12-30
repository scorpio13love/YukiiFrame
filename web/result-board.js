import {videoSize,videoFrames} from './graph.js';

const create=(parent,tag,cls,text)=>{
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
};
function button(parent,cls,label,click){
  const b=create(parent,'button',cls,label);
  b.type='button';
  b.onclick=click;
  return b;
}

// Version metadata, never the current generator settings, describes a take.
export function collectTakes(doc,models,selected){
  const names=new Map(models.map(m=>[m.id,m.name]));
  const order=new Map(doc.assets.map((asset,i)=>[asset.url,i]));
  const results=new Map();
  for(const e of doc.edges){
    if(e.port!=='result')continue;
    if(!results.has(e.from)||selected.has(e.to))results.set(e.from,e.to);
  }
  const takes=new Map();
  doc.nodes.forEach((node,index)=>{
    if(node.type!=='gen')return;
    const result=results.get(node.id);
    const scoped=selected.has(node.id)||selected.has(result);
    node.versions.forEach((v,i)=>{
      if(!v.url||takes.get(v.url)?.scoped||(!scoped&&takes.has(v.url)))return;
      const p=v.params||{},video=v.kind==='video';
      const binding=p.model_id;
      const model=names.get(binding)||(binding&&node.model===binding&&node.modelName)||
        (binding?'未绑定 · '+binding.slice(0,7):'未记录模型');
      const [w,h]=video?videoSize(p):[p.width,p.height];
      const size=w&&h?w+' × '+h:'';
      const seconds=video?videoFrames(p)/(p.fps||7):0;
      const label='节点 '+String(index+1).padStart(2,'0')+' · V'+(i+1);
      const info=doc.assetInfo?.[v.url];
      takes.set(v.url,{v,gen:node.id,result,scoped,video,model,binding,label,
        rating:info?.rating||0,favorite:!!info?.favorite,
        order:order.get(v.url)??-1,w,h,size,seconds,p});
    });
  });
  return [...takes.values()].sort((a,b)=>b.order-a.order);
}

function release(root){
  for(const m of root.querySelectorAll('video,img')){
    m.onerror=m.onloadedmetadata=m.onload=null;
    m.removeAttribute('src');
    if(m.tagName==='VIDEO'){m.pause();m.load();}
  }
}

function media(parent,t,ready){
  const el=create(parent,t.video?'video':'img');
  el.draggable=false;
  if(t.video){
    el.muted=true;
    el.playsInline=true;
    el.preload='metadata';
    el.onloadedmetadata=()=>ready?.(el);
  }else{
    el.alt=t.label;
    el.decoding='async';
    el.onload=()=>ready?.(el);
  }
  el.onerror=()=>{parent.classList.add('rb-missing');};
  el.src=t.v.url;
  return el;
}

// One clock for up to four players. Stop on the last common frame.
function transport(host,players){
  const bar=create(host,'div','rb-transport');
  let tick=0,playing=false,disposed=false;
  const duration=()=>Math.min(...players.map(v=>v.duration||0));
  const time=create(bar,'output');
  const range=create(bar,'input');
  range.type='range';range.min=0;range.max=1;range.step=.001;range.value=0;
  range.setAttribute('aria-label','同步时间');
  function update(t){
    range.max=duration()||1;
    range.value=t;
    time.value=t.toFixed(2)+' / '+duration().toFixed(2)+' s';
  }
  function stop(){
    playing=false;
    cancelAnimationFrame(tick);
    players.forEach(v=>v.pause());
    toggle.textContent='同步播放';
  }
  function seek(t){
    stop();
    const value=Math.min(Math.max(0,t),Math.max(0,duration()-.001));
    for(const v of players)if(v.readyState)v.currentTime=value;
    update(value);
  }
  function step(){
    if(disposed||!playing)return;
    const t=players[0].currentTime;
    if(t>=duration()-.005||players.some(v=>v.ended))return seek(duration());
    for(const v of players.slice(1))if(!v.seeking&&Math.abs(v.currentTime-t)>.08)v.currentTime=t;
    update(t);
    tick=requestAnimationFrame(step);
  }
  const toggle=button(bar,'rb-go','同步播放',async()=>{
    if(playing)return stop();
    if(!duration())return;
    if(players[0].currentTime>=duration()-.03)seek(0);
    playing=true;toggle.textContent='暂停';
    try{await Promise.all(players.map(v=>v.play()));}
    catch{if(!disposed)stop();return;}
    if(!disposed&&playing){cancelAnimationFrame(tick);step();}
  });
  bar.prepend(toggle);
  const refresh=()=>{toggle.disabled=range.disabled=!duration();update(players[0].currentTime);};
  players.forEach(v=>v.onloadedmetadata=refresh);
  range.oninput=()=>seek(+range.value);
  refresh();
  return ()=>{disposed=true;stop();};
}

export function openBoard({takes,initial=[],onLocate,onPin,onAppend,onRate,onEdit,onCast}){
  if(document.querySelector('dialog[open]'))return;
  const box=create(document.body,'dialog','rb-board');
  box.id='resultBoard';
  box.setAttribute('aria-label','生成结果评审');
  const head=create(box,'div','rb-head');
  head.innerHTML='<strong>生成结果</strong><span class="rb-count"></span>';
  const search=create(head,'input','rb-find');
  search.type='search';search.placeholder='搜索模型、提示词或种子';
  search.setAttribute('aria-label',search.placeholder);
  const close=button(head,'rb-close','×',()=>box.close());
  close.setAttribute('aria-label','关闭结果');
  const browse=create(box,'div','rb-browse');
  const filters=create(browse,'div','rb-filters');
  const feed=create(browse,'div','rb-feed');
  const review=create(box,'div','rb-review');
  const foot=create(box,'div','rb-foot');
  const chosen=[...initial];
  let kind='全部',scope=false,comparing=false,limit=48,stop=null;
  const tabs=new Map();
  for(const name of ['全部','图片','视频']){
    tabs.set(name,button(filters,'',name,()=>{kind=name;filter();}));
  }
  const scoped=button(filters,'rb-scope','仅看选区',()=>{scope=!scope;filter();});
  scoped.hidden=!takes.some(t=>t.scoped);
  const picker=create(filters,'select');
  picker.setAttribute('aria-label','筛选生成模型');
  picker.add(new Option('全部模型',''));
  const models=new Map(takes.map(t=>[t.binding,t.model]));
  for(const [id,name] of models)if(id)picker.add(new Option(name,id));
  const score=create(filters,'select','rb-score');
  score.setAttribute('aria-label','筛选评分');
  for(const [key,label] of [['','全部评分'],['favorite','♥ 精选'],['rank','按评分排序'],['best','4 星及以上'],
    ['new','待评'],['keep','隐藏淘汰'],['out','已淘汰']])score.add(new Option(label,key));
  picker.onchange=score.onchange=search.oninput=filter;
  function included(t){
    switch(score.value){
      case 'favorite':return t.favorite;
      case 'best':return t.rating>=4;
      case 'new':return !t.rating&&!t.favorite;
      case 'keep':return t.rating>=0;
      case 'out':return t.rating<0;
      default:return true;
    }
  }
  function rate(parent,t){
    const strip=create(parent,'div','rb-rate');
    function update(rating,favorite){
      if(!onRate(t,{rating,favorite}))return;
      Object.assign(t,{rating,favorite});
      if(!comparing&&(!included(t)||score.value==='rank')){
        const top=feed.scrollTop;
        render();feed.scrollTop=top;
      }else refresh();
    }
    const fav=button(strip,'rb-fav','♥',()=>update(Math.max(t.rating,0),!t.favorite));
    const stars=Array.from({length:5},(_,i)=>{
      const b=button(strip,'rb-star','★',()=>update(t.rating===i+1?0:i+1,t.favorite));
      b.title=(i+1)+' 星';
      b.setAttribute('aria-label',b.title);
      return b;
    });
    const out=button(strip,'rb-out','淘汰',()=>update(t.rating<0?0:-1,false));
    function refresh(){
      fav.title=t.favorite?'取消精选':'加入精选';
      fav.setAttribute('aria-label',fav.title);
      fav.setAttribute('aria-pressed',String(t.favorite));
      stars.forEach((b,i)=>{
        b.classList.toggle('lit',t.rating>i);
        b.setAttribute('aria-pressed',String(t.rating===i+1));
      });
      out.setAttribute('aria-pressed',String(t.rating<0));
      out.textContent=t.rating<0?'恢复':'淘汰';
      out.title=t.rating<0?'清除淘汰标记':'仅标记淘汰，清除评分和精选，保留媒体';
    }
    refresh();
  }
  const count=head.querySelector('.rb-count');
  const status=create(foot,'span','rb-status');
  status.setAttribute('role','status');
  const picks=create(foot,'div','rb-picks');
  const reset=button(foot,'rb-reset','清空',()=>{chosen.length=0;sync();});
  const append=button(foot,'rb-append','按序入轨',()=>{box.close();onAppend([...chosen]);});
  const compare=button(foot,'rb-go','并排评审',()=>show(chosen));
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!target.isConnected)continue;
      const t=target.take;
      if(isIntersecting&&!target.firstChild){
        const m=media(target,t,el=>{
          if(!t.video&&el.naturalWidth)target.style.aspectRatio=el.naturalWidth+'/'+el.naturalHeight;
        });
        if(t.video){
          target.onpointerenter=()=>m.play().catch(()=>{});
          target.onpointerleave=()=>m.pause();
        }
      }else if(!isIntersecting&&target.firstChild){
        release(target);target.replaceChildren();
        target.onpointerenter=target.onpointerleave=null;
      }
    }
  },{root:feed,rootMargin:'240px'});
  function sync(){
    for(const b of feed.querySelectorAll('.rb-pick')){
      const i=chosen.indexOf(b.take);
      b.textContent=i<0?'+':String(i+1);
      b.setAttribute('aria-pressed',String(i>=0));
      b.disabled=i<0&&chosen.length===4;
    }
    status.textContent=chosen.length?'已选 '+chosen.length+' / 4':'勾选 2–4 个结果并排评审';
    picks.replaceChildren();
    chosen.forEach((t,i)=>{
      const b=button(picks,'',String.fromCharCode(65+i)+' · '+t.label+' ×',()=>toggle(t));
      b.title='移除 '+t.label;
    });
    reset.hidden=!chosen.length;
    compare.disabled=chosen.length<2;
    append.disabled=!chosen.length;
  }
  function toggle(t){
    const i=chosen.indexOf(t);
    if(i>=0)chosen.splice(i,1);
    else if(chosen.length<4)chosen.push(t);
    sync();
  }
  function render(){
    observer.disconnect();
    release(feed);feed.replaceChildren();
    const q=search.value.trim().toLowerCase();
    const visible=takes.filter(t=>included(t)&&(!scope||t.scoped)&&(!picker.value||picker.value===t.binding)&&
      (kind==='全部'||(t.video?'视频':'图片')===kind)&&
      (!q||[t.model,t.p.prompt,t.p.seed,t.label].join(' ').toLowerCase().includes(q)));
    count.textContent=visible.length+' 项';
    if(score.value==='rank')visible.sort((a,b)=>b.rating-a.rating||Number(b.favorite)-Number(a.favorite));
    if(!visible.length)create(feed,'div','rb-empty',takes.length?'没有匹配的结果，试试其他条件':'完成一次生成后，在这里浏览各个模型的图片和视频。');
    const grid=create(feed,'div','rb-grid');
    for(const t of visible.slice(0,limit)){
      const card=create(grid,'article','rb-card');
      const view=button(card,'rb-tile','',()=>show([t]));
      view.setAttribute('aria-label','查看 '+t.label);
      view.style.aspectRatio=(t.w||4)+'/'+(t.h||3);
      view.take=t;
      observer.observe(view);
      if(t.video)create(card,'span','rb-badge','▶  '+t.seconds.toFixed(2)+' s');
      const pick=button(card,'rb-pick','+',()=>toggle(t));
      pick.take=t;
      pick.setAttribute('aria-label','选择 '+t.label);
      create(card,'strong','rb-model',t.model).title=t.model;
      const row=create(card,'div','rb-info');
      create(row,'span','',t.label);
      create(row,'span','',t.size);
      rate(card,t);
    }
    if(limit<visible.length)button(feed,'rb-more','再看 48 项',()=>{
      const top=feed.scrollTop;limit+=48;render();feed.scrollTop=top;
    });
    sync();
  }
  function filter(){
    for(const [name,b] of tabs)b.setAttribute('aria-pressed',String(name===kind));
    scoped.setAttribute('aria-pressed',String(scope));
    limit=48;render();feed.scrollTop=0;
  }
  function back(){
    head.querySelector('strong').textContent='生成结果';
    count.hidden=false;
    stop?.();stop=null;release(review);review.replaceChildren();
    comparing=false;review.hidden=true;
    browse.hidden=foot.hidden=search.hidden=false;
    const top=feed.scrollTop;render();feed.scrollTop=top;
    (compare.disabled?search:compare).focus({preventScroll:true});
  }
  function show(items){
    head.querySelector('strong').textContent=items.length>1?'并排评审':'查看结果';
    count.hidden=true;
    comparing=true;
    for(const m of feed.querySelectorAll('video'))m.pause();
    browse.hidden=foot.hidden=search.hidden=true;
    review.hidden=false;
    const controls=create(review,'div','rb-controls');
    const exit=button(controls,'rb-return','← 返回结果',back);
    const zoom=create(controls,'input');
    zoom.type='range';zoom.min=1;zoom.max=4;zoom.step=.1;zoom.value=1;
    zoom.setAttribute('aria-label','同步放大');
    const scale=button(controls,'','100%',()=>{zoom.value=1;x=y=0;apply();});
    const blind=button(controls,'rb-blind','隐藏参数',()=>{
      const hidden=review.classList.toggle('rb-masked');
      blind.textContent=hidden?'显示参数':'隐藏参数';
    });
    review.classList.remove('rb-masked');
    const columns=create(review,'div','rb-columns');
    columns.classList.toggle('rb-wide-pair',items.length===2&&items.every(t=>t.w>t.h));
    columns.style.setProperty('--amount',items.length);
    const players=[];
    let x=0,y=0,drag;
    function apply(){
      const k=+zoom.value,bound=50*(k-1);
      x=Math.max(-bound,Math.min(bound,x));y=Math.max(-bound,Math.min(bound,y));
      scale.textContent=Math.round(k*100)+'%';
      columns.style.setProperty('--transform','translate('+x+'%,'+y+'%) scale('+k+')');
    }
    zoom.oninput=apply;
    items.forEach((t,i)=>{
      const col=create(columns,'article','rb-col');
      const label=create(col,'div','rb-label');
      create(label,'b','',String.fromCharCode(65+i));
      create(label,'strong','',t.model).title=t.model;
      const frame=create(col,'div','rb-frame');
      const m=media(frame,t);
      if(t.video)players.push(m);
      frame.onpointerdown=e=>{
        if(e.button||+zoom.value===1)return;
        frame.setPointerCapture(e.pointerId);
        drag={x,y,left:e.clientX,top:e.clientY};
      };
      frame.onlostpointercapture=()=>drag=null;
      frame.onpointermove=e=>{
        if(!drag||!frame.hasPointerCapture(e.pointerId))return;
        x=drag.x+(e.clientX-drag.left)*100/frame.clientWidth;
        y=drag.y+(e.clientY-drag.top)*100/frame.clientHeight;
        apply();
      };
      const details=create(col,'div','rb-details');
      const meta=create(details,'small','',t.label);
      const differs=fn=>items.some(other=>fn(t)!==fn(other));
      const facts=[
        [a=>a.size,v=>v],[a=>a.p.seed,v=>'Seed '+v],[a=>a.p.steps,v=>v+' 步'],
        [a=>a.p.strength,v=>'强度 '+v],[a=>a.p.motion_bucket_id,v=>'运动 '+v],
        [a=>a.video?a.seconds.toFixed(2):null,v=>v+' s'],
        [a=>a.video?a.p.fps:null,v=>v+' fps'],[a=>a.p.turbo||null,()=>'Turbo'],
        [a=>a.p.edit_mask,()=>'蒙版'],[a=>a.p.extra_images?.join(','),()=>t.p.extra_images.length+1+' 图']
      ];
      for(const [fn,format] of facts){
        const value=fn(t);
        if(value==null||value==='')continue;
        meta.append(' · ');create(meta,'span',differs(fn)?'rb-diff':'',format(value));
      }
      const prompt=create(details,'p',differs(a=>a.p.prompt)?'rb-prompt-diff':'',t.p.prompt||'未记录提示词');
      if(prompt.className)prompt.title='提示词存在差异';
      rate(col,t);
      const row=create(col,'div','rb-actions');
      if(!t.video&&items.length===1){
        button(row,'rb-edit','图片工坊',()=>{box.close();onEdit(t);});
        button(row,'rb-cast','存入参考库',()=>{box.close();onCast(t);});
      }
      button(row,'','定位',()=>{box.close();onLocate(t);});
      if(t.result)button(row,'rb-pin','锁定此版',()=>{box.close();onPin(t);});
      button(row,'rb-go','入轨',()=>{box.close();onAppend([t]);});
    });
    if(players.length)stop=transport(review,players);
    exit.focus();
  }
  box.oncancel=e=>{if(comparing){e.preventDefault();back();}};
  box.onclose=()=>{stop?.();observer.disconnect();release(box);box.remove();};
  review.hidden=true;
  box.showModal();filter();search.focus();
  if(chosen.length>=2)show(chosen);
  return box;
}
