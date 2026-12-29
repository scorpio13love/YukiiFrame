import test from 'node:test';
import assert from 'node:assert/strict';
import {Workspace} from '../web/workspace.js';

const current = 'yukiiframe.current.v2';
const draft = 'yukiiframe.draft.v2';

function project(id='p', title='original', version=1) {
  return {id, title, version, document:{nodes:[], edges:[]}};
}

function storage() {
  const map = new Map();
  return {
    getItem:k => map.get(k) ?? null,
    setItem:(k,v) => map.set(k,v),
    read:k => JSON.parse(map.get(k) ?? 'null'),
  };
}

function setup(t) {
  const requests=[], messages=[], statuses=[];
  const local=storage(), session=storage();
  for (const [key,value] of Object.entries({localStorage:local,sessionStorage:session})) {
    const prev=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value, configurable:true});
    t.after(()=>{
      if (prev) Object.defineProperty(globalThis,key,prev);
      else delete globalThis[key];
    });
  }
  t.mock.method(globalThis,'fetch',(path,init)=>new Promise(resolve=>{
    const body=init.body && JSON.parse(init.body);
    requests.push({path, method:init.method, body, reply(data,status=200) {
      resolve(new Response(JSON.stringify(data),{status}));
    }});
  }));
  function editor() {
    const ws = new Workspace(msg=>statuses.push(msg),msg=>messages.push(msg));
    t.after(()=>clearTimeout(ws.timer));
    return ws;
  }
  return {editor, local, session, requests, messages, statuses};
}

// Wait a turn for the delayed response and its JSON body to be processed.
const settle = () => new Promise(resolve=>setImmediate(resolve));

test('parallel flush calls serialize edits and use the acknowledged version on the second PUT', async t=>{
  const {editor,local,session,requests}=setup(t);
  const ws=editor();
  ws.activate(project());
  ws.changed();
  const p=ws.flush();
  ws.project.document.nodes.push({id:'new'});
  ws.changed();
  const q=ws.flush();
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].body.document.nodes,[]);
  requests[0].reply(project('p','original',2));
  await settle();
  assert.equal(requests.length,2);
  assert.equal(requests[1].body.version,2);
  assert.deepEqual(requests[1].body.document.nodes,[{id:'new'}]);
  assert.equal(session.read(draft).version,2);
  requests[1].reply(project('p','original',3));
  await Promise.all([p,q]);
  assert.equal(ws.project.version,3);
  assert.equal(local.read(draft),null);
  assert.equal(session.read(draft),null);
});

test('an edit during initial POST uses PUT after the project receives its ID', async t=>{
  const {editor,requests,local}=setup(t);
  const ws=editor();
  ws.activate({title:'First',document:{}});
  const pending=ws.flush();
  ws.project.title='Second';
  ws.changed();
  assert.equal(requests[0].method,'POST');
  requests[0].reply(project('assigned','First'));
  await settle();
  assert.equal(requests[1].path,'/api/projects/assigned');
  assert.equal(requests[1].method,'PUT');
  assert.equal(requests[1].body.title,'Second');
  assert.equal(local.read(draft).id,'assigned');
  requests[1].reply(project('assigned','Second',2));
  await pending;
  assert.equal(local.read(current),'assigned');
});

for (const status of [200,409,500]) {
  test('a late '+status+' cannot affect the next active project or its in-flight save',async t=>{
    const {editor,local,requests,messages,statuses}=setup(t);
    const ws=editor();
    ws.activate(project('old'));
    ws.changed();
    const old=ws.flush();
    ws.activate(project('current'));
    ws.changed();
    const latest=ws.flush();
    requests[0].reply(status===200?project('old','original',2):{error:'late'},status);
    await old;
    assert.equal(local.read(current),'current');
    assert.equal(local.read(draft).id,'current');
    assert.equal(ws.project.title,'original');
    assert.equal(messages.length,0);
    assert.ok(ws.pending);
    assert.ok(!statuses.at(-1).includes('已保存'));
    const repeat=ws.flush();
    assert.equal(requests.length,2);
    requests[1].reply(project('current','original',2));
    await Promise.all([latest,repeat]);
    assert.equal(local.read(draft),null);
  });
}

test('a save cannot erase a newer draft written by another tab at the same version',async t=>{
  const {editor,local,session,requests}=setup(t);
  const ws=editor();
  ws.activate(project());
  ws.changed();
  const save=ws.flush();
  const other={...local.read(draft),title:'Other tab',draftId:'other'};
  local.setItem(draft,JSON.stringify(other));
  requests[0].reply(project('p','original',2));
  await save;
  assert.deepEqual(local.read(draft),other);
  assert.equal(session.read(draft),null);
  const reload=editor().start();
  requests[1].reply(project('p','original',2));
  assert.deepEqual(await reload,project('p','original',2));
});

test('a version conflict saves a copy and preserves that copy for retry if POST fails',async t=>{
  const {editor,local,requests}=setup(t);
  const ws=editor();
  ws.activate(project());
  ws.changed();
  const save=ws.flush();
  requests[0].reply({error:'conflict'},409);
  await settle();
  assert.equal(requests[1].method,'POST');
  assert.equal(local.read(draft).id,null);
  assert.equal(local.read(current),null);
  requests[1].reply({error:'offline'},404);
  await assert.rejects(save,/offline/);
  assert.equal(requests.length,2);
  const retry=ws.flush();
  assert.equal(requests[2].method,'POST');
  requests[2].reply(project('copy'));
  await retry;
  assert.equal(local.read(current),'copy');
  assert.equal(local.read(draft),null);
});

for(const status of [200,404]){
  test('a legacy browser draft survives '+(status===404?'a missing project':'a newer disk version'),async t=>{
    const {editor,local,requests}=setup(t);
    local.setItem(current,JSON.stringify('old'));
    local.setItem(draft,JSON.stringify({...project('old','unsent'),document:{notes:'keep'}}));
    const ws=editor();
    const start=ws.start();
    requests[0].reply(status===404?{error:'missing'}:project('old','changed',2),status);
    ws.activate(await start);
    const saving=ws.flush();
    assert.equal(requests[1].method,'POST');
    assert.equal(requests[1].body.document.notes,'keep');
    requests[1].reply(project('restored'));
    await saving;
    assert.equal(local.read(current),'restored');
  });
}

test('a matching draft version recovers with PUT instead of creating a duplicate',async t=>{
  const {editor,local,requests}=setup(t);
  local.setItem(current,JSON.stringify('old'));
  local.setItem(draft,JSON.stringify(project('old','unsent')));
  const ws=editor();
  const start=ws.start();
  requests[0].reply(project('old'));
  ws.activate(await start);
  const pending=ws.flush();
  assert.equal(requests[1].method,'PUT');
  assert.equal(requests[1].body.title,'unsent');
  requests[1].reply(project('old','unsent',2));
  await pending;
  assert.equal(local.read(draft),null);
});

test('a delayed POST assigns its own tab ID without taking over another tab on restart',async t=>{
  const {editor,local,session,requests}=setup(t);
  const ws=editor();
  ws.activate({title:'New',document:{}});
  const pending=ws.flush();
  const other={...project('other'),draftId:'other-tab'};
  local.setItem(current,JSON.stringify(other.id));
  local.setItem(draft,JSON.stringify(other));
  requests[0].reply(project('new'));
  await pending;
  assert.equal(ws.project.id,'new');
  assert.equal(session.read(current).id,'new');
  assert.equal(local.read(current),'other');
  assert.deepEqual(local.read(draft),other);
});

test('a truncated HTTP 200 cannot mark a project saved or clear drafts',async t=>{
  const {editor,local,session,requests,statuses}=setup(t);
  const ws=editor();
  ws.activate(project());
  ws.project.title='in progress';
  ws.changed();
  const before=local.read(draft);
  // A successful HTTP status with no JSON body simulates a broken transfer.
  const pending=ws.flush();
  requests[0].reply(undefined);
  await assert.rejects(pending,SyntaxError);
  assert.match(statuses.at(-1),/保存失败/);
  assert.equal(ws.project.id,'p');
  assert.equal(ws.project.version,1);
  assert.deepEqual(local.read(draft),before);
  assert.deepEqual(session.read(draft),before);
  const retry=ws.flush();
  assert.equal(requests[1].method,'PUT');
  assert.equal(requests[1].body.title,'in progress');
  requests[1].reply(project('p','in progress',2));
  await retry;
  assert.equal(local.read(draft),null);
});

test('invalid success acknowledgements cannot change project identity or advance the version',async t=>{
  const {editor,local,session,requests}=setup(t);
  const ws=editor();
  ws.activate(project());
  ws.changed();
  const before=ws.snapshot();
  for(const invalid of [null,{}, {id:'p'}, {version:2}, {id:'other',version:2},
    {id:'p',version:'2'}, {id:'p',version:1}, {id:'p',version:3}]){
    const pending=ws.flush();
    requests.at(-1).reply(invalid);
    await assert.rejects(pending,/回执/);
    assert.deepEqual(ws.snapshot(),before);
    assert.equal(local.read(draft).id,'p');
    assert.equal(session.read(draft).id,'p');
  }
});

test('a new project retains its unsaved draft until POST returns a valid ID and version',async t=>{
  const {editor,requests,session}=setup(t);
  const ws=editor();
  ws.activate({title:'untitled',document:{}});
  const pending=ws.flush();
  requests[0].reply({id:'',version:1},201);
  await assert.rejects(pending,/回执/);
  assert.equal(session.read(draft).title,'untitled');
  const retry=ws.flush();
  assert.equal(requests[1].method,'POST');
  requests[1].reply(project('new','untitled'),201);
  await retry;
  assert.equal(ws.project.id,'new');
  assert.equal(session.read(draft),null);
});

const linkedId='a'.repeat(32), otherId='b'.repeat(32);
for(const previousId of [linkedId,otherId]){
  test('explicit link ignores the shared draft for '+(previousId===linkedId?'the same':'another')+' project',async t=>{
    const {editor,local,session,requests}=setup(t);
    const other={...project(previousId,'other window'),draftId:'other-tab'};
    local.setItem(current,JSON.stringify(previousId));
    local.setItem(draft,JSON.stringify(other));
    const ws=editor();
    const start=ws.start(linkedId);
    assert.equal(requests[0].path,'/api/projects/'+linkedId);
    requests[0].reply(project(linkedId,'disk'));
    ws.activate(await start);
    await ws.flush();
    assert.equal(ws.project.title,'disk');
    assert.equal(requests.length,1);
    assert.equal(session.read(current).id,linkedId);
    assert.equal(local.read(current),previousId);
    assert.deepEqual(local.read(draft),other);

    ws.project.title='own edit';
    ws.changed();
    assert.equal(session.read(draft).title,'own edit');
    const pending=ws.flush();
    assert.equal(requests[1].path,'/api/projects/'+linkedId);
    requests[1].reply(project(linkedId,'own edit',2));
    await pending;
    assert.equal(session.read(draft),null);
    assert.deepEqual(local.read(draft),other);
    assert.equal(local.read(current),previousId);
  });
}

test('opening a link first recovers this tab’s own pending edits without erasing another window’s draft',async t=>{
  const {editor,local,session,requests}=setup(t);
  const other={...project(linkedId,'another tab'),draftId:'other'};
  local.setItem(current,JSON.stringify(linkedId));
  local.setItem(draft,JSON.stringify(other));
  session.setItem(current,JSON.stringify({id:otherId}));
  session.setItem(draft,JSON.stringify({...project(otherId,'own edit'),draftId:'own'}));
  const ws=editor();
  const start=ws.start(linkedId);
  assert.equal(requests[0].path,'/api/projects/'+otherId);
  requests[0].reply(project(otherId,'disk'));
  const recovered=await start;
  assert.equal(recovered,ws.recovered);
  assert.equal(recovered.title,'own edit');
  ws.activate(recovered);
  const pending=ws.flush();
  assert.equal(requests[1].path,'/api/projects/'+otherId);
  requests[1].reply(project(otherId,'own edit',2));
  await pending;
  assert.deepEqual(local.read(draft),other);
  assert.equal(session.read(draft),null);
});

test('a broken link falls back to the saved project and leaves the shared draft untouched',async t=>{
  const {editor,local,requests}=setup(t);
  const other={...project(otherId,'other window'),draftId:'other'};
  local.setItem(current,JSON.stringify(otherId));
  local.setItem(draft,JSON.stringify(other));
  const ws=editor();
  const start=ws.start(linkedId);
  requests[0].reply({error:'missing'},404);
  await settle();
  assert.equal(requests[1].path,'/api/projects/'+otherId);
  requests[1].reply(project(otherId,'disk'));
  ws.activate(await start);
  await ws.flush();
  assert.equal(ws.linkMissing,true);
  assert.equal(ws.project.title,'disk');
  assert.equal(requests.length,2);
  assert.deepEqual(local.read(draft),other);
});
