import {media} from './graph.js';
import {compareArchive} from './archive-diff.js';
import {archiveCues} from './archive-cues.js';
import {mountArchivePreview} from './archive-preview.js';
import {planRestore} from './archive-restore.js';

const stateNames={added:'新增',removed:'已移除',changed:'修改',same:'未变'};
const mediaNames={image:'图片',video:'视频',audio:'音频'};
const nodeNames={text:'提示词',asset:'素材',gen:'图片生成',result:'生成结果'};
const local=url=>typeof url==='string'&&/^\/(?:api\/assets\/[0-9a-f]{64}|outputs\/[0-9a-f]{32}(?:\.input\.png|\.png|\.mp4))$/.test(url);
function el(parent,tag,cls,text){
  const item=document.createElement(tag);
  if(cls)item.className=cls;
  if(text!=null)item.textContent=text;
  parent.append(item);
  return item;
}
function button(parent,cls,text,fn){
  const b=el(parent,'button',cls,text);
  b.type='button';b.onclick=fn;
  return b;
}
function search(parent,hint){
  const input=el(parent,'input','ar-search');
  input.type='search';input.placeholder=hint;
  input.setAttribute('aria-label',hint);
  return input;
}
function badge(parent,state){
  el(parent,'span','ar-badge ar-'+state,stateNames[state]);
}
function options(parent,choices){
  const select=el(parent,'select');
  for(const [key,name] of choices)select.add(new Option(name,key));
  return select;
}
// Large projects may have thousands of takes. Construct only visible pages
// and release video/audio resources before filtering or switching tabs.
function clear(host){
  for(const m of host.querySelectorAll('video,audio')){
    m.pause();m.removeAttribute('src');m.load();
  }
  host.replaceChildren();
}
function paged(host,rows,render,empty,limit=40){
  clear(host);
  if(!rows.length){el(host,'div','ar-empty',empty);return;}
  let shown=0;
  function next(){
    const end=Math.min(shown+limit,rows.length);
    while(shown<end)render(rows[shown++]);
    if(shown<rows.length){
      const more=button(host,'ar-more','继续显示 · 还有 '+(rows.length-shown)+' 项',()=>{more.remove();next();});
    }
  }
  next();
}
function inventory(saved){
  const map=new Map();
  function add(item,label){
    if(!local(item?.url)||!Object.hasOwn(mediaNames,item.kind))return;
    let found=map.get(item.url);
    if(!found){
      const info=saved.assetInfo?.[item.url];
      found={item,title:info?.name||item.name||mediaNames[item.kind],refs:new Set(),tags:info?.tags||[]};
      map.set(item.url,found);
    }
    found.refs.add(label);
  }
  for(const [i,node] of saved.nodes.entries()){
    if(node.type==='gen'){
      if(node.end_image)add({url:node.end_image,kind:'image',name:'尾帧'},'节点 '+(i+1)+' 尾帧');
      for(const url of node.extra_images||[])add({url,kind:'image',name:'补充参考图'},'节点 '+(i+1)+' 补充参考图');
      if(node.edit_mask)add({url:node.edit_mask,kind:'image',name:'蒙版'},'节点 '+(i+1)+' 蒙版');
      for(const [k,take] of node.versions.entries()){
        add(take,'节点 '+(i+1)+' · 第 '+(k+1)+' 版');
        if(take.params?.url)add({url:take.params.url,kind:'image',name:'生成参考图'},'节点 '+(i+1)+' 输入');
        if(take.params?.end_image)add({url:take.params.end_image,kind:'image',name:'尾帧'},'节点 '+(i+1)+' 尾帧');
        for(const url of take.params?.extra_images||[])add({url,kind:'image',name:'补充参考图'},'节点 '+(i+1)+' 补充参考图');
        if(take.params?.edit_mask)add({url:take.params.edit_mask,kind:'image',name:'蒙版'},'节点 '+(i+1)+' 蒙版');
      }
    }
    if(node.type==='asset')add(node.asset,'节点 '+(i+1));
  }
  for(const item of saved.assets)add(item,'素材库');
  for(const [key,name] of Object.entries({clips:'主画面',cutaways:'替换镜头',audio:'音轨',overlays:'画中画'})){
    for(const c of saved.timeline?.[key]||[])add({url:c.url,kind:c.kind,id:c.assetId,name:c.name},name);
  }
  return [...map.values()];
}
function thumbnail(parent,item,controls=false){
  if(!local(item?.url)||!Object.hasOwn(mediaNames,item.kind))return;
  const preview=el(parent,item.kind==='image'?'img':item.kind,'ar-thumb');
  if(item.kind==='image'){preview.loading='lazy';preview.alt='';}
  else{preview.preload='metadata';preview.controls=controls;preview.playsInline=true;}
  preview.onerror=()=>{preview.hidden=true;el(parent,'small','ar-missing','无法预览');};
  preview.src=item.url;
}
function changes(host,diff,cues,jump){
  const links=new Map(cues.items.map(item=>[item.section+':'+item.id,item]));
  const tools=el(host,'div','ar-tools');
  const query=search(tools,'搜索改动、提示词、参数');
  const section=options(tools,[['','全部类别'],...diff.sections.map(s=>[s.id,s.label])]);
  section.ariaLabel='改动类别';
  const state=options(tools,[['any','只看改动'],['','全部状态'],...Object.entries(stateNames)]);
  state.ariaLabel='改动状态';
  const rows=diff.sections.flatMap(s=>s.rows.map(row=>({...row,category:s.id,section:s.label})));
  const bar=el(host,'div','ar-columns ar-legend');
  for(const label of ['内容','存档','当前项目'])el(bar,'span',null,label);
  const list=el(host,'div','ar-diff');
  function draw(){
    const q=query.value.toLowerCase().trim();
    const filtered=rows.filter(r=>(!section.value||r.category===section.value)&&
      (!state.value||(state.value==='any'?r.state!=='same':r.state===state.value))&&
      (!q||[r.label,r.section,r.before,r.after,...(r.details||[])].join(' ').toLowerCase().includes(q)));
    paged(list,filtered,r=>{
      const row=el(list,'div','ar-columns ar-change');
      const name=el(row,'div');
      badge(name,r.state);el(name,'small',null,r.section);
      el(name,'strong',null,r.label);
      const cue=links.get(r.category+':'+r.id);
      for(const side of ['before','after']){
        const cell=el(row,'div');
        el(cell,'div','ar-value',r[side]);
        const span=cue?.[side];
        if(!span)continue;
        const at=(span.first/cues.rate).toFixed(3)+' 秒';
        const go=button(cell,'ar-jump ar-'+side,'查看画面 · '+at,()=>jump(span.first,cue));
        go.ariaLabel='查看'+(side==='before'?'存档':'当前')+'画面，'+cue.label+'，'+at;
      }
      if(r.details?.length){
        const details=el(row,'details');
        el(details,'summary',null,'查看详情');
        for(const line of r.details)el(details,'div','ar-value',line);
      }
    },'没有符合筛选条件的项目。可以切换到「全部状态」查看相同内容。');
  }
  query.oninput=section.onchange=state.onchange=draw;
  draw();
}
function assetShelf(host,saved,take){
  const assets=inventory(saved);
  const tools=el(host,'div','ar-tools');
  const query=search(tools,'搜索存档素材、标签、节点或版本');
  const type=options(tools,[['','所有素材'],...Object.entries(mediaNames)]);
  type.ariaLabel='存档素材类型';
  const count=el(tools,'small');
  const grid=el(host,'div','ar-shelf');
  function draw(){
    const q=query.value.trim().toLowerCase();
    const shown=assets.filter(({item,title,refs,tags})=>(!type.value||type.value===item.kind)&&
      (!q||[title,item.name,...refs,...tags].join(' ').toLowerCase().includes(q)));
    count.textContent=shown.length+' 项';
    paged(grid,shown,({item,title,refs})=>{
      const card=el(grid,'div','ar-card');
      thumbnail(el(card,'div','ar-media'),item,true);
      el(card,'strong',null,title).title=title;
      const ref=[...refs].join(' · ');
      el(card,'small',null,ref).title=ref;
      button(card,'ar-asset','作为独立素材取回',()=>take({mode:'asset',asset:item}));
    },'没有匹配的存档素材',12);
  }
  query.oninput=type.onchange=draw;draw();
}
function branches(host,saved,current,diff,take){
  const states=new Map(diff.sections.find(s=>s.id==='nodes')?.rows.map(r=>[r.id,r.state]));
  const selected=new Set(), checkboxes=new Map();
  const tools=el(host,'div','ar-tools');
  const query=search(tools,'搜索节点、提示词或镜头组');
  const group=options(tools,[['','全部节点'],...saved.groups.map(g=>[g.id,g.name])]);
  group.ariaLabel='存档镜头组';
  const controls=el(host,'div','ar-tools ar-pick');
  const select=button(controls,'ar-select','选择筛选结果',()=>{for(const row of shown)selected.add(row.n.id);update();});
  button(controls,'ar-clear','清空',()=>{selected.clear();update();});
  const summary=el(controls,'small');
  const submit=button(controls,'ar-primary ar-branch','取回分支',()=>take({mode:'branch',ids:[...selected]}));
  const list=el(host,'div','ar-nodes');
  const groups=new Map(saved.groups.flatMap(g=>g.ids.map(id=>[id,g])));
  const all=saved.nodes.map((n,i)=>{
    const item=media(saved,n);
    const label=n.type==='gen'&&n.video?'视频生成':nodeNames[n.type];
    const detail=n.type==='text'?n.prompt:n.type==='gen'?
      (n.modelName||n.model||'未绑定模型')+' · '+n.versions.length+' 版':
      (item?.name||'暂无结果')+(n.pinned?' · 已锁定':'');
    return {n,item,group:groups.get(n.id),label:(i+1)+' · '+label,detail};
  });
  let shown;
  function update(){
    for(const [id,box] of checkboxes)box.checked=selected.has(id);
    submit.disabled=true;
    if(!selected.size){summary.textContent='选择所需节点，上游依赖会一起取回';return;}
    try{
      const {nodes}=planRestore(saved,current,{mode:'branch',ids:[...selected]});
      summary.textContent='已选 '+selected.size+' 个，连同关联节点共 '+nodes.length+' 个';
      submit.disabled=false;
    }catch(error){summary.textContent=error.message;}
  }
  function draw(){
    const q=query.value.trim().toLowerCase();
    checkboxes.clear();
    shown=all.filter(r=>(!group.value||r.group?.id===group.value)&&
      (!q||[r.label,r.detail,r.group?.name].join(' ').toLowerCase().includes(q)));
    select.disabled=!shown.length;
    paged(list,shown,({n,item,group,label,detail})=>{
      const card=el(list,'label','ar-node');
      const box=el(card,'input');
      box.type='checkbox';box.value=n.id;box.checked=selected.has(n.id);
      box.onchange=()=>{if(box.checked)selected.add(n.id);else selected.delete(n.id);update();};
      checkboxes.set(n.id,box);
      if(item&&item.kind!=='audio')thumbnail(card,item);
      const text=el(card,'div');
      el(text,'strong',null,label+(group?' · '+group.name:''));
      el(text,'span',null,detail).title=detail;
      const state=states.get(n.id);
      if(state&&state!=='same')badge(card,state);
    },'没有匹配的存档节点');
    update();
  }
  query.oninput=group.onchange=draw;draw();
}

export function openArchiveReview({archive,projectId,current,restore,close}){
  const saved=archive.document;
  let compared=current(),now=JSON.parse(compared),diff=compareArchive(saved,now);
  let cues=archiveCues(saved,now,diff),cursor={},changeList,changeScroll=0;
  let preview,active,request,closed=false;
  const dialog=el(document.body,'dialog','archive-dialog');
  dialog.setAttribute('aria-label','存档对照与取回');
  const header=el(dialog,'header','ar-header');
  const info=el(header,'div');
  el(info,'small',null,'项目存档　/　版本 '+archive.version+'　·　'+new Date(archive.created_at*1000).toLocaleString());
  el(info,'strong',null,archive.title).title=archive.title;
  const totals=el(header,'div','ar-totals');
  function recount(){
    totals.replaceChildren();
    for(const name of ['added','changed','removed'])
      el(totals,'span','ar-'+name,stateNames[name]+' '+diff.counts[name]);
  }
  recount();
  const dismiss=button(header,'ar-close','×',finish);
  dismiss.ariaLabel='关闭存档对照';
  const navbar=el(dialog,'nav','ar-tabs');
  const tabs=new Map();
  for(const [id,label] of [['preview','画面对照'],['changes','改动清单'],['branches','画布分支'],['assets','素材与版本']]){
    const b=button(navbar,'ar-tab',label,()=>show(id));
    b.dataset.tab=id;tabs.set(id,b);
  }
  button(navbar,'ar-refresh','刷新对照',()=>{
    try{
      const fresh=current(),next=JSON.parse(fresh);
      const nextDiff=compareArchive(saved,next);
      cues=archiveCues(saved,next,nextDiff);
      diff=nextDiff;
      changeList=null;changeScroll=0;cursor={};
      compared=fresh;now=next;
      recount();show(active);
    }catch(e){note.textContent=e.message;}
  });
  const body=el(dialog,'div','ar-body');
  const foot=el(dialog,'footer','ar-footer');
  const note=el(foot,'small');
  note.setAttribute('role','status');
  const timeline=button(foot,'ar-timeline','只取回时间线',()=>take({mode:'timeline'}));
  const hasEdits=['clips','audio','overlays','cutaways','captions'].some(key=>saved.timeline?.[key]?.length);
  timeline.title='替换当前剪辑和输出设置，保留画布和生成历史，支持撤销';
  function finish(){
    if(closed)return;
    closed=true;
    request?.abort();
    preview?.destroy();clear(body);
    dialog.close();dialog.remove();close();
  }
  function show(tab){
    if(active==='changes'&&changeList)changeScroll=body.scrollTop;
    preview?.destroy();preview=null;clear(body);
    active=tab;
    for(const [id,b] of tabs)b.setAttribute('aria-pressed',String(id===tab));
    timeline.hidden=!hasEdits||!['preview','changes'].includes(tab);
    note.textContent=tab==='branches'?'新分支会放到当前画布下方，保留存档中的连线和生成版本。':
      tab==='assets'?'取回素材会新增独立画布节点，同一份文件只入库一次。':
      '从存档对照当前项目。取回时间线会替换当前剪辑，保留画布，可撤销。';
    try{
      if(tab==='preview')preview=mountArchivePreview({host:body,saved,current:now,projectId,cues,cursor});
      else if(tab==='changes'){
        if(changeList)body.append(changeList);
        else{
          changeList=el(body,'div','ar-results');
          changes(changeList,diff,cues,(frame,item)=>{
            cursor={frame,item};
            show('preview');
            tabs.get('preview').focus({preventScroll:true});
          });
        }
      }else if(tab==='assets')assetShelf(body,saved,take);
      else branches(body,saved,now,diff,take);
    }catch(e){note.textContent=e.message||'存档内容无法读取';}
    body.scrollTop=tab==='changes'?changeScroll:0;
  }
  async function take(options){
    if(closed||request)return;
    request=new AbortController();
    body.inert=navbar.inert=timeline.disabled=true;
    note.textContent='正在检查本机素材，关闭窗口可取消。';
    try{await restore(options,compared,request.signal);finish();}
    catch(error){
      if(!closed)note.textContent=error.message||'无法取回，请刷新后重试';
    }finally{
      request=null;
      body.inert=navbar.inert=timeline.disabled=false;
    }
  }
  dialog.oncancel=e=>{e.preventDefault();finish();};
  dialog.showModal();
  show(saved.timeline?.clips?.length||now.timeline?.clips?.length?'preview':'changes');
  return {close:finish};
}
