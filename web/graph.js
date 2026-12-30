// Document data contains stable references only. Never serialize DOM objects or binary media.
export const uid = () => crypto.randomUUID();
export const sample = 'A tiny red cabin on a snowy mountainside, pine trees, glowing windows, soft morning light, Japanese watercolor illustration';

export function addNode(doc, type, x, y, properties = {}) {
  const node = {id:uid(),type,x:Math.round(x),y:Math.round(y)};
  if (type === 'text') node.prompt = '';
  if (type === 'gen') Object.assign(node,{model:'',size:'512x512',steps:4,seed:42,strength:.65,versions:[]});
  if (type === 'result') node.pinned = null;
  Object.assign(node,properties);
  if(type==='gen'&&node.video){
    if(node.h3){
      const options=videoOptions(node);
      delete node.segment_frames;
      delete node.segments;
      delete node.image_crop;
      delete node.end_image_crop;
      Object.assign(node,options);
    }
    else setVideoFraming(node,node);
  }
  doc.nodes.push(node);
  return node;
}

export function createDocument(blank = false) {
  const doc = {schema:2,nodes:[],edges:[],groups:[],assets:[],assetInfo:{},pending:{},exports:[],timeline:null,view:null};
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

export function createBoardDocument(){
  const doc=createDocument(true);
  const scene='a single cedar cabin on a pine-covered shore, still alpine lake reflecting distant snowy peaks';
  function shot(x,y,seed,prompt,reference){
    const text=addNode(doc,'text',x,y+(reference?0:62),{prompt});
    const gen=addNode(doc,'gen',x+342,y,{seed,steps:7,size:'768x512',strength:.6});
    const result=addNode(doc,'result',x+720,y+16);
    connect(doc,text,gen);
    if(reference)connect(doc,reference,gen);
    connect(doc,gen,result);
    return result;
  }
  const lake=shot(0,270,8251,
    'Wide cinematic landscape, '+scene+', soft daylight, delicate ripples, richly textured film still');
  shot(1160,0,3682,
    'First light of dawn, '+scene+', pale turquoise water, mist rising in the valley, luminous peach sky, cinematic photography',lake);
  shot(1160,540,9137,
    'Deep indigo twilight, '+scene+', warm amber light in the cabin windows, glowing copper sunset reflections, cinematic photography',lake);
  group(doc,new Set(doc.nodes.slice(3).map(n=>n.id)),'湖畔 · 晨昏');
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

// The wire preview and the actual drop must agree, including on cycles.
export function checkConnection(doc,from,to,port=outputPort(from)) {
  if (!doc.nodes.includes(from) || !doc.nodes.includes(to)) {
    throw Error('连接的节点已更改，请重新选择');
  }
  if (!port || outputPort(from)!==port || from===to ||
      (port==='result' ? to.type!=='result' : to.type!=='gen')) {
    throw Error('端口不匹配，请连接同色端口');
  }
  if (port==='text' && to.video && !to.h3) throw Error('图生视频节点需要图片输入');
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
  return doc.edges.find(e=>e.to===to.id && e.port===port);
}

export function connect(doc,from,to,port=outputPort(from)) {
  const old = checkConnection(doc,from,to,port);
  if (old?.from===from.id) return old;
  if (old) disconnect(doc,old.id);
  const edge = {id:uid(),from:from.id,to:to.id,port};
  doc.edges.push(edge);
  return edge;
}

export function disconnect(doc,id) {
  const e = doc.edges.find(item=>item.id===id);
  if(e?.port==='image'){
    const dest=doc.nodes.find(n=>n.id===e.to);
    if(dest){delete dest.extra_images;delete dest.edit_mask;}
  }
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

// Preserve non-media slots and the identity of repeated assets. Do not
// shuffle inputs or silently remove members when an overview is stale.
export function orderGroup(doc,group,items){
  const stale=()=>{throw Error('镜头组或版本已变化，请重新打开粗剪');};
  if(!doc.groups.includes(group)||!Array.isArray(items)||items.length<2)stale();
  const nodes=new Map(doc.nodes.map(n=>[n.id,n]));
  const available=new Map();
  for(const id of group.ids){
    const asset=media(doc,nodes.get(id));
    if(asset?.url)available.set(id,asset);
  }
  const ids=items.map(item=>item.originNodeId);
  if(ids.length!==available.size||new Set(ids).size!==ids.length)stale();
  for(const item of items){
    const asset=available.get(item.originNodeId);
    if(!asset||asset.id!==item.id||asset.kind!==item.kind||asset.url!==item.url)stale();
  }
  let next=0;
  group.ids=group.ids.map(id=>available.has(id)?ids[next++]:id);
}

export function duplicate(doc,ids,dx=44,dy=54) {
  const selected = doc.nodes.filter(n=>ids.has(n.id));
  const mapping = new Map(selected.map(n=>[n.id,uid()]));
  const clones = selected.map(n=>({...structuredClone(n),id:mapping.get(n.id),x:n.x+dx,y:n.y+dy}));
  // Ordinary duplicates start an independent shot, including duplicates of a fork.
  for(const clone of clones)delete clone.shotFamily;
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
const videoSizes=['1024x576','576x1024','768x768'];
const h3Sizes=['384x224','224x384','384x384','640x384','384x640','512x512','1280x720'];
const svdControls=['motion_bucket_id','noise_aug_strength','image_fit'];
const localStill=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}(?:\.input)?\.png)$/;
const defaultCrop=c=>c?.x===.5 && c.y===.5 && c.zoom===1 && Object.keys(c).length===3;

function sizeKey({h3=false,video_size=h3?h3Sizes[0]:videoSizes[0]}){
  if(!(h3?h3Sizes:videoSizes).includes(video_size))throw Error('不支持的视频画幅');
  return video_size;
}

// Change incompatible controls only. Takes retain their own immutable settings.
export function applyVideoModel(n,m){
  if(!n.video)return;
  if(m?.kind==='H3-Video'){
    for(const key of svdControls)delete n[key];
    if(!n.h3){
      delete n.segments;
      delete n.image_crop;
      const turbo=m.turbo_available===true;
      Object.assign(n,{h3:true,turbo,steps:turbo?8:20,frames:22,fps:24,
        video_size:h3Sizes[Math.max(0,videoSizes.indexOf(n.video_size))],
        prompt:'Slow camera push in, gentle natural motion and ambient sound.'});
    }
  }else if(n.h3){
    const index=h3Sizes.indexOf(n.video_size)%3;
    for(const key of ['h3','turbo','frames','prompt','fps','video_size','segments','image_crop','end_image','end_image_crop'])delete n[key];
    if(index>0)n.video_size=videoSizes[index];
    n.steps=25;
  }
}

export function videoSize(options={}){
  // The generic generation node also has a size for still images.
  return sizeKey(options).split('x').map(Number);
}

// Start a new shot with the largest possible uncropped area of the composite.
export function compositeFraming({width,height}){
  let best=0,options;
  for(const video_size of videoSizes){
    const [w,h]=videoSize({video_size});
    const fit=Math.min(w*height,h*width)/Math.max(w*height,h*width);
    if(fit<=best)continue;
    best=fit;
    options={};
    setVideoFraming(options,{video_size,image_fit:fit===1?'cover':'contain'});
  }
  return options;
}

// Only an untouched edit can borrow its format from the generated shots.
// Match the exact take, not today's node settings or the latest result.
export function initialVideoEdit(doc,clips){
  if(doc.timeline!=null||!clips.some(c=>c.kind==='video'))return null;
  const targets={'1024x576':[1280,720],'576x1024':[720,1280],'768x768':[1080,1080]};
  const takes=new Map();
  for(const n of doc.nodes)if(n.type==='gen'&&n.video){
    for(const take of n.versions)if(take.kind==='video'&&take.params)takes.set(take.id,take);
  }
  const stills=[];
  let format;
  for(const [i,c] of clips.entries()){
    if(c.kind!=='video')continue;
    const take=takes.get(c.assetId);
    if(!take||take.url!==c.url)return null;
    const params=take.params, size=sizeKey(params);
    if(format&&format!==size)return null;
    format=size;
    const prev=clips[i-1];
    if(!c.start&&prev?.kind==='image'&&prev.url===params.url){
      const {image_crop}=videoOptions(params);
      stills.push({index:i-1,fit:params.image_fit==='contain'?'blur':'cover',crop:image_crop});
    }
  }
  // Preserve the generated 12:7 / 7:12 frame without trimming it to 16:9.
  const [width,height]=targets[format]??format.split('x').map(Number);
  return {width,height,stills};
}

function checkCrop(crop,label){
  if(!crop || typeof crop!=='object' || Array.isArray(crop) || Object.keys(crop).length!==3 ||
     !['x','y','zoom'].every(k=>Object.hasOwn(crop,k) && Number.isFinite(crop[k])) ||
     crop.x<0 || crop.x>1 || crop.y<0 || crop.y>1 || crop.zoom<1 || crop.zoom>4)
    throw Error(label+'裁剪参数无效');
}

function setVideoFraming(target,source){
  const size=sizeKey(source), {image_fit='cover',image_crop:crop}=source;
  if(image_fit!=='cover' && image_fit!=='contain')throw Error('首帧适配方式无效');
  if(crop!==undefined){
    if(image_fit!=='cover')throw Error('只有填充模式支持首帧裁剪');
    checkCrop(crop,'首帧');
  }
  // A pending request, a new node and each completed take own separate
  // crop objects. Omit legacy defaults so old projects stay unchanged.
  delete target.video_size;
  delete target.image_fit;
  delete target.image_crop;
  if(size!==videoSizes[0])target.video_size=size;
  if(image_fit==='contain')target.image_fit=image_fit;
  if(crop && !defaultCrop(crop))target.image_crop={x:crop.x,y:crop.y,zoom:crop.zoom};
}

// Each continuation shares its first frame with the preceding segment.
export function videoFrames(options){
  if(options?.h3)return 1+((options.segment_frames??options.frames??22)-1)*(options.segments??1);
  return 14+13*((options?.segments||1)-1);
}

// Keep the original settings shape when the defaults are used. Existing
// versions and in-flight tasks predate the motion controls.
export function videoOptions(source={}){
  if(source.h3){
    const {prompt='',fps=24,turbo=false,segments=1,end_image}=source;
    const frames=source.segment_frames??source.frames??22;
    const options={h3:true,fps,frames,turbo,prompt:prompt.trim()};
    setVideoFraming(options,source);
    if(!validSegments(segments))throw Error('H3 视频支持 1 至 4 段');
    if(segments>1)options.segments=segments;
    if(end_image!==undefined){
      if(typeof end_image!=='string'||!localStill.test(end_image))throw Error('请使用本机图片作为尾帧');
      options.end_image=end_image;
    }
    const tail=source.end_image_crop;
    if(tail!==undefined){
      if(!end_image)throw Error('尾帧取景需要尾帧图片');
      checkCrop(tail,'尾帧');
      if(!defaultCrop(tail))options.end_image_crop={x:tail.x,y:tail.y,zoom:tail.zoom};
    }
    return options;
  }
  const {fps=7,motion_bucket_id=127,noise_aug_strength=.02,segments}=source;
  const options={fps,motion_bucket_id,noise_aug_strength};
  setVideoFraming(options,source);
  if(validSegments(segments)&&segments>1)options.segments=segments;
  return options;
}

export function validateH3(source,{draft=false}={}){
  if(source.h3!==true||Object.hasOwn(source,'segment_frames')||svdControls.some(k=>Object.hasOwn(source,k))||
     typeof source.prompt!=='string'||[...source.prompt].length>2000)
    throw Error('请检查 H3 视频提示词和参数');
  const options=videoOptions(source);
  if(options.fps!==24||![5,22,39,56].includes(options.frames)||typeof options.turbo!=='boolean')
    throw Error('请检查 H3 视频帧率、帧数和 Turbo 设置');
  if(!draft){
    if(!options.prompt||/[<>\0]/.test(options.prompt))throw Error('请填写 H3 视频提示词，不支持标签');
    if(!Number.isInteger(source.steps)||source.steps<1||source.steps>40||options.turbo&&source.steps!==8)
      throw Error('H3 视频支持 1 至 40 步，Turbo 固定使用 8 步');
  }
  return options;
}

export function settings(doc,gen) {
  const text = source(doc,gen,'text');
  const image = source(doc,gen,'image');
  if (gen.video) {
    const options=videoOptions(gen), defaults=videoOptions();
    if(gen.h3){
      if(text)options.prompt=text.prompt?.trim()||'';
      // A disconnected node is text-only. Keep framing on the node for
      // reconnection but never submit inactive reference controls.
      if(!image){
        for(const key of ['image_crop','end_image','end_image_crop'])delete options[key];
        return {model_id:gen.model,steps:gen.steps,seed:gen.seed,...options};
      }
    }
    for(const key of Object.keys(options))if(options[key]===defaults[key])delete options[key];
    return {model_id:gen.model,steps:gen.steps,seed:gen.seed,url:media(doc,image)?.url||'',...options};
  }
  const [width,height] = gen.size.split('x').map(Number);
  return {prompt:text?.prompt.trim()||'',model_id:gen.model,steps:gen.steps,
    seed:gen.seed,width,height,...(image?{url:media(doc,image)?.url||'',strength:gen.strength}:{}),
    ...(image&&gen.edit_mask?{edit_mask:gen.edit_mask}:{}),
    ...(image&&gen.extra_images?.length?{extra_images:[...gen.extra_images]}:{})};
}

// Restored jobs can spell out defaults omitted by previous studio versions.
const settingsKeys=obj=>Object.keys(obj).filter(k=>
  !(k==='segments' && obj[k]===1) && !(k==='video_size' && obj[k]===videoSizes[0]) &&
  !(k==='image_fit' && obj[k]==='cover') &&
  !((k==='image_crop'||k==='end_image_crop') && defaultCrop(obj[k])));

// Compare JSON settings by value even after a serializer has reordered keys.
export function sameSettings(a,b) {
  if (a===b) return true;
  if (!a || !b || typeof a!=='object' || typeof b!=='object') return false;
  if (Array.isArray(a)!==Array.isArray(b) || (Array.isArray(a) && a.length!==b.length)) return false;
  const keys=settingsKeys(a);
  return keys.length===settingsKeys(b).length &&
    keys.every(key=>Object.hasOwn(b,key) && sameSettings(a[key],b[key]));
}

export function selectionTargets(doc,ids) {
  const nodes=new Map(doc.nodes.map(n=>[n.id,n]));
  const targets=new Set();
  for (const id of ids) {
    const n=nodes.get(id);
    const gen=n?.type==='result' && n.pinned==null ? source(doc,n,'result') : n;
    if (gen?.type==='gen') targets.add(gen);
  }
  return [...targets];
}

export function planSelection(doc,targets,{force=false,isBusy=()=>false}={}) {
  const nodes=new Map(doc.nodes.map(n=>[n.id,n]));
  // A target may first appear as an ancestor of another selected shot.
  const selected=new Set(targets);
  for (const n of selected) {
    if (n?.type!=='gen' || nodes.get(n.id)!==n) throw Error('请选择画布上的生成节点');
  }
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
  // Each generator has just one image port. Stop at an asset or a specific take.
  function dependency(gen,seen) {
    const links=inputs(gen,gen.video&&!gen.h3?['image']:['text','image']);
    const text=links.get('text'), image=links.get('image');
    if(gen.video&&gen.h3){
      if(text&&text.type!=='text')throw Error('H3 提示词需要文本节点');
      validateH3(text?{...gen,prompt:text.prompt}:gen);
    }
    if (!gen.video && (text?.type!=='text' || typeof text.prompt!=='string' || !text.prompt.trim())) {
      throw Error('请为分支中的图片生成节点连接并填写提示词');
    }
    if (!image) {
      if (gen.video&&!gen.h3) throw Error('图生视频需要连接一张图片');
      return null;
    }
    if (image.type==='asset') {
      if (image.asset?.kind!=='image' || !hasUrl(image.asset)) throw Error('请输入有效的静态图片素材');
      return null;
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
    return locked ? null : upstream;
  }
  const planned=new Map();
  for (const root of selected) {
    const seen=new Set(), chain=[];
    let gen=root;
    while (gen && !planned.has(gen)) {
      try {
        if (isBusy(gen)) throw Error(selected.has(gen) ? '所选节点仍在生成，请等待完成' :
          '上游仍在生成，请等待完成或先锁定一个版本');
        seen.add(gen.id);
        chain.push(gen);
        gen=dependency(gen,seen);
      } catch (error) {
        error.nodeId=gen.id;
        throw error;
      }
    }
    // Propagate changes only along live edges, including shared ancestors
    // already scheduled by an earlier target.
    let changed=planned.get(gen)?.run;
    for (const node of chain.reverse()) {
      const target=selected.has(node), latest=node.versions?.at(-1);
      let reason;
      if (force && target) reason='强制生成';
      else if (changed) reason='上游将更新';
      else if (!hasUrl(latest)) reason='尚无结果';
      else if (!sameSettings(latest.params,settings(doc,node))) reason='参数已变化';
      else if (!sameSourceCut(doc,node,latest)) reason='原选段已变化';
      changed=reason!==undefined;
      planned.set(node,{node,run:changed,target,reason:reason??'复用已有结果'});
    }
  }
  return [...planned.values()];
}

export function planBranch(doc,target,isBusy=()=>false) {
  return planSelection(doc,[target],{force:true,isBusy:n=>n!==target && isBusy(n)})
    .filter(step=>step.run).map(step=>step.node);
}

export function remember(doc,asset) {
  if (!doc.assets.some(a=>a.url===asset.url)) doc.assets.push(asset);
}

// A picked take stays addressable even when its result follows a newer
// version. A filename or the generator's current settings cannot identify it.
export function videoTake(doc,asset,origin){
  const lookup=gen=>gen?.video&&gen.versions?.find(v=>v.kind==='video'&&v.id===asset.id&&v.url===asset.url);
  if(!asset?.id||asset.kind!=='video')return;
  const direct=lookup(origin?.type==='gen'?origin:source(doc,origin,'result'));
  if(direct)return direct;
  const found=doc.nodes.filter(n=>n.type==='gen').map(lookup).filter(Boolean);
  if(found.length===1)return found[0];
}

export function selectedVideo(doc,frame){
  const s=frame?.selection;
  if(!s||!frame.assetId||!Number.isFinite(frame.time)||frame.time<0||
     ![s.start,s.end].every(Number.isFinite)||s.start<0||s.end<=s.start||
     ![s.first,s.last].every(Number.isSafeInteger)||s.first<0||s.first>s.last)return;
  return videoById(doc,frame.assetId,s.originNodeId);
}

function localVideo(v){
  return v?.kind==='video'&&typeof v.id==='string'&&v.id&&typeof v.url==='string'&&
    /^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}\.mp4)$/.test(v.url);
}

// One choice per file. Prefer a visible canvas origin for locating the edit.
export function joinCandidates(doc,original){
  const choices=new Map();
  function offer(v,n){
    if(!localVideo(v)||v.url===original||choices.has(v.url))return;
    choices.set(v.url,{id:v.id,url:v.url,kind:'video',name:v.name,originNodeId:n?.id});
  }
  for(const n of doc.nodes)offer(media(doc,n),n);
  // An in-flight render can change the visible take while the picker is
  // open. Keep its older siblings linked to the same result card.
  for(const n of doc.nodes)if(n.type==='result'){
    const gen=source(doc,n,'result');
    if(gen?.video)for(const v of gen.versions)offer(v,n);
  }
  for(const v of doc.assets)offer(v);
  for(const n of doc.nodes)if(n.type==='gen'&&n.video)for(const v of n.versions)offer(v);
  return [...choices.values()];
}

function videoById(doc,assetId,originNodeId){
  const files=new Map();
  function consider(v){
    if(v?.id===assetId&&localVideo(v))files.set(v.url,v);
  }
  for(const v of doc.assets)consider(v);
  for(const n of doc.nodes){
    if(n.type==='asset')consider(n.asset);
    if(n.type==='gen'&&n.video)for(const v of n.versions)consider(v);
  }
  if(files.size!==1)return;
  const [asset]=files.values();
  const origin=doc.nodes.find(n=>n.id===originNodeId);
  const current=origin&&media(doc,origin);
  const gen=origin?.type==='result'?source(doc,origin,'result'):null;
  const matches=v=>v?.id===asset.id&&v.url===asset.url&&v.kind===asset.kind;
  return {asset,origin:matches(current)||gen?.versions?.some(matches)?origin:null};
}

// Jobs may finish after a rewire. Capture only the cut that supplied the
// actual conditioning frame and keep it out of model parameters.
export function continuationCut(frame){
  const s=frame?.selection;
  if(!s||typeof frame.assetId!=='string'||!frame.assetId||frame.assetId.length>256||
     !Number.isSafeInteger(s.last)||s.last<0||s.index!==s.last||
     ![s.start,s.end,frame.time].every(Number.isFinite)||
     !(0<=s.start&&s.start<=frame.time&&frame.time<s.end)||s.start>86400||s.end>1e9)return null;
  const cut={assetId:frame.assetId,start:s.start,end:s.end};
  if(typeof s.originNodeId==='string'&&s.originNodeId&&s.originNodeId.length<=256)cut.originNodeId=s.originNodeId;
  return cut;
}

function sameCut(a,b){
  // A second card for the same source can have a different originNodeId.
  return a===b||!!(a&&b&&a.assetId===b.assetId&&a.start===b.start&&a.end===b.end);
}

function recordedCut(doc,take){
  if(take.sourceCut!==undefined)return take.sourceCut;
  // Legacy takes did not retain marks. Identical PNGs can come from
  // completely different footage. Don't infer a cut if those disagree.
  let cut=null;
  for(const n of doc.nodes){
    if(n.type!=='asset'||n.asset?.kind!=='image'||n.asset.url!==take.params?.url)continue;
    const other=continuationCut(n.frameSource);
    if(!other||(cut&&!sameCut(cut,other)))return null;
    cut=other;
  }
  return cut;
}

export function sameSourceCut(doc,gen,take){
  if(!gen.video)return true;
  const input=source(doc,gen,'image');
  const current=continuationCut(input?.frameSource);
  return sameCut(recordedCut(doc,take),current);
}

export function shotJoin(doc,take){
  if(take?.kind!=='video'||!take.params?.url)return;
  const plan=cutSource(doc,recordedCut(doc,take));
  const fps=take.params.fps??7;
  if(!plan||!Number.isInteger(fps)||(take.params.h3?fps!==24:fps<4||fps>14))return;
  return {...plan,fps};
}

export function cutSource(doc,cut){
  if(!cut||typeof cut.assetId!=='string'||![cut.start,cut.end].every(Number.isFinite)||
     cut.start<0||cut.start>86400||cut.end<=cut.start)return;
  const {start,end,assetId,originNodeId}=cut;
  const found=videoById(doc,assetId,originNodeId);
  if(!found)return;
  const {asset,origin}=found;
  const source={kind:'video',id:asset.id,url:asset.url,name:asset.name,originNodeId:origin?.id};
  return {source,start,end};
}

export function record(doc,gen,job,params,motion=false,sourceCut) {
  const kind=job.video_url?'video':'image';
  const seed=job.seed??params?.seed;
  let name='Seed '+seed+' · '+job.id.slice(0,6);
  if(kind==='video'){
    // A completed prefix can be shorter than the request. Keep the starting
    // seed and the actual length without changing the shared pending settings.
    const segments=validSegments(job.segments)?job.segments:params?.segments;
    params={...params,seed};
    if(params.h3||job.h3){
      Object.assign(params,videoOptions({...params,...job}));
      name='H3'+(params.turbo?' Turbo':'')+' · '+videoFrames(params)+' 帧 · '+name;
    }else setVideoFraming(params,{...params,...job});
    // Same-seed takes should remain distinguishable in the asset library.
    if(motion){
      const options=videoOptions(params);
      name='运动 '+options.motion_bucket_id+' · 扰动 '+options.noise_aug_strength+' · '+name;
    }
    if(validSegments(segments)&&segments>1){
      params.segments=segments;
      name+=' · '+segments+' 段';
    }else delete params.segments;
  }
  const entry={id:job.id,name,url:job.video_url||job.image_url,kind,params};
  if(kind==='video'&&sourceCut!==undefined)entry.sourceCut=sourceCut?{...sourceCut}:null;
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
