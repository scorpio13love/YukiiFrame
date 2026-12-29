import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mediaRequests} from '../web/media-requests.js';

const signal=new AbortController().signal;
const red='/api/assets/'+'a'.repeat(64),blue='/api/assets/'+'b'.repeat(64);
const file=new Blob(['original']);

function requests(t,handler=()=>Response.json({status:'verified'})){
  const seen=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    seen.push({url,...options});
    return handler();
  });
  const workspace={project:{id:'target',version:1},flush:t.mock.fn(async()=>{})};
  let current=true;
  const api=mediaRequests(workspace,()=>current);
  return {api,workspace,seen,leave:()=>{current=false;}};
}

test('a scan saves once and retains its revision across files',async t=>{
  const {api,workspace,seen}=requests(t);
  workspace.flush=t.mock.fn(async()=>{workspace.project.version++;});
  const verify=await api.prepare(signal);
  assert.equal(await verify(red,signal),'verified');
  workspace.project.version++;
  assert.equal(await verify(blue,signal),'verified');
  assert.equal(workspace.flush.mock.callCount(),1);
  assert.deepEqual(seen.map(r=>r.url),Array(2).fill('/api/projects/target/verify?version=2'));
  assert.deepEqual(seen.map(r=>JSON.parse(r.body).url),[red,blue]);
  assert.ok(seen.every(r=>r.redirect==='error'&&r.signal===signal&&r.method==='POST'));
});

test('cancel and project switches cannot proceed after a pending save',async t=>{
  const {api,workspace,seen,leave}=requests(t);
  const pending=new AbortController();
  workspace.flush=async()=>pending.abort();
  await assert.rejects(api.restore(file,pending.signal,[]),{name:'AbortError'});
  workspace.flush=async()=>leave();
  await assert.rejects(api.restoreBundle(file,signal,[red],[]),/已切换/);
  assert.deepEqual(seen,[]);
});

test('empty explicit missing list cannot widen to all missing files',async t=>{
  const {api,seen}=requests(t);
  await api.restore(file,signal,[red],[]);
  await api.restore(file,signal,[]);
  await api.restoreBundle(file,signal,[blue],[red]);
  assert.deepEqual(seen[0].headers,{'Content-Type':'application/octet-stream',
    'X-Yukii-Missing':'-','X-Yukii-Repair':red.slice(-64)});
  assert.deepEqual(seen[1].headers,{'Content-Type':'application/octet-stream'});
  assert.deepEqual(seen[2].headers,{'Content-Type':'application/zip',
    'X-Yukii-Missing':blue.slice(-64),'X-Yukii-Repair':red.slice(-64)});
  assert.equal(seen[2].body,file);
});

test('reject invalid selections and oversize uploads before sending',async t=>{
  const {api,seen}=requests(t);
  await assert.rejects(api.restore(file,signal,[blue+'/extra']),/重新检查/);
  await assert.rejects(api.restoreBundle(file,signal,[red],Array(65).fill(blue)),/重新检查/);
  await assert.rejects(api.restore({size:1024**3+1},signal,[]),/1 GiB/);
  await assert.rejects(api.restoreBundle({size:4*1024**3+1},signal,[red],[]),/4 GiB/);
  assert.deepEqual(seen,[]);
});

test('a version conflict stops recovery while an existing file only skips one item',async t=>{
  const replies=[
    Response.json({error:'项目已更新'},{status:409}),
    Response.json({},{status:409,headers:{'X-Yukii-Recovery':'exists'}}),
    Response.json({},{status:422})
  ];
  const {api}=requests(t,()=>replies.shift());
  await assert.rejects(api.restore(file,signal,[]),/项目已更新/);
  assert.deepEqual(await api.restore(file,signal,[]),{exists:true});
  assert.equal(await api.restore(file,signal,[]),null);
});
