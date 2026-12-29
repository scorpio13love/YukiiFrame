import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {inventory,probeFile} from '../web/media-check.js';

const asset=id=>'/api/assets/'+id.repeat(64);
const output=(id,ext)=>'/outputs/'+id.repeat(32)+'.'+ext;
const movie='/exports/'+'f'.repeat(32)+'.mp4';

test('one URL keeps its alias, first canvas location and all uses across tracks',()=>{
  const clip={id:'first',kind:'video',url:asset('a'),name:'source.mp4'};
  const copy={...clip,id:'copy',name:'second name'};
  const audio={id:'wind',kind:'audio',url:asset('b'),name:'wind.wav'};
  const doc={
    assets:[clip,copy],
    assetInfo:{[clip.url]:{name:'站台 · 日落',tags:['黄昏']}},
    nodes:[{type:'asset',id:'one',asset:clip},{type:'asset',id:'two',asset:copy}],
    timeline:{
      clips:[clip,copy],overlays:[clip],cutaways:[{...copy,disabled:true}],
      audio:[audio,{...audio,muted:true}]
    },
    exports:[{url:movie,sequence:{clips:[copy]}}]
  };
  const before=structuredClone(doc);
  const rows=inventory(doc);
  assert.equal(rows.length,3);
  const main=rows.find(row=>row.url===clip.url);
  assert.equal(main.name,'站台 · 日落');
  assert.equal(main.group,'原件');
  assert.equal(main.nodeId,'one');
  assert.equal(main.kind,'video');
  assert.deepEqual(Object.fromEntries(main.uses),{素材库:2,画布:2,时间线:4,历史剪辑:1});
  const sound=rows.find(row=>row.url===audio.url);
  assert.equal(sound.kind,'audio');
  assert.equal(sound.uses.get('时间线'),2);
  assert.ok(rows.every(row=>row.status==='pending'));
  assert.deepEqual(doc,before);
});

test('unpinned takes, generation inputs, export-only tracks and metadata survive an empty edit',()=>{
  const input=output('1','input.png'),old=output('2','mp4'),latest=output('3','mp4');
  const still=output('4','png'),orphan=asset('5'),sound=asset('6');
  const doc={assets:[],timeline:null,assetInfo:{[orphan]:{name:'素材别名'}},
    nodes:[{type:'gen',id:'generator',versions:[
      {id:'old',kind:'video',url:old,params:{url:input}},
      {id:'latest',kind:'video',url:latest,params:{url:input}}
    ]}],
    exports:[{url:movie,sequence:{
      clips:[{kind:'video',url:old}],overlays:[{kind:'image',url:still}],
      cutaways:[{kind:'video',url:latest}],audio:[{kind:'audio',url:sound}]
    }}]
  };
  const rows=inventory(doc);
  const byURL=new Map(rows.map(row=>[row.url,row]));
  assert.equal(rows.length,7);
  assert.deepEqual(new Set(byURL.keys()),new Set([input,old,latest,still,orphan,sound,movie]));
  for(const url of [old,latest]){
    assert.deepEqual(Object.fromEntries(byURL.get(url).uses),{生成版本:1,历史剪辑:1});
    assert.equal(byURL.get(url).nodeId,'generator');
  }
  assert.equal(byURL.get(input).group,'生成文件');
  assert.equal(byURL.get(input).kind,'image');
  assert.equal(byURL.get(input).uses.get('参考图'),2);
  assert.equal(byURL.get(input).nodeId,'generator');
  assert.equal(byURL.get(still).uses.get('历史剪辑'),1);
  assert.equal(byURL.get(sound).uses.get('历史剪辑'),1);
  assert.equal(byURL.get(movie).group,'成片');
  assert.equal(byURL.get(movie).uses.get('导出记录'),1);
  assert.equal(byURL.get(orphan).name,'素材别名');
  assert.equal(byURL.get(orphan).uses.get('素材信息'),1);
  assert.deepEqual(inventory({nodes:[],assets:[]}),[]);
});

test('invalid and external references remain visible but never reach fetch',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected request');});
  const urls=['https://example.invalid'+asset('a'),'//example.invalid'+movie,'file:///video.mp4',
    'blob:https://example.invalid/id','data:video/mp4;base64,AA==','/api/projects',
    asset('a')+'?x=1',asset('b')+'#a',asset('c').slice(0,-1),asset('G'),
    '/outputs/../'+movie.slice(1),output('a','jpg'),movie.replace('.mp4','.png')];
  const rows=inventory({nodes:[],assets:urls.map(url=>({url}))});
  assert.equal(rows.length,urls.length);
  for(const row of rows){
    assert.equal(row.group,'其他');
    assert.equal(await probeFile(row.url,new AbortController().signal),'invalid',row.url);
  }
  assert.equal(fetch.mock.callCount(),0);
});

function response(status,range,bytes=1){
  return new Response(new Uint8Array(bytes),{status,headers:range?{'Content-Range':range}:{}});
}

test('each local URL uses a one-byte GET with no cached response or redirect',async t=>{
  const urls=[asset('a'),output('b','input.png'),output('c','png'),output('d','mp4'),movie];
  const fetch=t.mock.method(globalThis,'fetch',async()=>response(206,'bytes 0-0/1048576'));
  const {signal}=new AbortController();
  for(const url of urls)assert.equal(await probeFile(url,signal),'ready');
  assert.deepEqual(fetch.mock.calls.map(call=>call.arguments[0]),urls);
  for(const {arguments:[,options]} of fetch.mock.calls){
    assert.equal(options.method??'GET','GET');
    assert.equal(new Headers(options.headers).get('Range'),'bytes=0-0');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
  }
  assert.equal(getEventListeners(signal,'abort').length,0);
});

test('only missing originals are recoverable; empty, offline and server errors are distinct',async t=>{
  let reply;
  t.mock.method(globalThis,'fetch',async()=>reply());
  const {signal}=new AbortController();
  for(const [url,status,range,result] of [
    [asset('a'),404,null,'missing'],[output('b','mp4'),404,null,'unavailable'],
    [output('c','input.png'),404,null,'unavailable'],[movie,404,null,'unavailable'],
    [asset('a'),416,'bytes */0','empty'],[asset('a'),416,'bytes */512','failed'],
    [asset('a'),403,null,'failed'],[asset('a'),503,null,'failed']
  ]){
    reply=()=>response(status,range);
    assert.equal(await probeFile(url,signal),result,status+' '+url);
  }
  reply=()=>{throw new TypeError('offline');};
  assert.equal(await probeFile(asset('a'),signal),'failed');
  assert.equal(getEventListeners(signal,'abort').length,0);
});

test('a full-file response is cancelled and malformed ranges cannot count as readable',async t=>{
  let cancelled=false;
  let reply=new Response(new ReadableStream({cancel(){cancelled=true;}}),{status:200});
  t.mock.method(globalThis,'fetch',async()=>reply);
  const {signal}=new AbortController();
  assert.equal(await probeFile(movie,signal),'failed');
  assert.ok(cancelled);
  for(const [range,bytes] of [[null,1],['bytes 0-1/2',1],['bytes 0-0/0',1],
    ['bytes 0-0/*',1],['bytes 0-0/64',0],['bytes 0-0/64',2]]){
    reply=response(206,range,bytes);
    assert.equal(await probeFile(movie,signal),'failed',String(range));
  }
});

test('cancellation prevents requests, aborts in-flight reads and differs from a timeout',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',(_,options)=>new Promise((resolve,reject)=>{
    options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
  }));
  assert.equal(await probeFile(movie,AbortSignal.abort()),'cancelled');
  assert.equal(fetch.mock.callCount(),0);
  const controller=new AbortController();
  const pending=probeFile(movie,controller.signal);
  controller.abort();
  assert.equal(await pending,'cancelled');
  const {signal}=new AbortController();
  assert.equal(await probeFile(movie,signal,5),'slow');
  assert.equal(signal.aborted,false);
  assert.equal(fetch.mock.callCount(),2);
  assert.ok(fetch.mock.calls.every(call=>call.arguments[1].signal.aborted));
  assert.equal(getEventListeners(signal,'abort').length,0);
});

test('the stop button can still cancel a stalled byte after valid headers arrive',async t=>{
  let reading;
  const started=new Promise(resolve=>{reading=resolve;});
  t.mock.method(globalThis,'fetch',async(_,{signal})=>{
    const body=new ReadableStream({
      start(stream){signal.addEventListener('abort',()=>stream.error(signal.reason),{once:true});},
      pull(){reading();}
    },{highWaterMark:0});
    return new Response(body,{status:206,headers:{'Content-Range':'bytes 0-0/4096'}});
  });
  const controller=new AbortController();
  const pending=probeFile(asset('a'),controller.signal);
  await started;
  controller.abort();
  assert.equal(await pending,'cancelled');
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});
