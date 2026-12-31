import assert from 'node:assert/strict';
import test from 'node:test';
import {createDocument,addNode,connect} from '../web/graph.js';
import {collectShots} from '../web/navigator.js';

function fixture(){
  const doc=createDocument(),[text,gen,result]=doc.nodes;
  text.prompt='海边晨光';
  gen.versions=[1,2].map(i=>({id:'take-'+i,url:'take-'+i+'.png',params:{prompt:'Sunset '+i,seed:i}}));
  const sibling=addNode(doc,'result',20,-150);
  connect(doc,gen,sibling);
  const clip={originNodeId:result.id,assetId:'take-1',url:'take-1.png',name:'海浪'};
  doc.timeline={};
  return {doc,result,sibling,clip};
}

test('index uses spatial order, stored and edited prompts, and distinct result origins',()=>{
  const {doc,result,sibling,clip}=fixture();
  doc.timeline.clips=[clip];
  const before=structuredClone(doc);
  const [a,b]=collectShots(doc);
  assert.equal(a.id,sibling.id);
  assert.equal(a.state,'ready');
  assert.equal(b.id,result.id);
  assert.equal(b.other,true);
  assert.match(b.search,/sunset 2/);
  assert.match(b.search,/海边晨光/);
  assert.match(b.search,/海浪/);
  assert.deepEqual(doc,before);
});

test('all tracks count and a pinned take changes the status without moving a cut',()=>{
  const {doc,result,clip}=fixture();
  for(const key of ['clips','overlays','cutaways','audio']){
    doc.timeline={[key]:[clip]};
    result.pinned=null;
    assert.equal(collectShots(doc)[1].other,true);
    result.pinned=clip.assetId;
    const shot=collectShots(doc)[1];
    assert.equal(shot.state,'used');
    assert.equal(shot.other,false);
  }
  doc.timeline.clips=[{...clip,assetId:'take-2',url:'take-2.png'}];
  assert.match(collectShots(doc)[1].detail,/轨上 V1、V2/);
});

test('reject stale IDs and rewired origins, but retain older clips with only a URL',()=>{
  const {doc,clip}=fixture();
  doc.timeline.clips=[{...clip,assetId:'foreign'}];
  assert.equal(collectShots(doc)[1].state,'ready');
  delete doc.timeline.clips[0].assetId;
  assert.equal(collectShots(doc)[1].state,'used');
  doc.edges=[];
  const shot=collectShots(doc)[1];
  assert.equal(shot.state,'pending');
  assert.match(shot.detail,/来源已变化/);
});
