import test from 'node:test';
import assert from 'node:assert/strict';
import {addNode,connect,createDocument,selectedVideo,videoTake} from '../web/graph.js';

function fixture(){
  const doc=createDocument(true);
  const first={id:'old',kind:'video',name:'shot',url:'/api/assets/'+'a'.repeat(64),params:{fps:6}};
  const other={...first,id:'new',params:{fps:12}};
  const gen=addNode(doc,'gen',0,0,{video:true,versions:[first,other]});
  const origin=addNode(doc,'result',350,0);
  connect(doc,gen,origin);
  const frame={assetId:first.id,time:.7,selection:{start:.5,end:2,first:2,last:5,originNodeId:origin.id}};
  return {doc,gen,first,other,origin,frame};
}

test('resolve a marked take when the result displays a newer take of the same file',()=>{
  const {doc,gen,first,other,origin,frame}=fixture();
  assert.deepEqual(selectedVideo(doc,frame),{asset:first,origin});
  assert.equal(videoTake(doc,first,origin),first);
  assert.equal(videoTake(doc,other),other);
  assert.equal(videoTake(doc,{...first,id:'absent'},origin),undefined);
  assert.equal(videoTake(doc,{...first,url:'different'},origin),undefined);
  doc.assets.push(first);
  gen.versions=[other];
  assert.deepEqual(selectedVideo(doc,frame),{asset:first,origin:null});
  assert.equal(videoTake(doc,first,origin),undefined);
});

test('only reopen an unambiguous project-local source with valid marks',()=>{
  const {doc,first,frame}=fixture();
  doc.assets.push({...first,url:'/outputs/'+'b'.repeat(32)+'.mp4'});
  assert.equal(selectedVideo(doc,frame),undefined);
  doc.assets=[];
  for(const values of [{first:-1},{start:3},{end:0},{first:7},{last:1.25},{start:null}]){
    assert.equal(selectedVideo(doc,{...frame,selection:{...frame.selection,...values}}),undefined);
  }
  first.url='https://example.invalid/foreign.mp4';
  assert.equal(selectedVideo(doc,frame),undefined);
});
