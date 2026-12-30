import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import {exportPlan} from '../web/export-plan.js';

function record(fps=24,clips=[2,2],workArea){
  const sequence={width:1280,height:720,fps,clips:clips.map(c=>typeof c==='number'?{duration:c}:c)};
  if(workArea!==undefined)sequence.workArea=workArea;
  return {url:'/exports/'+'a'.repeat(32)+'.mp4',created:1,sequence};
}
const frames=sample=>sample.sides.map(s=>s.frame);

test('same frame rate merges coincident markers and retains absolute and file-local frames',()=>{
  const left=record(),right=record(24,[2,2],{first:17,end:80});
  const before=structuredClone([left,right]),p=exportPlan(left,right);
  assert.equal(p.duration,63/24);
  assert.equal(p.frames,63);
  assert.deepEqual(p.at(0),{elapsed:0,sides:[{frame:17,local:17,fps:24},{frame:17,local:0,fps:24}]});
  assert.deepEqual(frames(p.at(62)),[79,79]);
  assert.deepEqual(p.markers.map(m=>m.index),[0,31]);
  assert.match(p.markers[1].label,/A.*2.*B.*2/);
  assert.deepEqual([left,right],before);
  right.sequence.workArea.first=50;
  assert.equal(p.at(0).sides[1].frame,17);
});

test('touching and disjoint project ranges still compare from the first file frame',()=>{
  const left=record(24,[2,2],{first:24,end:48});
  for(const first of [60,61]){
    const right=record(30,[3,1],{first,end:119});
    assert.equal(exportPlan(left,right),null);
    const p=exportPlan(left,right,'relative');
    assert.equal(p.duration,1);
    assert.equal(p.frames,48);
    assert.deepEqual(frames(p.at(0)),[24,first]);
    assert.deepEqual(frames(p.at(p.frames-1)),[47,first+29]);
    assert.equal(p.markers.length,first===60?1:2);
    if(first===61){
      const m=p.markers[1];
      assert.match(m.label,/B.*2/);
      assert.equal(p.at(m.index).sides[1].local,29);
    }
  }
});

test('mixed FPS project overlap starts and ends inside frames on opposite sides',()=>{
  const p=exportPlan(record(3,[2],{first:1,end:6}),record(4,[2],{first:1,end:5}));
  assert.equal(p.duration,11/12);
  assert.equal(p.frames,5);
  assert.deepEqual(Array.from({length:p.frames},(_,i)=>p.at(i)),[
    [0,1,1],[2,1,2],[4,2,2],[5,2,3],[8,3,4],
  ].map(([tick,a,b])=>({elapsed:tick/12,sides:[{frame:a,local:a-1,fps:3},{frame:b,local:b-1,fps:4}]})));
  assert.equal(p.indexAt(-12),0);
  assert.equal(p.indexAt(2/12-1e-10),0);
  assert.equal(p.indexAt(2/12),1);
  assert.equal(p.indexAt(p.duration),4);
  assert.equal(p.indexAt(12),4);
  assert.deepEqual(p.at(-1),p.at(0));
  assert.deepEqual(p.at(5),p.at(4));
});

test('one-frame work areas can intersect for less than a frame',()=>{
  const p=exportPlan(record(24,[1],{first:0,end:1}),record(30,[1],{first:1,end:2}));
  assert.equal(p.frames,1);
  assert.equal(p.duration,1/120);
  assert.deepEqual(frames(p.at(0)),[0,1]);
  assert.equal(p.indexAt(1),0);
});

test('transition starts and midpoints use absolute rounded boundaries, including partial transitions',()=>{
  // At 10 fps the first cut lands at 20 (half-even), with 5 overlapping frames.
  const clips=[2.05,{duration:2,transition:{type:'dissolve',duration:.55}},1];
  const left=record(10,clips),right=record(10,[1.7,3]);
  const p=exportPlan(left,right);
  assert.deepEqual(p.markers.map(m=>m.index),[0,15,17,35]);
  assert.match(p.markers[2].label,/A.*2.*转场中点.*B.*2/);
  left.sequence.workArea={first:16,end:35};
  const trimmed=exportPlan(left,right);
  assert.deepEqual(trimmed.markers.map(m=>m.index),[0,1]);
  assert.equal(trimmed.at(1).sides[0].frame,17);
  assert.equal(trimmed.at(1).sides[0].local,1);
});

test('ten minutes of coprime frame rates have no drift, duplicate steps or skipped frames',()=>{
  const p=exportPlan(record(59,[600]),record(60,[600]));
  assert.equal(p.duration,600);
  assert.equal(p.frames,600*(59+60-1));
  let previous=-1;
  for(let i=0;i<p.frames;i++){
    const sample=p.at(i);
    assert.equal(p.indexAt(sample.elapsed),i);
    const tick=Math.round(sample.elapsed*3540);
    assert.ok(tick>previous);
    assert.ok(tick%60===0||tick%59===0);
    assert.equal(sample.sides[0].frame,Math.floor(tick/60));
    assert.equal(sample.sides[1].frame,Math.floor(tick/59));
    previous=tick;
  }
});

test('invalid timing, format and empty tracks fail before alignment',()=>{
  for(const fps of [0,61,23.976,'24',NaN])assert.throws(()=>exportPlan(record(fps),record()),/帧率/);
  for(const [width,height] of [[63,128],[127,128],[3840,2162],[3842,64],['640',480]]){
    const right=record();
    Object.assign(right.sequence,{width,height});
    assert.throws(()=>exportPlan(record(),right),/尺寸/);
  }
  for(const area of [null,{first:0,end:97},{first:3,end:3},{first:-1,end:1},{first:.1,end:4}]){
    assert.throws(()=>exportPlan(record(),record(24,[4],area)),/区间/);
  }
  for(const clips of [[],Array(65).fill(1),[0],[.04],[-1],[NaN],[Infinity],[600,1],
    [{duration:2,kind:'audio'}],[{duration:1,transition:{type:'wipeleft',duration:.3}}]]){
    assert.throws(()=>exportPlan(record(24,clips),record()),/A 版/);
  }
  assert.throws(()=>exportPlan(record(1,[.05]),record()),/一帧/);
  assert.throws(()=>exportPlan(record(),record(),'other'),/对齐/);
});
