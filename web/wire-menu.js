import * as G from './graph.js';

// A shared prompt often spans several cards in a horizontal chain. Keep its
// long branch visible and clickable above the row, using only its endpoints
// so moving one node does not invalidate the entire canvas.
export function promptRoute(a,b,from,to){
  if(b.x-a.x<560||Math.abs(from.y-to.y)>220)return;
  const y=Math.min(from.y,to.y)-34;
  return `M ${a.x} ${a.y} C ${a.x+62} ${a.y} ${a.x+12} ${y} ${a.x+78} ${y} `+
    `L ${b.x-78} ${y} C ${b.x-12} ${y} ${b.x-62} ${b.y} ${b.x} ${b.y}`;
}

// An image pass has both a generation card and a result socket. Inspect both
// ends before offering an insertion, then recheck them when the menu is used.
export function insertion(doc,edge){
  if(!edge||!doc.edges.includes(edge))return;
  const from=doc.nodes.find(n=>n.id===edge.from);
  const to=doc.nodes.find(n=>n.id===edge.to);
  if(!from||!to)return;
  if(edge.port==='text'){
    if(to.video||G.source(doc,to,'image'))return;
    return '插入首轮生图';
  }
  if(edge.port==='result'&&(from.video||to.pinned!=null))return;
  return '插入图生图';
}

export function wireDraft(doc){
  return {...doc,nodes:doc.nodes.slice(),edges:doc.edges.slice()};
}

export function applyWiring(doc,draft){
  if(draft.nodes.length>4096||draft.edges.length>8192)throw Error('节点或连线数量超过项目上限');
  doc.nodes=draft.nodes;
  doc.edges=draft.edges;
}

// Keep neighboring shots stationary. Shift the downstream branch only when
// it has a clear landing and no group crosses the proposed cut.
function openGap(doc,from,to,measure,available,height){
  const start=from.x+measure(from).w+76,width=790;
  const fallback=()=>({point:available(start,from.y,width,height),move:[],dx:0});
  if(to.x<=from.x)return fallback();
  const dx=Math.max(0,start+width-to.x);
  const moving=new Set();
  if(dx){
    const outputs=new Map();
    for(const edge of doc.edges){
      if(!outputs.has(edge.from))outputs.set(edge.from,[]);
      outputs.get(edge.from).push(edge.to);
    }
    moving.add(to.id);
    for(const id of moving)for(const next of outputs.get(id)||[])moving.add(next);
    for(const g of doc.groups){
      const moved=g.ids.filter(id=>moving.has(id));
      if(moved.length&&moved.length!==g.ids.length)return fallback();
    }
  }
  const move=[],fixed=[];
  for(const card of doc.nodes){
    if(moving.has(card.id))move.push(card);
    else fixed.push({...measure(card),x:card.x,y:card.y});
  }
  const blocked=(x,y,w,h)=>fixed.some(r=>
    r.x<x+w+24&&r.x+r.w+24>x&&r.y<y+h+24&&r.y+r.h+24>y);
  if(blocked(start,from.y,width-40,height))return fallback();
  for(const card of move){
    const {w,h}=measure(card);
    if(card.x<to.x||blocked(card.x+dx,card.y,w,h))return fallback();
  }
  return {point:[start,from.y],move,dx};
}

export function insertPass(doc,edge,initializeModel,measure,available){
  if(!insertion(doc,edge))throw Error('连线已变化，请重新选择');
  const draft=wireDraft(doc);
  const from=doc.nodes.find(n=>n.id===edge.from),to=doc.nodes.find(n=>n.id===edge.to);
  const upstream=from.type==='result'?G.source(doc,from,'result'):from;
  const prompt=edge.port==='text'?from:G.source(doc,upstream,'text')||G.source(doc,to,'text');
  const output=edge.port==='result';
  const pass=G.addNode(draft,'gen',0,0,{video:false});
  initializeModel(pass);
  const still=G.addNode(draft,'result',0,0);
  const text=prompt||G.addNode(draft,'text',0,0);
  G.connect(draft,text,pass);
  if(output){
    // Keep the downstream result card and all its consumers. A locked
    // result is excluded by insertion(), so no pinned take is discarded.
    G.connect(draft,from,still);
    G.connect(draft,still,pass);
    G.connect(draft,pass,to);
  }else{
    if(edge.port==='image')G.connect(draft,from,pass);
    G.connect(draft,pass,still);
    // On a prompt wire retain the existing prompt for both passes.
    G.connect(draft,still,to);
  }

  const {point:[x,y],move,dx}=openGap(doc,from,to,measure,available,prompt?520:860);
  const [left,right]=output?[still,pass]:[pass,still];
  Object.assign(left,{x,y});
  Object.assign(right,{x:x+395,y});
  if(!prompt)Object.assign(text,{x,y:y+535});
  applyWiring(doc,draft);
  for(const n of move)n.x+=dx;
  return pass;
}
