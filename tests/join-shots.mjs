import test from 'node:test';
import assert from 'node:assert/strict';
import {addNode,connect,createDocument,continuationCut,joinCandidates,planSelection,record,
  sameSourceCut,settings,shotJoin} from '../web/graph.js';

function fixture(){
  const doc=createDocument(true);
  const video={kind:'video',id:'clip',url:'/api/assets/'+'a'.repeat(64),name:'original'};
  const png={kind:'image',id:'png',url:'/api/assets/'+'b'.repeat(64),name:'frame'};
  const origin=addNode(doc,'asset',0,0,{asset:video});
  const frame={assetId:video.id,time:.5,selection:{first:2,last:3,index:3,start:.375,end:2,originNodeId:origin.id}};
  const still=addNode(doc,'asset',350,0,{asset:png,frameSource:frame});
  const gen=addNode(doc,'gen',700,0,{video:true});
  const params={url:png.url,seed:42,steps:12,fps:8};
  const job={id:'take',video_url:'/outputs/'+'c'.repeat(32)+'.mp4'};
  return {doc,origin,video,frame,still,gen,params,job};
}

test('remember the submitted out frame independently of later edits and removed stills',()=>{
  const {doc,origin,video,frame,still,gen,params,job}=fixture();
  const snapshot=continuationCut(frame);
  frame.selection.start=.125;
  still.asset={...still.asset,url:'/api/assets/'+'d'.repeat(64)};
  record(doc,gen,job,params,false,snapshot);
  snapshot.end=3;
  doc.nodes=doc.nodes.filter(n=>n!==still);
  const [take]=gen.versions;
  assert.deepEqual(take.params,params);
  assert.deepEqual(shotJoin(doc,take),{source:{...video,originNodeId:origin.id},start:.375,end:2,fps:8});
  doc.nodes=[gen];
  assert.equal(shotJoin(doc,take),undefined);
  doc.assets.push(video);
  assert.equal(shotJoin(doc,take).source.originNodeId,undefined);
  doc.assets.push({...video,url:'/api/assets/'+'e'.repeat(64)});
  assert.equal(shotJoin(doc,take),undefined);
});

test('only infer legacy cuts when all copies of the actual input agree',()=>{
  const {doc,frame,still,gen,params,job}=fixture();
  record(doc,gen,job,params);
  const [take]=gen.versions;
  assert.equal(shotJoin(doc,take).end,2);
  assert.equal(shotJoin(doc,{...take,sourceCut:null}),undefined);
  const duplicate=addNode(doc,'asset',0,380,{asset:still.asset,frameSource:structuredClone(frame)});
  assert.equal(shotJoin(doc,take).start,.375);
  duplicate.frameSource.selection.start=0;
  assert.equal(shotJoin(doc,take),undefined);
  delete duplicate.frameSource;
  assert.equal(shotJoin(doc,take),undefined);
});

test('foreground and background selection plans detect rewired cuts even with identical PNGs',()=>{
  const {doc,frame,still,gen,job}=fixture();
  connect(doc,still,gen);
  const params=settings(doc,gen), submitted=continuationCut(frame);
  // Rewire while the request is running. The PNG is content-addressed and
  // byte-identical even though the second cut should be joined differently.
  const copy=addNode(doc,'asset',350,300,{asset:still.asset,frameSource:structuredClone(frame)});
  connect(doc,copy,gen);
  const mark=copy.frameSource.selection;
  mark.start=.25;
  record(doc,gen,job,params,false,submitted);
  const [take]=gen.versions;
  const check=changed=>{
    assert.deepEqual(settings(doc,gen),params);
    assert.equal(sameSourceCut(doc,gen,take),!changed);
    const [step]=planSelection(doc,[gen]);
    assert.equal(step.run,changed);
    assert.equal(step.reason,changed?'原选段已变化':'复用已有结果');
  };
  check(true);
  mark.start=submitted.start;
  mark.end+=.000001;
  check(true);
  mark.end=submitted.end;
  copy.frameSource.assetId='another-video';
  check(true);
  copy.frameSource.assetId=submitted.assetId;
  mark.originNodeId='another-card';
  check(false);
  mark.index=2;
  check(true);
  assert.deepEqual(take.sourceCut,submitted);
  assert.equal(shotJoin(doc,take).start,.375);
  assert.equal('sourceCut' in params,false);
});

test('selection cache distinguishes explicit unbound inputs from compatible legacy takes',()=>{
  const {doc,still,gen,job}=fixture();
  connect(doc,still,gen);
  record(doc,gen,job,settings(doc,gen));
  const [take]=gen.versions;
  const run=()=>planSelection(doc,[gen])[0].run;
  assert.equal(run(),false); // unambiguous legacy input
  take.sourceCut=null;
  assert.equal(run(),true);
  const unbound=addNode(doc,'asset',350,300,{asset:still.asset});
  connect(doc,unbound,gen);
  assert.equal(run(),false);
  delete take.sourceCut;
  assert.equal(run(),false); // an old ordinary image still has no binding
  connect(doc,still,gen);
  assert.equal(run(),true); // the ambiguous legacy PNG cannot prove a match
});

test('ignore unrelated frames and invalid out marks',()=>{
  const {frame}=fixture();
  assert.equal(continuationCut(),null);
  for(const selection of [{index:2},{index:3.5,last:3.5},{start:-1},{end:.5},{start:.6},{end:1e10}]){
    assert.equal(continuationCut({...frame,selection:{...frame.selection,...selection}}),null);
  }
  for(const values of [{time:NaN},{assetId:'x'.repeat(257)},{assetId:''}]){
    assert.equal(continuationCut({...frame,...values}),null);
  }
});

test('joining an existing file offers unique project videos with visible origins first',()=>{
  const {doc,video,gen,params,job}=fixture();
  record(doc,gen,job,params);
  const another={...video,id:'alt',url:'/api/assets/'+'f'.repeat(64)};
  const card=addNode(doc,'asset',800,0,{asset:another});
  doc.assets.push(video,another,{...video,id:'foreign',url:'https://example.invalid/video.mp4'});
  const items=joinCandidates(doc,video.url);
  assert.deepEqual(items.map(v=>[v.id,v.originNodeId]),[['alt',card.id],[job.id,undefined]]);
  const result=addNode(doc,'result',1060,0);
  connect(doc,gen,result);
  const find=()=>joinCandidates(doc,video.url).find(v=>v.id===job.id);
  const selected=find();
  assert.equal(selected.originNodeId,result.id);
  record(doc,gen,{id:'next',video_url:'/outputs/'+'e'.repeat(32)+'.mp4'},params);
  assert.deepEqual(find(),selected);
});
