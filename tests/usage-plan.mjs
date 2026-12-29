import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/replace.js';
import '../web/usage-plan.js';
import {usageAssets} from '../web/library.js';

const {list,replace}=globalThis.YukiiUsagePlan;
const saved=key=>'/api/assets/'+key.repeat(64);
const generated=(key,ext)=>'/outputs/'+key.repeat(32)+'.'+ext;
const movie={id:'take',kind:'video',name:'湖面',url:generated('a','mp4')};
const still={id:'still',kind:'image',name:'蓝调',url:generated('b','png')};
const sound={id:'music',kind:'audio',name:'风声',url:saved('c')};
const candidate={kind:'video',name:'岸边',url:saved('d'),id:'new',originNodeId:'new-view'};

test('library resolves an off-screen take by exact version, never by identical bytes alone',()=>{
  const result={id:'result',type:'result',current:candidate,history:[movie,candidate]};
  const doc={assets:[movie,candidate],nodes:[result],assetInfo:{[movie.url]:{name:'片头'}}};
  const resolve=()=>usageAssets(doc,(_,node)=>node.current,'video',n=>n.history)
    .find(a=>a.url===movie.url);
  assert.deepEqual(resolve(),{...movie,name:'片头',originNodeId:'result'});
  const duplicate={...movie,id:'same-file-other-version'};
  result.history=[duplicate,candidate];
  assert.equal(resolve().originNodeId,undefined);
  result.history.push(movie);
  assert.equal(resolve().originNodeId,'result');
  doc.nodes.push({...result,id:'other-result'});
  assert.equal(resolve().originNodeId,undefined);
  result.current=duplicate;
  assert.equal(resolve().originNodeId,'result');
  assert.equal(resolve().id,duplicate.id);
  doc.nodes[1].current=movie;
  assert.equal(resolve().originNodeId,undefined);
});

test('a clip with no remaining canvas node or library record can still be a source',()=>{
  const doc={nodes:[],assets:[],timeline:{audio:[clip(sound,'room')]}};
  const [found]=usageAssets(doc,()=>null,'audio');
  assert.deepEqual(found,{...sound,originNodeId:undefined});
  assert.deepEqual(usageAssets(doc,()=>null,'video'),[]);
});

function clip(asset,id,extra={}){
  return {id,assetId:asset.id,name:asset.name,kind:asset.kind,url:asset.url,originNodeId:'old-view',
    start:0,duration:2,...(asset.kind==='image'?{}:{sourceDuration:10}),...extra};
}

function scene(){
  return {
    fps:24,width:1280,height:720,workArea:{first:3,end:24},
    clips:[
      clip(still,'start'),
      clip(movie,'main',{name:'局部镜头',assetId:'other',start:.25,speed:2,fit:'cover',
        transition:{type:'dissolve',duration:.5},fadeIn:.2,fadeOut:.25,muted:true,volume:.5,
        camera:[{t:0,x:.3,y:.3,zoom:1},{t:1,x:.5,y:.7,zoom:1.25}]}),
      clip(movie,'tail',{transition:{type:'wipeleft',duration:.25},speed:.5,originNodeId:'other-view'})
    ],
    overlays:[
      clip(movie,'late',{at:6,x:.25,y:.6,scale:.3,opacity:.4,start:6}),
      clip(movie,'corner',{at:1.5,x:0,y:.25,scale:.5,opacity:1,start:.125,duration:.4})
    ],
    cutaways:[
      clip(movie,'crossing',{at:5,duration:1,speed:2.5,start:2}),
      clip(movie,'locked',{at:1/24,duration:1/24,disabled:true})
    ],
    audio:[clip(sound,'wind',{at:.01,start:.25,speed:.5,volume:.7,fadeOut:.4})],
    captions:[{id:'title',start:.1,end:1,text:'岸边',position:'bottom',style:'gold'}]
  };
}

test('URL and kind determine identity across tracks, preserving timeline indices and stable time ordering',()=>{
  const seq=scene(),before=structuredClone(seq);
  const rows=list(seq,movie);
  assert.deepEqual(rows.map(r=>r.key),['cutaways:1','clips:1','overlays:1','clips:2','cutaways:0','overlays:0']);
  assert.deepEqual(rows[1],{key:'clips:1',index:1,track:'clips',id:'main',name:'局部镜头',
    first:36,end:84,at:1.5,duration:2,start:.25,speed:2,required:4.25,
    muted:true,disabled:false,outside:false});
  assert.deepEqual(rows.map(({first,end})=>[first,end]),[[1,2],[36,84],[36,46],[78,126],[120,144],[144,192]]);
  assert.deepEqual(rows.map(r=>r.required),[.041667,4.25,.525,1,4.5,8]);
  assert.equal(rows[0].disabled,true);
  assert.equal(rows[0].outside,false);
  assert.equal(rows[4].outside,false,'partial overlap with the picture tail still counts');
  assert.equal(rows[5].outside,true);
  assert.deepEqual(list(seq,{...movie,id:'different',originNodeId:'new-source'}),rows);
  assert.deepEqual(list(seq,{...movie,kind:'image'}),[]);
  assert.deepEqual(list(seq,{...movie,url:candidate.url}),[]);
  assert.deepEqual(seq,before);
  assert.deepEqual(list(null,movie),[]);
  assert.deepEqual(list({},movie),[]);
});

test('source frame boundaries retain half-frame ties, sub-frame sums and layers beyond an empty picture track',()=>{
  const seq={fps:30,clips:[clip(movie,'a',{duration:.766667/2,speed:2})],
    overlays:[clip(movie,'pip',{at:.1,duration:.2})],
    cutaways:[clip(movie,'left',{at:2/60,duration:3/60}),clip(movie,'right',{at:5/60,duration:3/60})]};
  assert.deepEqual(list(seq,movie).map(r=>[r.id,r.first,r.end]),[
    ['a',0,11],['left',1,2],['right',2,4],['pip',3,9]
  ]);
  seq.clips=[];
  assert.ok(list(seq,movie).every(r=>r.outside));
  const audio=list({fps:24,audio:scene().audio},sound)[0];
  assert.deepEqual([audio.first,audio.end,audio.at,audio.outside],[0,49,.01,true]);
});

test('only selected uses and their track arrays are copied, without changing cut, grades or sources elsewhere',()=>{
  const seq=scene(),before=structuredClone(seq);
  const keys=['overlays:1','clips:1','cutaways:1'];
  const next=replace(seq,movie,keys,{...candidate,params:{fps:8},path:'ignored'},5.0000004);
  assert.notEqual(next,seq);
  for(const track of ['clips','overlays','cutaways']){
    assert.notEqual(next[track],seq[track]);
    for(const [index,c] of seq[track].entries()){
      const n=next[track][index];
      if(index!==1)assert.equal(n,c);
      else assert.deepEqual(n,{...c,assetId:'new',originNodeId:'new-view',url:candidate.url,name:'岸边',sourceDuration:5});
    }
  }
  for(const field of ['workArea','captions','audio'])assert.equal(next[field],seq[field]);
  assert.equal(list(next,movie).length,3);
  assert.equal(list(next,candidate).length,3);
  next.clips[1].camera[0].zoom=3;
  next.clips[1].transition.type='wipeleft';
  assert.deepEqual(seq,before);
});

test('replacement never shortens clips; a hidden, off-screen or partially covered use can reject the entire batch',()=>{
  const seq=scene(),before=structuredClone(seq);
  const run=(key,seconds)=>replace(seq,movie,new Set(['overlays:1',key]),candidate,seconds);
  assert.throws(()=>run('overlays:0',7.9),/画中画第 1 个片段.*8 秒.*7\.9 秒/);
  assert.throws(()=>run('cutaways:0',4.49),/替换镜头第 1 个片段.*4\.5 秒/);
  assert.throws(()=>run('clips:1',4.2499994),/画面轨第 2 个片段.*4\.25 秒/);
  assert.equal(run('clips:1',4.2499997).clips[1].sourceDuration,4.25);
  assert.deepEqual(seq,before);
  seq.cutaways[1].start=4;
  assert.throws(()=>run('cutaways:1',4),/替换镜头第 2 个片段.*4\.041667 秒/);
});

test('one-frame and slow replacement shots permit sub-50ms sources, unlike regular clips',()=>{
  const seq={fps:60,clips:[clip(movie,'base',{duration:.05,speed:.25})],
    cutaways:[clip(movie,'insert',{at:1/60,duration:1/60,speed:.25})]};
  const [regular,one]=list(seq,movie);
  assert.equal(regular.required,.05);
  assert.deepEqual([one.first,one.end,one.required],[1,2,.004167]);
  const edit=replace(seq,movie,['cutaways:0'],candidate,1/240);
  assert.equal(edit.cutaways[0].sourceDuration,.004167);
  assert.throws(()=>replace(seq,movie,['clips:0'],candidate,.049),/0\.05/);
});

test('audio replacement preserves speed, volume and fades and clears stale origin and asset IDs',()=>{
  const seq=scene();
  const c=seq.audio[0];
  const [usage]=list(seq,sound);
  assert.equal(usage.required,1.25);
  assert.equal(usage.outside,false);
  const other={kind:'audio',url:saved('5'),name:'海风'};
  assert.throws(()=>replace(seq,sound,[usage.key],other,1.2),/音频轨.*1\.25 秒/);
  const next=replace(seq,sound,[usage.key],other,2.12345678);
  const {assetId,originNodeId,...rest}=c;
  assert.deepEqual(next.audio[0],{...rest,url:other.url,name:'海风',sourceDuration:2.123457});
  assert.equal(next.clips,seq.clips);
});

test('image references need no measured duration and gain no source duration',()=>{
  const seq={fps:24,clips:[clip(still,'still')],overlays:[clip(still,'layer',{at:0})],
    cutaways:[clip(still,'shot',{at:.75,duration:.4})]};
  const rows=list(seq,still);
  assert.ok(rows.every(r=>r.required===0&&r.speed===1));
  const next=replace(seq,still,rows.map(r=>r.key),{kind:'image',url:generated('9','png'),name:'白昼'},null);
  for(const {track,index} of rows){
    assert.equal(next[track][index].name,'白昼');
    for(const key of ['assetId','originNodeId','sourceDuration'])assert.ok(!Object.hasOwn(next[track][index],key));
  }
});

test('reject empty, duplicate, mismatched or stale keys, invalid metadata, paths and measured durations',()=>{
  const seq=scene(),before=structuredClone(seq);
  const keys=['clips:1'];
  for(const bad of [null,[],new Set(),'clips:1',['clips:1','clips:1'],['clips:1','clips:2','audio:0'],
    ['clips:0'],['clips:01'],['overlays:99'],['__proto__:1']])
    assert.throws(()=>replace(seq,movie,bad,candidate,12),/片段|引用/);
  for(const seconds of [null,NaN,Infinity,-1,0,1e9+1,'6'])
    assert.throws(()=>replace(seq,movie,keys,candidate,seconds),/时长/);
  for(const fields of [{kind:'audio'},{url:movie.url},{id:3},{name:{}},{originNodeId:true},
    {url:still.url},{url:saved('z')},{url:'https://example.org'+candidate.url},{url:candidate.url+'?v=1'}]){
    assert.throws(()=>replace(seq,movie,keys,{...candidate,...fields},10),/素材|类型/);
  }
  for(const url of ['/exports/','/outputs/exports/'].map(prefix=>prefix+'7'.repeat(32)+'.mp4'))
    assert.throws(()=>replace(seq,movie,keys,{...candidate,url},12),/成片/);
  assert.throws(()=>replace(seq,still,['clips:0'],{...still,url:generated('1','input.png')},null),/输入副本/);
  assert.deepEqual(seq,before);
});
