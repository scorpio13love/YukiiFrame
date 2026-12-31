// The miniature uses the same world coordinates as the editor. Its projection
// stays fixed during a drag, even if panning expands the bounds of the scene.
const colors={text:'#bda8ff',gen:'#94f5ce',result:'#8cbffd',asset:'#e5ba85',video:'#ef9fce'};
const clamp=(n,min,max)=>Math.max(min,Math.min(n,max));
const pref='yukiiframe.navigator.v1.';

function bounds(nodes){
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(const n of nodes){
    l=Math.min(l,n.x);t=Math.min(t,n.y);
    r=Math.max(r,n.x+n.width);b=Math.max(b,n.y+n.height);
  }
  return {l,t,r,b};
}

function viewport({view,width,height}){
  const {x,y,k}=view;
  return {l:-x/k,t:-y/k,r:(width-x)/k,b:(height-y)/k};
}

function projection(scene,width,height){
  const frame=viewport(scene),box=bounds(scene.nodes);
  const l=Math.min(frame.l,box.l-30),t=Math.min(frame.t,box.t-60);
  const r=Math.max(frame.r,box.r+30),b=Math.max(frame.b,box.b+30);
  const k=Math.min((width-16)/(r-l),(height-16)/(b-t));
  return {k,x:(width-(l+r)*k)/2,y:(height-(t+b)*k)/2};
}

function paint(ctx,scene,map,width,height){
  const {k,x,y}=map;
  const index=new Map(scene.nodes.map(n=>[n.id,n]));
  ctx.clearRect(0,0,width,height);
  ctx.setLineDash([3,2]);
  ctx.strokeStyle='#94f5ce8c';
  ctx.fillStyle='#84ffcf0a';
  ctx.lineWidth=1;
  for(const group of scene.groups){
    const members=group.ids.map(id=>index.get(id)).filter(Boolean);
    if(!members.length)continue;
    const {l,t,r,b}=bounds(members);
    ctx.beginPath();
    ctx.roundRect(x+l*k-3,y+t*k-4,(r-l)*k+6,(b-t)*k+7,3);
    ctx.fill();ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineWidth=1.1;
  for(const {from,to,port} of scene.edges){
    const a=index.get(from),b=index.get(to);
    if(!a||!b)continue;
    const start=x+(a.x+a.width)*k,end=x+b.x*k;
    const top=y+(a.y+a.height/2)*k,bottom=y+(b.y+b.height/2)*k;
    const pull=clamp(Math.abs(end-start)*.5,3,20);
    ctx.strokeStyle=(port==='image'?colors.result:port==='text'?colors.text:colors.gen)+'99';
    ctx.beginPath();ctx.moveTo(start,top);
    ctx.bezierCurveTo(start+pull,top,end-pull,bottom,end,bottom);
    ctx.stroke();
  }
  // Draw selected cards last so a nearby card cannot obscure the highlight.
  for(const selected of [false,true]){
    for(const n of scene.nodes){
      if(scene.selected.has(n.id)!==selected)continue;
      const tone=colors[n.video?'video':n.type]||colors.result;
      const w=Math.max(3,n.width*k),h=Math.max(3,n.height*k);
      const left=x+(n.x+n.width/2)*k-w/2,top=y+(n.y+n.height/2)*k-h/2;
      ctx.beginPath();ctx.roundRect(left,top,w,h,Math.min(2.5,w/4,h/4));
      ctx.fillStyle=tone+(selected?'cf':'6b');ctx.fill();
      ctx.strokeStyle=selected?'#f0fff9':tone;ctx.lineWidth=selected?1.8:1;ctx.stroke();
    }
  }
  const v=viewport(scene);
  const w=Math.max(4,(v.r-v.l)*k),h=Math.max(4,(v.b-v.t)*k);
  ctx.beginPath();
  ctx.roundRect(x+(v.l+v.r)*k/2-w/2,y+(v.t+v.b)*k/2-h/2,w,h,2);
  ctx.fillStyle='#94f5ce0c';ctx.fill();
  ctx.lineWidth=1.4;ctx.strokeStyle=colors.gen;ctx.stroke();
}

// Resolve a shot by origin and take, never by file alone. Two branches can
// legitimately share the same bytes after copying a group or importing a ZIP.
export function shotUses(doc){
  const tracks=new Map();
  for(const key of ['clips','overlays','cutaways','audio']){
    for(const clip of doc.timeline?.[key]||[]){
      if(!clip.originNodeId)continue;
      if(!tracks.has(clip.originNodeId))tracks.set(clip.originNodeId,[]);
      tracks.get(clip.originNodeId).push(clip);
    }
  }
  return tracks;
}
export const usesTake=(clip,v)=>v.url===clip.url&&(clip.assetId==null||clip.assetId===v.id);

export function collectShots(doc){
  const byId=new Map(doc.nodes.map(n=>[n.id,n])),inputs=new Map(),groups=new Map(),tracks=shotUses(doc);
  for(const e of doc.edges)inputs.set(e.port+':'+e.to,byId.get(e.from));
  for(const group of doc.groups)for(const id of group.ids)groups.set(id,group.name);
  // Use the same spatial order as the full-size shot viewer, including folded groups.
  return doc.nodes.filter(n=>n.type==='result').sort((a,b)=>a.y-b.y||a.x-b.x).map((node,i)=>{
    const gen=inputs.get('result:'+node.id),versions=gen?.versions||[];
    const current=versions.find(v=>v.id===node.pinned)||versions.at(-1);
    const text=inputs.get('text:'+gen?.id)?.prompt||gen?.prompt;
    const source=inputs.get('image:'+gen?.id)?.asset?.name;
    const group=groups.get(node.id)||groups.get(gen?.id);
    const number=String(i+1).padStart(2,'0'),video=current?current.kind==='video':!!gen?.video;
    const kind=video?'视频':gen?'图片':'结果';
    const title=current?.params?.prompt||text||source||current?.name||group||(gen?kind+'镜头':'未连接生成器');
    const clips=tracks.get(node.id)||[],used=new Set();
    for(const clip of clips){
      const index=versions.findIndex(v=>usesTake(clip,v));
      if(index>=0)used.add(index+1);
    }
    const version=versions.indexOf(current)+1;
    const state=used.size?'used':current?'ready':'pending';
    const other=used.size&&!used.has(version);
    const badge=other?'其他版入轨':used.size?'已入轨':current?'有结果':'待生成';
    const cuts=[...used].sort((a,b)=>a-b).map(n=>'V'+n);
    const detail=[kind,version&&'V'+version+' / '+versions.length,
      cuts.length?'轨上 '+cuts.join('、'):clips.length?'原片段来源已变化':'',group].filter(Boolean).join(' · ');
    const search=[number,title,detail,text,badge,current?.params?.seed??gen?.seed,gen?.modelName,
      current?.name,source,...clips.map(c=>c.name)].join(' ').toLowerCase();
    return {id:node.id,number,title,detail,video,state,badge,other:!!other,search};
  });
}

const listIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h3v3H4zm0 6h3v3H4zm0 6h3v3H4zm7-11h9m-9 6h9m-9 6h9"/></svg>';

function shotIndex(entry,getDocument,onLocate){
  const box=document.createElement('dialog');
  box.id='shotFinder';
  box.setAttribute('aria-label','镜头索引');
  box.innerHTML='<div class="sf-head">'+listIcon+'<strong>镜头索引</strong><output></output>'+
    '<button type="button" aria-label="关闭镜头索引">×</button></div>'+
    '<input autofocus type="search" role="combobox" aria-label="搜索镜头" placeholder="搜索分组、提示词、模型或种子" '+
    'aria-expanded="true" aria-autocomplete="list" aria-controls="shotMatches">'+
    '<div class="sf-filters" role="group" aria-label="镜头状态"></div>'+
    '<div id="shotMatches" role="listbox" aria-label="按画布位置排列的镜头"><div></div></div>'+
    '<div class="sf-empty" hidden></div>'+
    '<div class="sf-foot"><span>↑ ↓ 选择</span><span>Enter 定位</span><span>Esc 关闭</span></div>';
  document.body.append(box);
  const input=box.querySelector('input'),count=box.querySelector('output'),list=box.querySelector('#shotMatches');
  const filters=box.querySelector('.sf-filters'),empty=box.querySelector('.sf-empty'),strip=list.firstChild;
  const height=66,mounted=new Map();
  let owner,all,rows,active,filter,timer;
  const categories={all:'全部',pending:'待生成',ready:'有结果',used:'已入轨'};
  for(const [key,label] of Object.entries(categories)){
    const b=document.createElement('button');
    b.type='button';b.dataset.filter=key;b.textContent=label;
    if(key==='ready')b.title='已有结果，尚未用于剪辑';
    if(key==='used')b.title='当前或其他版本已加入时间线';
    b.append(document.createElement('span'));
    b.onclick=()=>{filter=key;show();input.focus();};
    filters.append(b);
  }
  function dismiss(){
    box.close();
    // The map can auto-collapse behind the modal. Don't leave focus on the
    // hidden search field if the trigger is no longer visible.
    if(box.contains(document.activeElement))entry.closest('#canvas')?.focus({preventScroll:true});
  }
  function choose(shot){
    if(getDocument()===owner&&owner.nodes.some(n=>n.id===shot.id&&n.type==='result')){
      dismiss();onLocate(shot.id);
    }else refresh();
  }
  function row(shot,i){
    const b=document.createElement('button');
    b.type='button';b.tabIndex=-1;b.id='sf-option-'+i;b.dataset.id=shot.id;b.dataset.state=shot.state;
    b.className=shot.other?'sf-row sf-other':'sf-row';
    b.setAttribute('role','option');
    b.setAttribute('aria-setsize',rows.length);b.setAttribute('aria-posinset',i+1);
    b.style.top=i*height+'px';b.title=shot.title+'\n'+shot.detail;
    b.innerHTML='<span class="sf-no"></span><span class="sf-thumb" aria-hidden="true"></span>'+
      '<span class="sf-info"><strong></strong><small></small></span><span class="sf-badge"></span>';
    b.querySelector('.sf-no').textContent=shot.number;
    b.querySelector('strong').textContent=shot.title;
    b.querySelector('small').textContent=shot.detail;
    b.querySelector('.sf-badge').textContent=shot.badge;
    // Copy the existing decoder's frame. The index must never start another
    // media download or change the current playhead to get a thumbnail.
    const media=document.getElementById(shot.id)?.querySelector(shot.video?'video':'img');
    const thumb=b.querySelector('.sf-thumb');
    const w=media?.videoWidth||media?.naturalWidth,h=media?.videoHeight||media?.naturalHeight;
    if(w&&h&&(!shot.video||media.readyState>=2)){
      const canvas=document.createElement('canvas'),scale=Math.min(108/w,84/h);
      canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
      canvas.getContext('2d').drawImage(media,0,0,canvas.width,canvas.height);
      thumb.append(canvas);
    }else thumb.textContent=shot.video?'▷':'◇';
    b.onclick=()=>choose(shot);
    return b;
  }
  // Only mount the rows around the scroll window, even on a 4,096-node canvas.
  function paint(){
    if(!box.open)return;
    const first=Math.max(0,Math.floor(list.scrollTop/height)-1);
    const last=Math.min(rows.length,Math.ceil((list.scrollTop+list.clientHeight)/height)+1);
    for(const [i,b] of mounted){
      if(i<first||i>=last){b.remove();mounted.delete(i);}
    }
    for(let i=last-1;i>=first;i--){
      if(!mounted.has(i)){
        const b=row(rows[i],i);
        strip.insertBefore(b,mounted.get(i+1)||null);
        mounted.set(i,b);
      }
      mounted.get(i).setAttribute('aria-selected',String(i===active));
    }
    if(active>=first&&active<last)input.setAttribute('aria-activedescendant','sf-option-'+active);
    else input.removeAttribute('aria-activedescendant');
  }
  function highlight(i){
    active=clamp(i,0,Math.max(0,rows.length-1));
    if(active*height<list.scrollTop)list.scrollTop=active*height;
    else if((active+1)*height>list.scrollTop+list.clientHeight)list.scrollTop=(active+1)*height-list.clientHeight;
    paint();
  }
  function show(keep){
    mounted.clear();strip.replaceChildren();
    const words=input.value.trim().toLowerCase().split(/\s+/);
    const hits=all.filter(s=>words.every(word=>s.search.includes(word)));
    rows=filter==='all'?hits:hits.filter(s=>s.state===filter);
    for(const b of filters.children){
      const key=b.dataset.filter;
      b.setAttribute('aria-pressed',String(key===filter));
      b.lastChild.textContent=key==='all'?hits.length:hits.filter(s=>s.state===key).length;
    }
    count.textContent=rows.length+' 个镜头';
    empty.hidden=!!rows.length;list.hidden=!rows.length;
    empty.textContent=all.length?'没有匹配的镜头，试试其他关键词或状态':'画布中的结果节点会显示在这里';
    strip.style.height=rows.length*height+'px';
    highlight(rows.findIndex(s=>s.id===keep));
  }
  function refresh(){
    if(owner!==getDocument()){dismiss();return;}
    all=collectShots(owner);
    box.style.setProperty('--shot-max',Math.max(2,Math.min(6,all.length))*height+'px');
    show(rows?.[active]?.id);
  }
  function openShots(){
    if(document.querySelector('dialog[open]')||!getDocument())return;
    owner=getDocument();filter='all';input.value='';
    box.showModal();refresh();input.focus();
  }
  function refreshShots(){
    if(!box.open)return;
    clearTimeout(timer);timer=setTimeout(refresh,80);
  }
  input.oninput=()=>show();
  list.onscroll=paint;
  const observer=new ResizeObserver(paint);
  observer.observe(list);
  box.onkeydown=e=>{
    if(!box.open)return;
    // Enter may close the dialog before the event reaches the canvas. Keep
    // modified Enter from submitting the active generator after a lookup.
    e.stopPropagation();
    if(e.isComposing)return;
    if(e.key==='Escape'){
      e.preventDefault();dismiss();return;
    }
    const page=Math.max(1,Math.floor(list.clientHeight/height));
    const step={ArrowDown:1,ArrowUp:-1,PageDown:page,PageUp:-page}[e.key];
    if(step){
      e.preventDefault();input.focus();highlight(active+step);
    }else if(e.key==='Enter'&&e.target===input){
      e.preventDefault();if(rows[active])choose(rows[active]);
    }else if((e.ctrlKey||e.metaKey)&&['Home','End'].includes(e.key)){
      e.preventDefault();highlight(e.key==='Home'?0:rows.length-1);
    }
  };
  box.querySelector('.sf-head button').onclick=dismiss;
  box.onclick=e=>{if(e.target===box)dismiss();};
  box.onclose=()=>{
    if(box.open)return;
    clearTimeout(timer);mounted.clear();strip.replaceChildren();input.value='';
    owner=all=rows=null;
  };
  entry.onclick=openShots;
  return {openShots,refreshShots};
}

export function createNavigator({host,onMove,getDocument,onLocate}){
  host.innerHTML='<button type="button" aria-controls="minimap-plane">'+
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zm6-3v15m6-12v15"/></svg>'+
    '<span>画布导航</span><small></small>'+
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>'+
    '<canvas id="minimap-plane" tabindex="0" aria-label="小地图，点击定位，拖动或用方向键平移"></canvas>';
  const toggle=host.querySelector('button'),count=host.querySelector('small');
  const plane=host.querySelector('canvas'),ctx=plane.getContext('2d');
  let shots;
  if(getDocument&&onLocate){
    const head=document.createElement('div'),entry=document.createElement('button');
    head.className='nv-head';
    entry.type='button';entry.className='nv-shots';entry.innerHTML=listIcon+'<span>镜头</span>';
    entry.setAttribute('aria-label','镜头索引');entry.setAttribute('aria-haspopup','dialog');
    entry.title='镜头索引 · 按提示词或入轨状态查找';
    toggle.before(head);head.append(toggle,entry);
    shots=shotIndex(entry,getDocument,onLocate);
  }
  let scene,map,drag,frame,mode,open,manual=false,visible;

  function render(){
    frame=0;
    if(!scene)return;
    const {width,height,nodes,view}=scene;
    host.hidden=!nodes.length||width<260||height<165;
    if(host.hidden)return;
    const size=width<900||height<410?'compact':'wide';
    if(mode!==size){
      mode=size;
      let value;
      try{value=localStorage.getItem(pref+mode);}catch{}
      open=value==null?mode==='wide':value==='1';
      manual=false;
    }

    // Keep the navigation panel off controls near the bottom-right corner.
    // Clicking a temporarily collapsed icon reopens it without moving the graph.
    const stacked=width<425;
    const bottom=stacked?66:16;
    const collides=(w,h,gap=bottom)=>nodes.some(n=>
      view.x+n.x*view.k<width-10&&view.x+(n.x+n.width)*view.k>width-w-26&&
      view.y+n.y*view.k<height-gap+6&&view.y+(n.y+n.height)*view.k>height-gap-h-8);
    const show=!!drag||(open&&(manual||!collides(204,144)));
    if(!drag){
      let gap=show?bottom:16;
      if(!show&&collides(40,40,gap)){
        for(let y=62;y<height-60;y+=46)if(!collides(40,40,y)){gap=y;break;}
      }
      host.style.bottom=gap+'px';
      if(show)plane.style.height=Math.min(110,height-gap-48)+'px';
      if(visible!==show){
        visible=show;
        host.toggleAttribute('data-closed',!show);
        toggle.setAttribute('aria-expanded',String(show));
        toggle.title=show?'收起小地图':'展开小地图';
        toggle.setAttribute('aria-label',toggle.title);
        plane.hidden=!show;
      }
    }
    if(!show)return;
    if(count.textContent!==String(nodes.length))count.textContent=String(nodes.length);
    const w=plane.clientWidth,h=plane.clientHeight;
    if(!w||!h)return;
    const ratio=Math.min(3,window.devicePixelRatio||1);
    const pw=Math.round(w*ratio),ph=Math.round(h*ratio);
    if(plane.width!==pw||plane.height!==ph){plane.width=pw;plane.height=ph;}
    ctx.setTransform(pw/w,0,0,ph/h,0,0);
    map=drag?.map||projection(scene,w,h);
    paint(ctx,scene,map,w,h);
  }

  function schedule(){frame ||= requestAnimationFrame(render);}
  function setOpen(next){
    open=next;
    manual=next;
    try{localStorage.setItem(pref+mode,next?'1':'0');}catch{}
    schedule();
  }
  toggle.onpointerdown=e=>e.preventDefault();
  toggle.onclick=()=>setOpen(!visible);
  host.addEventListener('pointerleave',()=>{
    if(!drag&&manual&&!host.querySelector(':focus-visible')&&scene.width>=425){manual=false;schedule();}
  });
  host.addEventListener('focusout',e=>{
    if(!drag&&manual&&!host.contains(e.relatedTarget)){manual=false;schedule();}
  });
  for(const name of ['pointerdown','pointerup','pointermove','pointercancel','lostpointercapture',
                     'mousedown','mouseup','click','dblclick','contextmenu','keydown','keyup',
                     'dragstart','dragover','drop','wheel']){
    host.addEventListener(name,e=>{
      // Closing the index returns focus to its trigger. Keep command search
      // reachable there while isolating ordinary canvas shortcuts.
      if(name==='keydown'&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k')return;
      e.stopPropagation();
      if(['wheel','contextmenu','dragstart','dragover','drop'].includes(name))e.preventDefault();
    },{passive:false});
  }

  plane.onpointerdown=e=>{
    if(drag||e.button!==0||!map)return;
    e.preventDefault();
    const rect=plane.getBoundingClientRect(),v=viewport(scene);
    const px=e.clientX-rect.left,py=e.clientY-rect.top;
    const wx=(px-map.x)/map.k,wy=(py-map.y)/map.k;
    const inside=wx>=v.l&&wx<=v.r&&wy>=v.t&&wy<=v.b;
    drag={id:e.pointerId,map,rect,x:e.clientX,y:e.clientY,
      dx:inside?(v.l+v.r)/2-wx:0,dy:inside?(v.t+v.b)/2-wy:0};
    plane.setPointerCapture(e.pointerId);
  };
  function move(e,finished){
    if(!drag||drag.id!==e.pointerId)return;
    const d=drag;
    if(Math.hypot(e.clientX-d.x,e.clientY-d.y)>=3)d.moved=true;
    if(!d.moved&&!finished)return;
    const px=clamp(e.clientX-d.rect.left,0,d.rect.width);
    const py=clamp(e.clientY-d.rect.top,0,d.rect.height);
    const x=(px-d.map.x)/d.map.k+(d.moved?d.dx:0);
    const y=(py-d.map.y)/d.map.k+(d.moved?d.dy:0);
    d.last={x,y};
    if(finished)drag=null;
    onMove(x,y,finished);
    schedule();
  }
  plane.onpointermove=e=>move(e,false);
  plane.onpointerup=e=>move(e,true);
  plane.onpointercancel=plane.onlostpointercapture=e=>{
    if(drag?.id!==e.pointerId)return;
    const last=drag.last;
    drag=null;
    if(last)onMove(last.x,last.y,true);
    schedule();
  };
  plane.onkeydown=e=>{
    if(e.key==='Escape'){toggle.focus();setOpen(false);return;}
    const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(!direction)return;
    e.preventDefault();
    const v=viewport(scene),step=e.shiftKey ? .8 : .2;
    onMove((v.r+v.l)/2+direction[0]*(v.r-v.l)*step,
           (v.b+v.t)/2+direction[1]*(v.b-v.t)*step,true);
  };
  return {...shots,update(next){scene=next;schedule();}};
}
