// The URL identifies one immutable piece of media, even when its clips have
// different names and IDs. A history item can also enter a timeline directly.
const kinds={image:'图片',video:'视频',audio:'音频'};
function collect(doc,media){
  const index=new Map();
  function add(asset){
    if(!asset?.url||!Object.hasOwn(kinds,asset.kind))return;
    if(!index.has(asset.url))index.set(asset.url,{asset,refs:[],clips:0});
    return index.get(asset.url);
  }
  doc.assets.forEach(add);
  doc.nodes.forEach((node,i)=>{
    const entry=add(media(doc,node));
    if(entry)entry.refs.push({node,index:i+1});
  });
  for(const track of [doc.timeline?.clips,doc.timeline?.audio]){
    for(const {url,kind,name,assetId} of track||[]){
      const entry=add({url,kind,name,id:assetId});
      if(entry)entry.clips++;
    }
  }
  return [...index.values()].reverse();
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

export function openLibrary({section,doc,openImport,putAsset,toCut,locate,media,preview,commit,notify}){
  const entries=collect(doc,media);
  const info=doc.assetInfo??={};
  const root=append(section,'div','library');
  const header=append(root,'div','lib-head');
  const bar=append(header,'div','lib-bar');
  const query=append(bar,'input');
  query.type='search';
  query.placeholder='搜索名称或别名';
  query.setAttribute('aria-label','搜索素材');
  button(bar,'导入本地素材',openImport,'lib-import');
  const filters=append(header,'div','lib-filters');
  const counts=append(header,'div','lib-counts');
  const count=append(counts,'small');
  count.setAttribute('role','status');
  const clear=button(counts,'清除筛选',()=>{query.value='';kind='';favorites=false;filter();});
  const list=append(root,'div','lib-list');
  const more=button(root,'显示更多',()=>showBatch());
  let kind='',favorites=false,visible=[],shown=0;
  const tabs=Object.entries({'':'全部',...kinds}).map(([key,label])=>{
    const btn=button(filters,label,()=>{kind=key;filter();});
    return {key,btn};
  });
  const favoritesBtn=button(filters,'★ 收藏',()=>{favorites=!favorites;filter();});
  favoritesBtn.setAttribute('aria-label','只看收藏');
  query.oninput=filter;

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
    const holder=image?button(card,'',()=>preview(asset.url),'lib-preview'):card;
    const player=append(holder,image?'img':asset.kind,'lib-media');
    if(image){
      player.alt=name;
      player.draggable=false;
      player.decoding='async';
    }else{
      player.setAttribute('aria-label',name);
      player.controls=true;
      player.preload='metadata';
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
    if(Object.keys(next).length)info[url]=next;
    else delete info[url];
    commit();
  }

  function renderEntry({asset,refs,clips}){
    const {url}=asset;
    const original=asset.name||kinds[asset.kind];
    let name=info[url]?.name||original;
    const card=append(list,'article','item lib-card');
    renderPreview(card,asset,name);
    const heading=append(card,'div','lib-heading');
    const title=append(heading,'strong','lib-title',name);
    title.title=original===name?name:name+' · '+original;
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
    append(card,'small',null,kinds[asset.kind]+'  ·  画布 '+refs.length+' 处  ·  时间线 '+clips+' 段');
    const actions=append(card,'div','row lib-actions');
    button(actions,'放到画布',()=>putAsset(asset,false));
    button(actions,'加入时间线',()=>toCut(asset));
    if(!refs.length)return;
    const jump=button(actions,'定位',()=>{
      if(refs.length===1)return locate(refs[0].node);
      const choices=card.querySelector('.lib-choices');
      jump.setAttribute('aria-expanded',!choices);
      if(choices){choices.remove();return;}
      const menu=append(card,'div','lib-choices');
      for(const ref of refs){
        const kind=ref.node.type==='result'?'生成结果':'素材';
        button(menu,kind+' · 节点 '+String(ref.index).padStart(2,'0'),()=>locate(ref.node));
      }
      menu.scrollIntoView({block:'nearest'});
    });
    if(refs.length>1)jump.setAttribute('aria-expanded','false');
  }

  function showBatch(){
    const end=Math.min(shown+24,visible.length);
    while(shown<end)renderEntry(visible[shown++]);
    more.hidden=shown>=visible.length;
  }
  function filter(reset=true){
    const term=query.value.trim().toLowerCase();
    for(const {key,btn} of tabs)btn.setAttribute('aria-pressed',key===kind);
    favoritesBtn.setAttribute('aria-pressed',favorites);
    visible=entries.filter(({asset})=>{
      const meta=info[asset.url];
      return (!kind||asset.kind===kind)&&(!favorites||meta?.favorite)&&
        (!term||[asset.name,meta?.name].some(text=>text?.toLowerCase().includes(term)));
    });
    clear.hidden=!term&&!kind&&!favorites;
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
  filter();
}
