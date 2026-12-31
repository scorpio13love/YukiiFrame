import * as G from './graph.js';
import {addFramePair,extractPair,lighthouseDocument} from './frame-pair.js';
import {editReferences} from './multi-ref.js';
import {layout,freeSpace,occupancy,dragSlot} from './layout.js';
import {cardWidth,baseWidth,maxWidth,alignments,alignUnits,snapMove,drawSnaps} from './precision.js';
import {insertion,insertPass,wireDraft,applyWiring,promptRoute} from './wire-menu.js';
import {openLibrary,compareMedia,usageAssets} from './library.js';
import {openVault} from './vault.js';
import {openCast} from './cast.js';
import {openMediaCheck} from './media-check.js';
import {mediaRequests} from './media-requests.js';
import {openVersions} from './versions.js';
import {collectTakes,openBoard} from './result-board.js';
import {retouch} from './retouch.js';
import {openSelects} from './selects.js';
import {openJoinShots,openJoinPicker} from './join-shots.js';
import {openRunPlan} from './runplan.js';
import {createBackground} from './background.js';
import {createNavigator,shotUses,usesTake} from './navigator.js';
import {transferTools,importBundle,download} from './transfer.js';
import {openArchiveReview} from './archive-review.js';
import {trialGraph} from './trial-graph.js';
import {openTrial} from './trial-dialog.js';
import {motionControls as takeMotionSettings,openMotionTakes} from './motion-takes.js';
import {renderJobProgress} from './job-progress.js';
import {installCommands,foldControl,toggleCards,flushFolds} from './canvas-tools.js';
import {folded,flushGroups,setFold,projectGroups,groupControl,proxyEndpoint,overviewScene} from './group-fold.js';
import {planRestore,verifyRestore} from './archive-restore.js';
import {createFragmentChannel,isFragmentReference} from './fragment-channel.js';
import {captureFragment,planPaste} from './fragment-plan.js';
import {openFragmentDialog} from './fragment-dialog.js';
import {Workspace,request} from './workspace.js';
import {createImporter} from './imports.js';
import {openTemplates} from './templates.js';
import {instantiate} from './template-graph.js';
import {openStoryDialog} from './story-dialog.js';
import {buildBoard,terminalResults} from './story-plan.js';
import {openRewriteDialog} from './rewrite-dialog.js';
import {promptShelf,rememberPrompt} from './prompt-shelf.js';
import {openPresets} from './model-presets.js';
import {matrixBranches,openMatrix} from './matrix.js';
import {openExportDialog} from './export-dialog.js';
import {exportPlayer} from './export-player.js';
import {promptRows,analyzeRewrite,stageRewrite,branchTargets} from './rewrite-plan.js';
const $ = id => document.getElementById(id);
const icons = {
  board:'M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z',
  search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M15.5 15.5 21 21',
  fold:'M5 9l7 7 7-7',
  story:'M3 4h18v16H3zM3 9h18M9 4v5M15 4v5M7 13h10M7 16h6',
  template:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7',
  queue:'M3 5h18M3 12h9M3 19h9M16 10l6 5-6 5Z',
  chip:'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  time:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  type:'M4 7V4h16v3M12 4v16m-4 0h8',
  copy:'M9 9h12v12H9zM15 6V3H3v12h3',
  spark:'M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9zM18 2v6m-3-3h6',
  retouch:'M6 3v13a2 2 0 0 0 2 2h13M3 6h12a3 3 0 0 1 3 3v12M9 15 21 3',
  refresh:'M20 10a8 8 0 1 0-1 7m1-12v5h-5',
  dice:'M3 3h18v18H3zM8 8h.5m3.5 4h.5m3.5 4h.5',
  play:'M6 4l13 8-13 8Z',
  image:'M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M15 8h1',
  download:'M4 16v4h16v-4M12 3v12l-5-5m5 5 5-5',
  pointer:'M4 3l16 10-7 1-4 7z',
  hand:'M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-13 3l-3-6q0-3 4 0',
  upload:'M4 16v4h16v-4M12 15V3L7 8m5-5 5 5',
  folder:'M2 5h8l2 2h10v13H2zM2 10h20',
  minus:'M5 12h14',plus:'M5 12h14m-7-7v14',
  fit:'M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5',
  film:'M3 4h18v16H3zM7 4v16m10-16v16M3 9h4m10 0h4M3 15h4m10 0h4',
  assemble:'M3 7h18v10H3zM9 7v10M15 7v10M3 3h18M3 21h18',
  undo:'M9 5 3 11l6 6M3 11h12a6 6 0 0 1 6 6v2',
  redo:'m15 5 6 6-6 6m6-6H9a6 6 0 0 0-6 6v2',
  dots:'M5 12h.1m6.9 0h.1m6.9 0h.1',
  close:'M6 6l12 12M6 18 18 6'
};
function decorate(el) {
  el.querySelectorAll('[data-icon]').forEach(icon=>{
    if(icon.title) icon.setAttribute('aria-label',icon.title);
    icon.insertAdjacentHTML('afterbegin','<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[icon.dataset.icon]+'"/></svg>');
  });
}
decorate(document);
const canvas=$('canvas'), world=$('world'), panelBox=$('panel'), section=panelBox.querySelector('section');
const menu=$('menu'), selection=$('selection'), cards=$('cards').content;
const ws=new Workspace(status,notify);
const positions=window.YukiiPositionStore();
const fragments=createFragmentChannel();
let pasteRequest,fragmentDialog,selectsDialog,joinDialog,mediaCheck,storyDialog,rewriteDialog,exportDialog;
const imports=createImporter($('importQueue'),notify);
let doc, revisions, cursor, view, timeline, activeGen, selected=new Set(), edgeId;
let models=[],gpu,editorOnly=false,hand=false,drag,space=false,toastTimer,locked=true;
let manager,frameEditor,archiveReview,trialDialog,motionDialog,trialPosting=false;
const preferred={image:'',video:''};
for(const key of Object.keys(preferred)){
  try{preferred[key]=localStorage.getItem('yukiiframe.default.'+key)||'';}catch{}
}
const editorHint='剪辑版可继续编辑和导出，生成图片需切换到 CPU 或 GPU 版，生成视频需 GPU 版。';
const running=new Map();
const overview=createNavigator({host:$('minimap'),getDocument:()=>doc,onLocate:id=>{
  const n=node(id);
  if(n&&!locked&&!drag){locate(n);canvas.focus({preventScroll:true});}
},onMove:(x,y,finished)=>{
  if(locked||drag||!view)return;
  view.x=canvas.clientWidth/2-x*view.k;
  view.y=canvas.clientHeight/2-y*view.k;
  drawView();
  if(finished)save();
}});
// During a pan or zoom only the viewport changes. During a move the
// coordinates change too, but a node's dimensions stay valid until a
// graph edit or a ResizeObserver callback triggers a full geometry pass.
let mapFrame=0,mapScene,mapMetrics=new WeakMap();
function updateMap(changed=true){
  if(changed)mapScene=null;
  if(mapFrame||!doc)return;
  mapFrame=requestAnimationFrame(()=>{
    mapFrame=0;
    if(!mapScene){
      const nodes=doc.nodes.map(({id,type,x,y,video})=>{
        const element=$(id);
        let size=mapMetrics.get(element);
        if(!size){
          size={width:element.offsetWidth,height:element.offsetHeight};
          mapMetrics.set(element,size);
        }
        return {id,type,x,y,video,...size};
      });
      mapScene=overviewScene(nodes,doc.edges,doc.groups,selected,foldedMembers);
    }
    overview.update({...mapScene,view,width:canvas.clientWidth,height:canvas.clientHeight});
  });
}
new ResizeObserver(updateMap).observe(canvas);
// A project switch waits for task IDs, never for inference itself.
const submitting=new Set();
let branchTask=null,runPlan,shotOrder;
const background=createBackground({button:$('background'),notify,current:()=>ws.project?.id,
  openDevice,openProject:id=>switchProject(id),collect:collectBackground});

function el(parent,tag,text,fn,style){
  const element=document.createElement(tag);
  if(text!=null) element.textContent=text;
  if(fn) element.onclick=fn;
  if(style) element.className=style;
  parent.append(element);
  return element;
}
const button=(parent,text,fn,style)=>el(parent,'button',text,fn,style);
const row=parent=>el(parent,'div',null,null,'row');
function notify(msg){
  $('notice').textContent=msg;
  $('notice').hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('notice').hidden=true,3500);
}
function status(text){
  $('saved').textContent=text;
  if (ws.project && document.activeElement!==$('title')) $('title').value=ws.project.title;
  if(ws.project&&!ws.project.id&&text==='保存中…'&&location.search){
    history.replaceState(null,'',location.pathname);
  }else if(ws.project?.id&&text==='本机已保存'){
    flushFolds(ws.project);
    flushGroups(ws.project);
    timeline?.flushPosition();
    const url=new URL(location.href);
    if(url.searchParams.get('project')!==ws.project.id){
      url.searchParams.set('project',ws.project.id);
      url.searchParams.delete('timeline');
      url.searchParams.delete('roughcut');
      url.searchParams.delete('frame');
      history.replaceState(null,'',url);
    }
  }
}
function guarded(fn){
  return async (...args)=>{try {return await fn(...args);}catch(e){notify(e.message);}};
}
function preview(url,framing){
  const box=$('light');
  box.querySelector('.svd-back')?.remove();
  const image=box.querySelector('img');
  image.src=url;
  image.alt=framing?'图生视频'+(framing.tail?'尾帧':'首帧')+'取景预览':'图片预览';
  box.classList.toggle('svd-frame',!!framing);
  box.style.width=box.style.aspectRatio='';
  box.classList.remove('svd-contain');
  window.YukiiCamera.apply(image,null);
  if(framing)frameImage(image,framing);
  box.showModal();
}
function frameImage(image,n){
  const host=image.parentElement;
  const [w,h]=G.videoSize(n);
  host.style.aspectRatio=w+' / '+h;
  if(host.tagName==='DIALOG')host.style.width='min(90vw,'+(88*w/h)+'vh,'+w+'px)';
  else host.style.flexBasis=Math.min(92,80*w/h)+'px';
  const fit=n.image_fit;
  window.YukiiCamera.apply(image,n.image_crop);
  host.classList.toggle('svd-contain',fit==='contain');
  host.querySelector('.svd-back')?.remove();
  if(fit==='contain'&&image.src){
    const blur=new Image();
    blur.className='svd-back';
    blur.alt='';
    blur.src=image.src;
    image.before(blur);
  }
}
$('light').onclick=()=>$('light').close();
let refreshLibrary;
function panel(title){
  refreshLibrary=null;
  clearTimeout(deviceTimer);
  deviceState=null;
  manager?.destroy();
  manager=null;
  section.replaceChildren();
  panelBox.querySelector('strong').textContent=title;
  panelBox.hidden=false;
  section.scrollTop=0;
}
function item(title,desc,asset){
  const box=el(section,'div',null,null,'item');
  if(asset) showAsset(box,asset);
  el(box,'div',title);
  el(box,'small',desc);
  return box;
}
function showAsset(parent,asset){
  if(!asset?.url) return;
  const tag=asset.kind==='image'?'img':asset.kind;
  if(!['img','video','audio'].includes(tag)) return;
  const media=el(parent,tag);
  if(tag==='img'){
    media.onclick=()=>preview(asset.url);
    media.alt=asset.name;
    media.draggable=false;
  } else {
    media.controls=true;
    media.preload='metadata';
  }
  media.src=asset.url;
}
panelBox.querySelector('button').onclick=()=>panelBox.hidden=true;
function popup(x,y,options){
  menu.replaceChildren();
  for(const [name,action,css,icon] of options.filter(Boolean)){
    const item=button(menu,name,guarded(async()=>{menu.hidden=true;await action();}),css);
    if(icons[icon])item.dataset.icon=icon;
  }
  decorate(menu);
  menu.hidden=false;
  place(menu,Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-10)),
             Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-10)));
}
document.addEventListener('keydown',e=>{
  if(menu.hidden||e.isComposing||document.querySelector('dialog[open]'))return;
  const items=[...menu.querySelectorAll('button:not(:disabled)')];
  const index=items.indexOf(document.activeElement);
  if(!items.length)return;
  if(e.key==='Escape'){
    menu.hidden=true;
    canvas.focus({preventScroll:true});
  }else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
    const next=e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowDown'?(index+1)%items.length:
      index<=0?items.length-1:index-1;
    items[next].focus();
  }else return;
  e.preventDefault();e.stopImmediatePropagation();
});
document.addEventListener('pointerdown',e=>{
  if(!menu.contains(e.target)) menu.hidden=true;
  if(canvas.contains(e.target)) panelBox.hidden=true;
});
const node=id=>doc.nodes.find(n=>n.id===id);
const genFor=()=>node(activeGen)||doc.nodes.find(n=>n.type==='gen');
const pos=(x,y)=>({x:(x-view.x)/view.k,y:(y-canvas.offsetTop-view.y)/view.k});
const center=()=>pos(canvas.clientWidth/2,canvas.clientHeight/2+canvas.offsetTop);
function place(element,x,y){
  element.style.left=x+'px';
  element.style.top=y+'px';
}
function box(nodes){
  const left=Math.min(...nodes.map(n=>n.x)),top=Math.min(...nodes.map(n=>n.y));
  const right=Math.max(...nodes.map(n=>n.x+(n.group?n.width:$(n.id)?.offsetWidth||300)));
  const bottom=Math.max(...nodes.map(n=>n.y+(n.group?n.height:$(n.id)?.offsetHeight||300)));
  return {left,top,right,bottom,width:right-left,height:bottom-top};
}
function measureCard(n){
  const card=$(n.id);
  // New siblings in the same edit have no DOM measurements yet.
  return {w:card?.offsetWidth||cardWidth(n),
    h:card?.offsetHeight|| (n.type==='gen'?(n.video?730:450):n.type==='text'?280:360)};
}
function available(x,y,w=315,h=345,mode='down'){
  const {obstacles}=occupancy(doc,new Set(),measureCard,isFoldedGroup);
  return freeSpace({x:Math.round(x),y:Math.round(y),w,h},obstacles,mode);
}
function snapshot(){
  const {view,pending,exports,...content}=doc;
  return JSON.stringify(content);
}
function save(){
  if(locked)return;
  // Editing a clip must not save the temporary fit as the project's view.
  doc.view={...canvasView()};
  ws.changed();
}
function commit(key){
  const after=snapshot();
  if(cursor===after)return;
  overview.refreshShots?.();
  revisions.push(cursor,key);
  cursor=after;
  save();
  historyButtons();
}
function historyButtons(){
  $('undo').disabled=!revisions.undo.length;
  $('redo').disabled=!revisions.redo.length;
}
function change(fn,key){
  if(locked)return;
  fn();
  commit(key);
  redraw();
}
function resetCanvasActions(){
  clearWireHint();
  drawSnaps(snapGuides,[]);
  clearanceGuide.hidden=true;
  menu.hidden=true;
  menu.replaceChildren();
  if(drag&&canvas.hasPointerCapture(drag.pointer))canvas.releasePointerCapture(drag.pointer);
  drag=null;
  $('marquee').hidden=true;
  canvas.querySelector('.target')?.classList.remove('target');
}
function traverse(direction){
  if(locked||!timeline.captionsReady())return;
  const state=revisions.move(direction,cursor);
  if(!state)return;
  const keepPosition=doc.timeline?.clips?.length&&
    JSON.stringify(doc.timeline.clips)===JSON.stringify(state.timeline?.clips);
  resetCanvasActions();
  Object.assign(doc,state);
  cursor=snapshot();
  timeline.load(doc.timeline,keepPosition?{preserve:true}:undefined);
  selected.clear();
  edgeId=null;
  panelBox.hidden=true;
  redraw();
  save();
}
$('undo').onclick=()=>traverse('undo');
$('redo').onclick=()=>traverse('redo');
const saveNow=guarded(async()=>{
  if(!locked&&timeline.captionsReady(true))await ws.flush();
});
$('saved').onclick=saveNow;
$('title').oninput=()=>{
  if(locked)return;
  ws.project.title=$('title').value.trim()||'未命名项目';
  save();
};
$('title').onblur=()=>{if(ws.project)$('title').value=ws.project.title;};
$('title').onkeydown=e=>{if(e.key==='Enter')e.target.blur();};
window.addEventListener('pagehide',()=>{if(!locked)ws.flush().catch(()=>{});});
window.addEventListener('beforeunload',e=>{
  if(timeline?.hasDraft()||frameEditor?.dirty()||storyDialog?.dirty()||rewriteDialog?.dirty()||imports.busy()){
    e.preventDefault();e.returnValue=true;
  }
});

function openProject(project,initial={}) {
  if(project.document?.schema!==2)throw Error('项目格式不可用，请检查版本');
  pasteRequest?.abort();
  fragmentDialog?.close();
  storyDialog?.close();
  rewriteDialog?.close();
  exportDialog?.close();
  archiveReview?.close();
  selectsDialog?.close();
  selectsDialog=null;
  joinDialog?.close();
  joinDialog=null;
  mediaCheck?.close();
  mediaCheck=null;
  motionDialog?.close();
  motionDialog=null;
  frameEditor?.close();
  runPlan?.close();
  runPlan=null;
  shotOrder=null;
  resetCanvasActions();
  if(imports.busy()){
    imports.clear();
    notify('已切换项目，原项目未完成的素材导入已取消');
  }
  if(branchTask){
    branchTask=null;
    $('branchProgress').hidden=true;
    notify('已停止后续步骤，已提交的任务仍归原项目');
  }
  doc=project.document;
  doc.pending??={};
  doc.exports??=[];
  doc.assetInfo??={};
  // Undo assigns snapshot fields onto the live project. Keep an explicit
  // blank edit even when an older project omitted the timeline entirely.
  doc.timeline??=null;
  ws.activate(project);
  $('title').value=project.title;
  revisions=new G.Revisions();
  selected.clear();
  edgeId=null;
  activeGen=doc.nodes.find(n=>n.type==='gen')?.id;
  running.clear();
  shotLens?.events.abort();
  shotLens=null;
  timelineFit=null;
  view=doc.view||{x:0,y:0,k:1};
  timeline.load(doc.timeline,initial);
  timeline.refreshExports(doc.exports.length);
  for(const n of doc.nodes)if(n.type==='gen')initializeModel(n);
  cursor=snapshot();
  panelBox.hidden=true;
  locked=false;
  redraw();
  // Only a new project needs an initial viewport written to the document.
  if(!doc.view)fit(!project.id);
  for(const [id,task] of Object.entries(doc.pending))watch(id,task,doc);
}
const openLighthouse=guarded(()=>switchProject(null,'lighthouse'));
function sampleCard(parent){
  const entry=button(parent,null,openLighthouse,'lighthouse-card');
  entry.ondblclick=e=>e.stopPropagation();
  entry.title='用内置片段新建独立项目，无需模型';
  const poster=el(entry,'video');
  poster.muted=true;
  poster.playsInline=true;
  poster.preload='metadata';
  poster.src='/lighthouse.mp4#t=0.01';
  poster.setAttribute('aria-hidden','true');
  const preview=()=>{
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)poster.play().catch(()=>{});
  };
  entry.onpointerenter=entry.onfocus=preview;
  entry.onpointerleave=entry.onblur=()=>poster.pause();
  const label=el(entry,'span');
  el(label,'b','试剪「暮色灯塔」');
  el(label,'small','4.63 秒 · 2 个片段 · 无需模型');
  entry.insertAdjacentHTML('beforeend','<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons.plus+'"/></svg>');
}
async function createLighthouse(){
  if(imports.busy())throw Error('请等待当前素材导入完成');
  notify('正在准备灯塔示例…');
  const signal=AbortSignal.timeout(30000);
  const upload=file=>request('assets',file,'POST',{signal});
  const response=await fetch('/lighthouse.mp4',{signal});
  if(!response.ok)throw Error('未能读取内置示例，请检查安装文件');
  const movie=await upload(new File([await response.blob()],'暮色灯塔 · 示例.mp4',{type:'video/mp4'}));
  const pair=await extractPair(movie,'暮色灯塔',upload,signal);
  return request('projects',{title:'暮色灯塔 · 试剪',document:lighthouseDocument(movie,pair)});
}
async function switchProject(id,template=false,copy=false,archive=null){
  if(locked||!timeline.captionsReady())return;
  locked=true;
  document.body.inert=true;
  try {
    await Promise.allSettled([...submitting]);
    await ws.flush();
    const sample=template==='lighthouse';
    const project=sample?await createLighthouse():archive?{title:archive.title.slice(0,65)+' · 存档副本',document:archive.document}:
      id?await request('projects/'+id):{
      title:copy?ws.project.title.slice(0,60)+' · 副本':template==='board'?'湖畔 · 晨昏':'未命名项目',
      document:copy?{...structuredClone(doc),pending:{}}:
        template==='film'?G.createFilmDocument():template==='board'?G.createBoardDocument():G.createDocument(!template)
    };
    // An export of the previous project may have finished during the GET.
    await ws.flush();
    openProject(project,sample?{open:true}:{});
    if(sample)notify('已新建试剪副本。按空格播放，拖动片段边缘可修剪。');
    if(template==='board')notify('右键「湖畔 · 晨昏」组标题，选择「运行镜头组」预览生成顺序');
  } finally {locked=false;document.body.inert=false;}
  if(template==='lighthouse')$('timeline').focus({preventScroll:true});
}
$('projects').onclick=guarded(async()=>{
  panel('本机项目');
  const head=row(section);
  head.classList.add('project-heading');
  const heading=el(head,'strong','最近更新');
  button(head,'空白项目',guarded(()=>switchProject(null))).dataset.icon='plus';
  const recent=el(section,'div',null,null,'project-recent');
  const actions=el(section,'div',null,null,'project-actions');
  el(actions,'strong','从模板新建');
  sampleCard(actions);
  const presets=row(actions);
  button(presets,'文生图模板',guarded(()=>switchProject(null,true))).dataset.icon='image';
  const film=button(presets,'短片模板',guarded(()=>switchProject(null,'film')));
  film.dataset.icon='film';
  const board=button(presets,'分镜模板',guarded(()=>switchProject(null,'board')));
  board.dataset.icon='story';
  el(actions,'strong','项目管理');
  const versions=row(actions);
  button(versions,'另存当前项目为副本',guarded(()=>switchProject(null,false,true))).dataset.icon='copy';
  button(versions,'项目存档',guarded(archives)).dataset.icon='time';
  const templatesButton=button(actions,'画布模板',()=>templates(),'tpl-projects');
  templatesButton.dataset.icon='template';
  decorate(section);
  film.title='提示词 → 图片 → 视频';
  board.title='共享底图 → 清晨与黄昏两条图生图分支';
  templatesButton.title='把本机保存的节点与连线插入当前画布';
  transferTools({section,workspace:ws,switchProject,notify,ready:timeline.captionsReady,
    check:()=>checkMedia(true)});
  await ws.flush();
  const {projects}=await request('projects');
  if (!actions.isConnected)return;
  const query=el(recent,'input',null,null,'project-search');
  query.type='search';
  query.placeholder='搜索本机项目 · '+projects.length;
  query.setAttribute('aria-label','搜索本机项目');
  const entries=[];
  const list=el(recent,'div',null,null,'project-list');
  const empty=el(list,'small','没有匹配的项目',null,'note');
  empty.hidden=projects.length>0;
  empty.role='status';
  query.oninput=()=>{
    const q=query.value.trim().toLowerCase();
    let count=0;
    for(const {name,box} of entries){
      box.hidden=!name.includes(q);
      if(!box.hidden)count++;
    }
    empty.hidden=count>0;
    heading.textContent=q?'搜索结果 · '+count:'最近更新';
    list.scrollTop=0;
  };
  for(const project of projects){
    const current=project.id===ws.project.id;
    const last=positions.resume(project.id),marks=positions.entries(project.id).length;
    const date=new Date(project.updated_at*1000).toLocaleString();
    const frame=Number.isSafeInteger(last?.frame)&&last.frame>=0&&last.frame<36000?' · 上次第 '+(last.frame+1)+' 帧':'';
    const box=item(project.title,date+frame+(marks?' · '+marks+' 个书签':''));
    list.append(box);
    box.firstChild.title=project.title;
    entries.push({name:project.title.toLowerCase(),box});
    if(current)box.classList.add('current');
    const controls=row(box);
    const open=button(controls,current?'当前项目':'打开项目',guarded(()=>switchProject(project.id)));
    open.disabled=current;
    if(!current)box.onclick=event=>{
      if(!event.target.closest('button'))open.click();
    };
    button(controls,'复制本机链接',guarded(async()=>{
      await navigator.clipboard.writeText(location.origin+'/?project='+project.id);
      notify('项目链接已复制，仅在这台电脑上可用');
    }));
  }
});
async function archives(){
  panel('项目存档');
  const owner=ws.project;
  const note=el(section,'small','存档保留画布、素材版本和剪辑。可以对照当前项目，取回部分内容，或打开为独立副本。',null,'note');
  await ws.flush();
  if(owner!==ws.project||!note.isConnected)return;
  const path='projects/'+owner.id+'/snapshots';
  const controls=row(section);
  const title=el(controls,'input',null,null,'archive-title');
  title.placeholder='给这个版本起名';
  title.maxLength=70;
  title.setAttribute('aria-label','存档名称');
  const create=button(controls,'保存存档',guarded(async()=>{
    if(!timeline.captionsReady())return;
    if(!title.value.trim()){title.focus();return notify('请填写存档名称');}
    create.disabled=true;
    try{
      await ws.flush();
      if(owner!==ws.project||!note.isConnected)return;
      if(path!=='projects/'+owner.id+'/snapshots')return archives();
      await request(path,{title:title.value.trim(),version:owner.version});
      if(!note.isConnected)return;
      notify('存档已保存');
      await archives();
    }catch(e){
      if(e.status===409)return notify('项目已在其他窗口更新，请重新打开后再存档');
      throw e;
    }finally{create.disabled=false;}
  }));
  title.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)create.click();};
  const {snapshots}=await request(path);
  if(!note.isConnected)return;
  if(!snapshots.length)item('还没有存档','建议在更换模型或尝试新剪辑前保存。');
  for(const snapshot of snapshots){
    const entry=item(snapshot.title,new Date(snapshot.created_at*1000).toLocaleString()+' · 版本 '+snapshot.version);
    const actions=row(entry);
    const valid=()=>note.isConnected&&!panelBox.hidden&&owner===ws.project&&path==='projects/'+owner.id+'/snapshots';
    button(actions,'对照与取回',guarded(async()=>{
      if(!valid()||!timeline.captionsReady()||archiveReview)return;
      const archive=await request(path+'/'+snapshot.id);
      if(!valid()||locked||archiveReview||!timeline.captionsReady()||document.querySelector('dialog[open]'))return;
      reviewArchive(archive,owner);
    }),'archive-review');
    button(actions,'打开为副本',guarded(async()=>{
      const archive=await request(path+'/'+snapshot.id);
      if(valid())await switchProject(null,false,false,archive);
    }));
    const send=button(actions,'导出存档包',async()=>{
      if(!valid()||send.disabled)return;
      send.disabled=true;
      const status=el(entry,'small','',null,'note');
      try{
        const message=await download(ws,text=>{status.textContent=text;},snapshot);
        status.textContent=message;
      }catch(error){
        if(error.name==='AbortError')status.remove();
        else status.textContent=error.message||'存档打包失败';
      }finally{send.disabled=false;}
    },'archive-download');
    send.title='仅打包该存档中的提示词、画布、素材、剪辑和可用成片';
  }
}
function reviewArchive(archive,project){
  const id=project.id,owner=doc;
  const current=()=>{
    if(locked||project!==ws.project||project.id!==id||owner!==doc)throw Error('项目已变化，请重新打开存档');
    return snapshot();
  };
  timeline.pause();
  const saved=archive.document;
  archiveReview=openArchiveReview({
    archive,projectId:id,current,
    async restore(options,compared,signal){
      if(current()!==compared)throw Error('对照期间项目已更新，请刷新对照再取回');
      if(!timeline.captionsReady())throw Error('请先完成当前剪辑再取回');
      const area=doc.nodes.length?box(doc.nodes):{left:0,bottom:-110};
      const {patch,nodes}=planRestore(saved,doc,{...options,x:area.left,y:area.bottom+110});
      const edit=options.mode==='timeline';
      if(edit&&JSON.stringify(doc.timeline)===JSON.stringify(patch.timeline))throw Error('时间线已与存档一致');
      await verifyRestore({patch,nodes},signal);
      signal.throwIfAborted();
      if(current()!==compared)throw Error('检查素材期间项目已更新，请刷新对照再取回');
      resetCanvasActions();
      Object.assign(doc,patch);
      if(edit)timeline.load(doc.timeline);
      selected=new Set(nodes.map(n=>n.id));edgeId=null;
      if(!edit)activeGen=nodes.find(n=>n.type==='gen')?.id||activeGen;
      commit();panelBox.hidden=true;redraw();cutCount();
      if(edit)timeline.toggle(true);
      else fit(true,nodes);
      notify(edit?'已取回存档的时间线，画布保留，可撤销':
        '已取回 '+nodes.length+' 个节点，原画布和时间线保留，可撤销');
    },
    close(){archiveReview=null;}
  });
}
// Timeline edits should update badges without rebuilding cards or stopping
// their players. Only index the rendered version buttons, never the media.
const takeLinks=new WeakMap();
function refreshTakeLinks(){
  const uses=shotUses(doc);
  for(const b of $('nodes').querySelectorAll('.cut-jump')){
    const link=takeLinks.get(b);
    if(!link)continue;
    const counts=new Map();
    for(const clip of uses.get(link.id)||[]){
      const take=link.versions.find(v=>usesTake(clip,v));
      if(take)counts.set(take,(counts.get(take)||0)+1);
    }
    const exact=counts.has(link.current);
    link.targets=exact?[link.current]:[...counts.keys()];
    const total=link.targets.reduce((sum,v)=>sum+counts.get(v),0);
    b.hidden=!total;
    b.classList.toggle('other-take',!exact);
    const title=(exact?'在轨':'其他版在轨')+' '+total;
    if(b.textContent!==title)b.textContent=title;
    b.title=(exact?'当前版本':'同节点其他版本')+'在时间线上使用了 '+total+' 次，'+(total>1?'重复点击依次定位':'点击定位');
    for(const [btn,take,base] of link.buttons){
      const count=counts.get(take);
      btn.classList.toggle('on-track',!!count);
      const label=base+(count?' · 已入轨 '+count+' 次':'');
      if(btn.title!==label){btn.title=label;btn.setAttribute('aria-label',label);}
    }
  }
}
function cutCount(){
  overview.refreshShots?.();
  refreshTakeLinks();
  $('clipCount').textContent=['clips','audio','overlays','cutaways'].reduce((n,key)=>n+(doc.timeline?.[key]?.length||0),0);
}
let wasOpen=false,timelineFit=null,shotLens=null;
function canvasView(){
  if(shotLens)return shotLens.saved;
  // Zoom and focus replace view. Panning and the minimap mutate it in place.
  if(timelineFit&&timelineFit.fitted===view&&timelineFit.x===view.x&&timelineFit.y===view.y)
    return timelineFit.original;
  return view;
}
function resizeTimeline(){
  const height=$('timeline').offsetHeight;
  document.documentElement.style.setProperty('--cut-height',height+'px');
  $('cut').classList.toggle('active',timeline.isOpen());
  if(shotLens){
    wasOpen=height>0;
    positionShot();
    return;
  }
  if(!wasOpen&&height&&!locked&&doc.nodes.length){
    const bounds=box(doc.nodes);
    if(view.y+(bounds.top+bounds.height)*view.k>canvas.clientHeight-24){
      const original=view;
      fit(false);
      timelineFit={original,fitted:view,x:view.x,y:view.y};
    }
  }else if(!height&&timelineFit){
    const restored=canvasView();
    timelineFit=null;
    if(restored!==view){view=restored;draw();}
  }
  wasOpen=height>0;
}
$('timeline').addEventListener('resize',()=>{if(timeline)resizeTimeline();});
function timelineVisibility(open){
  const url=new URL(location.href);
  if(ws.project?.id!==url.searchParams.get('project'))return;
  if(open)url.searchParams.set('timeline','1');
  else url.searchParams.delete('timeline');
  if(url.href!==location.href)history.replaceState(null,'',url);
}
$('cut').onclick=()=>{panelBox.hidden=true;timeline.toggle();};
function assetName(asset){
  return doc.assetInfo[asset.url]?.name||asset.name;
}
function toCut(asset,n){
  if(!asset)return notify('请先生成或导入素材');
  panelBox.hidden=true;
  timeline.add({...asset,name:assetName(asset),originNodeId:n?.id});
}
function selectRanges(asset,n,time=0,selection){
  if(locked||selectsDialog||document.querySelector('dialog[open]')||!timeline.captionsReady())return;
  if(asset?.kind!=='video'||!asset.url)return notify('请先选择可用视频');
  const owner=doc;
  // Keep the selected file, even if a background take becomes the newest version.
  const source={kind:'video',name:assetName(asset),url:asset.url,id:asset.id,originNodeId:n?.id};
  for(const player of document.querySelectorAll('video,audio'))player.pause();
  timeline.pause();
  selectsDialog=openSelects({
    asset:source,time,selection,fps:owner.timeline?.fps||24,
    async source(signal){
      const body={url:source.url};
      const meta=await request('video-info',body,'POST',{signal});
      try{
        const index=await request('video-index',body,'POST',{signal});
        return {...meta,...index};
      }catch(error){
        if(signal.aborted)throw error;
        return meta;
      }
    },
    async extract({selection:range,index,time,action,width,height,signal}){
      const valid=()=>owner===doc&&!locked&&!signal.aborted;
      if(!valid())return false;
      // The midpoint is already inside the chosen frame, even for a final
      // packet shorter than the generic decoder's millisecond end guard.
      const frame=await window.YukiiFrames.capture(source.url,time,{start:time,signal});
      if(!valid())return false;
      const take=G.videoTake(owner,source,n);
      const clip={name:source.name,assetId:source.id,originNodeId:n?.id};
      return addFrame(frame.blob,{clip,time:frame.time,continueShot:action==='continue',signal,
        picked:{source,take,width,height,range:{...range,index,originNodeId:n?.id}}},valid);
    },
    async submit(ranges,signal){
      if(owner!==doc||locked||signal.aborted)return false;
      const added=await timeline.addRanges(source,ranges,signal);
      if(!added||owner!==doc)return false;
      panelBox.hidden=true;
      notify('已加入 '+ranges.length+' 个片段，可一次撤销');
      return true;
    },
    close(){selectsDialog=null;}
  });
}
function joinShots(n,take){
  if(locked||joinDialog||document.querySelector('dialog[open]')||!timeline.captionsReady())return;
  const owner=doc, gen=currentGen(n);
  const plan=G.shotJoin(owner,take);
  if(!plan||!gen?.versions.includes(take))return notify('原选段或续拍版本已变化，请重新选片');
  const clip={id:take.id,url:take.url,name:assetName(take),kind:'video',originNodeId:n.id};
  reviewJoin(plan,clip,()=>node(n.id)===n&&currentGen(n)===gen&&gen.versions.includes(take)&&
    G.sameSettings(plan,G.shotJoin(owner,take)));
}
function joinExisting(n){
  if(locked||joinDialog||document.querySelector('dialog[open]')||!timeline.captionsReady())return;
  const owner=doc;
  const origin=()=>G.cutSource(owner,G.continuationCut(n.frameSource));
  const plan=origin();
  if(!plan)return notify('未找到唯一对应的原视频');
  const items=G.joinCandidates(owner,plan.source.url);
  if(!items.length)return notify('请先将另一段视频导入本项目');
  const named=v=>({...v,name:assetName(v)});
  for(const player of document.querySelectorAll('audio,video'))player.pause();
  timeline.pause();
  joinDialog=openJoinPicker({items:items.map(named),close(){joinDialog=null;},
    choose(clip){
      const valid=()=>owner===doc&&node(n.id)===n&&G.sameSettings(plan,origin())&&
        G.joinCandidates(owner,plan.source.url).some(v=>v.id===clip.id&&v.url===clip.url);
      if(locked||!valid())return notify('选段或素材已变化，请重新选择');
      reviewJoin(plan,clip,valid,async signal=>{
        const index=await request('video-index',{url:clip.url},'POST',{signal});
        const edges=index.edges_us;
        if(edges?.length>=3&&edges[0]===0&&Number.isSafeInteger(edges[1]))return edges[1]/1e6;
        return 0;
      });
    }
  });
}
function reviewJoin(plan,clip,valid,getFirstFrame){
  const owner=doc;
  const {source,start,end,fps}=plan;
  const tail=timeline.joinTail();
  const tailId=window.YukiiJoinMatches(tail,source,start,end)?tail.id:null;
  for(const player of document.querySelectorAll('audio,video'))player.pause();
  timeline.pause();
  joinDialog=openJoinShots({source:{...source,name:assetName(source)},take:clip,start,end,fps,tailId,getFirstFrame,
    async submit({skip,tailId:reuse,transition},signal){
      if(signal.aborted||locked||owner!==doc)return false;
      if(!valid()||(reuse!=null&&reuse!==tailId))
        throw Error('原选段或续拍版本已变化，请重新打开续拍入轨');
      const added=await timeline.joinShots({source:{...source,name:assetName(source)},take:clip,
        start,end,skip,tailId:reuse,transition},signal);
      if(!added||owner!==doc)return false;
      panelBox.hidden=true;
      notify(reuse?'已在原选段后追加续拍，可一次撤销':'已加入原选段与续拍，可一次撤销');
      return true;
    },
    close(){joinDialog=null;}
  });
}
function toOverlay(asset,n,target){
  if(locked||!asset||!timeline.captionsReady())return;
  if(!doc.timeline?.clips?.length)return notify('请先将图片或视频加入主画面轨道');
  panelBox.hidden=true;
  return timeline.addOverlay({...asset,name:assetName(asset),originNodeId:n?.id},target);
}
// A generated take's actual input can differ from the generator's current wire.
function frameOrigin(asset,n){
  if(asset.kind!=='video')return;
  const gen=currentGen(n);
  const matches=v=>v.url===asset.url&&(!asset.id||v.id===asset.id);
  const take=asset.params?.url?asset:gen?.versions?.find(matches)??
    doc.nodes.find(x=>x.type==='gen'&&x.versions?.some(matches))?.versions.find(matches);
  if(!take?.params?.url)return;
  const input=G.source(doc,gen,'image');
  const still=input?.asset?.url===take.params.url?input:
    doc.nodes.find(x=>x.asset?.url===take.params.url&&x.frameSource?.composition);
  const ref=still?.frameSource?.composition;
  if(Number.isInteger(ref?.index)&&ref.index>=0&&Number.isInteger(ref.fps)&&ref.fps>0&&ref.fps<=60)return ref;
}
function toCutaway(asset,n,target){
  if(locked||!asset||!timeline.captionsReady())return;
  const {id:originNodeId}=n||{};
  panelBox.hidden=true;
  return timeline.addCutaway({...asset,name:assetName(asset),originNodeId},frameOrigin(asset,n),target);
}
function importLayer(place){
  const owner=doc;
  const file=document.createElement('input');
  file.type='file';
  file.accept='image/*,video/*';
  file.onchange=()=>{
    if(locked||doc!==owner||!file.files.length)return;
    panelBox.hidden=true;
    imports.add([...file.files],([asset])=>{
      if(owner!==doc||locked||!asset)return;
        if(asset.kind==='audio')return notify('请使用图片或视频');
        place(asset);
    });
  };
  file.click();
}
async function addMany(assets){
  if(locked)return false;
  const owner=doc, sectionBefore=section.firstChild;
  const added=await timeline.addMany(assets);
  if(!added||doc!==owner)return false;
  if(section.firstChild===sectionBefore)panelBox.hidden=true;
  notify('已按顺序加入 '+assets.length+' 个片段，可一次撤销');
  return true;
}
function canvasMedia(ids){
  const items=[];
  for(const id of ids){
    const source=node(id);
    const media=G.media(doc,source);
    if(media?.url)items.push({...media,name:assetName(media),originNodeId:id});
  }
  return items;
}
function roughcut(items,group,extraCues=null){
  if(locked||!timeline.captionsReady()||document.querySelector('dialog[open]'))return;
  if(!items.length)return notify('请先导入素材，或选中画布上的图片、视频、音频');
  const owner=doc;
  panelBox.hidden=true;
  // Anchor audio-only imports and their subtitles at the same playhead.
  timeline.pause();
  const captionContext=timeline.captionContext();
  window.YukiiRoughcut.open({items,captionContext,extraCues,
    groupName:group?.name,
    saveOrder:group&&items.length>1?ordered=>{
      if(owner!==doc||locked)throw Error('项目已切换，请重新选择镜头组');
      G.orderGroup(doc,group,ordered);
      if(selected.size===group.ids.length&&group.ids.every(id=>selected.has(id)))select(group.ids);
      commit();
      draw();
    }:null,
    getMedia:item=>$(item.originNodeId)?.querySelector('video,audio'),
    async submit(ordered,settings){
      if(locked||owner!==doc||settings.signal?.aborted)return false;
      const added=await timeline.assemble(ordered,{...settings,captionContext});
      if(added&&owner===doc){
        select([]);
        fit(false);
      }
      return added;
    }
  });
}
$('assemble').onclick=()=>{
  if(locked||!doc)return;
  const items=canvasMedia(selected.size?selected:doc.nodes.map(n=>n.id));
  if(!items.length&&!doc.nodes.length){
    const input=document.createElement('input');
    input.type='file';
    input.multiple=true;
    input.accept=$('file').accept;
    input.onchange=()=>importFiles([...input.files],null,null,true);
    input.click();
  }else roughcut(items);
};
async function beforeExport(){
  const owner=ws.project;
  await ws.flush();
  if(ws.project!==owner||!owner.id)throw Error('请先保存当前项目');
  return owner.id;
}
function recordExport(url,sequence,projectId,warning){
  if(!/^\/exports\/[a-f0-9]{32}\.mp4$/.test(url))return;
  if(projectId&&projectId!==ws.project.id)return;
  doc.exports=doc.exports.filter(entry=>entry.url!==url);
  doc.exports.unshift({url,sequence,created:Date.now()});
  doc.exports.length=Math.min(20,doc.exports.length);
  // Server-side history is independent of editing. Do not cause a conflicting
  // project save merely because a background export finished in another tab.
  if(!projectId||warning)ws.changed();
  refreshExportLabel();
  if(!panelBox.hidden&&section.querySelector('.export-status'))showExports();
}
function refreshExportLabel(){
  timeline.refreshExports(doc.exports.length);
  const link=section.querySelector('.export-history');
  if(link)link.textContent='本项目成片记录 · '+doc.exports.length;
}
async function monitorExports(anchor){
  const owner=ws.project,id=owner.id;
  const active=()=>id&&owner===ws.project&&id===owner.id&&anchor.isConnected&&!panelBox.hidden;
  if(!active())return;
  try{
    const result=await request('projects/'+id+'/exports');
    if(!active())return;
    const entries=new Map(doc.exports.map(entry=>[entry.url,entry]));
    for(const item of result.exports)entries.set(item.url,item);
    const latest=[...entries.values()].sort((a,b)=>b.created-a.created).slice(0,20);
    const changed=latest.length!==doc.exports.length||latest.some((item,i)=>item.url!==doc.exports[i]?.url);
    doc.exports=latest;
    refreshExportLabel();
    if(changed&&anchor.classList.contains('export-status'))return showExports();
    anchor.textContent=result.active?'正在后台导出 '+result.active+' 条影片…':'';
    anchor.hidden=!result.active;
    if(result.active)setTimeout(()=>{if(active())monitorExports(anchor);},1200);
  }catch{
    if(!active())return;
    anchor.hidden=false;
    anchor.textContent='无法刷新成片记录，正在显示本机缓存';
  }
}
const reusingMovies=new Set();
function restoreMovie(sequence,frame){
  if(locked||!timeline.captionsReady())return false;
  if(!timeline.canReplace()){
    notify('请等待导出、取帧或素材入轨完成');
    return false;
  }
  doc.timeline=structuredClone(sequence);
  timeline.load(doc.timeline,frame==null?undefined:{frame,open:true});
  if(frame==null)timeline.toggle(true);
  panelBox.hidden=true;
  commit();
  cutCount();
  return true;
}
function compareExports(){
  if(locked||drag||exportDialog||document.querySelector('dialog[open]')||!timeline.captionsReady())return;
  if(doc.exports.length<2)return notify('请先导出两版成片');
  const owner=doc,project=ws.project,entries=doc.exports.slice();
  timeline.pause();
  for(const video of section.querySelectorAll('video'))video.pause();
  exportDialog=openExportDialog({
    entries,left:1,right:0,controller:exportPlayer,
    restore(entry,frame){
      if(owner!==doc||project!==ws.project||!entries.includes(entry)||!Number.isInteger(frame)||
          !doc.exports.some(item=>item.url===entry.url)){
        notify('成片记录已变化，请重新打开对照');
        return false;
      }
      return restoreMovie(entry.sequence,frame);
    },
    close(){exportDialog=null;}
  });
}
function showExports(){
  panel('成片记录');
  monitorExports(el(section,'small','',null,'note export-status'));
  el(section,'small','保留本项目最近 20 次成功导出的剪辑快照。恢复只影响时间线，可以撤销。',null,'note');
  if(doc.exports.length>=2){
    const compare=button(section,'对照两版成片',guarded(compareExports),'export-compare');
    compare.title='并排或拖动分界线，逐帧对照本项目任意两次导出';
    compare.setAttribute('aria-haspopup','dialog');
  }
  if(!doc.exports.length)item('暂无成片','将素材加入时间线后点击导出 MP4。');
  for(const {url,sequence,created} of doc.exports){
    const name=new Date(created).toLocaleString();
    const area=sequence.workArea;
    const {frames}=window.YukiiTransitions.measure(sequence.clips,sequence.fps);
    const duration=(area?area.end-area.first:frames)/sequence.fps;
    const range=area?'区间 · 第 '+(area.first+1)+'–'+area.end+' 帧 · ':'';
    const entry=item(name,range+sequence.width+' × '+sequence.height+' · '+sequence.fps+' fps · '+duration.toFixed(2)+' 秒',
      {url,kind:'video',name});
    const actions=row(entry);
    actions.classList.add('export-actions');
    const a=el(actions,'a','下载 MP4');
    a.href=url;a.download='';
    const reuse=button(actions,'放到画布',guarded(async()=>{
      if(locked||!ws.project?.id||!timeline.captionsReady())return;
      const project=ws.project,owner=doc,id=project.id;
      const movie=/^\/exports\/([a-f0-9]{32})\.mp4$/.exec(url)?.[1];
      if(!movie)return notify('请先恢复有效的本机成片记录');
      if(reusingMovies.has(movie))return notify('这条成片正在入库');
      reusingMovies.add(movie);
      reuse.disabled=true;
      reuse.textContent='正在入库…';
      try{
        const asset=await request('projects/'+id+'/exports/'+movie+'/asset',{});
        if(project!==ws.project||project.id!==id||owner!==doc||locked)return;
        if(asset?.kind!=='video'||!/^\/api\/assets\/[a-f0-9]{64}$/.test(asset.url))throw Error('未收到成片素材回执');
        const n=putAsset(asset);
        locate(n);
        notify('成片已作为独立视频素材放到画布');
      }finally{reusingMovies.delete(movie);reuse.disabled=false;reuse.textContent='放到画布';}
    }),'export-reuse');
    button(actions,'恢复剪辑快照',()=>restoreMovie(sequence));
  }
}

const eligible=video=>models.filter(m=>m.ready&&(m.capability==='video')===!!video);
function rememberModel(n,model,name=model?.name){
  // A project may move to another path or machine. Keep a display hint only,
  // never infer identity from a directory name.
  if(typeof name==='string'&&name&&!/[\\/:{}\u0000-\u001f]/.test(name))n.modelName=name.slice(0,255);
  else delete n.modelName;
}
function useModel(n,m){
  if(n.video&&n.h3&&m.kind!=='H3-Video'){
    const promptWire=doc.edges.find(e=>e.to===n.id&&e.port==='text');
    if(promptWire)G.disconnect(doc,promptWire.id);
  }
  if(n.video)G.applyVideoModel(n,m);
  n.model=m.id;
  if(m.kind!=='P-H3')delete n.extra_images;
  if(m.kind==='P-H3')n.steps=8;
  rememberModel(n,m);
}
function initializeModel(n){
  if(n.model){
    if(!n.modelName)rememberModel(n,models.find(m=>m.id===n.model));
    return;
  }
  const choices=eligible(n.video).filter(m=>(!n.h3||m.kind==='H3-Video')&&(!n.extra_images||m.kind==='P-H3'));
  const id=preferred[n.video?'video':'image'];
  if(choices.length){
    const choice=choices.find(m=>m.id===id)||choices[0];
    useModel(n,choice);
    return choice;
  }
}
const data=(root,name)=>root.querySelector('[data-ui="'+name+'"]');
const currentGen=n=>n?.type==='gen'?n:G.source(doc,n,'result');
function cloneTemplate(n){
  const element=cards.querySelector('.'+n.type).cloneNode(true);
  const first=doc.nodes.find(m=>m.type===n.type)===n;
  const prefix=first?'':n.id+'-';
  for(const child of element.querySelectorAll('[id]')){
    child.dataset.ui=child.id;
    child.id=prefix+child.id;
  }
  for(const label of element.querySelectorAll('label[for]'))label.htmlFor=prefix+label.htmlFor;
  if(n.type==='result')element.querySelector('circle').setAttribute('fill','url(#'+prefix+'sun)');
  decorate(element);
  return element;
}
function editable(el,n,key,fn){
  el.value=n[key];
  el.oninput=()=>{
    n[key]=['number','range'].includes(el.type)?Number(el.value):el.value;
    fn?.();
    commit(n.id+key);
    updateStale();
  };
}
function promptTools(n,prompt,meter){
  const owner=doc;
  return promptShelf(prompt,n.h3?'video':'image',value=>{
    if(locked||doc!==owner||node(n.id)!==n||!prompt.isConnected)return false;
    n.prompt=prompt.value=value;
    meter();
    commit(); // Keep a library replacement separate from the last keystroke.
    updateStale();
    return true;
  });
}
function textCard(n,root){
  const prompt=data(root,'prompt'),meter=data(root,'count');
  const expand=button(meter.parentElement,'展开',()=>{
    const open=root.classList.toggle('prompt-open');
    expand.textContent=open?'收起':'展开';
    expand.setAttribute('aria-expanded',String(open));
  },'prompt-expand');
  data(root,'copy').before(expand);
  expand.setAttribute('aria-controls',prompt.id);
  expand.setAttribute('aria-expanded','false');
  expand.title='切换提示词编辑区高度';
  prompt.setAttribute('aria-describedby',meter.id);
  const count=()=>{
    const length=n.prompt.length;
    meter.textContent=length+' / '+prompt.maxLength;
    meter.classList.toggle('near-limit',length>=prompt.maxLength*.9);
    meter.title='提示词长度上限为 '+prompt.maxLength+' 字符';
  };
  editable(prompt,n,'prompt',count);
  expand.before(promptTools(n,prompt,count));
  count();
  data(root,'copy').onclick=guarded(async()=>{
    await navigator.clipboard.writeText(n.prompt);
    notify('提示词已复制');
  });
}
function modelChoices(n,model){
  model.disabled=editorOnly;
  if(editorOnly){
    model.replaceChildren(new Option('剪辑版 · '+(n.modelName||'保留生成参数'),n.model));
    return;
  }
  const choices=eligible(n.video);
  model.replaceChildren(...choices.map(m=>new Option(m.label||m.name,m.id)));
  initializeModel(n);
  const checking=n.video&&models.some(m=>m.checking);
  if(!choices.some(m=>m.id===n.model))
    model.add(new Option(checking?'正在检测 CUDA':n.model?'原模型不可用'+(n.modelName?' · '+n.modelName:''):'暂无可用模型',n.model));
  model.value=n.model;
  model.oninput=()=>{
    const choice=choices.find(m=>m.id===model.value);
    if(!choice)return;
    const changed=!!n.h3!==(choice.kind==='H3-Video');
    useModel(n,choice);
    commit(n.id+'model');
    if(n.video&&(changed||n.h3)){
      replaceGenerator(n);
      data($(n.id),'model').focus({preventScroll:true});
    }
    refreshJobs();
  };
}
function replaceGenerator(n){
  const old=$(n.id),card=renderNode(n,doc.nodes.indexOf(n));
  observer.unobserve(old);
  old.replaceWith(card);
  observer.observe(card);
  updateSelection();
  updateDuration(n);
  draw();
}
function updateDuration(n){
  for(const e of doc.edges)if(e.from===n.id&&e.port==='result'&&!G.version(doc,node(e.to))){
    const result=$(e.to);
    if(result)data(result,'meta').textContent=timing(n);
  }
}
function timing(options){
  const {fps}=G.videoOptions(options);
  return fps+' fps · '+Number((G.videoFrames(options)/fps).toFixed(2))+' 秒';
}
const videoFormats=[['1024x576','横屏 16:9'],['576x1024','竖屏 9:16'],['768x768','方形 1:1']];
function videoFramingLabel(n){
  if(n.h3&&(n.mode==='txt2vid'||(!n.mode&&!n.url)))
    return G.videoSize(n).join(' × ')+' · 文生视频';
  const mode=n.image_crop?'自定取景 '+Math.round(100*n.image_crop.zoom)+'%':n.image_fit==='contain'?'完整画面':'居中裁剪';
  return G.videoSize(n).join(' × ')+' · '+mode;
}
const h3Formats=[
  ['384x224','横屏'],['384x384','方形'],['224x384','竖屏'],
  ['640x384','横屏'],['512x512','方形'],['384x640','竖屏'],['1280x720','实验 · 高显存']
];
function frameCropButton(n,root,image,group,formats,setSize,tail=false){
  const key=tail?'end_image_crop':'image_crop';
  const current=()=>tail?{url:n.end_image,kind:'image',name:'尾帧'}:G.media(doc,G.source(doc,n,'image'));
  const label=tail?(n[key]?'调整':'取景'):(n[key]?'调整取景':'自定取景');
  const crop=button(group,label,()=>{
    if(locked||frameEditor||!root.isConnected)return;
    const original=current();
    if(!original?.url)return notify('请先连接或生成图片');
    const [width,height]=G.videoSize(n);
    frameEditor=window.YukiiCamera.open({
      clip:{kind:'image',url:original.url,name:assetName(original),camera:n[key]?[{t:0,...n[key]}]:null},
      width,height,frames:1,fps:1,formats,frameLabel:tail?'尾帧':'首帧',
      dismiss(){frameEditor=null;},
      save(keys,w,h){
        if(locked||node(n.id)!==n||current()?.url!==original.url)
          return notify('输入图片已变化，请重新取景');
        change(()=>{
          setSize(w+'x'+h);
          if(!tail)delete n.image_fit;
          if(keys){
            const {x,y,zoom}=keys[0];
            n[key]={x,y,zoom};
          }else delete n[key];
        });
      }
    });
  },tail?'h3-tail-crop':'svd-crop');
  crop.dataset.ui=tail?'end_crop':'crop';
  crop.disabled=image.hidden;
  crop.title=tail?'调整尾帧位置和缩放，生成画幅与首帧共用':
    image.hidden?'在首张图片生成后可调整取景':'调整首帧位置和缩放，应用后采用裁剪填充';
  if(tail)crop.setAttribute('aria-label','调整尾帧取景');
  return crop;
}
function motionControls(n,root){
  const field=name=>data(root,name), values=G.videoOptions(n);
  const shot=field('conditioning').querySelector('.row');
  const image=field('sourceImage');
  const frame=el(shot,'div',null,null,'svd-frame');
  if(!image.hidden){
    image.before(frame);
    frame.append(image);
    image.onclick=()=>preview(image.src,n);
    image.title='放大查看首帧取景';
    frameImage(image,n);
  }else frame.remove();
  const group=el(shot,'div',null,null,'svd-framing');
  field('clearInput').before(group);
  const resolution=el(group,'small','',null,'svd-size');
  const fit=el(group,'select');
  fit.dataset.ui='image_fit';
  fit.setAttribute('aria-label','首帧取景');
  fit.add(new Option(n.image_crop?'自定裁剪':'居中裁剪','cover'));
  fit.add(new Option('完整画面','contain'));
  fit.value=values.image_fit||'cover';
  fit.title='按生成画幅裁剪，或切换到完整画面并用模糊背景补边。切换到完整画面会清除自定裁剪。';
  const crop=frameCropButton(n,root,image,group,videoFormats,setSize);
  fit.oninput=()=>{
    if(fit.value==='contain'){
      n.image_fit='contain';
      delete n.image_crop;
      crop.textContent='自定取景';
      fit.options[0].textContent='居中裁剪';
    }
    else delete n.image_fit;
    if(!image.hidden)frameImage(image,n);
    commit();
    updateStale();
  };
  const label=field('size').parentElement;
  label.replaceChildren('帧率与时长');
  const fps=el(label,'select');
  fps.dataset.ui='fps';
  const sequence=el(root.querySelector('.pad'),'label','连续生成',null,'svd-sequence');
  root.querySelector('.params').before(sequence);
  const format=el(root.querySelector('.pad'),'label','生成画幅',null,'svd-sequence svd-format');
  sequence.before(format);
  const size=el(format,'select');
  size.dataset.ui='video_size';
  size.setAttribute('aria-label','生成画幅');
  for(const [value,label] of videoFormats)size.add(new Option(label+' · '+value.replace('x','×'),value));
  size.value=values.video_size||videoFormats[0][0];
  function setSize(value){
    if(value===videoFormats[0][0])delete n.video_size;
    else n.video_size=value;
  }
  size.oninput=()=>{
    setSize(size.value);
    if(!image.hidden)frameImage(image,n);
    updateTiming();
    commit();updateStale();
  };
  const segments=el(sequence,'select');
  segments.dataset.ui='segments';
  segments.setAttribute('aria-label','连续生成段数');
  sequence.title='每段使用上一段的尾帧，种子逐段加一。每完成一段都会保留一版累计视频。';
  for(let i=1;i<=4;i++)segments.add(new Option(i+' 段 · '+G.videoFrames({segments:i})+' 帧',i));
  segments.value=values.segments||1;
  const hint=el(sequence,'small');
  function updateTiming(){
    resolution.textContent=G.videoFrames(n)+' 帧 · '+G.videoSize(n).join(' × ');
    hint.hidden=!(n.segments>1);
    hint.textContent='逐段续拍并保存版本，预计耗时约为单段的 '+(n.segments||1)+' 倍';
    fps.replaceChildren();
    for(let f=4;f<=14;f++)fps.add(new Option(timing({...n,fps:f}),f));
    fps.value=G.videoOptions(n).fps;
  }
  updateTiming();
  segments.oninput=()=>{
    if(segments.value==='1')delete n.segments;
    else n.segments=Number(segments.value);
    updateTiming();
    updateDuration(n);
    commit(n.id+'segments');
    refreshJobs();
  };
  fps.oninput=()=>{
    n.fps=Number(fps.value);
    updateDuration(n);
    commit(n.id+'fps');updateStale();
  };
  const panel=el(root.querySelector('.pad'),'div',null,null,'svd-motion');
  root.querySelector('.params').after(panel);
  function slider(title,key,min,max,step,tip){
    const label=el(panel,'label',title);
    label.title=tip;
    const value=el(label,'output'),input=el(label,'input');
    input.dataset.ui=key;
    input.setAttribute('aria-label',title);
    const initial=Number(values[key]);
    // Keep fine-grained values until the user moves the slider.
    const precise=step<1&&Number.isFinite(initial)&&Number(initial.toFixed(2))!==initial;
    Object.assign(input,{type:'range',min,max,step:precise?'any':step,value:values[key]});
    const show=()=>value.value=step===1||input.step==='any'?input.value:Number(input.value).toFixed(2);
    show();
    input.oninput=()=>{
      input.step=step;
      n[key]=Number(input.value);show();
      commit(n.id+key);updateStale();
    };
  }
  slider('运动强度','motion_bucket_id',1,255,1,'SVD 运动分桶，值越高通常运动幅度越大，默认 127');
  slider('首帧扰动','noise_aug_strength',0,1,.01,'给首帧加入的噪声，值越大越可能偏离原图，默认 0.02');
}
function h3EndFrame(n,pad,params){
  const row=el(pad,'div',null,null,'h3-end');
  params.before(row);
  const label=el(row,'span','尾帧');
  label.title='只约束最后一段的结束画面，可独立调整位置和缩放';
  const view=button(row,null,()=>preview(n.end_image,{h3:true,tail:true,video_size:n.video_size,
    image_crop:n.end_image_crop}),'h3-end-preview');
  view.dataset.ui='end_preview';
  view.title='预览尾帧构图 · '+(n.end_image_crop?Math.round(100*n.end_image_crop.zoom)+'%':'居中裁剪');
  view.hidden=!n.end_image;
  const fitThumb=()=>{
    const [w,h]=G.videoSize(n);
    view.style.width=Math.min(46,32*w/h)+'px';
    view.style.height=Math.min(32,46*h/w)+'px';
  };
  if(n.end_image){
    const thumb=el(view,'img');
    thumb.src=n.end_image;
    thumb.alt='预览尾帧';
    fitThumb();
    window.YukiiCamera.apply(thumb,n.end_image_crop);
  }
  const choose=el(row,'select');
  choose.dataset.ui='end_image';
  choose.setAttribute('aria-label','项目尾帧图片');
  const refresh=()=>{
    const images=doc.assets.filter(a=>a.kind==='image');
    choose.replaceChildren(new Option('可选 · 从项目选择',''));
    for(const a of images)choose.add(new Option(assetName(a),a.url));
    if(n.end_image&&!images.some(a=>a.url===n.end_image))choose.add(new Option('已选尾帧',n.end_image));
    choose.value=n.end_image||'';
    choose.title=choose.selectedOptions[0].text;
  };
  refresh();
  choose.onpointerdown=refresh;
  choose.onchange=()=>{
    if(locked||node(n.id)!==n)return;
    const value=choose.value;
    change(()=>{
      if(value!==n.end_image)delete n.end_image_crop;
      if(value)n.end_image=value;
      else delete n.end_image;
    });
  };
  const picker=el(row,'input');
  picker.type='file';
  picker.accept='image/png,image/jpeg,image/webp';
  picker.dataset.ui='end_file';
  picker.hidden=true;
  if(n.end_image)frameCropButton(n,pad,view,row,h3Formats.map(([id])=>[id,id.replace('x','×')]),
    value=>n.video_size=value,true);
  const browse=button(row,'导入',()=>picker.click(),'h3-import');
  browse.title='从本机导入尾帧图片';
  browse.dataset.ui='import_end';
  picker.onchange=()=>{
    const file=picker.files[0];
    picker.value='';
    if(!file||locked)return;
    const owner=doc,previous=n.end_image,previousCrop=n.end_image_crop;
    imports.add([file],([asset])=>{
      if(owner!==doc||locked||node(n.id)!==n||!n.h3||previous!==n.end_image||previousCrop!==n.end_image_crop)
        return notify('项目或尾帧设置已变化，未替换尾帧');
      if(asset?.kind!=='image')return notify('尾帧需要静态图片');
      if(doc.assets.length>=2048&&!doc.assets.some(a=>a.url===asset.url))
        return notify('素材数量已达上限，请先精简项目');
      change(()=>{
        G.remember(doc,asset);
        if(asset.url!==n.end_image)delete n.end_image_crop;
        n.end_image=asset.url;
      });
    });
  };
  const clear=button(row,'×',()=>change(()=>{delete n.end_image;delete n.end_image_crop;}),'ghost');
  clear.dataset.ui='clear_end';
  clear.title='移除尾帧';
  clear.setAttribute('aria-label','移除尾帧');
  clear.hidden=!n.end_image;
  return fitThumb;
}
function h3Controls(n,root,bounds){
  const field=name=>data(root,name);
  const model=models.find(m=>m.id===n.model);
  root.classList.add('is-h3');
  const first=G.source(doc,n,'image'),linked=G.source(doc,n,'text');
  field('mode').textContent=first?'H3 图生视频':'H3 文生视频';
  const pad=root.querySelector('.pad'),params=pad.querySelector('.params');
  const shot=field('conditioning').querySelector('.row'),image=field('sourceImage');
  if(!first)image.hidden=true;
  if(!image.hidden){
    const frame=el(shot,'div',null,null,'svd-frame');
    image.before(frame);
    frame.append(image);
    image.onclick=()=>preview(image.src,n);
    image.title='放大查看首帧取景';
    frameImage(image,n);
  }
  const info=el(shot,'div',null,null,'h3-framing svd-framing');
  field('clearInput').before(info);
  el(info,'strong',n.image_crop?'首帧 · '+Math.round(n.image_crop.zoom*100)+'%':'首帧 · 居中裁剪');
  frameCropButton(n,root,image,info,h3Formats.map(([id])=>[id,id.replace('x','×')]),value=>n.video_size=value);
  const fitTail=first?h3EndFrame(n,pad,params):()=>{};

  const caption=el(pad,'div','镜头与声音',null,'h3-caption');
  params.before(caption);
  const count=el(caption,'output');
  const prompt=el(caption,'textarea');
  prompt.dataset.ui='prompt';
  prompt.setAttribute('aria-label','H3 镜头与声音');
  prompt.placeholder='描述主体动作、镜头运动与环境音';
  prompt.maxLength=2000;
  const meter=()=>count.value=prompt.value.length+' / '+prompt.maxLength;
  if(linked){
    prompt.value=linked.prompt;
    prompt.readOnly=true;
    prompt.title='由提示词节点提供，断开连线恢复独立编辑';
    const jump=button(caption,'定位提示词',()=>locate(linked),'h3-go-text');
    count.before(jump);
  }else{
    editable(prompt,n,'prompt',meter);
    count.before(promptTools(n,prompt,meter));
  }
  meter();

  const format=el(pad,'label','生成画幅',null,'svd-sequence svd-format');
  params.before(format);
  const size=el(format,'select');
  size.dataset.ui='video_size';
  size.setAttribute('aria-label','生成画幅');
  for(const [id,title] of h3Formats)
    size.add(new Option(title+' · '+id.replace('x',' × '),id));
  editable(size,n,'video_size',()=>{if(!image.hidden)frameImage(image,n);fitTail();});
  const duration=field('size').parentElement;
  duration.replaceChildren('每段时长');
  const frames=el(duration,'select');
  frames.dataset.ui='frames';
  frames.setAttribute('aria-label','H3 视频时长');
  for(const f of [5,22,39,56])frames.add(new Option(f+' 帧 · '+(f/24).toFixed(2)+' 秒',f));
  frames.value=n.frames;
  const sequence=el(pad,'div',null,null,'h3-sequence');
  params.before(sequence);
  const chain=el(sequence,'label','接续');
  const segments=el(chain,'select');
  segments.dataset.ui='segments';
  segments.setAttribute('aria-label','H3 接续段数');
  for(let i=1;i<=4;i++)segments.add(new Option(i+' 段',i));
  segments.value=n.segments||1;
  sequence.title='接缝只保留一帧。中断后用相同素材、模型、种子和参数再次生成，可从本机已保存的段落继续。';
  const total=el(sequence,'output');
  total.dataset.ui='duration';
  const showDuration=()=>{
    const count=G.videoFrames(n);
    total.textContent=count+' 帧 · '+(count/24).toFixed(2)+' 秒';
    total.title='24 fps · 立体声';
  };
  showDuration();
  function trackLength(key){
    showDuration();
    updateDuration(n);
    commit(n.id+key);updateStale();
    refreshJobs();
  }
  frames.oninput=()=>{
    n.frames=Number(frames.value);
    trackLength('frames');
  };
  segments.oninput=()=>{
    if(segments.value==='1')delete n.segments;
    else n.segments=Number(segments.value);
    trackLength('segments');
  };

  const label=el(pad,'label',null,null,'h3-turbo');
  format.after(label);
  el(label,'strong','Turbo LoRA');
  const hint=el(label,'small');
  const toggle=el(label,'input');
  toggle.type='checkbox';
  toggle.dataset.ui='turbo';
  toggle.setAttribute('aria-label','H3 Turbo LoRA');
  toggle.checked=!!n.turbo;
  const steps=field('steps');
  steps.max='40';
  const show=()=>{
    toggle.disabled=!model?.turbo_available&&!n.turbo;
    hint.textContent=!model?.turbo_available?(n.turbo?'缺失，请关闭':'未安装'):n.turbo?'固定 8 步':'标准采样';
    label.classList.toggle('missing',!!n.turbo&&!model?.turbo_available);
    bounds();
  };
  let manual=n.turbo?20:n.steps;
  toggle.onchange=()=>{
    if(!n.turbo)manual=n.steps;
    n.turbo=toggle.checked;
    n.steps=n.turbo?8:manual;
    steps.value=n.steps;
    show();
    commit();refreshJobs();
  };
  show();
}
function generationCard(n,root){
  const field=name=>data(root,name);
  const input=G.source(doc,n,'image');
  const ref=G.media(doc,input);
  field('mode').textContent=n.video?'图生视频':input?'图生图':'图片生成';
  field('conditioning').hidden=!input;
  if(!n.video&&ref&&n.edit_mask){
    const bar=el(field('conditioning'),'div',null,null,'rt-mask');
    const thumb=el(bar,'img');
    thumb.src=n.edit_mask;thumb.alt='白色区域重绘';
    button(bar,'编辑蒙版',guarded(()=>openRetouch(input,n)));
    button(bar,'移除蒙版',()=>change(()=>delete n.edit_mask));
  }
  if(input){
    if(ref?.kind==='image') field('sourceImage').src=ref.url;
    else{
      field('sourceImage').hidden=true;
      const pending=el(field('conditioning').querySelector('.row'),'small','待生成',null,'pending-frame');
      field('sourceImage').after(pending);
    }
    field('sourceImage').onclick=()=>{if(ref?.kind==='image')preview(ref.url);};
    field('clearInput').onclick=()=>clearInput(n);
  }
  const amount=()=>field('amount').value=Number(n.strength).toFixed(2);
  editable(field('strength'),n,'strength',amount);amount();
  modelChoices(n,field('model'));
  field('warning').querySelector('.inspect-model').onclick=()=>$('gpu').click();
  field('warning').querySelector('.local-import').onclick=()=>$('import').click();
  field('refresh').hidden=editorOnly;
  field('refresh').onclick=guarded(scan);
  for(const key of ['size','steps','seed'])editable(field(key),n,key);
  const steps=field('steps'),label=steps.parentElement;
  const control=el(label.parentElement,'div',null,null,'step-control');
  control.append(label);
  label.htmlFor=steps.id;
  const stepper=el(control,'div',null,null,'stepper');
  function adjust(direction){
    if(direction>0)steps.stepUp();
    else steps.stepDown();
    steps.dispatchEvent(new Event('input',{bubbles:true}));
  }
  const less=button(stepper,'−',()=>adjust(-1));
  stepper.append(steps);
  const more=button(stepper,'+',()=>adjust(1));
  less.setAttribute('aria-label','减少推理步数');
  more.setAttribute('aria-label','增加推理步数');
  const bounds=()=>{
    const ph3=models.some(m=>m.id===n.model&&m.kind==='P-H3');
    const fixed=ph3||!!(n.h3&&n.turbo);
    steps.disabled=fixed;
    steps.title=ph3?'P-H3 Image 固定使用 8 步':fixed?'Turbo LoRA 固定使用 8 步':'';
    less.disabled=fixed||steps.valueAsNumber<=Number(steps.min);
    more.disabled=fixed||steps.valueAsNumber>=Number(steps.max);
    if(!n.video){
      field('strength').closest('label').hidden=ph3;
      root.querySelector('.mr-open')?.remove();
      if(ph3&&input){
        const owner=doc;
        const open=button(field('conditioning').querySelector('.row'),'多参考图 '+(1+(n.extra_images?.length||0))+'/4',
          ()=>editReferences(ref,n.extra_images,owner.assets,assets=>{
            if(locked||owner!==doc||node(n.id)!==n||G.media(doc,G.source(doc,n,'image'))?.url!==ref?.url)
              throw Error('输入已变化，请重新选择');
            if(new Set([...doc.assets,...assets].map(a=>a.url)).size>2048)throw Error('素材库已满');
            change(()=>{
              for(const asset of assets)G.remember(doc,asset);
              if(assets.length)n.extra_images=assets.map(a=>a.url);
              else delete n.extra_images;
            });
          }),'mr-open');
        open.disabled=locked;
        open.title='使用 P-H3 原生多图编辑，连线图片为图 1';
        field('clearInput').before(open);
      }
      field('imagePort').title=ph3?'连接主图后可再添加 3 张参考图':'图生图输入';
      field('mode').textContent=input?(ph3?'参考图编辑':'图生图'):'图片生成';
    }
  };
  field('model').addEventListener('input',()=>{steps.value=n.steps;bounds();});
  steps.addEventListener('input',bounds);
  bounds();
  if(n.video){
    root.classList.add('is-video');
    const modelRow=field('refresh').parentElement;
    modelRow.classList.add('model-row');
    field('refresh').before(field('model'));
    const seedRow=field('seed').parentElement;
    seedRow.prepend(seedRow.previousElementSibling);
    root.querySelector('.in[data-port=text]').hidden=!n.h3;
    field('strength').closest('label').hidden=true;
    field('imagePort').title=n.h3&&!input?'可选 · 连接图片切换为图生视频':'图生视频首帧';
    field('sourceImage').alt='图生视频首帧';
    if(n.h3)h3Controls(n,root,bounds);
    else motionControls(n,root);
  }
  field('random').onclick=()=>{
    n.seed=Math.floor(Math.random()*2147483648);
    field('seed').value=n.seed;
    commit();updateStale();
  };
  field('run').onclick=()=>run(n);
  const pad=field('run').parentElement;
  if(!n.video||input){
    const actions=el(pad,'div',null,null,'execution');
    actions.append(field('run'));
    if(!n.video){
      const batch=button(actions,'试拍 ▾',()=>{
        const {left,bottom}=batch.getBoundingClientRect();
        const trials=[2,3,4].map(count=>[
          '试拍 '+count+' 张 · 连续种子',()=>run(n,null,count),'batch-'+count
        ]);
        if(!editorOnly)trials.push(['参数实验',()=>experiment(n),'mx-open','board']);
        popup(left,bottom+5,trials);
        menu.querySelector('button').focus();
      },'run-batch');
      batch.title='从当前种子开始，按顺序试拍 2 至 4 张图片';
    }else if(!n.h3){
      const batch=button(actions,'运动试拍',guarded(()=>startMotion(n)),'run-motion');
      batch.title='用同一首帧试拍 2 到 4 条独立短视频，每轮只调整一项参数';
    }
    if(input?.type==='result'){
      const chain=button(actions,'运行到这里',guarded(()=>runBranch(n)),'run-branch');
      chain.title='先执行缺少结果或输入有变化的上游节点，再生成本节点';
    }
  }
  const cancel=button(pad,'取消任务',guarded(async()=>{
    const task=doc.pending[n.id];
    if(!task||cancel.disabled)return;
    cancel.disabled=true;
    try{await (task.batch?cancelBatch(n.id,task):cancelJob(task.id));}
    catch(e){cancel.disabled=false;throw e;}
  }),'cancel-task');
  cancel.hidden=true;
}
function startMotion(n){
  if(n.h3)return;
  if(locked||node(n.id)!==n||running.has(n.id)||doc.pending[n.id]||document.querySelector('dialog[open]'))return;
  const params=G.settings(doc,n),owner=doc;
  if(!params.url)return notify('请先连接或生成首帧图片');
  if(!validNumbers(n))return notify('请检查推理步数和随机种子');
  motionDialog=openMotionTakes({params,onClose:()=>{motionDialog=null;},submit(motion){
    if(locked||owner!==doc||node(n.id)!==n||running.has(n.id)||doc.pending[n.id]||branchTask?.ids.includes(n.id)||
        !G.sameSettings(G.settings(doc,n),params)||!eligible(true).some(m=>m.id===params.model_id))
      throw Error('生成器、首帧或模型已变化，请重新打开试拍');
    return run(n,null,motion.values.length,motion);
  }});
}
function applyVideoSettings(gen,take){
  if(!gen?.video||take?.kind!=='video'||!take.params)return;
  if(gen.h3||take.params.h3)return notify('运动分桶与首帧扰动仅适用于 SVD 视频');
  if(doc.pending[gen.id]||running.has(gen.id)||branchTask?.ids.includes(gen.id))
    return notify('请等当前任务完成后再套用运动参数');
  const settings=takeMotionSettings(take.params);
  change(()=>Object.assign(gen,settings));
  notify('已套用运动参数、种子和步数，原取景和段数保留');
}
function comparisonItem(n,version){
  const gen=currentGen(n);
  const take=version||(n.type==='result'?G.version(doc,n):null);
  const asset=take||G.media(doc,n);
  if(!asset)return null;
  const params=take?.params;
  const index=take?gen.versions.indexOf(take)+1:0;
  const motion=take?.kind==='video'?G.videoOptions(params):null;
  const meta=params?['版本 '+index,'Seed '+params.seed,params.steps+' 步',params.prompt,
    motion?.segments&&motion.segments+' 段',motion&&timing(motion),
    motion?.h3?(motion.turbo?'H3 Turbo':'H3'):motion&&'运动 '+motion.motion_bucket_id,
    motion&&!motion.h3&&'扰动 '+motion.noise_aug_strength,
    motion&&videoFramingLabel(params)].filter(Boolean).join(' · '):'';
  const item={...asset,kind:asset.kind||'image',name:assetName(asset),meta};
  if(motion&&params)item.params={...params,...motion};
  return item;
}
function mediaTools(root,n,asset,versions=[]){
  if(asset.kind!=='video'&&versions.length<2)return;
  const tools=el(root,'div',null,null,'media-tools');
  if(versions.length>1){
    function versionActions(){
      const owner=doc,gen=currentGen(n);
      const valid=id=>doc===owner&&!locked&&node(n.id)===n&&currentGen(n)===gen&&
        (id===null||versions.some(v=>v.id===id));
      root.querySelector('video')?.pause();
      return {
        choose:id=>valid(id)?change(()=>n.pinned=id):notify('结果节点已变化，请重新选片'),
        applyMotion:gen?.video&&!gen.h3?id=>valid(id)?applyVideoSettings(gen,versions.find(v=>v.id===id)):notify('请重新选片'):null,
        append:id=>valid(id)?toCut(versions.find(v=>v.id===id),n):notify('该版本已不可用'),
        selectRanges:id=>valid(id)?selectRanges(versions.find(v=>v.id===id),n):notify('该版本已不可用'),
        canJoin:id=>valid(id)&&!!G.shotJoin(doc,versions.find(v=>v.id===id)),
        join:id=>valid(id)?joinShots(n,versions.find(v=>v.id===id)):notify('该版本已不可用'),
        notify};
    }
    button(tools,'选片 · '+versions.length,()=>openVersions({...versionActions(),
      items:versions.map(v=>comparisonItem(n,v)),current:asset.id,pinned:!!n.pinned}),'versions');
    const i=versions.indexOf(asset),last=versions.length-1;
    const other=i===last?i-1:last;
    const [a,b]=[i,other].sort((x,y)=>x-y);
    const compare=button(tools,'对比版本',()=>compareMedia(
      comparisonItem(n,versions[a]),comparisonItem(n,versions[b]),versionActions()),'compare');
    compare.title='对比第 '+(a+1)+' 版和第 '+(b+1)+' 版';
  }
  if(asset.kind!=='video')return;
  const player=root.querySelector('video');
  if(!player)return;
  button(tools,'挑片段',()=>selectRanges(asset,n,player.currentTime),'pick-ranges').title='选择原视频的一个或多个区间，按顺序加入时间线';
  if(n.type==='result'&&G.shotJoin(doc,asset))
    button(tools,'续拍入轨',()=>joinShots(n,asset),'join-shots').title='检查原选段和续拍的接点，按顺序加入时间线';
  const extract=async continueShot=>{
    const owner=doc;
    player.pause();
    for(const b of tools.children)b.disabled=true;
    const controller=new AbortController();
    const valid=()=>owner===doc&&root.isConnected&&!locked;
    try{
      const at=continueShot?Infinity:player.currentTime;
      const {blob,time}=await window.YukiiFrames.capture(asset.url,at,{signal:controller.signal});
      if(valid())await addFrame(blob,{clip:{name:assetName(asset),assetId:asset.id,originNodeId:n.id},
        time,continueShot,signal:controller.signal},valid);
    }catch(e){
      if(valid())notify(e.message);
    }finally{
      controller.abort();
      for(const b of tools.children)b.disabled=false;
    }
  };
  button(tools,'提取当前帧',()=>extract(false),'capture');
  button(tools,'用尾帧续拍',()=>extract(true),'continue').title='取原视频最后一帧，创建新分支，手动开始生成';
  const remake=button(tools,'首尾帧重拍',guarded(async()=>{
    if(locked||remake.disabled)return;
    const owner=doc;
    const current=()=>!locked&&owner===doc&&root.isConnected&&node(n.id)===n&&G.media(doc,n)?.id===asset.id;
    const control=new AbortController();
    const {signal}=control;
    const upload=file=>{
      if(!current())throw Error('镜头已切换');
      return request('assets',file,'POST',{signal});
    };
    player.pause();
    remake.disabled=true;
    remake.textContent='正在取帧…';
    try{
      const pair=await extractPair(asset,assetName(asset),upload,signal);
      if(!current())return;
      const area=box(doc.nodes);
      const choices=eligible(true).filter(m=>m.kind==='H3-Video');
      const previous=asset.params?.h3?asset.params:null;
      const model=choices.find(m=>m.id===previous?.model_id)||choices.find(m=>m.id===preferred.video)||choices[0];
      let created;
      change(()=>{
        created=addFramePair(doc,pair,area.left,area.bottom+96,model,previous);
        const gen=created[1];
        if(model)rememberModel(gen,model);
        activeGen=gen.id;
        selected=new Set(created.map(n=>n.id));
        G.group(doc,selected,'首尾帧重拍');
        edgeId=null;
      });
      fit(true,created);
      notify(model?'已提取首尾帧。调整运镜提示词后再生成。':'已创建首尾帧草稿，生成需要配置 H3。');
    }catch(e){
      if(current())throw e;
    }finally{
      control.abort();
      remake.disabled=false;
      remake.textContent='首尾帧重拍';
    }
  }),'frame-pair');
  remake.title='提取原视频首帧和尾帧，创建独立 H3 分支。不会立即生成。';
  if(frameOrigin(asset,n)){
    button(tools,'回到原镜头替换',()=>{
      player.pause();
      toCutaway(asset,n);
    },'return-shot').title='从取帧位置或已标记区间替换画面，保留原片声音';
  }
  if(asset.params?.segments>1){
    const {segments,fps}=G.videoOptions(asset.params);
    const split=button(tools,'拆段入轨',guarded(async()=>{
      if(locked)return;
      const owner=doc;
      const added=await timeline.addSegments({...asset,originNodeId:n.id},segments,fps);
      if(added&&doc===owner)notify('已按生成顺序加入 '+segments+' 个片段，可一次撤销');
    }),'split-sequence');
    split.title='从当前版本按续拍位置切开，可独立修剪每段';
  }
}

// A frame is an immutable local asset. Creating the next shot is one undoable
// edit, independent of running inference or changing the existing timeline.
async function addFrame(blob,{clip,time,continueShot,composition,picked,signal},stillCurrent=()=>true){
  if(signal?.aborted||locked||!stillCurrent())return;
  const owner=doc;
  const label=picked?'第 '+(picked.range.index+1)+' 帧':time.toFixed(3)+'s';
  const name=(clip.name||'视频').slice(0,56)+' · '+label+'.png';
  const file=new File([blob],name,{type:'image/png'});
  const asset=await request('assets',file,'POST',{signal});
  if(signal?.aborted||doc!==owner||locked||!stillCurrent())return;
  const urls=new Set(doc.assets.map(a=>a.url));
  urls.add(asset.url);
  if(picked)urls.add(picked.source.url);
  if(urls.size>2048||doc.nodes.length+(continueShot?3:1)>4096||
     (continueShot&&(doc.groups.length>=2048||doc.edges.length>8190)))
    throw Error('画布或素材已达上限，请精简项目后再取帧');
  const area=doc.nodes.length?box(doc.nodes):{left:0,bottom:-96};
  const x=area.left,y=area.bottom+96;
  const created=[];
  change(()=>{
    if(picked){
      const {id,url,name,kind}=picked.source;
      G.remember(doc,{id,url,name,kind});
    }
    G.remember(doc,asset);
    const frameSource=composition?{time,composition}:{assetId:clip.assetId,time};
    if(picked)frameSource.selection=picked.range;
    const still=G.addNode(doc,'asset',x,y,{asset,frameSource});
    created.push(still);
    if(continueShot){
      const gen=newGen(x+392,y,true);
      const previous=currentGen(node(clip.originNodeId));
      function follow(params,modelId){
        const model=eligible(true).find(m=>m.id===modelId);
        if(model)useModel(gen,model);
        if(!!gen.h3!==!!params.h3)return;
        Object.assign(gen,G.videoOptions(params));
        if(gen.h3)gen.steps=params.steps;
        // The extracted frame is already composed at the video's native size.
        delete gen.image_crop;
        delete gen.end_image;
        delete gen.end_image_crop;
      }
      function fitSource(source){
        if(!gen.h3)Object.assign(gen,G.compositeFraming(source));
        else gen.video_size=source.width===source.height?'384x384':source.width>source.height?'384x224':'224x384';
      }
      if(composition){
        fitSource(composition);
      }else if(picked){
        const params=picked.take?.params;
        if(params){
          follow(params,params.model_id);
        }else if(picked.width>0&&picked.height>0){
          fitSource(picked);
        }
      }else if(previous?.video){
        const take=previous.versions.find(v=>v.id===clip.assetId);
        const params=take?.params||previous;
        follow(params,params.model_id||previous.model);
      }
      G.connect(doc,still,gen);
      created.push(gen,newResult(gen));
      activeGen=gen.id;
      G.group(doc,new Set(created.map(n=>n.id)),'续拍镜头 '+(doc.groups.length+1));
    }
    selected=new Set(created.map(n=>n.id));
    edgeId=null;
  });
  panelBox.hidden=true;
  fit(true,created);
  notify(continueShot?'续拍分支已创建，请检查首帧后点「生成视频」':composition?
    '成片第 '+(composition.index+1)+' 帧已存入画布和项目素材':'已提取 '+time.toFixed(3)+' 秒的画面，原始分辨率 PNG 已存入项目素材');
  return true;
}
function resultCard(n,root){
  const field=name=>data(root,name), gen=currentGen(n);
  const v=G.version(doc,n);
  const image=field('result');
  if(!v){
    for(let i=0;i<27;i++){
      const pts=[];
      for(let x=-5;x<=310;x+=3){
        const y=138+i*4.6+25*Math.sin(x*.026+i*.12)+11*Math.sin(x*.04-i*.15)+2*Math.sin(x*.175+i*.07);
        pts.push(x+','+y.toFixed(1));
      }
      const line=document.createElementNS('http://www.w3.org/2000/svg','polyline');
      line.setAttribute('points',pts.join(' '));
      line.setAttribute('fill','none');line.setAttribute('stroke','#8cefd4');
      line.setAttribute('opacity',.48-i*.015);
      field('ridges').append(line);
    }
    field('meta').textContent=!gen?'未连接':gen.video?timing(gen):gen.size.replace('x',' × ');
    if(n.id==='imageNode'&&gen&&!gen.video&&!eligible(false).length){
      const entry=button(root.querySelector('.pad'),'试剪灯塔示例',openLighthouse,'sample-shortcut');
      entry.title='新建含两段视频的示例项目，无需模型';
      entry.insertAdjacentHTML('afterbegin','<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons.film+'"/></svg>');
    }
    root.querySelector('.out').hidden=!!gen?.video;
    return;
  }
  field('preview').querySelector('svg').remove();
  root.dataset.media=v.kind||'image';
  const [width,height]=v.kind==='video'?G.videoSize(v.params||{}):[v.params?.width,v.params?.height];
  if(width>height)root.classList.add('result-wide');
  if(v.kind==='video'){
    showAsset(field('preview'),v);
    root.querySelector('.out').hidden=true;
    field('meta').textContent=timing(v.params);
    if(v.params?.video_size)field('meta').textContent+=' · '+G.videoSize(v.params).join('×');
    field('meta').title=videoFramingLabel(v.params||{});
    field('download').lastChild.nodeValue='保存视频';
  }else{
    image.onload=()=>field('meta').textContent=image.naturalWidth+' × '+image.naturalHeight;
    image.src=v.url;
    image.hidden=false;
    image.onclick=()=>preview(v.url);
  }
  field('download').hidden=false;
  field('download').href=v.url;
  const versions=gen.versions,index=versions.indexOf(v);
  const heading=root.querySelector('h2');
  const link={id:n.id,current:v,versions,targets:[],buttons:[]};
  const jumpCut=button(heading,'',guarded(()=>{
    if(locked||drag||!root.isConnected)return;
    root.querySelector('video')?.pause();
    leaveShot();
    timeline.locateUses(n.id,link.targets);
  }),'cut-jump');
  jumpCut.hidden=true;
  heading.querySelector('span').before(jumpCut);
  takeLinks.set(jumpCut,link);
  const variants=root.querySelector('.variants');
  variants.hidden=false;
  const pin=(id,focus)=>{
    if(locked)return;
    if(n.pinned!==id)change(()=>n.pinned=id);
    const card=$(n.id);
    const target=card.querySelector(focus);
    (target?.disabled?card.querySelector('.result-take[aria-current]'):target)?.focus({preventScroll:true});
  };
  const arrow=(name,delta)=>{
    const control=root.querySelector(name);
    control.setAttribute('aria-label',control.title);
    control.disabled=!versions[index+delta];
    control.onclick=()=>pin(versions[index+delta].id,name);
    return control;
  };
  const prev=arrow('.prev',-1),next=arrow('.next',1);
  if(versions.length>1){
    // A bounded strip never loads media from unselected generations.
    const rail=el(variants,'div',null,null,'result-rail');
    rail.setAttribute('role','group');
    rail.setAttribute('aria-label','定位并锁定版本，方向键切换，Home 和 End 跳到首尾');
    rail.append(prev);
    const start=Math.max(0,Math.min(index-2,versions.length-6));
    const jump=i=>pin(versions[i].id,'.result-take[aria-current]');
    versions.slice(start,start+6).forEach((take,offset)=>{
      const i=start+offset;
      const btn=button(rail,String(i+1).padStart(2,'0'),()=>jump(i),'result-take');
      btn.title='锁定第 '+(i+1)+' 版'+(take.params?.seed!=null?' · Seed '+take.params.seed:'');
      link.buttons.push([btn,take,btn.title]);
      btn.setAttribute('aria-label',btn.title);
      if(index===i)btn.setAttribute('aria-current','true');
      else btn.tabIndex=-1;
    });
    rail.append(next);
    const review=button(rail,'评审',guarded(()=>{
      const other=index===versions.length-1?index-1:versions.length-1;
      reviewBoard([v.url,versions[other].url],null,n.id);
    }),'take-board');
    review.title='在结果墙对照当前版和另一版，可切换分屏、逐帧或选择更多版本';
    review.setAttribute('aria-haspopup','dialog');
    rail.onkeydown=e=>{
      if(e.target===review)return;
      if(e.altKey||e.ctrlKey||e.shiftKey||e.metaKey||e.isComposing)return;
      const i={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:versions.length-1}[e.key];
      if(!Number.isInteger(i))return;
      e.stopPropagation();
      e.preventDefault();
      if(versions[i]&&i!==index)jump(i);
    };
    variants.prepend(rail);
  }else prev.hidden=next.hidden=true;
  const version=root.querySelector('.version');
  version.textContent=(n.pinned?'已锁定 ':'跟随最新 ')+(index+1)+' / '+versions.length;
  version.setAttribute('aria-pressed',!!n.pinned);
  version.title=n.pinned?'解除锁定，跟随最新生成结果':'锁定此版本，后续生成时保留当前选择';
  version.onclick=()=>pin(n.pinned?null:v.id,'.version');
  root.querySelector('.toCut').onclick=()=>toCut(G.media(doc,n),n);
  mediaTools(root,n,v,versions);
}
function referenceCard(n){
  const root=document.createElement('article');
  root.className='node reference';
  const h=el(root,'h2');
  el(h,'strong',assetName(n.asset)).title=assetName(n.asset);
  showAsset(root,n.asset);
  const buttons=row(root);
  buttons.classList.add('actions');
  if(n.asset.kind==='image'){
    const used=doc.edges.some(e=>e.from===n.id&&e.to===genFor()?.id);
    root.classList.toggle('used',used);
    button(buttons,used?'取消输入':'用作输入',()=>{
      const gen=genFor();
      if(!gen)return branch(n,false);
      if(doc.edges.some(e=>e.from===n.id&&e.to===gen.id))clearInput(gen);
      else link(n,gen,'image');
    },'use');
    const port=el(root,'b',null,null,'out');
    port.dataset.port='image';
    port.title='图片输出';
    button(buttons,'图生视频',()=>branch(n,true));
  }
  button(buttons,'加入时间线',()=>toCut(n.asset,n),'toCut');
  if(n.frameSource?.selection){
    const range=n.frameSource.selection;
    const actions=G.continuationCut(n.frameSource)?el(root,'div',null,null,'mark-actions'):root;
    const back=button(actions,'回到原片 · 第 '+(range.first+1)+'–'+(range.last+1)+' 帧',()=>{
      const source=G.selectedVideo(doc,n.frameSource);
      if(!source)return notify('未找到唯一对应的原视频，提取的图片仍可使用');
      selectRanges(source.asset,source.origin,n.frameSource.time,range);
    },'reopen-range');
    back.title='打开原视频，恢复取帧时的入点和出点';
    if(actions!==root)button(actions,'接已有视频',()=>joinExisting(n),'join-existing').title='从本项目选择一段视频，预览接点并加入时间线';
  }
  mediaTools(root,n,n.asset);
  return root;
}
function renderNode(n,i){
  const root=n.type==='asset'?referenceCard(n):cloneTemplate(n);
  root.id=n.id;
  root.dataset.type=n.type;
  place(root,n.x,n.y);
  const heading=root.querySelector('h2');
  const index=heading.querySelector('span');
  if(index)index.textContent=String(i+1).padStart(2,'0');
  const more=button(heading,'•••',e=>nodeMenu(n,e.clientX,e.clientY),'more');
  more.title='节点操作';
  more.setAttribute('aria-label','节点操作');
  if(n.type==='text')textCard(n,root);
  if(n.type==='gen')generationCard(n,root);
  if(n.type==='result')resultCard(n,root);
  if(n.type==='asset'||n.type==='result'){
    const asset=G.media(doc,n);
    if(asset?.kind==='image'){
      const tools=el(root,'div',null,null,'media-quick');
      tools.setAttribute('role','group');
      tools.setAttribute('aria-label','图片快捷操作');
      for(const [label,icon,fn] of [
        ['放大预览','fit',()=>preview(asset.url)],
        ['图片工坊','retouch',()=>openRetouch(n)],
        ['新建重绘分支','spark',()=>branch(n,false)],
        ['以此图生成视频','film',()=>branch(n,true)],
        ['添加到时间线','assemble',()=>toCut(asset,n)]]){
        const action=button(tools,null,guarded(fn));
        action.dataset.icon=icon;
        action.title=label;
      }
      decorate(tools);
    }
  }
  foldControl(root,n,ws.project,draw);
  const grip=el(root,'div',null,null,'card-grip');
  grip.tabIndex=0;
  grip.title='拖动调整宽度 · 双击恢复默认宽度';
  grip.setAttribute('role','separator');
  grip.setAttribute('aria-label','节点宽度');
  grip.setAttribute('aria-orientation','vertical');
  grip.setAttribute('aria-valuemin',baseWidth(n));
  grip.setAttribute('aria-valuemax',maxWidth);
  grip.setAttribute('aria-valuenow',cardWidth(n));
  if(cardWidth(n)!==baseWidth(n))applyWidth(root,n,cardWidth(n));
  grip.ondblclick=e=>{
    e.stopPropagation();
    if(!locked&&!drag)setWidth(n,baseWidth(n));
  };
  grip.onkeydown=e=>{
    if(locked||drag||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    const delta=(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?32:8);
    setWidth(n,e.key==='Home'?baseWidth(n):e.key==='End'?maxWidth:cardWidth(n)+delta);
  };
  return root;
}
function applyWidth(root,n,w){
  root.classList.toggle('wide-card',w!==baseWidth(n));
  root.style.setProperty('--extra-width',(w-baseWidth(n))+'px');
  root.style.width=w===baseWidth(n)?'':w+'px';
  root.querySelector('.card-grip').setAttribute('aria-valuenow',w);
}
function setWidth(n,value,preview=false){
  const w=cardWidth(n,value);
  applyWidth($(n.id),n,w);
  if(!preview&&w!==cardWidth(n)){
    if(w===baseWidth(n))delete n.cardWidth;
    else n.cardWidth=w;
    commit();
  }
}
function refreshJobs(){
  const review=selection.querySelector('.run-selection');
  if(review)review.disabled=!!branchTask;
  for(const n of doc.nodes){
    const root=$(n.id);
    if (!root)continue;
    if(n.type==='gen'){
      const job=running.get(n.id);
      const ready=eligible(n.video).some(m=>m.id===n.model);
      const warning=data(root,'warning');
      warning.hidden=ready||editorOnly;
      const cause=models.find(m=>m.id===n.model)?.reason;
      const checking=n.video&&models.some(m=>m.checking);
      warning.querySelector('.model-actions').hidden=checking;
      warning.querySelector('.model-reason').textContent=checking?'正在检测 CUDA，完成后自动更新':
        cause||(n.model?'原模型不可用，请重新指定':n.video?'未找到可用的视频模型':'未找到可用的图片模型');
      const run=data(root,'run');
      const resume=!job&&doc.pending[n.id];
      run.disabled=!!job||(!ready&&!resume)||!!branchTask?.ids.includes(n.id);
      const batch=root.querySelector('.run-batch,.run-motion');
      if(batch){
        batch.hidden=editorOnly||!!job||!!resume;
        batch.disabled=run.disabled;
      }
      const chain=root.querySelector('.run-branch');
      if(chain){
        chain.disabled=!!branchTask||!!job||!ready||!!resume;
        chain.hidden=!!doc.pending[n.id]?.batch;
      }
      run.lastChild.nodeValue=job?job.label:resume?'恢复进度':!n.video?'生成图片':
        n.segments>1?(n.h3?'接续生成 ':'生成 ')+n.segments+' 段视频':'生成视频';
      const cancel=root.querySelector('.cancel-task');
      cancel.textContent=doc.pending[n.id]?.batch?(n.video&&!doc.pending[n.id].motion?'取消剩余续拍':'取消剩余试拍'):'取消任务';
      cancel.hidden=!job||!doc.pending[n.id]?.id;
      cancel.disabled=!!job?.cancelling;
      renderJobProgress(root,job,openDevice);
    }
    if(n.type==='result'){
      const gen=currentGen(n),job=running.get(gen?.id);
      const state=data(root,'state'),progress=data(root,'progress');
      state.hidden=!job&&!!G.version(doc,n);
      state.textContent=job?.label||(gen?'等待生成':'拖入生成节点的输出');
      progress.hidden=!job;
      progress.value=job?.progress||0;
    }
  }
  updateStale();
}
function updateStale(){
  for (const n of doc.nodes)if(n.type==='gen'){
    if(n.h3){
      const prompt=$(n.id)?.querySelector('.h3-caption textarea[readonly]');
      if(prompt){
        const value=G.source(doc,n,'text')?.prompt||'';
        if(prompt.value!==value){
          prompt.value=value;
          prompt.parentElement.querySelector('output').value=value.length+' / '+prompt.maxLength;
        }
      }
    }
    const last=n.versions.at(-1);
    const cutChanged=last&&!G.sameSourceCut(doc,n,last);
    // A bundled preview has no model identity. Auto-binding the local H3
    // model is not a user edit and must not rewrite the saved version.
    const preview=n.h3&&last?.params?.model_id===''&&!!last.params.end_image;
    const original=preview?{...last.params,model_id:n.model}:last?.params;
    const changed=last&&(cutChanged||!G.sameSettings(original,G.settings(doc,n)));
    const note=$(n.id)?.querySelector('.jobnote');
    const active=doc.pending[n.id];
    const partial=n.video&&!n.h3&&n.segments>1&&last&&!cutChanged&&
      G.sameSettings({...last.params,segments:n.segments},G.settings(doc,n))&&
      (last.params.segments||1)<n.segments;
    if(!note)continue;
    note.classList.toggle('sample-note',preview&&!changed);
    if(preview&&!changed)note.textContent='内置示例 · 首尾帧取自成片';
    else if(partial)note.textContent='已有 '+(last.params.segments||1)+' 段版本'+
      (active?'，可先预览或入轨':'，再次生成会从原图开始');
    else if(cutChanged)note.textContent='原选段已变化 · 已有版本仍关联生成时的选段';
    else if(changed&&n.video&&n.versions.length>1)
      note.textContent='当前设置与最新版不同 · 可选片对比';
    else note.textContent=changed?'输入已变更 · 保留原结果，点生成更新':'';
  }
}
function redraw(updatedGen=null){
  if(updatedGen){
    // A completed take changes only its result cards and downstream image inputs.
    // Keep unrelated editors, IME composition and playing video elements mounted.
    doc.nodes.forEach((n,i)=>{
      const input=n.type==='gen'?G.source(doc,n,'image'):null;
      const affected=n.type==='result'?currentGen(n)===updatedGen:
        input?.type==='result'&&!input.pinned&&currentGen(input)===updatedGen;
      if(!affected)return;
      const old=$(n.id),card=renderNode(n,i);
      observer.unobserve(old);
      old.replaceWith(card);
      observer.observe(card);
    });
  }else{
    observer.disconnect();
    const nodes=doc.nodes.map(renderNode);
    $('nodes').replaceChildren(...nodes);
    for (const root of nodes)observer.observe(root);
    $('empty').hidden=!!nodes.length;
    const sample=$('empty').querySelector('.lighthouse-card');
    if(nodes.length)sample?.remove();
    else if(!sample)sampleCard($('empty'));
  }
  selected=new Set([...selected].filter(id=>node(id)));
  if(!doc.edges.some(e=>e.id===edgeId))edgeId=null;
  updateSelection();
  refreshJobs();
  timeline.refreshSources?.();
  historyButtons();
  cutCount();
  syncShotLens();
  draw();
}

const observer=new ResizeObserver(()=>draw());
const svgNS='http://www.w3.org/2000/svg';
function curve(start,end){
  const d=Math.max(54,Math.min(340,Math.abs(end.x-start.x)*.5));
  return 'M '+start.x+' '+start.y+' C '+(start.x+d)+' '+start.y+
    ', '+(end.x-d)+' '+end.y+', '+end.x+' '+end.y;
}
function endpoint(n,port,direction){
  const plug=$(n.id).querySelector('.'+direction+'[data-port="'+port+'"]');
  return {x:n.x+(direction==='out'?$(n.id).offsetWidth:0),y:n.y+plug.offsetTop};
}
function drawView(){
  updateMap(false);
  world.style.transform='translate('+view.x+'px,'+view.y+'px) scale('+view.k+')';
  canvas.style.backgroundPosition=view.x+'px '+view.y+'px';
  // At low zoom keep every second, fourth, eighth… grid dot.
  let spacing=22*Math.max(.05,view.k);
  while(spacing<14)spacing*=2;
  canvas.style.backgroundSize=spacing+'px '+spacing+'px';
  const label=Math.round(view.k*100)+'%';
  if($('zoom').textContent!==label)$('zoom').textContent=label;
}
function drawGhost(){
  const a=endpoint(drag.n,drag.port,drag.out?'out':'in'),b=drag.point;
  let ghost=$('links').querySelector('.ghostwire');
  if(!ghost){
    ghost=document.createElementNS(svgNS,'path');
    ghost.setAttribute('class','ghostwire');
    $('links').append(ghost);
  }
  ghost.setAttribute('d',drag.out?curve(a,b):curve(b,a));
}
const wirePaths=new WeakMap(),groupFrames=new WeakMap();
const groupControls=new WeakMap();
let foldedMembers=new Map();
function isFoldedGroup(g){
  return !shotLens&&folded(ws.project,g);
}
function toggleGroup(g){
  if(locked||drag||!doc.groups.includes(g))return;
  leaveShot();
  const collapse=!isFoldedGroup(g);
  setFold(ws.project,g,collapse);
  if(g.ids.some(id=>selected.has(id))){
    if(collapse)select([...selected,...g.ids]);
    else updateSelection();
  }
  if(collapse&&doc.edges.some(e=>e.id===edgeId&&g.ids.includes(e.from)&&g.ids.includes(e.to)))select([]);
  draw();
  // Revealing a large group after fitting its compact card can put most
  // members out of sight. Preserve the view whenever it still fits.
  const r=groupFrames.get(g).getBoundingClientRect(),c=canvas.getBoundingClientRect();
  if(r.left<c.left||r.top<c.top||r.right>c.right||r.bottom>c.bottom)
    fit(true,g.ids.map(node));
  canvas.focus({preventScroll:true});
}
function drawGeometry(moved){
  mapScene=null;
  if(!moved)mapMetrics=new WeakMap();
  // Read all port positions and card sizes before writing to the DOM.
  const index=new Map(doc.nodes.map(n=>[n.id,n]));
  foldedMembers=projectGroups(doc.groups,index,isFoldedGroup);
  const wires=[],frames=[];
  const promptLinks=new Map();
  for(const e of doc.edges)if(e.port==='text')promptLinks.set(e.from,(promptLinks.get(e.from)||0)+1);
  for(const e of doc.edges){
    if(moved&&!moved.has(e.from)&&!moved.has(e.to))continue;
    const start=foldedMembers.get(e.from),end=foldedMembers.get(e.to);
    if(start&&start===end)continue;
    const a=start?proxyEndpoint(start,e.port,'out'):endpoint(index.get(e.from),e.port,'out');
    const b=end?proxyEndpoint(end,e.port,'in'):endpoint(index.get(e.to),e.port,'in');
    const shared=!start&&!end&&e.port==='text'&&promptLinks.get(e.from)>1;
    wires.push([e,(shared&&promptRoute(a,b,index.get(e.from),index.get(e.to)))||curve(a,b)]);
  }
  for(const g of doc.groups){
    if(moved&&!g.ids.some(id=>moved.has(id)))continue;
    frames.push([g,foldedMembers.get(g.ids[0])||box(g.ids.map(id=>index.get(id)))]);
  }
  // A full draw follows graph edits. During movement keep both the hit area
  // and visible stroke mounted, touching only edges and groups that moved.
  if(!moved){
    $('links').replaceChildren();
    $('groups').replaceChildren();
    for(const card of $('nodes').querySelectorAll('.gf-hidden')){
      if(!foldedMembers.has(card.id))card.classList.remove('gf-hidden');
    }
    for(const id of foldedMembers.keys()){
      const card=$(id);
      if(card.classList.contains('gf-hidden'))continue;
      card.querySelectorAll('video,audio').forEach(el=>el.pause());
      card.classList.add('gf-hidden');
    }
  }
  for(const [e,d] of wires){
    let pair=wirePaths.get(e);
    if(!moved||!pair){
      const path=document.createElementNS(svgNS,'path');
      path.dataset.edge=e.id;
      const hit=path.cloneNode();
      hit.setAttribute('class','wire-hit');
      path.setAttribute('class',e.port+(edgeId===e.id?' marked':''));
      $('links').append(hit,path);
      pair=[hit,path];
      wirePaths.set(e,pair);
    }
    for(const path of pair)path.setAttribute('d',d);
  }
  for(const [g,rect] of frames){
    const compact=!!rect.group;
    let frame=groupFrames.get(g);
    if(!moved||!frame){
      frame=el($('groups'),'div',null,null,'frame');
      groupFrames.set(g,frame);
      const title=button(frame,g.name+'  ·  '+g.ids.length);
      title.dataset.group=g.id;
      title.title='拖动整个组，右键批量改稿、粗剪或同步剪辑';
      groupControls.set(g,groupControl(frame,title,g,compact?rect:null,()=>toggleGroup(g),
        decorate,n=>G.media(doc,n)?.url));
      title.onclick=e=>{if(!e.detail)select(g.ids);};
      if(compact)title.ondblclick=e=>{e.stopPropagation();toggleGroup(g);};
    }
    frame.classList.toggle('selected',g.ids.every(id=>selected.has(id)));
    place(frame,rect.left-(compact?0:24),rect.top-(compact?0:22));
    frame.style.width=rect.width+(compact?0:48)+'px';frame.style.height=rect.height+(compact?0:44)+'px';
    place(groupControls.get(g),compact?rect.right-37:rect.left-17,compact?rect.top+8:rect.top-52);
  }
}
function draw(){
  drawView();
  drawGeometry();
  if(drag?.mode==='wire')drawGhost();
}
function fit(persist=true,nodes=doc.nodes){
  if(!nodes.length){view={x:0,y:0,k:1};draw();if(persist)save();return;}
  const members=projectGroups(doc.groups,new Map(doc.nodes.map(n=>[n.id,n])),isFoldedGroup);
  const b=box(nodes.map(n=>members.get(n.id)||n));
  if(doc.groups.length){b.top-=56;b.height+=56;}
  const k=Math.max(.05,Math.min(1,(canvas.clientWidth-144)/b.width,(canvas.clientHeight-122)/b.height));
  view={k,x:(canvas.clientWidth-b.width*k)/2-b.left*k+16,
    y:(canvas.clientHeight-b.height*k)/2-b.top*k-10};
  draw();if(persist)save();
}
function zoom(target,x=canvas.clientWidth/2,y=canvas.clientHeight/2){
  const k=Math.min(2.5,Math.max(.05,target));
  view={x:x-(x-view.x)*k/view.k,y:y-(y-view.y)*k/view.k,k};
  drawView();save();
}
function locate(n){
  leaveShot();
  const proxy=foldedMembers.get(n.id);
  if(proxy){setFold(ws.project,proxy.group,false);drawGeometry();}
  panelBox.hidden=true;
  const b=box([n]);
  const k=Math.min(1,Math.max(.2,(canvas.clientHeight-95)/b.height));
  view={x:canvas.clientWidth/2-(b.left+b.width/2)*k,y:canvas.clientHeight/2-(b.top+b.height/2)*k,k};
  select([n.id]);drawView();save();
}
$('zoom').onclick=()=>zoom(1);
$('plus').onclick=()=>zoom(view.k*1.15);
$('minus').onclick=()=>zoom(view.k/1.15);
// Inspect a result in place. Keep the working view and edit history intact.
function resultIds(){
  return doc.nodes.filter(n=>n.type==='result').sort((a,b)=>a.y-b.y||a.x-b.x).map(n=>n.id);
}
// Read the already mounted player. A second video per result would compete
// with timeline playback and reload media while navigating a large board.
function shotThumbnail(parent,card,media){
  const thumb=el(parent,'span',media?'▷':'—',null,'shot-thumb');
  thumb.setAttribute('aria-hidden','true');
  if(!media)return;
  if(media.kind==='image'){
    const img=new Image();
    img.loading='lazy';
    img.alt='';
    img.src=media.url;
    thumb.replaceChildren(img);
    return;
  }
  const player=card.querySelector('video');
  if(!player)return;
  const paint=()=>{
    if(!thumb.isConnected||!player.videoWidth)return;
    const frame=document.createElement('canvas');
    const ratio=Math.min(128/player.videoWidth,84/player.videoHeight);
    frame.width=Math.max(1,Math.round(player.videoWidth*ratio));
    frame.height=Math.max(1,Math.round(player.videoHeight*ratio));
    frame.getContext('2d').drawImage(player,0,0,frame.width,frame.height);
    thumb.replaceChildren(frame);
  };
  if(player.readyState>=2)paint();
  else player.addEventListener('loadeddata',paint,{once:true,signal:shotLens.events.signal});
}
function populateShots(ids){
  const shelf=$('shotShelf'),list=shelf.querySelector('div');
  shelf.hidden=!shotLens||ids.length<2;
  if(shelf.hidden){
    list.replaceChildren();
    return;
  }
  shelf.querySelector('header span').textContent=ids.length+' 个结果';
  shotLens.events.abort();
  shotLens.events=new AbortController();
  list.replaceChildren();
  ids.forEach((id,i)=>{
    const target=node(id),gen=currentGen(target),media=G.media(doc,target);
    const item=button(list,null,()=>inspectShot(0,id));
    shotThumbnail(item,$(id),media);
    el(item,'span',String(i+1).padStart(2,'0')+'　'+(media?.kind==='video'||gen?.video?'视频':'图片'));
    const version=gen?.versions.findIndex(v=>v.id===media?.id)??-1;
    el(item,'small',version<0?'等待生成':'版本 '+(version+1)+' / '+gen.versions.length);
  });
}
function syncShotLens(rebuild=true){
  if(rebuild){
    const urls=new Set();
    for(const n of doc.nodes)if(n.type==='gen')for(const v of n.versions)urls.add(v.url);
    $('board').querySelector('b').textContent=urls.size||'';
  }
  $('board').hidden=!!shotLens;
  const ids=resultIds();
  if(shotLens&&!ids.includes(shotLens.id)){
    leaveShot();
    return;
  }
  canvas.classList.toggle('inspecting',!!shotLens);
  $('scanShots').hidden=!!shotLens||!ids.length;
  $('shotLens').hidden=!shotLens;
  const restoreFocus=rebuild&&$('shotShelf').contains(document.activeElement);
  if(rebuild)populateShots(ids);
  for(const card of canvas.querySelectorAll('.lens-subject,.lens-source'))card.classList.remove('lens-subject','lens-source');
  if(!shotLens)return;
  $(shotLens.id).classList.add('lens-subject');
  const source=currentGen(node(shotLens.id));
  if(source)$(source.id).classList.add('lens-source');
  const index=ids.indexOf(shotLens.id);
  const items=$('shotShelf').querySelectorAll('button');
  items.forEach((item,i)=>{
    item.setAttribute('aria-current',i===index);
    item.tabIndex=i===index?0:-1;
  });
  if(restoreFocus)(items[index]||$('shotBack')).focus({preventScroll:true});
  $('shotIndex').textContent=(index+1)+' / '+ids.length;
  $('shotPrev').disabled=index===0;
  $('shotNext').disabled=index===ids.length-1;
}
function positionShot(){
  const result=node(shotLens.id);
  if(!result||!$(result.id))return;
  $('shotShelf').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
  const source=currentGen(result);
  const width=canvas.clientWidth-120-$('shotShelf').offsetWidth,height=canvas.clientHeight-96;
  const scale=r=>Math.min(1.25,width/r.width,height/r.height);
  let rect=box([result]);
  if(source){
    const pair=box([source,result]);
    if(scale(pair)>=.7*scale(rect))rect=pair;
  }
  const k=Math.max(.05,scale(rect));
  view={k,x:82+(width-rect.width*k)/2-rect.left*k,
    y:20+(height-rect.height*k)/2-rect.top*k};
  drawView();
}
function inspectShot(step,pick){
  if(locked||drag)return;
  const ids=resultIds();
  if(!ids.length)return;
  const enter=!shotLens;
  if(!shotLens){
    const id=ids.find(key=>selected.has(key))||
      ids.find(key=>selected.has(currentGen(node(key))?.id))||ids[0];
    shotLens={id,original:view,saved:{...canvasView()},open:timeline.isOpen(),selection:[...selected],edge:edgeId,events:new AbortController()};
  }else{
    const next=pick??ids[ids.indexOf(shotLens.id)+step];
    if(!next)return;
    shotLens.id=next;
  }
  panelBox.hidden=true;
  if(enter&&foldedMembers.size)drawGeometry();
  select([shotLens.id]);
  syncShotLens(enter||ids.join(',')!==shotLens.order);
  shotLens.order=ids.join(',');
  positionShot();
  if(enter||!document.activeElement.closest('#shotShelf,#shotLens'))$('shotBack').focus({preventScroll:true});
}
function leaveShot(){
  if(!shotLens)return;
  const prior=shotLens;
  prior.events.abort();
  shotLens=null;
  view=prior.open===timeline.isOpen()?prior.original:prior.saved;
  if(prior.open&&!timeline.isOpen())timelineFit=null;
  if(!prior.open&&timeline.isOpen()){
    wasOpen=false;
    resizeTimeline();
  }
  syncShotLens();
  select(prior.selection.filter(node),doc.edges.find(e=>e.id===prior.edge)?.id);
  if(doc.groups.some(isFoldedGroup))drawGeometry();
  drawView();
  if(!$('scanShots').hidden)$('scanShots').focus({preventScroll:true});
}
$('scanShots').onclick=()=>inspectShot(0);
function reviewBoard(urls=[],context=null,origin=null){
  if(locked||drag||!doc)return;
  leaveShot();
  panelBox.hidden=menu.hidden=true;
  timeline.pause();
  canvas.querySelectorAll('video,audio').forEach(el=>el.pause());
  const owner=doc;
  const valid=t=>!locked&&owner===doc&&node(t.gen)?.versions?.some(v=>v.id===t.v.id&&v.url===t.v.url);
  const target=t=>{
    const result=node(t.result);
    return result&&currentGen(result)?.id===t.gen?result:null;
  };
  const focus=origin||context?.origin;
  const takes=collectTakes(doc,models,focus?new Set([focus]):selected);
  const cut=context||timeline.boardTarget();
  const candidate=t=>({id:t.v.id,url:t.v.url,kind:t.v.kind||'image',
    name:assetName(t.v)||t.label,originNodeId:target(t)?.id||t.gen});
  const replacement=cut?{
    label:cut.label,url:cut.url,time:cut.time,filter:context?.kind,
    accepts:t=>valid(t)&&cut.accepts(candidate(t)),
    apply:guarded(t=>{
      const asset=candidate(t);
      return cut.apply(asset,()=>valid(t)&&candidate(t).originNodeId===asset.originNodeId);
    })
  }:null;
  let initial=Array.isArray(urls)?urls.map(url=>takes.find(t=>t.v.url===url)).filter(Boolean):[];
  if(context){
    const current=takes.find(t=>t.v.url===context.url);
    const match=t=>t.video===(context.kind==='video')&&t!==current;
    if(!takes.some(match))return notify('没有可替换的同类生成结果，请先生成其他版本');
    // Start with the actual cut on the left, even if the canvas pin moved.
    const alternatives=current?takes.filter(t=>t.gen===current.gen&&match(t)):[];
    const other=alternatives.find(t=>t.v.url===G.media(doc,node(context.origin))?.url)||alternatives[0];
    initial=[current,other].filter(Boolean);
  }
  openBoard({
    replacement,
    onEdit:guarded(t=>{
      if(!valid(t))return notify('结果已变化，请重新打开结果墙');
      return openRetouch(node(t.gen),null,t.v);
    }),
    onCast(t){
      if(!valid(t))return notify('结果已变化，请重新打开结果墙');
      showCast({...t.v,name:assetName(t.v)||t.label});
    },
    onRate(t,{rating,favorite}){
      if(!valid(t)){notify('项目已变化，请重新打开结果墙');return false;}
      const url=t.v.url,meta={...doc.assetInfo[url]};
      if(rating)meta.rating=rating;else delete meta.rating;
      if(favorite)meta.favorite=true;else delete meta.favorite;
      if(Object.keys(meta).length)doc.assetInfo[url]=meta;else delete doc.assetInfo[url];
      commit();
      return true;
    },
    takes,initial,
    onLocate(t){
      if(valid(t))locate(node(t.gen));
      else notify('结果已变化，请重新打开结果墙');
    },
    onPin(t){
      const result=valid(t)&&target(t);
      if(!result)return notify('结果节点已变化，请重新打开结果墙');
      if(result.pinned!==t.v.id)change(()=>result.pinned=t.v.id);
      locate(result);
      notify('已在画布锁定 '+t.label);
    },
    onAppend:guarded(async items=>{
      if(!items.every(valid))return notify('项目已变化，请重新选择结果');
      await addMany(items.map(candidate));
    })
  });
}
$('board').onclick=guarded(reviewBoard);
$('shotPrev').onclick=()=>inspectShot(-1);
$('shotNext').onclick=()=>inspectShot(1);
$('shotBack').onclick=leaveShot;
$('shotShelf').onkeydown=$('shotLens').onkeydown=e=>{
  if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing)return;
  // Navigation controls should not pass through to canvas nudge or deletion.
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','Delete','Backspace'].includes(e.key))return;
  e.preventDefault();
  e.stopPropagation();
  if(e.key==='Delete'||e.key==='Backspace')return;
  const shelf=e.currentTarget===$('shotShelf');
  if(e.key==='Home'||e.key==='End')inspectShot(0,resultIds().at(e.key==='Home'?0:-1));
  else inspectShot(e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:1);
  if(shelf)$('shotShelf').querySelector('[aria-current=true]')?.focus({preventScroll:true});
};
new ResizeObserver(()=>{
  if(!shotLens)return;
  positionShot();
  // A narrow viewport hides the focused thumbnail rail.
  if(!$('shotShelf').offsetWidth&&
    (document.activeElement===document.body||$('shotShelf').contains(document.activeElement)))
    $('shotBack').focus({preventScroll:true});
}).observe(canvas);
function focusView(onlySelected){
  leaveShot();
  if(onlySelected&&selected.size)fit(true,[...selected].map(node));
  else fit();
}
$('fit').onclick=e=>focusView(e.shiftKey);
canvas.onwheel=e=>{
  if(e.target.closest('textarea')&&!e.ctrlKey)return;
  e.preventDefault();
  zoom(view.k*Math.exp(-e.deltaY*.0014),e.clientX,e.clientY-canvas.offsetTop);
};
function select(ids,edge=null){
  shotOrder=null;
  selected=new Set(ids);
  edgeId=edge;
  updateSelection();
}
const clearanceGuide=el(world,'div',null,null,'clearance-guide');
const snapGuides=el(world,'div',null,null,'snap-guides');
snapGuides.setAttribute('aria-hidden','true');
for(let i=0;i<2;i++)el(snapGuides,'i').hidden=true;
let snapMoves=true;
try{snapMoves=localStorage.getItem('yukiiframe.snap-moves')!=='off';}catch{}
const snapLabel=()=>snapMoves?'对齐吸附 · 已开启':'对齐吸附 · 已关闭';
function toggleSnap(){
  snapMoves=!snapMoves;
  try{localStorage.setItem('yukiiframe.snap-moves',snapMoves?'on':'off');}catch{}
  notify(snapMoves?'拖动时自动吸附，按住 Alt 可自由放置':'已关闭对齐吸附');
}
clearanceGuide.hidden=true;
clearanceGuide.setAttribute('aria-hidden','true');
let avoidMoves=true;
try{avoidMoves=localStorage.getItem('yukiiframe.avoid-moves')!=='off';}catch{}
const avoidanceLabel=()=>avoidMoves?'拖动避让 · 已开启':'拖动避让 · 已关闭';
function toggleAvoidance(){
  avoidMoves=!avoidMoves;
  try{localStorage.setItem('yukiiframe.avoid-moves',avoidMoves?'on':'off');}catch{}
  notify(avoidMoves?'已开启拖动避让，按住 Alt 可自由放置':'已关闭拖动避让，可将节点自由叠放');
}
function previewMove(d,altKey){
  const active=!altKey&&d.plan&&d.moved;
  const move=active&&snapMoves?snapMove(d.plan,d.moveX,d.moveY,view.k):{x:d.moveX,y:d.moveY,guides:[]};
  const slot=active&&avoidMoves&&dragSlot(d.plan,move.x,move.y);
  drawSnaps(snapGuides,slot?[]:move.guides,view.k);
  for(const old of d.orig){
    const n=node(old.id);
    n.x=old.x+move.x;n.y=old.y+move.y;
    place($(n.id),n.x,n.y);
  }
  drawGeometry(new Set(d.orig.map(n=>n.id)));
  updateMap();
  d.slot=slot;
  clearanceGuide.hidden=!slot;
  if(!slot)return;
  place(clearanceGuide,slot.x,slot.y);
  clearanceGuide.style.width=slot.w+'px';
  clearanceGuide.style.height=slot.h+'px';
  clearanceGuide.style.setProperty('--guide-scale',Math.min(2,1/view.k));
}
function arrange(mode,whole=false){
  if(locked||drag)return;
  const ids=whole?new Set(doc.nodes.map(n=>n.id)):selected;
  if(ids.size<2&&mode!=='clear')return notify('请先选择至少两个节点');
  const positions=layout(doc,ids,measureCard,mode,isFoldedGroup);
  if(!positions.size)return notify(mode==='clear'?'未发现需要移动的重叠节点':'请先展开镜头组以整理内部节点');
  for(const n of doc.nodes){
    const next=positions.get(n.id);
    if(!next)continue;
    Object.assign(n,next);
    place($(n.id),n.x,n.y);
  }
  commit();
  fit(true,doc.nodes.filter(n=>ids.has(n.id)));
  canvas.focus({preventScroll:true});
}
function arrangeMenu(e){
  const b=e.currentTarget.getBoundingClientRect();
  popup(b.left,b.bottom+8,[
    ['按连线整理  ·  Shift + L',()=>arrange('flow')],
    ['仅消除重叠',()=>arrange('clear')],
    ['横向等距排开',()=>arrange('row')],
    ['纵向等距排开',()=>arrange('column')],
    ['网格排列',()=>arrange('grid')]
  ]);
}
function alignMenu(e){
  const b=e.currentTarget.getBoundingClientRect();
  popup(b.left,b.bottom+8,alignments.map(([name,mode])=>[name,()=>{
    if(locked||drag)return;
    const {units}=occupancy(doc,selected,measureCard,isFoldedGroup,true);
    const positions=alignUnits(units,mode);
    if(!positions.size)return notify('对齐至少需要两个对象，等间距分布至少需要三个对象');
    for(const n of doc.nodes)if(positions.has(n.id)){
      Object.assign(n,positions.get(n.id));
      place($(n.id),n.x,n.y);
    }
    commit();draw();
    canvas.focus({preventScroll:true});
  },'align-action align-'+mode]));
}
function nudge(dx,dy){
  for(const n of doc.nodes)if(selected.has(n.id)){
    n.x+=dx;n.y+=dy;
    place($(n.id),n.x,n.y);
  }
  commit('move:'+Array.from(selected).join(','));
  drawGeometry(selected);
  updateMap();
}
function updateSelection(){
  updateMap();
  for(const g of doc.groups)groupFrames.get(g)?.classList.toggle('selected',g.ids.every(id=>selected.has(id)));
  for(const n of doc.nodes){
    const card=$(n.id);
    card.classList.toggle('selected',selected.has(n.id));
    if(card.hasAttribute('data-cut-order'))delete card.dataset.cutOrder;
  }
  selection.replaceChildren();
  selection.hidden=selected.size<2&&!edgeId;
  if(edgeId){
    const edge=doc.edges.find(e=>e.id===edgeId),label=insertion(doc,edge);
    if(label)button(selection,label,guarded(()=>insertOnWire(edge)),'wire-insert')
      .title='在连线上增加一轮图片生成和结果视图，可一次撤销';
    button(selection,'断开连线',removeSelection,'danger');
  }
  if(selected.size>=2){
    el(selection,'small',selected.size+' 个节点');
    const targets=G.selectionTargets(doc,selected);
    if(targets.length){
      const review=button(selection,'运行选区',guarded(()=>reviewSelection(selected)),'run-selection');
      review.title='检查依赖、调整执行顺序 · Ctrl + Shift + Enter';
      review.disabled=!!branchTask;
      if(hasGenerators(selected))button(selection,'存为模板',()=>templates(true),'save-template');
      const results=orderedResults(targets);
      if(results.length>1&&!G.sameSettings(results,[...selected]))
        button(selection,'选择结果',()=>select(results),'select-results').title='按镜头顺序选择跟随最新版本的结果，便于入轨或粗剪';
    }
    const items=canvasMedia(selected);
    const shots=items.filter(asset=>asset.kind!=='audio');
    if(shots.length>=2){
      const urls=[...new Set(shots.filter(s=>node(s.originNodeId)?.type==='result').map(s=>s.url))];
      if(urls.length>=2&&urls.length<=4)
        button(selection,'并排评审',guarded(()=>reviewBoard(urls)),'compare-results');
      for(const [i,shot] of shots.entries())$(shot.originNodeId).dataset.cutOrder=i+1;
      const append=button(selection,'入轨 '+shots.length,guarded(async()=>{
        append.disabled=true;
        try{await addMany(shots);}finally{append.disabled=false;}
      }),'batch-cut');
      append.title='按角标顺序加入时间线，仅包含可用图片和视频';
    }
    if(items.length>=2)
      button(selection,'快速粗剪',()=>roughcut(items),'roughcut').title='调整顺序、时长和转场，或按字幕配镜并试播';
    if(selected.size===2){
      const [a,b]=[...selected].map(id=>comparisonItem(node(id)));
      if(a&&b&&a.kind===b.kind&&a.kind!=='audio'&&a.url!==b.url){
        button(selection,'对比',()=>compareMedia(a,b,{notify}));
      }
    }
    const g=doc.groups.find(g=>g.ids.length===selected.size&&g.ids.every(id=>selected.has(id)));
    if(hasPrompts(selected))button(selection,'批量改稿',guarded(()=>rewrite(g?.ids||selected,g)),'rewrite')
      .title='修改选中的提示词，或将整个选区另存为镜头组';
    button(selection,'整理',arrangeMenu,'arrange').title='按连线、横向、纵向或网格排列所选节点';
    button(selection,'对齐',alignMenu,'align').title='边缘对齐、居中或等间距分布';
    if(g){
      button(selection,isFoldedGroup(g)?'展开组':'折叠组',()=>toggleGroup(g),'gf-selection');
      button(selection,'取消编组',()=>ungroup(g));
    }
    else button(selection,'编组',()=>makeGroup());
    button(selection,'复制',guarded(()=>copyNodes()),'copy-nodes').title='复制到其他项目 · Ctrl + C';
    button(selection,'建副本',duplicate).title='在原节点下方创建副本 · Ctrl + D';
    button(selection,'移除',removeSelection,'danger');
  }
  for(const p of $('links').querySelectorAll('path:not(.wire-hit)'))
    p.classList.toggle('marked',p.dataset.edge===edgeId);
}
function makeGroup(){
  if(selected.size>1)change(()=>G.group(doc,selected,'镜头组 '+(doc.groups.length+1)));
}
const hasGenerators=ids=>[...ids].some(id=>node(id)?.type==='gen');
const hasPrompts=ids=>[...ids].some(id=>node(id)?.type==='text');
function rewrite(selectionIds,group){
  if(locked||drag||!timeline.captionsReady()||document.querySelector('dialog[open]'))return;
  const owner=doc,ids=[...selectionIds],rows=promptRows(doc,ids);
  if(!rows.length)return notify('请选中要修改的提示词节点');
  const wiring=()=>JSON.stringify([doc.edges,doc.nodes.filter(n=>n.type==='result'&&n.pinned!=null)
    .map(n=>[n.id,n.pinned])]);
  const original=wiring();
  let reviewIds;
  panelBox.hidden=true;
  timeline.pause();
  rewriteDialog=openRewriteDialog({
    name:group?.name||'画布选区',rows,
    analyze:(edits,settings)=>analyzeRewrite(owner,ids,edits,settings),
    apply(edits,{fork,name,review}){
      if(locked||owner!==doc||drag||timeline.hasDraft()||original!==wiring()||
         rows.some(row=>node(row.id)?.prompt!==row.prompt)||
         (group&&(!doc.groups.includes(group)||!G.sameSettings(group.ids,ids))))
        throw Error('提示词、连线或项目已变化，请重新打开批量改稿');
      if(review&&branchTask)throw Error('请先结束当前连续运行，或仅应用改稿');
      let dy=0;
      if(fork){
        const bounds=box(ids.map(node));
        const [,top]=available(bounds.left,bounds.bottom+60,bounds.width,bounds.height+72);
        dy=Math.round(top+56-bounds.top);
      }
      const staged=stageRewrite(doc,ids,edits,{fork,name,dy});
      if(review&&!staged.targets.length)throw Error('改动没有关联生成器，请仅应用改稿');
      // Keep live inference watchers and the timeline attached to this
      // project, without rebuilding the edit or touching old takes.
      const scope=staged.group?.ids||ids;
      change(()=>{
        Object.assign(doc,staged.document);
        selected=new Set(scope);
        activeGen=staged.targets[0]||activeGen;
        shotOrder=edgeId=null;
      });
      if(fork)fit(true,scope.map(node));
      if(review)reviewIds=staged.targets;
      else notify((fork?'已另存为镜头组，':'已应用改稿，')+'修改 '+staged.changedIds.length+' 条提示词，可一次撤销');
      return true;
    },
    close(){
      rewriteDialog=null;
      canvas.focus({preventScroll:true});
      if(reviewIds&&owner===doc)reviewSelection(reviewIds);
    }
  });
}
function storyboard(where=null,prefill=false){
  if(locked||drag||!timeline.captionsReady()||document.querySelector('dialog[open]'))return;
  const owner=doc;
  const images=canvasMedia(selected).filter(a=>a.kind==='image');
  const image=images.length===1?images[0]:null;
  const reference=image?{id:image.originNodeId,name:image.name,url:image.url}:null;
  const captions=structuredClone(doc.timeline?.captions||[]);
  panelBox.hidden=true;
  timeline.pause();
  const videoDefault={video:true};
  initializeModel(videoDefault);
  storyDialog=openStoryDialog({captions,prefill,reference,h3:!!videoDefault.h3,
    insert(settings,track){
      if(locked||doc!==owner||drag||timeline.hasDraft())
        throw Error('项目正在编辑或已经切换，请重新打开脚本分镜');
      if(settings.referenceId!=null&&(!reference||reference.id!==settings.referenceId||
         G.media(doc,node(reference.id))?.url!==reference.url))
        throw Error('参考图已变化，请重新选择参考图');
      const bounds=doc.nodes.length?box(doc.nodes):null;
      const x=where?.x??bounds?.left??0,y=where?.y??(bounds?bounds.bottom+112:0);
      const {document:next,nodes,outputs}=buildBoard(doc,settings,{x,y,bindModel:initializeModel});
      if(track!=null){
        window.YukiiCaptions.validate(track);
        if(!track.length||track.length!==outputs.length)throw Error('字幕数量需要与分镜数量一致');
        if(doc.timeline?.captions?.length)throw Error('已有字幕轨，无法覆盖。请取消写入字幕再试');
        if(!timeline.canReplace())throw Error('请等待取帧或素材入轨完成');
        const [width,height]=settings.format==='portrait'?[720,1280]:
          settings.format==='square'?[1080,1080]:[1280,720];
        next.timeline={width,height,fps:24,clips:[],audio:[],...doc.timeline,captions:structuredClone(track)};
        delete next.timeline.captionsHidden;
      }
      const b=box(nodes);
      const [,top]=available(b.left,b.top-54,b.width+96,b.height+300);
      for(const n of nodes)n.y+=top+54-b.top;
      if(next.nodes.length>4096||next.edges.length>8192||next.groups.length>2048||
         new Blob([JSON.stringify(next)]).size>8*1024**2-2048)
        throw Error('插入后将超过项目包容量，请减少镜头数量或使用较小的项目');
      // Keep background jobs attached to the same project and make the
      // optional caption track part of the same undo entry as the graph.
      change(()=>{
        Object.assign(doc,next);
        if(track!=null)timeline.load(doc.timeline,{preserve:true});
        selected=new Set(outputs.map(n=>n.id));
        activeGen=currentGen(outputs[0])?.id;
        shotOrder=null;
        edgeId=null;
      });
      fit(true,nodes);
      notify('已创建 '+outputs.length+' 个镜头'+(track?'和字幕轨':'')+' · '+
        (nodes.some(n=>n.type==='gen'&&!n.model)?'请为生成节点选择可用的本地模型':
          outputs.length>1?'点「运行选区」核对生成顺序':'按 Ctrl + Shift + Enter 预览生成步骤'));
      return true;
    },
    close(){storyDialog=null;canvas.focus({preventScroll:true});}
  });
}
$('story').onclick=()=>storyboard();
function templates(saveSelection=false,where=null){
  if(locked||drag||!timeline.captionsReady()||document.querySelector('dialog[open]'))return;
  const owner=doc,ids=new Set(selected);
  panelBox.hidden=true;
  const images=new Map();
  function image(asset){
    if(!asset?.url||asset.kind!=='image'||images.has(asset.url))return;
    images.set(asset.url,{id:asset.id??asset.assetId,url:asset.url,kind:'image',name:assetName(asset)||'图片'});
  }
  for(const id of ids)image(G.media(doc,node(id)));
  for(const n of doc.nodes)image(G.media(doc,n));
  for(const asset of doc.assets.slice().reverse())image(asset);
  for(const clip of [...(doc.timeline?.clips||[]),...(doc.timeline?.overlays||[]),...(doc.timeline?.cutaways||[])])image(clip);
  openTemplates({doc,ids,saveSelection,canSave:hasGenerators(ids),images:[...images.values()],
    insert(template,inputs){
      if(locked||owner!==doc)throw Error('项目已切换，请重新打开画布模板');
      // Stage the whole insert before changing project data or its undo history.
      const next={...doc};
      for(const key of ['nodes','edges','groups','assets'])next[key]=doc[key].slice();
      const bounds=doc.nodes.length?box(doc.nodes):null;
      const x=where?.x??bounds?.left??0,y=where?.y??(bounds?bounds.bottom+112:0);
      const nodes=instantiate(next,template,{...inputs,x,y,bindModel:initializeModel});
      if(next.nodes.length>4096||next.edges.length>8192||next.groups.length>2048||next.assets.length>2048)
        throw Error('插入后会超过项目包容量，请在较小的项目中使用');
      const b=box(nodes);
      const [,top]=available(b.left,b.top-54,b.width+42,b.height+112);
      for(const n of nodes)n.y+=top+54-b.top;
      if(new Blob([JSON.stringify(next)]).size>8*1024**2-2048)
        throw Error('插入后会超过项目大小上限，请在较小的项目中使用');
      change(()=>{
        Object.assign(doc,next);
        selected=new Set(nodes.map(n=>n.id));
        activeGen=nodes.find(n=>n.type==='gen').id;
        edgeId=null;
      });
      fit(true,nodes);
      notify('已插入 '+nodes.length+' 个节点，可撤销 · '+(nodes.some(n=>n.type==='gen'&&!n.model)?
        '请先为生成节点选择可用的本地模型':'点击「运行选区」检查生成顺序'));
    }
  });
}
$('templates').onclick=()=>templates();
function ungroup(g){change(()=>doc.groups=doc.groups.filter(item=>item!==g));}
function canvasClipboard(e){
  return !locked&&!drag&&!e.defaultPrevented&&!document.querySelector('dialog[open]')&&
    !e.target.closest?.('textarea,input,select,[contenteditable],#timeline,#panel,video,audio');
}
async function copyNodes(event){
  if(locked||drag||!selected.size)return;
  const fragment=captureFragment(doc,[...selected]);
  const {key,shared}=fragments.publish(fragment,ws.project.title);
  const count=fragment.counts.selected+' 个节点';
  $('fragmentShelf').hidden=false;
  $('fragmentPaste').querySelector('span').textContent='粘贴 '+count;
  $('fragmentPaste').setAttribute('aria-label','粘贴 '+count+' · Ctrl + Shift + V');
  let system=false;
  try{
    if(event?.clipboardData){
      event.clipboardData.setData('text/plain',key);
      event.preventDefault();
    }else await navigator.clipboard.writeText(key);
    system=true;
  }catch{/* Same-window paste works without OS clipboard access. */}
  if(fragments.peek()?.key!==key)return;
  notify('已复制 '+count+(system&&shared?'，可切换项目后按 Ctrl + V 粘贴':'，请在本窗口切换项目后点左下角粘贴'));
}
function clearNodes(){
  fragments.clear();
  $('fragmentShelf').hidden=true;
  $('fragmentPaste').querySelector('span').textContent='粘贴';
}
window.addEventListener('pagehide',()=>{pasteRequest?.abort();clearNodes();});
$('fragmentClear').onclick=()=>{clearNodes();notify('已清空本窗口复制的节点');};
document.addEventListener('copy',guarded(e=>{
  if(canvasClipboard(e)&&selected.size&&(e.target===canvas||!window.getSelection()?.toString()))return copyNodes(e);
}));
async function pasteNodes(key,where){
  if(locked||drag||document.querySelector('dialog[open]')||!timeline.captionsReady())return;
  if(!key)return notify('请先在本窗口选中节点，按 Ctrl + C 复制');
  const owner=doc,project=ws.project;
  const changed=()=>locked||doc!==owner||project!==ws.project;
  pasteRequest?.abort();
  const request=pasteRequest=new AbortController();
  let message;
  try{
    message=await fragments.read(key,request.signal);
  }catch(error){
    if(!request.signal.aborted)throw error;
    return;
  }finally{
    if(pasteRequest===request)pasteRequest=null;
  }
  if(changed()||request.signal.aborted||drag||document.querySelector('dialog[open]'))return;
  // Rebuild received copies via the same local-media and graph validation as a local copy.
  const fragment=message.fragment??captureFragment(message.branch,message.selected);
  timeline.pause();
  panelBox.hidden=menu.hidden=true;
  fragmentDialog=openFragmentDialog({
    fragment,title:message.title.slice(0,80),
    async confirm(mode,signal){
      if(changed()||!timeline.captionsReady())throw Error('请先完成当前编辑后再粘贴');
      const before=snapshot();
      const bounds=doc.nodes.length?box(doc.nodes):null;
      let x=where?.x??bounds?.left??0,y=where?.y??(bounds?bounds.bottom+112:0);
      if(where){
        const b=box(fragment[mode].nodes);
        // A new card is not mounted yet. Leave room for the tallest generation controls.
        const [,top]=available(x-24,y-60,b.width+120,b.height+440);
        y=top+60;
      }
      const plan=planPaste(fragment,doc,{mode,x:Math.round(x),y:Math.round(y)});
      const {patch,nodes}=plan;
      for(const n of nodes)if(n.type==='gen')initializeModel(n);
      if(new Blob([JSON.stringify({...doc,...patch})]).size>8*1024**2-2048)
        throw Error('粘贴后将超过项目大小上限，请减少选中节点或换一个项目');
      try{await verifyRestore(plan,signal);}
      catch(error){
        signal.throwIfAborted();
        throw Error('找不到复制的素材，请检查本机文件，或改为仅粘贴可用的所选素材',{cause:error});
      }
      signal.throwIfAborted();
      if(changed()||snapshot()!==before)throw Error('检查素材期间项目已更新，请再次确认粘贴');
      resetCanvasActions();
      Object.assign(doc,patch);
      selected=new Set(plan.selected);
      shotOrder=null;
      edgeId=null;
      activeGen=[...selected].map(id=>currentGen(node(id))).find(Boolean)?.id||
        nodes.find(n=>n.type==='gen')?.id||activeGen;
      commit();
      redraw();
      fit(true,nodes);
      notify('已粘贴 '+nodes.length+' 个节点，按 Ctrl + Z 可一次撤销');
    },
    close(){fragmentDialog=null;canvas.focus({preventScroll:true});}
  });
}
const pasteLocal=guarded(where=>pasteNodes(fragments.peek()?.key,where));
$('fragmentPaste').onclick=()=>pasteLocal();
function duplicate(){
  if(selected.size)change(()=>{
    const copy=G.duplicate(doc,selected,0,box([...selected].map(node)).height+96);
    selected=new Set(copy.map(n=>n.id));
  });
  fit();
}
function removeSelection(){
  if(!selected.size&&!edgeId)return;
  change(()=>{
    if(edgeId)G.disconnect(doc,edgeId);
    if(selected.size)G.removeNodes(doc,selected);
    selected.clear();edgeId=null;
  });
}
function newGen(x,y,video=false){
  const gen=G.addNode(doc,'gen',x,y,{video,steps:video?25:4});
  initializeModel(gen);
  return gen;
}
function newResult(gen){
  const n=G.addNode(doc,'result',...available(gen.x+390,gen.y,336,430,'lane'));
  G.connect(doc,gen,n);
  return n;
}
function branch(n,video){
  const b=box([n]);
  let gen;
  change(()=>{
    gen=newGen(...available(b.right+105,n.y,315,video?730:490,'lane'),video);
    G.connect(doc,n,gen);
    if(n.type!=='text'&&!video){
      const prev=currentGen(n);
      const text=G.source(doc,prev,'text');
      if(text)G.connect(doc,text,gen);
      else G.connect(doc,G.addNode(doc,'text',...available(gen.x-350,gen.y+310,280,280)),gen);
    }
    newResult(gen);
    activeGen=gen.id;
  });
  select([gen.id]);fit();
}
async function openRetouch(n,gen=null,take=null){
  const owner=doc,asset=take||G.media(doc,n);
  if(locked||asset?.kind!=='image')return;
  await retouch({asset,models:eligible(false),model:(gen||currentGen(n))?.model,maskUrl:gen?.edit_mask,
    prompt:gen?G.source(doc,gen,'text')?.prompt||'':take?.params?.prompt||'',
    apply({source,mask,prompt,size,model}){
      if(locked||owner!==doc||node(n.id)!==n||(take?!n.versions.includes(take):G.media(doc,n)?.url!==asset.url))
        throw Error('图片已变化，请重新打开工坊');
      if(doc.nodes.length+(mask?4:1)>4096||(mask&&doc.edges.length+3>8192))throw Error('画布已满，请精简项目后重试');
      if(doc.assets.length>=2048&&!doc.assets.some(a=>a.url===source.url))throw Error('素材库已满');
      const b=box([n]);
      let target;
      change(()=>{
        G.remember(doc,source);
        const [x,y]=available(b.right+96,n.y,mask?1110:336,mask?800:450,'near');
        target=G.addNode(doc,'asset',x,y,{asset:source});
        if(mask){
          const draft=G.addNode(doc,'text',x,y+498,{prompt});
          const next=newGen(x+388,y);
          const m=eligible(false).find(item=>item.id===model);
          if(m)useModel(next,m);
          G.connect(doc,draft,next);G.connect(doc,target,next);
          Object.assign(next,{edit_mask:mask,size,strength:gen?.strength??.55});
          newResult(next);activeGen=next.id;target=next;
        }
      });
      select([target.id]);fit();
      notify(mask?'已创建独立重绘分支，确认参数后生成':'裁剪副本已加入画布');
    }});
}
function pin(n){
  const asset=G.media(doc,n);
  if (!asset)return;
  change(()=>{
    const placed=G.addNode(doc,'asset',...available(n.x,n.y+468),{asset});
    selected=new Set([placed.id]);
  });
  fit();
}
function clearInput(gen){
  const e=doc.edges.find(e=>e.to===gen.id&&e.port==='image');
  if(e)change(()=>G.disconnect(doc,e.id));
}
function link(a,b,port){
  try{
    change(()=>G.connect(doc,a,b,port));
    if(b.type==='gen'){activeGen=b.id;select([b.id]);}
  }catch(e){notify(e.message);}
}
function presets(n){
  const model=eligible(n.video).find(m=>m.id===n.model);
  if(!model)return notify('请先选择可用的本地模型');
  const compatible=t=>t?.type==='gen'&&t.model===model.id&&!!t.video===!!n.video&&!!t.h3===!!n.h3;
  const peers=doc.nodes.filter(t=>selected.has(t.id)&&compatible(t));
  openPresets(n,model,(params,batch)=>{
    const targets=batch?peers:[n];
    if(locked||targets.some(t=>node(t.id)!==t||!compatible(t)||running.has(t.id)||doc.pending[t.id]))return false;
    const live=eligible(n.video).find(m=>m.id===n.model);
    if(!live||live.kind!==model.kind||(params.turbo&&!live.turbo_available))return false;
    change(()=>{
      for(const target of targets){
        Object.assign(target,params);
        if(target.segments===1)delete target.segments;
        if(target.video&&!target.h3&&target.video_size==='1024x576')delete target.video_size;
      }
    });
    notify('已对 '+targets.length+' 个节点应用预设，可一次撤销');
    return true;
  },peers.length).catch(()=>notify('无法打开本地参数预设，请检查浏览器存储权限'));
}
function experiment(n){
  const model=eligible(n.video).find(m=>m.id===n.model);
  if(!model)return notify('请先选择可用的本地模型');
  const owner=doc,initial=G.settings(doc,n),image=G.source(doc,n,'image');
  openMatrix(n,model,initial.prompt||'',image,rows=>{
    if(locked||owner!==doc||n!==node(n.id)||!G.sameSettings(G.settings(doc,n),initial)||
      G.source(doc,n,'image')!==image||!eligible(n.video).some(m=>m.id===model.id))
      throw Error('模型或画布已变化，请重新打开实验');
    const {nodes,edges,group}=matrixBranches(doc,n,rows,measureCard(n),available);
    change(()=>{
      doc.nodes.push(...nodes);
      doc.edges.push(...edges);
      doc.groups.push(group);
      activeGen=nodes[0].id;
    });
    select(group.ids);
    fit(true,nodes);
    notify('已创建 '+rows.length+' 组实验，点击「运行选区」可检查并排队生成');
  });
}
function alternativeModels(n){
  if(n.type!=='gen'||!n.model)return [];
  return eligible(n.video).filter(m=>m.id!==n.model&&
    (!n.video||!!n.h3===(m.kind==='H3-Video'))&&(!n.turbo||m.turbo_available));
}
function compareBranch(n,id){
  const choice=alternativeModels(n).find(m=>m.id===id);
  if(locked||node(n.id)!==n||!choice)return notify('模型或画布已变化，请重新选择');
  const inputs=doc.edges.filter(e=>e.to===n.id);
  if(doc.nodes.length+2>4096||doc.edges.length+inputs.length+1>8192)
    throw Error('节点或连线数量超过项目上限');
  const outputs=doc.nodes.filter(t=>t.type==='result'&&currentGen(t)===n);
  const bounds=box([n,...outputs]);
  const [left,top]=available(n.x,bounds.bottom+66,740,Math.max(490,bounds.height));
  let copy,result;
  change(()=>{
    const settings=structuredClone({...n,versions:[]});
    for(const key of ['id','x','y','shotFamily','modelName'])delete settings[key];
    copy=G.addNode(doc,'gen',left,top,settings);
    useModel(copy,choice);
    for(const e of inputs)G.connect(doc,node(e.from),copy,e.port);
    result=newResult(copy);
    activeGen=copy.id;
  });
  select([n.id,copy.id]);
  fit(true,[n,...outputs,copy,result]);
  notify('已保留输入和种子。点击「运行选区」可核对并排队生成。');
}
function nodeMenu(n,x,y){
  if(!selected.has(n.id))select([n.id]);
  const asset=G.media(doc,n);
  const image=n.type==='asset'?asset?.kind==='image':n.type==='result'&&!currentGen(n)?.video;
  popup(x,y,[
    n.type==='text'&&['连接到新生成节点',()=>branch(n,false)],
    n.type==='gen'&&['运行到这里',()=>runBranch(n)],
    n.type==='gen'&&!editorOnly&&['参数预设',()=>presets(n)],
    n.type==='gen'&&!editorOnly&&['参数实验',()=>experiment(n),'mx-open','board'],
    !editorOnly&&alternativeModels(n).length>0&&['新建模型对照',()=>popup(x,y,
      alternativeModels(n).map(m=>[m.name,()=>compareBranch(n,m.id),'compare-model','spark']))],
    hasGenerators(selected)&&['存为模板',()=>templates(true)],
    n.type==='gen'&&['添加结果视图',()=>{change(()=>newResult(n));fit();}],
    image&&['新建图生图分支',()=>branch(n,false)],
    asset?.kind==='image'&&['图片工坊',guarded(()=>openRetouch(n))],
    asset?.kind==='image'&&['存入参考库',()=>showCast(asset)],
    image&&['新建图生视频分支',()=>branch(n,true)],
    asset?.kind==='image'&&['脚本分镜',()=>storyboard()],
    n.type==='result'&&asset&&['固定为独立素材',()=>pin(n)],
    asset&&['加入时间线',()=>toCut(asset,n)],
    asset?.kind==='video'&&['挑片段',()=>selectRanges(asset,n)],
    asset&&asset.kind!=='audio'&&['添加画中画',()=>toOverlay(asset,n)],
    asset&&asset.kind!=='audio'&&doc.timeline?.clips?.length&&['替换镜头',()=>toCutaway(asset,n)],
    asset&&['快速粗剪',()=>roughcut(canvasMedia(selected))],
    ['复制到其他项目  ·  Ctrl + C',()=>copyNodes()],
    ['原地建副本  ·  Ctrl + D',duplicate],
    selected.size>1&&['编组  ·  Ctrl + G',makeGroup],
    ['从画布移除  ·  Del',removeSelection,'danger']
  ]);
}
function createAt(type,p){
  let n;
  change(()=>{
    const [x,y]=available(p.x-120,p.y-25,336,type==='video'?730:type==='text'?280:450,'near');
    if(type==='gen'||type==='video')n=newGen(x,y,type==='video');
    else n=G.addNode(doc,type,x,y);
    if(n.type==='gen')activeGen=n.id;
  });
  select([n.id]);
  const b=$(n.id).getBoundingClientRect();
  const bounds=canvas.getBoundingClientRect();
  if(b.top>bounds.bottom-100||b.top<bounds.top||b.right>innerWidth+80||b.left<0)locate(n);
  if(type==='text')data($(n.id),'prompt').focus();
}
function createTextVideo(where,source=null){
  if(locked)return;
  if(doc.nodes.length+2>4096||doc.edges.length+(source?2:1)>8192)
    throw Error('节点或连线数量超过项目上限');
  const choices=eligible(true).filter(m=>m.kind==='H3-Video');
  const model=choices.find(m=>m.id===preferred.video)||choices[0];
  let gen,result;
  change(()=>{
    const [x,y]=available(where.x-155,where.y-110,735,610,source?'lane':'near');
    gen=G.addNode(doc,'gen',x,y,{video:true});
    if(model)useModel(gen,model);
    else G.applyVideoModel(gen,{kind:'H3-Video'});
    gen.prompt='';
    if(source)G.connect(doc,source,gen);
    result=newResult(gen);
    activeGen=gen.id;
  });
  select([gen.id]);
  fit(true,[gen,result]);
  if(!source)data($(gen.id),'prompt')?.focus({preventScroll:true});
  if(!model)notify('已创建文生视频草稿。生成前请在模型与设备中配置 H3。');
}
$('quickVideo').onclick=guarded(()=>createTextVideo(center()));
function createMenu(x,y,where=pos(x,y)){
  popup(x,y,[
    fragments.peek()&&['粘贴本窗口的节点',()=>pasteLocal(where)],
    ['提示词',()=>createAt('text',where),null,'type'],['图片生成',()=>createAt('gen',where),null,'spark'],
    ['文生视频',()=>createTextVideo(where),null,'film'],
    ['图生视频',()=>createAt('video',where),null,'play'],['生成结果',()=>createAt('result',where),null,'image'],
    ['画布模板',()=>templates(false,where),'menu-break','template'],
    ['创作参考库',()=>showCast(null,where),null,'folder'],
    ['素材中心',()=>showVault(where),null,'folder'],
    ['脚本分镜',()=>storyboard(where),null,'story'],
    ['导入图片、视频或音频',()=>$('file').click(),null,'upload'],
    doc.nodes.length>=2&&['整理整个画布',()=>arrange('flow',true),null,'fit'],
    doc.nodes.length>=2&&['仅消除重叠',()=>arrange('clear',true),'clear-overlaps','assemble'],
    [avoidanceLabel(),toggleAvoidance,'toggle-avoid','pointer'],
    [snapLabel(),toggleSnap,'toggle-snap','fit']
  ]);
}
$('create').onclick=()=>{const b=$('create').getBoundingClientRect();createMenu(b.right+14,b.top,center());};
installCommands({
  button:$('commands'),decorate,guarded,ready:()=>!locked&&!drag&&!!doc,
  before(){menu.hidden=panelBox.hidden=true;leaveShot();},
  entries(){
    const at=center(),targets=selected.size?[...selected].map(node):doc.nodes;
    const commands=[
      ['文生视频','film',()=>createTextVideo(at),'H3 txt2vid'],
      ['图片生成','spark',()=>createAt('gen',at),'文生图 图生图'],
      ['图生视频','play',()=>createAt('video',at),'首帧 SVD'],
      ['提示词','type',()=>createAt('text',at),'文字'],
      ['导入素材','upload',()=>$('file').click(),'图片 视频 音频'],
      ['脚本分镜','story',()=>$('story').click()],
      ['画布模板','template',()=>$('templates').click()],
      ['素材库','folder',()=>$('assets').click()],
      ['创作参考库','folder',()=>showCast(),'角色 场景 风格 道具'],
      ['素材中心','folder',()=>showVault(),'全局素材 文件夹 回收站 相似图'],
      ['后台任务','queue',()=>$('background').click()],
      ['生成历史','time',()=>$('history').click()],
      ['结果墙','board',reviewBoard,'瀑布流 多模型并排评审'],
      ['镜头索引','search',()=>overview.openShots(),'查找镜头 待生成 已入轨 结果节点'],
      ['模型与设备','chip',openDevice,'GPU 显存'],
      ['适应画布','fit',()=>focusView(false),'','F'],
      [avoidanceLabel(),'pointer',toggleAvoidance,'自动避让 Alt'],
      [snapLabel(),'fit',toggleSnap,'辅助线 磁吸 Alt'],
    ];
    if(!editorOnly&&genFor()){
      const gen=G.selectionTargets(doc,selected)[0]||genFor();
      commands.push(['参数实验','board',()=>experiment(gen),'提示词变量 批量 种子 试拍 矩阵']);
    }
    if(targets.length){
      const scope=selected.size?'选中节点':'全部节点';
      const fold=targets.some(n=>!$(n.id).classList.contains('is-folded'));
      commands.push([(fold?'折叠':'展开')+scope,'fold',()=>{toggleCards(targets.map(n=>$(n.id)),fold);draw();}]);
      if(targets.length>1)commands.push(['整理'+scope,'assemble',()=>arrange('flow',!selected.size),'自动排列']);
      commands.push(['仅消除重叠 · '+scope,'assemble',()=>arrange('clear',!selected.size),'避让']);
    }
    const nodes=doc.nodes.map((n,i)=>{
      const label=n.type==='text'?'提示词':n.type==='gen'?(n.video?(n.h3?'H3 视频':'图生视频'):'图片生成'):
        n.type==='result'?'生成结果':n.name||'素材';
      const source=n.type==='result'?currentGen(n):n;
      const description=source?.prompt||source?.modelName||n.asset?.name||n.name||'';
      return [String(i+1).padStart(2,'0')+'  '+label,n.type==='text'?'type':n.video?'film':n.type==='gen'?'spark':'image',
        ()=>locate(n),description];
    });
    return {commands,nodes};
  }
});
for(const action of $('empty').querySelectorAll('[data-start]')){
  action.ondblclick=e=>e.stopPropagation();
  action.onclick=()=>{
    if(locked)return;
    if(action.dataset.start==='create'){
      const b=action.getBoundingClientRect();
      createMenu(b.left,b.bottom+6,center());
    }else $(action.dataset.start).click();
  };
}
canvas.ondblclick=e=>{
  if(e.target.closest('.gf-toggle'))return;
  if(!hand&&e.target.dataset.edge)return edgeMenu(e);
  if(!hand&&!e.target.closest('.node,[data-group],[data-edge]'))createMenu(e.clientX,e.clientY);
};
canvas.oncontextmenu=e=>{
  if(e.target.closest('textarea,input,video,audio'))return;
  e.preventDefault();
  const n=e.target.closest('.node');
  const g=doc.groups.find(g=>g.id===(e.target.dataset.group||e.target.closest('.gf-toggle')?.dataset.foldGroup));
  const results=g&&terminalResults(doc,g.ids);
  const targets=g&&(()=>branchTargets(doc,g));
  if(n)nodeMenu(node(n.id),e.clientX,e.clientY);
  else if(g)popup(e.clientX,e.clientY,[
    [isFoldedGroup(g)?'展开镜头组':'折叠镜头组',()=>toggleGroup(g),null,'fold'],
    G.selectionTargets(doc,g.ids).length&&['运行镜头组',()=>{select(g.ids);reviewSelection(selected);}],
    hasPrompts(g.ids)&&['批量改稿',()=>rewrite(g.ids,g)],
    results.length&&['选择末端结果',()=>{
      select(results.map(n=>n.id));
      notify('已按组内顺序选中 '+results.length+' 个末端结果');
    }],
    results.length&&['仅用末端结果粗剪',()=>{
      const ids=terminalResults(doc,g.ids).map(n=>n.id);
      const missing=ids.findIndex(id=>!G.media(doc,node(id))?.url);
      if(missing>=0){
        select([ids[missing]]);
        return notify('第 '+(missing+1)+' 个末端结果还没有可用画面，请先完成生成');
      }
      // A partial group cannot be saved as the entire group's new order.
      select(ids);
      roughcut(canvasMedia(ids));
    }],
    canvasMedia(g.ids).length&&['按组内顺序粗剪',()=>roughcut(canvasMedia(g.ids),g)],
    timeline.hasBranchClips(targets())&&['切换镜头组',()=>timeline.reviewConform(null,{name:g.name,targets})],
    timeline.conformCount(new Set(g.ids))&&['同步组内剪辑',()=>timeline.reviewConform(new Set(g.ids))],
    ['复制镜头组  ·  Ctrl + C',()=>{select(g.ids);return copyNodes();}],
    hasGenerators(g.ids)&&['存为模板',()=>{select(g.ids);templates(true);}],
    ['重命名组',()=>{const name=prompt('镜头组名称',g.name)?.trim();if(name)change(()=>g.name=name.slice(0,40));}],
    ['取消编组',()=>ungroup(g)]]);
  else if(e.target.dataset.edge)edgeMenu(e);
  else createMenu(e.clientX,e.clientY);
};
for(const id of ['pointer','hand'])$(id).onclick=()=>{
  hand=id==='hand';canvas.style.cursor=hand?'grab':'default';
  $('pointer').classList.toggle('active',!hand);
  $('hand').classList.toggle('active',hand);
};
const wireHint=el(document.body,'div',null,null,'wire-hint');
wireHint.hidden=true;
wireHint.setAttribute('role','status');
function clearWireHint(){
  wireHint.hidden=true;
  drag?.target?.classList.remove('target','wire-invalid');
}
function previewWire(e){
  const hit=document.elementFromPoint(e.clientX,e.clientY);
  const root=hit?.closest('.node');
  const target=wireTarget(e,hit);
  if(root!==drag.hovered||target!==drag.target||wireHint.hidden){
    clearWireHint();
    drag.hovered=root;
    drag.target=target;
    const label={text:'提示词',image:'图片',result:'生成结果'}[drag.port];
    let message=label+' · 松开添加节点';
    let invalid=false;
    if(root){
      try{
        if(!target)throw Error('端口不匹配，请连接同色端口');
        const other=node(root.id);
        const from=drag.out?drag.n:other,to=drag.out?other:drag.n;
        const previous=G.checkConnection(doc,from,to,drag.port);
        message=previous?.from===from.id?'已连接':previous?'松开替换原连接':'松开连接'+label;
      }catch(error){invalid=true;message=error.message;}
    }
    target?.classList.add(invalid?'wire-invalid':'target');
    wireHint.textContent=message;
    wireHint.classList.toggle('wire-invalid',invalid);
    wireHint.hidden=false;
    drag.hintWidth=wireHint.offsetWidth;
  }
  place(wireHint,Math.max(8,Math.min(innerWidth-drag.hintWidth-8,e.clientX+16)),
    e.clientY>88?e.clientY-54:e.clientY+20);
}
function wireTarget(e,hit=document.elementFromPoint(e.clientX,e.clientY)){
  const root=hit?.closest('.node');
  if(!root)return;
  const plug=hit.closest('[data-port]')||root.querySelector('.'+(drag.out?'in':'out')+'[data-port="'+drag.port+'"]');
  if(!plug||plug.hidden||plug.dataset.port!==drag.port||plug.classList.contains('out')===drag.out)return;
  return plug;
}
canvas.onpointerdown=e=>{
  if(e.target.closest('[data-start],.lighthouse-card,.gf-toggle'))return;
  if(locked||e.button>1||drag)return;
  const n=node(e.target.closest('.node')?.id);
  const g=doc.groups.find(g=>g.id===e.target.dataset.group);
  const plug=e.target.closest('[data-port]');
  const pan=hand||space||e.button===1;
  const start={x:e.clientX,y:e.clientY,pointer:e.pointerId};
  if(!pan&&e.target.dataset.edge){select([],e.target.dataset.edge);return;}
  if(!pan&&plug){
    drag={...start,mode:'wire',n,out:plug.classList.contains('out'),port:plug.dataset.port,point:pos(e.clientX,e.clientY)};
  }else if(!pan&&n&&e.target.classList.contains('card-grip')){
    if(!selected.has(n.id))select([n.id]);
    drag={...start,mode:'width',n,width:cardWidth(n),grip:e.target};
    drag.grip.classList.add('resizing');
  }else if(!pan&&(n||g)){
    if(g){
      if(e.shiftKey&&g.ids.every(id=>selected.has(id))){
        select([...selected].filter(id=>!g.ids.includes(id)));
        return;
      }
      if(e.shiftKey)select([...selected,...g.ids]);
      else if(!g.ids.every(id=>selected.has(id)))select(g.ids);
    }
    if(n){
      const focus=currentGen(n);
      if(focus&&focus.id!==activeGen){
        activeGen=focus.id;
        syncReferenceButtons();
      }
      if(e.shiftKey&&!e.target.closest('textarea,input,select,button')){
        if(selected.has(n.id)){select([...selected].filter(id=>id!==n.id));return;}
        select([...selected,n.id]);
      }else if(!selected.has(n.id))select([n.id]);
      if(e.target.closest('textarea,input,select,button,a,img,label,video,audio'))return;
    }
    drag={...start,mode:'move',orig:[...selected].map(id=>({...node(id)}))};
    if(avoidMoves||snapMoves)drag.plan=occupancy(doc,selected,measureCard,isFoldedGroup);
  }else if(!pan&&e.shiftKey){
    drag={...start,mode:'marquee'};
  }else{
    if(!pan)select([]);
    drag={...start,mode:'pan',left:view.x,top:view.y};
  }
  e.preventDefault();
  // Cancelling pointerdown also prevents the browser from leaving a prompt field.
  // Move keyboard focus to the canvas when the user starts manipulating nodes.
  canvas.focus({preventScroll:true});
  window.getSelection()?.removeAllRanges();
  const owner=drag.grip||(g&&isFoldedGroup(g)&&!pan?e.target:canvas);
  owner.setPointerCapture(e.pointerId);
};
function syncReferenceButtons(){
  for(const n of doc.nodes)if(n.type==='asset'&&n.asset.kind==='image'){
    const active=doc.edges.some(e=>e.from===n.id&&e.to===genFor()?.id);
    $(n.id).querySelector('.use').textContent=active?'取消输入':'用作输入';
    $(n.id).classList.toggle('used',active);
  }
}
canvas.onpointermove=e=>{
  if(!drag||drag.pointer!==e.pointerId)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(drag.mode==='wire'){
    drag.point=pos(e.clientX,e.clientY);
    previewWire(e);
  }else if(drag.mode==='move'){
    drag.moveX=Math.round(dx/view.k);
    drag.moveY=Math.round(dy/view.k);
    drag.moved=Math.hypot(dx,dy)>=4;
    previewMove(drag,e.altKey);
  }else if(drag.mode==='width'){
    drag.next=drag.width+dx/view.k;
    setWidth(drag.n,drag.next,true);
  }else if(drag.mode==='marquee'){
    const a=Math.min(drag.x,e.clientX),b=Math.min(drag.y,e.clientY);
    const marquee=$('marquee');
    marquee.hidden=false;
    place(marquee,a,b-canvas.offsetTop);
    marquee.style.width=Math.abs(dx)+'px';marquee.style.height=Math.abs(dy)+'px';
    select(doc.nodes.filter(n=>{
      const proxy=foldedMembers.get(n.id);
      const r=(proxy?groupFrames.get(proxy.group):$(n.id)).getBoundingClientRect();
      return r.right>=a&&r.left<=a+Math.abs(dx)&&r.bottom>=b&&r.top<=b+Math.abs(dy);
    }).sort((u,v)=>u.x-v.x||u.y-v.y).map(n=>n.id));
  }else Object.assign(view,{x:drag.left+dx,y:drag.top+dy});
  if(drag.mode==='pan')drawView();
  else if(drag.mode==='wire')drawGhost();
};
function finishDrag(e){
  if(!drag||drag.pointer!==e.pointerId)return;
  const d=drag;
  const plug=d.mode==='wire'&&e.type==='pointerup'?wireTarget(e):null;
  if(d.mode==='wire')clearWireHint();
  drag=null;
  canvas.querySelector('.target')?.classList.remove('target');
  $('marquee').hidden=true;
  if(d.mode==='wire'){
    const end=plug&&node(plug.closest('.node').id);
    if(end)link(d.out?d.n:end,d.out?end:d.n,d.port);
    else if(e.type==='pointerup'){
      const hit=document.elementFromPoint(e.clientX,e.clientY);
      if(hit?.closest('#canvas')&&!hit.closest('.node,button,[data-edge]')&&
         Math.hypot(e.clientX-d.x,e.clientY-d.y)>5)wireDrop(d,e.clientX,e.clientY);
    }
  }
  if(d.mode==='width'){
    d.grip.classList.remove('resizing');
    setWidth(d.n,e.type==='pointerup'&&!d.cancel?(d.next??d.width):d.width);
  }
  if(d.mode==='move'){
    drawSnaps(snapGuides,[]);
    clearanceGuide.hidden=true;
    if(e.type==='pointerup'&&d.slot&&!e.altKey){
      for(const old of d.orig){
        const current=node(old.id);
        current.x+=d.slot.dx;current.y+=d.slot.dy;
        place($(current.id),current.x,current.y);
      }
      drawGeometry(new Set(d.orig.map(n=>n.id)));
      updateMap();
    }
    commit();
  }
  if(d.mode==='pan'&&(d.left!==view.x||d.top!==view.y))save();
  if(d.mode==='wire')$('links').querySelector('.ghostwire')?.remove();
}
canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=finishDrag;
for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(e.key==='Alt'&&drag?.mode==='move'&&drag.plan&&drag.moved)
    previewMove(drag,type==='keydown');
  if(type==='keydown'&&e.key==='Escape'&&drag?.mode==='width'){
    drag.cancel=true;
    setWidth(drag.n,drag.width,true);
    drag.grip.releasePointerCapture(drag.pointer);
  }
});
const wireLabel={text:'提示词',image:'图片',result:'生成结果'};
function wirePopup(x,y,port,title,options){
  popup(x,y,options);
  const header=document.createElement('div');
  header.className='wire-actions';
  header.dataset.port=port;
  header.textContent=title;
  menu.prepend(header);
  place(menu,Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-10)),
             Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-10)));
}
function insertOnWire(edge){
  if(locked||!doc.edges.includes(edge))return;
  let pass;
  change(()=>{
    pass=insertPass(doc,edge,initializeModel,n=>({w:$(n.id).offsetWidth,h:$(n.id).offsetHeight}),available);
    edgeId=null;
    activeGen=pass.id;
  });
  select([pass.id]);
  fit();
}
function edgeMenu(e){
  const edge=doc.edges.find(w=>w.id===e.target.dataset.edge);
  if(!edge||locked)return;
  select([],edge.id);
  const label=insertion(doc,edge);
  wirePopup(e.clientX,e.clientY,edge.port,wireLabel[edge.port]+'连线',[
    label&&[label,()=>insertOnWire(edge),'wire-insert','spark'],
    ['选择两端节点',()=>select([edge.from,edge.to]),'wire-pair','fit'],
    ['断开连线',()=>{if(edgeId===edge.id)removeSelection();},'danger','minus']
  ]);
}
function wireDrop(d,x,y){
  const start=pos(x,y);
  const previous=!d.out&&G.source(doc,d.n,d.port);
  function valid(){
    return !locked&&node(d.n.id)===d.n&&(d.out||G.source(doc,d.n,d.port)===previous);
  }
  function spawn(type,copyPrompt=false){
    if(!valid())return;
    const video=type==='video',gen=type==='gen'||video;
    const [a,b]=available(start.x-(d.out?0:330),start.y-115,350,video?760:gen?510:430);
    if(doc.nodes.length>=4096)throw Error('节点数量超过项目上限');
    const draft=wireDraft(doc);
    const n=gen?G.addNode(draft,'gen',a,b,{video,steps:video?25:4}):G.addNode(draft,type,a,b);
    if(copyPrompt)n.prompt=previous.prompt;
    if(gen)initializeModel(n);
    G.connect(draft,d.out?d.n:n,d.out?n:d.n,d.port);
    applyWiring(doc,draft);
    if(n.type==='gen')activeGen=n.id;
    commit();redraw();select([n.id]);
    const r=$(n.id).getBoundingClientRect();
    if(r.right>innerWidth||r.left<0||r.bottom>canvas.getBoundingClientRect().bottom)fit();
    if(type==='text')data($(n.id),'prompt').focus({preventScroll:true});
  }
  const title=wireLabel[d.port]+(d.out?' · 连接到':previous?' · 替换输入':' · 添加输入');
  const show=options=>wirePopup(x,y,d.port,title,options);
  if(d.out&&d.port==='image')show([
    ['连接到图生图',()=>spawn('gen'),'wire-image','image'],
    ['连接到图生视频',()=>spawn('video'),'wire-video','film']
  ]);
  else if(d.port==='image')show([
    ['选择画布图片',()=>{if(valid())chooseInput(d.n);},'wire-choose','image'],
    ['导入图片并连接',()=>{if(valid())importInput(d.n,start);},'wire-import','upload']
  ]);
  else if(d.out&&d.port==='text')show([
    ['文生图',()=>spawn('gen'),'wire-text-image','image'],
    ['文生视频 · H3',()=>{if(valid())createTextVideo(start,d.n);},'wire-text-video','film']
  ]);
  else if(d.port==='text')show([
    ['新建提示词',()=>spawn('text'),'wire-prompt','type'],
    previous&&['复制当前提示词',()=>spawn('text',true),'wire-copy','copy']
  ]);
  else if(d.out)show([['添加结果视图',()=>spawn('result'),'wire-result','plus']]);
  else show([
    ['图片生成',()=>spawn('gen'),'wire-image','image'],
    !doc.edges.some(e=>e.from===d.n.id)&&['图生视频',()=>spawn('video'),'wire-video','film']
  ]);
}
function importInput(target,point){
  const file=document.createElement('input');
  file.type='file';
  file.accept='image/png,image/jpeg,image/webp';
  file.onchange=()=>{if(file.files.length)importFiles([...file.files],point,target);};
  file.click();
}
function chooseInput(target){
  panel('选择画布图片');
  button(section,'导入图片并连接',()=>importInput(target,{x:target.x-220,y:target.y+100}));
  const images=doc.nodes.filter(n=>G.media(doc,n)?.kind==='image');
  if(!images.length)item('画布暂无图片','可以导入图片，或先完成一次文生图。');
  for(const n of images){
    const asset=G.media(doc,n);
    const box=item(assetName(asset),n.type==='asset'?'素材':'跟随结果视图',asset);
    const active=G.source(doc,target,'image')===n;
    button(box,active?'当前输入':'连接为输入',()=>{
      link(n,target,'image');
      if(G.source(doc,target,'image')===n)panelBox.hidden=true;
    }).disabled=active;
  }
}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&drag?.mode==='wire'){
    e.preventDefault();
    resetCanvasActions();
    draw();
    return;
  }
  if(locked||drag||document.querySelector('dialog[open]'))return;
  if(e.key==='Escape'&&shotLens&&panelBox.hidden&&menu.hidden){leaveShot();return;}
  if(e.key==='Escape'){panelBox.hidden=true;menu.hidden=true;select([]);return;}
  const mod=e.ctrlKey||e.metaKey,key=e.key.toLowerCase();
  if(mod&&key==='s'){e.preventDefault();saveNow();return;}
  if(e.target.closest('#timeline')){
    if(mod&&['z','y'].includes(key)&&!e.target.closest('textarea,input,select,[contenteditable]')){
      e.preventDefault();
      traverse(key==='y'||e.shiftKey?'redo':'undo');
    }
    return;
  }
  if(mod&&key==='enter'){
    e.preventDefault();
    if(e.shiftKey)guarded(()=>reviewSelection(selected))();
    else run(genFor());
    return;
  }
  if(e.target.closest('textarea,input,select,[contenteditable]'))return;
  if(mod&&e.shiftKey&&key==='v'&&canvasClipboard(e)){
    e.preventDefault();
    if(!e.repeat)pasteLocal();
    return;
  }
  if(mod&&['z','y','g','d','a'].includes(key)){
    e.preventDefault();
    if(key==='a')select(doc.nodes.map(n=>n.id));
    if(key==='d')duplicate();
    if(key==='g')makeGroup();
    if(key==='z'||key==='y')traverse(key==='y'||e.shiftKey?'redo':'undo');
    return;
  }
  if(mod)return;
  if(!e.altKey&&!e.isComposing&&!e.target.closest('#panel,#menu,#minimap,video,audio')){
    if(key==='l'&&e.shiftKey){
      e.preventDefault();
      if(!e.repeat)guarded(()=>arrange('flow',!selected.size))();
      return;
    }
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(selected.size&&delta){
      e.preventDefault();
      nudge(...delta.map(n=>n*(e.shiftKey?10:1)));
      return;
    }
  }
  if(key===' ')space=true;
  if(key==='delete'||key==='backspace'){e.preventDefault();removeSelection();}
  if(key==='f')focusView(e.shiftKey);
  if(key==='v')$('pointer').click();
  if(key==='h')$('hand').click();
  if(key==='a')createMenu(innerWidth/2,innerHeight/2,center());
});
window.addEventListener('keyup',e=>{if(e.key===' ')space=false;});
window.addEventListener('blur',()=>space=false);
let inventoryVersion=0,probeTimer;
async function inventory(attempt=0){
  const version=++inventoryVersion;
  clearTimeout(probeTimer);
  const response=await request('models');
  if(version!==inventoryVersion)return;
  ({models,gpu}=response);
  const counts=new Map();
  for(const m of models)counts.set(m.name,(counts.get(m.name)||0)+1);
  for(const m of models)if(counts.get(m.name)>1)m.label=m.name+' · '+m.id.slice(-8);
  editorOnly=response.editor_only===true;
  $('gpu').lastChild.nodeValue=gpu.name.replace('NVIDIA GeForce ','');
  if(attempt<10&&models.some(m=>m.checking)){
    probeTimer=setTimeout(async()=>{
      try{
        await inventory(attempt+1);
        if(version+1!==inventoryVersion||models.some(m=>m.checking))return;
        // Leave the prompt caret, playing videos and other cards intact.
        if(!locked&&doc){
          for(const n of doc.nodes)if(n.type==='gen'&&n.video){
            const wasH3=!!n.h3;
            modelChoices(n,data($(n.id),'model'));
            if(wasH3!==!!n.h3)replaceGenerator(n);
          }
          commit();
          refreshJobs();
        }
        updateManager();
      }catch(e){notify('设备检测中断，请重新扫描模型');}
    },Math.min(400*(attempt+1),2500));
  }
}
async function scan(){
  await inventory();
  change(()=>{
    for(const n of doc.nodes)if(n.type==='gen')initializeModel(n);
  });
  updateManager();
}
let deviceState,deviceTimer,deviceSerial=0;
function updateManager(){
  trialDialog?.updateModels?.(models);
  if(!manager||panelBox.hidden||!doc)return;
  const missing=doc.nodes.filter(n=>n.type==='gen'&&!eligible(n.video).some(m=>m.id===n.model))
    .map(n=>({id:n.id,video:!!n.video,name:n.modelName||''}));
  manager.update({models,gpu,editorOnly,editorHint,defaults:{...preferred},missing,inference:deviceState});
}
async function readDevice(settings){
  const owner=manager;
  if(!owner||panelBox.hidden||editorOnly)return;
  clearTimeout(deviceTimer);
  const ticket=++deviceSerial;
  const current=()=>manager===owner&&ticket===deviceSerial&&!panelBox.hidden&&!editorOnly;
  let delay=4000;
  try{
    const info=await request('inference',settings);
    if(!current())return;
    gpu=info.gpu;
    for(const model of models)model.loaded=info.loaded_ids.includes(model.id);
    deviceState=info;
    owner.updateInference(info);
    if(info.active||info.queued||info.releasing||info.release_in!=null)delay=1000;
    return info;
  }finally{
    if(current())deviceTimer=setTimeout(function poll(){
      if(!current())return;
      if(document.hidden)deviceTimer=setTimeout(poll,4000);
      else readDevice().catch(()=>{}); // Retry silently after the first visible failure.
    },delay);
  }
}
function assignModel(id,target){
  const model=models.find(m=>m.id===id&&m.ready);
  if(!model||editorOnly||locked)return;
  const video=model.capability==='video';
  if(target&&(target.type!=='gen'||!!target.video!==video))return;
  if(target&&(running.has(target.id)||doc.pending[target.id]||branchTask?.ids.includes(target.id)))
    return notify('请等待当前任务结束后再指定模型');
  change(()=>{
    if(!target){
      const c=center();
      target=newGen(...available(c.x,c.y),video);
    }
    activeGen=target.id;
    useModel(target,model);
  });
  return target;
}
function openDevice(){
  $('gpu').click();
}
$('gpu').onclick=()=>{
  if(!doc||locked)return;
  panel('模型与设备');
  manager=window.YukiiModels.create(section,{
    refresh:guarded(scan),
    async adapter(options){
      const result=await request('models/adapters',options);
      await scan();
      return result;
    },
    configure:readDevice,
    async startNow(id){
      await request('jobs/'+encodeURIComponent(id)+'/start-now',{});
      notify('本次视频任务已获准开始，后续任务仍按原设置检查显卡');
      await readDevice().catch(()=>{});
    },
    trial:showTrial,
    unload:guarded(async()=>{
      const reply=await request('unload',{});
      notify(reply.released?'模型已释放':'当前没有已加载的模型');
      await readDevice();
    }),
    setDefault(capability,id){
      if(!Object.hasOwn(preferred,capability))return;
      if(id&&!eligible(capability==='video').some(m=>m.id===id))return;
      preferred[capability]=id;
      try{localStorage.setItem('yukiiframe.default.'+capability,id);}
      catch{notify('浏览器存储不可用，默认模型仅在当前页面生效');}
      updateManager();
    },
    bind(nodeId,modelId){
      const target=node(nodeId);
      if(target&&assignModel(modelId,target)){
        updateManager();
        notify('已指定模型，原有版本保持不变');
      }
    },
    locate(id){if(node(id))locate(node(id));},
    select(id){
      const video=models.find(m=>m.id===id)?.capability==='video';
      let target=genFor();
      if(!target||!!target.video!==video)target=doc.nodes.find(n=>n.type==='gen'&&!!n.video===video);
      const changed=assignModel(id,target);
      if(changed)locate(changed);
    }
  });
  updateManager();
  guarded(readDevice)();
};
function orderedResults(targets){
  const ids=targets.map(n=>n.id);
  const order=G.sameSettings(ids,shotOrder?.original)?shotOrder.ids:ids;
  const live=new Map();
  for(const n of doc.nodes)if(n.type==='result'&&n.pinned==null){
    const gen=currentGen(n);
    if(gen?.versions.length&&!live.has(gen.id))live.set(gen.id,n.id);
  }
  // Never silently drop a shot or change a locked preview to build the cut.
  return order.every(id=>live.has(id))?order.map(id=>live.get(id)):[];
}
const modeName=n=>n.video?(n.h3&&!G.source(doc,n,'image')?'文生视频':'图生视频'):G.source(doc,n,'image')?'图生图':'文生图';
function describeStep(id){
  const n=node(id);
  if(!n)return {title:'节点已移除',detail:''};
  const number=String(doc.nodes.indexOf(n)+1).padStart(2,'0');
  const ref=G.media(doc,G.source(doc,n,'image'));
  const prompt=G.source(doc,n,'text')?.prompt.trim();
  const title=number+' · '+modeName(n);
  const detail=n.h3?(n.turbo?'H3 Turbo':'H3')+(n.end_image&&G.source(doc,n,'image')?' · 首尾帧':'')+(n.segments>1?' · '+n.segments+' 段':'')+' · '+n.video_size+' · '+timing(n)+' · '+(prompt??n.prompt):
    n.video?(n.video_size||'1024x576')+' · '+(n.segments||1)+' 段 · Seed '+n.seed:
    (prompt||'待填写提示词')+' · Seed '+n.seed;
  return {title,detail,thumbnail:(!n.video&&n.versions.at(-1)?.url)||ref?.url||undefined};
}
function validNumbers(n){
  return [...$(n.id).querySelectorAll('input[type=number]')].every(input=>input.value!==''&&input.validity.valid);
}
function prepareRun(ids,force){
  const errors=[],rows=[];
  try{
    const plan=G.planSelection(doc,ids.map(node),{force,isBusy:n=>!!doc.pending[n.id]||running.has(n.id)});
    for(const {node:n,run,target,reason} of plan){
      const id=n.id,video=!!n.video;
      rows.push({id,run,target,reason,video,units:video&&!n.h3?n.segments||1:1,
        segmentCount:video?n.segments||1:0});
      const issue=run&&n.h3&&h3Issue(n);
      if(!validNumbers(n))errors.push({id,message:'请检查推理步数和随机种子'});
      else if(issue)errors.push({id,message:issue});
      else if(run&&!eligible(video).some(m=>m.id===n.model))
        errors.push({id,message:editorOnly?editorHint:'请先为此节点选择可用模型'});
    }
  }catch(error){
    errors.push({id:error.nodeId||ids[0],message:error.message});
  }
  return {rows,errors};
}
function reviewSelection(selectionIds){
  if(locked||branchTask)return notify('已有任务正在连续运行');
  const targets=G.selectionTargets(doc,selectionIds).map(n=>n.id);
  if(!targets.length)return notify('请先选择生成器或跟随最新版的结果节点');
  const outputs=[...selectionIds].filter(id=>node(id)?.type==='result'&&node(id).pinned==null&&currentGen(node(id)));
  const owner=doc;
  let preview;
  runPlan=openRunPlan({targets,describe:describeStep,
    plan(ids,force){return preview=prepareRun(ids,force);},
    locate(id){if(doc===owner&&node(id))locate(node(id));},
    background:guarded((ids,force)=>{
      if(doc!==owner||locked||branchTask||!timeline.captionsReady(true))return;
      return submitBackground(owner,ids,force,preview);
    }),
    start:guarded((ids,force)=>{
      if(doc!==owner||locked||branchTask)return;
      const plan=prepareRun(ids,force);
      if(!G.sameSettings(plan,preview))return notify('执行计划有变化，请重新检查选区');
      return executePlan(plan,{outputs,original:targets,ids:[...ids]});
    })
  });
}
async function submitBackground(owner,targets,force,preview){
  const ids=preview.rows.map(row=>row.id);
  const before=observePlan(ids,[]);
  await ws.flush();
  if(owner!==doc||locked||branchTask)return;
  const plan=prepareRun(targets,force);
  if(!G.sameSettings(plan,preview)||!G.sameSettings(before,observePlan(ids,[])))
    return notify('执行计划有变化，请重新检查选区');
  return queuePlan(ws.project,targets,plan.rows.filter(row=>row.run).map(row=>row.id));
}

// Both selection runs and independent model trials submit immutable project
// revisions. A lost receipt must not generate a second copy of the same run.
async function queuePlan({id:project_id,version},targets,steps){
  const id=crypto.randomUUID().replaceAll('-','');
  const body={id,project_id,version,targets,steps};
  let run;
  try{run=await request('runs',body);}
  catch(error){
    if(error.status&&error.status<500)throw error;
    // Recover a lost receipt without submitting a second generation.
    try{run=await request('runs/'+id);}
    catch{background.refresh();throw Error('未收到后台任务回执，请先查看「后台任务」');}
  }
  background.submitted(run);
  return run;
}

function showTrial(){
  if(locked||editorOnly||document.querySelector('dialog[open]'))return;
  if(trialPosting)throw Error('正在提交试跑，请稍后查看后台任务');
  function allowSwitch(){
    if(locked||branchTask||imports.busy()||!timeline.captionsReady(true))
      throw Error('请先完成当前编辑、素材导入或分支任务。试跑结果仍可在后台任务中收取。');
  }
  trialDialog=openTrial({
    models,preferred:{...preferred},device:gpu,refresh:background.refresh,
    onClose(){trialDialog=null;},
    async submit(options){
      if(trialPosting||locked||editorOnly)throw Error('当前无法提交，请稍后再试');
      const image=eligible(false).find(m=>m.id===options.image?.id);
      const video=eligible(true).find(m=>m.id===options.video?.id);
      const {title,document,targets,steps}=trialGraph({...options,image,video});
      trialPosting=true;
      try{
        // Only create a new project after explicit submission. Avoid activating
        // it or writing to the current tab's draft while the trial is running.
        const project=await request('projects',{title,document});
        try{return await queuePlan(project,targets,steps);}
        catch(error){throw Error(error.message+'。试跑画布已保存在「项目」中。');}
      }finally{trialPosting=false;}
    },
    async collect(run){
      allowSwitch();
      await collectBackground(run);
      background.refresh();
    },
    async openProject(id){
      allowSwitch();
      if(ws.project.id!==id)await switchProject(id);
      return ws.project.id===id;
    }
  });
}
async function collectBackground(summary){
  const pid=summary.project_id;
  if(locked||!timeline.captionsReady(true))throw Error('请先完成当前编辑');
  if(ws.project.id!==pid)await switchProject(pid);
  const run=await request('runs/'+encodeURIComponent(summary.id));
  if(run.collected)return;
  if(locked||ws.project.id!==pid||run.project_id!==pid||!['done','failed','cancelled'].includes(run.status))
    throw Error('任务或项目有变化，请刷新后再收取');
  if(branchTask||run.steps.some(s=>doc.pending[s.id]||running.has(s.id)))
    throw Error('相关生成器仍在运行，请稍后收取');
  // Import results into the latest document, never replace it with the frozen
  // graph. Removed generators contribute to the asset library only.
  const owner=doc;
  change(()=>{
    for(const step of run.steps){
      if(!step.results.length)continue;
      const n=node(step.id);
      const gen=n?.type==='gen'&&!!n.video===step.video?n:null;
      for(const {job,params} of step.results)G.record(doc,gen||{versions:[]},job,params,false,step.sourceCut);
      if(gen&&!doc.edges.some(e=>e.from===gen.id&&e.port==='result'))newResult(gen);
    }
  });
  const unfinished=new Set(run.steps.filter(s=>!s.results.length).map(s=>s.id));
  shotOrder=null;
  const results=orderedResults(run.targets.filter(id=>!unfinished.has(id)).map(node).filter(n=>n?.type==='gen'));
  if(results.length)select(results);
  await ws.flush();
  if(doc!==owner||ws.project.id!==pid)throw Error('当前编辑已保存到其他项目，请回原项目收取');
  await request('runs/'+run.id+'/collect',{});
  notify('后台版本已保存至原项目，可一次撤销');
}
function runBranch(target){
  if(editorOnly)return notify(editorHint);
  if(locked||branchTask)return notify('已有分支正在运行');
  return executePlan(prepareRun([target.id],true));
}

// Record settings and wiring separately from positions, selection and labels.
// A live result can change URL only when its tracked provider finishes.
function observePlan(ids,outputs){
  const generators=ids.map(id=>{
    const n=node(id),ref=G.source(doc,n,'image'),params=G.settings(doc,n);
    const provider=G.source(doc,ref,'result')?.id;
    if(provider&&ref.pinned==null)delete params.url;
    const latest=n.versions.at(-1);
    return {id,text:G.source(doc,n,'text')?.id,image:ref?.id,locked:ref?.pinned,provider,
      params,valid:validNumbers(n),take:latest?.id,url:latest?.url};
  });
  const previews=outputs.map(id=>({id,provider:currentGen(node(id))?.id,locked:node(id)?.pinned}));
  return {generators,previews};
}
async function executePlan({rows,errors},selectionPlan){
  if(errors.length){
    const {id,message}=errors[0];
    if(node(id))locate(node(id));
    return notify(message);
  }
  const steps=rows.filter(row=>row.run);
  if(!steps.length)return notify('已有结果均可复用');
  const ids=rows.map(row=>row.id),outputs=selectionPlan?.outputs||[];
  const expected=observePlan(ids,outputs);
  const label=selectionPlan?'选区':'分支';
  function unchanged(){
    try{return G.sameSettings(expected,observePlan(ids,outputs));}catch{return false;}
  }
  const changed=label+'已停止，输入或连线有变更，已保留完成的版本';
  const task=branchTask={ids,current:null,stopped:false,label,unchanged,changed};
  const status=$('branchProgress'),stop=status.querySelector('button');
  status.hidden=false;
  stop.disabled=false;
  stop.textContent='停止'+label;
  refreshJobs();
  try{
    for(const [index,{id}] of steps.entries()){
      if(task!==branchTask||task.stopped)return;
      const n=node(id);
      task.current=id;
      status.querySelector('span').textContent=label+' '+(index+1)+' / '+steps.length+'　'+modeName(n);
      const result=await run(n,task);
      if(task!==branchTask||task.stopped||!result)return;
      // Persist each completed generator even if later work is cancelled.
      await ws.flush();
      if(task!==branchTask||task.stopped)return;
      const latest=node(id)?.versions.at(-1);
      if(latest?.id!==result)return notify(changed);
      Object.assign(expected.generators.find(item=>item.id===id),{take:result,url:latest.url});
      if(!unchanged())return notify(changed);
    }
    if(selectionPlan){
      shotOrder=selectionPlan;
      // For a whole group, keep the same members and use the reviewed order
      // for its cut badges as well as the explicit “选择结果” shortcut.
      const results=orderedResults(G.selectionTargets(doc,selected));
      if(results.length&&results.every(id=>selected.has(id))&&canvasMedia(selected).length===results.length)
        selected=new Set([...results,...selected]);
    }
    const reused=rows.length-steps.length;
    notify(label+'已完成 · 生成 '+steps.reduce((sum,row)=>sum+row.units,0)+' 个版本'+
      (selectionPlan&&reused?' · 复用 '+reused+' 个节点':''));
  }finally{
    if(task===branchTask){
      branchTask=null;status.hidden=true;updateSelection();refreshJobs();
    }
  }
}
$('branchProgress').querySelector('button').onclick=guarded(async e=>{
  const task=branchTask;
  if(!task||task.stopped)return;
  task.stopped=true;
  e.currentTarget.disabled=true;
  const current=doc.pending[task.current];
  if(current?.batch)await cancelBatch(task.current,current);
  else if(current?.id)await cancelJob(current.id);
  else notify(task.label+'已停止');
});
// A partial receipt can omit a middle take. Match slots by their original
// submission index, never by their new array positions after recovery.
function motionParams(task,job){
  const {axis,values}=task.motion;
  const index=job.submission_index;
  if(!Number.isInteger(index)||index<0||index>=task.count||job.submission_id!==task.submissionId||
     job.mode!=='img2vid'||!['motion_bucket_id','noise_aug_strength','seed'].includes(axis)||
     values[index]!==job[axis]||job.model_id!==task.params.model_id||
     job.seed!==(axis==='seed'?values[index]:task.params.seed)||job.segments>1)
    throw Error('运动试拍回执与原参数不符，请检查生成历史');
  const params={...task.params,[axis]:values[index]};
  if(axis!=='seed'&&G.videoOptions()[axis]===params[axis])delete params[axis];
  return params;
}
function attachJobs(task,jobs,recovered=false){
  const count=task.count;
  const sequence=!task.params?.h3&&task.params?.segments>1;
  if(!Array.isArray(jobs)||!jobs.length||jobs.length>count||(!recovered&&jobs.length!==count)||
      jobs.some(job=>!job?.id)||new Set(jobs.map(job=>job.id)).size!==jobs.length)
    throw Error('任务编号不完整，请到生成历史确认');
  if(task.motion){
    for(const job of jobs)motionParams(task,job);
    if(new Set(jobs.map(j=>j.submission_index)).size!==jobs.length)throw Error('试拍顺序重复，请检查生成历史');
    jobs=[...jobs].sort((a,b)=>a.submission_index-b.submission_index);
  }
  task.id=jobs[0].id;
  if(!recovered)rememberPrompt(task.params);
  if(count>1){
    task.batch={ids:jobs.map(j=>j.id),index:0,done:0,cancelled:0};
    if(jobs.length<count)task.batch.error='有 '+(count-jobs.length)+(sequence?' 段':task.motion?' 条':' 张')+'未能恢复';
  }
}
function h3Issue(n){
  const prompt=G.source(doc,n,'text')?.prompt??n.prompt;
  if(!prompt?.trim())return '请填写 H3 镜头与声音提示词';
  if(/[<>\0]/.test(prompt))return 'H3 仅支持纯文本提示词，请移除标签与尖括号';
  if(n.turbo&&!models.find(m=>m.id===n.model)?.turbo_available)return '请关闭 Turbo LoRA 或补齐权重后重新扫描';
}
async function run(n,task=null,count=1,motion=null){
  if(locked||!n||node(n.id)!==n||running.has(n.id)||(!task&&branchTask?.ids.includes(n.id)))return;
  const owner=doc;
  if(doc.pending[n.id])return watch(n.id,doc.pending[n.id],owner);
  if(editorOnly)return notify(editorHint);
  const issue=n.h3&&h3Issue(n);
  if(issue)return notify(issue);
  const params=G.settings(doc,n);
  if(motion)delete params.segments;
  const {url,segments,...payload}=params;
  if(n.h3&&segments>1)payload.segments=segments;
  if(n.video&&!n.h3&&!motion)count=segments||1;
  if(!n.video&&!params.prompt)return notify('连接提示词节点并填写提示词');
  if(((n.video&&!n.h3)||url!==undefined)&&!url)return notify('请先把一张图片连到蓝色输入端口');
  if(G.media(doc,G.source(doc,n,'image'))?.kind==='video')return notify('此端口只接受静态图片');
  if(!eligible(n.video).some(m=>m.id===n.model))return notify('请选择可用模型');
  for(const input of $(n.id).querySelectorAll('input[type=number]')){
    input.required=true;
    if(!input.reportValidity())return;
  }
  if(!doc.edges.some(e=>e.from===n.id&&e.port==='result')){
    change(()=>newResult(n));fit();
  }
  activeGen=n.id;
  running.set(n.id,{label:'正在提交…'});
  refreshJobs();
  const submit=async()=>{
    // Resolve the same immutable reference as a background run, without a lossy browser round trip.
    if(url)payload.image=url;
    if(task?.stopped)return;
    if(task&&!task.unchanged())throw Error(task.changed);
    if(doc!==owner||!node(n.id))throw Error('生成节点已被移除');
    // Persist a lookup key before sending any generation request. A lost receipt
    // or a tab reload must lead to a status query, never an automatic resubmit.
    payload.submission_id=crypto.randomUUID().replaceAll('-','');
    const pending=doc.pending[n.id]={submissionId:payload.submission_id,params,count};
    if(n.video)pending.sourceCut=G.continuationCut(G.source(doc,n,'image')?.frameSource);
    if(motion)pending.motion=motion;
    ws.changed();
    let sent=false;
    try{
      await ws.flush();
      if(!node(n.id)||task?.stopped)throw Error('已停止提交');
      if(task&&!task.unchanged())throw Error(task.changed);
      sent=true;
      const endpoint=motion?'jobs/motion':n.video?'jobs/sequence':'jobs/batch';
      const jobs=count===1?[await request('jobs',payload)]:
        (await request(endpoint,{...payload,count,...motion})).jobs;
      attachJobs(pending,jobs);
    }catch(e){
      if(!sent||(e.status>=400&&e.status<500&&e.status!==409)){
        delete doc.pending[n.id];
        ws.changed();
        throw e;
      }
      notify('未收到完整回执，正在查找已提交的任务');
    }
    ws.changed();
  };
  const submission=submit();
  submitting.add(submission);
  try{
    await submission;
    if(doc===owner&&doc.pending[n.id]){
      const pending=doc.pending[n.id];
      if(task?.stopped&&pending.id){
        if(pending.batch)await cancelBatch(n.id,pending);
        else cancelJob(pending.id).catch(e=>notify(e.message));
      }
      const monitoring=watch(n.id,pending,owner,task);
      if(!motion)return monitoring;
      // Dismiss the setup dialog after acceptance, leaving the canvas live.
      monitoring.catch(error=>notify(error.message));
      return;
    }
    if(doc===owner){running.delete(n.id);refreshJobs();}
  }catch(e){
    if(doc===owner){
      running.delete(n.id);refreshJobs();
      if(motion)throw e;
      notify(e.message);
    }
  }finally{submitting.delete(submission);}
}
async function cancelJob(id){
  const owner=doc;
  const result=await request('jobs/'+encodeURIComponent(id)+'/cancel',{});
  if(doc!==owner)return;
  const pending=Object.entries(doc.pending).find(([,task])=>task.id===id);
  if(pending&&running.has(pending[0])){
    Object.assign(running.get(pending[0]),{cancelling:true,label:'正在取消…'});
    refreshJobs();
  }
  notify(result.status==='cancelled'?'任务已取消':'已请求取消，将在当前步骤结束后停止');
}
async function cancelBatch(id,task){
  const current=running.get(id);
  if(!current)return;
  Object.assign(current,{cancelling:true,label:'正在取消…'});
  refreshJobs();
  try{
    await request('jobs/submissions/'+encodeURIComponent(task.submissionId)+'/cancel',{});
  }catch(e){
    if(doc.pending[id]===task&&running.has(id)){
      running.get(id).cancelling=false;
      refreshJobs();
      notify('未确认取消，请检查生成历史');
    }
  }
}
function finishTake(id,task,job){
  const gen=node(id),batch=task.batch;
  const sequence=!task.params?.h3&&task.params?.segments>1;
  const done=job.status==='done';
  let params;
  if(done)params=task.motion?motionParams(task,job):batch?{...task.params,seed:job.seed}:task.params;
  const more=batch&&++batch.index<batch.ids.length;
  if(more){
    task.id=batch.ids[batch.index];
    running.set(id,{label:(sequence?'续拍 ':'试拍 ')+(batch.index+1)+' / '+task.count,progress:batch.index/task.count});
  }else{
    running.delete(id);
    delete doc.pending[id];
  }
  if(batch){
    if(done)batch.done++;
    else if(job.status==='cancelled')batch.cancelled++;
    else batch.error=job.error||'请查看生成历史';
  }
  if(done&&!gen){
    // Mirror background collection. Removing a generator must not strand a
    // completed file, or silently re-create the deleted canvas nodes.
    G.record(doc,{versions:[]},job,params,!!task.motion,task.sourceCut);
    commit();
    refreshJobs();
    if(!batch)notify('生成节点已删除，结果已保存到项目素材');
  }else if(done){
    const pinned=gen.versions.length&&doc.nodes.some(n=>n.type==='result'&&n.pinned&&currentGen(n)===gen);
    if(pinned&&!batch)notify('新版本已生成，锁定的预览保持原样');
    // Follow the last successful seed only while the original inputs are untouched.
    if(batch&&!sequence&&!task.motion){
      const field=data($(gen.id),'seed');
      const expected={...task.params,seed:batch.lastSeed??task.params.seed};
      if(field===document.activeElement||!G.sameSettings(expected,G.settings(doc,gen)))batch.edited=true;
      if(!batch.edited){
        gen.seed=job.seed;
        field.value=gen.seed;
      }
      batch.lastSeed=job.seed;
    }
    G.record(doc,gen,job,params,!!task.motion,task.sourceCut);
    commit();
    redraw(gen);
  }else{
    refreshJobs();
    if(!batch){
      const message=job.status==='cancelled'?'任务已取消':job.error||'任务已保存在生成历史';
      notify(message+(job.h3_completed?' · 已保存 '+job.h3_completed+' 段，保持设置再次生成可续推':''));
    }
  }
  if(batch&&!more){
    const unit=sequence?' 段':task.motion?' 条':' 张';
    const summary=[(sequence?'连续生成完成 ':'试拍完成 ')+batch.done+' / '+task.count+unit];
    if(batch.cancelled)summary.push('已取消 '+batch.cancelled+unit);
    if(batch.error)summary.push(batch.error);
    if(gen&&batch.done&&doc.nodes.some(n=>n.type==='result'&&n.pinned&&currentGen(n)===gen))
      summary.push('预览仍锁定，可点「选片」查看');
    else if(!gen&&batch.done)summary.push('生成节点已删除，结果已保存到项目素材');
    else if(task.motion&&batch.done>1)summary.push('点「选片」对比运动');
    notify(summary.join(' · '));
  }
  save();
  return more;
}
async function watch(id,task,owner,branch=null){
  let retry=0;
  running.set(id,{label:'读取进度…'});
  refreshJobs();
  while(doc===owner&&doc.pending[id]===task){
    try{
      if(!task.id){
        const receipt=await request('jobs/submissions/'+encodeURIComponent(task.submissionId));
        while(locked&&doc===owner)await new Promise(resolve=>setTimeout(resolve,60));
        if(doc!==owner||doc.pending[id]!==task)return;
        attachJobs(task,receipt.jobs,true);
        ws.changed();
        if(branch?.stopped){
          if(task.batch)await cancelBatch(id,task);
          else cancelJob(task.id).catch(e=>notify(e.message));
        }
        retry=0;
      }
      const job=await request('jobs/'+encodeURIComponent(task.id)).catch(e=>{
        if(e.status===404)return {status:'error',error:'任务已中断，请重新提交'};
        throw e;
      });
      while(locked&&doc===owner)await new Promise(resolve=>setTimeout(resolve,60));
      if(doc!==owner||doc.pending[id]!==task)return;
      if(job.status==='done'||job.status==='error'||job.status==='cancelled'){
        if(finishTake(id,task,job)){retry=0;continue;}
        guarded(readDevice)();
        const complete=task.params?.h3||!(task.params?.segments>1)||job.segments===task.count;
        return complete&&job.status==='done'&&node(id)?job.id:undefined;
      }
      retry=0;
      const {batch}=task;
      const state=job.status==='queued'?'等待调度':job.activity?.stage==='waiting_gpu'?'等待显卡':
        job.progress<=.01?'加载本地模型…':'生成中 '+Math.round(job.progress*100)+'%';
      const label=batch?(task.params?.segments>1?'续拍 ':'试拍 ')+(batch.index+1)+' / '+task.count+' · '+state:state;
      const progress=batch?(batch.index+job.progress)/task.count:job.progress;
      const cancelling=job.cancel_requested||running.get(id)?.cancelling;
      running.set(id,{label:cancelling?'正在取消…':label,cancelling,progress,activity:job.activity,
        h3:job.h3,segments:job.segments,h3_completed:job.h3_completed,h3_resumed:job.h3_resumed});refreshJobs();
    }catch(e){
      if(doc!==owner)return;
      if(++retry>4){
        running.delete(id);
        if(!task.id&&e.status===404){
          delete doc.pending[id];
          ws.changed();
          notify('未查到此次提交，请检查生成历史后再试');
        }else notify('连接中断，点击「恢复进度」可继续跟踪此任务');
        refreshJobs();
        return;
      }
    }
    await new Promise(resolve=>setTimeout(resolve,620));
  }
}

function putAsset(asset,navigate=true){
  const existing=doc.nodes.find(n=>n.asset?.url===asset.url);
  if(existing&&navigate){locate(existing);return existing;}
  const b=doc.nodes.length?box(doc.nodes):{left:0,bottom:-45};
  let n;
  change(()=>{
    G.remember(doc,asset);
    n=G.addNode(doc,'asset',b.left,b.bottom+45,{asset});
    selected=new Set([n.id]);
  });
  panelBox.hidden=true;
  fit();
  return n;
}
function historyAsset(job){
  const label=job.segments>1?' · '+job.segments+' 段':'';
  return {id:job.id,url:job.video_url||job.image_url,name:'Seed '+job.seed+' · '+job.id.slice(0,6)+label,kind:job.video_url?'video':'image'};
}
async function restore(job){
  const video=job.mode==='img2vid'||job.mode==='txt2vid';
  let input,tail;
  const owner=doc;
  if(job.input_url){
    const res=await fetch(job.input_url);
    if(!res.ok)throw Error('无法恢复原输入图');
    input=await request('assets',new File([await res.blob()],'原图 '+job.id.slice(0,6)+'.png',{type:'image/png'}));
  }
  if(job.h3&&job.end_image&&!owner.assets.some(a=>a.url===job.end_image)){
    const url=G.videoOptions(job).end_image;
    const response=await fetch(url);
    if(!response.ok)throw Error('无法恢复尾帧，请检查原始素材');
    const blob=await response.blob();
    tail=await request('assets',new File([blob],'尾帧 '+job.id.slice(0,6),{type:blob.type}));
    job={...job,end_image:tail.url};
  }
  if(doc!==owner)return;
  const b=doc.nodes.length?box(doc.nodes):{left:0,bottom:-72};
  const x=b.left,y=b.bottom+86;
  change(()=>{
    const gen=G.addNode(doc,'gen',x+365,y,{video});
    Object.assign(gen,{model:job.model_id,steps:job.steps,size:job.width+'x'+job.height,seed:job.seed,strength:job.strength??.65});
    rememberModel(gen,models.find(m=>m.id===gen.model),job.model_name);
    if(video)Object.assign(gen,G.videoOptions(job));
    if(!video&&input&&job.extra_images)gen.extra_images=[...job.extra_images];
    if(!video&&input&&job.edit_mask)gen.edit_mask=job.edit_mask;
    if(tail)G.remember(doc,tail);
    if(!video)G.connect(doc,G.addNode(doc,'text',x,y,{prompt:job.prompt}),gen);
    if(input){
      G.remember(doc,input);
      G.connect(doc,G.addNode(doc,'asset',x,y+(video?0:312),{asset:input}),gen);
    }
    newResult(gen);
    if(job.status==='done')G.record(doc,gen,job,G.settings(doc,gen));
    activeGen=gen.id;
    selected=new Set([gen.id]);
  });
  panelBox.hidden=true;fit();
}
$('history').onclick=guarded(async()=>{
  panel('生成历史');
  button(section,'本项目成片记录 · '+doc.exports.length,showExports,'export-history');
  monitorExports(el(section,'small','',null,'note'));
  const note=el(section,'small','本机最近 100 项 · 复用会创建独立分支',null,'note');
  const {jobs}=await request('jobs');
  if(!note.isConnected)return;
  if(!jobs.length)item('还没有任务','完成的图片与视频会显示在这里。');
  for(const j of jobs){
    const mode={txt2img:'文生图',img2img:'图生图',img2vid:'图生视频',txt2vid:'文生视频'}[j.mode];
    const asset=j.status==='done'?historyAsset(j):null;
    const waiting=j.activity?.stage==='waiting_gpu';
    const part=j.h3&&j.segments>1?' · 接续 '+j.segments+' 段':j.segment_count?' · 累计 '+j.segments+' / '+j.segment_count+' 段':'';
    const peak=j.gpu_peak_mb?' · 整卡峰值 '+(j.gpu_peak_mb/1024).toFixed(1)+' GiB':'';
    const resume=j.h3_completed&&['error','cancelled'].includes(j.status)?
      '\n已保存 '+j.h3_completed+' 段 · 用相同设置重新生成可续推':j.h3_resumed?' · 已恢复 '+j.h3_resumed+' 段':'';
    const box=item(j.prompt||j.model_name,mode+part+peak+(j.mode==='img2vid'||j.mode==='txt2vid'?' · '+timing(j)+' · '+(j.mode==='txt2vid'?j.video_size:videoFramingLabel(j)):'')+' · Seed '+j.seed+' · '+
      ({queued:'排队中',running:j.cancel_requested?'正在取消':waiting?'等待显卡':'生成中',cancelled:'已取消',done:'已完成',error:'失败'})[j.status]+(j.error?'\n'+j.error:'')+resume,asset);
    box.dataset.job=j.id;
    const actions=row(box);
    if(['queued','running'].includes(j.status)&&!j.cancel_requested){
      if(waiting)button(actions,'模型与设备',openDevice);
      const stop=button(actions,j.segment_count?'取消剩余续拍':'取消任务',guarded(async()=>{
        await cancelJob(j.id);
        stop.disabled=true;
        stop.textContent='已请求取消';
      }));
    }
    if(asset){
      button(actions,'固定到画布',()=>putAsset(asset));
      button(actions,'加入时间线',()=>toCut(asset));
      if(asset.kind==='video')button(actions,'挑片段',()=>selectRanges(asset),'history-selects');
    }
    if(asset||(['error','cancelled'].includes(j.status)&&['txt2img','txt2vid'].includes(j.mode)))button(actions,'复用参数',guarded(()=>restore(j)));
  }
});
$('assets').onclick=()=>showLibrary();
function showCast(initial,where){
  if(locked||drag||!doc)return;
  leaveShot();
  timeline.pause();
  for(const player of document.querySelectorAll('audio,video'))player.pause();
  const owner=doc;
  const multiModel=()=>{
    const choices=eligible(false).filter(m=>m.kind==='P-H3');
    return choices.find(m=>m.id===preferred.image)||choices[0];
  };
  openCast({initial,assets:doc.assets.slice().reverse(),multi:!!multiModel(),use(asset,branch,prompt,extras){
    if(locked||doc!==owner)throw Error('项目已变化，请重新打开参考库');
    const images=[asset,...extras],model=branch&&extras.length&&multiModel();
    if(branch&&extras.length&&!model)throw Error('P-H3 Image 状态已变化，请重新打开参考库');
    if(new Set([...doc.assets,...images].map(a=>a.url)).size>2048||
       doc.nodes.length+(branch?4:images.length)>4096||((branch||extras.length)&&doc.groups.length>=2048)||
       (branch&&doc.edges.length>8189))
      throw Error('画布或素材库已满，请精简项目后再试');
    const b=doc.nodes.length?box(doc.nodes):{left:0,bottom:-95};
    const x=where?.x??b.left,y=where?.y??b.bottom+95;
    change(()=>{
      for(const a of images)G.remember(doc,a);
      const [left,top]=available(x,y,branch?1110:extras.length?695:315,
        branch?735:Math.ceil(images.length/2)*450);
      const image=G.addNode(doc,'asset',left,top,{asset});
      const ids=new Set([image.id]);
      if(branch){
        const text=G.addNode(doc,'text',left,top+400,{prompt});
        const gen=newGen(left+390,top);
        G.connect(doc,image,gen);
        G.connect(doc,text,gen);
        if(model){
          useModel(gen,model);
          gen.extra_images=extras.map(a=>a.url);
        }
        const result=newResult(gen);
        for(const n of [text,gen,result])ids.add(n.id);
        activeGen=gen.id;
      }else for(let i=1;i<images.length;i++)
        ids.add(G.addNode(doc,'asset',left+(i%2)*370,top+Math.floor(i/2)*450,{asset:images[i]}).id);
      if(ids.size>1)G.group(doc,ids,asset.name);
      selected=ids;
    });
    panelBox.hidden=true;
    fit();
    notify(model?'已创建 P-H3 多图分支，主图为图 1，可在生成节点调整次序':
      branch?'已创建独立参考分支，可编辑提示词后运行':'已放到画布');
  }});
}
function checkMedia(deep=false){
  if(locked||mediaCheck||document.querySelector('dialog[open]')||!timeline.captionsReady(true))return;
  const owner=doc;
  timeline.pause();
  for(const player of document.querySelectorAll('audio,video'))player.pause();
  mediaCheck=openMediaCheck({doc,deep:deep===true,...mediaRequests(ws,()=>owner===doc&&!locked),
    locate(id){
      if(owner===doc&&node(id))locate(node(id));
    },
    refreshed(urls){
      if(owner!==doc||locked)return;
      for(const item of $('nodes').querySelectorAll('img,video,audio')){
        if(!urls.has(item.getAttribute('src')))continue;
        if(item.tagName==='IMG')item.src=item.getAttribute('src');
        else item.load();
      }
      refreshLibrary?.();
      timeline.refreshFiles(urls);
    },
    close(){mediaCheck=null;}
  });
}
function showVault(where){
  if(locked||drag||!doc)return;
  leaveShot();
  timeline.pause();
  for(const player of document.querySelectorAll('audio,video'))player.pause();
  const owner=doc;
  openVault({cast:showCast,current:()=>new Set(JSON.stringify(owner).match(/\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}\.(?:mp4|png))/g)||[]),
    insert(items){
      if(locked||doc!==owner)throw Error('项目已变化，请重新打开素材中心');
      if(doc.nodes.length+items.length>4096||new Set([...doc.assets,...items].map(a=>a.url)).size>2048)
        throw Error('画布或项目素材库已满，请减少选择');
      placeFiles(items,where);
    }});
}
function showLibrary(overlayMode=false,cutaway=false,target){
  if(overlayMode&&!doc.timeline?.clips?.length)return notify('请先将图片或视频加入主画面轨道');
  const place=(asset,n)=>toCutaway(asset,n,target);
  const putOverlay=(asset,n)=>toOverlay(asset,n,overlayMode?target:null);
  panel(cutaway?'替换镜头 · 保留原片声音':overlayMode&&target?'加入 V'+(target.i+2)+' · 从播放头开始':
    overlayMode?'添加画中画 · 视频默认静音':'项目素材');
  refreshLibrary=openLibrary({section,doc,putAsset,toCut,selectRanges,addMany,locate,media:G.media,preview,notify,overlayMode,checkMedia,
    reviewUsage:asset=>timeline.reviewUsage(asset),cast:showCast,vault:showVault,
    addOverlay:cutaway?null:putOverlay,
    addCutaway:cutaway||(!overlayMode&&doc.timeline?.clips?.length)?place:null,
    openImport:overlayMode?()=>importLayer(cutaway?place:putOverlay):()=>{$('file').click();panelBox.hidden=true;},
    commit:()=>{
      commit();
      for(const n of doc.nodes)if(n.type==='asset'){
        const title=$(n.id).querySelector('h2 strong');
        title.textContent=title.title=assetName(n.asset);
      }
    }
  });
}
function importFiles(files,p,target,assemble=false){
  const owner=doc;
  if(locked||target&&node(target.id)!==target)return;
  const subtitles=files.filter(file=>/\.srt$/i.test(file.name));
  if(subtitles.length){
    if(target||subtitles.length!==1)return notify('一次只能附带一个 SRT 字幕文件，请将多份字幕单独导入');
    if(files.length===1)return timeline.importSrt(subtitles[0]);
    if(!timeline.captionsReady())return;
    files=files.filter(file=>file!==subtitles[0]);
    assemble=true;
  }
  const inputEdge=()=>doc.edges.find(e=>e.to===target.id&&e.port==='image')?.id;
  const previous=target&&inputEdge();
  imports.add(files,(list,cues)=>{
    if(owner!==doc||locked)return notify('项目已切换，本批素材未加入画布');
    // Undo recreates nodes. A stable port can still receive this upload,
    // but a newer manual connection or disconnection takes precedence.
    const current=target&&inputEdge()===previous?node(target.id):null;
    placeFiles(list,p,current,assemble,cues);
    if(target&&!current)notify('图片已放到画布，目标端口已更改，未自动连接');
  },subtitles[0]);
}
function placeFiles(list,p,target,assemble,cues){
  if(target&&list[0].kind!=='image')return notify('图片端口仅接受图片');
  const b=doc.nodes.length?box(doc.nodes):{left:0,bottom:-44};
  change(()=>{
    selected.clear();
    list.forEach((asset,i)=>{
      G.remember(doc,asset);
      const x=p?p.x-140:b.left,y=p?p.y-80:b.bottom+44;
      const n=G.addNode(doc,'asset',...available(x+(i%3)*350,y+Math.floor(i/3)*365),{asset});
      if(target)G.connect(doc,n,target,'image');
      selected.add(n.id);
    });
  });
  panelBox.hidden=true;
  fit();
  if(assemble)return roughcut(canvasMedia(selected),null,cues);
  notify(target?'图片已导入并连接':'已导入 '+list.length+' 个素材');
}
$('import').onclick=()=>$('file').click();
$('file').onchange=e=>{importFiles([...e.target.files]);e.target.value='';};
let importingBundle=false;
const dropReady=e=>!locked&&!document.querySelector('dialog[open]')&&
  e.target.closest?.('#canvas,#timeline')&&!e.target.closest('#minimap');
const hideDrop=()=>$('dropHint').hidden=true;
document.addEventListener('dragover',e=>{
  if(!e.dataTransfer?.types.includes('Files'))return;
  e.preventDefault();
  const ready=dropReady(e);
  e.dataTransfer.dropEffect=ready?'copy':'none';
  $('dropHint').textContent=$('timeline').contains(e.target)?'松开快速粗剪，可附带一份 SRT 字幕':'松开导入素材，可附带一份 SRT 字幕，项目包请单独导入';
  $('dropHint').hidden=!ready;
},true);
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)hideDrop();},true);
window.addEventListener('blur',hideDrop);
document.addEventListener('dragend',hideDrop,true);
document.addEventListener('drop',guarded(async e=>{
  hideDrop();
  if(!e.dataTransfer?.types.includes('Files'))return;
  e.preventDefault();
  if(!dropReady(e))return;
  const files=[...e.dataTransfer.files];
  if(!files.length)return;
  if(files.some(f=>/\.zip$/i.test(f.name))){
    if(files.length!==1)return notify('请单独拖入一个项目包');
    const file=files[0];
    if(!timeline.captionsReady())return;
    if(importingBundle)return notify('正在导入项目包，请稍候');
    const owner=doc;
    importingBundle=true;
    try{
      notify(await importBundle(file,notify,switchProject,()=>!locked&&owner===doc));
    }finally{importingBundle=false;}
    return;
  }
  importFiles(files,canvas.contains(e.target)?pos(e.clientX,e.clientY):null,null,$('timeline').contains(e.target));
}),true);
document.addEventListener('paste',e=>{
  if(locked||e.defaultPrevented||!e.clipboardData||document.querySelector('dialog[open]'))return;
  if(e.clipboardData.files.length){
    e.preventDefault();importFiles([...e.clipboardData.files]);return;
  }
  if(!canvasClipboard(e))return;
  const key=e.clipboardData.getData('text/plain');
  if(!isFragmentReference(key))return;
  e.preventDefault();
  guarded(()=>pasteNodes(key))();
});

async function boot(){
  timeline=window.createTimeline({
    host:$('timeline'),notify,positions,onVisibility:timelineVisibility,
    canEdit:()=>!locked,
    projectKey:()=>ws.project,
    beforeExport,
    onFrame:addFrame,
    initialVideoEdit:clips=>G.initialVideoEdit(doc,clips),
    pickOverlay:target=>showLibrary(true,false,target),
    pickCutaway:target=>showLibrary(true,true,target),
    usageAssets:kind=>usageAssets(doc,G.media,kind,n=>currentGen(n)?.versions),
    retainUsage({url,kind,id,name}){
      // An item sent directly from job history may only exist in the cut.
      if(doc.assets.some(a=>a.url===url)||doc.nodes.some(n=>G.media(doc,n)?.url===url))return;
      if(doc.assets.length>=2048)throw Error('项目素材已满，无法保留原件，请先另存精简的项目副本');
      return {url,kind,id,name};
    },
    conformSource(id){
      const result=node(id),asset=G.media(doc,result);
      if(result?.type==='result'&&result.pinned!=null&&asset?.id!==result.pinned)return null;
      return asset&&{...asset,name:assetName(asset)};
    },
    retainConform(previous){
      // A rewired result may be the last place an old take is referenced.
      const known=new Set(doc.assets.map(a=>a.url));
      for(const n of doc.nodes){
        if(n.type==='asset')known.add(n.asset.url);
        if(n.type==='gen')for(const v of n.versions)known.add(v.url);
      }
      const added=[];
      for(const item of previous){
        if(!item.url||known.has(item.url))continue;
        known.add(item.url);
        added.push({...item});
      }
      if(added.length&&doc.assets.length+added.length>2048)
        throw Error('项目素材已满，无法保留原版，请先另存精简的项目副本');
      return added;
    },
    revealUsage:()=>{panelBox.hidden=true;},
    reviewBoard:guarded(target=>reviewBoard([],target)),
    hasAlternative:clip=>doc.nodes.some(n=>n.type==='gen'&&n.versions.some(v=>
      (v.kind||'image')===clip.kind&&v.url!==clip.url)),
    resolve:id=>G.media(doc,node(id)),
    takes(id){
      const source=node(id);
      if(!source||!['result','gen'].includes(source.type))return [];
      return (currentGen(source)?.versions||[]).map(v=>({...v,name:assetName(v)}));
    },
    locate:id=>{const n=node(id);if(n)locate(n);else notify('来源节点已移除，剪辑仍可使用');},
    onExport:recordExport,
    compareExports:guarded(compareExports),
    change:(value,added)=>{
      if(locked)return;
      if(Array.isArray(added))for(const item of added)G.remember(doc,item);
      else if(added)G.remember(doc,added);
      doc.timeline=value;
      commit();cutCount();
      if(!panelBox.hidden)refreshLibrary?.();
    }
  });
  new ResizeObserver(resizeTimeline).observe($('timeline'));
  const query=new URLSearchParams(location.search);
  const id=query.get('project');
  const linkedId=/^[a-f0-9]{32}$/.test(id)?id:null;
  const [previous]=await Promise.all([ws.start(linkedId),inventory()]);
  let project=previous;
  if(linkedId&&!ws.linkMissing&&id!==previous.id){
    try{
      const linked=await request('projects/'+id);
      if(ws.recovered===previous){
        ws.activate(previous);
        await ws.flush();
      }
      project=linked;
    }catch(e){
      notify(e.status===404?'找不到链接指定的项目，已返回上次项目':e.message);
    }
  }
  const linked=!!linkedId&&project.id===linkedId;
  const roughcutLaunch=linked&&query.get('roughcut')==='1';
  const frame=linked&&!roughcutLaunch?window.YukiiPositionPlan.parse(query):null;
  const open=linked&&!roughcutLaunch&&query.get('timeline')==='1';
  openProject(project,{open,frame,roughcut:roughcutLaunch});
  if(open)fit(false);
  if(query.has('frame')){
    // Use a link once so it cannot keep resetting the playhead on reload.
    const url=new URL(location.href);
    url.searchParams.delete('frame');
    history.replaceState(null,'',url);
    if(linked&&!roughcutLaunch&&query.has('frame')&&frame===null)notify('无效的帧号，已忽略定位');
  }
  if(query.get('roughcut')==='1'){
    // This is an instruction for a single launch. A reload must not re-open
    // the dialog or silently append clips to the timeline.
    const url=new URL(location.href);
    url.searchParams.delete('roughcut');
    history.replaceState(null,'',url);
    if(linkedId&&project.id===linkedId){
      const ids=doc.nodes.filter(n=>n.type==='asset').map(n=>n.id);
      select(ids);
      roughcut(canvasMedia(ids));
    }
  }
  if(query.has('storyboard')){
    const url=new URL(location.href);
    url.searchParams.delete('storyboard');
    history.replaceState(null,'',url);
    // A missing target may fall back to an unrelated project. Never
    // collect that project's subtitles, or replay this action on refresh.
    if(linked&&!roughcutLaunch&&query.getAll('project').length===1&&
       query.getAll('storyboard').length===1&&query.get('storyboard')==='1'){
      if(doc.timeline?.captions?.length)storyboard(null,true);
      else notify('项目没有字幕，无法预填脚本分镜');
    }
  }
}
boot().catch(e=>{console.error(e);status('打开失败');notify(e.message);});
