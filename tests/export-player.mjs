import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/transitions.js';
import {exportPlayer} from '../web/export-player.js';

const pair=()=>['a','b'].map(hex=>({
  url:'/exports/'+hex.repeat(32)+'.mp4',
  sequence:{width:1280,height:720,fps:24,clips:[{duration:2}]},
}));
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,actual+' != '+expected);

class Video extends EventTarget{
  src='';
  plays=[];
  paused=true;
  muted=false;
  readyState=0;
  currentTime=0;
  playbackRate=1;
  pause(){this.paused=true;}
  play(){
    this.paused=false;
    return new Promise((resolve,reject)=>this.plays.push({resolve,reject}));
  }
  removeAttribute(key){assert.equal(key,'src');this.src='';}
  load(){
    this.error=null;
    this.readyState=this.currentTime=0;
    this.ended=this.seeking=false;
  }
  metadata(duration=2,width=1280){
    this.videoWidth=width;
    this.duration=duration;
    this.readyState=1;
    this.dispatchEvent(new Event('loadedmetadata'));
  }
  fail(){this.error={code:3};this.dispatchEvent(new Event('error'));}
}

function setup(t){
  const queue=new Map(),videos=[new Video(),new Video()],plans=[],frames=[],errors=[];
  let token=0;
  globalThis.requestAnimationFrame=callback=>{queue.set(++token,callback);return token;};
  globalThis.cancelAnimationFrame=id=>queue.delete(id);
  const player=exportPlayer({videos,
    onPlan:(plan,alignment)=>plans.push({plan,alignment}),
    onFrame:frame=>frames.push(frame),
    onError:message=>{if(message)errors.push(message);},
  });
  t.after(()=>{
    player.close();
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    assert.equal(queue.size,0);
  });
  function tick(){
    assert.equal(queue.size,1,'exactly one clock should be active');
    const [[id,callback]]=queue;
    queue.delete(id);
    callback();
  }
  function ready(){
    player.load(pair(),'project');
    videos.forEach(v=>v.metadata());
  }
  async function resolve(index){
    videos.forEach(v=>v.plays[index].resolve());
    await settle();
  }
  return {player,videos,plans,frames,errors,queue,tick,ready,resolve};
}

test('late play resolution and rejection across seeks, reloads and close cannot hijack the clock',async t=>{
  const {player,videos,frames,errors,queue,ready,resolve}=setup(t);
  ready();
  player.toggle();
  player.seek(3);
  player.toggle();
  ready();
  player.toggle();
  await resolve(2);
  assert.equal(queue.size,1);
  await resolve(0);
  videos[1].plays[1].reject(Error('old load aborted'));
  await settle();
  assert.deepEqual(errors,[]);
  assert.equal(queue.size,1);
  assert.equal(frames.at(-1).playing,true);
  player.toggle();
  player.toggle();
  player.close();
  const reports=frames.length;
  videos[0].plays[3].reject(Error('closed'));
  videos[1].fail();
  videos[0].metadata();
  player.audio(0);
  player.toggle();
  player.seek(2);
  player.load(pair(),'relative');
  await settle();
  assert.equal(frames.length,reports);
  assert.equal(queue.size,0);
  assert.deepEqual(errors,[]);
  assert.ok(videos.every(v=>v.muted&&v.paused&&!v.src&&v.playbackRate===1));
});

test('mixed rates and unequal work areas preserve sub-frame offsets before and during playback',async t=>{
  const {player,videos:[a,b],frames,plans,errors,resolve,tick,queue}=setup(t);
  const entries=pair();
  Object.assign(entries[0].sequence,{fps:24,workArea:{first:9,end:48}});
  Object.assign(entries[1].sequence,{fps:30,workArea:{first:10,end:45}});
  player.load(entries,'project');
  const [{plan,alignment}]=plans;
  assert.equal(alignment,'project');
  near(plan.duration,1.125);
  assert.deepEqual(frames.at(-1).sides.map(s=>[s.frame,s.local]),[[9,0],[11,1]]);
  player.step(1);
  player.toggle();
  a.metadata(39/24);
  a.metadata(39/24);
  assert.equal(a.plays.length,0);
  b.metadata(35/30);
  assert.equal(a.plays.length,1);
  const offset=9/24-10/30;
  near(b.currentTime-a.currentTime,offset);
  assert.equal(Math.floor(a.currentTime*24),0);
  assert.equal(Math.floor(b.currentTime*30),2);
  await resolve(0);
  a.currentTime=.7;
  tick();
  near(b.currentTime,.7+offset);
  assert.equal(frames.at(-1).index,plan.indexAt(.7));
  a.currentTime=plan.duration;
  tick();
  assert.equal(queue.size,0);
  assert.equal(frames.at(-1).index,plan.frames-1);
  assert.equal(frames.at(-1).playing,false);
  assert.ok(a.paused&&b.paused);
  player.toggle();
  assert.equal(frames.at(-1).index,0);
  near(b.currentTime-a.currentTime,offset);
  assert.deepEqual(errors,[]);
});

test('non-overlapping exports fall back to file starts and stop at the shorter file',t=>{
  const {player,videos,plans,frames,errors}=setup(t);
  const entries=pair();
  entries[0].sequence.workArea={first:6,end:24};
  entries[1].sequence.workArea={first:24,end:48};
  player.load(entries,'project');
  assert.equal(plans[0].alignment,'relative');
  assert.equal(plans[0].plan.duration,.75);
  videos[1].metadata(1);
  videos[0].metadata(.75);
  player.seek(999);
  assert.deepEqual(frames.at(-1).sides.map(s=>s.frame),[23,41]);
  assert.ok(videos.every(v=>Math.floor(v.currentTime*24)===17));
  player.step(-999);
  assert.deepEqual(frames.at(-1).sides.map(s=>s.frame),[6,24]);
  assert.deepEqual(errors,[]);
});

test('single-frame intersection remains seekable but cannot start playback',t=>{
  const {player,videos,frames,queue,plans,errors}=setup(t);
  const entries=pair();
  entries[0].sequence.workArea={first:10,end:11};
  player.load(entries,'project');
  videos[0].metadata(1/24);
  videos[1].metadata();
  player.toggle();
  player.step(1);
  assert.equal(plans[0].plan.frames,1);
  assert.equal(queue.size,0);
  assert.deepEqual(frames.at(-1).sides.map(s=>s.local),[0,10]);
  assert.ok(videos.every(v=>!v.plays.length&&v.paused));
  assert.deepEqual(errors,[]);
});

test('audio is exclusive, the audible side drives playback and stop clears drift compensation',async t=>{
  const {player,videos,ready,resolve,tick,frames,queue}=setup(t);
  const [a,b]=videos;
  const muted=()=>videos.map(v=>v.muted);
  ready();
  assert.deepEqual(muted(),[true,true]);
  player.audio(0);
  assert.deepEqual(muted(),[false,true]);
  player.toggle();
  await resolve(0);
  a.currentTime=.5;b.currentTime=.54;
  tick();
  near(b.playbackRate,.96);
  player.audio(1);
  assert.deepEqual(muted(),[true,false]);
  assert.equal(b.playbackRate,1);
  b.currentTime=1;
  tick();
  near(a.currentTime,1);
  assert.equal(frames.at(-1).index,24);
  player.audio(-1);
  assert.deepEqual(muted(),[true,true]);
  b.ended=true;
  tick();
  assert.equal(queue.size,0);
  assert.ok(videos.every(v=>v.paused&&v.playbackRate===1));
});

test('invalid metadata, decoder errors and current play rejection release both files, then allow retry',async t=>{
  const {player,videos,ready,errors,queue}=setup(t);
  for(const [duration,width] of [[1,1280],[2,0],[Infinity,1280]]){
    player.load(pair(),'project');
    videos[1].metadata(duration,width);
    assert.match(errors.at(-1),/B.*时长/);
    assert.ok(videos.every(v=>!v.src));
  }
  ready();
  videos[0].fail();
  videos[1].fail();
  assert.equal(errors.length,4);
  assert.match(errors.at(-1),/A.*成片/);
  ready();
  player.toggle();
  videos[0].plays[0].reject(Error('denied'));
  await settle();
  assert.match(errors.at(-1),/播放/);
  assert.equal(queue.size,0);
  assert.ok(videos.every(v=>v.paused&&!v.src&&v.muted));
  ready();
  assert.ok(videos.every(v=>v.src));
});

test('metadata timeout expires once and closing during a retry disarms listeners and timers',t=>{
  const {player,videos,errors}=setup(t);
  const timers=new Map();
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{timers.set(fn,ms);return fn;});
  t.mock.method(globalThis,'clearTimeout',fn=>timers.delete(fn));
  player.load(pair(),'project');
  videos[0].metadata();
  assert.equal(timers.size,1);
  const [[timeout,ms]]=timers;
  assert.equal(ms,15000);
  timeout();
  assert.equal(timers.size,0);
  assert.match(errors[0],/超时/);
  player.load(pair(),'project');
  videos[1].metadata();
  assert.equal(timers.size,1);
  player.close();
  videos[0].metadata();
  videos[1].fail();
  assert.equal(timers.size,0);
  assert.equal(errors.length,1);
  assert.ok(videos.every(v=>!v.src&&!v.plays.length));
});

test('only two distinct local export paths can reach the media elements',t=>{
  const {player,videos,plans,errors}=setup(t);
  const [a,b]=pair();
  for(const url of [a.url,'https://example.invalid'+b.url,'//example.invalid'+b.url,
    'file:///private.mp4',b.url+'?v=2',b.url+'#t=1',b.url.replace('exports','outputs'),
    b.url.replace('exports','exports/../exports'),b.url.toUpperCase(),null]){
    player.load([a,{...b,url}],'project');
    assert.match(errors.pop(),/本机/);
    assert.ok(videos.every(v=>!v.src));
  }
  assert.deepEqual(plans,[]);
});
