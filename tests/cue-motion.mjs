import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/captions.js';
import '../web/cue-plan.js';
import '../web/retime-plan.js';

const {match,plan}=YukiiCuePlan;
const {measure,validate,midpoint}=YukiiTransitions;
const cue=(id,start,end)=>({id,start,end,text:id,position:'bottom',style:'box'});
const video=duration=>({kind:'video',duration}),image={kind:'image'},audio={kind:'audio'};
const transition={type:'dissolve',duration:.5};
const four=[cue('before',0,.25),cue('a',.4,1.5),cue('b',1.73,3.5),cue('c',3.97,4.75)];

test('a new batch keeps the adjacent cue when the previous batch snapped past the raw timestamp',()=>{
  for(const fps of [24,25,30,50,60]){
    const captions=[cue('opening',0,1.01),cue('next',1.01,2.005),cue('last',2.005,3)];
    const clips=[];
    for(const [i,c] of captions.entries()){
      const {duration:offset,frames}=measure(clips,fps);
      const context={captions,clips,offset,fps};
      assert.equal(plan([image],context).cues[0]?.id,c.id);
      const fitted=match([video(1)],context);
      assert.ok(fitted.shots,fitted.reason);
      assert.equal(fitted.cues.length,3-i);
      assert.equal(fitted.shots[0].firstFrame,frames);
      assert.equal(fitted.shots[0].endFrame,YukiiCaptions.frameAt(c.end,fps));
      clips.push({kind:'video',duration:fitted.shots[0].duration});
    }
    assert.equal(measure(clips,fps).frames,fps*3);
  }
});

test('pick later cues, retain the whole SRT, and fit mixed sources around internal transition midpoints',()=>{
  const items=[image,audio,video(4.125),audio,image];
  const snapshot=structuredClone({items,four,transition});
  const out=match(items,{fps:24},four,{first:1,transition});
  assert.equal(out.reason,'');
  assert.equal(out.error,'');
  assert.deepEqual(out.track,four);
  assert.deepEqual(out.cues,four);
  assert.deepEqual(out.shots,[
    {duration:2,speed:1,firstFrame:0,endFrame:48,cutFrame:0},
    {duration:2.75,speed:1.5,firstFrame:36,endFrame:102,cutFrame:42},
    {duration:1,speed:1,firstFrame:90,endFrame:114,cutFrame:96}
  ]);
  assert.equal(out.total,4.75);
  assert.deepEqual({items,four,transition},snapshot);
});

test('a subset of existing cues leaves previous clips and hidden captions exactly in place',()=>{
  const clips=[{duration:1},{duration:1.5,transition}];
  const captions=[cue('intro',0,1),cue('lead',2,2.1),cue('shot',2.25,3),
    cue('next',3.01,4),cue('later',4.5,5)];
  const context={fps:24,offset:2,clips,captions,hidden:true,audioOffset:.5};
  const original=structuredClone(context);
  const out=match([video(1.25),video(2)],context,null,{first:1});
  assert.equal(out.reason,'');
  assert.deepEqual(out.cues,plan([image],context).cues);
  assert.equal(out.track,null);
  assert.equal(out.total,2);
  assert.deepEqual(out.shots.map(s=>[s.firstFrame,s.cutFrame,s.endFrame]),[[48,48,73],[73,73,96]]);
  for(const [i,source] of [1.25,2].entries())
    assert.ok(Math.abs(out.shots[i].duration*out.shots[i].speed-source)<1e-12);
  assert.deepEqual(context,original);
});

test('all stills keep the old hard-cut timing; one shot never transitions from the previous batch',()=>{
  const context={offset:1.5,clips:[{duration:1.5}],fps:24,captions:[cue('intro',0,1)]};
  const extra=[cue('a',.25,.625),cue('b',1.01,1.5)];
  const items=[image,image];
  const prior=plan(items,context,extra);
  const out=match(items,context,extra);
  assert.deepEqual(out.shots.map(s=>s.duration),prior.durations);
  assert.deepEqual(out.track,prior.track);
  const one=match([video(1)],context,extra,{transition});
  assert.deepEqual(one.shots,[{duration:.625,speed:1.6,firstFrame:36,cutFrame:36,endFrame:51}]);
  assert.equal(one.total,.625);
  assert.equal(one.track.length,3);
  assert.equal(plan([video(1)],context,extra).durations,null);
});

test('fractional prefixes use cumulative absolute frame rounding across hard cuts and odd overlaps',()=>{
  for(const fps of [24,25,30,50,60]){
    for(const duration of [null,.125,.333333,.5]){
      const effect=duration?{type:'wipeleft',duration}:null;
      const clips=[{duration:1.4},{duration:.933333,transition:{type:'wiperight',duration:.3}}];
      const context={offset:2.033333,clips,fps,captions:[cue('intro',0,1)]};
      const items=[video(2),image,video(1)];
      const out=match(items,context,four,{first:1,transition:effect});
      assert.ok(out.shots,out.error||out.reason);
      const appended=out.shots.map((s,i)=>({duration:s.duration,...(i&&effect?{transition:effect}:{})}));
      const all=[...clips,...appended];
      assert.equal(validate(all,fps),'');
      const measured=measure(all,fps);
      assert.deepEqual(measured.spans.slice(0,2),measure(clips,fps).spans);
      assert.equal(out.shots[0].firstFrame,measure(clips,fps).frames);
      assert.equal(out.shots[0].cutFrame,out.shots[0].firstFrame);
      assert.equal(out.shots[2].endFrame,Math.ceil(6783*fps/1000));
      assert.ok(Math.abs(measured.duration-context.offset-out.total)<1e-9);
      for(const i of [1,2]){
        const span=measured.spans[i+2],shot=out.shots[i];
        assert.equal(shot.firstFrame,span.first);
        assert.equal(shot.endFrame,span.endFrame);
        assert.equal(shot.cutFrame,effect?Math.round(midpoint(measured.spans,i+2,fps)*fps):span.first);
        assert.equal(shot.cutFrame,Math.ceil((i===1?3763:6003)*fps/1000));
      }
    }
  }
});

test('full source range is mandatory, including exact speed extrema and subframe slack',()=>{
  const single=duration=>match([video(duration)],{},[cue('x',0,1)]);
  for(const speed of [.25,4])assert.equal(single(speed).shots[0].speed,speed);
  // A 1.01 s edited duration still ends on frame 24 and keeps the entire 4.04 s source.
  const shot=single(4.04).shots[0];
  assert.equal(shot.endFrame,24);
  assert.equal(shot.duration*shot.speed,4.04);
  assert.ok(shot.speed<=4);
  for(const length of [.2,4.2]){
    const out=single(length);
    assert.match(out.reason,/速度/);
    assert.equal(out.shots,null);
    assert.equal(out.error,'');
  }
  for(const value of [undefined,null,0,NaN,Infinity,-1,'1']){
    const out=single(value);
    assert.equal(out.shots,null);
    assert.match(out.reason,/源时长/);
    assert.equal(out.track.length,1);
  }
});

test('invalid selections, impossible overlaps and capacity fail without blocking legal subtitle import',()=>{
  for(const first of [2,-1,.5,'0',false]){
    const out=match([image,image,image],{},four,{first});
    assert.equal(out.shots,null);
    assert.ok(out.reason);
    assert.deepEqual(out.track,four);
  }
  for(const effect of [{type:'zoom',duration:.5},{...transition,duration:.01},transition]){
    const out=match([image,image],{},[cue('x',0,.1),cue('y',.1,.2)],{transition:effect});
    assert.equal(out.shots,null);
    assert.match(out.reason,/转场/);
  }
  assert.match(match([audio],{},four).reason,/画面/);
  assert.match(match([image],{clips:Array(64).fill({duration:1}),offset:64},four).reason,/64/);
  assert.match(match([image],{clips:[{duration:1}],offset:2},four).reason,/起点/);
  assert.match(match([image],{fps:5},[cue('x',.1,.15)]).reason,/帧率/);
});

test('subtitle validation errors are kept separate and no shot extends beyond 600 seconds',()=>{
  const full=match([image],{offset:599},[cue('end',0,1)]);
  assert.equal(full.shots[0].endFrame,14400);
  assert.equal(full.total,1);
  for(const context of [{offset:599.001},{captions:[cue('old',0,.1)]},{fps:0}]){
    const out=match([image],context,[cue('end',0,1)]);
    assert.ok(out.error);
    assert.equal(out.shots,null);
    assert.equal(out.track,null);
  }
});
