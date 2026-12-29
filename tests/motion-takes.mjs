import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../web/graph.js';
import {motionControls,motionRequest,motionSettings,suggestMotionValues} from '../web/motion-takes.js';

const url='/outputs/'+'a'.repeat(32)+'.png';
const params=Object.freeze({seed:42,steps:25,url});

test('applying motion accepts legacy takes without a URL but never overwrites framing or segments',()=>{
  const old={seed:0,steps:6,noise_aug_strength:.125,segments:3,video_size:'768x768',model_id:'old'};
  assert.deepEqual(motionControls(old),{seed:0,steps:6,fps:7,motion_bucket_id:127,noise_aug_strength:.125});
  for(const value of [null,{}, {steps:12},{seed:42},{...old,noise_aug_strength:'0.125'}])
    assert.throws(()=>motionControls(value));
});

test('sparse generator settings retain the same image and use single-segment SVD defaults',()=>{
  const doc=G.createFilmDocument(),[,,still,video]=doc.nodes;
  G.record(doc,G.source(doc,still,'result'),{id:'shot',image_url:url},{seed:42});
  video.segments=4;
  const original=G.settings(doc,video);
  assert.deepEqual(motionSettings(original),{...params,fps:7,motion_bucket_id:127,noise_aug_strength:.02});
  assert.equal(original.segments,4);
  assert.deepEqual(suggestMotionValues(original),[67,127,187]);
  assert.deepEqual(suggestMotionValues(original,'noise_aug_strength'),[0,.02,.04]);
  assert.deepEqual(suggestMotionValues(original,'seed'),[42,43,44]);
});

test('portrait crops and full-frame views survive normalization without mutation or runtime metadata',()=>{
  const image_crop={x:.24,y:1,zoom:2.1};
  const view={...params,url:'/api/assets/'+'9'.repeat(64),video_size:'576x1024',
    image_crop,fps:12,motion_bucket_id:200,noise_aug_strength:.125};
  const copy=motionSettings({...view,model_id:'local',segments:2,extra:'ignored'});
  assert.deepEqual(copy,view);
  assert.notEqual(copy.image_crop,image_crop);
  const square=motionSettings({...params,video_size:'768x768',image_fit:'contain'});
  assert.deepEqual(G.videoSize(square),[768,768]);
  assert.equal(square.image_fit,'contain');
  assert.throws(()=>motionSettings({...view,image_fit:'contain'}),/裁剪/);
  assert.throws(()=>motionSettings({...view,image_crop:{x:1.2,y:0,zoom:1}}),/裁剪/);
  assert.throws(()=>motionSettings({...view,video_size:'1024x1024'}),/画幅/);
});

test('suggestions include the current value exactly once even at extremes',()=>{
  for(const count of [2,3,4]){
    for(const [axis,values] of [
      ['motion_bucket_id',Array.from({length:255},(_,i)=>i+1)],
      ['noise_aug_strength',[0,.001,.02,.125,.333333333,.4999,.98,1]]
    ]){
      for(const value of values){
        const options=suggestMotionValues({...params,[axis]:value},axis,count);
        assert.equal(options.length,count);
        assert.ok(options.includes(value));
        assert.deepEqual(options,[...options].sort((a,b)=>a-b));
        assert.deepEqual(motionRequest(axis,options),{axis,values:options});
      }
    }
  }
  assert.deepEqual(suggestMotionValues({seed:2147483646},'seed',4),[2147483646,2147483647,0,1]);
});

test('only local first-frame image routes may be previewed',()=>{
  const input='/outputs/'+'b'.repeat(32)+'.input.png';
  assert.equal(motionSettings({...params,url:input}).url,input);
  for(const path of ['',null,undefined,42,{},['not a URL'],'https://example.org'+url,'//host'+url,
    'data:image/png;base64,opaque','blob:local','file:///local.png',url+'?id=1',url+'#view',
    url+'\n','/api/assets/xyz','/api/assets/../outside','/outputs/'+'a'.repeat(32)+'.mp4']){
    assert.throws(()=>motionSettings({...params,url:path}),/首帧图片/);
  }
});

test('one axis, two to four distinct finite values and input order are required',()=>{
  const values=[1,.12345,0];
  const data=motionRequest('noise_aug_strength',values);
  values[0]=.5;
  assert.deepEqual(data,{axis:'noise_aug_strength',values:[1,.12345,0]});
  for(const axis of ['fps','seed,steps','constructor','__proto__',null,['seed']]){
    assert.throws(()=>motionRequest(axis,[0,1]),/试拍参数/);
    assert.throws(()=>suggestMotionValues(params,axis),/试拍参数/);
  }
  for(const count of [1,2.5,5,'3',null])assert.throws(()=>suggestMotionValues(params,'seed',count),/2 到 4/);
  for(const invalid of [null,{},'12',[0],[1,2,3,4,5]])assert.throws(()=>motionRequest('seed',invalid),/2 到 4/);
  for(const pair of [[0,-0],[1,1],[1,2,3,1]])assert.throws(()=>motionRequest('seed',pair),/重复/);
});

test('both current settings and proposed edits respect backend numeric limits',()=>{
  for(const [axis,bad] of [
    ['seed',[-1,.1,2**31]],['motion_bucket_id',[0,1.5,256]],['noise_aug_strength',[-.001,1.001]],
    ['fps',[3,7.5,15]],['steps',[0,3.5,51]]
  ]){
    for(const value of [...bad,true,null,'2',Infinity,NaN]){
      assert.throws(()=>motionSettings({...params,[axis]:value}));
      if(!['steps','fps'].includes(axis))assert.throws(()=>motionRequest(axis,[1,value]));
    }
  }
  assert.deepEqual(motionRequest('seed',[2**31-1,0]).values,[2147483647,0]);
  assert.deepEqual(motionRequest('motion_bucket_id',[255,1]).values,[255,1]);
});
