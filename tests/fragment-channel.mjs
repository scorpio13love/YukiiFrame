import test from 'node:test';
import assert from 'node:assert/strict';
import {createFragmentChannel,isFragmentReference} from '../web/fragment-channel.js';

const fragment=()=>({
  branch:{schema:2,nodes:[{id:'first',prompt:'a local prompt'}]},
  selected:['first'],media:{},counts:{selected:1}
});

test('clipboard text contains only a canonical random reference to a copy',()=>{
  const a=createFragmentChannel();
  try{
    const {key}=a.publish(fragment(),'local title');
    assert.match(key,/^YukiiFrame:[0-9a-f-]{36}$/);
    assert.equal(isFragmentReference(key),true);
    for(const other of [key+' ',key+'\n',' '+key,key.slice(1),key.toUpperCase(),key+key,
      'YukiiFrame:123','https://example.invalid/',JSON.stringify(fragment()),null,{},[key],1])
      assert.equal(isFragmentReference(other),false);
    assert.equal(a.peek().key,key);
  }finally{a.clear();}
});

test('only a matching receiver can recover the copy and remote reads are isolated',async()=>{
  const a=createFragmentChannel(),b=createFragmentChannel();
  try{
    const {key,shared}=a.publish(fragment(),'local title');
    assert.ok(shared);
    const own=await a.read(key);
    const [first,second]=await Promise.all([b.read(key),b.read(key)]);
    assert.deepEqual(first,{key,branch:own.fragment.branch,selected:['first'],title:'local title'});
    first.branch.nodes[0].prompt='modified';
    assert.equal(second.branch.nodes[0].prompt,'a local prompt');
    assert.equal(own.fragment.branch.nodes[0].prompt,'a local prompt');
    assert.equal(b.peek(),null);
    const other=b.publish(fragment(),'different project');
    assert.equal((await b.read(key)).title,'local title');
    assert.equal((await a.read(other.key)).title,'different project');
  }finally{a.clear();b.clear();}
});

test('replacement, clearing and invalid tokens do not fall back to another copy',async()=>{
  const a=createFragmentChannel(),b=createFragmentChannel(globalThis,50);
  try{
    const prev=a.publish(fragment(),'old');
    const next=a.publish(fragment(),'new');
    assert.notEqual(prev.key,next.key);
    await assert.rejects(b.read(prev.key),/重新复制/);
    assert.equal((await b.read(next.key)).title,'new');
    a.clear();
    assert.equal(a.peek(),null);
    await assert.rejects(b.read(next.key),/重新复制/);
    await assert.rejects(b.read('arbitrary clipboard text'),/重新复制/);
  }finally{a.clear();b.clear();}
});

test('an aborted paste releases both temporary channels and does not lose a local copy',async()=>{
  const live=new Set();
  class Port extends BroadcastChannel{
    constructor(name){super(name);live.add(this);}
    close(){super.close();live.delete(this);}
  }
  const a=createFragmentChannel({BroadcastChannel:Port,crypto});
  try{
    const {key}=a.publish(fragment(),'same tab');
    const control=new AbortController();
    const request=a.read('YukiiFrame:'+crypto.randomUUID(),control.signal);
    assert.equal(live.size,3);
    control.abort();
    await assert.rejects(request,{name:'AbortError'});
    await assert.rejects(a.read(key,control.signal),{name:'AbortError'});
    assert.equal(live.size,1);
    assert.equal((await a.read(key)).title,'same tab');
  }finally{a.clear();}
  assert.equal(live.size,0);
});

test('same-window use works when the browser denies channel access',async()=>{
  const local=createFragmentChannel({crypto,get BroadcastChannel(){throw Error('blocked');}});
  const {key,shared}=local.publish(fragment(),'local only');
  assert.equal(shared,false);
  assert.deepEqual((await local.read(key)).fragment,fragment());
  await assert.rejects(local.read('YukiiFrame:'+crypto.randomUUID()),/本窗口/);
  local.clear();
});
