import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/replace.js';
import '../web/usage-plan.js';
import '../web/conform-plan.js';

const {list,apply}=globalThis.YukiiConformPlan;
const asset=hex=>'/api/assets/'+hex.repeat(64);
const output=(hex,ext)=>'/outputs/'+hex.repeat(32)+'.'+ext;
const old={id:'old',url:asset('a'),name:'原版',kind:'video'};
const movie={id:'take',url:output('1','mp4'),name:'新版',kind:'video'};
const photo={id:'photo',url:asset('2'),name:'照片',kind:'image'};
const still={id:'still',url:output('3','png'),name:'静帧',kind:'image'};
const voice={id:'voice',url:asset('4'),name:'人声',kind:'audio'};
const dub={id:'dub',url:asset('5'),name:'配音',kind:'audio'};
const clip=(id,originNodeId,media=old,more={})=>({
  id,originNodeId,assetId:media.id,url:media.url,kind:media.kind,name:media.name,start:0,duration:2,
  ...(media.kind!=='image'?{sourceDuration:12}:{}),...more,
});
const durations=()=>new Map([[movie.url,10],[dub.url,1.25]]);

function scene(){
  const seq={
    fps:24,width:1280,height:720,
    clips:[
      clip('first','still',photo,{fit:'cover'}),
      clip('second','result',old,{speed:2,start:.25,transition:{type:'dissolve',duration:.5},
        camera:[{t:0,x:.2,y:0,zoom:1},{t:1,x:.9,y:1,zoom:1.5}],fit:'cover',muted:true,volume:.25}),
      clip('orphan',null),clip('same','untouched',old,{name:'自定义片段名'}),
    ],
    overlays:[clip('pip','result',old,{at:1.5,scale:.4,x:.2,y:.2,opacity:.6,fadeIn:.3,fadeOut:.4})],
    cutaways:[clip('insert','result',old,{at:9,start:6,duration:1,speed:2,disabled:true})],
    audio:[clip('narration','audio',voice,{at:.01,start:.25,speed:.5,volume:.7,fadeOut:.7})],
    workArea:{first:1,end:30},captions:[{text:'画面',start:0,end:1}],
  };
  const sources={still,result:movie,audio:dub,untouched:old};
  const history={still:[photo,still],result:[old,movie],audio:[voice,dub]};
  // The UI may create fresh objects for every lookup.
  const plan=()=>list(seq,id=>structuredClone(sources[id]),id=>structuredClone(history[id]??[]));
  return {seq,sources,history,plan};
}

test('all tracks use the same overlap, frame boundaries and source requirements as usage review',()=>{
  const {seq,plan}=scene(),before=structuredClone(seq);
  const rows=plan();
  assert.deepEqual(rows.map(r=>[r.key,r.at,r.first,r.end,r.required]),[
    ['clips:0',0,0,48,0],['audio:0',.01,0,49,1.25],['clips:1',1.5,36,84,4.25],
    ['overlays:0',1.5,36,84,2],['cutaways:0',9,216,240,8],
  ]);
  assert.deepEqual(rows[2],{key:'clips:1',track:'clips',index:1,id:'second',originNodeId:'result',
    from:old,to:movie,start:.25,speed:2,at:1.5,first:36,end:84,required:4.25,duration:2,
    outside:false,disabled:false,muted:true,issue:'',rewired:false});
  assert.equal(rows[4].disabled,true);
  assert.equal(rows[4].outside,true);
  assert.deepEqual(seq,before);
  assert.deepEqual(list(null),[]);
  assert.deepEqual(list({clips:[clip('free',null)]},()=>assert.fail()),[]);
});

test('only selected rows change, preserving camera, timing, fades, tracks and node references',()=>{
  const {seq,plan}=scene(),before=structuredClone(seq);
  const rows=plan();
  const preview=apply(seq,rows,['clips:0']);
  assert.deepEqual(preview.clips[0],{...seq.clips[0],assetId:still.id,url:still.url,name:still.name});
  assert.equal(preview.audio,seq.audio);
  const next=apply(seq,rows,new Set(['clips:1','overlays:0','audio:0']),durations());
  for(const [track,index,media,duration] of [['clips',1,movie,10],['overlays',0,movie,10],['audio',0,dub,1.25]]){
    assert.notEqual(next[track],seq[track]);
    assert.deepEqual(next[track][index],{...seq[track][index],assetId:media.id,url:media.url,
      name:media.name,sourceDuration:duration});
  }
  for(const key of ['cutaways','workArea','captions'])assert.equal(next[key],seq[key]);
  for(const i of [0,2,3])assert.equal(next.clips[i],seq.clips[i]);
  next.clips[1].camera[0].x=.8;
  next.clips[1].transition.type='wipeleft';
  assert.deepEqual(seq,before);
});

test('equal URL, different version IDs and different nodes stay independent after package import',()=>{
  const alias={...old,id:'same-bytes',name:'另一个版本'};
  const seq={clips:[clip('left','nodeA'),clip('right','nodeB'),clip('legacy','nodeA',old,{assetId:undefined})]};
  const resolve=id=>id==='nodeA'?alias:movie;
  const history=id=>id==='nodeA'?[old,alias]:[alias,movie];
  const rows=list(seq,resolve,history);
  assert.deepEqual(rows.map(r=>[r.key,r.rewired,r.issue]),[['clips:0',false,''],['clips:1',true,'']]);
  const seconds=new Map([[old.url,2],[movie.url,3]]);
  const preview=apply(seq,rows,['clips:0'],seconds);
  assert.equal(preview.clips[0].assetId,alias.id);
  assert.equal(preview.clips[0].url,old.url);
  assert.equal(preview.clips[1],seq.clips[1]);
  assert.deepEqual(list(preview,resolve,history).map(r=>r.key),['clips:1']);
  const manual=apply(seq,rows,['clips:1'],seconds);
  assert.equal(manual.clips[1].originNodeId,'nodeB');
  assert.equal(manual.clips[1].assetId,movie.id);
  assert.equal(manual.clips[0],seq.clips[0]);
  assert.equal(manual.clips[2],seq.clips[2]);
});

test('disconnected, incompatible and non-local sources are visible but cannot be applied',()=>{
  for(const [candidate,reason] of [[null,/缺失/],[still,/类型/],[{...movie,id:''},/编号/],
    ...['https://demo.invalid/movie.mp4','/exports/'+'a'.repeat(32)+'.mp4',output('2','input.png'),
      asset('z'),asset('a')+'?query=1',output('2','png'),'file:///demo.mp4',''].map(url=>[{...movie,url},/地址/])]){
    const seq={clips:[clip('main','view')]};
    const rows=list(seq,()=>candidate,()=>[old]);
    assert.match(rows[0].issue,reason);
    assert.throws(()=>apply(seq,rows,['clips:0'],durations()),reason);
    if(reason.test('地址'))assert.equal(rows[0].to,null);
  }
  const seq={clips:[clip('main','view',old,{url:''})]};
  const [invalid]=list(seq,()=>movie,()=>[]);
  assert.match(invalid.issue,/地址/);
  const {seq:example,sources,plan}=scene();
  delete sources.result;
  assert.equal(apply(example,plan(),['clips:0']).clips[0].url,still.url);
});

test('a single short or unreadable file rejects the entire selection, including disabled shots',()=>{
  const {seq,plan}=scene(),before=structuredClone(seq),rows=plan();
  const keys=rows.map(r=>r.key);
  for(const bad of [undefined,0,-1,NaN,Infinity,'12',1e9+1]){
    assert.throws(()=>apply(seq,rows,keys,durations().set(movie.url,bad)),/时长/);
  }
  assert.throws(()=>apply(seq,rows,keys,durations().set(movie.url,7.9999994)),/替换镜头.*8 秒/);
  assert.throws(()=>apply(seq,rows,keys,durations().set(dub.url,1.24)),/音频轨.*1.25 秒/);
  const result=apply(seq,rows,keys,durations().set(movie.url,7.9999997));
  assert.equal(result.cutaways[0].sourceDuration,8);
  assert.equal(result.cutaways[0].disabled,true);
  assert.deepEqual(seq,before);
});

test('single-frame slow cutaway keeps sub-50ms sources, with no picture track',()=>{
  const seq={fps:60,clips:[],cutaways:[clip('one','source',old,{at:1/60,duration:1/60,speed:.25})]};
  const rows=list(seq,()=>movie,()=>[]);
  assert.deepEqual([rows[0].first,rows[0].end,rows[0].required,rows[0].outside],[1,2,.004167,true]);
  const next=apply(seq,rows,['cutaways:0'],new Map([[movie.url,1/240]]));
  assert.equal(next.cutaways[0].sourceDuration,.004167);
});

test('reject stale or edited plans, repeated keys and mixed reviews without writing to the timeline',()=>{
  const {seq,plan,sources,history}=scene(),rows=plan(),keys=['clips:1'];
  const run=()=>apply(seq,rows,keys,durations());
  for(const invalid of [[],null,'clips:1',new Set(),['clips:1','clips:1'],['clips:01'],['clips:2'],['__proto__:0']])
    assert.throws(()=>apply(seq,rows,invalid,durations()),/片段|引用/);
  assert.throws(()=>apply(seq,[...rows,rows[2]],keys,durations()),/重复/);
  assert.throws(()=>apply(seq,[rows[2],plan()[0]],['clips:1','clips:0'],durations()),/变化/);
  assert.throws(()=>apply(structuredClone(seq),rows,keys,durations()),/变化/);
  const before=structuredClone(seq);
  sources.result={...movie,id:'different'};
  assert.throws(run,/变化/);
  sources.result=movie;
  history.result=[movie];
  assert.throws(run,/变化/);
  history.result=[old,movie];
  rows[2].to.url=asset('3');
  assert.throws(run,/变化/);
  rows[2].to.url=movie.url;
  assert.deepEqual(seq,before);
  seq.clips[1].start=.75;
  assert.throws(run,/变化/);
  seq.clips[1]=before.clips[1];
  assert.throws(run,/变化/);
});

test('fork review follows only mapped nodes across tracks and can rebind a locked, identical take',()=>{
  const {seq}=scene(),before=structuredClone(seq);
  const mapped=new Map([['result','fork-video'],['still','fork-image'],['audio','fork-audio']]);
  let calls=0;
  const targets=()=>{calls++;return new Map(mapped);};
  const lookups=[],histories=[];
  const resolve=id=>{
    lookups.push(id);
    return structuredClone({'fork-video':movie,'fork-image':photo,'fork-audio':dub}[id]);
  };
  const takes=id=>{
    histories.push(id);
    return structuredClone({'fork-video':[old,movie],'fork-image':[photo,still],'fork-audio':[dub]}[id]);
  };
  const rows=list(seq,resolve,takes,targets);
  assert.equal(calls,1);
  assert.deepEqual(lookups,['fork-image','fork-video','fork-audio']);
  assert.deepEqual(histories,lookups);
  assert.deepEqual(rows.map(r=>[r.key,r.originNodeId,r.targetNodeId,r.sameTake,r.rewired]),[
    ['clips:0','still','fork-image',true,false],
    ['audio:0','audio','fork-audio',false,true],
    ['clips:1','result','fork-video',false,false],
    ['overlays:0','result','fork-video',false,false],
    ['cutaways:0','result','fork-video',false,false],
  ]);
  const keys=rows.map(r=>r.key);
  assert.throws(()=>apply(seq,rows,keys,durations().set(movie.url,7.9)),/替换镜头.*8 秒/);
  const next=apply(seq,rows,keys.filter(k=>k!=='overlays:0'),durations());
  assert.equal(calls,3);
  assert.deepEqual(next.clips[0],{...seq.clips[0],originNodeId:'fork-image'});
  for(const [track,index,originNodeId,to] of [['clips',1,'fork-video',movie],['audio',0,'fork-audio',dub],
    ['cutaways',0,'fork-video',movie]]){
    assert.deepEqual(next[track][index],{...seq[track][index],originNodeId,assetId:to.id,
      sourceDuration:durations().get(to.url),url:to.url,name:to.name});
  }
  assert.equal(next.overlays,seq.overlays);
  for(const i of [2,3])assert.equal(next.clips[i],seq.clips[i]);
  assert.deepEqual(list(next,resolve,takes,targets).map(r=>r.key),['overlays:0']);
  assert.deepEqual(seq,before);
});

test('a new origin drives subsequent syncs even if the fork starts from the same media',()=>{
  const seq={clips:[clip('take','a'),clip('alias','b'),clip('unrelated','c')]};
  seq.clips[0].name='剪辑时自定的名称';
  delete seq.clips[0].sourceDuration;
  const targets=()=>new Map([['a','fork-a'],['b','fork-b']]);
  const alias={...old,id:'alias'};
  const resolve=id=>id==='fork-a'?old:alias;
  const rows=list(seq,resolve,()=>[old,alias],targets);
  assert.deepEqual(rows.map(r=>[r.sameTake,r.rewired]),[[true,false],[false,false]]);
  assert.throws(()=>apply(seq,rows,['clips:0'],new Map([[old.url,1]])),/需要到/);
  const next=apply(seq,rows,['clips:0','clips:1'],new Map([[old.url,12]]));
  assert.deepEqual(next.clips[0],{...seq.clips[0],originNodeId:'fork-a'});
  assert.equal(next.clips[1].assetId,'alias');
  assert.equal(next.clips[2],seq.clips[2]);
  const sync=list(next,id=>id==='fork-a'?movie:id==='fork-b'?alias:old,()=>[old,movie]);
  assert.deepEqual(sync.map(r=>r.key),['clips:0']);
  assert.equal(apply(next,sync,['clips:0'],durations()).clips[0].originNodeId,'fork-a');
});

test('fork review rejects stale mappings even if two copies resolve to identical versions',()=>{
  const {seq}=scene(),before=structuredClone(seq);
  const map=new Map([['result','new']]);
  let current=movie,history=[old,movie];
  const rows=list(seq,()=>current,()=>history,()=>map);
  const run=()=>apply(seq,rows,['clips:1'],durations());
  map.set('result','other-copy');
  assert.throws(run,/变化/);
  map.clear();
  assert.throws(run,/变化/);
  map.set('result','new');
  current=old;
  assert.throws(run,/变化/);
  current=movie;
  history=[movie];
  assert.throws(run,/变化/);
  assert.deepEqual(seq,before);
});

test('fork review never falls back to the original on missing, invalid or incompatible targets',()=>{
  const {seq}=scene();
  assert.deepEqual(list(seq,()=>assert.fail(),()=>assert.fail(),()=>new Map()),[]);
  for(const targets of [new Map(),()=>null,()=>({}),()=>new Map([['result','result']]),
    ()=>new Map([['result',' ']]),()=>new Map([[null,'target']])]){
    assert.throws(()=>list(seq,()=>movie,()=>[],targets),/映射/);
  }
  for(const target of [null,still,{...movie,url:'https://example.invalid/a.mp4'}]){
    const rows=list(seq,id=>id==='new'?target:movie,()=>[old],()=>new Map([['result','new']]));
    assert.equal(rows.length,3);
    assert.ok(rows.every(row=>row.issue&&!row.sameTake&&row.targetNodeId==='new'));
    assert.throws(()=>apply(seq,rows,['clips:1'],durations()),/缺失|类型|地址/);
  }
});
