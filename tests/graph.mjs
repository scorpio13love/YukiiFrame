import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Revisions, addNode, connect, createDocument, disconnect, duplicate, group,
  media, outputPort, record, remember, removeNodes, settings, source, version,
} from '../web/graph.js';

const ids = (...nodes) => new Set(nodes.map(n => n.id));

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
