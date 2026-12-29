import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/take-plan.js';

const {targets,plan,range}=globalThis.YukiiTakePlan;
const video=(id,patch={})=>({id,kind:'video',url:'old.mp4',assetId:'old',originNodeId:'view',
  name:'旧镜头',sourceDuration:8,start:0,duration:1,...patch});
const image=(id,patch={})=>({id,kind:'image',url:'old.png',assetId:'old-still',originNodeId:'still',
  start:0,duration:4,...patch});
const take={kind:'video',url:'next.mp4',id:'next',name:'新镜头',params:{fps:14,segments:3}};
const photo={kind:'image',url:'new.png',id:'new',name:'参考图'};

test('only exact original references on the main visual track can be selected',()=>{
  const selected=video('a');
  assert.deepEqual(targets([selected],selected),[selected]);
  for(const bad of [null,{...selected},{...selected,kind:'audio'},image('still'),undefined])
    assert.deepEqual(targets([selected],bad,true),[]);
  for(const bad of [video('audio',{kind:'audio'}),video('no-source',{originNodeId:null}),
    image('blank',{originNodeId:' '}),image('broken',{url:''})]){
    const clips=[bad];
    for(const all of [true,false]){
      assert.deepEqual(targets(clips,bad,all),[]);
      assert.throws(()=>plan(clips,bad,take,all,4),/画面轨/);
    }
  }
  assert.throws(()=>plan([selected],{...selected},take,true,4),/重新选择/);
});

test('all keeps main track order and respects the exact source, take ID, media type and URL',()=>{
  const first=video('first'),second=video('second',{start:1}),legacy=video('legacy',{assetId:undefined});
  const changed=video('changed',{url:'other.mp4',assetId:'other'});
  const sameUrl=video('alias',{assetId:'other'});
  const clips=[first,changed,sameUrl,video('new-url',{url:'other.mp4'}),second,
    video('other-view',{originNodeId:'view2'}),video('kind',{kind:'image'}),legacy];
  assert.deepEqual(targets(clips,second),[second]);
  assert.deepEqual(targets(clips,second,true),[first,second,legacy]);
  assert.deepEqual(targets(clips,legacy,true),[first,sameUrl,second,legacy]);
  assert.equal(targets(clips,second,true)[0],first);
  const result=plan(clips,second,take,true,4);
  assert.notEqual(result,clips);
  for(const [i,c] of clips.entries()){
    if([first,second,legacy].includes(c)){
      assert.notEqual(result[i],c);
      assert.deepEqual(result[i],{...c,assetId:take.id,url:take.url,name:take.name,sourceDuration:4});
    }else assert.equal(result[i],c);
  }
});

test('single swap keeps the source window, audio mix, motion and both transitions independent of take settings',()=>{
  const chosen=video('selected',{start:.25,duration:1.75,speed:2,volume:.35,muted:true,
    fadeIn:.12,fadeOut:.1,fit:'cover',transition:{type:'dissolve',duration:.25},
    camera:[{t:0,x:.3,y:.5,zoom:1.1},{t:1,x:.7,y:.25,zoom:2}]});
  const clips=[video('before'),chosen,video('after',{transition:{type:'wipeleft',duration:.2}})];
  const previous=structuredClone({clips,take});
  const next=plan(clips,chosen,take,false,3.9999998);
  assert.equal(next[0],clips[0]);
  assert.equal(next[2],clips[2]);
  assert.deepEqual(next[1],{...chosen,url:take.url,name:take.name,assetId:take.id,sourceDuration:4});
  assert.deepEqual(range(next,next[1],24),range(clips,chosen,24));
  next[1].camera[0].x=.75;
  next[1].transition.type='wiperight';
  assert.deepEqual({clips,take},previous);
});

test('insufficient footage rejects all replacements and identifies the absolute main-track position',()=>{
  const selected=video('first',{duration:.5});
  const later=video('later',{start:1.25,duration:1.5,speed:2});
  const clips=[image('intro'),selected,video('other',{originNodeId:'elsewhere'}),later];
  const previous=structuredClone(clips);
  assert.throws(()=>plan(clips,selected,take,true,4.2499994),/第 4 个片段.*4\.25 秒.*4\.249999 秒/);
  assert.deepEqual(clips,previous);
  assert.equal(plan(clips,selected,take,false,.5)[3],later);
  assert.equal(plan(clips,selected,take,true,4.2499996)[3].sourceDuration,4.25);
  assert.throws(()=>plan(clips,selected,photo,true,null),/第 2 个片段需要视频.*类型不同/);
  assert.deepEqual(clips,previous);
});

test('probe duration follows timeline rounding, slow shots, and the minimum source length',()=>{
  const shot=video('fast',{start:.1,duration:.2,speed:4});
  assert.equal(plan([shot],shot,take,false,.9)[0].sourceDuration,.9);
  const tiny=video('slow',{duration:.05,speed:.25});
  assert.throws(()=>plan([tiny],tiny,take,false,.04),/0\.05 秒.*0\.04 秒/);
  assert.equal(plan([tiny],tiny,take,false,.0499999)[0].sourceDuration,.05);
  const legacy=video('legacy',{start:undefined,duration:2,speed:undefined});
  assert.equal(plan([legacy],legacy,take,false,2)[0].sourceDuration,2);
  for(const invalid of [null,undefined,NaN,Infinity,-1,'3',true])
    assert.throws(()=>plan([shot],shot,take,false,invalid),/第 1 个片段.*时长/);
});

test('still images stay untimed and never import generation parameters or other fields',()=>{
  const first=image('one',{fit:'blur'}),second=image('two',{duration:12});
  const clips=[first,second];
  const replacement={...photo,params:{seed:4},duration:1,originNodeId:'wrong'};
  const next=plan(clips,second,replacement,true,null);
  assert.deepEqual(next,clips.map(c=>({...c,assetId:photo.id,name:photo.name,url:photo.url})));
  assert.ok(next.every(c=>!Object.hasOwn(c,'sourceDuration')));
  assert.throws(()=>plan(clips,second,take,false,10),/第 2 个片段需要图片/);
  for(const bad of [{id:null},{url:' '},{name:{}}])
    assert.throws(()=>plan(clips,first,{...photo,...bad},false,null),/候选版本/);
});

test('preview spans include the entire incoming and outgoing overlap on the composition clock',()=>{
  const clips=[image('a',{duration:2}),video('b',{duration:1.5,transition:{type:'dissolve',duration:.5}}),
    image('c',{duration:1,transition:{type:'wipeleft',duration:.25}})];
  assert.deepEqual(clips.map(c=>range(clips,c,24)),[
    {first:0,end:48},{first:36,end:72},{first:66,end:90}
  ]);
  const ties=[image('1',{duration:.125}),image('2',{duration:.125})];
  assert.deepEqual(range(ties,ties[1],20),{first:2,end:5});
  const retimed=video('round',{duration:.766667/2,speed:2});
  assert.deepEqual(range([retimed],retimed,30),{first:0,end:11});
  assert.throws(()=>range(clips,{...clips[0]},24),/画面轨/);
  assert.throws(()=>range(clips,clips[0],0),/帧率/);
  assert.throws(()=>range(ties,ties[0],1),/预览/);
});
