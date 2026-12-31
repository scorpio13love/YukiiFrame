import * as G from './graph.js';

// These stills are decoded from the video, not the original model inputs.
// Keep both in the project so the branch remains usable after ZIP transfer.
export async function extractPair(movie,name,upload,signal){
  const capture=time=>window.YukiiFrames.capture(movie.url,time,{signal});
  const first=await capture(0),last=await capture(Infinity);
  const put=(frame,role)=>upload(new File([frame.blob],name.slice(0,55)+' · '+role+'.png',{type:'image/png'}));
  const head=await put(first,'首帧');
  const tail=await put(last,'尾帧');
  return {head,tail,width:first.width,height:first.height};
}

export function addFramePair(doc,{head,tail,width,height},x,y,model,previous=null){
  const urls=new Set(doc.assets.map(a=>a.url));
  if(urls.add(head.url).add(tail.url).size>2048||doc.nodes.length>4093||
      doc.edges.length>8190||doc.groups.length>=2048)
    throw Error('画布或素材库已满，请精简项目后再提取首尾帧');
  const size=width>height*1.3?'384x224':height>width*1.3?'224x384':'384x384';
  const turbo=model?.turbo_available===true;
  const options={video:true,h3:true,model:model?.id||'',steps:turbo?8:20,turbo,
    video_size:size,end_image:tail.url,frames:22,fps:24,
    prompt:'镜头平稳移动，主体保持一致，自然过渡到尾帧。'};
  // Reuse motion and length of a real H3 take. Its output already contains
  // both crops, so applying the old crop settings a second time would zoom in.
  if(previous){
    const {prompt,segments,frames,video_size}=G.videoOptions(previous);
    if(prompt)options.prompt=prompt;
    if(segments)options.segments=segments;
    if(video_size)options.video_size=video_size;
    options.frames=frames;
  }
  G.validateH3(options);
  G.remember(doc,head);
  G.remember(doc,tail);
  const still=G.addNode(doc,'asset',x,y,{asset:head});
  const gen=G.addNode(doc,'gen',x+390,y,options);
  const result=G.addNode(doc,'result',x+780,y);
  G.connect(doc,still,gen);
  G.connect(doc,gen,result);
  return [still,gen,result];
}

export function lighthouseDocument(movie,pair){
  const doc=G.createDocument(true);
  const [,gen,result]=addFramePair(doc,pair,0,0);
  // No local model identifiers, private task records or pending jobs in this sample.
  Object.assign(gen,{modelName:'H3 · 灯塔示例',video_size:'640x384',steps:4,seed:2352,frames:56,segments:2,
    prompt:'夕阳下的海岸灯塔，海浪拍打礁石。镜头缓慢靠近，天色由暖转冷，逐渐入夜。'});
  G.remember(doc,movie);
  gen.versions.push({...movie,params:G.settings(doc,gen)});
  // Segment 2 shares the last frame of segment 1. Cut on frame 56, once.
  const total=G.videoFrames(gen)/gen.fps,cut=gen.frames/gen.fps;
  const clip=(name,start,duration)=>({id:G.uid(),kind:'video',assetId:movie.id,originNodeId:result.id,
    name,url:movie.url,sourceDuration:total,start,duration});
  doc.timeline={width:640,height:384,fps:gen.fps,audio:[],
    clips:[clip('01 · 日落',0,cut),clip('02 · 入夜',cut,total-cut)]};
  return doc;
}
