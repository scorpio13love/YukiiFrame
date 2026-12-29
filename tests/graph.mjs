import test from 'node:test';
import assert from 'node:assert/strict';
import {layout} from '../web/layout.js';
import '../web/transitions.js';
import '../web/replace.js';
import {
  Revisions, addNode, connect, createDocument, createFilmDocument, createBoardDocument, disconnect, duplicate, group,
  media, orderGroup, outputPort, planBranch, record, remember, removeNodes, sameSettings, settings, source, version,
  videoFrames, videoOptions, videoSize, initialVideoEdit, compositeFraming, planSelection, selectionTargets,
} from '../web/graph.js';

test('rough cut order is by node, preserves non-media slots, rejects changed versions and partial lists',()=>{
  const doc=createDocument(true);
  const still={kind:'image',id:'first',url:'same.png'};
  const a=addNode(doc,'asset',20,80,{asset:still});
  const gen=addNode(doc,'gen',350,0,{versions:[still]});
  const result=addNode(doc,'result',700,0);
  connect(doc,gen,result);
  group(doc,new Set([a.id,gen.id,result.id]));
  const g=doc.groups[0];
  const next=[result,a].map(node=>({...media(doc,node),originNodeId:node.id}));
  const saved=structuredClone(doc);
  for(const rows of [[next[0]],[next[0],next[0]],[{...next[0],originNodeId:'other'},next[1]]]){
    assert.throws(()=>orderGroup(doc,g,rows),/已变化/);
    assert.deepEqual(doc,saved);
  }
  gen.versions.push({...still,id:'new'});
  assert.throws(()=>orderGroup(doc,g,next),/已变化/);
  assert.deepEqual(g.ids,saved.groups[0].ids);
  gen.versions.pop();
  orderGroup(doc,g,next);
  saved.groups[0].ids=[result.id,gen.id,a.id];
  assert.deepEqual(doc,saved);
});

test('replacement cuts share a single boundary on rate changes, including half-frame ties',()=>{
  const {bounds,plan,validate,trim}=globalThis.YukiiReplace;
  const left={id:'a',...plan({first:2,end:5,fps:60})};
  const right={id:'b',...plan({first:5,end:8,fps:60})};
  for(const shots of [[left,right],[right,left]]){
    assert.equal(validate(shots),'');
    assert.deepEqual(bounds(left,30,shots),{first:1,end:2});
    assert.deepEqual(bounds(right,30,shots),{first:2,end:4});
  }
  assert.match(validate([left,{...right,at:.07}]),/重叠/);
  const clip={kind:'video',...plan({first:12,end:60,fps:24,seconds:2,start:.5,stretch:true})};
  assert.equal(clip.speed,.75);
  assert.deepEqual(trim(clip,'left',.5,24),{start:.875,duration:1.5,at:1});
  assert.deepEqual(trim(clip,'right',1,24),{duration:2});
  assert.throws(()=>plan({first:0,end:120,fps:24,seconds:.5,stretch:true}),/变速/);
});

test('retiming, hard cuts and range endpoints match the compositor frame grid',()=>{
  const {measure,sample,validate}=globalThis.YukiiTransitions;
  assert.equal(measure([{duration:.766667/2}],30).frames,11);
  assert.equal(measure([{duration:9/128}],24).duration,.070312);
  assert.equal(measure([{duration:11/128}],24).duration,.085938);
  const clips=[{duration:1.01},{duration:1}];
  assert.equal(sample(clips,24,1).clip,clips[1]);
  assert.equal(sample(clips,24,23/24).clip,clips[0]);
  assert.match(validate([{duration:.05},{duration:1}],10),/不足一帧/);
});

test('a composed still selects the closest SVD shape without losing picture edges',()=>{
  assert.deepEqual(compositeFraming({width:1280,height:720}),{});
  assert.deepEqual(compositeFraming({width:720,height:1280}),{video_size:'576x1024'});
  assert.deepEqual(compositeFraming({width:1080,height:1080}),{video_size:'768x768'});
  assert.deepEqual(compositeFraming({width:800,height:960}),{video_size:'768x768',image_fit:'contain'});
  assert.deepEqual(compositeFraming({width:1000,height:640}),{image_fit:'contain'});
});

test('first edit follows the exact video take and its matching still, never later model changes',()=>{
  const doc=createFilmDocument(), video=doc.nodes.find(n=>n.video);
  const crop={x:.15,y:.8,zoom:1.9}, still={kind:'image',url:'source'};
  const film={kind:'video',assetId:'one',url:'portrait'};
  video.video_size='768x768';
  video.versions=[
    {kind:'video',id:'one',url:'portrait',params:{url:'source',video_size:'576x1024',image_crop:crop}},
    {kind:'video',id:'two',url:'square',params:{url:'source',video_size:'768x768',image_fit:'contain'}},
  ];
  const square={kind:'video',assetId:'two',url:'square'};
  const edit=initialVideoEdit(doc,[still,film]);
  assert.deepEqual(edit,{width:720,height:1280,stills:[{index:0,fit:'cover',crop}]});
  assert.notEqual(edit.stills[0].crop,crop);
  assert.deepEqual(initialVideoEdit(doc,[film,{...film,start:2}]),{width:720,height:1280,stills:[]});
  assert.deepEqual(initialVideoEdit(doc,[still,square]),{
    width:1080,height:1080,stills:[{index:0,fit:'blur',crop:undefined}]
  });
  assert.deepEqual(initialVideoEdit(doc,[{...still,url:'other'},film]).stills,[]);
  assert.equal(initialVideoEdit(doc,[still]),null);
  assert.equal(initialVideoEdit(doc,[film,square]),null);
  assert.equal(initialVideoEdit(doc,[film,{...film,url:'external'}]),null);
  doc.timeline={width:1920,height:1080,clips:[]};
  assert.equal(initialVideoEdit(doc,[film]),null);
});

const ids = (...nodes) => new Set(nodes.map(n => n.id));

test('the storyboard template shares one base image across both grouped shots',()=>{
  const doc=createBoardDocument();
  const [base,first,second]=doc.nodes.filter(n=>n.type==='gen');
  assert.equal(doc.nodes.length,9);
  assert.equal(doc.groups.length,1);
  const targets=selectionTargets(doc,doc.groups[0].ids);
  assert.deepEqual(targets,[first,second]);
  const rows=planSelection(doc,targets);
  assert.deepEqual(rows.map(row=>row.node),[base,first,second]);
  assert.ok(rows.every(row=>row.run&&!row.node.video&&row.node.versions.length===0));
  assert.equal(source(doc,first,'image'),source(doc,second,'image'));
  assert.equal(source(doc,source(doc,first,'image'),'result'),base);
});

test('a stale source or destination cannot create an edge or replace a current input',()=>{
  const doc=createDocument();
  const [text,gen]=doc.nodes;
  const stale=addNode(doc,'text',0,0);
  removeNodes(doc,ids(stale));
  const before=structuredClone(doc);
  assert.throws(()=>connect(doc,stale,gen),/节点已更改/);
  assert.throws(()=>connect(doc,text,structuredClone(gen)),/节点已更改/);
  assert.deepEqual(doc,before);
});

test('canvas flow respects dependency depth, avoids fixed nodes and is stable',()=>{
  const doc=createFilmDocument();
  const nodes=doc.nodes.slice();
  nodes.forEach(n=>{n.x=-30;n.y=-100;});
  const branch=addNode(doc,'gen',-30,-100);
  connect(doc,nodes[0],branch);
  nodes.push(branch);
  const fixed=addNode(doc,'text',360,-50);
  const original=structuredClone(doc);
  const measure=n=>({w:n.type==='text'?200:310,h:n.type==='gen'?410:210});
  const result=layout(doc,ids(...nodes),measure);
  assert.deepEqual(doc,original);
  assert.ok(!result.has(fixed.id));
  for(const {from,to} of doc.edges)assert.ok(result.get(from).x+200<result.get(to).x);
  for(const n of nodes)Object.assign(n,result.get(n.id));
  for(const a of nodes)for(const b of doc.nodes)if(a!==b){
    assert.ok(a.x+measure(a).w<=b.x||b.x+measure(b).w<=a.x||
      a.y+measure(a).h<=b.y||b.y+measure(b).h<=a.y);
  }
  assert.deepEqual(layout(doc,ids(...nodes),measure),result);
});

test('arranging complete groups keeps member offsets and permits internal editing',()=>{
  const doc=createDocument(),[text,gen,out]=doc.nodes;
  const size=()=>({w:310,h:240});
  group(doc,ids(text,gen));
  const all=ids(...doc.nodes);
  for(const mode of ['row','column','grid','flow']){
    const positions=layout(doc,all,size,mode);
    assert.equal(positions.get(gen.id).x-positions.get(text.id).x,gen.x-text.x);
    assert.equal(positions.get(gen.id).y-positions.get(text.id).y,gen.y-text.y);
  }
  const column=layout(doc,ids(text,gen),size,'column');
  assert.equal(column.get(text.id).x,column.get(gen.id).x);
  assert.ok(column.get(text.id).y>column.get(gen.id).y);
  group(doc,ids(text,out));
  assert.throws(()=>layout(doc,all,size),/组间/);
  assert.equal(layout(doc,all,size,'grid').size,3);
});

test('independent nodes use a compact grid and can be placed on one axis',()=>{
  const doc=createDocument(true);
  for(let i=0;i<6;i++)addNode(doc,'text',0,0);
  const positions=mode=>Array.from(layout(doc,ids(...doc.nodes),()=>({w:100,h:80}),mode).values());
  assert.equal(new Set(positions('flow').map(p=>p.x)).size,3);
  assert.equal(new Set(positions('row').map(p=>p.y)).size,1);
  assert.equal(new Set(positions('column').map(p=>p.x)).size,1);
  assert.equal(new Set(positions('column').map(p=>p.y)).size,6);
});

test('a film template runs an image generator before the 25-step video node',()=>{
  const doc=createFilmDocument();
  const [,image,preview,video,clip]=doc.nodes;
  assert.equal(video.video,true);
  assert.equal(video.steps,25);
  assert.equal(source(doc,video,'image'),preview);
  assert.equal(source(doc,clip,'result'),video);
  assert.deepEqual(planBranch(doc,video),[image,video]);
  assert.equal(doc.assets.length,0);
});

test('an unfinished batch blocks video even when its first take matches the current settings',()=>{
  const doc=createFilmDocument();
  const [,image,preview,video]=doc.nodes;
  complete(doc,image,'first');
  const busy=n=>n===image;
  assert.deepEqual(planBranch(doc,video),[video]);
  assert.throws(()=>planBranch(doc,video,busy),/上游仍在生成，请等待完成或先锁定一个版本/);
  assert.deepEqual(planBranch(doc,video,n=>n===video),[video]);
  preview.pinned='first';
  assert.deepEqual(planBranch(doc,video,busy),[video]);
  preview.pinned='missing';
  assert.throws(()=>planBranch(doc,video,busy),/锁定的图片版本已缺失/);
});

test('a busy ancestor behind a cached generator matters only until the first pinned take',()=>{
  const {doc,gen,refine,preview,video}=branch();
  complete(doc,gen,'base');
  complete(doc,refine,'refined');
  const busy=n=>n===gen;
  assert.throws(()=>planBranch(doc,video,busy),/上游仍在生成/);
  preview.pinned='refined';
  assert.deepEqual(planBranch(doc,video,busy),[video]);
});

function workflow() {
  const doc = createDocument();
  const [text, gen, result] = doc.nodes;
  return {doc, text, gen, result};
}

function addImage(doc, id = 'reference') {
  const asset = {id, name:id, kind:'image', url:'/api/assets/' + id};
  remember(doc, asset);
  return addNode(doc, 'asset', 10, 20, {asset});
}

function complete(doc, gen, id) {
  record(doc, gen, {
    id, seed:gen.seed, image_url:'/outputs/' + id + '.png',
  }, settings(doc, gen));
}

function branch() {
  const root=workflow();
  const {doc,result}=root;
  const prompt=addNode(doc,'text',0,0,{prompt:'snow'});
  const refine=addNode(doc,'gen',0,0);
  const preview=addNode(doc,'result',0,0);
  const video=addNode(doc,'gen',0,0,{video:true});
  connect(doc,prompt,refine);
  connect(doc,result,refine);
  connect(doc,refine,preview);
  connect(doc,preview,video);
  return {...root,prompt,refine,preview,video};
}

test('settings equality ignores nested key order but preserves typed values and sequence order', () => {
  const a={seed:1,ref:{url:'one',weights:[1,2]}};
  const b={ref:{weights:[1,2],url:'one'},seed:1};
  assert.equal(sameSettings(a,b),true);
  assert.equal(sameSettings(a,{...b,seed:'1'}),false);
  assert.equal(sameSettings(a,{...b,strength:0}),false);
  assert.equal(sameSettings(a,undefined),false);
  assert.equal(sameSettings([],{}),false);
  b.ref.weights.reverse();
  assert.equal(sameSettings(a,b),false);
});

test('selection resolves live results in selection order and skips pinned or unrelated IDs',()=>{
  const {doc,gen,result,refine,preview,text,video}=branch();
  result.pinned='take';
  const orphan=addNode(doc,'result',0,0);
  const selected=new Set([preview.id,'missing',text.id,orphan.id,result.id,video.id,refine.id]);
  assert.deepEqual(selectionTargets(doc,selected),[refine,video]);
  assert.deepEqual(selectionTargets(doc,[result.id,video.id,gen.id,gen.id]),[video,gen]);
  assert.deepEqual(planSelection(doc,[]),[]);
});

test('selection schedules shared dependencies once and propagates only along live paths',()=>{
  const {doc,gen,refine,preview,video}=branch();
  const other=addNode(doc,'gen',0,0,{video:true});
  connect(doc,preview,other);
  const independent=addNode(doc,'gen',0,0,{video:true});
  connect(doc,addImage(doc),independent);
  complete(doc,gen,'base');
  complete(doc,refine,'refined');
  for (const n of [video,other,independent]) {
    record(doc,n,{id:n.id,video_url:'/movie.mp4'},settings(doc,n));
  }
  const targets=[video,independent,other,video], before=structuredClone(doc);
  const cache=planSelection(doc,targets);
  assert.deepEqual(cache.map(s=>s.node),[gen,refine,video,independent,other]);
  assert.deepEqual(cache.map(s=>s.target),[false,false,true,true,true]);
  assert.ok(cache.every(s=>!s.run && s.reason==='复用已有结果'));
  assert.deepEqual(planSelection(doc,targets,{force:true}).map(s=>s.run),[false,false,true,true,true]);
  const forced=planSelection(doc,[video,gen],{force:true});
  assert.deepEqual(forced.map(s=>s.reason),['强制生成','上游将更新','强制生成']);
  assert.deepEqual(forced.map(s=>s.target),[true,false,true]);
  assert.deepEqual(doc,before);
  gen.seed++;
  const changed=planSelection(doc,targets);
  assert.deepEqual(changed.map(s=>s.run),[true,true,true,false,true]);
  assert.equal(changed[0].reason,'参数已变化');
  assert.equal(changed.at(-1).reason,'上游将更新');
  preview.pinned='refined';
  assert.deepEqual(planSelection(doc,[gen,video]).map(s=>s.run),[true,false]);
  assert.deepEqual(planSelection(doc,[video],{isBusy:n=>n===refine}).map(s=>s.node),[video]);
});

test('selection checks each reachable input and busy state including cached targets',()=>{
  const {doc,gen,text,refine,video,preview}=branch();
  const unrelated=addNode(doc,'gen',0,0);
  complete(doc,gen,'base');
  assert.deepEqual(planSelection(doc,[video],{isBusy:n=>n===unrelated}).map(s=>s.run),[false,true,true]);
  assert.throws(()=>planSelection(doc,[video,gen],{isBusy:n=>n===gen}),/所选节点仍在生成/);
  assert.throws(()=>planSelection(doc,[video],{isBusy:n=>n===gen}),{nodeId:gen.id,message:/上游仍在生成/});
  assert.throws(()=>planSelection(doc,[structuredClone(gen)]),/生成节点/);
  assert.throws(()=>planSelection(doc,[gen,unrelated]),/提示词/);
  doc.edges.push({from:preview.id,to:gen.id,port:'image'});
  assert.throws(()=>planSelection(doc,[video]),/循环/);
  doc.edges.pop();
  text.prompt='  ';
  assert.throws(()=>planSelection(doc,[video]),{nodeId:gen.id,message:/提示词/});
  text.prompt='new';
  removeNodes(doc,new Set([refine.id]));
  assert.throws(()=>planSelection(doc,[gen,video]),{nodeId:video.id,message:/上游/});
});

test('a complete continuation reuses the starting seed while a partial version stays stale',()=>{
  const doc=createFilmDocument(), [,gen,,video]=doc.nodes;
  complete(doc,gen,'first');
  Object.assign(video,{segments:3,seed:2147483647});
  const params=settings(doc,video);
  for (const segments of [1,2,3]) {
    record(doc,video,{id:'clip'+segments,video_url:'/clip'+segments+'.mp4',
      seed:video.seed,segment_seed:(video.seed+segments-1)%2**31,segments},params);
    assert.equal(video.versions.at(-1).params.seed,video.seed);
    assert.equal(planSelection(doc,[video]).at(-1).run,segments!==3);
  }
  video.seed++;
  assert.equal(planSelection(doc,[video]).at(-1).run,true);
});

test('branch plans are upstream-first, rerun the target and skip independent unfinished work', () => {
  const {doc,gen,refine,video}=branch();
  addNode(doc,'gen',0,0);
  const before=structuredClone(doc);
  const plan=planBranch(doc,video);
  assert.deepEqual(plan,[gen,refine,video]);
  assert.equal(plan[0],gen);
  assert.deepEqual(doc,before);
  complete(doc,gen,'first');
  assert.deepEqual(planBranch(doc,video),[refine,video]);
  complete(doc,refine,'refined');
  record(doc,video,{id:'movie',video_url:'/movie.mp4'},settings(doc,video));
  assert.deepEqual(planBranch(doc,video),[video]);
  assert.deepEqual(planBranch(doc,refine),[refine]);
  assert.deepEqual(planBranch(doc,gen),[gen]);
});

test('a live chain propagates stale ancestors even while intermediate input URLs still match', () => {
  const {doc,text,gen,refine,video}=branch();
  complete(doc,gen,'one');
  complete(doc,refine,'two');
  const prior=gen.versions[0];
  prior.params=Object.fromEntries(Object.entries(prior.params).reverse());
  text.prompt=' '+text.prompt+' ';
  gen.strength=.5; // No reference image on this node, so strength is irrelevant.
  assert.deepEqual(planBranch(doc,video),[video]);
  refine.seed++;
  assert.deepEqual(planBranch(doc,video),[refine,video]);
  refine.seed--;
  text.prompt='new take';
  assert.deepEqual(settings(doc,refine),refine.versions[0].params);
  assert.deepEqual(planBranch(doc,video),[gen,refine,video]);
  complete(doc,gen,'three');
  assert.deepEqual(planBranch(doc,video),[refine,video]);
  gen.versions.at(-1).url='';
  assert.deepEqual(planBranch(doc,video),[gen,refine,video]);
});

test('pinned images end the dependency chain and never silently fall back to another take', () => {
  const {doc,text,gen,result,refine,preview,video,prompt}=branch();
  complete(doc,gen,'pin');
  result.pinned='pin';
  complete(doc,refine,'still');
  complete(doc,gen,'new');
  removeNodes(doc,ids(text));
  assert.deepEqual(planBranch(doc,video),[video]);
  result.pinned='missing';
  assert.throws(()=>planBranch(doc,video),/锁定.*缺失/);
  result.pinned='pin';
  gen.versions[0].url=null;
  assert.throws(()=>planBranch(doc,refine),/锁定.*缺失/);
  preview.pinned='still';
  prompt.prompt='';
  assert.deepEqual(planBranch(doc,video),[video]);
  assert.throws(()=>planBranch(doc,refine),/提示词/);
});

test('branch planning validates prompts, required image sources and target identity', () => {
  const {doc,text,gen,result,video}=branch();
  assert.throws(()=>planBranch(doc,result),/生成节点/);
  assert.throws(()=>planBranch(doc,structuredClone(video)),/生成节点/);
  text.prompt='   ';
  assert.throws(()=>planBranch(doc,video),/提示词/);
  const ref=addImage(doc);
  const edge=connect(doc,ref,video);
  assert.deepEqual(planBranch(doc,video),[video]);
  ref.asset.url='';
  assert.throws(()=>planBranch(doc,video),/图片/);
  ref.asset.kind='audio';
  ref.asset.url='audio.wav';
  assert.throws(()=>planBranch(doc,video),/图片/);
  disconnect(doc,edge.id);
  assert.throws(()=>planBranch(doc,video),/图片/);
  connect(doc,addNode(doc,'result',0,0),video);
  assert.throws(()=>planBranch(doc,video),/上游/);
  assert.throws(()=>planBranch(doc,gen),/提示词/);
});

test('invalid imported edges and cycles are rejected before any generation is scheduled', () => {
  const {doc,gen,preview,refine,video}=branch();
  doc.edges.push({from:preview.id,to:gen.id,port:'image'});
  const before=structuredClone(doc);
  assert.throws(()=>planBranch(doc,video),/循环/);
  assert.deepEqual(doc,before);
  doc.edges.pop();
  refine.video=true;
  assert.throws(()=>planBranch(doc,video),/视频/);
  refine.video=false;
  const wire=doc.edges.find(e=>e.to===video.id);
  doc.edges.push({...wire});
  assert.throws(()=>planBranch(doc,video),/多条连线/);
  doc.edges.pop();
  wire.from='missing';
  assert.throws(()=>planBranch(doc,video),/缺少输入/);
  wire.from=gen.id;
  assert.throws(()=>planBranch(doc,video),/图片输入/);
});

test('a starter graph resolves text → generation → result without storing binary media', () => {
  const {doc, text, gen, result} = workflow();
  assert.equal(createDocument(true).nodes.length, 0);
  assert.equal(source(doc, gen, 'text'), text);
  assert.equal(source(doc, result, 'result'), gen);
  assert.equal(media(doc, result), null);
  text.prompt = '  morning fog  ';
  gen.size = '768x512';
  assert.deepEqual(settings(doc, gen), {
    prompt:'morning fog', width:768, height:512,
    seed:gen.seed, steps:gen.steps, model_id:gen.model,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(doc)), doc);
});

test('replacing one input keeps the other ports, outputs and shared assets intact', () => {
  const {doc, gen, result} = workflow();
  const image = addImage(doc);
  const next = addNode(doc, 'text', 10, 10, {prompt:'night'});
  const first = connect(doc, image, gen);
  connect(doc, next, gen);
  assert.equal(connect(doc, image, gen).id, first.id);
  assert.equal(doc.edges.length, 3);
  assert.equal(source(doc, gen, 'text'), next);
  assert.equal(source(doc, gen, 'image'), image);
  assert.equal(source(doc, result, 'result'), gen);
  assert.equal(settings(doc, gen).url, image.asset.url);
  assert.equal(settings(doc, gen).strength, gen.strength);
  disconnect(doc, first.id);
  assert.equal('url' in settings(doc, gen), false);
  assert.equal('strength' in settings(doc, gen), false);
  assert.equal(doc.assets.length, 1);
});

test('a rejected edge cannot remove an existing connection or change its identity', () => {
  const {doc, text, gen, result} = workflow();
  const video = addNode(doc, 'asset', 0, 0, {asset:{kind:'video'}});
  assert.equal(outputPort(video), null);
  const before = structuredClone(doc);
  assert.throws(() => connect(doc, text, gen, 'image'));
  assert.throws(() => connect(doc, video, gen));
  assert.throws(() => connect(doc, text, result));
  assert.throws(() => connect(doc, gen, gen));
  assert.deepEqual(doc, before);
});

test('cycle detection follows every downstream edge before replacing an input', () => {
  const {doc, gen, result} = workflow();
  const other = addNode(doc, 'gen', 0, 0);
  const second = addNode(doc, 'result', 0, 0);
  connect(doc, addImage(doc), gen);
  connect(doc, result, other);
  connect(doc, other, second);
  const before = structuredClone(doc);
  assert.throws(() => connect(doc, result, gen), /循环/);
  assert.throws(() => connect(doc, second, gen), /循环/);
  assert.deepEqual(doc, before);
});

test('group membership is exclusive and groups with fewer than two nodes dissolve', () => {
  const {doc, text, gen, result} = workflow();
  const ref = addImage(doc);
  group(doc, ids(text, gen, result), 'A');
  group(doc, ids(gen, ref), 'B');
  assert.deepEqual(doc.groups.map(g => [g.name, g.ids]), [
    ['A', [text.id, result.id]], ['B', [gen.id, ref.id]],
  ]);
  removeNodes(doc, ids(ref));
  assert.deepEqual(doc.groups.map(g => g.name), ['A']);
});

test('removing generation nodes clears pins and incident edges, retaining unrelated media and clips', () => {
  const {doc, text, gen, result} = workflow();
  const other = addNode(doc, 'gen', 0, 0);
  const safe = connect(doc, text, other);
  complete(doc, gen, 'take-1');
  result.pinned = 'take-1';
  doc.timeline = {clips:[{id:'clip', url:media(doc, result).url, originNodeId:result.id}]};
  const timeline = structuredClone(doc.timeline);
  removeNodes(doc, ids(gen));
  assert.deepEqual(doc.edges, [safe]);
  assert.equal(result.pinned, null);
  assert.equal(media(doc, result), null);
  removeNodes(doc, ids(text, result));
  assert.deepEqual(doc.nodes, [other]);
  assert.deepEqual(doc.edges, []);
  assert.deepEqual(doc.timeline, timeline);
  assert.equal(doc.assets[0].url, timeline.clips[0].url);
});

test('copying a group remaps internal links and keeps upstream dependencies but not downstream consumers', () => {
  const {doc, text, gen, result} = workflow();
  const downstream = addNode(doc, 'gen', 0, 0);
  connect(doc, result, downstream);
  complete(doc, gen, 'take-1');
  group(doc, ids(gen, result), 'Pair');
  const [copy, output] = duplicate(doc, ids(gen, result), 20, -12);
  assert.equal(copy.x, gen.x + 20);
  assert.equal(copy.y, gen.y - 12);
  assert.equal(source(doc, copy, 'text'), text);
  assert.equal(source(doc, output, 'result'), copy);
  assert.equal(source(doc, downstream, 'image'), result);
  assert.equal(doc.edges.length, 5);
  assert.deepEqual(doc.groups[1].ids, [copy.id, output.id]);
  copy.versions[0].params.prompt = 'changed';
  assert.notEqual(gen.versions[0].params.prompt, 'changed');
  const [solo] = duplicate(doc, ids(result));
  assert.equal(source(doc, solo, 'result'), gen);
  assert.equal(doc.groups.length, 2);
  for (const collection of [doc.nodes, doc.edges, doc.groups]) {
    assert.equal(new Set(collection.map(v => v.id)).size, collection.length);
  }
});

test('pinned results stay stable, live results follow new takes, rewiring resets the pin', () => {
  const {doc, text, gen, result} = workflow();
  const live = addNode(doc, 'result', 0, 0);
  const consumer = addNode(doc, 'gen', 0, 0);
  connect(doc, gen, live);
  connect(doc, result, consumer);
  text.prompt = 'dawn';
  complete(doc, gen, 'one');
  result.pinned = 'one';
  text.prompt = 'dusk';
  gen.seed++;
  complete(doc, gen, 'two');
  complete(doc, gen, 'two');
  assert.equal(gen.versions.length, 2);
  assert.equal(doc.assets.length, 2);
  assert.equal(version(doc, result).params.prompt, 'dawn');
  assert.equal(version(doc, live).id, 'two');
  assert.equal(settings(doc, consumer).url, '/outputs/one.png');
  const other = addNode(doc, 'gen', 0, 0);
  complete(doc, other, 'three');
  connect(doc, other, result);
  assert.equal(result.pinned, null);
  assert.equal(version(doc, result).id, 'three');
  assert.equal(settings(doc, consumer).url, '/outputs/three.png');
});

test('video generation uses the connected still as source and records an MP4 result', () => {
  const {doc, gen, result} = workflow();
  gen.video = true;
  const ref = addImage(doc);
  connect(doc, ref, gen);
  const params = settings(doc, gen);
  assert.equal(params.url, ref.asset.url);
  assert.equal('prompt' in params, false);
  record(doc, gen, {id:'movie', seed:gen.seed, video_url:'/outputs/movie.mp4'}, params);
  assert.equal(media(doc, result).kind, 'video');
  assert.equal(media(doc, result).url, '/outputs/movie.mp4');
});

test('motion controls retain specific takes and legacy defaults across duplication',()=>{
  const doc=createFilmDocument(), [,still,,gen,result]=doc.nodes;
  const initial=settings(doc,gen);
  assert.deepEqual(videoOptions(initial),{fps:7,motion_bucket_id:127,noise_aug_strength:.02});
  assert.ok(!Object.hasOwn(initial,'fps'));
  const motion={fps:5,motion_bucket_id:73,noise_aug_strength:0};
  Object.assign(gen,motion);
  const params=settings(doc,gen);
  assert.deepEqual(videoOptions(params),motion);
  assert.equal('fps' in settings(doc,still),false);
  record(doc,gen,{id:'a',seed:gen.seed,video_url:'/outputs/a.mp4'},params);
  const [copy]=duplicate(doc,ids(gen));
  assert.deepEqual(videoOptions(copy),motion);
  Object.assign(gen,videoOptions());
  assert.deepEqual(settings(doc,gen),initial);
  assert.deepEqual(videoOptions(version(doc,result).params),motion);
});

test('framing only affects video settings and preserves old default takes',()=>{
  const doc=createFilmDocument(), [,still,,gen,result]=doc.nodes;
  const legacy=settings(doc,gen);
  gen.image_fit='cover';
  assert.deepEqual(settings(doc,gen),legacy);
  still.image_fit=gen.image_fit='contain';
  const shot=settings(doc,gen);
  assert.equal(shot.image_fit,'contain');
  assert.equal('image_fit' in settings(doc,still),false);
  assert.equal(sameSettings(shot,legacy),false);
  record(doc,gen,{id:'b',seed:gen.seed,video_url:'/outputs/b.mp4'},shot);
  delete gen.image_fit;
  assert.deepEqual(settings(doc,gen),legacy);
  assert.equal(videoOptions(version(doc,result).params).image_fit,'contain');
});

test('video dimensions are independent of still size and explicit default framing is sparse',()=>{
  const doc=createFilmDocument(), [,still,,gen,result]=doc.nodes;
  const legacy=settings(doc,gen);
  const defaults={image_fit:'cover',video_size:'1024x576',image_crop:{x:.5,y:.5,zoom:1}};
  assert.deepEqual(videoSize(),[1024,576]);
  assert.deepEqual(videoSize({size:'512x512'}),[1024,576]);
  assert.deepEqual(videoSize({video_size:'576x1024'}),[576,1024]);
  assert.deepEqual(videoSize({video_size:'768x768'}),[768,768]);
  Object.assign(gen,defaults);
  assert.deepEqual(settings(doc,gen),legacy);
  assert.deepEqual(videoOptions(gen),videoOptions());
  assert.ok(sameSettings({...legacy,...defaults},legacy));
  assert.ok(sameSettings(legacy,{...legacy,...defaults}));
  assert.ok(!sameSettings(legacy,{...legacy,image_crop:{...defaults.image_crop,extra:1}}));
  record(doc,gen,{id:'legacy',video_url:'/outputs/legacy.mp4',...defaults},{...legacy,...defaults});
  assert.deepEqual(version(doc,result).params,legacy);
  Object.assign(still,{video_size:'768x768',image_crop:{x:1,y:0,zoom:2}});
  assert.ok(!('video_size' in settings(doc,still)));
  assert.ok(!('image_crop' in settings(doc,still)));
  gen.video_size='576x1024';
  gen.image_crop={x:0,y:1,zoom:1};
  assert.deepEqual(settings(doc,gen).image_crop,gen.image_crop);
  assert.ok(!sameSettings(legacy,settings(doc,gen)));
});

test('cropped video requests, prefix takes, duplicate nodes and restored options own separate values',()=>{
  const doc=createDocument(true);
  const input=addImage(doc);
  const crop={x:.123456789,y:1,zoom:4};
  const gen=addNode(doc,'gen',0,0,{video:true,video_size:'576x1024',image_crop:crop,segments:3});
  const result=addNode(doc,'result',0,0);
  connect(doc,input,gen);
  connect(doc,gen,result);
  const params=settings(doc,gen);
  assert.notEqual(params.image_crop,gen.image_crop);
  assert.notEqual(gen.image_crop,crop);
  const original=structuredClone(crop);
  crop.x=0;
  gen.image_crop.x=1;
  gen.video_size='768x768';
  assert.deepEqual(params.image_crop,original);
  assert.equal(params.video_size,'576x1024');
  assert.ok(!sameSettings(params,settings(doc,gen)));
  for(const segments of [1,3]){
    record(doc,gen,{id:'prefix'+segments,segments,video_url:'/outputs/'+segments+'.mp4'},params);
  }
  params.image_crop.zoom=2;
  const [first,last]=gen.versions;
  assert.deepEqual(first.params.image_crop,original);
  assert.deepEqual(last.params.image_crop,original);
  assert.notEqual(first.params.image_crop,last.params.image_crop);
  assert.deepEqual(videoSize(last.params),[576,1024]);
  const restored=videoOptions(last.params);
  Object.assign(gen,restored);
  assert.ok(sameSettings(settings(doc,gen),last.params));
  assert.ok(sameSettings(last.params,{...last.params,image_crop:{zoom:4,y:1,x:original.x}}));
  gen.image_crop.y=0;
  assert.ok(!sameSettings(settings(doc,gen),last.params));
  assert.deepEqual(last.params.image_crop,original);
  result.pinned=first.id;
  const [copy,pin]=duplicate(doc,ids(gen,result));
  version(doc,pin).params.image_crop.zoom=1;
  assert.equal(version(doc,result).params.image_crop.zoom,4);
  assert.deepEqual(planBranch(doc,copy),[copy]);
  const saved=JSON.parse(JSON.stringify(doc));
  assert.deepEqual(settings(saved,saved.nodes.find(n=>n.id===gen.id)),settings(doc,gen));
});

test('restoring a completed job can recover framing when earlier settings omit it',()=>{
  const doc=createFilmDocument(), [,,,gen,result]=doc.nodes;
  const job={id:'restored',video_url:'/outputs/restored.mp4',video_size:'768x768',image_crop:{x:0,y:1,zoom:2}};
  record(doc,gen,job,settings(doc,gen));
  const take=version(doc,result);
  job.image_crop.y=0;
  assert.deepEqual(take.params.image_crop,{x:0,y:1,zoom:2});
  assert.deepEqual(videoSize(take.params),[768,768]);
  assert.deepEqual(videoOptions({video_size:'576x1024',image_fit:'contain'}),
    {...videoOptions(),video_size:'576x1024',image_fit:'contain'});
});

test('video framing rejects unsupported sizes, unexpected crop fields and invalid coordinates',()=>{
  for(const video_size of [null,true,'512x512','1024X576','',[],{},1024]){
    assert.throws(()=>videoSize({video_size}),/画幅/);
    assert.throws(()=>videoOptions({video_size}),/画幅/);
  }
  const crop={x:.5,y:.5,zoom:1};
  assert.throws(()=>videoOptions({image_fit:'contain',image_crop:crop}),/裁剪/);
  for(const image_crop of [null,false,0,[],{},'left',{x:1,y:.5},{...crop,extra:1}]){
    assert.throws(()=>videoOptions({image_crop}),/裁剪/);
  }
  for(const key of ['x','y','zoom']){
    const bounds=key==='zoom'?[.9999,4.001]:[-.0001,1.001];
    for(const value of [null,undefined,true,'1',NaN,Infinity,-Infinity,...bounds]){
      assert.throws(()=>videoOptions({image_crop:{...crop,[key]:value}}),/裁剪/);
    }
  }
});

test('continuations count each shared boundary once and keep single-segment settings sparse',()=>{
  const doc=createFilmDocument(), [,still,,gen]=doc.nodes;
  const legacy=settings(doc,gen);
  assert.equal(videoFrames(),14);
  assert.deepEqual([1,2,3,4].map(segments=>videoFrames({segments})),[14,27,40,53]);
  gen.segments=1;
  assert.deepEqual(videoOptions(gen),videoOptions());
  assert.deepEqual(settings(doc,gen),legacy);
  assert.equal(sameSettings({...legacy,segments:1},legacy),true);
  still.segments=gen.segments=4;
  assert.equal('segments' in settings(doc,still),false);
  assert.equal(videoOptions(gen).segments,4);
  assert.equal(settings(doc,gen).segments,4);
  assert.equal(sameSettings(legacy,settings(doc,gen)),false);
  assert.equal(sameSettings({...legacy,segments:3},settings(doc,gen)),false);
});

test('each cumulative video take owns its completed length and original seed',()=>{
  const doc=createFilmDocument(), [,,,gen,result]=doc.nodes;
  Object.assign(gen,{segments:4,seed:2147483647,fps:5,image_fit:'contain'});
  const request=Object.freeze(settings(doc,gen));
  for(const segments of [1,2,4]){
    const job={id:'take'+segments,seed:gen.seed,segments,segment_seed:(gen.seed+segments-1)%2147483648,
      video_url:'/outputs/'+segments+'.mp4'};
    record(doc,gen,job,request);
    const take=version(doc,result);
    assert.equal(take.params.seed,2147483647);
    assert.equal(take.params.segments,segments===1?undefined:segments);
    assert.equal(take.params.image_fit,'contain');
    assert.equal(take.name,'Seed 2147483647 · '+job.id+(segments===1?'':' · '+segments+' 段'));
    assert.equal(doc.assets.at(-1).name,take.name);
    assert.equal(sameSettings(take.params,settings(doc,gen)),segments===4);
  }
  assert.equal(request.segments,4);
  result.pinned='take2';
  assert.equal(videoFrames(version(doc,result).params),27);
  const [copy,pinned]=duplicate(doc,ids(gen,result));
  assert.equal(settings(doc,copy).segments,4);
  assert.equal(videoFrames(version(doc,pinned).params),27);
  copy.versions[1].params.segments=3;
  assert.equal(version(doc,result).params.segments,2);
  assert.equal(media(doc,result).name,'Seed 2147483647 · take2 · 2 段');
});

test('undo and redo restore serialized documents without sharing mutable references', () => {
  const history = new Revisions();
  const {doc, text, gen} = workflow();
  const before = JSON.stringify(doc);
  history.push(before);
  history.push(before);
  removeNodes(doc, ids(text, gen));
  const after = JSON.stringify(doc);
  assert.deepEqual(history.move('undo', after), JSON.parse(before));
  assert.equal(history.move('undo', before), undefined);
  const restored = history.move('redo', before);
  assert.deepEqual(restored, doc);
  restored.nodes.length = 0;
  assert.equal(doc.nodes.length, 1);
});

test('rapid edits coalesce by key, a new branch clears redo, and history is bounded', t => {
  const history = new Revisions();
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  history.push('0', 'prompt');
  now += 90;
  history.push('1', 'prompt');
  now += 700;
  history.push('2', 'prompt');
  history.push('3', 'seed');
  assert.equal(history.move('undo', '4'), 3);
  assert.equal(history.move('undo', '3'), 2);
  assert.equal(history.move('undo', '2'), 0);
  history.push('0', 'seed');
  assert.equal(history.move('redo', '5'), undefined);
  for (let i=1; i<=65; i++) history.push(String(i));
  for (let i=65; i>=6; i--) assert.equal(history.move('undo', String(i+1)), i);
  assert.equal(history.move('undo', '6'), undefined);
});
