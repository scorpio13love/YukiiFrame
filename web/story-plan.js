// A script inserts ordinary graph nodes. It has no separate runtime or hidden
// dependencies: group ordering and the existing edges describe the storyboard.
import * as G from './graph.js';

const sizes=new Map([
  ['landscape',['768x512','1024x576']],
  ['portrait',['512x768','576x1024']],
  ['square',['512x512','768x768']]
]);
const localImage=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}(?:\.input)?\.png)$/;
const coordinate=n=>Number.isFinite(n)&&Math.abs(n)<=1e9;

function check(ok,message){
  if(!ok)throw Error(message);
}

function prompt(value,index){
  check(typeof value==='string'&&value.trim(),'第 '+(index+1)+' 镜缺少提示词');
  const text=value.trim();
  check(text.length<=4000&&[...text].length<=2000,'第 '+(index+1)+' 镜的提示词含共享风格最多 2000 个字符');
  return text;
}

function count(shots){
  check(Array.isArray(shots)&&shots.length>0,'请至少填写一个分镜');
  check(shots.length<=24,'一次最多创建 24 个分镜');
}

export function parseLines(text){
  check(typeof text==='string','请输入分镜脚本');
  const shots=text.split(/\r\n?|\n/).map(line=>line.trim()).filter(Boolean);
  count(shots);
  return shots.map(prompt);
}

function imageInput(doc,id){
  if(id===null)return null;
  const node=doc.nodes.find(n=>n.id===id);
  check(node&&typeof id==='string'&&id,'参考图节点已不存在，请重新选择');
  let asset;
  if(node.type==='asset'){
    asset=node.asset;
    check(asset?.kind==='image','参考图只支持图片素材或图片结果');
  }else{
    const owner=G.source(doc,node,'result');
    check(node.type==='result'&&owner?.type==='gen'&&!owner.video&&Array.isArray(owner.versions)&&
      doc.edges.filter(e=>e.to===id).length===1,'参考图需要已有的图片结果');
    if(node.pinned!=null){
      const locked=owner.versions.filter(v=>v?.id===node.pinned);
      check(typeof node.pinned==='string'&&node.pinned&&locked.length===1,'锁定的参考图版本已缺失或重复');
      asset=locked[0];
    }else asset=owner.versions.at(-1);
    check(asset&&(asset.kind===undefined||asset.kind==='image'),'参考图节点尚无有效图片版本');
  }
  check(typeof asset.url==='string'&&localImage.test(asset.url),'参考图必须是本机素材或生成的图片');
  return node;
}

function bind(node,bindModel){
  if(!bindModel)return;
  const local=structuredClone(node);
  const id=bindModel(local);
  node.model=typeof id==='string'?id:local.model;
  if(!node.video&&id?.kind==='P-H3')node.steps=8;
  if(local.video&&local.h3)Object.assign(node,G.validateH3(local),{steps:local.steps});
  check(typeof node.model==='string'&&(!local.modelName||typeof local.modelName==='string'),'分镜模型配置无效');
  if(local.modelName)node.modelName=local.modelName;
}

export function buildBoard(doc,settings,options={}){
  const {x=0,y=0,bindModel}=options??{};
  const {name,shots,style='',format,video,seed,referenceId=null}=settings??{};
  count(shots);
  check(typeof name==='string'&&name.trim()&&[...name.trim()].length<=60&&!/[\x00-\x1f\x7f]/.test(name.trim()),
    '分镜组名需要 1 至 60 个字符');
  check(typeof style==='string','共享风格须为文字');
  check(sizes.has(format)&&typeof video==='boolean','请选择分镜画幅和生成方式');
  check(Number.isInteger(seed)&&seed>=0&&seed+shots.length-1<=2147483647,
    '每镜种子逐一递增，须全部在 0 至 2147483647 之间');
  check(bindModel===undefined||typeof bindModel==='function','分镜模型配置无效');
  const height=video?600:520,width=video?1530:750;
  check(coordinate(x)&&coordinate(y)&&coordinate(x+width)&&coordinate(y+(shots.length-1)*height),
    '分镜插入位置无效，请移回画布中心');
  const suffix=style.trim()?', '+style.trim():'';
  const prompts=Array.from(shots,(shot,i)=>prompt(prompt(shot,i)+suffix,i));
  check(doc?.schema===2&&Array.isArray(doc.nodes)&&Array.isArray(doc.edges)&&Array.isArray(doc.groups),
    '画布数据不完整，无法创建分镜');
  const cards=video?5:3;
  check(doc.nodes.length+cards*shots.length<=4096&&
    doc.edges.length+(cards-1+Number(referenceId!==null))*shots.length<=8192&&doc.groups.length<2048,
    '创建分镜后将超过画布节点、连线或分组上限，请先精简画布');
  check(doc.nodes.every(n=>typeof n?.id==='string'&&n.id)&&new Set(doc.nodes.map(n=>n.id)).size===doc.nodes.length&&
    doc.edges.every(e=>e&&typeof e==='object'),'画布节点编号或连线无效');
  // New edges target new cards exclusively. Stage only the arrays we append
  // to, retaining live job, asset, and node identities for ongoing inference.
  const document={...doc,nodes:[...doc.nodes],edges:[...doc.edges],groups:[...doc.groups]};
  const reference=imageInput(document,referenceId);
  const [size,video_size]=sizes.get(format);
  const outputs=[];
  for(const [i,text] of prompts.entries()){
    const top=y+i*height;
    const input=G.addNode(document,'text',x,top,{prompt:text});
    const image=G.addNode(document,'gen',x+370,top,{size,steps:4,seed:seed+i});
    bind(image,bindModel);
    let result=G.addNode(document,'result',x+750,top);
    G.connect(document,input,image);
    if(reference)G.connect(document,reference,image);
    G.connect(document,image,result);
    if(video){
      const motion=G.addNode(document,'gen',x+1150,top,{video:true,video_size,steps:25,seed:seed+i});
      bind(motion,bindModel);
      G.connect(document,result,motion);
      result=G.addNode(document,'result',x+1530,top);
      G.connect(document,motion,result);
    }
    outputs.push(result);
  }
  const nodes=document.nodes.slice(doc.nodes.length);
  // Only fresh nodes enter this group. Leave any external reference and
  // every previous group's membership and ordering exactly where they were.
  const group={id:G.uid(),name:name.trim(),ids:nodes.map(n=>n.id)};
  document.groups.push(group);
  check(new TextEncoder().encode(JSON.stringify(document)).length<=8*1024**2-2048,
    '分镜项目将超过 8 MiB，请先精简项目');
  return {document,nodes,outputs,group};
}

export function terminalResults(doc,ids){
  const nodes=new Map(doc.nodes.map(n=>[n.id,n]));
  const selected=new Set(ids);
  const consumed=new Set(doc.edges.filter(e=>e.port==='image'&&selected.has(e.to)&&
    nodes.get(e.to)?.type==='gen').map(e=>e.from));
  return [...selected].map(id=>nodes.get(id)).filter(n=>n?.type==='result'&&!consumed.has(n.id));
}
