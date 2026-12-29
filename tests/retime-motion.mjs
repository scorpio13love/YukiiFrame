import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/captions.js';
import '../web/cue-plan.js';
import '../web/retime-plan.js';

const {plan}=globalThis.YukiiRetimePlan;
const {measure,validate,midpoint}=globalThis.YukiiTransitions;
const cue=(id,start,end)=>({id,text:id,start,end,position:'middle',style:'box'});
const still=(id,duration)=>({id,kind:'image',duration});
const video=(id,duration)=>({id,kind:'video',duration,start:1.25,sourceDuration:12,
  fit:'cover',camera:[{t:0,x:0,y:1,zoom:1},{t:1,x:.5,y:.8,zoom:2}],
  muted:false,volume:.65,fadeIn:.1,fadeOut:.1});
const fade=(duration=.5,type='dissolve')=>({transition:{type,duration}});
const mixed=()=>({
  fps:24,captions:[cue('a',.25,.625),cue('b',1.25,2),cue('c',2.75,3.25)],
  clips:[still('A',1.5),{...video('B',2),speed:1.5,...fade()},{...still('C',.75),...fade(.5,'wipeleft')}],
  audio:[{duration:7}],cutaways:[{at:1,duration:1}],overlays:[{at:2,duration:.5}]
});
const range={first:0,last:2,startMs:250,endMs:4750,clipStart:0,adaptMotion:true};
const spans=seq=>measure(seq.clips,seq.fps).spans;
const mid=(seq,i)=>Math.round(midpoint(spans(seq),i,seq.fps)*seq.fps);

test('mixed sequence locks source in/out while moving both neighboring transition midpoints',()=>{
  const original=mixed(),snapshot=structuredClone(original);
  const {sequence:out,changed}=plan(original,range);
  assert.equal(changed,true);
  assert.deepEqual([mid(out,1),mid(out,2)],[42,96]);
  assert.deepEqual(out.clips.map(c=>c.duration),[2,2.75,1]);
  assert.deepEqual(out.clips[1],{...original.clips[1],duration:2.75,speed:3/2.75});
  assert.equal(out.clips[1].duration*out.clips[1].speed,3);
  assert.deepEqual(out.clips[2].transition,original.clips[2].transition);
  assert.deepEqual({...out,captions:original.captions,clips:original.clips},original);
  assert.deepEqual(original,snapshot);
  assert.deepEqual(plan(out,range),{sequence:out,changed:false});
  assert.deepEqual(plan(out,{...range,endMs:3250}).sequence,original);
});

test('old mode remains still-only and caption-only edits cannot retime video',()=>{
  for(const adaptMotion of [false,undefined,1,'true'])
    assert.throws(()=>plan(mixed(),{...range,adaptMotion}),/转场|图片/);
  assert.deepEqual(plan(mixed(),{...range,clipStart:null}).sequence.clips,mixed().clips);
  assert.throws(()=>plan(mixed(),{...range,clipStart:1}),/镜头数量/);
  const invalid=mixed();
  invalid.clips[0].kind='audio';
  assert.throws(()=>plan(invalid,range),/视频和图片/);
});

test('partial ranges preserve outside transitions exactly and constrain captions by their midpoint',()=>{
  const input={fps:24,clips:[still('left',2),{...video('a',2),...fade()},
    {...still('b',2),...fade(.25,'wiperight')},{...still('right',2),...fade()}],
    captions:[cue('a',1.75,2.5),cue('b',3,5.5)]};
  const edit={...range,first:0,last:1,clipStart:1,startMs:1750,endMs:5000};
  const out=plan(input,edit).sequence;
  assert.deepEqual([mid(input,1),mid(input,3)],[42,120]);
  assert.deepEqual([mid(out,1),mid(out,3)],[42,120]);
  assert.equal(mid(out,2),Math.ceil(out.captions[1].start*24));
  assert.equal(spans(out)[1].first,spans(input)[1].first);
  assert.equal(spans(out)[2].endFrame,spans(input)[2].endFrame);
  assert.deepEqual([out.clips[0],out.clips[3]],[input.clips[0],input.clips[3]]);
  assert.throws(()=>plan(input,{...edit,startMs:1700}),/首句/);
  assert.throws(()=>plan(input,{...edit,endMs:5001}),/末句/);
});

test('hard cuts ceil the next cue; speed limits are inclusive without trimming or changing start',()=>{
  const input={fps:24,clips:[video('x',1),video('y',1)],
    captions:[cue('x',0,.8),cue('y',1.01,2)]};
  const out=plan(input,{...range,startMs:0,endMs:2000,last:1}).sequence;
  assert.equal(spans(out)[1].first,25);
  assert.equal(spans(out)[1].endFrame,48);
  for(const c of out.clips){
    assert.ok(Math.abs(c.duration*c.speed-1)<1e-12);
    assert.equal(c.start,1.25);
  }
  const single={fps:24,clips:[video('x',1)],captions:[cue('x',0,1)]};
  const retime=endMs=>plan(single,{...range,startMs:0,endMs,last:0}).sequence.clips[0];
  assert.equal(retime(250).speed,4);
  assert.equal(retime(249).speed,4,'249 and 250 ms both end at frame 6');
  assert.equal(retime(249).duration,.25);
  assert.equal(retime(4000).speed,.25);
  assert.throws(()=>retime(200),/速度/);
  assert.throws(()=>retime(4100),/速度/);
  assert.equal(single.clips[0].speed,undefined);
});

test('an adjacent shot can move within its frame to keep a fixed tail and source out-point',()=>{
  const input={fps:24,clips:[still('a',1),video('b',1),still('c',1)],
    captions:[cue('a',0,.7),cue('b',1.76,2)]};
  const settings={...range,first:0,last:1,startMs:0,endMs:2000};
  // A cut at 43/24 would leave only 0.2083 s for a 0.91 s source.
  // The earliest edge of that frame leaves just enough time at 4x.
  input.clips[1].speed=.91;
  const out=plan(input,settings).sequence;
  assert.equal(spans(out)[1].first,43);
  assert.equal(spans(out)[2].first,48);
  assert.ok(out.clips[1].speed<=4);
  assert.ok(Math.abs(out.clips[1].duration*out.clips[1].speed-.91)<1e-10);
  assert.deepEqual(out.clips[2],input.clips[2]);
  assert.deepEqual(plan(out,settings),{sequence:out,changed:false});
});

test('bad source metadata, fade overflow, and insufficient clean transition body fail atomically',()=>{
  for(const patch of [{speed:0},{speed:'2'},{speed:4.01},{start:-.01},{start:86401},
    {sourceDuration:4.249},{sourceDuration:Infinity},{sourceDuration:null}]){
    const input=mixed();
    Object.assign(input.clips[1],patch);
    assert.throws(()=>plan(input,range),/速度|原片/);
  }
  const input=mixed(),before=structuredClone(input);
  assert.throws(()=>plan(input,{...range,endMs:1000}),/转场/);
  assert.deepEqual(input,before);
  input.clips[1].fadeIn=1.8;
  assert.throws(()=>plan(input,{...range,endMs:2500}),/淡入与淡出/);
});

test('odd and fractional overlaps preserve seconds and align at common frame rates',()=>{
  for(const fps of [24,25,30,50,60]){
    for(const seconds of [.1,.125,.2,.25,.333333,.375,.41,.5,.500001]){
      const input=mixed();
      input.fps=fps;
      Object.assign(input.clips[1],fade(seconds));
      Object.assign(input.clips[2],fade(.3,'wiperight'));
      const options={...range,startMs:333,endMs:4850};
      const out=plan(input,options).sequence;
      assert.equal(validate(out.clips,fps),'');
      for(const i of [1,2]){
        assert.equal(mid(out,i),YukiiCaptions.frameAt(out.captions[i].start,fps));
        assert.deepEqual(out.clips[i].transition,input.clips[i].transition);
      }
      assert.equal(spans(out).at(-1).endFrame,YukiiCaptions.frameAt(4.85,fps));
      assert.ok(Math.abs(out.clips[1].duration*out.clips[1].speed-3)<1e-12);
      assert.deepEqual(plan(out,options),{sequence:out,changed:false});
    }
  }
});

test('repeated changes preserve nonintegral source duration and do not accumulate endpoint drift',()=>{
  const clip={...video('third',2/3),speed:3,sourceDuration:3.25};
  const input={fps:30,clips:[clip],captions:[cue('third',0,.666)]};
  let sequence=input;
  for(let i=0;i<120;i++){
    const endMs=[666,2100,900,500,8000][i%5];
    const edit={...range,startMs:0,endMs,last:0};
    const next=plan(sequence,edit);
    if(!i)assert.deepEqual(next,{sequence:input,changed:false});
    sequence=next.sequence;
    const shot=sequence.clips[0];
    assert.ok(Math.abs(shot.start+shot.duration*shot.speed-3.25)<1e-12);
    assert.equal(shot.start,1.25);
    assert.equal(spans(sequence)[0].endFrame,Math.ceil(endMs*30/1000));
    assert.deepEqual(plan(sequence,edit),{sequence,changed:false});
  }
});
