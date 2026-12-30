import assert from 'node:assert/strict';
import {test} from 'node:test';
import {alignUnits,snapMove,cardWidth} from '../web/precision.js';
import {occupancy} from '../web/layout.js';

const doc={nodes:[
  {id:'a',x:0,y:50,w:200,h:100},
  {id:'b',x:360,y:200,w:100,h:150},
  {id:'c',x:890,y:530,w:300,h:110}
],groups:[]};
const {units}=occupancy(doc,new Set(['a','b','c']),n=>n);
const positions=mode=>[...alignUnits(units,mode).values()];
test('one-axis edge, center and equal-gap actions honor unequal card dimensions',()=>{
  assert.deepEqual(positions('left'),[{x:0},{x:0},{x:0}]);
  assert.deepEqual(positions('right'),[{x:990},{x:1090},{x:890}]);
  assert.deepEqual(positions('center'),[{x:495},{x:545},{x:445}]);
  assert.deepEqual(positions('middle'),[{y:295},{y:270},{y:290}]);
  assert.deepEqual(positions('top'),[{y:50},{y:50},{y:50}]);
  assert.deepEqual(positions('bottom'),[{y:540},{y:490},{y:530}]);
  assert.deepEqual(positions('across'),[{x:0},{x:495},{x:890}]);
  assert.deepEqual(positions('down'),[{y:50},{y:265},{y:530}]);
  assert.equal(alignUnits(units.slice(0,2),'down').size,0);
});
test('a compact group moves as one, with no internal movement',()=>{
  const plan=occupancy({...doc,groups:[{ids:['a','b']}]},new Set(['a','b','c']),n=>n,()=>true);
  assert.deepEqual([...alignUnits(plan.units,'right').values()],[{x:904},{x:1264},{x:890}]);
});
test('world-space snapping respects zoom, centers and closest neighboring edge',()=>{
  const plan={units:[units[0]],obstacles:units.slice(1)};
  const moved=snapMove(plan,354,177,1);
  assert.equal(moved.x,360);
  assert.equal(moved.y,175);
  assert.equal(moved.guides.length,2);
  assert.equal(snapMove(plan,354,177,2).x,354);
  assert.equal(snapMove(plan,350,177,.5).x,360);
  assert.equal(snapMove(plan,891,219,1).x,890);
  assert.equal(snapMove({units:[],obstacles:[]},3,4,1).guides.length,0);
});
test('card width and inference width are independent, imported values are bounded',()=>{
  assert.equal(cardWidth({type:'text',cardWidth:'600'}),272);
  assert.equal(cardWidth({type:'gen',width:1024}),300);
  assert.equal(cardWidth({type:'result',cardWidth:255}),326);
  assert.equal(cardWidth({type:'asset',cardWidth:5000}),760);
});
