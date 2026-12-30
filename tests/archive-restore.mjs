import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import '../web/transitions.js';
import '../web/replace.js';
import '../web/captions.js';
import {planRestore,verifyRestore} from '../web/archive-restore.js';

const asset=(id,kind='image')=>({id,kind,url:'/api/assets/'+id.repeat(64),name:'素材 '+id});
function archive(){
  const doc=G.createFilmDocument();
  const [text,gen,still,video,shot]=doc.nodes;
  text.title='原始构图';
  const ref=asset('a');
  G.remember(doc,ref);
  G.record(doc,gen,{id:'b'.repeat(32),image_url:'/outputs/'+'b'.repeat(32)+'.png'},{url:ref.url,seed:3});
  still.pinned=gen.versions[0].id;
  G.record(doc,gen,{id:'c'.repeat(32),image_url:'/outputs/'+'c'.repeat(32)+'.png'},{seed:4});
  const extra=G.addNode(doc,'result',750,405);
  G.connect(doc,gen,extra);
  G.record(doc,video,{id:'d'.repeat(32),video_url:'/outputs/'+'d'.repeat(32)+'.mp4'},
    {seed:5,url:gen.versions[0].url,video_size:'576x1024'});
  G.group(doc,new Set([gen.id,still.id,extra.id]),'平行镜头');
  G.remember(doc,asset('e'));
  doc.assetInfo={[ref.url]:{name:'初稿',tags:['山谷']},[asset('e').url]:{name:'无关'}};
  doc.pending={[gen.id]:{id:'running'}};
  doc.exports=[{url:'/exports/'+'f'.repeat(32)+'.mp4'}];
  return {doc,gen,still,shot,extra,ref,video};
}

test('restoring a fork remaps internal shot relationships and drops references to outside nodes',()=>{
  const {doc,still,extra}=archive();
  extra.shotFamily=still.id;
  const load=ids=>planRestore(doc,G.createDocument(),{mode:'branch',ids}).nodes.filter(n=>n.type==='result');
  const [root,copy]=load([extra.id,still.id]);
  assert.equal(copy.shotFamily,root.id);
  assert.notEqual(root.id,still.id);
  const [isolated]=load([extra.id]);
  assert.ok(!('shotFamily' in isolated));
});

test('branch restores only input closure, pins, prior takes, historical inputs and partial groups',()=>{
  const {doc,shot,gen,ref}=archive(),current=G.createDocument();
  current.pending={genNode:{id:'pending'}};
  const before=structuredClone({doc,current});
  const {patch,nodes}=planRestore(doc,current,{mode:'branch',ids:[shot.id,shot.id],x:-42,y:17});
  assert.deepEqual({doc,current},before);
  assert.deepEqual(Object.keys(patch).sort(),['assetInfo','assets','edges','groups','nodes']);
  assert.equal(nodes.length,5);
  const [text,g,r,v,s]=nodes;
  assert.equal(text.title,'原始构图');
  assert.equal(text.x,-42);
  assert.equal(g.y,17);
  assert.equal(g.x-text.x,365);
  assert.equal(patch.nodes[1],current.nodes[1]);
  assert.ok(nodes.every(n=>!doc.nodes.some(d=>d.id===n.id)));
  assert.deepEqual(g.versions,gen.versions);
  assert.equal(G.media(patch,r).url,gen.versions[0].url);
  assert.equal(G.source(patch,v,'image'),r);
  assert.equal(G.source(patch,s,'result'),v);
  assert.equal(patch.groups[0].name,'平行镜头');
  assert.deepEqual(patch.groups[0].ids,[g.id,r.id]);
  assert.notEqual(patch.groups[0].id,doc.groups[0].id);
  assert.equal(patch.assets.length,4);
  assert.deepEqual(Object.keys(patch.assetInfo),[ref.url]);
  g.versions[0].params.seed=91;
  patch.assetInfo[ref.url].tags.push('新');
  assert.deepEqual({doc,current},before);
});

test('explicit generator recovers all its outputs without downstream jobs; asset id conflicts keep pins valid',()=>{
  const {doc,gen}=archive(),current=G.createDocument(true);
  current.assets.push({...asset('f'),id:gen.versions[0].id});
  const {patch,nodes}=planRestore(doc,current,{mode:'branch',ids:[gen.id]});
  assert.deepEqual(nodes.map(n=>n.type),['text','gen','result','result']);
  const take=nodes[1].versions[0];
  assert.notEqual(take.id,gen.versions[0].id);
  assert.equal(take.id,nodes[2].pinned);
  assert.equal(take.id,patch.assets.find(a=>a.url===take.url).id);
  assert.equal(patch.assets[0],current.assets[0]);
});

test('asset accepts a version absent from the shelf and ignores arbitrary caller metadata',()=>{
  const {doc,gen}=archive(),current=G.createDocument(true),take=gen.versions[0];
  doc.assets=doc.assets.filter(a=>a.url!==take.url);
  const {patch,nodes}=planRestore(doc,current,{mode:'asset',asset:{...take,id:'spoof',name:'spoof'},x:9,y:8});
  assert.equal(nodes.length,1);
  assert.equal(nodes[0].asset.id,take.id);
  assert.equal(nodes[0].asset.name,take.name);
  assert.equal(nodes[0].asset.params,undefined);
  assert.equal(nodes[0].x,9);
  assert.equal(nodes[0].y,8);
  assert.deepEqual(Object.keys(patch).sort(),['assets','nodes']);
  assert.equal(patch.assets.length,1);
  assert.throws(()=>planRestore(doc,current,{mode:'asset',asset:asset('f')}));
  assert.throws(()=>planRestore(doc,current,{mode:'asset',asset:{...take,kind:'audio'}}));
});

test('deduplicate by URL, preserve current name and import missing metadata',()=>{
  const {doc,ref}=archive(),current=G.createDocument(true);
  current.assets=[{...ref,id:'existing'}];
  current.assetInfo={[ref.url]:{name:'工作版',favorite:true}};
  const {patch,nodes}=planRestore(doc,current,{mode:'asset',asset:ref});
  assert.ok(!('assets' in patch));
  assert.equal(nodes[0].asset.id,'existing');
  assert.deepEqual(patch.assetInfo[ref.url],{name:'工作版',favorite:true,tags:['山谷']});
  nodes[0].asset.id='changed';
  assert.equal(current.assets[0].id,'existing');
});

test('timeline restores only referenced media across all tracks; stale node references are discarded',()=>{
  const {doc,ref,still}=archive(),current=G.createDocument();
  const node=G.addNode(current,'asset',45,0,{asset:ref});
  const clip=(item,id)=>({id,kind:item.kind,url:item.url,duration:2,at:0,start:0,assetId:item.id});
  doc.timeline={fps:24,width:1280,height:720,workArea:{first:3,end:33},
    clips:[{...clip(ref,'main'),originNodeId:node.id}],
    audio:[clip(asset('f','audio'),'voice')],
    overlays:[{...clip(asset('e'),'title'),x:.5,y:.2,opacity:1,scale:.3}],
    cutaways:[{...clip(ref,'shot'),originNodeId:still.id}]};
  const before=structuredClone(doc);
  const {patch,nodes}=planRestore(doc,current,{mode:'timeline'});
  assert.deepEqual(nodes,[]);
  assert.deepEqual(Object.keys(patch).sort(),['assetInfo','assets','timeline']);
  assert.equal(patch.assets.length,3);
  assert.equal(patch.timeline.clips[0].originNodeId,node.id);
  assert.equal(patch.timeline.cutaways[0].originNodeId,undefined);
  assert.deepEqual(patch.timeline.workArea,doc.timeline.workArea);
  patch.timeline.clips[0].duration=4;
  assert.deepEqual(doc,before);
  doc.timeline.audio[0].url='https://example.invalid/file';
  assert.throws(()=>planRestore(doc,current,{mode:'timeline'}));
});

test('bad references, non-local URLs, cycles and over-capacity fail without partial writes',()=>{
  const current=G.createDocument(true),before=structuredClone(current);
  for(const corrupt of [
    ({still})=>still.pinned='missing',
    ({doc})=>doc.edges[0].from='absent',
    ({gen,still,doc})=>doc.edges.push({from:still.id,to:gen.id,port:'image'}),
    ({gen})=>gen.versions[0].params.url='/api/assets/'+'a'.repeat(64)+'/../other',
    ({gen})=>gen.versions[0].url='//example.invalid/preview.png',
    ({video})=>video.image_crop={x:2,y:0,zoom:1},
    ({doc})=>doc.nodes[0].x=NaN,
    ({doc})=>doc.nodes[0].prompt='a'.repeat(8*1024**2),
  ]){
    const fixture=archive();
    corrupt(fixture);
    assert.throws(()=>planRestore(fixture.doc,current,{mode:'branch',ids:[fixture.shot.id]}));
    assert.deepEqual(current,before);
  }
  const {doc,ref}=archive();
  current.nodes=Array.from({length:4096},(_,i)=>({id:'t'+i,type:'text',prompt:'',x:i,y:0}));
  assert.throws(()=>planRestore(doc,current,{mode:'asset',asset:ref}),/容量/);
  assert.equal(current.nodes.length,4096);
});

test('disconnected asset branch carries its frame provenance without importing unrelated data',()=>{
  const {doc,ref}=archive(),current=G.createDocument(true);
  const extra=G.addNode(doc,'asset',-8,-3,{asset:ref,frameSource:{time:3,composition:{index:72,fps:24}}});
  const {patch,nodes}=planRestore(doc,current,{mode:'branch',ids:[extra.id]});
  assert.equal(nodes.length,1);
  assert.equal(patch.assets.length,1);
  assert.deepEqual(nodes[0].frameSource,extra.frameSource);
  assert.notEqual(nodes[0].frameSource,extra.frameSource);
  assert.equal(nodes[0].x,0);
  assert.equal(nodes[0].y,0);
  assert.ok(!('edges' in patch));
  assert.ok(!('groups' in patch));
});

function savedContinuation(){
  const doc=G.createDocument(true);
  const movie=asset('a','video');
  const origin=G.addNode(doc,'asset',0,0,{asset:movie});
  const frameSource={assetId:movie.id,time:1.875,
    selection:{originNodeId:origin.id,first:2,last:7,index:7,start:.5,end:2}};
  const still=G.addNode(doc,'asset',365,0,{asset:asset('b'),frameSource});
  const gen=G.addNode(doc,'gen',700,0,{video:true});
  G.connect(doc,still,gen);
  G.record(doc,gen,{id:'take',video_url:asset('c','video').url},G.settings(doc,gen),
    false,G.continuationCut(frameSource));
  return {doc,movie,origin,still,gen};
}

test('restoring a continuation remaps both the take and its frame to the copied video',()=>{
  const {doc,movie,gen,origin}=savedContinuation();
  const current=G.createDocument(true);
  current.assets.push({...asset('d','video'),id:movie.id});
  const before=structuredClone({doc,current});
  const result=planRestore(doc,current,{mode:'branch',ids:[gen.id,origin.id]});
  const [card,still,video]=result.nodes;
  const next={...current,...result.patch};
  assert.deepEqual({doc,current},before);
  assert.notEqual(card.asset.id,movie.id);
  assert.notEqual(card.id,origin.id);
  const cut=video.versions[0].sourceCut;
  assert.deepEqual(cut,{assetId:card.asset.id,originNodeId:card.id,start:.5,end:2});
  assert.deepEqual(G.continuationCut(still.frameSource),cut);
  assert.equal(G.shotJoin(next,video.versions[0]).source.url,movie.url);
  assert.equal(G.selectedVideo(next,still.frameSource).origin,card);
});

test('archive links outside the branch survive only when the same source is still present',()=>{
  const {doc,movie,gen,origin}=savedContinuation();
  for(const matched of [true,false]){
    const current=G.createDocument(true);
    const retained=structuredClone(origin);
    if(!matched)retained.asset.url=asset('d','video').url;
    current.nodes.push(retained);
    const {nodes,patch}=planRestore(doc,current,{mode:'branch',ids:[gen.id]});
    const [still,video]=nodes;
    const next={...current,...patch};
    assert.equal(G.shotJoin(next,video.versions[0])?.source.url,matched?movie.url:undefined);
    assert.equal(G.selectedVideo(next,still.frameSource)?.origin,matched?retained:undefined);
    if(!matched)assert.equal(video.versions[0].sourceCut,null);
  }
});

test('invalid crop, selection range and caption data never replace the working cut',()=>{
  const {doc,ref}=archive(),current=G.createDocument(true);
  const clip={id:'image',kind:'image',url:ref.url,fit:'cover',duration:2};
  current.timeline={width:720,height:1280,fps:24,clips:[clip]};
  const before=structuredClone(current);
  for(const malformed of [
    {clips:[{...clip,camera:[]}]},
    {clips:[{...clip,editGroup:'-'.repeat(36)}]},
    {clips:[{...clip,camera:[{t:0,x:.5,y:.5,zoom:5}]}]},
    {clips:[clip,clip]},
    {workArea:{first:0,end:49}},
    {captions:[{text:'不完整'}]},
    {captionImages:[]},
  ]){
    doc.timeline={...current.timeline,...malformed};
    assert.throws(()=>planRestore(doc,current,{mode:'timeline'}));
    assert.deepEqual(current,before);
  }
});

test('a newer result preserves the original timeline take and its source, including shared URLs',()=>{
  const saved=G.createDocument(),[,gen,result]=saved.nodes;
  const a=asset('a'),b=asset('b');
  G.record(saved,gen,{id:a.id,image_url:a.url},{seed:1});
  saved.timeline={fps:24,width:720,height:1280,clips:[{
    id:'first',assetId:a.id,originNodeId:result.id,url:a.url,kind:a.kind,duration:2,
  }]};
  for(const url of [b.url,a.url]){
    const current=structuredClone(saved);
    G.record(current,current.nodes[1],{id:b.id,image_url:url},{seed:2});
    assert.equal(G.media(current,current.nodes[2]).id,b.id);
    const {patch}=planRestore(saved,current,{mode:'timeline'});
    assert.deepEqual(patch.timeline,current.timeline);
    assert.equal(patch.timeline.clips[0].assetId,a.id);
    assert.equal(patch.timeline.clips[0].originNodeId,result.id);
  }
  const current=structuredClone(saved);
  const other=G.addNode(current,'gen',14,25);
  G.record(current,other,{id:b.id,image_url:a.url},{seed:3});
  G.connect(current,other,current.nodes[2]);
  const restored=()=>planRestore(saved,current,{mode:'timeline'}).patch.timeline.clips[0];
  assert.ok(!('originNodeId' in restored()));
  other.versions[0].id=a.id;
  other.versions[0].url=b.url;
  assert.ok(!('originNodeId' in restored()));
  other.versions[0].url=a.url;
  other.versions[0].kind='video';
  assert.ok(!('originNodeId' in restored()));
});

test('restore probes only needed assets and historical inputs with up to four concurrent HEAD requests',async t=>{
  const {doc,shot,ref}=archive(),current=G.createDocument(true);
  current.assets=[asset('f'),ref];
  const plan=planRestore(doc,current,{mode:'branch',ids:[shot.id]});
  const urls=[],active=new Set();
  let peak=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(options.method,'HEAD');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    urls.push(url);
    active.add(url);
    peak=Math.max(active.size,peak);
    await new Promise(resolve=>setImmediate(resolve));
    active.delete(url);
    return {ok:true};
  });
  await verifyRestore(plan);
  assert.deepEqual(urls.sort(),doc.assets.slice(0,4).map(a=>a.url).sort());
  urls.length=0;
  const clips=Array.from('abcdef',id=>({...asset(id),duration:1}));
  doc.timeline={fps:24,width:1280,height:720,clips,overlays:[{...asset('a'),id:'title',duration:1,at:0,x:0,y:0,scale:1,opacity:1}]};
  await verifyRestore(planRestore(doc,current,{mode:'timeline'}));
  assert.deepEqual(urls.sort(),clips.map(c=>c.url).sort());
  assert.equal(peak,4);
});

test('unreadable or redirected files block restore, remote paths never reach fetch',async t=>{
  const {doc,ref}=archive();
  const plan=planRestore(doc,G.createDocument(true),{mode:'asset',asset:ref});
  const fetch=t.mock.method(globalThis,'fetch',async()=>({ok:false,status:404}));
  await assert.rejects(verifyRestore(plan),/无法读取/);
  fetch.mock.mockImplementation(async()=>{throw new TypeError('redirect')});
  await assert.rejects(verifyRestore(plan),/无法读取/);
  plan.nodes[0].asset.url='https://example.invalid/shot.png';
  await assert.rejects(verifyRestore(plan),/本机素材/);
  assert.equal(fetch.mock.callCount(),2);
});

test('cancelling restore aborts in-flight HEAD requests without scheduling more',async t=>{
  const controller=new AbortController();
  const plan={patch:{},nodes:Array.from('abcdef',id=>({type:'asset',asset:asset(id)}))};
  const fetch=t.mock.method(globalThis,'fetch',(_,options)=>new Promise((resolve,reject)=>{
    options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
  }));
  const running=verifyRestore(plan,controller.signal);
  controller.abort();
  await assert.rejects(running,{name:'AbortError'});
  await assert.rejects(verifyRestore(plan,controller.signal),{name:'AbortError'});
  assert.equal(fetch.mock.callCount(),4);
  assert.ok(fetch.mock.calls.every(call=>call.arguments[1].signal.aborted));
});
