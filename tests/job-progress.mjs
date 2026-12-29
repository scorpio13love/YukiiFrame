import test from 'node:test';
import assert from 'node:assert/strict';
import {describeJobProgress} from '../web/job-progress.js';

const describe=(stage,fields={})=>describeJobProgress({activity:{stage,...fields}});

test('no activity, legacy jobs, unknown stages and finished jobs have no live details',()=>{
  for(const job of [undefined,null,{}, {label:'旧任务',progress:.45}, {activity:null}])
    assert.equal(describeJobProgress(job),null);
  for(const stage of ['unknown','constructor','__proto__',null,['loading']])
    assert.equal(describe(stage),null);
  for(const status of ['done','error','cancelled','failed'])
    assert.equal(describeJobProgress({status,activity:{stage:'saving'}}),null);
});

test('the number ahead already includes active work; queue time is not a stalled step',()=>{
  const queued=describe('queued',{ahead:3,elapsed:65.9,step:0,steps:25,quiet:500});
  assert.equal(queued.label,'排队中');
  assert.equal(queued.step,'');
  assert.equal(queued.elapsed,'已等 1 分 5 秒');
  assert.match(queued.hint,/前面有 3 个任务/);
  assert.equal(queued.slow,false);
  assert.match(describe('queued',{ahead:0}).hint,/队首/);
  assert.equal(describe('queued',{elapsed:0}).elapsed,'');
  for(const ahead of [null,NaN,Infinity,-1,.5,'2'])
    assert.doesNotMatch(describe('queued',{ahead}).hint,/\d|队首/);
});

test('per-take step and elapsed values are independent of aggregate batch progress',()=>{
  const activity=Object.freeze({stage:'sampling',step:2,steps:7,elapsed:11.8,quiet:1});
  const job=Object.freeze({progress:.84,label:'试拍 4 / 4',activity});
  const sampling=describeJobProgress(job);
  assert.equal(sampling.label,'正在采样');
  assert.equal(sampling.step,'2 / 7 步');
  assert.equal(sampling.elapsed,'已用 11 秒');
  assert.equal(describe('sampling',{step:0,steps:7}).step,'0 / 7 步');
  assert.equal(describe('loading',{step:0,steps:7}).step,'共 7 步');
  assert.match(describe('decoding',{step:7,steps:7}).label,/解码/);
  assert.match(describe('saving').label,/保存/);
  assert.equal(describe('saving',{elapsed:3665}).elapsed,'已用 1 小时 1 分');
});

test('only sustained inactivity triggers the waiting hint, never an ETA or failure claim',()=>{
  for(const stage of ['loading','sampling','decoding','saving']){
    assert.equal(describe(stage,{elapsed:1800,quiet:29.99}).slow,false);
    const slow=describe(stage,{quiet:30});
    assert.equal(slow.slow,true);
    assert.match(slow.hint,/继续等待.*取消/);
    assert.doesNotMatch(slow.hint,/失败|错误|剩余|预计|卡死/);
    assert.equal(slow.hint,describe(stage,{elapsed:3600,quiet:350}).hint);
    assert.equal(describe(stage,{quiet:0}).slow,false);
  }
});

test('an accepted cancellation takes precedence over the last server stage',()=>{
  for(const flag of [{cancelling:true},{cancel_requested:true},{status:'cancelling'}]){
    const c=describeJobProgress({...flag,activity:{stage:'sampling',quiet:500,step:3,steps:7}});
    assert.equal(c.stage,'cancelling');
    assert.equal(c.slow,false);
    assert.match(c.hint,/已请求取消/);
  }
  assert.equal(describe('cancelling',{quiet:400}).slow,false);
});

test('partial or malformed metrics do not invent elapsed time, steps or waiting warnings',()=>{
  for(const value of [undefined,null,NaN,Infinity,-1,'30']){
    const info=describe('sampling',{step:value,steps:value,elapsed:value,quiet:value});
    assert.equal(info.elapsed,'');
    assert.equal(info.step,'');
    assert.equal(info.slow,false);
  }
  assert.equal(describe('sampling',{step:13,steps:7}).step,'共 7 步');
  assert.equal(describe('sampling',{elapsed:0}).elapsed,'已用 0 秒');
});
