import * as G from './graph.js';

function check(ok,message='模板格式无效'){
  if(!ok)throw Error(message);
}
const number=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const integer=(v,min,max)=>Number.isInteger(v)&&number(v,min,max);

function label(value){
  check(typeof value==='string'&&value.trim()&&[...value.trim()].length<=60,
    '模板名和组名需要 1 至 60 个字符');
  return value.trim();
}
function text(value){
  check(typeof value==='string'&&[...value].length<=2000,'每条提示词最多 2000 个字符');
  return value;
}

// Only copy generation controls. The model, past takes, task ids and file
// references belong to the source project, even if the entire canvas is selected.
function settings(n){
  const {video=false,steps,seed,size,strength}=n;
  check(typeof video==='boolean'&&integer(steps,1,50)&&integer(seed,0,2147483647),
    '请检查生成节点的步数和随机种子');
  if(video){
    if(n.h3){
      const {end_image,...controls}=G.validateH3({...n,prompt:n.prompt?.trim()||'template'});
      return {video,steps,seed,...controls,prompt:text(n.prompt)};
    }
    const opts=G.videoOptions(n);
    check(integer(opts.fps,4,14)&&integer(opts.motion_bucket_id,1,255)&&
      number(opts.noise_aug_strength,0,1)&&integer(n.segments===undefined?1:n.segments,1,4),
      '请检查视频帧率、运动强度、首帧扰动和段数');
    return {video,steps,seed,...opts};
  }
  check(typeof size==='string'&&/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(size)&&
    size.split('x').every(v=>number(+v,256,1024)&&+v%64===0)&&number(strength,.1,1),
    '请检查图片尺寸和重绘强度');
  return {video,steps,seed,size,strength};
}

// Do not let connect() silently replace a duplicate input or group() move
// members out of an earlier group. Check the graph before adding any nodes.
function checkGraph({format,version,name,nodes,edges,groups}){
  check(format==='yukii.template'&&version===1&&label(name)===name,'模板版本或名称无效');
  check(Array.isArray(nodes)&&nodes.length<=128&&Array.isArray(edges)&&edges.length<=256&&
    Array.isArray(groups)&&groups.length<=64,'模板最多包含 128 个节点、256 条连线和 64 个组');
  check(nodes.some(n=>n.type==='gen'),'请至少选择一个生成节点');
  const valid=i=>integer(i,0,nodes.length-1);
  const incoming=nodes.map(()=>new Map()),outgoing=nodes.map(()=>[]);
  for(const {from,to,port} of edges){
    check(valid(from)&&valid(to),'模板连线缺少节点');
    const a=nodes[from],b=nodes[to];
    check((port==='text'&&a.type==='text'&&b.type==='gen'&&(!b.video||b.h3))||
      (port==='image'&&['result','image'].includes(a.type)&&b.type==='gen')||
      (port==='end_image'&&a.type==='image'&&b.type==='gen'&&b.h3)||
      (/^ref[234]$/.test(port)&&a.type==='image'&&b.type==='gen'&&!b.video)||
      (port==='result'&&a.type==='gen'&&b.type==='result'),'模板连线端口不匹配');
    check(!incoming[to].has(port),'同一端口不能有多条输入');
    incoming[to].set(port,from);
    outgoing[from].push(to);
  }
  nodes.forEach((n,i)=>{
    check(!Object.hasOwn(n,'end_image'),'模板尾帧需要使用图片槽');
    check(!Object.hasOwn(n,'extra_images'),'模板参考图需要使用图片槽');
    for(let j=2;j<=4;j++)if(incoming[i].has('ref'+j))
      check(incoming[i].has(j===2?'image':'ref'+(j-1)),'多参考图缺少前一个图片槽');
    if(Object.hasOwn(n,'end_image_crop'))check(incoming[i].has('end_image'),'尾帧取景需要尾帧图片槽');
    check(number(n.x,-100000,100000)&&number(n.y,-100000,100000),'模板跨度过大，请先整理画布');
    if(n.type==='result'){
      const gen=nodes[incoming[i].get('result')];
      check(gen,'结果节点缺少来源');
      check(!gen.video||!outgoing[i].length,'视频结果不能作为图片输入');
    }else{
      check(outgoing[i].length,'模板中有未连接的节点');
      if(n.type==='gen'&&(!n.h3||incoming[i].has('end_image')||n.image_crop))
        check(incoming[i].has(n.video?'image':'text'),'生成节点缺少必要输入');
    }
  });
  const remaining=incoming.map(m=>m.size);
  const queue=nodes.map((_,i)=>i).filter(i=>!remaining[i]);
  for(const i of queue)for(const next of outgoing[i])if(--remaining[next]===0)queue.push(next);
  check(queue.length===nodes.length,'模板连线不能形成循环');
  const grouped=new Set();
  for(const group of groups){
    check(label(group.name)===group.name&&Array.isArray(group.ids)&&group.ids.length>=2,'模板分组无效');
    for(const i of group.ids){
      check(valid(i)&&!grouped.has(i),'模板分组成员无效或重复');
      grouped.add(i);
    }
  }
  check(new TextEncoder().encode(JSON.stringify({format,version,name,nodes,edges,groups})).length<=1024*1024,
    '模板不能超过 1 MiB');
}

// Keep existing cards in place. Only new inputs / outputs and external
// references without a selected position need an open space near the shot.
function placeSlots(nodes,edges){
  const height=n=>n.type==='text'?298:n.type==='gen'?(n.video?650:510):470;
  const input=(i,port)=>nodes[edges.find(e=>e.to===i&&e.port===port)?.from];
  const slots=nodes.filter(n=>n.x===undefined);
  // Place text before images so a generated prompt also reserves its column.
  for(const slot of slots.sort((a,b)=>(a.type==='image')-(b.type==='image'))){
    const i=nodes.indexOf(slot),result=slot.type==='result';
    const gen=result?input(i,'result'):
      edges.filter(e=>e.from===i).map(e=>nodes[e.to]).sort((a,b)=>a.x-b.x||a.y-b.y)[0];
    check(gen?.type==='gen','模板连线端口不匹配');
    const prompt=slot.type==='image'&&input(nodes.indexOf(gen),'text');
    const left=prompt&&prompt.x<gen.x&&prompt.x>gen.x-700?prompt.x:gen.x;
    const x=result?gen.x+390:left-390;
    let y=gen.y;
    for(const n of nodes.filter(n=>Math.abs(n.x-x)<355).sort((a,b)=>a.y-b.y)){
      if(y+height(slot)>n.y)y=Math.max(y,n.y+height(n));
    }
    Object.assign(slot,{x,y});
  }
}

export function capture(doc,ids,name,includePrompts=true){
  const gens=doc.nodes.filter(n=>n.type==='gen'&&ids.has(n.id));
  check(!gens.some(n=>n.edit_mask),'蒙版与原图位置绑定，存为模板前请移除蒙版，或使用跨项目复制保留原图和蒙版');
  check(gens.length,'请至少选择一个生成节点');
  const selected=new Set(gens.map(n=>n.id));
  const links=doc.edges.filter(e=>selected.has(e.from)||selected.has(e.to));
  const results=new Set(links.filter(e=>e.port==='result'&&selected.has(e.from)).map(e=>e.to));
  const used=new Set([...selected,...links.flatMap(e=>[e.from,e.to])]);
  const nodes=[],indexes=new Map(),images=new Map();
  function add(node){
    check(nodes.length<128,'模板最多包含 128 个节点，请缩小选区');
    return nodes.push(node)-1;
  }
  for(const n of doc.nodes){
    if(!used.has(n.id))continue;
    const {type,x,y}=n;
    check(Number.isFinite(x)&&Number.isFinite(y),'节点坐标无效');
    let index;
    if(selected.has(n.id)){
      const controls=settings(n);
      if(controls.h3&&!includePrompts)controls.prompt='';
      index=add({type,x,y,...controls});
    }
    else if(type==='text'){
      const prompt=includePrompts&&ids.has(n.id)?text(n.prompt):'';
      index=add({type,x,y,prompt});
    }else if(type==='result'&&results.has(n.id))index=add({type,x,y});
    else{
      check(type==='result'||(type==='asset'&&n.asset?.kind==='image'),'参考图只支持图片');
      const owner=type==='result'&&G.source(doc,n,'result');
      check(!owner?.video,'视频结果不能作为图片输入');
      // A shared upstream result can be empty. Identity, not a blank URL,
      // distinguishes its input from other unfilled references.
      const url=n.asset?.url||(owner?.versions&&G.media(doc,n)?.url);
      const key=url?'url:'+url:'source:'+(owner?.id||n.id);
      if(!images.has(key))images.set(key,add({type:'image'}));
      index=images.get(key);
      if(ids.has(n.id)&&nodes[index].x===undefined)Object.assign(nodes[index],{x,y});
    }
    indexes.set(n.id,index);
  }
  const edges=links.map(e=>({from:indexes.get(e.from),to:indexes.get(e.to),port:e.port}));
  for(const gen of gens){
    const i=indexes.get(gen.id),port=gen.video?'image':'text';
    // Linked text is the only active prompt. Don't include a hidden draft in a shared template.
    if(gen.h3&&edges.some(e=>e.to===i&&e.port==='text'))nodes[i].prompt='';
    if(gen.h3&&!edges.some(e=>e.to===i&&e.port==='image')){
      delete nodes[i].image_crop;
      delete nodes[i].end_image_crop;
    }else if(!edges.some(e=>e.to===i&&e.port===port)){
      const from=add(gen.video?{type:'image'}:{type:'text',prompt:''});
      edges.push({from,to:i,port});
    }
    if(gen.h3&&gen.end_image&&edges.some(e=>e.to===i&&e.port==='image')){
      const key='url:'+gen.end_image;
      if(!images.has(key))images.set(key,add({type:'image'}));
      edges.push({from:images.get(key),to:i,port:'end_image'});
    }
    if(!gen.video&&edges.some(e=>e.to===i&&e.port==='image')){
      for(const [j,url] of (gen.extra_images||[]).entries()){
        const key='url:'+url;
        if(!images.has(key))images.set(key,add({type:'image'}));
        edges.push({from:images.get(key),to:i,port:'ref'+(j+2)});
      }
    }
    if(!edges.some(e=>e.from===i))edges.push({from:i,to:add({type:'result'}),port:'result'});
  }
  check(edges.every(e=>e.from!==undefined&&e.to!==undefined),'模板连线缺少节点');
  placeSlots(nodes,edges);
  const left=Math.min(...nodes.map(n=>n.x)),top=Math.min(...nodes.map(n=>n.y));
  for(const n of nodes){n.x-=left;n.y-=top;}
  // Two groups may each have their own copy of the same asset card. Keep
  // the shared slot outside both groups rather than assigning it twice.
  const groups=[],aliases=new Map();
  for(const [id,i] of indexes){
    if(nodes[i].type!=='image')continue;
    if(!aliases.has(i))aliases.set(i,[]);
    aliases.get(i).push(id);
  }
  for(const group of doc.groups){
    if(!group.ids.every(id=>indexes.has(id)))continue;
    const members=[...new Set(group.ids.map(id=>indexes.get(id)))].filter(i=>
      !aliases.has(i)||aliases.get(i).every(id=>group.ids.includes(id)));
    if(members.length>=2)groups.push({name:label(group.name),ids:members});
  }
  const template={format:'yukii.template',version:1,name:label(name),nodes,edges,groups};
  checkGraph(template);
  return template;
}

export function promptSlot(template,index){
  const node=template.nodes[index];
  return node.type==='text'||(node.h3&&!template.edges.some(e=>e.to===index&&e.port==='text'));
}

export function instantiate(doc,template,{x=0,y=0,images=[],prompts=[],bindModel}={}){
  checkGraph(template);
  check(Number.isFinite(x)&&Number.isFinite(y),'模板插入位置无效');
  const {nodes,edges,groups}=template;
  check(Array.isArray(images)&&images.length===nodes.filter(n=>n.type==='image').length,
    '请为每个图槽选择参考图');
  check(Array.isArray(prompts),'提示词列表无效');
  const left=Math.min(...nodes.map(n=>n.x)),top=Math.min(...nodes.map(n=>n.y));
  // Create a detached subgraph. A missing image or failed model binding must
  // not add assets, consume an undo entry, or modify existing connections.
  const stage=G.createDocument(true);
  stage.assets=doc.assets.slice();
  let img=0,txt=0;
  for(const n of nodes){
    const add=(type,properties)=>G.addNode(stage,type,0,0,{x:x+(n.x-left),y:y+(n.y-top),...properties});
    if(n.type==='image'){
      const asset=images[img++];
      check(asset?.kind==='image'&&typeof asset.url==='string'&&asset.url.trim(),
        '第 '+img+' 个图槽需要一张图片');
      const copy=structuredClone(asset);
      G.remember(stage,copy);
      add('asset',{asset:copy});
    }else if(n.type==='text'){
      const prompt=prompts[txt++];
      add('text',{prompt:text(prompt===undefined?n.prompt:prompt)});
    }else if(n.type==='gen'){
      // Bind the crop only after resolving its slot to a local image below.
      const gen=add('gen',settings({...n,end_image_crop:undefined}));
      if(n.h3&&promptSlot(template,stage.nodes.length-1))gen.prompt=text(prompts[txt++]??n.prompt);
      if(bindModel){
        const local=structuredClone(gen);
        if(edges.some(e=>e.to===stage.nodes.length-1&&e.port==='ref2'))local.extra_images=[];
        const id=bindModel(local);
        gen.model=typeof id==='string'?id:local.model;
        if(!gen.video&&id?.kind==='P-H3')gen.steps=8;
        if(local.h3&&!gen.h3){
          G.applyVideoModel(gen,{kind:'H3-Video',turbo_available:local.turbo});
          Object.assign(gen,G.validateH3(local),{steps:local.steps});
        }
        if(local.modelName)gen.modelName=local.modelName;
      }
    }else add('result');
  }
  for(const {from,to,port} of edges){
    if(/^ref[234]$/.test(port)){
      const gen=stage.nodes[to];
      gen.extra_images??=[];
      gen.extra_images[Number(port.at(-1))-2]=stage.nodes[from].asset.url;
    }else if(port==='end_image'){
      const gen=stage.nodes[to];
      gen.end_image=stage.nodes[from].asset.url;
      const {end_image_crop}=G.videoOptions({...gen,end_image_crop:nodes[to].end_image_crop});
      if(end_image_crop)gen.end_image_crop=end_image_crop;
    }else G.connect(stage,stage.nodes[from],stage.nodes[to],port);
  }
  for(const gen of stage.nodes)if(gen.extra_images){
    const primary=G.media(stage,G.source(stage,gen,'image'))?.url;
    check(new Set([primary,...gen.extra_images]).size===gen.extra_images.length+1,'主图与补充图需选择不同的图片');
  }
  for(const group of groups)G.group(stage,new Set(group.ids.map(i=>stage.nodes[i].id)),group.name);
  doc.assets.push(...stage.assets.slice(doc.assets.length));
  doc.nodes.push(...stage.nodes);
  doc.edges.push(...stage.edges);
  doc.groups.push(...stage.groups);
  return stage.nodes;
}
