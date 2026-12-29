import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/captions.js';
import '../web/cue-plan.js';
import '../web/retime-plan.js';

test('subtitle boundaries use exact milliseconds and match the renderer',()=>{
  const {frameAt}=globalThis.YukiiCaptions;
  assert.equal(frameAt(.14,50),7);
  assert.equal(frameAt(2.01,24),49);
  assert.equal(frameAt(3.541,24),85);
  assert.equal(frameAt(3.542,24),86);
  assert.equal(frameAt(600,60),36000);
});

const {plan}=globalThis.YukiiRetimePlan;
const {measure}=globalThis.YukiiTransitions;
const cue=(id,start,end)=>({id,text:id,start,end,style:'gold',position:'middle'});
const shot=(id,duration=1)=>({id,kind:'image',duration,fit:'cover',camera:[{t:0,x:.5,y:0,zoom:2}]});
const sequence=()=>({
  captions:[cue('a',0,.5),cue('b',1,1.25),cue('c',1.5,2),cue('d',4,5)],captionsHidden:true,
  clips:[shot('left'),shot('one'),shot('two'),shot('right')],fps:24,width:1280,height:720,
  overlays:[{at:1,duration:2}],audio:[{at:.5,duration:3}],cutaways:[{at:3,duration:1}],
  workArea:{first:10,end:20}
});
const move={first:1,last:2,startMs:1250,endMs:2250};
const times=seq=>seq.captions.map(c=>[c.start,c.end]);
const spans=seq=>measure(seq.clips,seq.fps).spans;

test('move and stretch preserve gaps proportionally and never alias or mutate unrelated edits',()=>{
  const input=sequence(),snapshot=structuredClone(input);
  const moved=plan(input,move);
  assert.equal(moved.changed,true);
  assert.deepEqual(times(moved.sequence),[[0,.5],[1.25,1.5],[1.75,2.25],[4,5]]);
  const {sequence:out}=plan(input,{...move,startMs:500,endMs:2501});
  assert.deepEqual(times(out),[[0,.5],[.5,1],[1.501,2.501],[4,5]]);
  assert.deepEqual({...out,captions:input.captions},input);
  for(const [i,c] of out.captions.entries())
    assert.deepEqual({...c,start:input.captions[i].start,end:input.captions[i].end},input.captions[i]);
  out.clips[0].camera[0].zoom=4;
  out.captions[0].text='edit';
  out.audio[0].at=0;
  assert.deepEqual(input,snapshot);
  assert.equal(plan(input,{...move,startMs:1000,endMs:2000}).changed,false);
});

test('single caption, no visuals, and exact millisecond limits are supported',()=>{
  const input={captions:[cue('solo',.1,.2)]};
  const result=plan(input,{first:0,last:0,startMs:599950,endMs:600000});
  assert.deepEqual(result.sequence.captions,[cue('solo',599.95,600)]);
  assert.equal(result.changed,true);
});

test('invalid indices, time bounds, compression, overlaps, and duplicate IDs fail atomically',()=>{
  const input=sequence(),snapshot=structuredClone(input);
  for(const changes of [
    {first:-1},{last:4},{first:'1'},{last:false},{last:1.5},{last:0},{startMs:NaN},{startMs:-1},
    {startMs:1250.3},{endMs:Infinity},{endMs:600001},{startMs:2250},{endMs:100},{endMs:'3000'}
  ])assert.throws(()=>plan(input,{...move,...changes}),/字幕|校时/);
  for(const changes of [{startMs:499},{endMs:4001}])
    assert.throws(()=>plan(input,{...move,...changes}),/重叠/);
  assert.throws(()=>plan(input,{...move,endMs:1400}),/0.05/);
  assert.throws(()=>plan({captions:[cue('x',0,1),cue('x',1,2)]},move),/重复/);
  assert.throws(()=>plan({},move),/字幕/);
  assert.deepEqual(input,snapshot);
});

test('interior fit keeps both outer boundaries, preserves original shots, and switches at ceil frames',()=>{
  const input=sequence(),snapshot=structuredClone(input);
  const range={...move,startMs:1010,endMs:2010,clipStart:1};
  const {sequence:out,changed}=plan(input,range);
  assert.equal(changed,true);
  assert.deepEqual(spans(out).map(s=>s.endFrame),[24,37,72,96]);
  assert.deepEqual(out.clips.map(c=>c.duration),[1,.541667,1.458333,1]);
  assert.deepEqual(out.clips.map((c,i)=>({...c,duration:input.clips[i].duration})),input.clips);
  assert.deepEqual({...out,clips:input.clips,captions:input.captions},input);
  assert.deepEqual(input,snapshot);
  assert.equal(plan(out,range).changed,false);
  // A sub-frame adjustment that already lands on the right cut needs no rewrite.
  out.clips[1].duration=.541;
  out.clips[2].duration=1.459;
  assert.deepEqual(plan(out,range),{sequence:out,changed:false});
});

test('fit alone is a change and the last shot can extend or shrink the movie',()=>{
  const input=sequence();
  input.clips.pop();
  const range={...move,startMs:1000,endMs:2000,clipStart:1};
  const fitted=plan(input,range);
  assert.equal(fitted.changed,true);
  assert.deepEqual(fitted.sequence.captions,input.captions);
  assert.deepEqual(spans(fitted.sequence).map(s=>s.endFrame),[24,36,48]);
  const extended=plan(input,{...range,endMs:3501}).sequence;
  assert.deepEqual(spans(extended).map(s=>s.endFrame),[24,55,85]);
  assert.deepEqual(extended.audio,input.audio);
  assert.deepEqual(extended.cutaways,input.cutaways);
  assert.deepEqual(extended.overlays,input.overlays);
});

test('selection must cover stills only, including neither incoming nor outgoing transitions',()=>{
  for(const clipStart of [-1,3,1.5,'1',false])
    assert.throws(()=>plan(sequence(),{...move,clipStart}),/连续图片数量不足/);
  for(const i of [1,2,3]){
    const input=sequence();
    input.clips[i].transition={duration:.25,type:'dissolve'};
    assert.throws(()=>plan(input,{...move,clipStart:1}),/转场/);
  }
  const input=sequence();
  input.clips[2].kind='video';
  assert.throws(()=>plan(input,{...move,clipStart:1}),/静态图片/);
  assert.deepEqual(plan(input,move).sequence.clips,input.clips);
  const unaffected=sequence();
  unaffected.clips[0].kind='video';
  unaffected.clips[1].transition={duration:.25,type:'dissolve'};
  const out=plan(unaffected,{...move,startMs:1800,endMs:2300,clipStart:2}).sequence;
  assert.deepEqual(spans(out).map(s=>s.endFrame),[24,42,50,56]);
});

test('the bounds of a previously fitted range refer to visible frames, not raw seconds',()=>{
  const input=sequence();
  input.clips=[shot('lead',2.041667),shot('still',.988333),shot('remainder')];
  input.captions=[cue('a',0,2),cue('b',2.01,2.99)];
  const range={first:1,last:1,startMs:2010,endMs:3040,clipStart:1};
  const {sequence:out}=plan(input,range);
  assert.equal(out.captions[1].end,3.04);
  assert.deepEqual(out.clips,input.clips);
  assert.throws(()=>plan(input,{...range,startMs:2000}),/首句/);
  assert.throws(()=>plan(input,{...range,endMs:3042}),/末句/);
  input.clips.pop();
  const tail=plan(input,{...range,endMs:4000}).sequence;
  assert.deepEqual(spans(tail).map(s=>s.endFrame),[49,96]);
});

test('existing fades survive an exact fit and block a shorter shot without clamping',()=>{
  const input=sequence(),range={...move,clipStart:1};
  Object.assign(input.clips[1],{fadeIn:.4,fadeOut:.35});
  assert.deepEqual(plan(input,range).sequence.clips[1],{...input.clips[1],duration:.75});
  input.clips[1].fadeOut=.350001;
  const snapshot=structuredClone(input);
  assert.throws(()=>plan(input,range),/淡入与淡出/);
  assert.deepEqual(input,snapshot);
});

test('out-of-bounds times, frame overflow and impossible cuts are rejected',()=>{
  const input=sequence(),snapshot=structuredClone(input);
  assert.throws(()=>plan(input,{...move,startMs:958,clipStart:1}),/首句/);
  assert.throws(()=>plan(input,{...move,endMs:3001,clipStart:1}),/末句/);
  assert.throws(()=>plan({...input,fps:1},{...move,clipStart:1}),/帧率/);
  assert.deepEqual(input,snapshot);
  input.clips[2].duration=1.01;
  assert.throws(()=>plan(input,{...move,endMs:3010,clipStart:1}),/末句/);
  // A caption ending at 1.05 s still needs frame 25, the next shot's first frame.
  const small={fps:24,clips:[shot('1',.5),shot('2',.55),shot('3')],
    captions:[cue('x',0,1),cue('y',1,1.05)]};
  assert.throws(()=>plan(small,{first:0,last:1,startMs:0,endMs:1050,clipStart:0}),/末句/);
});

test('64 tightly spaced cues after fractional lead-ins stay on their display frames',()=>{
  const captions=Array.from({length:64},(_,i)=>cue(String(i),i/20,(i+1)/20));
  for(const fps of [24,25,30,50,60]){
    const input={fps,captions,clips:[shot('lead',1.033333),...captions.map(c=>shot(c.id))]};
    const out=plan(input,{first:0,last:63,startMs:1040,endMs:4240,clipStart:1}).sequence;
    assert.ok(out.clips.every(c=>c.duration>=.05));
    assert.deepEqual(spans(out).slice(1).map(s=>s.endFrame),
      captions.map((_,i)=>Math.ceil((1090+i*50)*fps/1000)));
  }
});
