import test from 'node:test';
import assert from 'node:assert/strict';
import {win32} from 'node:path';
import * as G from '../web/graph.js';
import {trialDefaults,trialGraph} from '../web/trial-graph.js';

const image=Object.freeze({id:'still',name:'Local LCM',kind:'LCM',ready:true,capability:'image',
  path:win32.join('X:','private','models'),components:[{name:'private-component'}],reason:'private diagnostics'});
const video=Object.freeze({id:'movie',name:'Local SVD',kind:'SVD',ready:true,capability:'video',
  path:'/fixture/private-model',missing:['private component'],size_bytes:123456});
const gens=doc=>doc.nodes.filter(n=>n.type==='gen');

for(const [mode,count,label] of [['text',1,'文生图'],['remix',2,'图生图'],['film',3,'图生视频']]){
  test(mode+' builds an editable dependency chain with one group per step',()=>{
    const {title,document:doc,steps,targets}=trialGraph({mode,image,video});
    assert.equal(title,'本机试跑 · '+label);
    assert.equal(doc.schema,2);
    assert.deepEqual(doc.assets,[]);
    assert.equal(doc.timeline,null);
    assert.equal(doc.view,null);
    assert.equal(steps.length,count);
    assert.deepEqual(targets,steps);
    assert.notEqual(steps,targets);
    const generators=gens(doc),results=doc.nodes.filter(n=>n.type==='result');
    assert.deepEqual(generators.map(g=>g.id),steps);
    assert.deepEqual(G.planBranch(doc,generators.at(-1)),generators);
    const plan=G.planSelection(doc,G.selectionTargets(doc,targets));
    assert.deepEqual(plan.map(p=>p.node.id),steps);
    assert.ok(plan.every(p=>p.run&&p.target));
    assert.equal(doc.groups.length,count);
    assert.equal(results.length,count);
    assert.equal(doc.nodes.length,count*2+Math.min(count,2));
    assert.equal(doc.edges.length,doc.nodes.length-1);
    assert.equal(new Set(doc.nodes.map(n=>n.x+','+n.y)).size,doc.nodes.length);
    for(const [i,gen] of generators.entries()){
      const text=G.source(doc,gen,'text');
      assert.equal(G.source(doc,gen,'image'),results[i-1]??null);
      assert.equal(G.source(doc,results[i],'result'),gen);
      assert.equal(results[i].pinned,null);
      assert.deepEqual(gen.versions,[]);
      assert.equal(gen.seed,1829+i);
      assert.deepEqual(doc.groups[i].ids,[...(text?[text.id]:[]),gen.id,results[i].id]);
      const params=G.settings(doc,gen);
      if(i===2){
        assert.equal(text,null);
        assert.equal(gen.video,true);
        assert.equal(gen.modelName,video.name);
        assert.deepEqual(params,{model_id:video.id,steps:25,seed:1831,url:''});
        assert.deepEqual(G.videoSize(gen),[1024,576]);
        assert.equal(G.videoOptions(gen).fps,7);
        assert.equal(G.videoFrames(gen),14);
      }else{
        assert.equal(text.type,'text');
        assert.equal(gen.modelName,image.name);
        assert.deepEqual(params,{model_id:image.id,steps:7,seed:1829+i,width:768,height:512,
          prompt:i?trialDefaults.variation:trialDefaults.prompt,...(i?{url:'',strength:.55}:{})});
      }
    }
  });
}

test('local output versions feed the next step and prompt edits invalidate the chain',()=>{
  const {document:doc}=trialGraph({mode:'film',image,video});
  const [start,remix,film]=gens(doc);
  G.record(doc,start,{id:'a',image_url:'/outputs/base.png'},G.settings(doc,start));
  assert.equal(G.settings(doc,remix).url,'/outputs/base.png');
  G.record(doc,remix,{id:'b',image_url:'/outputs/blue.png'},G.settings(doc,remix));
  assert.equal(G.settings(doc,film).url,'/outputs/blue.png');
  assert.deepEqual(G.planBranch(doc,film),[film]);
  G.source(doc,start,'text').prompt='Another coast';
  assert.deepEqual(G.planBranch(doc,film),[start,remix,film]);
});

test('custom prompts, seed rollover, standard image schedules and portable family hints',()=>{
  for(const [family,steps] of [['SD',20],['SDXL',20],['lcm',7]]){
    const {document:doc}=trialGraph({mode:'film',video,image:{...image,kind:undefined,family},
      seed:2147483647,prompt:'  海边  ',variation:'  黄昏 '});
    assert.deepEqual(gens(doc).map(g=>[g.seed,g.steps]),[[2147483647,steps],[0,steps],[1,25]]);
    assert.deepEqual(doc.nodes.filter(n=>n.type==='text').map(n=>n.prompt),['海边','黄昏']);
  }
  const {document:doc}=trialGraph({mode:'text',image,seed:0,prompt:'🌊'.repeat(2000)});
  assert.equal(gens(doc)[0].seed,0);
});

test('runs own their IDs and use only the model ID and safe display name',()=>{
  const options={mode:'film',image,video:{...video,name:'/fixture/private-name'}};
  const a=trialGraph(options),b=trialGraph(options),copy=structuredClone(b);
  const ids=doc=>[...doc.nodes,...doc.edges,...doc.groups].map(n=>n.id);
  const all=[...ids(a.document),...ids(b.document)];
  assert.equal(new Set(all).size,all.length);
  assert.doesNotMatch(JSON.stringify(a),/private|size_bytes|components|missing|ready|capability|path|reason/);
  assert.equal(gens(a.document)[2].modelName,undefined);
  gens(a.document)[0].versions.push({id:'local'});
  a.document.nodes[0].prompt='edited';
  assert.deepEqual(b,copy);
  assert.equal(b.document.nodes[0].prompt,trialDefaults.prompt);
});

test('invalid options fail before submission, unused inputs need no video model or second prompt',()=>{
  const make=fields=>trialGraph({mode:'film',image,video,...fields});
  for(const mode of [undefined,'','other',null])assert.throws(()=>make({mode}),/模式/);
  for(const seed of [NaN,Infinity,-1,.1,2147483648,null,'42'])assert.throws(()=>make({seed}),/种子/);
  for(const value of [null,false,'   ','x'.repeat(2001)]){
    assert.throws(()=>make({prompt:value}),/提示词/);
    assert.throws(()=>make({variation:value}),/提示词/);
  }
  for(const invalid of [null,video,{...image,ready:false},{...image,kind:'SVD'},{...image,id:image.path},
    {...image,id:''},{...image,capability:undefined}])assert.throws(()=>make({image:invalid}),/图片模型/);
  for(const invalid of [null,image,{...video,ready:false},{...video,kind:'SD'},{...video,id:'/private'}])
    assert.throws(()=>make({video:invalid}),/视频模型/);
  assert.equal(trialGraph({mode:'text',image,variation:''}).steps.length,1);
  assert.equal(trialGraph({mode:'remix',image}).steps.length,2);
});

test('P-H3 uses eight steps for both generation and editing',()=>{
  const {document}=trialGraph({mode:'film',image:{...image,kind:'P-H3'},video});
  assert.deepEqual(gens(document).map(n=>n.steps),[8,8,25]);
});
