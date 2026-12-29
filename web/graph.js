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

export function createFilmDocument(){
  const doc=createDocument();
  const still=doc.nodes[2];
  const video=addNode(doc,'gen',1180,2,{video:true,steps:25});
  const result=addNode(doc,'result',1570,2);
  connect(doc,still,video);
  connect(doc,video,result);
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
  if (!doc.nodes.includes(from) || !doc.nodes.includes(to)) {
    throw Error('连接的节点已更改，请重新选择');
  }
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

const validSegments=n=>Number.isInteger(n)&&n>=1&&n<=4;

// Each continuation shares its first frame with the preceding segment.
export function videoFrames(options){
  return 14+13*((options?.segments||1)-1);
}

// Keep the original settings shape when the defaults are used. Existing
// versions and in-flight tasks predate the motion controls.
export function videoOptions({fps=7,motion_bucket_id=127,noise_aug_strength=.02,image_fit,segments}={}){
  const options={fps,motion_bucket_id,noise_aug_strength};
  if(image_fit==='contain')options.image_fit=image_fit;
  if(validSegments(segments)&&segments>1)options.segments=segments;
  return options;
}

export function settings(doc,gen) {
  const text = source(doc,gen,'text');
  const image = source(doc,gen,'image');
  if (gen.video) {
    const options=videoOptions(gen), defaults=videoOptions();
    for(const key of Object.keys(options))if(options[key]===defaults[key])delete options[key];
    return {model_id:gen.model,steps:gen.steps,seed:gen.seed,url:media(doc,image)?.url||'',...options};
  }
  const [width,height] = gen.size.split('x').map(Number);
  return {prompt:text?.prompt.trim()||'',model_id:gen.model,steps:gen.steps,
    seed:gen.seed,width,height,...(image?{url:media(doc,image)?.url||'',strength:gen.strength}:{})};
}

// An imported single-segment version can spell out the legacy default.
const settingsKeys=obj=>Object.keys(obj).filter(k=>k!=='segments'||obj[k]!==1);

// Compare JSON settings by value even after a serializer has reordered keys.
export function sameSettings(a,b) {
  if (a===b) return true;
  if (!a || !b || typeof a!=='object' || typeof b!=='object') return false;
  if (Array.isArray(a)!==Array.isArray(b) || (Array.isArray(a) && a.length!==b.length)) return false;
  const keys=settingsKeys(a);
  return keys.length===settingsKeys(b).length &&
    keys.every(key=>Object.hasOwn(b,key) && sameSettings(a[key],b[key]));
}

export function planBranch(doc,target,isBusy=()=>false) {
  if (target?.type!=='gen' || !doc.nodes.includes(target)) throw Error('请选择画布上的生成节点');
  const nodes=new Map(doc.nodes.map(n=>[n.id,n]));
  const incoming=new Map();
  for (const edge of doc.edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to,[]);
    incoming.get(edge.to).push(edge);
  }
  // Validate only this branch, so unrelated unfinished nodes never block a run.
  function inputs(n,ports) {
    const result=new Map();
    for (const {port,from} of incoming.get(n.id)||[]) {
      if (!ports.includes(port)) throw Error('不支持该输入端口，请检查分支连线');
      if (result.has(port)) throw Error('同一输入端口存在多条连线，请只保留一个来源');
      if (!nodes.has(from)) throw Error('分支缺少输入节点，请重新连接');
      result.set(port,nodes.get(from));
    }
    return result;
  }
  const hasUrl=v=>typeof v?.url==='string' && !!v.url.trim();
  const seen=new Set(), chain=[];
  // Each generator has just one image port. Stop at an asset or a specific take.
  let gen=target;
  while (true) {
    seen.add(gen.id);
    chain.push(gen);
    const links=inputs(gen,gen.video?['image']:['text','image']);
    const text=links.get('text'), image=links.get('image');
    if (!gen.video && (text?.type!=='text' || typeof text.prompt!=='string' || !text.prompt.trim())) {
      throw Error('请为分支中的图片生成节点连接并填写提示词');
    }
    if (!image) {
      if (gen.video) throw Error('图生视频需要连接一张图片');
      break;
    }
    if (image.type==='asset') {
      if (image.asset?.kind!=='image' || !hasUrl(image.asset)) throw Error('请输入有效的静态图片素材');
      break;
    }
    if (image.type!=='result') throw Error('图片输入仅支持静态图片素材或图片生成结果');
    const upstream=inputs(image,['result']).get('result');
    const locked=image.pinned!=null;
    if (upstream?.type!=='gen') throw Error('图片结果缺少上游生成节点，请重新连接');
    if (seen.has(upstream.id)) throw Error('分支存在循环，请断开循环连线后重试');
    const versions=upstream.versions||[];
    const take=locked?versions.find(v=>v.id===image.pinned):versions.at(-1);
    if (locked && !hasUrl(take)) throw Error('锁定的图片版本已缺失，请重新选择版本');
    if (upstream.video || (take?.kind && take.kind!=='image')) throw Error('图片输入不支持视频或音频结果');
    if (locked) break;
    // The first take of a running batch can already match the current settings.
    if (isBusy(upstream)) throw Error('上游仍在生成，请等待完成或先锁定一个版本');
    gen=upstream;
  }
  const plan=[];
  for (const n of chain.reverse()) {
    const latest=n.versions?.at(-1);
    // Once an ancestor runs the next input URL will change, even if the cached
    // settings still match the current (soon to be replaced) upstream version.
    if (n===target || plan.length || !hasUrl(latest) || !sameSettings(latest.params,settings(doc,n))) {
      plan.push(n);
    }
  }
  return plan;
}

export function remember(doc,asset) {
  if (!doc.assets.some(a=>a.url===asset.url)) doc.assets.push(asset);
}
export function record(doc,gen,job,params) {
  const kind=job.video_url?'video':'image';
  const seed=job.seed??params?.seed;
  let name='Seed '+seed+' · '+job.id.slice(0,6);
  if(kind==='video'){
    // A completed prefix can be shorter than the request. Keep the starting
    // seed and the actual length without changing the shared pending settings.
    const segments=validSegments(job.segments)?job.segments:params?.segments;
    params={...params,seed};
    if(validSegments(segments)&&segments>1){
      params.segments=segments;
      name+=' · '+segments+' 段';
    }else delete params.segments;
  }
  const entry={id:job.id,name,url:job.video_url||job.image_url,kind,params};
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
