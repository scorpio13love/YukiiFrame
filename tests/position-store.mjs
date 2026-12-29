import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import '../web/position-store.js';

const id='4'.repeat(32);
const point=frame=>({frame,fps:24,open:true,zoom:1,anchor:'wide',offset:frame});
function memory(){
  const data=new Map();
  return {data,getItem(key){return data.get(key)??null;},setItem(key,value){data.set(key,value);}};
}
function tab(localStorage=memory(),sessionStorage=memory()){
  return globalThis.YukiiPositionStore({localStorage,sessionStorage,crypto:{randomUUID}});
}

test('a reload prefers the tab cursor and a fresh window uses the last shared cursor',()=>{
  const common=memory(),left=memory(),right=memory();
  const a=tab(common,left),b=tab(common,right);
  assert.ok(a.save(id,point(17)));
  assert.deepEqual(b.resume(id),point(17));
  b.save(id,point(3));
  assert.deepEqual(tab(common,left).resume(id),point(17));
  assert.deepEqual(tab(common,right).resume(id),point(3));
  assert.deepEqual(tab(common).resume(id),point(3));
  assert.equal(b.resume('1'.repeat(32)),null);
  assert.equal(b.save('bad id',point(19)),false);
});

test('disabling automatic resume clears only this project and invalidates old tabs on re-enable',()=>{
  const common=memory(),a=tab(common),b=tab(common);
  const other='e'.repeat(32);
  a.save(id,point(5));
  b.save(other,point(8));
  b.add(id,'test',point(12));
  assert.equal(b.toggle(id,false),false);
  assert.equal(a.resume(id),null);
  assert.equal(a.save(id,point(99)),false);
  assert.equal(b.toggle(id,true),true);
  assert.equal(a.resume(id),null);
  assert.equal(a.entries(id)[0].name,'test');
  assert.equal(a.resume(other).frame,8);
  a.save(id,point(25));
  assert.equal(b.resume(id).frame,25);
});

test('only the most recent 80 automatic entries remain, bookmarks are independent',()=>{
  const storage=memory(),a=tab(storage);
  a.add(id,'start',point(0));
  a.save(id,point(0));
  for(let i=0;i<82;i++)a.save(i.toString(16).padStart(32,'0'),point(i));
  assert.equal(a.resume(id),null);
  assert.equal(tab(storage).entries(id).length,1);
  const values=[...storage.data.values()].map(x=>JSON.parse(x));
  assert.equal(values.find(x=>x[0].revision!=null).length,80);
});

test('changes from another tab survive rename and stale deletion, including moved anchors',()=>{
  const storage=memory(),a=tab(storage),b=tab(storage);
  const moved=p=>p.anchor==='wide'?p.frame+24:p.frame;
  const [one]=a.add(id,'title',point(7),moved);
  const destination={frame:31,fps:24};
  assert.throws(()=>b.add(id,' title ',destination,moved),/同名/);
  const [,two]=b.add(id,'second',destination,moved);
  assert.throws(()=>a.rename(id,two.id,'title',moved),/同名/);
  a.rename(id,one.id,'new',moved);
  assert.deepEqual(b.entries(id).map(i=>i.name),['new','second']);
  b.remove(id,one.id);
  assert.throws(()=>a.remove(id,one.id),/移除/);
  assert.deepEqual(a.entries(id),[two]);
  assert.throws(()=>b.add(id,'x'.repeat(41),point(2)),/40/);
  for(let n=0;n<31;n++)b.add(id,'',point(n));
  assert.throws(()=>a.add(id,'',point(40)),/32/);
});

test('storage errors cannot destroy bookmarks or prevent editing',()=>{
  const denied={getItem(){throw Error('denied');},setItem(){throw Error('full');}};
  const a=tab(denied,denied);
  assert.equal(a.resume(id),null);
  assert.equal(a.save(id,point(1)),false);
  assert.throws(()=>a.toggle(id,false),/存储/);
  assert.throws(()=>a.add(id,'mark',point(1)),/存储/);
  const common=memory(),b=tab(common);
  b.add(id,'saved',point(2));
  const key=[...common.data.keys()][0];
  common.setItem(key,'{');
  assert.throws(()=>b.add(id,'new',point(9)),/存储/);
  assert.equal(common.getItem(key),'{');
});
