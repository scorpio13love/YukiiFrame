const localAsset=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}\.(?:png|input\.png|mp4))$/;
const kinds={image:'图片',video:'视频',audio:'音频',text:'提示词',gen:'图片生成',film:'视频生成',result:'结果'};
const icons={
  text:'M4 7V4h16v3M12 4v16m-4 0h8',
  gen:'M10 3Q11 11 19 12Q11 13 10 21Q9 13 1 12Q9 11 10 3ZM19 2v6m-3-3h6',
  result:'M3 3h14v14H3zM7 21h14V7M7 10l2 2 4-5',
  video:'M3 5h13v14H3zM16 10l5-3v10l-5-3',
  image:'M3 4h18v16H3zM3 16l6-6 5 6 3-3 4 4M15 8h1v1h-1z',
  audio:'M3 10v4m4-8v12m5-16v20m5-15v10m4-7v4',
  branch:'M7 8v8m0-3h6q5 0 5-5M4 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M4 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0M15 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0'
};
function el(parent,tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className='fragment-'+cls;
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}
function svg(parent,tag,attributes,text){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attributes))node.setAttribute(key,value);
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}
function icon(parent,kind){
  const shape=svg(parent,'svg',{class:'fragment-icon',viewBox:'0 0 24 24','aria-hidden':'true'});
  svg(shape,'path',{d:icons[kind]});
}
function button(parent,cls,text,fn){
  const b=el(parent,'button',cls,text);
  b.type='button';
  b.onclick=fn;
  return b;
}
function type(node){
  if(node.type==='asset')return node.asset.kind;
  return node.video?'film':node.type;
}

// Use relative positions, including disconnected nodes. Dense graphs keep
// the outlines and port colours even when labels would overlap.
function diagram(parent,{nodes,edges,groups},selected){
  const board=el(parent,'div','diagram');
  const chart=svg(board,'svg',{class:'fragment-graph',viewBox:'0 0 460 206',role:'img',
    'aria-label':nodes.length+' 个节点，'+edges.length+' 条连接，'+groups.length+' 个编组'});
  const xs=nodes.map(node=>node.x),ys=nodes.map(node=>node.y);
  const left=Math.min(...xs),top=Math.min(...ys);
  const dx=Math.max(...xs)-left,dy=Math.max(...ys)-top;
  const sx=Math.min(.49,412/(dx+260)),sy=Math.min(.28,156/(dy+202));
  const w=Math.max(6,260*sx),h=Math.max(6,202*sy);
  const points=new Map(nodes.map(node=>[node.id,{
    x:230+(node.x-left-dx/2)*sx,y:103+(node.y-top-dy/2)*sy
  }]));
  for(const group of groups){
    const members=group.ids.map(id=>points.get(id)).filter(Boolean);
    if(!members.length)continue;
    const x=members.map(p=>p.x),y=members.map(p=>p.y);
    const rect=svg(chart,'rect',{class:'fragment-group',x:Math.min(...x)-w/2-9,y:Math.min(...y)-h/2-9,
      width:Math.max(...x)-Math.min(...x)+w+18,height:Math.max(...y)-Math.min(...y)+h+18,rx:10});
    svg(rect,'title',{},group.name);
  }
  for(const {from,to,port} of edges){
    const a=points.get(from),b=points.get(to);
    if(!a||!b)continue;
    const x=a.x+w/2,y=b.x-w/2,bend=Math.max(8,Math.min(42,Math.abs(y-x)/2));
    svg(chart,'path',{class:'fragment-edge','data-port':port,
      d:'M'+x+' '+a.y+' C'+(x+bend)+' '+a.y+' '+(y-bend)+' '+b.y+' '+y+' '+b.y});
  }
  for(const node of nodes){
    const {x,y}=points.get(node.id),kind=type(node),label=kinds[kind];
    const g=svg(chart,'g',{class:'fragment-node','data-selected':selected.has(node.id),
      transform:'translate('+x+' '+y+')'});
    svg(g,'title',{},(selected.has(node.id)?'所选':'关联')+' · '+label);
    svg(g,'rect',{x:-w/2,y:-h/2,width:w,height:h,rx:Math.min(w/5,h/5,8)});
    if(w>80&&h>26){
      const start=-(label.length*12+23)/2;
      svg(g,'path',{transform:'translate('+start+' -8) scale(.68)',d:icons[kind==='film'?'video':kind]});
      svg(g,'text',{x:start+23,y:4},label);
    }else if(w>=17&&h>=17){
      svg(g,'path',{transform:'translate(-7 -7) scale(.6)',d:icons[kind==='film'?'video':kind]});
    }
  }
}

// No URL from another tab is placed on an element before checking the
// local media path. Release decoders as their cards scroll out of view.
function previews(host,doc){
  const gallery=el(host,'div','gallery');
  const pending=new Map();
  function release(box){
    const player=pending.get(box);
    if(!player)return;
    pending.delete(box);
    player.onerror=player.onloadedmetadata=null;
    player.pause?.();
    player.removeAttribute('src');
    player.load?.();
    player.remove();
  }
  function show(box,asset){
    if(pending.has(box)||box.dataset.failed)return;
    const video=asset.kind==='video';
    const player=el(box,video?'video':'img');
    pending.set(box,player);
    if(video){
      player.muted=player.playsInline=true;
      player.preload='metadata';
      player.onloadedmetadata=()=>{
        if(Number.isFinite(player.duration)&&player.duration>0)player.currentTime=player.duration*.6;
      };
    }else{
      player.alt='';
      player.decoding='async';
    }
    player.onerror=()=>{
      release(box);
      box.dataset.failed='true';
      box.textContent='无法预览';
    };
    player.src=asset.url;
  }
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(isIntersecting&&target.isConnected)show(target,doc.nodes[Number(target.dataset.index)].asset);
      else release(target);
    }
  },{root:gallery});
  doc.nodes.forEach(({asset},i)=>{
    const card=el(gallery,'div','thumb');
    const name=doc.assetInfo?.[asset.url]?.name||asset.name||kinds[asset.kind];
    card.title=name;
    const box=el(card,'div','picture');
    box.dataset.index=i;
    icon(box,asset.kind);
    const caption=el(card,'div','caption');
    el(caption,'span','kind',kinds[asset.kind]);
    el(caption,'span','filename',name);
    if(asset.kind==='audio')return;
    if(typeof asset.url==='string'&&localAsset.test(asset.url))observer.observe(box);
    else box.textContent='无法预览';
  });
  return ()=>{
    observer.disconnect();
    for(const box of pending.keys())release(box);
  };
}

export function openFragmentDialog({fragment,title,confirm,close}){
  const {branch,selected,media,counts}=fragment;
  const chosen=new Set(selected);
  const related=counts.nodes-counts.selected;
  const available=!!(media?.nodes.length&&counts.media);
  let mode='branch',pending,closed=false;
  const dialog=el(document.body,'dialog');
  dialog.id='fragmentDialog';
  dialog.setAttribute('aria-labelledby','fragment-heading');
  const header=el(dialog,'header','header');
  el(header,'strong',null,'粘贴到画布').id='fragment-heading';
  const origin=el(header,'div','origin');
  el(origin,'span',null,'来自');
  const source=el(origin,'strong','source',title||'未命名项目');
  source.dir='auto';
  source.title=source.textContent;
  button(header,'close','×',dispose).ariaLabel='关闭粘贴窗口';
  const body=el(dialog,'div','body');
  const preview=el(body,'section','preview');
  const legend=el(preview,'div','legend');
  el(legend,'strong',null,'结构预览');
  el(legend,'span','selected','所选 '+counts.selected);
  el(legend,'span','related','关联 '+related);
  diagram(preview,branch,chosen);
  const mediaTitle=el(preview,'strong','media-title','所选素材与结果 · '+counts.media);
  const release=available?previews(preview,media):null;
  mediaTitle.hidden=!available;

  const choices=el(body,'section','choices');
  const options=el(choices,'div','options');
  options.setAttribute('role','group');
  options.setAttribute('aria-label','粘贴方式');
  function option(id,glyph,name,text){
    const b=button(options,'mode','',()=>select(id));
    b.dataset.mode=id;
    icon(b,glyph);
    const description=el(b,'span');
    el(description,'strong',null,name);
    el(description,'span',null,text);
    return b;
  }
  const graph=option('branch','branch','可编辑分支',related?
    '带入所选节点和 '+related+' 个关联节点':'保留所选节点和生成参数');
  const assets=option('media','image','仅素材',available?
    '把所选素材和当前结果作为独立节点':'所选节点中没有可用的素材或结果');
  assets.disabled=!available;
  const stats=el(choices,'div','stats');
  const description=el(choices,'div','detail');
  description.setAttribute('role','status');
  const error=el(dialog,'div','error');
  error.setAttribute('role','alert');
  const footer=el(dialog,'footer','footer');
  el(footer,'span','info','仅粘贴到当前画布，时间线保持不变。');
  const actions=el(footer,'div','actions');
  button(actions,'cancel','取消',dispose);
  const apply=button(actions,'apply','粘贴',submit);

  function select(value){
    if(pending||closed||(value==='media'&&!available))return;
    mode=value;
    error.textContent='';
    const editable=mode==='branch';
    graph.setAttribute('aria-pressed',String(editable));
    assets.setAttribute('aria-pressed',String(!editable));
    preview.dataset.view=mode;
    const values=editable?[counts.nodes,counts.edges,counts.groups,counts.assets]:
      [media.nodes.length,0,media.groups.length,media.assets.length];
    stats.replaceChildren();
    ['节点','连线','编组','素材'].forEach((name,i)=>{
      const stat=el(stats,'div','stat');
      el(stat,'strong',null,values[i]);
      el(stat,'span',null,name);
    });
    description.textContent=editable?
      '可带入上游依赖和结果视图。\n保留素材标签'+(counts.versions?'和 '+counts.versions+' 个生成版本':'')+'。':
      '保留素材标签。\n不带入关联节点、生成参数或历史版本。';
  }
  function dispose(){
    if(closed)return;
    closed=true;
    pending?.abort();
    release?.();
    dialog.close();
    dialog.remove();
    close?.();
  }
  async function submit(){
    if(pending||closed)return;
    pending=new AbortController();
    graph.disabled=assets.disabled=apply.disabled=true;
    error.textContent='';
    apply.textContent='校验中…';
    dialog.setAttribute('aria-busy','true');
    try{
      await confirm(mode,pending.signal);
    }catch(e){
      if(closed)return;
      pending=null;
      graph.disabled=apply.disabled=false;
      assets.disabled=!available;
      apply.textContent='粘贴';
      dialog.removeAttribute('aria-busy');
      error.textContent=e?.message||'粘贴失败，请检查素材后重试。';
      apply.focus();
      return;
    }
    pending=null;
    dispose();
  }
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();dispose();};
  dialog.onclose=dispose;
  select('branch');
  dialog.showModal();
  graph.focus({preventScroll:true});
  return {close:dispose};
}
