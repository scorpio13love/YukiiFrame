import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/captions.js';
import '../web/cue-plan.js';

const {plan}=globalThis.YukiiCuePlan;
const image={kind:'image'},audio={kind:'audio'},video={kind:'video'};
const cue=(id,start,end)=>({id,start,end,text:id,position:'bottom',style:'plain'});
const two=[cue('dawn',.25,.625),cue('dusk',1.01,1.5)];

test('cue fit keeps the lead-in, spans pauses, and aligns to the first visible subtitle frame',()=>{
  const items=[image,audio,image];
  const {track,durations,cues,error}=plan(items,{captions:two});
  assert.equal(error,'');
  assert.equal(track,null);
  assert.deepEqual(cues,two);
  assert.deepEqual(durations,[1.041667,.458333]);
  const {spans,frames}=YukiiTransitions.measure(durations.map(duration=>({duration})),24);
  assert.deepEqual(spans.map(s=>s.first),[0,25]);
  assert.equal(frames,36);
  assert.deepEqual(plan(items,{fps:30},two).durations,[1.033333,.466667]);
  assert.deepEqual(plan(items,{fps:50},two).durations,[1.02,.48]);
});

test('an attached SRT is relative to this batch, never replaces the existing track or changes its visibility',()=>{
  const context={offset:1.5,audioOffset:.25,captions:[cue('old',0,.2),cue('later',4,5)],hidden:true};
  const before=structuredClone([context,two]);
  const {track,cues,durations}=plan([image,image],context,two);
  assert.deepEqual(cues,two);
  assert.deepEqual(track,[context.captions[0],cue('dawn',1.75,2.125),cue('dusk',2.51,3),context.captions[1]]);
  assert.deepEqual(durations,[1.041667,.458333]);
  assert.deepEqual(plan([audio],context,two).track[1],cue('dawn',.5,.875));
  assert.deepEqual(plan([audio,image],context).durations,[3.5]);
  assert.deepEqual([context,two],before);
});

test('caption conflicts, overflow, repeated identifiers and malformed cues block import',()=>{
  for(const [context,extra,pattern] of [
    [{captions:[cue('old',1.7,2)],offset:.5},two,/重叠/],
    [{captions:[cue('dawn',0,.1)]},two,/重复/],
    [{offset:599},two,/10 分钟/],
    [{},[],/SRT/],
    [{},[cue('x',0,.045)],/0.05/],
    [{captions:Array.from({length:64},(_,i)=>cue(String(i),i,i+.2)),offset:64},two,/64/],
  ]){
    const result=plan([image,image],context,extra);
    assert.match(result.error,pattern);
    assert.equal(result.track,null);
    assert.equal(result.durations,null);
  }
});

test('unmatched sources can still import timed captions without fitting images',()=>{
  for(const items of [[video,image],[audio],[image],[image,image,image]]){
    const result=plan(items,{},two);
    assert.equal(result.error,'');
    assert.deepEqual(result.track,two);
    assert.ok(result.reason);
    assert.equal(result.durations,null);
  }
  assert.match(plan([image],{offset:2,captions:two}).reason,/没有/);
  assert.match(plan([image,image],{fps:5},[cue('one',0,.05),cue('two',.05,.1)]).reason,/帧率/);
});

test('short cues at fractional append points remain aligned at common export rates',()=>{
  for(const fps of [24,25,30,50,60]){
    for(const offset of [.52,1.033333,2.499999,10.0002,596.75]){
      const extra=Array.from({length:64},(_,i)=>cue(String(i),i*.05,(i+1)*.05));
      const result=plan(extra.map(()=>image),{fps,offset},extra);
      assert.equal(result.error,'');
      assert.ok(result.durations,result.reason);
      const clips=[{duration:offset},...result.durations.map(duration=>({duration}))];
      assert.equal(YukiiTransitions.validate(clips,fps),'');
      const {spans}=YukiiTransitions.measure(clips,fps);
      assert.ok(result.durations.every(d=>d>=.05));
      for(const [i,c] of result.track.entries()){
        const frame=Math.ceil(Math.round(c.end*1000)*fps/1000);
        assert.equal(spans[i+1].endFrame,frame,'wrong cut at '+fps+' fps for '+c.id);
      }
    }
  }
});

test('a full ten-minute timeline cannot stretch a 50 ms shot past the hard limit',()=>{
  const extra=Array.from({length:64},(_,i)=>cue(String(i),i*.05,(i+1)*.05));
  const items=extra.map(()=>image);
  const tight=plan(items,{fps:24,offset:596.8},extra);
  assert.equal(tight.durations,null);
  assert.match(tight.reason,/帧率/);
  assert.equal(tight.track.at(-1).end,600);
  const aligned=plan(items,{fps:60,offset:596.8},extra);
  assert.deepEqual(aligned.durations,Array(64).fill(.05));
});
