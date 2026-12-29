import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {capture,instantiate} from '../web/template-graph.js';
import {parseLines,buildBoard,terminalResults} from '../web/story-plan.js';

const blank=()=>G.createDocument(true);
const options={name:'  海边  ',style:'  粉彩  ',shots:[' 破晓 ','入夜'],format:'landscape',
  seed:42,video:false,referenceId:null};
const asset=(id='a')=>({id,kind:'image',url:'/api/assets/'+id.repeat(64)});
const bindModel=n=>{
  n.modelName=n.video?'视频':'图片';
  n.model=n.video?'svd':'lcm';
};

test('parse script lines, whitespace, duplicate shots, and code point limits',()=>{
  assert.deepEqual(parseLines('\ufeff  海浪 \r\n \r岸边\n 海浪 \n'),['海浪','岸边','海浪']);
  assert.equal(parseLines('🎬'.repeat(2000))[0].length,4000);
  assert.throws(()=>parseLines(null),/脚本/);
  assert.throws(()=>parseLines(' \n '),/至少/);
  assert.throws(()=>parseLines('1\n'.repeat(25)),/24/);
  assert.throws(()=>parseLines('风\n'+'雪'.repeat(2001)),/第 2 镜.*2000/);
});

test('still rows are ordinary runnable graphs with a single group in script order',()=>{
  const doc=blank();
  doc.timeline={clips:[],captions:[{text:'留在原处'}]};
  doc.pending={other:{state:'queued'}};
  const snapshot=structuredClone(doc);
  const {document:d,nodes,outputs,group}=buildBoard(doc,options,{x:113,y:-300,bindModel});
  assert.deepEqual(doc,snapshot);
  for(const key of ['timeline','assets','assetInfo','pending','exports'])assert.equal(d[key],doc[key]);
  for(const key of ['nodes','edges','groups'])assert.notEqual(d[key],doc[key]);
  assert.equal(d.groups.length,1);
  assert.equal(d.groups[0],group);
  assert.equal(group.name,'海边');
  assert.deepEqual(group.ids,nodes.map(n=>n.id));
  assert.equal(d.edges.length,4);
  assert.deepEqual(nodes.map(n=>n.type),['text','gen','result','text','gen','result']);
  assert.deepEqual(outputs,[nodes[2],nodes[5]]);
  assert.deepEqual(terminalResults(d,group.ids),outputs);
  assert.equal(nodes[0].x,113);
  assert.equal(nodes[0].y,-300);
  for(const [i,result] of outputs.entries()){
    const image=G.source(d,result,'result');
    assert.equal(result,d.nodes[i*3+2]);
    assert.equal(image,d.nodes[i*3+1]);
    assert.ok(nodes[i*3].x<image.x&&image.x<result.x);
    assert.deepEqual(G.settings(d,image),{prompt:options.shots[i].trim()+', 粉彩',
      model_id:'lcm',width:768,height:512,steps:4,seed:42+i});
    assert.equal(image.modelName,'图片');
    assert.equal(G.source(d,image,'image'),null);
  }
  assert.deepEqual(G.planSelection(d,G.selectionTargets(d,group.ids)).map(s=>s.node),[nodes[1],nodes[4]]);
});

test('video rows bind separate models, preserve shared pins, and allow all three aspect ratios',()=>{
  const original=G.createDocument();
  const [text,owner,ref]=original.nodes;
  owner.versions=[asset('a'),asset('b')];
  ref.pinned='a';
  G.group(original,new Set([ref.id,text.id,owner.id]),'已有分组');
  const snapshot=structuredClone(original);
  Object.freeze(original.groups[0].ids);
  Object.freeze(original.groups[0]);
  for(const [format,size,videoSize] of [['landscape','768x512',[1024,576]],['portrait','512x768',[576,1024]],
    ['square','512x512',[768,768]]]){
    const {document:d,nodes,outputs,group}=buildBoard(original,{...options,format,video:true,referenceId:ref.id},
      {x:1500,bindModel:n=>n.video?'svd':'lcm'});
    assert.deepEqual(original,snapshot);
    for(const key of ['nodes','edges','groups']){
      original[key].forEach((item,i)=>assert.equal(d[key][i],item));
    }
    assert.equal(d.nodes[1].versions,owner.versions);
    assert.equal(d.groups[0].ids,original.groups[0].ids);
    assert.deepEqual(d.groups[0],snapshot.groups[0]);
    assert.deepEqual(d.nodes.slice(0,3),snapshot.nodes);
    assert.deepEqual(d.edges.slice(0,2),snapshot.edges);
    assert.equal(nodes.length,10);
    assert.equal(group.ids.length,10);
    assert.ok(!group.ids.includes(ref.id));
    assert.ok(nodes[5].y-nodes[0].y>=540);
    assert.deepEqual(terminalResults(d,group.ids),outputs);
    assert.deepEqual(G.planSelection(d,G.selectionTargets(d,outputs.map(n=>n.id))).map(s=>s.node),
      [nodes[1],nodes[3],nodes[6],nodes[8]]);
    outputs.forEach((output,i)=>{
      const video=G.source(d,output,'result');
      const still=G.source(d,video,'image'),image=G.source(d,still,'result');
      assert.equal(video.model,'svd');
      assert.equal(video.steps,25);
      assert.equal(video.seed,options.seed+i);
      assert.equal(video.video,true);
      assert.deepEqual(G.videoSize(video),videoSize);
      assert.equal(image.size,size);
      assert.equal(image.model,'lcm');
      assert.equal(G.source(d,image,'image'),d.nodes[2]);
      assert.equal(G.settings(d,image).url,asset().url);
      assert.equal(G.settings(d,image).strength,.65);
    });
  }
});

test('24 video rows sharing one existing image are capturable as one reusable template',()=>{
  const doc=blank(),reference=G.addNode(doc,'asset',-400,0,{asset:asset()});
  const {document:d,group,outputs,nodes}=buildBoard(doc,{...options,style:'',video:true,referenceId:reference.id,
    shots:parseLines('夜景\n'.repeat(24)),seed:2147483647-23});
  assert.equal(outputs.length,24);
  assert.equal(nodes.length,120);
  assert.equal(nodes[0].prompt,'夜景');
  assert.equal(nodes.at(-2).seed,2147483647);
  assert.equal(G.source(d,nodes[1],'image'),d.nodes[0]);
  const template=capture(d,new Set(group.ids),group.name);
  assert.equal(template.nodes.length,121);
  assert.equal(template.nodes.filter(n=>n.type==='image').length,1);
  const other=blank();
  instantiate(other,template,{images:[asset('c')],bindModel});
  assert.equal(terminalResults(other,other.groups[0].ids).length,24);
  assert.equal(G.planSelection(other,G.selectionTargets(other,other.groups[0].ids)).length,48);
});

test('terminal selection follows group order and ignores external consumers and unknown IDs',()=>{
  const {document:d,nodes}=buildBoard(blank(),{...options,video:true});
  const ids=[nodes[9].id,'missing',nodes[2].id,nodes[3].id,nodes[4].id,nodes[7].id,nodes[4].id];
  assert.deepEqual(terminalResults(d,ids),[nodes[9],nodes[4],nodes[7]]);
  assert.deepEqual(terminalResults(d,new Set([nodes[2].id])),[nodes[2]]);
  assert.deepEqual(terminalResults(d,[]),[]);
});

test('reject invalid options before publication, even when a late model binding fails',()=>{
  const doc=G.createBoardDocument(),snapshot=structuredClone(doc);
  for(const patch of [
    {name:''},{name:'a'.repeat(61)},{name:3},{style:1},{style:'x'.repeat(1997)},
    {video:'yes'},{format:'__proto__'},{seed:-1},{seed:1.5},{seed:2147483647},{seed:true},
    {shots:[]},{shots:['ok',' ']},{shots:[null]},{shots:Array(2)},{shots:Array(25).fill('hi')},
    {referenceId:doc.nodes[0].id},{referenceId:doc.nodes[2].id},{referenceId:'absent'}
  ])assert.throws(()=>buildBoard(doc,{...options,...patch}));
  for(const x of [null,NaN,Infinity,1e9])assert.throws(()=>buildBoard(doc,options,{x}),/位置/);
  assert.throws(()=>buildBoard(doc,options,{bindModel:n=>{
    if(n.seed===43)throw Error('第二镜没有模型');
  }}),/第二镜/);
  assert.deepEqual(doc,snapshot);
});

test('reject missing, ambiguous, video and nonlocal image references',()=>{
  const doc=G.createDocument(),[,gen,result]=doc.nodes;
  const add=ref=>buildBoard(doc,{...options,referenceId:ref.id});
  gen.versions=[asset()];
  result.pinned='missing';
  assert.throws(()=>add(result),/锁定/);
  result.pinned='a';
  gen.versions.push(asset());
  assert.throws(()=>add(result),/重复/);
  result.pinned=null;
  gen.video=true;
  assert.throws(()=>add(result),/图片/);
  for(const patch of [{kind:'audio'},{url:'https://example.invalid/x.png'},{url:'../image.png'},
    {url:'/outputs/'+'b'.repeat(32)+'.mp4'},{url:'/api/assets/'+'0'.repeat(63)}]){
    const ref=G.addNode(doc,'asset',0,0,{asset:{...asset(),...patch}});
    assert.throws(()=>add(ref),/参考图/);
  }
});

test('prevent graph or document overflow',()=>{
  for(const [key,n] of [['nodes',4091],['edges',8189],['groups',2048]]){
    const doc=blank();
    doc[key]=Array(n).fill({});
    assert.throws(()=>buildBoard(doc,options),/上限/);
  }
  assert.throws(()=>buildBoard({...blank(),note:'x'.repeat(8*1024**2)},options),/8 MiB/);
});
