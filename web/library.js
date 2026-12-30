// The URL identifies one immutable piece of media, even when its clips have
// different names and IDs. A history item can also enter a timeline directly.
const kinds={image:'图片',video:'视频',audio:'音频'};
function collect(doc,media){
  const index=new Map();
  function add(asset){
    if(!asset?.url||!Object.hasOwn(kinds,asset.kind))return;
    if(!index.has(asset.url))index.set(asset.url,{asset,refs:[],tails:[],clips:0});
    return index.get(asset.url);
  }
  doc.assets.forEach(add);
  doc.nodes.forEach((node,i)=>{
    const entry=add(media(doc,node));
    if(entry)entry.refs.push({node,index:i+1});
  });
  for(const track of [doc.timeline?.clips,doc.timeline?.audio,doc.timeline?.overlays,doc.timeline?.cutaways]){
    for(const {url,kind,name,assetId} of track||[]){
      const entry=add({url,kind,name,id:assetId});
      if(entry)entry.clips++;
    }
  }
  // Auxiliary references locate their generator but cannot provide clip origins.
  doc.nodes.forEach((node,i)=>{
    if(node.type!=='gen')return;
    const settings=[node,...(node.versions||[]).map(v=>v.params)];
    const refs=new Set(settings.flatMap(s=>node.video?[s?.end_image]:s?.extra_images||[]));
    for(const url of refs)if(url)add({url,kind:'image',name:node.video?'尾帧':'补充参考图'})?.tails.push({node,index:i+1});
  });
  return [...index.values()].reverse();
}

// Clip-only media must remain available even when the source node is gone.
// Never inherit the previous shot's node or pick arbitrarily among duplicates.
export function usageAssets(doc,media,kind,versionsOf){
  const history=new Map();
  if(versionsOf&&kind!=='audio'){
    for(const result of doc.nodes){
      if(result.type!=='result')continue;
      for(const v of versionsOf(result)||[]){
        if(!v.id||!v.url||(v.kind||'image')!==kind)continue;
        // Identical generations can point to the very same file after import.
        // A URL alone cannot identify a take in a result's history.
        const key=JSON.stringify([v.url,v.id]);
        history.set(key,history.has(key)?null:result);
      }
    }
  }
  return collect(doc,media).filter(({asset})=>asset.kind===kind).map(({asset,refs})=>{
    const source=refs.length===1?refs[0].node:null;
    const older=!refs.length&&asset.id?history.get(JSON.stringify([asset.url,asset.id])):null;
    return {kind,url:asset.url,id:source?media(doc,source).id:asset.id,
      name:doc.assetInfo?.[asset.url]?.name||asset.name||kinds[kind],originNodeId:source?.id??older?.id};
  });
}

function append(parent,tag,className,text){
  const el=document.createElement(tag);
  if(className)el.className=className;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}
function button(parent,label,fn,css){
  const btn=append(parent,'button',css,label);
  btn.type='button';
  btn.onclick=fn;
  return btn;
}

// Keep playback in the same two elements when swapping the visual sides.
function syncVideos(players,controls,report,rates,meters){
  // Generated takes have a fixed frame rate. Imported media with no such
  // metadata keeps the original continuous time slider.
  const rate=meters.length?Math.max(...rates):0;
  let duration=0,playing=false,frame,revision=0,last=0,position=0;
  let counts;
  function step(text,cls,target){
    if(rate)button(controls,text,()=>land(target()),cls);
  }
  step('首帧','mc-first',()=>0);
  step('上一帧','mc-prev',()=>position-1);
  const toggle=button(controls,'播放',()=>playing?pause():play(),'mc-play');
  step('下一帧','mc-next',()=>position+1);
  step('尾帧','mc-last',()=>last);
  const seek=append(controls,'input','mc-seek');
  seek.type='range';seek.min=seek.value=0;seek.step=rate?1:.01;
  seek.setAttribute('aria-label','同步定位');
  const counter=append(controls,'output','mc-time','加载中…');
  const caption=append(controls,'small',null,'静音');
  const tools=controls.querySelectorAll('button,input');
  for(const tool of tools)tool.disabled=true;
  function stamp(seconds){
    return Math.floor(seconds/60)+':'+(seconds%60).toFixed(2).padStart(5,'0');
  }
  function show(time){
    if(rate){
      position=Math.min(last,Math.floor(time*rate+1e-6));
      meters.forEach((meter,i)=>{
        const index=Math.min(counts[i]-1,Math.floor(time*rates[i]+1e-6));
        const label='第 '+(index+1)+' / '+counts[i]+' 帧 · '+rates[i]+' fps';
        if(label!==meter.textContent)meter.textContent=label;
      });
    }
    seek.value=rate?position:time;
    counter.value=stamp(time)+' / '+stamp(duration);
  }
  function jump(time){
    // Avoid decoding the previous picture when a boundary such as 1/7 s
    // rounds down to microseconds in the browser's media clock.
    const offset=rate&&time?Math.min(.0005,.5/(rate*rate)):0;
    for(const player of players)player.currentTime=time+offset;
    show(time);
  }
  function stop(){
    revision++;
    playing=false;
    toggle.textContent='播放';
    cancelAnimationFrame(frame);
    for(const player of players)player.pause();
  }
  function land(index){
    if(!duration)return;
    stop();
    jump(Math.max(0,Math.min(last,index))/rate);
  }
  function pause(){
    if(rate)land(Math.floor(players[0].currentTime*rate+1e-6));
    else stop();
  }
  function end(){
    if(!playing)return;
    if(rate)return land(last);
    stop();
    jump(duration);
  }
  function tick(){
    const [a,b]=players;
    if(!playing)return;
    if(a.currentTime>=duration)return end();
    if(!a.seeking&&!b.seeking&&Math.abs(a.currentTime-b.currentTime)>Math.min(.075,.5/rate))b.currentTime=a.currentTime;
    show(a.currentTime);
    frame=requestAnimationFrame(tick);
  }
  async function play(){
    const ticket=++revision;
    if(rate?position===last:players[0].currentTime>=duration-.001)jump(0);
    playing=true;
    toggle.textContent='暂停';
    try{
      await Promise.all(players.map(player=>player.play()));
      if(ticket===revision)tick();
    }catch{
      if(ticket!==revision)return;
      pause();
      report('无法同步播放，请检查视频格式。');
    }
  }
  seek.oninput=()=>rate?land(Number(seek.value)):jump(Number(seek.value));
  function ready(){
    if(!players.every(v=>v.readyState>=1))return;
    if(duration)return;
    const seconds=Math.min(...players.map(v=>v.duration));
    if(!Number.isFinite(seconds)||seconds<=0||players.some(v=>!Number.isFinite(v.duration))){
      counter.value='未能获取时长';
      return;
    }
    duration=seconds;
    if(rate){
      counts=players.map((v,i)=>Math.max(1,Math.round(v.duration*rates[i])));
      // The comparison ends before the first missing frame on either side.
      last=Math.min(...counts.map((n,i)=>Math.ceil(n*rate/rates[i])))-1;
    }
    caption.textContent=Math.abs(players[0].duration-players[1].duration)>.01?'静音 · 取较短时长':'静音';
    seek.max=rate?last:duration;
    for(const tool of tools)tool.disabled=false;
    show(0);
  }
  for(const video of players){
    video.muted=true;video.playsInline=true;video.preload='auto';
    video.onloadedmetadata=video.ondurationchange=ready;
    video.onended=end;
  }
  controls.parentElement.addEventListener('keydown',e=>{
    if(rate&&!playing&&duration&&!e.altKey&&!e.ctrlKey&&!e.metaKey){
      const next={ArrowLeft:position-1,ArrowRight:position+1,Home:0,End:last}[e.key];
      if(Number.isInteger(next)){
        e.preventDefault();
        land(next);
        return;
      }
    }
    if(e.code==='Space'&&e.target.tagName!=='BUTTON'){
      e.preventDefault();
      if(!e.repeat)toggle.click();
    }
  });
  return ()=>{
    stop();
    for(const video of players){
      video.onloadedmetadata=video.ondurationchange=video.onended=video.onerror=null;
      video.removeAttribute('src');
      video.load();
    }
  };
}

export function compareMedia(left,right,{notify=()=>{},choose,append:toCut}={}){
  if(!left?.url||!right?.url||!['image','video'].includes(left.kind)||left.kind!==right.kind){
    notify('请选择两张图片或两段视频进行对比');
    return null;
  }
  if(left.url===right.url){notify('请选择两个不同版本');return null;}
  const current=document.getElementById('mediaCompare');
  if(current)return current;
  const image=left.kind==='image';
  const previous=document.activeElement;
  const dialog=append(document.body,'dialog','media-compare');
  dialog.id='mediaCompare';
  dialog.setAttribute('aria-labelledby','compareTitle');
  const header=append(dialog,'div','mc-header');
  append(header,'strong',null,image?'图片对比':'视频对比').id='compareTitle';
  button(header,'交换 A / B',()=>dialog.classList.toggle('mc-reversed'),'mc-swap');
  const close=button(header,'×',()=>dialog.close(),'mc-close');
  close.setAttribute('aria-label','关闭对比');
  const labels=append(dialog,'div','mc-labels');
  const stage=append(dialog,'div',image?'mc-stage mc-images':'mc-stage mc-videos');
  const message=append(stage,'span','mc-error');
  message.setAttribute('role','alert');
  message.hidden=true;
  const report=text=>{
    message.hidden=false;
    message.textContent=text;
  };
  const pair=[left,right];
  const rates=pair.map(asset=>asset.params?.fps);
  const precise=!image&&rates.every(fps=>Number.isInteger(fps)&&fps>=1&&fps<=60);
  const meters=[];
  const players=pair.map(asset=>{
    const label=append(labels,'div','mc-label');
    if(asset.id)label.dataset.id=asset.id;
    const title=append(label,'strong',null,asset.name||kinds[asset.kind]);
    title.title=title.textContent;
    if(asset.meta)append(label,'small',precise&&choose?'mc-motion':null,asset.meta).title=asset.meta;
    if(precise)meters.push(append(label,'span','mc-frame','读取帧数…'));
    if(choose||toCut){
      const actions=append(label,'div','mc-actions');
      // Swap uses CSS order. Each action stays bound to its original take.
      function use(fn){
        if(!dialog.open)return;
        dialog.close();
        fn(asset.id);
      }
      if(choose)button(actions,'固定此版',()=>use(choose),'mc-pin');
      if(toCut)button(actions,'加入时间线',()=>use(toCut),'mc-append');
    }
    const player=append(stage,image?'img':'video');
    if(image){player.alt=title.textContent;player.draggable=false;}
    else player.setAttribute('aria-label',title.textContent);
    player.onerror=()=>report('无法读取「'+title.textContent+'」，请检查文件和格式。');
    return player;
  });
  const controls=append(dialog,'div','mc-controls');
  let dispose;
  if(image){
    const split=append(stage,'input','mc-split');
    split.type='range';split.min=0;split.max=100;split.value=50;
    split.autofocus=true;
    split.setAttribute('aria-label','分割位置');
    append(stage,'div','mc-divider','‹ ›');
    append(controls,'small',null,'拖动分割线，或按 ← → 微调');
    const value=append(controls,'output','mc-ratio');
    split.oninput=()=>{
      stage.style.setProperty('--split',split.value+'%');
      value.value=split.value+'%';
      split.setAttribute('aria-valuetext','左侧显示 '+value.value);
    };
    button(controls,'居中',()=>{split.value=50;split.oninput();split.focus();});
    split.oninput();
  }else dispose=syncVideos(players,controls,report,rates,meters);
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onclose=()=>{
    dispose?.();
    dialog.remove();
    if(previous?.isConnected&&!previous.closest('dialog:not([open])'))previous.focus({preventScroll:true});
  };
  dialog.showModal();
  players.forEach((player,i)=>player.src=pair[i].url);
  return dialog;
}

export function openLibrary({section,doc,openImport,putAsset,toCut,addMany,locate,media,preview,commit,notify,
  addOverlay,addCutaway,selectRanges,reviewUsage,checkMedia,cast,vault,overlayMode=false}){
  const snapshot=()=>collect(doc,media).filter(({asset})=>!overlayMode||asset.kind!=='audio');
  let entries=snapshot();
  const info=doc.assetInfo??={};
  const root=append(section,'div','library');
  const header=append(root,'div','lib-head');
  const bar=append(header,'div','lib-bar');
  const query=append(bar,'input');
  query.type='search';
  query.placeholder='搜索名称或标签';
  query.setAttribute('aria-label','搜索素材');
  if(!overlayMode&&checkMedia)button(bar,'检查素材',checkMedia,'lib-check');
  button(bar,'导入本地素材',openImport,'lib-import');
  if(!overlayMode&&vault)button(header,'素材中心 · 跨项目整理与复用',()=>vault(),'lib-vault');
  if(!overlayMode&&cast)button(header,'创作参考库 · 角色、场景、风格、道具',()=>cast(),'lib-cast');
  const filters=append(header,'div','lib-filters');
  const counts=append(header,'div','lib-counts');
  const count=append(counts,'small');
  count.setAttribute('role','status');
  const modes=append(counts,'div','lib-modes');
  modes.setAttribute('role','group');
  modes.setAttribute('aria-label','素材视图');
  const pref='yukiiframe.library.view';
  let grid=false;
  try{grid=localStorage.getItem(pref)==='grid';}catch{}
  for(const [key,label,path] of [
    ['list','详情列表','M4 5h2m4 0h10M4 12h2m4 0h10M4 19h2m4 0h10'],
    ['grid','缩略网格','M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z']
  ]){
    const btn=button(modes,'',()=>{if(grid!==(key==='grid'))setView(key==='grid');});
    btn.title=label;
    btn.setAttribute('aria-label',label);
    btn.innerHTML='<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="'+path+'"/></svg>';
  }
  const tagFilter=append(counts,'select','lib-tag-filter');
  tagFilter.setAttribute('aria-label','按标签筛选');
  tagFilter.onchange=()=>filter();
  const clear=button(counts,'清除筛选',()=>{
    query.value=tagFilter.value=usage.value=kind='';
    favorites=false;
    filter();
  });
  const multi=button(counts,'多选',()=>chooseMany(true),'lib-multi');
  multi.hidden=overlayMode||typeof addMany!=='function';
  multi.disabled=!entries.some(({asset})=>asset.kind!=='audio');
  const toolbar=append(header,'div','lib-batch');
  const total=append(toolbar,'small','lib-count-selected');
  total.setAttribute('role','status');
  const insert=button(toolbar,'按顺序入轨',insertSelected,'lib-insert');
  const cancel=button(toolbar,'取消多选',()=>chooseMany(false),'lib-cancel');
  toolbar.hidden=true;
  const compare=append(header,'div','lib-comparing');
  const picked=append(compare,'span');
  button(compare,'取消对比',()=>select(null));
  compare.hidden=true;
  const list=append(root,'div','lib-list');
  function setView(next){
    // A row in the list can be several grid rows tall. Keep a visible asset
    // in view, rather than reusing a pixel offset in the new layout.
    const cards=[...list.querySelectorAll('.lib-card')];
    const top=header.getBoundingClientRect().bottom,bottom=section.getBoundingClientRect().bottom;
    const visible=card=>{
      const box=card.getBoundingClientRect();
      return box.bottom>top+8&&box.top<bottom;
    };
    const anchor=cards.find(c=>c.classList.contains('lib-open')&&visible(c))||cards.find(visible);
    if(grid!==next){
      grid=next;
      try{localStorage.setItem(pref,grid?'grid':'list');}catch{}
    }
    root.classList.toggle('lib-grid',grid);
    modes.children[0].setAttribute('aria-pressed',!grid);
    modes.children[1].setAttribute('aria-pressed',grid);
    for(const card of cards)setDetail(card,false);
    if(anchor&&section.scrollTop>0)section.scrollTop+=anchor.getBoundingClientRect().top-top-8;
  }
  setView(grid);

  function labelTile(card){
    const toggle=card.querySelector('.lib-expand'),open=card.classList.contains('lib-open');
    const picker=grid&&!open&&!toolbar.hidden&&card.querySelector('.lib-select');
    const title=card.querySelector('.lib-title').textContent;
    if(picker){
      toggle.removeAttribute('aria-expanded');
      toggle.setAttribute('aria-pressed',picker.getAttribute('aria-pressed')==='true');
      toggle.setAttribute('aria-label','选择 · '+title);
    }else{
      toggle.removeAttribute('aria-pressed');
      toggle.setAttribute('aria-expanded',open);
      toggle.setAttribute('aria-label',(open?'收起':'展开')+' · '+title);
    }
  }
  function setDetail(card,open){
    const compact=grid&&!open;
    card.classList.toggle('lib-open',open);
    labelTile(card);
    const player=card.querySelector('video,audio');
    if(player){
      if(compact)player.pause();
      player.controls=!compact;
    }
    const preview=card.querySelector('.lib-preview');
    if(preview)preview.inert=compact;
  }
  function toggleDetail(card){
    const open=!card.classList.contains('lib-open');
    const previous=list.querySelector('.lib-open');
    if(previous&&previous!==card)setDetail(previous,false);
    setDetail(card,open);
    card.querySelector('.lib-expand').focus({preventScroll:true});
    const top=card.getBoundingClientRect().top-header.getBoundingClientRect().bottom;
    if(top<0||card.getBoundingClientRect().bottom>section.getBoundingClientRect().bottom)
      section.scrollTop+=top-8;
  }
  const more=button(root,'显示更多',()=>showBatch());
  let kind='',favorites=false,visible=[],shown=0;
  const tabs=Object.entries({'':'全部',...kinds}).filter(([key])=>!overlayMode||key!=='audio').map(([key,label])=>{
    const btn=button(filters,label,()=>{kind=key;filter();});
    return {key,btn};
  });
  const favoritesBtn=button(filters,'★ 收藏',()=>{favorites=!favorites;filter();});
  favoritesBtn.setAttribute('aria-label','只看收藏');
  const usage=append(filters,'select','lib-usage-filter');
  usage.setAttribute('aria-label','按时间线用量筛选');
  usage.hidden=overlayMode||!reviewUsage;
  usage.append(new Option('用量',''),new Option('已用','used'),new Option('未用','unused'),new Option('多段','multiple'));
  usage.title='按时间线用量筛选，包含停用的替换镜头';
  usage.onchange=()=>filter();
  query.oninput=filter;

  // Selection belongs to this open panel, independent of filtering and paging.
  // A re-selected item goes to the back of the ordered Map.
  let busy=false;
  const ordered=new Map();
  function chooseMany(enabled){
    multi.hidden=enabled;
    toolbar.hidden=!enabled;
    root.classList.toggle('lib-selecting',enabled);
    ordered.clear();
    numberSelected();
    (enabled?cancel:multi).focus({preventScroll:true});
  }
  function toggleAsset(asset){
    if(busy||toolbar.hidden||asset.kind==='audio')return;
    if(!ordered.delete(asset.url))ordered.set(asset.url,asset);
    numberSelected();
  }
  function numberSelected(){
    const numbers=new Map([...ordered.keys()].map((key,i)=>[key,i+1]));
    for(const picker of list.querySelectorAll('.lib-select')){
      const index=numbers.get(picker.dataset.url);
      picker.setAttribute('aria-pressed',Boolean(index));
      picker.textContent=index||'+';
      picker.title=index?'取消选择第 '+index+' 项':'选择素材';
      picker.setAttribute('aria-label',picker.title+' · '+picker.parentElement.querySelector('.lib-title').textContent);
      labelTile(picker.parentElement);
    }
    total.textContent='已选 '+ordered.size+' 项';
    insert.disabled=!ordered.size||busy;
  }
  async function insertSelected(){
    const current=()=>root.isConnected&&section.contains(root)&&!root.closest('[hidden]');
    if(!current()||busy||toolbar.hidden||!ordered.size)return;
    busy=true;
    root.inert=insert.disabled=true;
    root.setAttribute('aria-busy','true');
    insert.textContent='读取中…';
    let done=false;
    try{
      const items=Array.from(ordered.values(),asset=>({...asset,name:info[asset.url]?.name||asset.name}));
      done=await addMany(items);
    }catch(error){
      if(current())notify(error?.message||'批量入轨失败，请重试');
    }finally{
      busy=root.inert=false;
      root.removeAttribute('aria-busy');
      insert.textContent='按顺序入轨';
      if(current()){
        if(done)chooseMany(false);
        else{
          numberSelected();
          insert.focus({preventScroll:true});
        }
      }
    }
  }
  root.onkeydown=e=>{
    if(e.key==='Escape'&&!e.isComposing&&!busy){
      const card=list.querySelector('.lib-open');
      if(!card&&toolbar.hidden)return;
      e.preventDefault();
      e.stopPropagation();
      if(card)toggleDetail(card);
      else chooseMany(false);
    }
  };

  let first=null;
  function mark(btn){
    const chosen=first?.url===btn.dataset.url;
    btn.setAttribute('aria-pressed',chosen);
    btn.textContent=chosen?'已选 A':first?'对比 B':'对比';
  }
  function select(asset){
    first=asset;
    compare.hidden=!first;
    if(first){
      picked.textContent='A · '+(info[first.url]?.name||first.name);
      picked.title=picked.textContent+'，请选择另一'+(first.kind==='image'?'张图片':'段视频');
    }
    list.querySelectorAll('.lib-compare').forEach(mark);
  }
  function choose(asset){
    if(!first)return select(asset);
    if(first.url===asset.url)return select(null);
    const named=item=>({...item,name:info[item.url]?.name||item.name});
    if(compareMedia(named(first),named(asset),{notify})){
      for(const player of list.querySelectorAll('audio,video'))player.pause();
      select(null);
    }
  }

  // Avoid fetching all original files just to browse a large project.
  const lazy=new IntersectionObserver(records=>{
    for(const {isIntersecting,target} of records){
      if(!isIntersecting||!target.isConnected)continue;
      lazy.unobserve(target);
      target.src=target.dataset.src;
    }
  },{root:section,rootMargin:'140px 0px'});
  function stopPreviews(){
    lazy.disconnect();
    for(const player of list.querySelectorAll('audio,video'))player.pause();
  }
  // The studio reuses this panel for multiple views, sometimes by hiding it.
  const lifecycle=new MutationObserver(()=>{
    if(!root.isConnected||section.parentElement.hidden){
      lifecycle.disconnect();
      stopPreviews();
    }
  });
  lifecycle.observe(section,{childList:true});
  lifecycle.observe(section.parentElement,{attributes:true,attributeFilter:['hidden']});

  function renderPreview(card,asset,name){
    const image=asset.kind==='image';
    const expand=button(card,'',()=>{
      if(!toolbar.hidden&&asset.kind!=='audio'&&!card.classList.contains('lib-open'))toggleAsset(asset);
      else toggleDetail(card);
    },'lib-expand');
    const badge=append(expand,'span','lib-kind',kinds[asset.kind]);
    append(expand,'span','lib-fold','收起');
    const holder=image?button(card,'',()=>toolbar.hidden?preview(asset.url):toggleAsset(asset),'lib-preview'):card;
    const player=append(holder,image?'img':asset.kind,'lib-media');
    if(image){
      player.alt=name;
      player.draggable=false;
      player.decoding='async';
    }else{
      player.setAttribute('aria-label',name);
      player.controls=true;
      player.preload='metadata';
      player.onloadedmetadata=()=>{
        if(!Number.isFinite(player.duration))return;
        const seconds=Math.ceil(player.duration);
        badge.textContent=kinds[asset.kind]+'  '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
      };
    }
    player.onerror=()=>{
      const unavailable=append(card,'small','lib-error','无法预览，请检查文件或浏览器格式支持');
      (image?holder:player).replaceWith(unavailable);
    };
    player.dataset.src=asset.url;
    lazy.observe(player);
  }

  function update(url,patch){
    const next={...info[url],...patch};
    if(!next.name)delete next.name;
    if(!next.favorite)delete next.favorite;
    if(!next.tags?.length)delete next.tags;
    if(Object.keys(next).length)info[url]=next;
    else delete info[url];
    if(first?.url===url)select(first);
    commit();
  }

  const tagsOf=url=>Array.isArray(info[url]?.tags)?info[url].tags.filter(tag=>typeof tag==='string'&&tag):[];
  let allTags,closeTagEditor;
  function refreshTags(){
    const selected=tagFilter.value;
    allTags=[...new Set(entries.flatMap(({asset})=>tagsOf(asset.url)))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    tagFilter.replaceChildren(new Option('全部标签',''));
    for(const tag of allTags)tagFilter.add(new Option(tag,tag));
    if(allTags.includes(selected))tagFilter.value=selected;
    tagFilter.hidden=!allTags.length;
  }
  function matches(asset,term){
    return !term||[asset.name,info[asset.url]?.name,...tagsOf(asset.url)]
      .some(text=>text?.toLowerCase().includes(term));
  }
  function renderTags(card,details,asset){
    const {url}=asset;
    const edit=button(details,'标签',toggle,'lib-tag-edit');
    edit.title='编辑素材标签';
    const chips=append(card,'div','lib-tags');
    let form,input,reuse;
    function changeTags(next){
      const selected=tagFilter.value;
      update(url,{tags:next});
      refreshTags();
      // Removing a tag may hide this card or clear the last selected tag.
      if((selected&&!next.includes(selected))||!matches(asset,query.value.trim().toLowerCase())){
        filter(false);
        return;
      }
      draw();
      input.focus({preventScroll:true});
    }
    function add(values){
      const old=tagsOf(url);
      const next=[...new Set([...old,...values.map(tag=>tag.trim()).filter(Boolean)])];
      if(next.length>12)return notify('每个素材最多添加 12 个标签');
      if(next.some(tag=>Array.from(tag).length>24))return notify('每个标签最多 24 个字符');
      if(next.length===old.length)return notify('请输入新的标签');
      input.value='';
      changeTags(next);
    }
    function draw(){
      const tags=tagsOf(url);
      edit.textContent=form?'完成':'标签';
      edit.setAttribute('aria-expanded',Boolean(form));
      chips.replaceChildren();
      chips.hidden=!tags.length;
      for(const tag of tags){
        const chip=button(chips,tag,()=>{
          if(form)return changeTags(tags.filter(value=>value!==tag));
          tagFilter.value=tagFilter.value===tag?'':tag;
          filter();
        },form?'lib-tag-remove':'lib-tag');
        chip.title=(form?'删除标签 ':'筛选标签 ')+tag;
        chip.setAttribute('aria-label',chip.title);
        if(!form)chip.setAttribute('aria-pressed',tagFilter.value===tag);
      }
      if(!form)return;
      reuse.replaceChildren(new Option('复用项目标签',''));
      for(const tag of allTags)if(!tags.includes(tag))reuse.add(new Option(tag,tag));
      reuse.hidden=reuse.length===1;
      input.placeholder=tags.length+' / 12 · 逗号分隔';
    }
    function close(){
      form.remove();
      form=input=reuse=closeTagEditor=null;
      draw();
    }
    function toggle(){
      if(form){close();return;}
      closeTagEditor?.();
      closeTagEditor=close;
      form=document.createElement('form');
      form.className='lib-tag-editor';
      chips.after(form);
      input=append(form,'input','lib-tag-input');
      input.setAttribute('aria-label','新标签');
      append(form,'button',null,'添加').type='submit';
      form.onsubmit=e=>{e.preventDefault();add(input.value.split(/[,，]/));};
      reuse=append(form,'select','lib-tag-reuse');
      reuse.setAttribute('aria-label','复用项目标签');
      reuse.onchange=()=>{if(reuse.value)add([reuse.value]);};
      form.onkeydown=e=>{
        if(e.key==='Escape'&&!e.isComposing){
          e.stopPropagation();e.preventDefault();
          close();edit.focus();
        }
      };
      draw();
      input.focus();
    }
    draw();
  }

  function renderEntry({asset,refs,tails,clips}){
    const {url}=asset;
    const original=asset.name||kinds[asset.kind];
    let name=info[url]?.name||original;
    const card=append(list,'article','item lib-card');
    card.dataset.kind=asset.kind;
    if(asset.kind!=='audio'&&typeof addMany==='function'){
      const picker=button(card,'+',()=>toggleAsset(asset),'lib-select');
      picker.dataset.url=url;
    }
    renderPreview(card,asset,name);
    const heading=append(card,'div','lib-heading');
    const title=append(heading,'strong','lib-title',name);
    title.title=original===name?name:name+' · '+original;
    if(asset.kind!=='audio'){
      const compareBtn=button(heading,'对比',()=>choose(asset),'lib-compare');
      compareBtn.dataset.url=asset.url;
      mark(compareBtn);
    }
    const edit=button(heading,'改名',()=>{
      heading.hidden=true;
      const form=document.createElement('form');
      form.className='lib-rename';
      heading.after(form);
      const input=append(form,'input');
      input.setAttribute('aria-label','项目内别名');
      input.maxLength=120;
      input.placeholder='留空恢复原名';
      input.value=name;
      const done=()=>{form.remove();heading.hidden=false;edit.focus();};
      append(form,'button',null,'保存').type='submit';
      button(form,'取消',done);
      input.onkeydown=e=>{
        if(e.key==='Escape'&&!e.isComposing){e.stopPropagation();done();}
      };
      form.onsubmit=e=>{
        e.preventDefault();
        const next=input.value.trim()||original;
        done();
        if(next===name)return;
        update(url,{name:next===original?'':next});
        notify(next===original?'已恢复原名':'项目内别名已保存');
        if(query.value.trim())filter();
        else{
          name=next;
          title.textContent=next;
          labelTile(card);
          if(!toolbar.hidden)numberSelected();
          title.title=next===original?original:next+' · '+original;
          const player=card.querySelector('.lib-media');
          if(player?.tagName==='IMG')player.alt=next;
          else player?.setAttribute('aria-label',next);
        }
      };
      input.select();
    });
    edit.title='修改项目内别名，留空恢复原名';
    const star=button(heading,'',()=>{
      update(url,{favorite:!info[url]?.favorite});
      if(favorites)filter(false);
      else paintStar();
    },'lib-star');
    function paintStar(){
      const active=!!info[url]?.favorite;
      star.textContent=active?'★':'☆';
      star.title=active?'取消收藏':'收藏';
      star.setAttribute('aria-label',star.title);
      star.setAttribute('aria-pressed',active);
    }
    paintStar();
    const details=append(card,'div','lib-details');
    const locations=refs.concat(tails);
    const refsLine=append(details,'small',null,kinds[asset.kind]+'  ·  画布 '+locations.length+' 处  ·  ');
    const label='时间线 '+clips+' 段';
    if(!overlayMode&&clips&&reviewUsage){
      const link=button(refsLine,label,()=>{
        for(const player of list.querySelectorAll('audio,video'))player.pause();
        reviewUsage(asset);
      },'lib-usage');
      link.title='定位片段或更换使用的素材';
      link.setAttribute('aria-haspopup','dialog');
    }else refsLine.append(label);
    renderTags(card,details,asset);
    const actions=append(card,'div','row lib-actions');
    if(!overlayMode){
      button(actions,'放到画布',()=>putAsset(asset,false));
      button(actions,'加入时间线',()=>toCut(asset));
      if(asset.kind==='image'&&cast)button(actions,'存入参考库',()=>cast(asset),'lib-cast-save');
      if(asset.kind==='video'&&selectRanges)
        button(actions,'挑片段',()=>selectRanges(asset,refs.length===1?refs[0].node:null),'lib-selects');
    }
    if(asset.kind!=='audio'&&addCutaway)
      button(actions,overlayMode?'使用此镜头':'替换镜头',()=>addCutaway(asset,refs.length===1?refs[0].node:null),'lib-cutaway');
    if(asset.kind!=='audio'&&addOverlay)
      button(actions,overlayMode?'添加画中画':'画中画',()=>addOverlay(asset,refs.length===1?refs[0].node:null),'lib-overlay');
    setDetail(card,false);
    if(!locations.length)return;
    const jump=button(actions,'定位',()=>{
      if(locations.length===1)return locate(locations[0].node);
      const choices=card.querySelector('.lib-choices');
      jump.setAttribute('aria-expanded',!choices);
      if(choices){choices.remove();return;}
      const menu=append(card,'div','lib-choices');
      for(const ref of locations){
        const kind=ref.node.type==='gen'?(ref.node.video?'视频尾帧':'补充参考图'):ref.node.type==='result'?'生成结果':'素材';
        button(menu,kind+' · 节点 '+String(ref.index).padStart(2,'0'),()=>locate(ref.node));
      }
      menu.scrollIntoView({block:'nearest'});
    });
    if(locations.length>1)jump.setAttribute('aria-expanded','false');
  }

  function showBatch(){
    const end=Math.min(shown+24,visible.length);
    while(shown<end)renderEntry(visible[shown++]);
    if(!toolbar.hidden)numberSelected();
    more.hidden=shown>=visible.length;
  }
  function filter(reset=true){
    closeTagEditor=null;
    const term=query.value.trim().toLowerCase();
    for(const {key,btn} of tabs)btn.setAttribute('aria-pressed',key===kind);
    favoritesBtn.setAttribute('aria-pressed',favorites);
    visible=entries.filter(({asset,clips})=>{
      if(usage.value==='used'&&!clips||usage.value==='unused'&&clips||usage.value==='multiple'&&clips<2)return false;
      const meta=info[asset.url];
      return (!kind||asset.kind===kind)&&(!favorites||meta?.favorite)&&
        (!tagFilter.value||tagsOf(asset.url).includes(tagFilter.value))&&matches(asset,term);
    });
    clear.hidden=!term&&!kind&&!favorites&&!tagFilter.value&&!usage.value;
    count.textContent=clear.hidden?'共 '+entries.length+' 件素材':visible.length+' / '+entries.length+' 件素材';
    const previous=reset?0:section.scrollTop;
    const limit=reset?0:shown;
    stopPreviews();
    list.replaceChildren();
    shown=0;
    do{showBatch();}while(shown<limit&&shown<visible.length);
    if(!visible.length)append(list,'small','note',entries.length?'没有符合条件的素材':'拖入图片、视频或音频开始创作。');
    section.scrollTop=previous;
  }
  refreshTags();
  filter();
  return ()=>{
    if(!root.isConnected||busy)return;
    entries=snapshot();
    refreshTags();
    filter(false);
  };
}
