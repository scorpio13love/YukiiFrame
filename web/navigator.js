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

export function createNavigator({host,onMove}){
  host.innerHTML='<button type="button" aria-controls="minimap-plane">'+
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zm6-3v15m6-12v15"/></svg>'+
    '<span>画布导航</span><small></small>'+
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>'+
    '<canvas id="minimap-plane" tabindex="0" aria-label="小地图，点击定位，拖动或用方向键平移"></canvas>';
  const toggle=host.querySelector('button'),count=host.querySelector('small');
  const plane=host.querySelector('canvas'),ctx=plane.getContext('2d');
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
  return {update(next){scene=next;schedule();}};
}
