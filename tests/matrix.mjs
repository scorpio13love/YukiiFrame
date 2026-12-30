import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {expandMatrix,matrixBranches} from '../web/matrix.js';

const form={
  seed:'0, 1',steps:'4',sizes:['512x512'],strength:'.5',motion:'40, 120',
  prompt:'{{光线}} {{风格}}, again {{光线}}',
  values:new Map([['光线','晚霞 | 清晨 | 晚霞'],['风格','inks, navy | $&']])
};
const expand=(parts={})=>expandMatrix({},'SD',false,{...form,...parts});
const branches=(doc,n,rows)=>matrixBranches(doc,n,rows,{w:320,h:430},()=>[42,100]);

test('Variables, seeds, sizes and steps multiply in stable order, literal text stays intact',()=>{
  const rows=expand({sizes:['512x512','768x512'],steps:'4 6 4',seed:'0, 0'});
  assert.equal(rows.length,16);
  assert.deepEqual(rows[0],{prompt:'晚霞 inks, navy, again 晚霞',seed:0,steps:4,size:'512x512'});
  assert.equal(rows.at(-1).prompt,'清晨 $&, again 清晨');
  assert.equal(rows.at(-1).size,'768x512');
});
test('Invalid, missing and excessive combinations are rejected before staging',()=>{
  for(const invalid of [
    {sizes:[]},{values:new Map()},{prompt:'{{未完成'},{seed:-1+''},{seed:'2147483648'},{seed:'NaN'},
    {steps:'0'},{steps:'3.5'},{steps:'4,6,8,9'},{prompt:'a'.repeat(2001)}
  ])assert.throws(()=>expand(invalid));
  assert.throws(()=>expandMatrix({},'SD',true,{...form,strength:'.11'}));
  assert.throws(()=>expandMatrix({},'SD',true,{...form,strength:'.1'}),/重绘强度/);
  assert.equal(expandMatrix({},'SD',true,{...form,steps:'10',strength:'.1 .15'}).length,16);
});
test('P-H3 retains extra references and group membership without copying old takes',()=>{
  const doc=G.createDocument(),n=doc.nodes[1];
  const asset=G.addNode(doc,'asset',0,0,{asset:{kind:'image',url:'/assets/ref.png'}});
  G.connect(doc,asset,n);
  n.versions=[{id:'old'}];n.extra_images=['/assets/secondary.png'];n.shotFamily='previous';
  const before=structuredClone(doc);
  const rows=expandMatrix(n,'P-H3',true,form);
  const {nodes,edges,group}=branches(doc,n,rows);
  assert.deepEqual(doc,before);
  assert.equal(nodes.length,rows.length*3);
  assert.equal(edges.length,rows.length*3);
  assert.deepEqual(group.ids,nodes.map(node=>node.id));
  doc.nodes.push(...nodes);doc.edges.push(...edges);
  const gens=nodes.filter(node=>node.type==='gen');
  assert.equal(G.planSelection(doc,gens).length,rows.length);
  for(const gen of gens){
    assert.equal(G.source(doc,gen,'image'),asset);
    assert.equal(gen.steps,8);
    assert.deepEqual(gen.versions,[]);
    assert.equal(gen.shotFamily,undefined);
    assert.deepEqual(gen.extra_images,n.extra_images);
    assert.notEqual(gen.extra_images,n.extra_images);
  }
});
test('SVD axis uses the original frame and no text, with capacity enforced',()=>{
  const doc=G.createFilmDocument(),n=doc.nodes[3];
  assert.throws(()=>expandMatrix(n,'SVD',false,form));
  const rows=expandMatrix(n,'SVD',true,form);
  const stage=branches(doc,n,rows);
  assert.equal(stage.nodes.length,8);
  assert.equal(stage.edges.length,8);
  assert.deepEqual(rows.map(r=>r.motion_bucket_id),[40,120,40,120]);
  assert.ok(!stage.nodes.some(node=>node.type==='text'));
  doc.edges.length=8185;
  assert.throws(()=>branches(doc,n,rows),/容量/);
});
test('H3 inline and wired prompts are independent, Turbo steps fixed',()=>{
  const doc=G.createDocument(true);
  const n=G.addNode(doc,'gen',0,0,{video:true,h3:true,turbo:true,prompt:'base',steps:8});
  const rows=expandMatrix(n,'H3-Video',false,form);
  assert.ok(rows.every(row=>row.steps===8));
  assert.throws(()=>expandMatrix(n,'H3-Video',false,{...form,prompt:'<image>'}));
  const inline=branches(doc,n,rows);
  assert.equal(inline.nodes.length,rows.length*2);
  assert.equal(inline.nodes[0].prompt,rows[0].prompt);
  G.connect(doc,G.addNode(doc,'text',0,0,{prompt:'wired'}),n);
  const wired=branches(doc,n,rows);
  assert.equal(wired.nodes.length,rows.length*3);
  assert.equal(G.source(wired,wired.nodes[0],'text').prompt,rows[0].prompt);
});
