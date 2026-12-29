import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {promptRows,analyzeRewrite,stageRewrite,branchTargets} from '../web/rewrite-plan.js';

const image=id=>'/outputs/'+id.repeat(32)+'.png';
const edit=(n,prompt='revised')=>({id:n.id,prompt});
const byId=(doc,id)=>doc.nodes.find(n=>n.id===id);
const job=id=>({id,seed:42,image_url:image(id)});
function shared(){
  const doc=G.createFilmDocument();
  const [text,gen,result,video,output]=doc.nodes;
  const ref=G.addNode(doc,'asset',-400,400,{asset:{kind:'image',url:'/api/assets/'+'a'.repeat(64)}});
  G.connect(doc,ref,gen);
  G.record(doc,gen,job('a'),G.settings(doc,gen));
  G.record(doc,gen,job('b'),G.settings(doc,gen));
  G.record(doc,video,{id:'c',video_url:'/outputs/'+'c'.repeat(32)+'.mp4'},G.settings(doc,video));
  const other=G.addNode(doc,'text',700,600,{prompt:'other'});
  const child=G.addNode(doc,'gen',1100,600);
  G.connect(doc,other,child);
  G.connect(doc,result,child);
  const childOut=G.addNode(doc,'result',1500,600);
  G.connect(doc,child,childOut);
  G.record(doc,child,job('d'),G.settings(doc,child));
  const ids=[text.id,gen.id,result.id,video.id,output.id];
  G.group(doc,new Set(ids),'Old');
  doc.timeline={clips:[{url:video.versions[0].url,originNodeId:output.id}]};
  doc.pending[video.id]={id:'still running'};
  return {doc,ids,text,gen,result,video,output,ref,other,child,childOut};
}

test('only explicit prompts are listed; each row follows its own downstream edges and pin',()=>{
  const {doc,text,gen,result,video,other}=shared();
  const ids=[other.id,result.id,text.id,gen.id,video.id,other.id];
  assert.deepEqual(promptRows(doc,ids),[
    {...edit(other,'other'),thumbnail:image('d'),versions:1,images:1,videos:0,outside:1,pinned:0},
    {...edit(text,G.sample),thumbnail:image('b'),versions:2,images:2,videos:1,outside:1,pinned:0}
  ]);
  assert.deepEqual(promptRows(doc,[gen.id,video.id]),[]);
  result.pinned='a';
  assert.deepEqual(promptRows(doc,new Set(ids))[1],
    {...edit(text,G.sample),thumbnail:image('a'),versions:2,images:1,videos:0,outside:0,pinned:1});
  result.pinned='missing';
  assert.equal(promptRows(doc,ids)[1].thumbnail,'');
  result.pinned=null;
  for(const url of ['https://invalid.example/photo.png','/api/assets/foo','//files/photo.png',
    '/outputs/'+'b'.repeat(32)+'.mp4',image('a')+'?x=1']){
    gen.versions.at(-1).url=url;
    assert.equal(promptRows(doc,ids)[1].thumbnail,'');
  }
});

test('multi-prompt totals deduplicate common generators, shared pins and external effects',()=>{
  const {doc,ids,text,gen,video,other,child,childOut}=shared();
  childOut.pinned='d';
  const scope=[other.id,...ids];
  const edits=[edit(text),edit(other,'different')];
  assert.deepEqual(analyzeRewrite(doc,scope,edits),{
    changes:[edits[1],edits[0]],targets:[gen.id,video.id,child.id],
    images:2,videos:1,outside:1,pinned:1,externalInputs:1
  });
  const fork=analyzeRewrite(doc,scope,edits,{fork:true});
  assert.deepEqual(fork.targets,[gen.id,video.id]);
  assert.deepEqual([fork.images,fork.videos,fork.outside,fork.pinned,fork.externalInputs],[1,1,0,0,1]);
  for(const unchanged of [[],[edit(other,other.prompt)]]){
    assert.deepEqual(analyzeRewrite(doc,scope,unchanged),{
      changes:[],targets:[],images:0,videos:0,outside:0,pinned:0,externalInputs:1
    });
  }
});

test('in-place edit keeps live references, updates only changed text and supports one undo/redo',()=>{
  const {doc,ids,text,gen,video,other,child}=shared();
  const original=structuredClone(doc);
  const history=new G.Revisions();
  history.push(JSON.stringify(doc));
  const {document:d,changedIds,targets,group}=stageRewrite(doc,[...ids,other.id],
    [edit(text,'New\nscene'),edit(other,other.prompt)]);
  assert.equal(group,null);
  assert.deepEqual(changedIds,[text.id]);
  assert.deepEqual(targets,[gen.id,video.id,child.id]);
  assert.equal(d.nodes[0].prompt,'New\nscene');
  assert.notEqual(d.nodes[0],text);
  doc.nodes.slice(1).forEach((n,i)=>assert.equal(d.nodes[i+1],n));
  for(const key of ['edges','groups','assets','pending','exports','timeline'])assert.equal(d[key],doc[key]);
  assert.deepEqual(doc,original);
  const restored=history.move('undo',JSON.stringify(d));
  assert.deepEqual(restored,original);
  assert.deepEqual(history.move('redo',JSON.stringify(restored)),d);
});

test('branch copy retains input edges, locks and independent history without any outgoing edges',()=>{
  const {doc,ids,text,gen,result,video,ref,child}=shared();
  result.pinned='a';
  const original=structuredClone(doc);
  const order=[...ids].reverse();
  const {document:d,targets,changedIds,group}=stageRewrite(doc,order,[edit(text)],
    {fork:true,name:'  Second  ',dx:21,dy:40});
  const mapped=id=>byId(d,group.ids[order.indexOf(id)]);
  assert.equal(group,d.groups.at(-1));
  assert.equal(group.name,'Second');
  assert.equal(group.ids.length,order.length);
  assert.equal(d.groups.length,2);
  assert.equal(d.groups[0],doc.groups[0]);
  assert.equal(d.pending,doc.pending);
  assert.equal(d.timeline,doc.timeline);
  assert.equal(d.pending[mapped(video.id).id],undefined);
  for(const id of order){
    const source=byId(doc,id),copy=mapped(id);
    assert.equal(byId(d,id),source);
    assert.notEqual(copy.id,source.id);
    assert.deepEqual([copy.x,copy.y],[source.x+21,source.y+40]);
    assert.equal(copy.type,source.type);
  }
  assert.deepEqual(targets,[mapped(gen.id).id]);
  assert.deepEqual(changedIds,[mapped(text.id).id]);
  assert.equal(mapped(text.id).prompt,'revised');
  assert.equal(G.source(d,mapped(gen.id),'image'),ref);
  assert.equal(G.source(d,mapped(gen.id),'text'),mapped(text.id));
  assert.equal(G.source(d,mapped(video.id),'image'),mapped(result.id));
  assert.equal(G.source(d,child,'image'),result);
  assert.equal(d.edges.length,doc.edges.length+5);
  assert.equal(new Set(d.edges.map(e=>e.id)).size,d.edges.length);
  assert.ok(d.edges.slice(doc.edges.length).every(e=>group.ids.includes(e.to)));
  assert.equal(G.media(d,mapped(result.id)).url,image('a'));
  assert.deepEqual(mapped(gen.id).versions,gen.versions);
  mapped(gen.id).versions[0].params.seed=601;
  assert.deepEqual(doc,original);
});

test('nested forks share only their original shot identities, even after reordering or deletion',()=>{
  const {doc,ids,text,output,result}=shared();
  const {document:d,group:a}=stageRewrite(doc,ids,[edit(text)],{fork:true});
  const {document:e,group:b}=stageRewrite(d,a.ids,[{id:a.ids[0],prompt:'alt'}],{fork:true});
  const shotA=a.ids[4],shotB=b.ids[4],imageA=a.ids[2],imageB=b.ids[2];
  b.ids.reverse();
  assert.equal(byId(e,shotB).shotFamily,output.id);
  assert.deepEqual(branchTargets(e,b),new Map([[result.id,imageB],[output.id,shotB],[imageA,imageB],[shotA,shotB]]));
  assert.equal(branchTargets(e,doc.groups[0]).get(shotB),output.id);
  const [duplicate]=G.duplicate(e,new Set([shotA]));
  assert.ok(!('shotFamily' in duplicate));
  assert.ok(!branchTargets(e,b).has(duplicate.id));
  G.removeNodes(e,new Set([output.id]));
  assert.equal(branchTargets(e,b).get(shotA),shotB);
  assert.equal(branchTargets(e,a).get(shotB),shotA);
  assert.ok(!branchTargets(e,b).has(output.id));
  assert.throws(()=>branchTargets(e,structuredClone(b)),/镜头组已变化/);
});

test('an ambiguous family in a combined group is skipped without suppressing independent matches',()=>{
  const {doc,ids,text,result,output}=shared();
  const {document:d,group:a}=stageRewrite(doc,ids,[edit(text)],{fork:true});
  const {document:e,group:b}=stageRewrite(d,ids,[edit(text)],{fork:true});
  const [photo,shot]=[a.ids[2],a.ids[4]];
  G.group(e,new Set([shot,b.ids[4],photo]),'混合');
  const combined=e.groups.at(-1);
  assert.equal(branchTargets(e,combined).get(result.id),photo);
  assert.ok(!branchTargets(e,combined).has(output.id));
  assert.ok(!branchTargets(e,combined).has(shot));
});

test('a path that exits and re-enters the selection cannot affect the copy',()=>{
  const {doc,text,gen,result,video,output}=shared();
  const ids=[text.id,gen.id,video.id,output.id]; // the result feeding the video stays outside
  const edits=[edit(text)];
  const preview=analyzeRewrite(doc,ids,edits,{fork:true});
  assert.deepEqual(preview.targets,[gen.id]);
  assert.equal(preview.externalInputs,2);
  const {document:d,group,targets}=stageRewrite(doc,ids,edits,{fork:true});
  assert.deepEqual(targets,[group.ids[1]]);
  assert.equal(G.source(d,byId(d,group.ids[2]),'image'),result);
});

test('existing preflight reuses cached upstream versions and runs only the revised descendants',()=>{
  const {doc,ids,other,child,childOut,gen}=shared();
  const all=[...ids,other.id,child.id,childOut.id];
  for(const fork of [false,true]){
    const {document:d,targets,group}=stageRewrite(doc,all,[edit(other)],{fork});
    assert.deepEqual(targets,[fork?group.ids[6]:child.id]);
    const plan=G.planSelection(d,targets.map(id=>byId(d,id)));
    assert.deepEqual(plan.map(s=>[s.node.id,s.run]),[[fork?group.ids[1]:gen.id,false],[targets[0],true]]);
    assert.equal(G.planSelection(doc,[child]).some(step=>step.run),false);
  }
});

test('unicode limits, wrong scope, invalid copies and stale inputs fail without mutation',()=>{
  const {doc,ids,text,gen,other}=shared();
  const original=structuredClone(doc);
  const valid=[edit(text,'🎬'.repeat(2000))];
  assert.deepEqual(analyzeRewrite(doc,ids,valid).changes,valid);
  for(const edits of [[edit(text,'🎬'.repeat(2001))],[edit(text,' \n ')],[edit(gen)],
    [edit(other)],[edit(text),edit(text)],[edit(text,'\ud800')],[edit(text,42)],[],null]){
    assert.throws(()=>stageRewrite(doc,ids,edits));
  }
  for(const options of [{dx:NaN},{dy:1e9},{name:'x'.repeat(61)},{name:'a\nb'}])
    assert.throws(()=>stageRewrite(doc,ids,valid,{fork:true,...options}));
  assert.throws(()=>stageRewrite(doc,[text.id],valid,{fork:true}),/成组/);
  assert.throws(()=>stageRewrite(doc,[...ids,'removed'],valid),/变化/);
  assert.deepEqual(doc,original);
});

test('project capacity counts new nodes, copied edges, groups and prompt byte size',()=>{
  const {doc,ids,text}=shared();
  for(const [key,n] of [['nodes',4096],['edges',8192],['groups',2048]]){
    const full={...doc,[key]:[...doc[key]]};
    while(full[key].length<n)full[key].push({...doc[key][0],id:'i'+full[key].length});
    assert.throws(()=>stageRewrite(full,ids,[edit(text)],{fork:true}),/上限/);
  }
  const huge={...doc,note:'x'.repeat(8*1024**2)};
  for(const fork of [false,true])
    assert.throws(()=>stageRewrite(huge,ids,[edit(text)],{fork}),/8 MiB/);
});
