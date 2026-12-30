// Group collapse belongs to this browser, never to the portable graph.
const states=new WeakMap();
function state(project){
  if(!states.has(project)){
    let ids;
    try{if(project.id)ids=JSON.parse(localStorage.getItem('yukiiframe.groups.'+project.id));}catch{}
    states.set(project,{ids:new Set(Array.isArray(ids)?ids:[]),dirty:false});
  }
  return states.get(project);
}
export const folded=(project,g)=>state(project).ids.has(g.id);

export function flushGroups(project){
  const s=state(project);
  if(!s.dirty||!project.id)return;
  try{
    localStorage.setItem('yukiiframe.groups.'+project.id,JSON.stringify([...s.ids].slice(-2048)));
    s.dirty=false;
  }catch{}
}

export function setFold(project,g,value){
  const s=state(project);
  if(value)s.ids.add(g.id);
  else s.ids.delete(g.id);
  s.dirty=true;
  flushGroups(project);
}

// Keep member cards mounted. The graph, layout, timeline and pending tasks
// still refer to the original nodes. Only visual geometry uses these proxies.
export function projectGroups(groups,index,isFolded){
  const members=new Map();
  for(const group of groups){
    if(!isFolded(group))continue;
    const nodes=group.ids.map(id=>index.get(id));
    const x=Math.min(...nodes.map(n=>n.x)),y=Math.min(...nodes.map(n=>n.y));
    const proxy={id:'fold:'+group.id,type:'gen',x,y,width:286,height:108,
      left:x,top:y,right:x+286,bottom:y+108,group,nodes,ports:new Set()};
    for(const n of nodes)members.set(n.id,proxy);
  }
  return members;
}

const portHeight={text:34,result:56,image:78};
export function proxyEndpoint(proxy,port,direction){
  proxy.ports.add(direction+'-'+port);
  return {x:proxy.x+(direction==='out'?proxy.width:0),y:proxy.y+portHeight[port]};
}

export function overviewScene(nodes,edges,groups,selected,members){
  if(!members.size)return {nodes,edges,groups,selected};
  const visible=nodes.filter(n=>!members.has(n.id));
  const picked=new Set(selected);
  for(const p of new Set(members.values())){
    visible.push(p);
    if(p.group.ids.some(id=>picked.has(id)))picked.add(p.id);
  }
  const resolve=id=>members.get(id)?.id||id;
  return {nodes:visible,selected:picked,groups:groups.filter(g=>!members.has(g.ids[0])),
    edges:edges.map(e=>({from:resolve(e.from),to:resolve(e.to),port:e.port})).filter(e=>e.from!==e.to)};
}

function part(parent,tag,cls,text){
  const el=document.createElement(tag);
  el.className=cls;
  if(text)el.textContent=text;
  parent.append(el);
  return el;
}

export function groupControl(frame,title,group,proxy,toggle,decorate,hasMedia){
  const control=part(frame.parentNode,'button','gf-toggle');
  control.dataset.foldGroup=group.id;
  control.title=proxy?'展开镜头组':'折叠镜头组';
  control.setAttribute('aria-label',control.title+' · '+group.name);
  control.setAttribute('aria-expanded',String(!proxy));
  control.onclick=toggle;
  control.innerHTML='<svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg>';
  frame.classList.toggle('gf-compact',!!proxy);
  title.className='gf-title';
  if(!proxy)return control;
  control.classList.add('gf-expand');
  title.replaceChildren();
  title.title=group.name+' · 拖动整组，双击展开，右键查看操作';
  title.setAttribute('aria-label',group.name+' · '+group.ids.length+' 个节点');
  const top=part(title,'span','gf-name');
  part(top,'i','').dataset.icon='template';
  part(top,'strong','',group.name);
  const types=part(title,'span','gf-types');
  const counts={type:0,image:0,spark:0,film:0};
  let available=0;
  for(const n of proxy.nodes){
    if(n.type==='text')counts.type++;
    else if(n.type==='gen')counts[n.video?'film':'spark']++;
    else if(n.type==='asset')counts.image++;
    if(n.type==='result'&&hasMedia(n))available++;
  }
  const labels={type:'提示词',image:'素材',spark:'图片生成',film:'视频生成'};
  for(const [type,count] of Object.entries(counts)){
    if(!count)continue;
    const chip=part(types,'span','gf-'+type);
    part(chip,'i','').dataset.icon=type;
    part(chip,'span','',String(count));
    chip.title=labels[type]+' × '+count;
  }
  part(types,'span','gf-takes',available?'可用结果 '+available:'已折叠');
  part(title,'span','gf-caption',group.ids.length+' 个节点  ·  双击展开');
  decorate(title);
  for(const key of proxy.ports){
    const [direction,port]=key.split('-');
    const dot=part(frame,'i','gf-port gf-'+direction+' gf-'+port);
    dot.style.top=(portHeight[port]-1)+'px';
  }
  return control;
}
