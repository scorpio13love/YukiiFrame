import test from 'node:test';
import assert from 'node:assert/strict';
import {win32} from 'node:path';
import * as G from '../web/graph.js';
import {compareArchive} from '../web/archive-diff.js';

const rows=(diff,section)=>diff.sections.find(s=>s.id===section)?.rows??[];
const row=(diff,section,id)=>rows(diff,section).find(r=>r.id===id);
const details=(...keys)=>row(...keys).details.join('\n');
const still={id:'first',kind:'image',name:'湖岸',url:'/outputs/secret.png'};
const image={id:'photo',kind:'image',name:still.name,assetId:still.id,url:still.url,start:0,duration:3};
const video={id:'movie',kind:'video',name:'湖岸推进',assetId:'motion',url:'/outputs/lake.mp4',
  originNodeId:'out',start:1,duration:2,sourceDuration:12};
function film(){
  const doc=G.createFilmDocument();
  const [,gen,result,motion]=doc.nodes;
  G.group(doc,new Set([gen.id,result.id]),'湖岸分镜');
  G.record(doc,gen,{id:still.id,image_url:still.url},G.settings(doc,gen));
  G.record(doc,motion,{id:'motion',video_url:video.url},G.settings(doc,motion));
  doc.assetInfo={[still.url]:{name:'晨雾',tags:['自然','清晨'],favorite:true}};
  doc.timeline={width:1280,height:720,fps:24,workArea:{first:24,end:48},
    clips:[{...image},{...video,transition:{type:'dissolve',duration:.5}}],
    audio:[{id:'voice',name:'旁白',kind:'audio',url:'/api/assets/voice.wav',at:.25,duration:2}],
    cutaways:[{...image,id:'insert',at:.5,duration:.5}],
    overlays:[{...image,id:'pip',at:1,x:.3,y:.4,scale:.25,opacity:.8}],
    captions:[{id:'line',start:.1,end:2,text:'清晨的湖岸',position:'bottom',style:'plain'}]};
  return doc;
}

test('clip groups compare visible ranges without exposing generated ids',()=>{
  const a=film(),b=structuredClone(a);
  for(const c of b.timeline.clips)c.editGroup= '00000000-0000-0000-0000-000000000000';
  const text=details(compareArchive(a,b),'clips','movie');
  assert.match(text,/组合.*第 1 至 2 段/);
  assert.doesNotMatch(text,/00000000/);
  for(const c of a.timeline.clips)c.editGroup='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  assert.equal(compareArchive(a,b).counts.changed,0);
});

test('stable IDs, key order, implicit defaults and transient fields',()=>{
  assert.deepEqual(compareArchive({},{}),{sections:[],counts:{added:0,removed:0,changed:0,same:0}});
  const a=film(),snapshot=structuredClone(a);
  const b=JSON.parse(JSON.stringify(a,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.entries(v).reverse()):v));
  Object.assign(b,{view:{x:12,zoom:.8},pending:[{}],exports:[{}],running:true});
  Object.assign(b.nodes[3],{pending:{job:'1'},progress:.9,status:'running',fps:7,motion_bucket_id:127,
    noise_aug_strength:.02,segments:1,image_fit:'cover',video_size:'1024x576',image_crop:{zoom:1,x:.5,y:.5}});
  Object.assign(b.timeline.clips[1],{speed:1,muted:false,volume:1,fadeOut:0,fit:'contain'});
  b.assetInfo[still.url].tags.reverse();
  b.groups[0].ids.reverse();
  b.assets.reverse();
  b.nodes.reverse();
  b.edges.reverse();
  const baseline=structuredClone(b),d=compareArchive(a,b);
  assert.deepEqual(a,snapshot);
  assert.deepEqual(b,baseline);
  assert.equal(d.sections.length,12);
  const all=d.sections.flatMap(s=>s.rows);
  assert.deepEqual(d.counts,{added:0,removed:0,changed:0,same:all.length});
  assert.ok(all.every(r=>r.state==='same'&&r.before===r.after&&!r.details));
});

test('node numbers follow the archive after removal, local model names follow the current document',()=>{
  const a=G.createDocument();
  Object.assign(a.nodes[1],{model:'local',modelName:'旧名称'});
  const b=structuredClone(a);
  G.removeNodes(b,new Set(['textNode']));
  Object.assign(b.nodes[0],{seed:72,modelName:'本地新名称'});
  G.addNode(b,'text',40,20,{prompt:'月色'});
  const d=compareArchive(a,b);
  assert.deepEqual(rows(d,'nodes').map(r=>[r.label,r.state]),[
    ['提示词 · 节点 1','removed'],['图片生成 · 节点 2','changed'],
    ['生成结果 · 节点 3','same'],['提示词 · 节点 4','added']
  ]);
  const gen=row(d,'nodes','genNode');
  assert.match(gen.before,/本地新名称/);
  assert.match(gen.after,/本地新名称/);
  assert.deepEqual(gen.details,['种子 42 → 72']);
  assert.match(row(d,'edges',a.edges[0].id).before,/来源 节点 1.*目标 节点 2/);
});

test('moving a generator only changes its layout, prompt edits show the changed passage',()=>{
  const a=film(),b=structuredClone(a);
  b.nodes[1].x+=40;
  let d=compareArchive(a,b);
  assert.equal(d.counts.changed,1);
  assert.equal(row(d,'nodes','genNode').state,'same');
  assert.match(details(d,'layout','genNode'),/365 → 405/);
  const text='湖水和松林'.repeat(300);
  a.nodes[0].prompt=text+'早晨';
  b.nodes[0].prompt=text+'傍晚';
  Object.assign(b.nodes[1],{size:'768x512',seed:721,strength:.45,steps:12});
  Object.assign(b.nodes[3],{video_size:'576x1024',fps:14,segments:3,motion_bucket_id:70,
    noise_aug_strength:.01,image_crop:{x:0,y:.5,zoom:2}});
  d=compareArchive(a,b);
  assert.match(details(d,'nodes','textNode'),/早晨.*傍晚/);
  assert.match(row(d,'nodes','textNode').before,/早晨/);
  assert.match(row(d,'nodes','textNode').after,/傍晚/);
  assert.match(details(d,'nodes','genNode'),/种子 42 → 721/);
  assert.match(details(d,'nodes','genNode'),/768 × 512/);
  const motion=details(d,'nodes',b.nodes[3].id);
  for(const field of ['576 × 1024','帧率','段数','运动强度','首帧扰动','首帧构图'])assert.ok(motion.includes(field));
});

test('versions belong to individual generators, locking and following the latest are distinct',()=>{
  const a=film(),b=structuredClone(a);
  b.nodes[2].pinned=still.id;
  assert.match(details(compareArchive(a,b),'nodes','imageNode'),/跟随最新.*锁定/);
  G.record(b,b.nodes[1],{id:'second',image_url:'/outputs/secret2.png'},G.settings(b,b.nodes[1]));
  b.nodes[1].versions[0].params.seed=17;
  G.duplicate(b,new Set(['genNode']));
  const d=compareArchive(a,b);
  assert.equal(rows(d,'versions').length,5);
  assert.equal(rows(d,'versions').filter(r=>r.state==='added').length,3);
  assert.match(details(d,'versions','genNode:first'),/种子 42 → 17/);
  assert.equal(row(d,'versions','genNode:second').before,'—');
  assert.equal(row(compareArchive(b,a),'versions','genNode:second').after,'—');
  assert.match(row(d,'nodes','imageNode').after,/第 1 版/);
});

test('connection, group, library membership, aliases, tags and changing references',()=>{
  const a=film(),b=structuredClone(a);
  const text=G.addNode(b,'text',8,14,{prompt:'湖岸'});
  const edge=G.connect(b,text,b.nodes[1]);
  b.groups[0].ids.push(text.id);
  b.groups[0].name='新分镜';
  b.assetInfo[still.url]={name:'暮色',tags:['自然','黄昏']};
  G.addNode(b,'asset',0,0,{asset:{...still}});
  const d=compareArchive(a,b);
  assert.equal(row(d,'edges',a.edges[0].id).state,'removed');
  assert.equal(row(d,'edges',edge.id).state,'added');
  assert.equal(rows(d,'layout').length,a.nodes.length);
  assert.match(details(d,'groups',b.groups[0].id),/成员/);
  const asset=details(d,'assets',still.id);
  for(const text of ['晨雾','暮色','黄昏','收藏','引用'])assert.ok(asset.includes(text));
  assert.ok(rows(d,'assets').some(r=>r.label.includes('旁白')));
  const ref={assetInfo:{[still.url]:{name:'标记'}}};
  const single=compareArchive(ref,{...ref,assets:[still]});
  assert.equal(rows(single,'assets').length,1);
  assert.match(details(single,'assets',still.id),/已入库/);
});

test('all editing tracks, transitions, overlapping start, nested camera, work area and subtitle visibility',()=>{
  const a=film(),b=structuredClone(a),t=b.timeline;
  Object.assign(t,{width:720,height:1280,fps:30,workArea:{first:0,end:30},captionsHidden:true});
  Object.assign(t.clips[1],{speed:2,start:3,fit:'cover',camera:[{t:0,x:.5,y:.4,zoom:1.4}],
    transition:{type:'wiperight',duration:1},volume:.2,muted:true,fadeOut:.5});
  Object.assign(t.audio[0],{volume:.5,at:0,fadeIn:.4});
  Object.assign(t.overlays[0],{x:0,y:.9,opacity:.2,scale:.4});
  Object.assign(t.cutaways[0],{disabled:true,fit:'contain'});
  Object.assign(t.captions[0],{start:.2,end:2.4,style:'gold',text:'湖畔'});
  const d=compareArchive(a,b);
  assert.match(details(d,'timeline','format'),/720 × 1280/);
  assert.match(details(d,'timeline','workArea'),/第 25 至 48 帧.*第 1 至 30 帧/);
  assert.match(details(d,'timeline','captionsHidden'),/是 → 否/);
  const clip=details(d,'clips','movie');
  for(const text of ['2.5 秒 → 2 秒','向右擦除','构图','静音','速度','源入点','淡出'])assert.ok(clip.includes(text));
  assert.match(details(d,'audio','voice'),/100% → 50%/);
  assert.match(details(d,'overlays','pip'),/不透明度/);
  assert.match(details(d,'cutaways','insert'),/启用 是 → 否/);
  assert.match(details(d,'captions','line'),/清晨的湖岸 → 湖畔/);
  delete t.workArea;
  assert.equal(row(compareArchive(a,b),'timeline','workArea').state,'removed');
});

test('ordering is meaningful for main shots and overlay stack, cutaways are located by time',()=>{
  const a=film();
  delete a.timeline.clips[1].transition;
  a.timeline.overlays.push({...a.timeline.overlays[0],id:'above'});
  a.timeline.cutaways.push({...a.timeline.cutaways[0],id:'insert2',at:2});
  const b=structuredClone(a);
  for(const lane of ['clips','overlays','cutaways'])b.timeline[lane].reverse();
  const d=compareArchive(a,b);
  assert.match(details(d,'clips','movie'),/顺序 2 → 1/);
  assert.match(details(d,'overlays','above'),/层级/);
  assert.ok(rows(d,'cutaways').every(r=>r.state==='same'));
  assert.ok(rows(d,'assets').every(r=>r.state==='same'));
});

test('no raw URLs, paths or unbounded text in rows, even if the sensitive value changed',()=>{
  const a=film();
  a.nodes[0].prompt='参照 https://private.test/input.jpg 和 file:///fixture/private-prompt.txt';
  a.nodes[1].model=win32.join('X:','private','model.safetensors');
  a.assetInfo[still.url].name='素材位于：/fixture/private-scene.png';
  a.timeline.captions[0].text='private/video/shot.png';
  a.timeline.clips[0].name='云'.repeat(300);
  const b=structuredClone(a);
  b.nodes[0].prompt='参照 https://private.test/new.jpg 和 file:///fixture/private-new.txt';
  b.nodes[1].model='/fixture/private-model';
  b.timeline.clips[0].url='/api/assets/private.png';
  const d=compareArchive(a,b);
  assert.doesNotMatch(JSON.stringify(d),/private|outputs|secret|api\/assets|https:|file:/i);
  for(const r of d.sections.flatMap(s=>s.rows)){
    for(const s of [r.label,r.before,r.after,...(r.details??[])])assert.ok(s.length<=180);
  }
  assert.equal(row(d,'nodes','textNode').state,'changed');
  assert.match(details(d,'clips','photo'),/引用/);
  assert.equal(rows(d,'assets').filter(r=>r.state==='added').length,1);
  assert.match(row(d,'assets',still.id).after,/晨雾|已入库 是/);
});

test('a large unbroken prompt keeps the edit visible without copying the full prompt into the report',()=>{
  const a=G.createDocument();
  a.nodes[0].prompt='n'.repeat(80_000)+'🌅'.repeat(20_000);
  const b=structuredClone(a);
  b.nodes[0].prompt+='落日';
  const d=compareArchive(a,b);
  assert.match(row(d,'nodes','textNode').after,/落日/);
  assert.ok(JSON.stringify(d).length<4000);
});
