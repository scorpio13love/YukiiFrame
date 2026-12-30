import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/camera.js';
const {at,split,reverse}=globalThis.YukiiCamera;
const keys=[{t:0,x:0,y:.5,zoom:1,ease:[0,.2]},{t:.6,x:1,y:1,zoom:4,ease:[.3,.9]},
  {t:1,x:.4,y:.2,zoom:1.4}];
function near(a,b){
  for(const k of ['x','y','zoom'])assert.ok(Math.abs(a[k]-b[k])<1e-10,k+' differs');
}
test('reversing a shot mirrors both timing controls',()=>{
  const rev=reverse(keys);
  for(let i=0;i<=100;i++)near(at(keys,i/100),at(rev,1-i/100));
});
test('split preserves every displayed frame of the cubic camera path',()=>{
  for(let cut=1;cut<101;cut++){
    const [a,b]=split(keys,101,cut);
    for(let i=0;i<=100;i++){
      near(at(keys,i/100),i<cut?at(a,i/Math.max(1,cut-1)):at(b,(i-cut)/Math.max(1,100-cut)));
    }
  }
});
