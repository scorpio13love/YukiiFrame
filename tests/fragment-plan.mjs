import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {captureFragment,planPaste} from '../web/fragment-plan.js';
import {verifyRestore} from '../web/archive-restore.js';

const blank=()=>G.createDocument(true);
const asset=(id,kind='image')=>({id,kind,url:'/api/assets/'+id.repeat(64),name:'素材 '+id,size_bytes:123});
const output=(id,video=false)=>'/outputs/'+id.repeat(32)+(video?'.mp4':'.png');

function source(){
  const doc=G.createFilmDocument();
  const [text,image,still,video,shot]=doc.nodes;
  const input=asset('a'),sound=asset('e','audio'),other=asset('f');
  const audio=G.addNode(doc,'asset',128,-40,{asset:sound});
  const extra=G.addNode(doc,'result',710,600);
  const unused=G.addNode(doc,'result',1570,610);
  G.connect(doc,image,extra);
  G.connect(doc,video,unused);
  G.group(doc,new Set([image.id,still.id,extra.id,unused.id]),'色彩对照');
  text.prompt='黎明前的灯塔';
  image.modelName='晨光';
  video.video_size='576x1024';
  video.segments=2;
  video.image_crop={x:.5,y:.3,zoom:1.4};
  for(const a of [input,sound,other])G.remember(doc,a);
  G.record(doc,image,{id:'first',image_url:output('b')},{...G.settings(doc,image),url:input.url,strength:.5});
  still.pinned='first';
  G.record(doc,image,{id:'second',image_url:output('c')},{...G.settings(doc,image),seed:78});
  G.record(doc,video,{id:'film',video_url:output('d',true),segments:1},G.settings(doc,video));
  shot.pinned='film';
  G.record(doc,video,{id:'film2',video_url:output('e',true),segments:2},G.settings(doc,video));
  doc.assetInfo={
    [input.url]:{tags:['参考图']},
    [output('b')]:{tags:['晨光'],favorite:true,name:'第一版'},
    [other.url]:{name:'不相关'}
  };
  doc.pending[image.id]={id:'private-job'};
  doc.timeline={clips:[{...other,duration:3}]};
  doc.exports=[{url:'/outputs/exports/'+'a'.repeat(32)+'.mp4'}];
  doc.view={x:23,y:12,k:1};
  return {doc,text,image,still,video,shot,audio,extra,unused,input,sound,other};
}

test('capture closes upstream dependencies, keeps selected generator outputs and partial groups',()=>{
  const {doc,shot,still,image,video,other,input}=source();
  const original=structuredClone(doc);
  const fragment=captureFragment(doc,[shot.id,still.id,image.id,shot.id]);
  assert.deepEqual(doc,original);
  const {branch,selected,counts}=fragment;
  assert.deepEqual(counts,{nodes:6,edges:5,groups:1,assets:5,versions:4,selected:3,media:3});
  const [t,g,r,v,s,extra]=branch.nodes;
  assert.deepEqual(selected,[s.id,r.id,g.id]);
  assert.deepEqual(branch.groups[0].ids,[g.id,r.id,extra.id]);
  assert.equal(branch.groups[0].name,'色彩对照');
  assert.equal(G.source(branch,g,'text'),t);
  assert.equal(G.source(branch,v,'image'),r);
  assert.equal(G.source(branch,s,'result'),v);
  assert.equal(G.source(branch,extra,'result'),g);
  assert.deepEqual(g.versions,image.versions);
  assert.deepEqual(v.versions,video.versions);
  assert.deepEqual(v.image_crop,video.image_crop);
  assert.equal(G.version(branch,r).id,'first');
  assert.equal(G.version(branch,s).id,'film');
  assert.equal(G.version(branch,extra).id,'second');
  assert.equal(g.modelName,image.modelName);
  assert.ok(!JSON.stringify(fragment).includes(other.url));
  assert.deepEqual(branch.assetInfo[input.url],{tags:['参考图']});
  for(const graph of [branch,fragment.media]){
    assert.equal(graph.schema,2);
    assert.deepEqual(graph.pending,{});
    assert.deepEqual(graph.exports,[]);
    assert.equal(graph.timeline,null);
    assert.equal(graph.view,null);
    for(const key of ['nodes','edges','groups'])
      assert.ok(graph[key].every(a=>doc[key].every(b=>a.id!==b.id)));
  }
  const snap=structuredClone(fragment);
  doc.nodes[0].prompt='改动';
  doc.assetInfo[input.url].tags.push('新');
  video.versions[0].params.image_crop.zoom=2;
  video.image_crop.x=0;
  still.pinned=null;
  image.versions.pop();
  assert.deepEqual(fragment,snap);
});

test('media freezes only explicit sources in selection order, deduplicated by URL, with no live references',()=>{
  const {doc,shot,still,image,video,extra,audio,sound,input}=source();
  const {branch,media,counts}=captureFragment(doc,[audio.id,shot.id,still.id,image.id,video.id,extra.id]);
  assert.equal(counts.media,5);
  assert.deepEqual(media.nodes.map(n=>n.asset.url),[
    sound.url,output('d',true),output('b'),output('c'),output('e',true)
  ]);
  assert.deepEqual(media.nodes.map(n=>n.asset.id),['e','film','first','second','film2']);
  assert.deepEqual(media.assets,media.nodes.map(n=>n.asset));
  assert.deepEqual(media.edges,[]);
  assert.deepEqual(media.groups,[]);
  assert.equal(new Set(media.nodes.map(n=>[n.x,n.y].join())).size,5);
  for(const n of media.nodes){
    assert.equal(n.type,'asset');
    assert.ok(!('params' in n.asset));
    assert.ok(!('pinned' in n));
  }
  assert.ok(!JSON.stringify(media).includes(input.url));
  assert.deepEqual(Object.keys(media.assetInfo),[output('b')]);
  branch.assetInfo[output('b')].tags.push('分支');
  assert.deepEqual(media.assetInfo[output('b')].tags,['晨光']);

  const onlyShot=captureFragment(doc,[shot.id]);
  assert.equal(onlyShot.branch.nodes.length,5);
  assert.deepEqual(onlyShot.media.nodes.map(n=>n.asset.id),['film']);
  const onlyVideo=captureFragment(doc,[video.id]);
  assert.equal(onlyVideo.branch.nodes.length,6);
  assert.deepEqual(onlyVideo.media.nodes.map(n=>n.asset.id),['film2']);
});

test('empty outputs and text-only selections have no media graph and still paste as a branch',()=>{
  const doc=G.createDocument();
  const fragment=captureFragment(doc,[doc.nodes[1].id]);
  assert.equal(fragment.media,null);
  assert.equal(fragment.counts.media,0);
  assert.equal(captureFragment(doc,[doc.nodes[0].id]).media,null);
  const target=blank();
  assert.throws(()=>planPaste(fragment,target,{mode:'media'}),/素材/);
  assert.deepEqual(target,blank());
  const {nodes,selected}=planPaste(fragment,target,{mode:'branch'});
  assert.equal(nodes.length,3);
  assert.deepEqual(selected,[nodes[1].id]);
});

test('frame destinations, foreign canvas references and transient jobs cannot travel with a card',()=>{
  const doc=blank();
  const a={...asset('a'),originNodeId:'external',params:{url:output('c')}};
  const node=G.addNode(doc,'asset',-30,15,{asset:a,frameSource:{time:3,assetId:'external',
    composition:{index:72,fps:24}},originNodeId:'external',targetNodeId:'external',job:{id:'external'}});
  doc.assetInfo[a.url]={favorite:false,originNodeId:'external'};
  const result=captureFragment(doc,[node.id]);
  for(const graph of [result.branch,result.media]){
    assert.deepEqual(graph.assets,[asset('a')]);
    assert.deepEqual(graph.nodes[0].asset,asset('a'));
    assert.deepEqual(graph.assetInfo[a.url],{favorite:false});
    assert.ok(!('frameSource' in graph.nodes[0]));
    assert.ok(!JSON.stringify(graph).includes('external'));
    assert.ok(!JSON.stringify(graph).includes(output('c')));
  }
});

test('paste stages new IDs, preserves existing objects and resolves take collisions across repeated pastes',()=>{
  const {doc,shot,still,image}=source();
  const fragment=captureFragment(doc,[still.id,shot.id,image.id]);
  const current=G.createDocument();
  current.pending.genNode={id:'running'};
  current.timeline={clips:[]};
  current.assets.push({...asset('9'),id:'first'});
  current.assetInfo[output('b')]={name:'目标别名',tags:['目标标记']};
  const before=structuredClone({doc,current,fragment});
  const one=planPaste(fragment,current,{mode:'branch',x:80,y:-42});
  assert.deepEqual({doc,current,fragment},before);
  assert.deepEqual(Object.keys(one.patch).sort(),['assetInfo','assets','edges','groups','nodes']);
  assert.equal(one.patch.nodes[1],current.nodes[1]);
  assert.equal(one.patch.assets[0],current.assets[0]);
  assert.deepEqual(one.patch.assetInfo[output('b')],{name:'目标别名',tags:['目标标记'],favorite:true});
  assert.equal(Math.min(...one.nodes.map(n=>n.x)),80);
  assert.equal(Math.min(...one.nodes.map(n=>n.y)),-42);
  assert.equal(one.nodes[1].x-one.nodes[0].x,365);
  const next={...current,...one.patch};
  const two=planPaste(fragment,next,{mode:'branch',x:0,y:5});
  assert.ok(!('assets' in two.patch));
  assert.ok(!('assetInfo' in two.patch));
  const final={...next,...two.patch};
  for(const staged of [one,two]){
    const [,g,r,v,s]=staged.nodes;
    assert.deepEqual(staged.selected,[r.id,s.id,g.id]);
    assert.equal(G.source(final,r,'result'),g);
    assert.equal(G.source(final,v,'image'),r);
    assert.equal(G.source(final,s,'result'),v);
    assert.equal(r.pinned,g.versions[0].id);
    assert.notEqual(r.pinned,'first');
    assert.equal(G.media(final,r).url,output('b'));
    assert.equal(G.version(final,s).id,'film');
  }
  for(const key of ['nodes','edges','groups'])
    assert.equal(new Set(final[key].map(n=>n.id)).size,final[key].length);
  one.nodes[1].versions[0].params.seed=99;
  assert.deepEqual(fragment,before.fragment);
  assert.deepEqual(current,before.current);
});

test('media paste prefers destination assets, selects every new node and probes only pasted URLs',async t=>{
  const {doc,still,shot,audio,sound}=source();
  const fragment=captureFragment(doc,[audio.id,still.id,shot.id]);
  const current=blank();
  const existing={...sound,id:'existing',name:'目标原名'};
  current.assets=[existing,asset('9')];
  current.assetInfo[sound.url]={name:'收音'};
  const result=planPaste(fragment,current,{mode:'media',x:-10,y:42});
  assert.deepEqual(result.selected,result.nodes.map(n=>n.id));
  assert.equal(result.nodes.length,3);
  assert.equal(result.nodes[0].x,-10);
  assert.equal(result.nodes[0].y,42);
  assert.deepEqual(result.nodes[0].asset,existing);
  assert.notEqual(result.nodes[0].asset,existing);
  assert.equal(result.patch.assets.length,4);
  assert.equal(result.patch.assetInfo[sound.url].name,'收音');
  assert.ok(!('groups' in result.patch)&&!('edges' in result.patch));
  const urls=[];
  t.mock.method(globalThis,'fetch',async(url,{method})=>{
    assert.equal(method,'HEAD');
    urls.push(url);
    return {ok:true};
  });
  await verifyRestore(result);
  assert.deepEqual(urls,[sound.url,output('b'),output('d',true)]);
});

test('invalid sources, broken pins, stale selections and over-capacity fail without writes',()=>{
  const {doc,still}=source();
  const fragment=captureFragment(doc,[still.id]);
  assert.throws(()=>captureFragment(doc,[]),/选择/);
  assert.throws(()=>captureFragment(doc,['absent']));
  still.pinned='missing';
  assert.throws(()=>captureFragment(doc,[still.id]),/版本/);
  const target=blank();
  for(const mode of ['other','',null])assert.throws(()=>planPaste(fragment,target,{mode}));
  assert.throws(()=>planPaste(fragment,target,{mode:'branch',x:NaN}));
  assert.throws(()=>planPaste({...fragment,media:fragment.branch},target,{mode:'media'}));
  fragment.media.nodes[0].asset.url='https://example.invalid/file.png';
  assert.throws(()=>planPaste(fragment,target,{mode:'media'}),/本机/);
  assert.deepEqual(target,blank());
  target.nodes=Array.from({length:4096},(_,i)=>({id:'text'+i,type:'text',prompt:'',x:i,y:0}));
  const before=structuredClone(target);
  assert.throws(()=>planPaste(fragment,target,{mode:'branch'}),/容量/);
  assert.deepEqual(target,before);
});

test('a received branch rebuilds the same visible media even when two take IDs share one file',()=>{
  const doc=G.createDocument();
  const [,gen,result]=doc.nodes;
  G.record(doc,gen,{id:'one',image_url:output('a')},{seed:1});
  G.record(doc,gen,{id:'two',image_url:output('a')},{seed:2});
  result.pinned='one';
  const first=captureFragment(doc,[gen.id,result.id]);
  const received=captureFragment(first.branch,first.selected);
  assert.equal(received.counts.versions,2);
  assert.equal(received.counts.media,1);
  assert.equal(received.media.nodes[0].asset.id,'two');
  assert.equal(G.version(received.branch,received.branch.nodes[2]).id,'one');
  const reverse=captureFragment(doc,[result.id,gen.id]);
  assert.equal(reverse.media.nodes[0].asset.id,'one');
  assert.deepEqual(reverse.counts,received.counts);
});

test('target names count toward final document capacity before any staged changes are returned',()=>{
  const {doc,audio,sound}=source();
  const fragment=captureFragment(doc,[audio.id]);
  const target=blank();
  target.assets.push({...sound,name:'n'.repeat(4*1024**2)});
  for(const mode of ['media','branch'])assert.throws(()=>planPaste(fragment,target,{mode}),/过大/);
  assert.equal(target.nodes.length,0);
  assert.equal(fragment.media.nodes[0].asset.name,sound.name);
});
