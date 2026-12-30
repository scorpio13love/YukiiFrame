import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {capture,instantiate} from '../web/template-graph.js';
import {captureFragment,planPaste} from '../web/fragment-plan.js';
import {trialGraph} from '../web/trial-graph.js';
import {buildBoard} from '../web/story-plan.js';

const movie={id:'motion',name:'H3',kind:'H3-Video',capability:'video',ready:true,turbo_available:true};
const image={id:'still',name:'LCM',kind:'LCM',capability:'image',ready:true};
const asset={id:'frame',url:'/api/assets/'+'a'.repeat(64),kind:'image',name:'海岸'};
function shot(){
  const doc=G.createDocument(true);
  G.remember(doc,asset);
  const first=G.addNode(doc,'asset',0,0,{asset});
  const gen=G.addNode(doc,'gen',360,0,{video:true,model:movie.id,steps:25,segments:3,
    video_size:'576x1024',motion_bucket_id:160,fps:12,image_crop:{x:.5,y:.5,zoom:2}});
  const result=G.addNode(doc,'result',720,0);
  G.connect(doc,first,gen);
  G.connect(doc,gen,result);
  G.applyVideoModel(gen,movie);
  gen.prompt='灯塔，海浪声';
  return {doc,gen,result};
}

test('H3 text-only settings follow linked text, omit dormant framing and preserve templates',()=>{
  const {doc,gen}=shot();
  G.disconnect(doc,doc.edges.find(e=>e.to===gen.id&&e.port==='image').id);
  Object.assign(gen,{image_crop:{x:0,y:.1,zoom:2},end_image:asset.url});
  assert.equal(G.planSelection(doc,[gen])[0].run,true);
  const params=G.settings(doc,gen);
  assert.equal(params.prompt,gen.prompt);
  for(const k of ['url','end_image','image_crop'])assert.ok(!(k in params));
  const text=G.addNode(doc,'text',0,0,{prompt:' 海鸥飞过 '});
  const wire=G.connect(doc,text,gen);
  assert.equal(G.settings(doc,gen).prompt,'海鸥飞过');
  const template=capture(doc,new Set([text.id,gen.id]),'文字镜头');
  assert.ok(!template.nodes.some(n=>n.type==='image'));
  assert.ok(!JSON.stringify(template).includes(gen.prompt));
  const copy=G.createDocument(true);
  const inserted=instantiate(copy,template,{prompts:['共享文字']}).find(n=>n.h3);
  assert.equal(G.settings(copy,inserted).prompt,'共享文字');
  const fragment=captureFragment(doc,[gen.id]);
  const pasted=planPaste(fragment,G.createDocument(true),{mode:'branch'}).patch;
  assert.equal(G.settings(pasted,pasted.nodes.find(n=>n.h3)).prompt,'海鸥飞过');
  text.prompt=' ';
  assert.throws(()=>G.planSelection(doc,[gen]),/提示词/);
  G.disconnect(doc,wire.id);
  assert.deepEqual(G.settings(doc,gen),params);
  G.applyVideoModel(gen,{kind:'SVD'});
  assert.throws(()=>G.connect(doc,text,gen),/图片输入/);
  assert.throws(()=>G.planSelection(doc,[gen]),/连接一张图片/);
});

test('H3 replaces SVD controls, keeps edits within family and restores the aspect on switch',()=>{
  const {doc,gen}=shot();
  assert.deepEqual(G.settings(doc,gen),{model_id:'motion',steps:8,seed:42,url:asset.url,
    h3:true,prompt:gen.prompt,video_size:'224x384',frames:22,turbo:true,fps:24});
  gen.frames=39;
  G.applyVideoModel(gen,movie);
  assert.equal(G.videoFrames(gen),39);
  assert.equal(gen.prompt,'灯塔，海浪声');
  G.applyVideoModel(gen,{kind:'SVD'});
  assert.deepEqual(G.settings(doc,gen),{model_id:'motion',steps:25,seed:42,url:asset.url,video_size:'576x1024'});
  assert.ok(!('prompt' in gen)&&!('h3' in gen));
  G.applyVideoModel(gen,{...movie,turbo_available:false});
  assert.equal(gen.turbo,false);
  assert.equal(gen.steps,20);
});

test('H3 foreground and background reuse the exact take, including its inline prompt and frame count',()=>{
  const {doc,gen,result}=shot();
  const params=G.settings(doc,gen);
  const job={id:'b'.repeat(32),video_url:'/outputs/'+'b'.repeat(32)+'.mp4',...params};
  G.record(doc,gen,job,params);
  const take=gen.versions[0];
  assert.match(take.name,/H3 Turbo/);
  assert.deepEqual(take.params,params);
  assert.equal(G.planSelection(doc,[gen])[0].run,false);
  gen.frames=56;
  assert.equal(G.planSelection(doc,[gen])[0].run,true);
  const copied=captureFragment(doc,[result.id]);
  const pasted=planPaste(copied,G.createDocument(true),{mode:'branch'}).patch.nodes.find(n=>n.type==='gen');
  assert.equal(pasted.prompt,gen.prompt);
  assert.equal(pasted.frames,56);
  assert.equal(pasted.versions[0].params.frames,22);
  G.applyVideoModel(gen,{kind:'SVD'});
  const clip={kind:'video',assetId:take.id,url:take.url};
  assert.deepEqual(G.initialVideoEdit(doc,[clip]),{width:224,height:384,stills:[]});
  doc.timeline={width:1920,height:1080};
  assert.equal(G.initialVideoEdit(doc,[clip]),null);
});

test('H3 chains remain one cached take and transfer crop, tail and per-segment controls',()=>{
  const {doc,gen,result}=shot();
  const tail='/outputs/'+'e'.repeat(32)+'.png';
  const crop={x:.25,y:.6,zoom:1.75};
  const tailCrop={x:1,y:.3,zoom:1.1};
  Object.assign(gen,{video_size:'640x384',segments:3,image_crop:crop,end_image:tail,end_image_crop:tailCrop});
  const params=G.settings(doc,gen);
  assert.deepEqual(params.image_crop,crop);
  assert.notEqual(params.image_crop,crop);
  assert.equal(params.end_image,tail);
  assert.deepEqual(params.end_image_crop,tailCrop);
  assert.notEqual(params.end_image_crop,tailCrop);
  const job={...params,id:'c'.repeat(32),video_url:'/outputs/'+'c'.repeat(32)+'.mp4',
    frames:64,segment_frames:22};
  assert.equal(G.videoFrames(params),64);
  assert.equal(G.videoFrames(job),64);
  assert.deepEqual(G.videoOptions(job),G.videoOptions(params));
  G.record(doc,gen,job,params);
  const take=gen.versions[0];
  assert.match(take.name,/64 帧/);
  assert.deepEqual(take.params,params);
  assert.equal(G.planSelection(doc,[gen])[0].run,false);
  const clip={kind:'video',assetId:take.id,url:take.url};
  assert.deepEqual(G.initialVideoEdit(doc,[asset,clip]),{width:640,height:384,
    stills:[{index:0,fit:'cover',crop}]});
  const template=capture(doc,new Set([gen.id]),'首尾帧',false);
  assert.ok(!JSON.stringify(template).includes(tail));
  assert.ok(template.edges.some(e=>e.port==='end_image'));
  const replacement={...asset,id:'tail',url:'/api/assets/'+'f'.repeat(64)};
  const inserted=instantiate(G.createDocument(true),template,{images:[asset,replacement],prompts:['新镜头']});
  const restored=inserted.find(n=>n.type==='gen');
  assert.equal(restored.end_image,replacement.url);
  assert.equal(G.videoFrames(restored),64);
  assert.deepEqual(restored.image_crop,crop);
  assert.deepEqual(restored.end_image_crop,tailCrop);
  gen.end_image_crop.zoom=1.5;
  assert.equal(G.planSelection(doc,[gen])[0].run,true);
  delete gen.end_image;
  assert.throws(()=>G.videoOptions(gen),/尾帧/);
  delete gen.end_image_crop;
  assert.equal(G.planSelection(doc,[gen])[0].run,true);
  const {patch}=planPaste(captureFragment(doc,[result.id]),G.createDocument(true),{mode:'branch'});
  assert.ok(patch.assets.some(a=>a.url===tail));
  assert.deepEqual(patch.nodes.find(n=>n.type==='gen').versions[0].params,params);
  gen.end_image=tail;
  gen.end_image_crop=tailCrop;
  G.applyVideoModel(gen,{kind:'SVD'});
  assert.equal(gen.end_image,undefined);
  assert.equal(gen.end_image_crop,undefined);
  assert.equal(gen.image_crop,undefined);
  assert.equal(gen.segments,undefined);
});

test('H3 prompt privacy in shared templates, with independent replacement on insertion',()=>{
  const {doc,gen}=shot();
  const omittedPrompt=gen.prompt;
  const template=capture(doc,new Set([gen.id]),'镜头',false);
  assert.ok(!JSON.stringify(template).includes(omittedPrompt));
  const copy=instantiate(G.createDocument(true),template,{images:[asset],prompts:['海浪']});
  const node=copy.find(n=>n.type==='gen');
  assert.equal(node.prompt,'海浪');
  assert.equal(node.turbo,true);
  assert.equal(node.steps,8);
  assert.deepEqual(G.videoSize(node),[224,384]);
});

test('H3 trial and storyboard use H3 dimensions and Turbo on compatible bindings',()=>{
  const {document}=trialGraph({mode:'film',image,video:movie});
  const gen=document.nodes.find(n=>n.video);
  assert.equal(gen.steps,8);
  assert.equal(G.validateH3(gen).video_size,'384x224');
  const board=buildBoard(G.createDocument(true),
    {name:'短片',shots:['日出','黄昏'],format:'square',video:true,seed:1},
    {bindModel:n=>{if(n.video)G.applyVideoModel(n,movie);return n.video?'motion':'still';}});
  assert.deepEqual(board.nodes.filter(n=>n.video).map(n=>G.validateH3(n).video_size),['384x384','384x384']);
});

test('P-H3 stills keep their required schedule when bound through a template or board',()=>{
  const bindModel=n=>{n.model='ph3';return {kind:'P-H3'};};
  const board=buildBoard(G.createDocument(true),
    {name:'海岸',shots:['黄昏'],format:'square',video:false,seed:1},{bindModel});
  const still=board.nodes.find(n=>n.type==='gen');
  assert.equal(still.steps,8);
  still.steps=4;
  const template=capture(board.document,new Set(board.nodes.map(n=>n.id)),'海岸',true);
  const added=instantiate(G.createDocument(true),template,{bindModel});
  assert.equal(added.find(n=>n.type==='gen').steps,8);
});

test('reject unsupported H3 frame count, motion fields, Turbo steps and prompt tags before planning',()=>{
  for(const options of [{fps:7},{frames:14},{steps:25},{turbo:1},{segments:5},{image_fit:'cover'},
    {end_image:'https://example.org/a.png'},{end_image:'/outputs/'+'a'.repeat(32)+'.mp4'},
    {image_crop:{x:1,y:1,zoom:0}},{segment_frames:22},
    {video_size:'768x768'},{prompt:' '},{prompt:'<lora:demo:1>'}]){
    const {doc,gen}=shot();
    Object.assign(gen,options);
    assert.throws(()=>G.planSelection(doc,[gen]));
  }
});
