import {test} from 'node:test';
import assert from 'node:assert/strict';
import {freeSpace,occupancy,dragSlot,layout} from '../web/layout.js';

const size=()=>({w:100,h:80});
const node=(id,x,y)=>({id,x,y,...size()});
const stationary=(nodes,groups=[])=>({nodes,groups,edges:[]});
const apart=(a,b,g=0)=>a.x>=b.x+b.w+g||b.x>=a.x+a.w+g||a.y>=b.y+b.h+g||b.y>=a.y+a.h+g;
const ids=doc=>new Set(doc.nodes.map(n=>n.id));

test('nearby placement finds the side of a crowded column and respects vertical-only callers',()=>{
  const column=Array.from({length:61},(_,i)=>node(i,0,(i-30)*90));
  assert.deepEqual(freeSpace(node('new',4,0),column),[124,0]);
  assert.deepEqual(freeSpace(node('new',4,0),column,'down'),[4,2804]);
  assert.deepEqual(freeSpace(node('new',4,-4),column,'lane'),[4,-2804]);
  assert.deepEqual(freeSpace(node('new',124,3),column),[124,3]);
});

test('a corner gap can be closer than moving along either axis',()=>{
  const existing=[node(1,-91,0),node(2,0,-71),node(3,-191,0),node(4,0,-151)];
  assert.deepEqual(freeSpace(node(5,0,0),existing),[33,33]);
});

test('resolve in place preserves safe cards, avoids its own group and stays stable',()=>{
  const doc=stationary([node('a',0,0),node('b',5,0),node('c',7,5),node('d',0,110)]);
  const moved=layout(doc,ids(doc),size,'clear');
  assert.deepEqual([...moved.keys()],['b','c']);
  for(const n of doc.nodes)Object.assign(n,moved.get(n.id));
  assert.equal(layout(doc,ids(doc),size,'clear').size,0);
  for(const n of doc.nodes)for(const m of doc.nodes)if(m!==n)assert.ok(apart(n,m));
});

test('collapsed groups use a compact proxy in collision tests and preserve offsets in layout',()=>{
  const doc=stationary([node('a',0,0),node('b',700,150),node('c',0,250)],[{ids:['a','b']}]);
  const plan=occupancy(doc,new Set(['c']),size,()=>true);
  assert.deepEqual([plan.obstacles[0].w,plan.obstacles[0].h],[286,108]);
  assert.ok(!dragSlot(plan,700,-100));
  const moved=dragSlot(plan,200,-200);
  assert.ok(moved&&apart(moved,plan.obstacles[0],24));
  const row=layout(doc,ids(doc),size,'row',()=>true);
  assert.equal(row.get('b').x-row.get('a').x,700);
  assert.equal(row.get('b').y-row.get('a').y,150);
  assert.equal(row.get('c').x,286+94);
});

test('sparse multi-selection leaves obstacles within its gaps alone',()=>{
  const doc=stationary([node('a',0,0),node('b',700,0),node('c',350,200)]);
  const plan=occupancy(doc,new Set(['a','b']),size);
  assert.equal(dragSlot(plan,0,200),undefined);
  const target=dragSlot(plan,350,200);
  assert.equal(target.w,800);
  assert.ok(apart(target,doc.nodes[2],24));
});

test('flow orders branches by their inputs and keeps loose assets off dependency lanes',()=>{
  const doc=stationary([node('a',0,0),node('b',0,100),node('c',180,100),node('d',180,0),
    node('e',360,0),node('f',0,0),node('g',0,0)]);
  doc.edges=[{from:'a',to:'c'},{from:'b',to:'d'},{from:'d',to:'e'}];
  const positions=layout(doc,ids(doc),size);
  assert.ok(positions.get('c').y<positions.get('d').y);
  assert.equal(positions.get('e').y,positions.get('d').y);
  assert.ok(positions.get('f').y>positions.get('d').y);
  assert.equal(positions.get('f').y,positions.get('g').y);
  for(const n of doc.nodes)Object.assign(n,positions.get(n.id));
  assert.deepEqual(layout(doc,ids(doc),size),positions);
});

test('dense, irregular obstacles never overlap a proposed creation slot',()=>{
  const obstacles=[];
  for(let i=0;i<260;i++)obstacles.push({x:i*37%614,y:i*89%573,w:i%60+25,h:i%40+16});
  for(let i=0;i<100;i++){
    const rect={x:i*55%821,y:i*17%710,w:i+15,h:138-i};
    const [x,y]=freeSpace(rect,obstacles);
    assert.ok(obstacles.every(o=>apart({...rect,x,y},o,24)));
  }
});
