import {addNode,createDocument,media as visibleMedia} from './graph.js';
import {planRestore} from './archive-restore.js';

const assetKeys=['id','kind','url','name','size_bytes'];
const videoKeys=['video_size','image_fit','image_crop','fps','motion_bucket_id','noise_aug_strength',
  'segments','h3','turbo','frames','end_image','end_image_crop'];
const genKeys=['model','modelName','video','size','steps','seed','strength','extra_images','edit_mask',...videoKeys];
const paramKeys=['model_id','prompt','url','width','height','steps','seed','strength','extra_images','edit_mask',...videoKeys];

function pick(value,keys){
  const result={};
  for(const key of keys)if(Object.hasOwn(value,key)){
    // Only the crop objects, reference list and tag list have validated inner shapes.
    const field=value[key];
    if(field!=null&&typeof field==='object'&&!['image_crop','end_image_crop','tags','extra_images'].includes(key))
      throw Error('复制的节点含有无效参数');
    result[key]=field;
  }
  return result;
}

// Keep only editing data. In particular a composite frame's original
// insertion point, live tasks and references to outside nodes stay behind.
function portable(node){
  const card=pick(node,['id','type','x','y','title','cardWidth']);
  if(node.type==='text')card.prompt=node.prompt;
  if(node.type==='result')card.pinned=node.pinned??null;
  if(node.type==='asset'){
    card.asset=pick(node.asset,assetKeys);
    if(node.frameSource)card.frameSource=node.frameSource;
  }
  if(node.type==='gen'){
    Object.assign(card,pick(node,genKeys));
    if(node.video&&node.h3)card.prompt=node.prompt;
    card.versions=node.versions.map(take=>{
      const version=pick(take,assetKeys);
      if(take.params)version.params=pick(take.params,paramKeys);
      if(node.video)version.sourceCut=take.sourceCut;
      return version;
    });
  }
  return card;
}

// Resolve media against the captured graph, so a later pin change, edit
// or completed job in the source project cannot change the clipboard.
function staticMedia(branch,selected){
  const doc=createDocument(true);
  const byId=new Map(branch.nodes.map(n=>[n.id,n]));
  const shelf=new Map(branch.assets.map(asset=>[asset.url,asset]));
  const seen=new Set();
  for(const id of selected){
    const node=byId.get(id);
    const item=node.type==='gen'?node.versions.at(-1):visibleMedia(branch,node);
    if(!item||seen.has(item.url))continue;
    seen.add(item.url);
    const asset={...shelf.get(item.url),id:item.id};
    if(item.name!=null)asset.name=item.name;
    const info=branch.assetInfo[item.url];
    if(info)doc.assetInfo[item.url]=structuredClone(info);
    const i=doc.assets.length;
    doc.assets.push(asset);
    addNode(doc,'asset',(i%3)*370,Math.floor(i/3)*400,{asset:{...asset}});
  }
  return doc.nodes.length?doc:null;
}

export function captureFragment(doc,ids){
  if(!Array.isArray(ids)||!ids.length)throw Error('请先选择要复制的画布节点');
  const branch=createDocument(true);
  // The shelf and the graph contain every source a branch can reference.
  // Timeline clips must not supply names or identifiers for historical inputs.
  const {patch,selected}=planRestore({...doc,timeline:null},branch,{mode:'branch',ids,remapSelection:true});
  Object.assign(branch,patch);
  branch.nodes=branch.nodes.map(portable);
  for(const [url,info] of Object.entries(branch.assetInfo))
    branch.assetInfo[url]=pick(info,['name','tags','favorite','rating']);
  const media=staticMedia(branch,selected);
  const counts={
    nodes:branch.nodes.length,edges:branch.edges.length,groups:branch.groups.length,
    assets:branch.assets.length,versions:branch.nodes.reduce((sum,n)=>sum+(n.versions?.length??0),0),
    selected:selected.length,media:media?.nodes.length??0
  };
  return {branch,media,selected,counts};
}

export function planPaste(fragment,current,{mode,x=0,y=0}={}){
  if(mode!=='branch'&&mode!=='media')throw Error('请选择粘贴分支或仅粘贴素材');
  const source=fragment?.[mode];
  if(!source?.nodes?.length)throw Error(mode==='media'?'所选节点没有可粘贴的素材':'请先复制画布节点');
  if(mode==='media'&&(source.nodes.some(n=>n.type!=='asset')||source.edges.length||source.groups.length))
    throw Error('仅粘贴素材时不能包含其他节点或连线');
  const ids=mode==='media'?source.nodes.map(n=>n.id):fragment.selected;
  // Apply local names before the capacity check. The restore plan then
  // resolves canonical IDs and checks that matching URLs also match types.
  const shelf=new Map(current.assets.map(a=>[a.url,a]));
  const nodes=source.nodes.map(n=>{
    const local=n.type==='asset'&&shelf.get(n.asset.url);
    if(!local)return n;
    return {...n,asset:{...n.asset,...pick(local,['name','size_bytes'])}};
  });
  return planRestore({...source,nodes},current,{mode:'branch',ids,x,y,remapSelection:true});
}
