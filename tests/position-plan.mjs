import test from 'node:test';
import assert from 'node:assert/strict';
import {win32} from 'node:path';
import '../web/transitions.js';
import '../web/position-plan.js';

const {capture,resolve,link,parse}=globalThis.YukiiPositionPlan;
const project='0123456789abcdef'.repeat(2);
const clip=(id,duration=1)=>({id,duration,kind:'video',url:'/outputs/private.mp4',
  name:'素材名称',assetId:'secret',originNodeId:'node',start:5,speed:2});
const timeline=(fps,...clips)=>({fps,clips});
const json=value=>JSON.parse(JSON.stringify(value));

test('only the output frame, clock, shot offset and selected track/id survive JSON',()=>{
  const seq=timeline(24,clip('first'),clip('b_2-A',2));
  seq.workArea={first:0,end:10};
  const saved=capture(seq,29,seq.clips[1]);
  assert.deepEqual(json(saved),{frame:29,fps:24,anchor:'b_2-A',offset:5,selection:{track:'clips',id:'b_2-A'}});
  const moved=timeline(30,clip('b_2-A',2),clip('first'));
  const restored=resolve(moved,json(saved));
  assert.equal(restored.frame,6);
  assert.equal(restored.selected,moved.clips[0]);
  assert.notEqual(restored.selected,seq.clips[1]);
  assert.equal(resolve(timeline(24,clip('first',3),clip('b_2-A',.125)),saved).frame,74);
  assert.deepEqual(capture(seq,-1,null),{frame:0,fps:24,anchor:'first',offset:0});
  assert.deepEqual(capture(seq,72,null),{frame:71,fps:24,anchor:'b_2-A',offset:47});
});

test('transition anchors follow the dominant shot except when a participating shot is selected',()=>{
  for(const type of ['dissolve','wipeleft','wiperight']){
    const a=clip('a',2),b=clip('b',2),c=clip('c'),overlay=clip('overlay');
    b.transition={type,duration:.5};
    const seq={...timeline(24,a,b,c),overlays:[overlay]};
    // a [0,48), b [36,84), c [84,108). 50% is the first incoming-majority frame.
    for(const selected of [null,a,b,c,overlay]){
      for(let frame=0;frame<108;frame++){
        const cut=selected===a?48:selected===b?36:42;
        const expected=frame<cut?a:frame<84?b:c;
        const saved=capture(seq,frame,selected);
        assert.equal(saved.anchor,expected.id);
        assert.equal(saved.offset,frame-(expected===a?0:expected===b?36:84));
        const restored=resolve(seq,saved);
        assert.equal(restored.frame,frame);
        assert.equal(restored.selected,selected);
      }
    }
  }
});

test('absolute and relative clocks use measured boundaries and nearest-even rounding',()=>{
  const original=timeline(24,clip('a',.5625),clip('b'));
  const saved=capture(original,15,null);
  assert.deepEqual(saved,{frame:15,fps:24,anchor:'b',offset:1});
  assert.equal(resolve(timeline(12,clip('b')),saved).frame,0); // .5 rounds to 0
  assert.equal(resolve(timeline(12,clip('other')),saved).frame,8); // 7.5 rounds to 8
  assert.equal(resolve(timeline(12,clip('other',.25)),saved).frame,2);
  const moved=timeline(48,clip('prefix'),clip('b'));
  moved.clips[1].transition={type:'dissolve',duration:.25};
  assert.equal(resolve(moved,saved).frame,38);
  for(const offset of [undefined,null,-1,.25,'1',16,NaN,Infinity])
    assert.equal(resolve(moved,{...saved,offset}).frame,30);
});

test('selection is restored by identity within its track, independent of the playhead',()=>{
  const seq=timeline(24,clip('base'),clip('main'));
  seq.audio=[{...clip('music'),kind:'audio',at:10}];
  seq.overlays=[{...clip('overlay'),at:5}];
  seq.cutaways=[{...clip('cutaway'),at:3,disabled:true}];
  seq.captions=[{id:'subtitle',text:'text'}];
  for(const track of ['clips','overlays','audio','cutaways']){
    const selected=seq[track].at(-1);
    const saved=capture(seq,1,selected);
    assert.deepEqual(saved,{frame:1,fps:24,anchor:'base',offset:1,selection:{track,id:selected.id}});
    const copy=json(seq);
    assert.equal(resolve(copy,saved).selected,copy[track].at(-1));
    copy[track].push({...selected});
    assert.equal(resolve(copy,saved).selected,null);
    assert.equal(capture(copy,1,copy[track].at(-1)).selection,undefined);
    copy[track].splice(-2);
    copy[track==='audio'?'cutaways':'audio'].push(selected);
    assert.equal(resolve(copy,saved).selected,null);
  }
  for(const selected of [json(seq.clips[0]),seq.captions[0],null,{}])
    assert.equal(capture(seq,0,selected).selection,undefined);
  for(const track of ['captions','constructor','__proto__',null,{}])
    assert.equal(resolve(seq,{frame:0,fps:24,selection:{track,id:'subtitle'}}).selected,null);
});

test('ambiguous or unsafe clip IDs cannot leak through the record or move the playhead',()=>{
  const mediaPath=win32.join('X:',win32.sep,'media.mp4');
  assert.ok(win32.isAbsolute(mediaPath));
  for(const id of ['same','../tmp',mediaPath,'https://example.invalid','file name','',
    'constructor','prototype','__proto__','a'.repeat(129),null,7,{}]){
    const seq=timeline(24,clip('same'),clip(id),clip('last'));
    assert.deepEqual(capture(seq,25,seq.clips[1]),{frame:25,fps:24});
    const saved={frame:8,fps:24,anchor:id,offset:2,selection:{track:'clips',id}};
    assert.deepEqual(resolve(seq,saved),{frame:8,selected:null});
  }
});

test('empty timelines and invalid saved records produce safe defaults',()=>{
  const seq=timeline(24,clip('a'));
  const saved=capture(seq,5,seq.clips[0]);
  for(const missing of [null,{},timeline(24),timeline(24,null),timeline(1,clip('a',.05)),
    timeline(24,clip('a',NaN)),timeline(0,clip('a')),timeline('24',clip('a')),timeline(61,clip('a'))]){
    assert.equal(capture(missing,0,null),null);
    assert.deepEqual(resolve(missing,saved),{frame:0,selected:null});
  }
  for(const index of [null,undefined,'5',NaN,Infinity,.1])assert.equal(capture(seq,index,null),null);
  for(const invalid of [null,{},...[-1,36000,1.5,Infinity,'1'].map(frame=>({...saved,frame})),
    ...[0,24.5,61,'24',null].map(fps=>({...saved,fps}))])
    assert.deepEqual(resolve(seq,invalid),{frame:0,selected:null});
});

test('links bind one project and use 1-based output frame numbers up to 36000',()=>{
  for(const frame of [0,1,23,35999]){
    const path=link(project,frame);
    assert.equal(path,'/?project='+project+'&timeline=1&frame='+(frame+1));
    const query=new URL(path,'http://localhost').searchParams;
    query.set('unrelated','ok');
    assert.equal(parse(query),frame);
    for(const key of ['project','timeline','frame']){
      const dup=new URLSearchParams(query);
      dup.append(key,dup.get(key));
      assert.equal(parse(dup),null);
      dup.delete(key);
      assert.equal(parse(dup),null);
    }
  }
  for(const frame of [-1,36000,.5,null,true,'3',NaN,Infinity])assert.equal(link(project,frame),null);
  for(const id of ['',project.toUpperCase(),project.slice(1),project+'0',project+'&frame=3',null,[project]]){
    assert.equal(link(id,0),null);
    if(typeof id==='string')assert.equal(parse(new URLSearchParams({project:id,timeline:'1',frame:'1'})),null);
  }
});

test('URL parser rejects non-canonical decimal frames and non-timeline queries',()=>{
  for(const frame of ['','0','-1','01','+2','1.0','1e2','0x10','１','1 ',' 2','1\n','36001','999999999'])
    assert.equal(parse(new URLSearchParams({project,timeline:'1',frame})),null);
  for(const value of ['0','01','true','1 ',''])
    assert.equal(parse(new URLSearchParams({project,timeline:value,frame:'1'})),null);
  for(const invalid of [undefined,null,{},'?project='+project+'&timeline=1&frame=1'])
    assert.equal(parse(invalid),null);
});
