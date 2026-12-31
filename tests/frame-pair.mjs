import assert from 'node:assert/strict';
import test from 'node:test';
import * as G from '../web/graph.js';
import {addFramePair,lighthouseDocument} from '../web/frame-pair.js';

const asset=(digit,kind='image')=>({id:digit.repeat(64),kind,url:'/api/assets/'+digit.repeat(64)});
const head=asset('a'),tail=asset('b'),movie=asset('c','video');
const pair={head,tail,width:640,height:384};

test('sample splits on a frame boundary and does not queue work',()=>{
  const doc=lighthouseDocument(movie,pair);
  const [still,gen,result]=doc.nodes;
  const [day,night]=doc.timeline.clips;
  assert.equal(G.media(doc,still).url,head.url);
  assert.equal(G.version(doc,result).url,movie.url);
  assert.equal(G.version(doc,result).params.end_image,tail.url);
  assert.equal(G.videoFrames(gen),111);
  assert.equal(day.duration*24,56);
  assert.equal(night.start,day.duration);
  assert.equal((night.start+night.duration)*24,111);
  assert.equal(night.originNodeId,result.id);
  assert.equal(gen.model,'');
  assert.deepEqual(doc.pending,{});
  assert.notEqual(lighthouseDocument(movie,pair).nodes[0].id,still.id);
});

test('draft framing follows the imported movie, including identical first and last frames',()=>{
  for(const [width,height,size] of [[1920,1080,'384x224'],[1080,1920,'224x384'],[512,512,'384x384']]){
    const doc=G.createDocument(true);
    const [,gen,result]=addFramePair(doc,{head,tail:head,width,height},10,20,{id:'h3',turbo_available:true});
    const settings=G.settings(doc,gen);
    assert.equal(doc.assets.length,1);
    assert.equal(settings.video_size,size);
    assert.equal(settings.url,settings.end_image);
    assert.equal(settings.model_id,'h3');
    assert.equal(settings.steps,8);
    assert.equal(settings.turbo,true);
    assert.equal(G.version(doc,result),undefined);
    G.validateH3(settings);
  }
});

test('remake takes framing and motion from the selected H3 version without applying its crop twice',()=>{
  const doc=G.createDocument(true);
  const params={h3:true,prompt:'slow pan',video_size:'384x640',segment_frames:39,segments:3,
    image_crop:{x:.4,y:.5,zoom:1.2},end_image:asset('d').url,end_image_crop:{x:.5,y:.5,zoom:2}};
  const [,gen]=addFramePair(doc,pair,0,0,null,params);
  const settings=G.settings(doc,gen);
  assert.equal(settings.video_size,params.video_size);
  assert.equal(settings.prompt,params.prompt);
  assert.equal(G.videoFrames(settings),115);
  assert.equal(settings.end_image,tail.url);
  assert.ok(!settings.end_image_crop&&!settings.image_crop);
  assert.equal(params.end_image_crop.zoom,2);
  G.validateH3(settings);
});

test('reject invalid inputs and capacity overflow before changing the project',()=>{
  const doc=G.createDocument(true);
  assert.throws(()=>addFramePair(doc,{...pair,tail:{url:'bad'}},0,0),/尾帧/);
  assert.deepEqual(doc,G.createDocument(true));
  doc.assets=Array.from({length:2047},(_,id)=>({url:String(id)}));
  assert.throws(()=>addFramePair(doc,pair,0,0),/已满/);
  assert.equal(doc.nodes.length,0);
  assert.equal(doc.assets.length,2047);
});
