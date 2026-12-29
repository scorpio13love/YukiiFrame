// Document data contains stable references only. Never serialize DOM objects or binary media.
export const uid = () => crypto.randomUUID();
export const sample = 'A tiny red cabin on a snowy mountainside, pine trees, glowing windows, soft morning light, Japanese watercolor illustration';

export function addNode(doc, type, x, y, properties = {}) {
  const node = {id:uid(),type,x:Math.round(x),y:Math.round(y)};
  if (type === 'text') node.prompt = '';
  if (type === 'gen') Object.assign(node,{model:'',size:'512x512',steps:4,seed:42,strength:.65,versions:[]});
  if (type === 'result') node.pinned = null;
  Object.assign(node,properties);
  doc.nodes.push(node);
  return node;
}

export function createDocument(blank = false) {
  const doc = {schema:2,nodes:[],edges:[],groups:[],assets:[],timeline:null,view:null};
  if (!blank) {
    const text = addNode(doc,'text',0,58,{id:'textNode',prompt:sample});
    const gen = addNode(doc,'gen',365,0,{id:'genNode'});
    const result = addNode(doc,'result',750,2,{id:'imageNode'});
    connect(doc,text,gen);
    connect(doc,gen,result);
  }
  return doc;
}

export function source(doc,target,port) {
  if (!target) return null;
  const edge = doc.edges.find(e=>e.to===target.id && e.port===port);
  return edge ? doc.nodes.find(n=>n.id===edge.from) : null;
}

export function outputPort(node) {
  if (node.type==='text') return 'text';
  if (node.type==='gen') return 'result';
  if (node.type==='result' || node.asset?.kind==='image') return 'image';
  return null;
}

export function connect(doc,from,to,port=outputPort(from)) {
  if (!port || outputPort(from)!==port || from===to ||
      (port==='result' ? to.type!=='result' : to.type!=='gen')) {
    throw Error('端口不匹配，请连接同色端口');
  }
  if (port==='text' && to.video) throw Error('图生视频节点需要图片输入');
  if ((from.type==='result' && source(doc,from,'result')?.video) ||
      (from.video && doc.edges.some(e=>e.from===to.id))) {
    throw Error('视频不可作为图片输入，请先断开图片连线');
  }
  // The destination port is single-valued. Validate before replacing its old edge.
  const visited = new Set([to.id]);
  for (const id of visited) {
    if (id === from.id) throw Error('连接会形成循环，请把结果固定为独立图片再使用');
    for (const e of doc.edges) if (e.from===id) visited.add(e.to);
  }
  const old = doc.edges.find(e=>e.to===to.id && e.port===port);
  if (old?.from===from.id) return old;
  if (old) disconnect(doc,old.id);
  const edge = {id:uid(),from:from.id,to:to.id,port};
  doc.edges.push(edge);
  return edge;
}

export function disconnect(doc,id) {
  const e = doc.edges.find(item=>item.id===id);
  if (e?.port==='result') {
    const dest = doc.nodes.find(n=>n.id===e.to);
    if (dest) dest.pinned = null;
  }
  doc.edges = doc.edges.filter(e=>e.id!==id);
}

export function removeNodes(doc,ids) {
  for (const e of doc.edges) if (ids.has(e.from)||ids.has(e.to)) disconnect(doc,e.id);
  doc.nodes = doc.nodes.filter(n=>!ids.has(n.id));
  doc.groups = doc.groups.filter(g=>{
    g.ids = g.ids.filter(id=>!ids.has(id));
    return g.ids.length>=2;
  });
}

export function group(doc,ids,name='镜头组') {
  doc.groups = doc.groups.filter(g=>{
    g.ids = g.ids.filter(id=>!ids.has(id));
    return g.ids.length>=2;
  });
  if (ids.size>=2) doc.groups.push({id:uid(),name,ids:[...ids]});
}

export function duplicate(doc,ids,dx=44,dy=54) {
  const selected = doc.nodes.filter(n=>ids.has(n.id));
  const mapping = new Map(selected.map(n=>[n.id,uid()]));
  const clones = selected.map(n=>({...structuredClone(n),id:mapping.get(n.id),x:n.x+dx,y:n.y+dy}));
  doc.nodes.push(...clones);
  // Keep the incoming dependencies, never rewire an original downstream consumer.
  for (const e of doc.edges.slice()) if (mapping.has(e.to)) {
    doc.edges.push({...e,id:uid(),from:mapping.get(e.from)??e.from,to:mapping.get(e.to)});
  }
  for (const g of doc.groups.slice()) if (g.ids.every(id=>ids.has(id))) {
    doc.groups.push({...g,id:uid(),ids:g.ids.map(id=>mapping.get(id))});
  }
  return clones;
}

export function version(doc,result) {
  const gen=source(doc,result,'result');
  if (!gen) return null;
  return gen.versions.find(v=>v.id===result.pinned) ?? gen.versions.at(-1);
}

export function media(doc,n) {
  if (!n) return null;
  if (n.type==='asset') return n.asset;
  if (n.type!=='result') return null;
  const v=version(doc,n);
  if (!v) return null;
  return {id:v.id,kind:v.kind||'image',url:v.url,name:v.name};
}

export function settings(doc,gen) {
  const text = source(doc,gen,'text');
  const image = source(doc,gen,'image');
  if (gen.video) return {model_id:gen.model,steps:gen.steps,seed:gen.seed,url:media(doc,image)?.url||''};
  const [width,height] = gen.size.split('x').map(Number);
  return {prompt:text?.prompt.trim()||'',model_id:gen.model,steps:gen.steps,
    seed:gen.seed,width,height,...(image?{url:media(doc,image)?.url||'',strength:gen.strength}:{})};
}

export function remember(doc,asset) {
  if (!doc.assets.some(a=>a.url===asset.url)) doc.assets.push(asset);
}
export function record(doc,gen,job,params) {
  const kind=job.video_url?'video':'image';
  const entry={id:job.id,name:'Seed '+job.seed+' · '+job.id.slice(0,6),url:job.video_url||job.image_url,kind,params};
  if (!gen.versions.some(v=>v.id===job.id)) gen.versions.push(entry);
  remember(doc,{id:entry.id,name:entry.name,kind,url:entry.url});
}

export class Revisions {
  constructor(){this.undo=[];this.redo=[];}
  push(snapshot,key='') {
    if (snapshot===this.undo.at(-1)) return;
    const now=Date.now();
    if (!key || this.lastKey!==key || now-this.lastTime>600) this.undo.push(snapshot);
    this.lastTime=now;
    this.lastKey=key;
    if (this.undo.length>60) this.undo.shift();
    this.redo.length=0;
  }
  move(direction,current) {
    this.lastKey='';
    const value=this[direction].pop();
    if (!value) return;
    this[direction==='undo'?'redo':'undo'].push(current);
    return JSON.parse(value);
  }
}
