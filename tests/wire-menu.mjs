import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {insertPass,insertion} from '../web/wire-menu.js';

const measure=n=>({w:n.type==='text'?270:320,h:340});
const insert=(doc,edge)=>insertPass(doc,edge,()=>{},measure,x=>[x,1234]);

test('wire insertion preserves pinned views, rejects videos and occupied image slots',()=>{
  const doc=G.createFilmDocument();
  const [text,gen,still,video]=doc.nodes;
  const result=doc.edges.find(e=>e.to===still.id);
  still.pinned='version';
  const before=structuredClone(doc);
  assert.throws(()=>insert(doc,result));
  assert.deepEqual(doc,before);
  assert.equal(insertion(doc,doc.edges.find(e=>e.from===video.id)),undefined);
  const ref=G.addNode(doc,'asset',0,420,{asset:{kind:'image'}});
  G.connect(doc,ref,gen);
  assert.equal(insertion(doc,doc.edges.find(e=>e.from===text.id)),undefined);
  const middle=insert(doc,doc.edges.find(e=>e.to===video.id));
  assert.equal(G.source(doc,middle,'image'),still);
  assert.equal(G.source(doc,middle,'text'),text);
  assert.equal(still.pinned,'version');
  assert.equal(G.source(doc,G.source(doc,video,'image'),'result'),middle);
});

test('only downstream cards move, and groups spanning a cut stay intact',()=>{
  const doc=G.createDocument();
  const [text,gen,result]=doc.nodes;
  const peer=G.addNode(doc,'text',1200,800);
  insert(doc,doc.edges[0]);
  assert.ok(gen.x>365&&result.x>750);
  assert.equal(peer.x,1200);
  assert.equal(text.x,0);
  G.group(doc,new Set([gen.id,result.id]));
  const x=result.x;
  const added=insert(doc,doc.edges.find(e=>e.to===result.id));
  assert.equal(result.x,x);
  assert.equal(added.y,1234);
});

test('stale menu and capacity errors never leave half a chain',()=>{
  const doc=G.createDocument();
  const old=doc.edges[0];
  G.disconnect(doc,old.id);
  assert.throws(()=>insert(doc,old));
  assert.equal(doc.nodes.length,3);
  while(doc.nodes.length<4095)G.addNode(doc,'text',100,900);
  const before=structuredClone(doc);
  assert.throws(()=>insert(doc,doc.edges[0]),/上限/);
  assert.deepEqual(doc,before);
});
