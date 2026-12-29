import {uid} from './graph.js';

const localImage=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}(?:\.input)?\.png)$/;
const position=value=>Number.isFinite(value)&&Math.abs(value)<=1e9;

function check(ok,message){
  if(!ok)throw Error(message);
}

function scopeOf(doc,ids){
  check(Array.isArray(doc?.nodes)&&Array.isArray(doc.edges)&&Array.isArray(doc.groups),'画布数据不完整');
  check(doc.nodes.length<=4096&&doc.edges.length<=8192&&doc.groups.length<=2048,'画布已超过项目容量上限');
  check(typeof ids!=='string'&&typeof ids?.[Symbol.iterator]==='function','请选择改稿范围');
  const scope=new Set(ids),nodes=new Map(),out=new Map(),inputs=[];
  for(const n of doc.nodes){
    check(typeof n?.id==='string'&&n.id&&!nodes.has(n.id),'画布节点编号无效或重复');
    nodes.set(n.id,n);
  }
  for(const id of scope)check(nodes.has(id),'改稿范围已变化，请重新选择');
  let externalInputs=0;
  for(const edge of doc.edges){
    const from=nodes.get(edge?.from),to=nodes.get(edge?.to);
    if(!from||!to){
      check(!scope.has(edge?.from)&&!scope.has(edge?.to),'所选节点连线已失效，请重新连接');
      continue;
    }
    if(!out.has(from.id))out.set(from.id,[]);
    out.get(from.id).push(to);
    if(scope.has(to.id)){
      inputs.push(edge);
      if(!scope.has(from.id))externalInputs++;
    }
  }
  // Selected IDs preserve saved group order; other cards follow canvas order.
  const order=new Map();
  for(const id of scope)order.set(id,order.size);
  for(const id of nodes.keys())if(!scope.has(id))order.set(id,order.size);
  return {scope,nodes,out,inputs,externalInputs,order};
}

// Walk from all changed texts at once: converging branches and a shared
// pinned result count just once. A fork has no edges leaving its scope.
function impact({scope,nodes,out,order},starts,fork=false){
  const visited=new Set(starts),targets=[];
  let pinned=0,videos=0,outside=0;
  for(const id of visited){
    const node=nodes.get(id);
    if(node.type==='result'&&node.pinned!=null){
      pinned++;
      continue;
    }
    if(node.type==='gen'){
      targets.push(id);
      if(node.video)videos++;
      if(!scope.has(id))outside++;
    }
    for(const next of out.get(id)??[]){
      if(!fork||scope.has(next.id))visited.add(next.id);
    }
  }
  targets.sort((a,b)=>order.get(a)-order.get(b));
  return {targets,images:targets.length-videos,videos,outside,pinned};
}

function preview(out,id){
  let versions=0;
  for(const gen of out.get(id)??[]){
    if(gen.type!=='gen'||gen.video||!Array.isArray(gen.versions))continue;
    const takes=gen.versions;
    versions ||= takes.length;
    for(const result of out.get(gen.id)??[]){
      if(result.type!=='result')continue;
      // A stale pin must never silently display an unrelated newer take.
      const take=result.pinned==null?takes.at(-1):takes.find(v=>v?.id===result.pinned);
      if((take?.kind??'image')==='image'&&typeof take?.url==='string'&&localImage.test(take.url))
        return {thumbnail:take.url,versions:takes.length};
    }
  }
  return {thumbnail:'',versions};
}

export function promptRows(doc,ids){
  const graph=scopeOf(doc,ids),rows=[];
  for(const id of graph.scope){
    const n=graph.nodes.get(id);
    if(n.type!=='text')continue;
    const {images,videos,outside,pinned}=impact(graph,[id]);
    rows.push({id,prompt:n.prompt,...preview(graph.out,id),images,videos,outside,pinned});
  }
  return rows;
}

function changesFor(graph,edits){
  check(Array.isArray(edits)&&edits.length<=graph.scope.size,'改稿清单无效或含重复节点');
  const values=new Map();
  for(const edit of edits){
    const {id,prompt}=edit??{};
    check(graph.scope.has(id)&&graph.nodes.get(id).type==='text','只能修改所选范围内的提示词节点');
    check(!values.has(id),'同一提示词节点不能重复改稿');
    check(typeof prompt==='string'&&prompt.trim(),'新提示词不能为空');
    check(prompt.length<=4000&&[...prompt].length<=2000,'每条提示词最多 2000 个字符');
    check(!/[\x00\ud800-\udfff]/u.test(prompt),'提示词包含无效字符');
    values.set(id,prompt);
  }
  const changes=[];
  for(const id of graph.scope){
    if(values.has(id)&&graph.nodes.get(id).prompt!==values.get(id))
      changes.push({id,prompt:values.get(id)});
  }
  return changes;
}

export function analyzeRewrite(doc,ids,edits,{fork=false}={}){
  const graph=scopeOf(doc,ids),changes=changesFor(graph,edits);
  check(typeof fork==='boolean','请选择有效的改稿方式');
  return {changes,...impact(graph,changes.map(e=>e.id),fork),externalInputs:graph.externalInputs};
}

// Only explicit storyboard forks share a shot identity. A family points
// directly to its first result, even if that result has since been deleted.
// Never infer relationships from matching URLs, clip names or group order.
export function branchTargets(doc,group){
  check(doc.groups.includes(group),'镜头组已变化，请重新选择');
  const nodes=new Map(doc.nodes.map(n=>[n.id,n]));
  const family=n=>{
    if(n.shotFamily===undefined)return n.id;
    const key=n.shotFamily,root=nodes.get(key);
    if(typeof key!=='string'||!key.trim()||key===n.id||
        (root&&(root.type!=='result'||root.shotFamily!==undefined)))return null;
    return key;
  };
  const destinations=new Map(),targets=new Map();
  for(const id of group.ids){
    const result=nodes.get(id);
    if(result?.type!=='result')continue;
    const key=family(result);
    if(!key)continue;
    // Two variations of one shot can be regrouped together. Choosing
    // either automatically would make reordering change the edit.
    destinations.set(key,destinations.has(key)?null:id);
  }
  for(const n of nodes.values()){
    if(n.type!=='result')continue;
    const target=destinations.get(family(n));
    if(target&&target!==n.id)targets.set(n.id,target);
  }
  return targets;
}

export function stageRewrite(doc,ids,edits,{fork=false,name='',dx=0,dy=0}={}){
  const graph=scopeOf(doc,ids),changes=changesFor(graph,edits);
  check(changes.length,'提示词没有变化');
  check(typeof fork==='boolean','请选择有效的改稿方式');
  const prompts=new Map(changes.map(({id,prompt})=>[id,prompt]));
  const {targets}=impact(graph,prompts.keys(),fork);
  const document={...doc};
  let group=null;
  const mapping=new Map();
  if(fork){
    const {scope,nodes,inputs}=graph;
    check(scope.size>=2,'改稿副本至少需要两个节点才能成组');
    check(doc.nodes.length+scope.size<=4096&&doc.edges.length+inputs.length<=8192&&doc.groups.length<2048,
      '复制后将超过画布节点、连线或分组上限');
    check(typeof name==='string'&&[...name.trim()].length<=60&&!/[\x00-\x1f\x7f]/.test(name.trim()),
      '副本组名最多 60 个字符，不能包含控制字符');
    check(Number.isFinite(dx)&&Number.isFinite(dy),'副本偏移量无效');
    const copies=[];
    for(const id of scope){
      const source=nodes.get(id);
      const x=source.x+dx,y=source.y+dy;
      check(position(source.x)&&position(source.y)&&position(x)&&position(y),'副本节点位置超出画布范围');
      const copy={...structuredClone(source),id:uid(),x,y};
      if(source.type==='result')copy.shotFamily=source.shotFamily??source.id;
      if(prompts.has(id))copy.prompt=prompts.get(id);
      copies.push(copy);
      mapping.set(id,copy.id);
    }
    group={id:uid(),name:name.trim()||'改稿副本',ids:[...mapping.values()]};
    document.nodes=[...doc.nodes,...copies];
    document.edges=[...doc.edges,...inputs.map(e=>({...structuredClone(e),id:uid(),
      from:mapping.get(e.from)??e.from,to:mapping.get(e.to)}))];
    document.groups=[...doc.groups,group];
  }else{
    // Do not invalidate identity-based references held by running tasks.
    document.nodes=doc.nodes.map(n=>prompts.has(n.id)?{...n,prompt:prompts.get(n.id)}:n);
  }
  check(new TextEncoder().encode(JSON.stringify(document)).length<=8*1024**2-2048,
    '改稿后项目将超过 8 MiB，请先精简项目');
  const mapped=id=>mapping.get(id)??id;
  return {document,targets:targets.map(mapped),changedIds:[...prompts.keys()].map(mapped),group};
}
