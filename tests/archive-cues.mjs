import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import '../web/replace.js';
import {compareArchive} from '../web/archive-diff.js';
import {archiveCues} from '../web/archive-cues.js';

const shot=(id,duration=1)=>({id,kind:'image',duration,url:'/outputs/'+id+'.png'});
const scene=(fps,other={})=>({timeline:{fps,width:1280,height:720,clips:[shot('main')],...other}});
const cues=(a,b)=>archiveCues(a,b,compareArchive(a,b));
const sub=(id,start,end)=>({id,text:'字幕 '+id,start,end});
const pip=(id,at,duration)=>({...shot(id,duration),at,x:.2,y:.4,scale:.5,opacity:.7});

test('a lost canvas link, renamed clip and audio level remain listed without a picture jump',()=>{
  const a=scene(24,{clips:[{...shot('main'),kind:'video',originNodeId:'old',name:'draft',volume:.7}]});
  const b=structuredClone(a);
  const clip=b.timeline.clips[0];
  delete clip.originNodeId;
  clip.name='final';clip.volume=1;
  const clips=compareArchive(a,b).sections.find(s=>s.id==='clips');
  assert.equal(clips.rows[0].state,'changed');
  assert.deepEqual(cues(a,b).items,[]);
  clip.duration=.5;
  assert.equal(cues(a,b).items.length,1);
});

test('no picture means no clock on that side, and audio-only or unrelated changes have no jump',()=>{
  const empty=scene(60,{clips:[],captions:[sub('word',0,.5)]});
  assert.deepEqual(cues({},empty),{rate:1,total:0,items:[]});
  const a=scene(24),b=scene(24,{audio:[{id:'voice',kind:'audio',at:0,duration:1}],workArea:{first:4,end:8}});
  assert.deepEqual(cues(a,b),{rate:24,total:24,items:[]});
  const one=cues(empty,b);
  assert.equal(one.rate,24);
  assert.equal(one.items.length,1);
  assert.equal(one.items[0].before,null);
  assert.deepEqual(one.items[0].after,{first:0,end:24});
  assert.equal(cues(scene(100),a).rate,24);
  assert.deepEqual(cues(scene(50,{width:0}),scene(60,{clips:[shot('long',601)]})),{rate:1,total:0,items:[]});
});

test('different frame rates retain both overlapping shots, including the full tail outside the work area',()=>{
  const transition=duration=>({...shot('in'),transition:{type:'dissolve',duration}});
  const a=scene(24,{clips:[shot('out'),transition(.25)],workArea:{first:1,end:8}});
  const b=scene(30,{clips:[shot('out',.5),transition(.1)]});
  const diff=compareArchive(a,b),copy=structuredClone({a,b,diff});
  const {rate,total,items}=archiveCues(a,b,diff);
  assert.deepEqual({a,b,diff},copy);
  assert.equal(rate,30);
  assert.equal(total,53);
  assert.deepEqual(items.map(i=>[i.id,i.before,i.after]),[
    ['out',{first:0,end:30},{first:0,end:15}],
    ['in',{first:23,end:53},{first:12,end:42}]
  ]);
  const rows=diff.sections.find(s=>s.id==='clips').rows;
  assert.deepEqual(items.map(({section,id,label,state})=>[section,id,label,state]),
    rows.map(r=>['clips',r.id,r.label,r.state]));
});

test('a one-frame replacement shares adjacent half-frame boundaries and maps to every preview tick',()=>{
  const a=scene(30,{cutaways:[
    {...shot('right',3/60),at:5/60},
    {...shot('left',3/60),at:2/60},
    {...shot('tail',.3),at:29/30},
    {...shot('past',.5),at:1}
  ]});
  const b=scene(50);
  const {items}=cues(a,b);
  assert.deepEqual(items.map(i=>[i.id,i.state,i.before,i.after]),[
    ['left','removed',{first:2,end:4},null],
    ['right','removed',{first:4,end:7},null],
    ['tail','removed',{first:49,end:50},null]
  ]);
});

test('disabled replacements, hidden subtitles and empty source-grid spans have no visible cue',()=>{
  const a=scene(24,{cutaways:[{...shot('cut',1/24),at:.5}],
    captions:[sub('line',.1,.3),sub('past',1,2)]});
  const b=structuredClone(a);
  b.timeline.cutaways[0].disabled=true;
  b.timeline.captionsHidden=true;
  b.timeline.captions[0].text='更改内容';
  b.timeline.captions[1].text='片尾以外';
  const {items}=cues(a,b);
  assert.deepEqual(items.map(i=>[i.id,i.before,i.after]),[
    ['captionsHidden',{first:3,end:8},null],
    ['line',{first:3,end:8},null],
    ['cut',{first:12,end:13},null]
  ]);
  assert.equal(items[0].label,'字幕显示 · 首条字幕');
  assert.equal(items[0].section,'timeline');
  assert.deepEqual(cues(b,a).items.map(i=>i.after),items.map(i=>i.before));
  const hidden=structuredClone(b);
  hidden.timeline.captions[0].text='仍然不可见';
  hidden.timeline.cutaways[0].at=.6;
  assert.deepEqual(cues(b,hidden).items,[]);
});

test('subtitle visibility alone jumps to the first actually sampled cue, adding a subtitle does not fake a toggle',()=>{
  const a=scene(10,{captions:[sub('short',.01,.06),sub('visible',.2,.3),sub('later',.5,.7)]});
  const b=structuredClone(a);
  b.timeline.captionsHidden=true;
  assert.deepEqual(cues(a,b).items.map(c=>[c.id,c.before]),[['captionsHidden',{first:2,end:3}]]);
  assert.deepEqual(cues(scene(10),a).items.map(c=>c.id),['visible','later']);
});

test('subtitle milliseconds and floating overlay endpoints snap on the source grid before conversion',()=>{
  const a=scene(50,{overlays:[pip('pip',.1,.2),pip('late',.981,.2)],
    captions:[sub('line',.14,.2),sub('last',.98,1.4)]});
  const b=scene(60);
  assert.deepEqual(cues(a,b).items.map(i=>[i.id,i.before]),[
    ['pip',{first:6,end:18}],
    ['line',{first:9,end:12}],
    ['last',{first:59,end:60}]
  ]);
});

test('sort by the earlier side, preserving diff order when start frames tie',()=>{
  const a=scene(30,{overlays:[pip('later',.7,.2),pip('early',.1,.2)],captions:[sub('line',.3,.6)]});
  const b=scene(30,{overlays:[pip('later',.3,.2),pip('early',.8,.2)],captions:[sub('line',.4,.6)]});
  assert.deepEqual(cues(a,b).items.map(c=>[c.id,c.before.first,c.after.first]),[
    ['early',3,24],['later',21,9],['line',9,12]
  ]);
});

test('masked imported IDs still jump to the right shot without exposing the original ID',()=>{
  const a=scene(24,{clips:[shot('main'),shot('folder/private.png')]});
  const b=scene(24,{clips:[shot('main'),shot('folder/private.png',.5)]});
  const {items}=cues(a,b);
  assert.equal(items[0].id,'~clips-1');
  assert.deepEqual(items[0].before,{first:24,end:48});
  assert.deepEqual(items[0].after,{first:24,end:36});
  assert.ok(!JSON.stringify(items).includes('private'));
});
