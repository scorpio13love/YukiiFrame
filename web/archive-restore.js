import {uid,media,source,videoOptions,validateH3,outputPort,cutSource,shotJoin,selectedVideo} from './graph.js';

const tracks={clips:64,audio:16,overlays:12,cutaways:16};
const forbidden=new Set(['__proto__','prototype','constructor','path','modelPath','model_path','filePath','file_path','filename']);
const identifier=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id)&&!['__proto__','prototype','constructor'].includes(id);
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const coordinate=n=>Number.isFinite(n)&&Math.abs(n)<=1e9;
const bytes=value=>new TextEncoder().encode(JSON.stringify(value)).length;
function check(condition,message='存档数据异常，无法恢复'){
  if(!condition)throw Error(message);
}
function local(url,kind){
  check(typeof url==='string'&&(/^\/api\/assets\/[a-f0-9]{64}$/.test(url)||
    (/^\/outputs\/[a-f0-9]{32}(?:\.input\.png|\.png|\.mp4)$/.test(url)&&
     (!kind||kind===(url.endsWith('.mp4')?'video':'image')))),'只能恢复本机素材');
}
function safe(value,depth=0){
  check(depth<32&&!(typeof value==='number'&&!Number.isFinite(value)));
  if(!value||typeof value!=='object')return;
  for(const [key,child] of Object.entries(value)){
    check(!forbidden.has(key));
    if(key==='url'&&child!=='')local(child);
    if(key==='end_image')local(child,'image');
    if(key==='edit_mask')check(typeof child==='string'&&/^\/api\/assets\/[a-f0-9]{64}$/.test(child));
    if(key==='extra_images'){
      check(Array.isArray(child)&&child.length>=1&&child.length<=3&&new Set(child).size===child.length);
      for(const url of child)local(url,'image');
    }
    if(['model','model_id','modelName'].includes(key))check(typeof child==='string'&&!/[/:\\]/.test(child));
    safe(child,depth+1);
  }
}
function documentShape(doc){
  check(doc?.schema===2&&(!Object.hasOwn(doc,'assetInfo')||object(doc.assetInfo)));
  for(const [field,max] of Object.entries({nodes:4096,edges:8192,groups:2048,assets:2048})){
    check(Array.isArray(doc[field])&&doc[field].every(object));
    check(doc[field].length<=max,'恢复后将超过项目容量，请先精简或打开为副本');
  }
}

// A take id identifies a particular generation, while its URL may be shared
// with other takes (notably after importing a content-addressed bundle).
function sources(doc){
  const refs=[...doc.assets];
  for(const node of doc.nodes){
    if(node.type==='asset')refs.push(node.asset);
    if(node.type==='gen'){
      if(node.end_image)refs.push({url:node.end_image,kind:'image'});
      if(node.edit_mask)refs.push({url:node.edit_mask,kind:'image'});
      for(const url of node.extra_images||[])refs.push({url,kind:'image'});
      check(Array.isArray(node.versions)&&node.versions.length<=2048);
      for(const take of node.versions){
        refs.push(take);
        if(take.params?.url)refs.push({url:take.params.url,kind:'image'});
        if(take.params?.end_image)refs.push({url:take.params.end_image,kind:'image'});
        if(take.params?.edit_mask)refs.push({url:take.params.edit_mask,kind:'image'});
        for(const url of take.params?.extra_images||[])refs.push({url,kind:'image'});
      }
    }
  }
  for(const track in tracks)for(const clip of doc.timeline?.[track]??[]){
    refs.push({url:clip.url,kind:clip.kind,name:clip.name,id:clip.assetId});
  }
  return refs;
}

function inventory(saved,current,patch){
  const available=new Map(),known=new Map(),used=new Map(),assets=current.assets.slice();
  for(const item of sources(saved)){
    check(object(item));
    const knownItem=available.get(item.url);
    if(knownItem)check(knownItem.kind===item.kind,'存档素材类型冲突');
    if(!knownItem||!knownItem.id&&item.id)available.set(item.url,item);
  }
  for(const item of sources(current)){
    if(!known.has(item.url))known.set(item.url,item);
    if(item.id)used.set(item.id,item.url);
  }
  const listed=new Map(assets.map(a=>[a.url,a])),remapped=new Map();
  function key(id,url){
    if(!identifier(id))id=uid();
    if(used.has(id)&&used.get(id)!==url){
      const pair=id+':'+url;
      if(!remapped.has(pair))remapped.set(pair,uid());
      id=remapped.get(pair);
    }
    used.set(id,url);
    return id;
  }
  function include(url,kind){
    local(url,kind);
    const item=available.get(url);
    check(item&&['image','video','audio'].includes(kind)&&kind===item.kind,'存档中找不到匹配的素材');
    check(!known.has(url)||known.get(url).kind===kind,'当前项目素材类型冲突');
    if(!listed.has(url)){
      const name=item.name??'存档素材';
      check(typeof name==='string');
      const asset={url,kind,name,id:key(known.get(url)?.id??item.id,url)};
      if(Number.isFinite(item.size_bytes))asset.size_bytes=item.size_bytes;
      listed.set(url,asset);
      assets.push(asset);
      patch.assets=assets;
    }
    const info=saved.assetInfo?.[url];
    if(info&&Object.keys(info).some(k=>!Object.hasOwn(patch.assetInfo?.[url]??current.assetInfo?.[url]??{},k))){
      check(object(info)&&typeof (info.name??'')==='string'&&typeof (info.favorite??false)==='boolean');
      check(!Object.hasOwn(info,'rating')||Number.isInteger(info.rating)&&info.rating>=-1&&info.rating<=5);
      const tags=info.tags??[];
      check(Array.isArray(tags)&&tags.length<=12&&new Set(tags).size===tags.length&&
        tags.every(t=>typeof t==='string'&&t.trim()===t&&t&&[...t].length<=24));
      safe(info);
      patch.assetInfo??={...current.assetInfo};
      patch.assetInfo[url]=structuredClone({...info,...current.assetInfo?.[url]});
    }
    return {...listed.get(url)};
  }
  return {include,key};
}

function generation(options,video){
  check(object(options)&&options.fit!=='blur');
  check(!video||!['extra_images','edit_mask'].some(k=>Object.hasOwn(options,k)));
  check(!Object.hasOwn(options,'segment_frames')&&(options.h3||
    !['end_image','end_image_crop'].some(k=>Object.hasOwn(options,k))));
  if(Object.hasOwn(options,'h3')||Object.hasOwn(options,'turbo')){
    check(video);
    validateH3(options,{draft:options.type==='gen'});
  }else if(video)videoOptions(options);
  else check(!['video_size','image_fit','image_crop','segments'].some(k=>Object.hasOwn(options,k)));
}

// A continuation references a specific video, not its tail PNG. Resolve marks
// in the source graph before a matching PNG or a reused ID in the destination
// can change their meaning. Clone IDs are final here, card IDs still original.
function remapCuts(saved,current,nodes,byId,mapping,portable){
  const videos=new Map();
  function include(owner,original,copy){
    if(!videos.has(original.id))videos.set(original.id,new Map());
    videos.get(original.id).set(owner,copy.id);
  }
  for(const node of nodes){
    const original=byId.get(node.id);
    if(node.type==='asset'&&node.asset.kind==='video')include(node.id,original.asset,node.asset);
    if(node.type==='gen'&&node.video)
      original.versions.forEach((take,i)=>include(node.id,take,node.versions[i]));
  }
  function remap(resolved){
    if(!resolved)return null;
    const {source:video,start,end}=resolved;
    const candidates=videos.get(video.id);
    const cut={assetId:video.id,start,end};
    if(!candidates){
      // An archive may still refer to the original video in this project.
      // A clipboard fragment must be self-contained, even on a second paste.
      if(portable)return null;
      const local=cutSource(current,{...cut,originNodeId:video.originNodeId});
      if(!local||local.source.url!==video.url)return null;
      if(local.source.originNodeId)cut.originNodeId=local.source.originNodeId;
      return cut;
    }
    const origin=byId.get(video.originNodeId);
    const owner=origin?.type==='result'?source(saved,origin,'result'):origin;
    const ids=new Set(candidates.values());
    cut.assetId=candidates.get(owner?.id)??(ids.size===1?[...ids][0]:null);
    if(!cut.assetId)return null;
    if(mapping.has(video.originNodeId))cut.originNodeId=mapping.get(video.originNodeId);
    return cut;
  }
  for(const node of nodes){
    if(node.type==='gen'&&node.video){
      // Explicit null disables legacy lookup by PNG after an unrelated paste.
      byId.get(node.id).versions.forEach((take,i)=>{
        node.versions[i].sourceCut=remap(shotJoin(saved,take));
      });
    }
    const frame=node.frameSource;
    if(portable)delete node.frameSource;
    if(node.type!=='asset'||node.asset.kind!=='image'||!frame?.selection)continue;
    const {first,last,index,start,end}=frame.selection;
    const ref=selectedVideo(saved,frame);
    const valid=ref&&Number.isSafeInteger(index)&&index>=first&&index<=last&&frame.time>=start&&frame.time<end;
    const mapped=valid&&remap({source:{id:ref.asset.id,url:ref.asset.url,originNodeId:ref.origin?.id},start,end});
    if(mapped){
      const {assetId,...range}=mapped;
      node.frameSource={assetId,time:frame.time,selection:{first,last,index,...range}};
    }else if(!portable)delete frame.selection;
  }
}

function branch(saved,current,ids,x,y,store,portable){
  check(Array.isArray(ids)&&ids.length,'请先选择要恢复的节点');
  const byId=new Map(saved.nodes.map(n=>[n.id,n]));
  check(byId.size===saved.nodes.length,'存档节点编号重复');
  const selected=new Set(ids),incoming=new Map();
  for(const edge of saved.edges){
    if(selected.has(edge.from)&&byId.get(edge.from)?.type==='gen'&&edge.port==='result')selected.add(edge.to);
    if(!incoming.has(edge.to))incoming.set(edge.to,[]);
    incoming.get(edge.to).push(edge);
  }
  // Set iteration includes newly added dependencies. Even a cycle terminates.
  for(const id of selected){
    check(identifier(id)&&byId.has(id),'存档节点或上游依赖已丢失');
    for(const edge of incoming.get(id)??[])selected.add(edge.from);
  }
  const nodes=structuredClone(saved.nodes.filter(n=>selected.has(n.id)));
  const mapping=new Map(),left=Math.min(...nodes.map(n=>n.x)),top=Math.min(...nodes.map(n=>n.y));
  const versions=new Map();
  for(const node of nodes){
    safe(node);
    check(coordinate(node.x)&&coordinate(node.y));
    node.x=x+(node.x-left);
    node.y=y+(node.y-top);
    check(coordinate(node.x)&&coordinate(node.y),'画布插入位置超出范围');
    mapping.set(node.id,uid());
    if(node.type==='gen'){
      check(typeof node.model==='string'&&/^\d{1,5}x\d{1,5}$/.test(node.size)&&typeof (node.video??false)==='boolean');
      generation(node,node.video);
      if(node.end_image)store.include(node.end_image,'image');
      if(node.edit_mask)store.include(node.edit_mask,'image');
      for(const url of node.extra_images||[])store.include(url,'image');
      const takes=new Map();
      versions.set(node.id,takes);
      for(const take of node.versions){
        check(identifier(take.id)&&!takes.has(take.id)&&take.kind===(node.video?'video':'image'));
        store.include(take.url,take.kind);
        takes.set(take.id,store.key(take.id,take.url));
        take.id=takes.get(take.id);
        if(take.params?.url)store.include(take.params.url,'image');
        if(take.params?.end_image)store.include(take.params.end_image,'image');
        if(take.params?.edit_mask)store.include(take.params.edit_mask,'image');
        for(const url of take.params?.extra_images||[])store.include(url,'image');
        if(take.params!==undefined)generation(take.params,node.video);
      }
    }else if(node.type==='asset'){
      const asset=store.include(node.asset.url,node.asset.kind);
      node.asset.id=asset.id;
    }else if(node.type==='text')check(typeof node.prompt==='string');
    else check(node.type==='result');
  }

  remapCuts(saved,current,nodes,byId,mapping,portable);
  const edges=[],outgoing=new Map(),degree=new Map(),providers=new Set(saved.edges.map(e=>e.from));
  for(const node of nodes){
    const ports=new Set(),inputs=incoming.get(node.id)??[];
    degree.set(node.id,inputs.length);
    for(const {from,port} of inputs){
      const source=byId.get(from);
      check(port&&outputPort(source)===port&&!ports.has(port)&&
        (port==='result'?node.type==='result':node.type==='gen'&&!(port==='text'&&node.video&&!node.h3))&&
        !(source.video&&providers.has(node.id)),'存档连线无效');
      ports.add(port);
      if(!outgoing.has(from))outgoing.set(from,[]);
      outgoing.get(from).push(node.id);
      edges.push({id:uid(),from:mapping.get(from),to:mapping.get(node.id),port});
    }
    if(node.type==='result'&&node.pinned!=null){
      const pin=versions.get(inputs[0]?.from)?.get(node.pinned);
      check(pin,'锁定的生成版本不存在');
      node.pinned=pin;
    }
    // Restored branches get independent IDs. Retain only relationships
    // between results restored together, never a link to a live shot.
    if(node.shotFamily!==undefined){
      if(mapping.has(node.shotFamily)&&byId.get(node.shotFamily)?.type==='result'&&
          node.type==='result'&&node.id!==node.shotFamily&&!byId.get(node.shotFamily).shotFamily)
        node.shotFamily=mapping.get(node.shotFamily);
      else delete node.shotFamily;
    }
    node.id=mapping.get(node.id);
  }
  const ready=[...selected].filter(id=>degree.get(id)===0);
  for(const id of ready)for(const target of outgoing.get(id)??[]){
    degree.set(target,degree.get(target)-1);
    if(!degree.get(target))ready.push(target);
  }
  check(ready.length===nodes.length,'存档连线存在循环');
  const groups=[];
  for(const group of saved.groups){
    check(Array.isArray(group.ids)&&typeof group.name==='string');
    const members=[...new Set(group.ids)].filter(id=>selected.has(id)).map(id=>mapping.get(id));
    if(members.length>=2)groups.push({id:uid(),name:group.name,ids:members});
  }
  return {nodes,edges,groups,mapping};
}

function checkClip(item,track){
  const range=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
  check(object(item)&&identifier(item.id)&&typeof (item.name??'')==='string'&&
    range(item.duration,track==='cutaways'?1/60-1e-9:.05,600)&&
    range(item.start??0,0,86400)&&range(item.at??0,0,600)&&range(item.speed??1,.25,4)&&
    range(item.volume??1,0,2)&&typeof (item.muted??false)==='boolean'&&
    (track==='audio'?item.kind==='audio':['image','video'].includes(item.kind)),'存档剪辑参数无效');
  if('editGroup' in item)check(track==='clips'&&typeof item.editGroup==='string'&&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.editGroup),'存档片段组合编号无效');
  if(track==='overlays'||track==='cutaways'){
    check(range(item.at,0,600-item.duration+1e-6)&&range(item.fadeIn??0,0,item.duration)&&
      range(item.fadeOut??0,0,item.duration)&&!item.url?.endsWith('.input.png'));
    if(track==='overlays')check(range(item.x,0,1)&&range(item.y,0,1)&&range(item.scale,.08,1)&&range(item.opacity,0,1));
  }
  if('camera' in item){
    const keys=item.camera;
    check(track==='clips'&&item.fit==='cover'&&Array.isArray(keys)&&keys.length>=1&&keys.length<=8&&
      keys[0]?.t===0&&(keys.length===1||keys.at(-1)?.t===1)&&
      keys.every((key,i)=>object(key)&&Object.keys(key).filter(k=>k!=='ease').length===4&&range(key.t,0,1)&&
        (!Object.hasOwn(key,'ease')||i<keys.length-1&&Array.isArray(key.ease)&&key.ease.length===2&&
          range(key.ease[0],0,1)&&range(key.ease[1],key.ease[0],1))&&
        (!i||key.t>keys[i-1].t)&&range(key.x,0,1)&&range(key.y,0,1)&&range(key.zoom,1,4)),
      '存档镜头构图无效');
  }
}

function timeline(saved,current,store){
  const seq=structuredClone(saved.timeline);
  check(object(seq)&&!('captionImages' in seq)&&Array.isArray(seq.clips),'存档中没有可恢复的时间线');
  safe(seq);
  check(typeof (seq.mainMuted??false)==='boolean');
  const lanes=seq.videoTracks??[];
  check(Array.isArray(lanes)&&lanes.length<=12&&lanes.every(t=>object(t)&&
    typeof (t.name??'')==='string'&&(t.name??'').length<=32&&
    ['hidden','locked','muted'].every(k=>!Object.hasOwn(t,k)||typeof t[k]==='boolean')),'视频轨状态无效');
  let last=-1;
  check([seq.width,seq.height].every(n=>Number.isInteger(n)&&n>=64&&n<=3840&&n%2===0)&&
    Number.isInteger(seq.fps)&&seq.fps>=1&&seq.fps<=60,'存档画幅或帧率无效');
  const seen=new Set();
  for(const [track,max] of Object.entries(tracks)){
    const items=seq[track]??[];
    check(Array.isArray(items)&&items.length<=(track==='overlays'&&lanes.length?48:max));
    for(const item of items){
      checkClip(item,track);
      if(track==='overlays'){
        if(lanes.length){
          check(Number.isInteger(item.track)&&item.track>=0&&item.track>=last&&item.track<lanes.length);
          last=item.track;
        }else check(!Object.hasOwn(item,'track'));
      }
      check(!seen.has(item.id),'存档剪辑编号重复');
      seen.add(item.id);
      const asset=store.include(item.url,item.kind);
      const origin=current.nodes.find(n=>n.id===item.originNodeId);
      // A clip may still use take A while its result now displays B. The
      // original take id matters even when a bundle deduplicated their URLs.
      const ref=origin?.type==='result'&&item.assetId!=null
        ?source(current,origin,'result')?.versions?.find(v=>v.id===item.assetId)
        :media(current,origin);
      if(ref?.url===item.url&&ref.kind===item.kind)item.assetId=ref.id;
      else{
        delete item.originNodeId;
        item.assetId=asset.id;
      }
    }
  }
  globalThis.YukiiCaptions?.validate(seq.captions);
  const collisions=globalThis.YukiiOverlays?.check(seq);
  check(!collisions,collisions);
  const problem=globalThis.YukiiTransitions?.validate(seq.clips,seq.fps)||globalThis.YukiiReplace?.validate(seq.cutaways??[]);
  check(!problem,problem);
  if('workArea' in seq){
    const area=seq.workArea;
    const frames=globalThis.YukiiTransitions?.measure(seq.clips,seq.fps).frames??
      Math.round(seq.clips.reduce((n,c)=>n+c.duration-(c.transition?.duration??0),0)*seq.fps);
    check(object(area)&&Object.keys(area).length===2&&Number.isInteger(area.first)&&Number.isInteger(area.end)&&
      area.first>=0&&area.end>area.first&&area.end<=frames,'存档标记区间超出时间线');
  }
  check(bytes(seq)<=256*1024,'时间线超过 256 KiB');
  return seq;
}

// Stage only the changes. Existing node objects must retain identity while
// jobs run, and the caller owns undo, saving, selection and the viewport.
export function planRestore(saved,current,{mode,ids,asset,x=0,y=0,remapSelection=false}={}){
  documentShape(saved);
  documentShape(current);
  const patch={},store=inventory(saved,current,patch);
  let nodes=[],selected;
  if(mode==='timeline')patch.timeline=timeline(saved,current,store);
  else{
    check(coordinate(x)&&coordinate(y),'画布插入位置无效');
    if(mode==='asset'){
      check(object(asset),'请选择存档素材');
      nodes=[{id:uid(),type:'asset',asset:store.include(asset.url,asset.kind),x,y}];
    }else{
      check(mode==='branch','恢复方式无效');
      const part=branch(saved,current,ids,x,y,store,remapSelection);
      nodes=part.nodes;
      if(remapSelection)selected=[...new Set(ids)].map(id=>part.mapping.get(id));
      if(part.edges.length)patch.edges=current.edges.concat(part.edges);
      if(part.groups.length)patch.groups=current.groups.concat(part.groups);
    }
    patch.nodes=current.nodes.concat(nodes);
  }
  const next={...current,...patch};
  documentShape(next);
  const urls=new Set([...Object.keys(next.assetInfo??{}),...sources(next).map(a=>a.url)]);
  for(const movie of next.exports??[]){
    urls.add(movie.url);
    for(const track in tracks)for(const clip of movie.sequence?.[track]??[])urls.add(clip.url);
  }
  check(urls.size<=2048&&bytes(next)<=8*1024**2-2048,'恢复后项目过大，请精简或打开为副本');
  return selected?{patch,nodes,selected}:{patch,nodes};
}

// Probe only the media actually restored. patch.assets also includes all
// existing shelf entries, which need not be available to recover this branch.
export async function verifyRestore({patch,nodes},signal){
  signal?.throwIfAborted();
  const urls=new Set();
  for(const {url,kind} of sources({assets:[],nodes,timeline:patch.timeline})){
    local(url,kind);
    urls.add(url);
  }
  const queue=urls.values(),stop=new AbortController();
  const cancel=()=>stop.abort(signal.reason);
  signal?.addEventListener('abort',cancel,{once:true});
  async function probe(){
    while(!stop.signal.aborted){
      const next=queue.next();
      if(next.done)return;
      const response=await fetch(next.value,{method:'HEAD',cache:'no-store',redirect:'error',signal:stop.signal});
      if(!response.ok)throw Error('HTTP '+response.status);
    }
  }
  try{
    await Promise.all(Array.from({length:Math.min(4,urls.size)},probe));
    signal?.throwIfAborted();
  }catch(error){
    stop.abort();
    signal?.throwIfAborted();
    throw Error('无法读取存档中的素材，请检查本机文件后再取回',{cause:error});
  }finally{
    signal?.removeEventListener('abort',cancel);
  }
}
