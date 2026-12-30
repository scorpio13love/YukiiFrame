import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {capture,instantiate} from '../web/template-graph.js';

const ids=(...nodes)=>new Set(nodes.map(n=>n.id));
const all=doc=>ids(...doc.nodes);
const ofType=(doc,type)=>doc.nodes.filter(n=>n.type===type);
const image=id=>({id,kind:'image',name:'参考图',url:'/api/assets/'+id.repeat(64)});

test('P-H3 templates store anonymous slots, validate order and reject duplicate pictures',()=>{
  const doc=G.createDocument();
  const gen=ofType(doc,'gen')[0];
  G.connect(doc,G.addNode(doc,'asset',0,0,{asset:image('a')}),gen);
  gen.extra_images=[image('b').url,image('c').url];
  const template=capture(doc,all(doc),'多参考图');
  assert.ok(!JSON.stringify(template).includes('/api/assets/'));
  const images=['d','e','f'].map(image);
  const nodes=instantiate(G.createDocument(true),template,{images});
  assert.deepEqual(nodes.find(n=>n.type==='gen').extra_images,images.slice(1).map(a=>a.url));
  assert.throws(()=>instantiate(G.createDocument(true),template,{images:[images[1],...images.slice(1)]}),/不同/);
  template.edges.find(e=>e.port==='ref3').port='ref4';
  assert.throws(()=>instantiate(G.createDocument(true),template,{images}),/前一个/);
});

test('film capture includes input/output wiring and controls but never local state',()=>{
  const doc=G.createFilmDocument();
  const [prompt,still,result,video]=doc.nodes;
  Object.assign(still,{model:'private-id',modelName:'private-name',seed:0,steps:1,size:'256x1024',strength:.1});
  G.record(doc,still,{id:'private-job',image_url:'private-url'},G.settings(doc,still));
  result.pinned='private-job';
  Object.assign(video,{steps:50,seed:2147483647,fps:14,motion_bucket_id:1,noise_aug_strength:0,segments:4,
    video_size:'576x1024',image_crop:{x:.125,y:1,zoom:3}});
  G.group(doc,ids(prompt,still,result),' 雪山 ');
  const before=structuredClone(doc);
  const t=capture(doc,all(doc),'  雪景短片  ');
  assert.deepEqual(t,{
    format:'yukii.template',version:1,name:'雪景短片',
    nodes:[
      {type:'text',x:0,y:58,prompt:G.sample},
      {type:'gen',x:365,y:0,video:false,seed:0,steps:1,size:'256x1024',strength:.1},
      {type:'result',x:750,y:2},
      {type:'gen',x:1180,y:2,video:true,steps:50,seed:2147483647,fps:14,motion_bucket_id:1,
        noise_aug_strength:0,segments:4,video_size:'576x1024',image_crop:{x:.125,y:1,zoom:3}},
      {type:'result',x:1570,y:2},
    ],
    edges:[{from:0,to:1,port:'text'},{from:1,to:2,port:'result'},
      {from:2,to:3,port:'image'},{from:3,to:4,port:'result'}],
    groups:[{name:'雪山',ids:[0,1,2]}],
  });
  assert.equal(capture(doc,all(doc),'留白',false).nodes[0].prompt,'');
  t.nodes[3].image_crop.zoom=1;
  assert.deepEqual(doc,before);
});

test('group selection shares one image slot, never captures an unselected upstream generator',()=>{
  const doc=G.createBoardDocument();
  const t=capture(doc,new Set(doc.groups[0].ids),'晨昏');
  assert.equal(ofType(t,'gen').length,2);
  assert.deepEqual(ofType(t,'text').map(n=>n.prompt),[doc.nodes[3].prompt,doc.nodes[6].prompt]);
  assert.equal(ofType(t,'image').length,1);
  assert.ok(ofType(t,'image')[0].x<ofType(t,'text')[0].x);
  assert.equal(t.groups[0].ids.length,6);
  const target=G.createDocument(true);
  const added=instantiate(target,t,{images:[image('a')],prompts:['','夕阳']});
  const [a,b]=ofType(target,'gen');
  const reference=G.source(target,a,'image');
  assert.equal(reference,G.source(target,b,'image'));
  assert.deepEqual(reference.asset,image('a'));
  assert.equal(G.source(target,a,'text').prompt,'');
  assert.equal(G.source(target,b,'text').prompt,'夕阳');
  assert.deepEqual(target.groups[0].ids,t.groups[0].ids.map(i=>added[i].id));
  const single=capture(doc,ids(doc.nodes[4]),'单镜头');
  assert.equal(single.groups.length,0);
  assert.equal(ofType(single,'text')[0].prompt,'');
  assert.equal(ofType(single,'result').length,1);
  assert.equal(ofType(single,'image').length,1);
});

test('shared unselected text stays blank and multiple local references to one file use one slot',()=>{
  const doc=G.createDocument();
  const [text,a]=doc.nodes,b=G.addNode(doc,'gen',365,650);
  G.connect(doc,text,b);
  for(const gen of [a,b]){
    const source=G.addNode(doc,'asset',-880,gen.y,{asset:image('f')});
    G.connect(doc,source,gen);
  }
  const t=capture(doc,ids(a,b),'相同参考');
  assert.equal(ofType(t,'text').length,1);
  assert.equal(ofType(t,'text')[0].prompt,'');
  assert.equal(ofType(t,'image').length,1);
  assert.equal(ofType(t,'result').length,2);
  assert.doesNotMatch(JSON.stringify(t),/api\/assets|参考图|asset|\.png/);
  assert.equal(ofType(capture(doc,ids(a,b,text),'提示词'),'text')[0].prompt,G.sample);
});

test('duplicated groups keep independent controls while sharing one reference slot',()=>{
  const doc=G.createDocument();
  const reference=G.addNode(doc,'asset',0,380,{asset:image('a')});
  G.connect(doc,reference,doc.nodes[1]);
  G.group(doc,all(doc),'镜头');
  G.duplicate(doc,all(doc),0,900);
  const t=capture(doc,all(doc),'两组');
  assert.equal(ofType(t,'image').length,1);
  assert.equal(t.groups.length,2);
  for(const group of t.groups)assert.deepEqual(group.ids.map(i=>t.nodes[i].type),['text','gen','result']);
  const target=G.createDocument(true);
  instantiate(target,t,{images:[image('b')]});
  const [a,b]=ofType(target,'gen');
  assert.equal(G.source(target,a,'image'),G.source(target,b,'image'));
});

test('missing required inputs and outputs become editable slots in deterministic order',()=>{
  const doc=G.createDocument(true);
  const a=G.addNode(doc,'gen',-20,-300);
  const b=G.addNode(doc,'gen',-20,300,{video:true,image_fit:'contain'});
  const c=G.addNode(doc,'gen',-20,950,{video:true});
  const t=capture(doc,ids(c,b,a),'补齐');
  assert.equal(t.nodes.length,9);
  assert.equal(ofType(t,'image').length,2);
  assert.equal(ofType(t,'text').length,1);
  assert.equal(ofType(t,'result').length,3);
  assert.equal(new Set(t.nodes.map(n=>n.x+','+n.y)).size,9);
  const target=G.createDocument(true);
  const [still,first,last]=instantiate(target,t,{images:[image('a'),image('b')]});
  assert.equal(G.source(target,still,'text').prompt,'');
  assert.equal(G.source(target,first,'image').asset.id,'a');
  assert.equal(first.image_fit,'contain');
  assert.equal(G.source(target,last,'image').asset.id,'b');
  assert.equal(G.source(target,still,'image'),null);
});

test('insertion creates independent ids and groups, preserves prior canvas, binds models only',()=>{
  const doc=G.createFilmDocument();
  G.group(doc,all(doc),'原分组');
  doc.timeline={clips:[{id:'clip'}]};
  doc.pending={genNode:{id:'job'}};
  doc.nodes[3].image_crop={x:0,y:1,zoom:1.2};
  const t=capture(doc,all(doc),'雪景');
  for(const n of t.nodes){n.x-=20.5;n.y-=75;}
  const before=structuredClone(doc),original=structuredClone(t);
  const added=instantiate(doc,t,{x:-55.5,y:42.75,bindModel:gen=>{
    gen.model=gen.video?'video':'still';
    gen.modelName='本机模型';
    gen.steps=49;
    if(gen.video)gen.image_crop.x=.8;
  }});
  assert.equal(Math.min(...added.map(n=>n.x)),-55.5);
  assert.equal(Math.min(...added.map(n=>n.y)),42.75);
  assert.equal(added[1].model,'still');
  assert.equal(added[3].model,'video');
  assert.equal(added[1].modelName,'本机模型');
  assert.equal(added[1].steps,4);
  assert.equal(added[3].image_crop.x,0);
  assert.equal(added[0].prompt,G.sample);
  assert.deepEqual(added[1].versions,[]);
  assert.equal(added[2].pinned,null);
  assert.equal(G.source(doc,added[3],'image'),added[2]);
  assert.equal(G.source(doc,added[2],'result'),added[1]);
  const again=instantiate(doc,t,{bindModel:()=> 'new-model'});
  assert.equal(again[1].model,'new-model');
  assert.equal(G.source(doc,again[3],'image'),again[2]);
  assert.notEqual(again[3].image_crop,added[3].image_crop);
  for(const key of ['nodes','edges','groups']){
    assert.deepEqual(doc[key].slice(0,before[key].length),before[key]);
    assert.equal(ids(...doc[key]).size,doc[key].length);
  }
  assert.deepEqual(doc.pending,before.pending);
  assert.deepEqual(doc.timeline,before.timeline);
  assert.deepEqual(t,original);
});

test('asset, model, prompt and graph errors leave no partially inserted nodes or assets',()=>{
  const source=G.createBoardDocument(),dest=G.createFilmDocument();
  const t=capture(source,new Set(source.groups[0].ids),'晨昏');
  const before=structuredClone(dest);
  let calls=0;
  for(const opts of [
    {},{images:[{...image('a'),kind:'video'}]},
    {images:[image('a')],prompts:['ok','长'.repeat(2001)]},
    {images:[image('a')],bindModel:()=>{if(++calls===2)throw Error('模型不可用');}},
  ]){
    assert.throws(()=>instantiate(dest,t,opts));
    assert.deepEqual(dest,before);
  }
  assert.equal(calls,2);
  for(const change of [
    copy=>copy.edges.push(copy.edges[0]),
    copy=>copy.groups[0].ids.push(999),
    copy=>copy.nodes[1].x=Infinity,
    copy=>copy.edges[0].port='other',
  ]){
    const bad=structuredClone(t);
    change(bad);
    assert.throws(()=>instantiate(dest,bad,{images:[image('a')]}));
    assert.deepEqual(dest,before);
  }
  const existing=image('a');
  G.remember(dest,existing);
  instantiate(dest,t,{images:[existing]});
  assert.deepEqual(dest.assets,[existing]);
});

test('capture rejects invalid graph settings, cycles, surplus nodes and oversize text',()=>{
  const doc=G.createFilmDocument(),[prompt,gen,result,video]=doc.nodes;
  assert.throws(()=>capture(doc,ids(prompt,result),'无生成器'),/生成/);
  for(const name of ['  ','字'.repeat(61)])assert.throws(()=>capture(doc,all(doc),name));
  prompt.prompt='🌙'.repeat(2000);
  assert.equal(capture(doc,all(doc),'🌙'.repeat(60)).nodes[0].prompt,prompt.prompt);
  prompt.prompt+='末';
  assert.throws(()=>capture(doc,all(doc),'长文本'),/2000/);
  assert.equal(capture(doc,all(doc),'留空',false).nodes[0].prompt,'');
  prompt.prompt='';
  for(const changes of [{size:'257x512'},{size:'000512x768'},{seed:2147483648},{steps:0},{strength:.01}]){
    const bad=structuredClone(doc);
    Object.assign(bad.nodes[1],changes);
    assert.throws(()=>capture(bad,all(bad),'图片'));
  }
  for(const changes of [{segments:5},{fps:3},{motion_bucket_id:256},{noise_aug_strength:NaN},
    {image_fit:'blur'},{video_size:'480x640'},{image_crop:{x:0,y:1,zoom:4,extra:true}}]){
    const bad=structuredClone(doc);
    Object.assign(bad.nodes[3],changes);
    assert.throws(()=>capture(bad,all(bad),'视频'));
  }
  doc.edges.push({from:result.id,to:gen.id,port:'image'});
  assert.throws(()=>capture(doc,ids(gen,video),'循环'),/循环/);
  const many=G.createDocument(true);
  for(let i=0;i<43;i++)G.addNode(many,'gen',0,i*700);
  assert.throws(()=>capture(many,all(many),'过多'),/128/);
});
