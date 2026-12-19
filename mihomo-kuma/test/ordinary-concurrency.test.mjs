import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {concurrencyPlan,finishConcurrency} from '../ordinary-concurrency.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {round} from '../service.mjs';

test('fresh multi-source inventory queues first, then fills to 120 and samples each member once',async t=>{
 let clock=1800000000000;
 t.mock.method(Date,'now',()=>clock);
 const recorder=new StabilityStore(':memory:');recorder.start();t.after(()=>recorder.close());
 const rotation=new Rotation(recorder);
 rotation.configure({capacity:120,regionRules:{}});
 const nodes=Array.from({length:135},(_,i)=>({key:'node'+i,name:'name'+i,id:'id'+i,sourceId:'s'+i%3,configVersion:'v1',region:'US'}));
 const live={profile:'test',nodes,multiSource:true};
 for(let i=0;i<=24;i++){
  rotation.beginRound();
  for(let j=0;j<2;j++){rotation.sync(live);await rotation.apply();}
  assert.equal(rotation.selected(live).length,i*5);
  clock+=60000;
 }
 recorder.touch();
 const result=await round({recorder,rotation,previous:{},discoverLive:async()=>live,persist:async()=>{},
  probeNode:async()=>{await setImmediate();return {code:'HTTP_204_VERIFIED',phase:'evidence',startedAt:clock,completedAt:clock,detectedAt:clock,up:true,ping:1};}});
 assert.equal(result.collection.valid,120);assert.equal(result.peakConcurrency,8);
 assert.equal(recorder.db.prepare('SELECT COUNT(DISTINCT node_key) n FROM records WHERE admitted=1').get().n,120);
 const report=rotation.report();assert.equal(report.queue.length,15);assert.equal(report.active.length,120);
});

test('adaptive concurrency changes one level at a time and discards interrupted streaks',()=>{
 const settings={adaptiveConcurrency:true};
 let last;
 function step(ms,healthy=true){
  const plan=concurrencyPlan(settings,last,'s',60000);
  const concurrency=finishConcurrency(plan,ms,plan.limit,healthy);
  last={session:'s',completedAt:50000,concurrency};
  return concurrency.nextLimit;
 }
 assert.deepEqual([45000,44999,65000,45000,45000,45000,90000].map(ms=>step(ms)),[8,8,8,12,12,16,16]);
 for(const [s,session,now] of [[{},'s',60000],[settings,'new',60000],[settings,'s',150000],[{...settings,concurrencyGeneration:2},'s',60000]]){
  assert.equal(concurrencyPlan(s,last,session,now).limit,8);
 }
 assert.deepEqual([25000,25001,1,1,1,1,25000,1,1,1,1,1].map(ms=>step(ms)),[16,16,16,16,16,16,12,12,12,12,12,8]);
 step(50000);assert.equal(step(50000),12);
 assert.equal(step(50000,false),8);
 assert.equal(step(50000),8);
 assert.equal(finishConcurrency(concurrencyPlan({},last,'s',60000),75000,8,true).slowRounds,0);
});

test('90 ordinary nodes share a global budget and changes during a round apply on the next round',async t=>{
 let clock=1800000000000;
 t.mock.method(Date,'now',()=>clock);
 const recorder=new StabilityStore(':memory:');recorder.start();t.after(()=>recorder.close());
 const rotation=new Rotation(recorder);
 rotation.configure({capacity:90,regionRules:{}});
 const nodes=Array.from({length:90},(_,i)=>({key:'key'+i,id:'id'+i,name:'node'+i,sourceId:'source'+i%3,configVersion:'v',region:'US'}));
 const live={profile:'p',multiSource:true,nodes};
 rotation.sync(live,nodes.map(n=>n.key));await rotation.apply();
 let previous={};
 async function run(expected,toggle){
  const start=clock;
  recorder.touch();
  let active=0,peak=0;
  const seen=new Set();
  previous=await round({previous,recorder,rotation,discoverLive:async()=>live,persist:async()=>{},
   probeNode:async n=>{
    seen.add(n.key);peak=Math.max(peak,++active);
    if(seen.size===1&&toggle!==undefined)rotation.configure({adaptiveConcurrency:toggle});
    await setImmediate();active--;
    const startedAt=clock;clock+=500;
    return {code:'API_HTTP_504',phase:'delay',startedAt,detectedAt:clock,completedAt:clock,up:false};
   }});
  assert.equal(previous.service,'up');assert.equal(seen.size,90);
  assert.equal(previous.collection.valid,90);
  assert.equal(peak,expected);assert.equal(previous.peakConcurrency,expected);
  assert.equal(previous.collection.concurrency.limit,expected);
  assert.deepEqual(recorder.meta('collectionRound'),previous.collection);
  clock=start+60000;
 }
 await run(8,true);
 await run(8);await run(8);
 assert.equal(rotation.report().concurrency.nextLimit,12);
 await run(12);await run(12);
 await run(16,false);
 assert.equal(rotation.report().concurrency.nextLimit,8);
 await run(8);
 assert.equal(recorder.db.prepare('SELECT count(*) n FROM records WHERE admitted=1').get().n,630);
});
