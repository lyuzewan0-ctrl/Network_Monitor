import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState,regionDetails} from '../geolocation.mjs';
import {admissionChecked,admissionReady,admissionStatus} from '../admission.mjs';
import {runningClaims} from '../geo-campaign.mjs';

const now=1800000000000;
const node={key:'a',name:'a',id:'a',sourceId:'source',configVersion:'v1',region:'HK'};
const failedAttempt={attemptedVersion:'v1',lastAttemptAt:now-2000,finishedAt:now-1000,
 error:'tls_failed',failure:{operation:'exit_ip',stage:'tls'},nextAt:now+3600000};

test('legacy completed failures count for admission, while incomplete, interrupted and changed attempts wait',()=>{
 const state=result=>({useLookup:true,results:{a:result}});
 assert.equal(admissionReady(['a'],{a:node},state(failedAttempt),now),true);
 assert.deepEqual(admissionStatus(node,state(failedAttempt),now),{
  admissionVerified:false,admissionChecked:true,admissionState:'attempted'});
 for(const change of [
  {attemptedVersion:'old'}, {finishedAt:null}, {finishedAt:now+1}, {lastAttemptAt:now},
  {error:'interrupted'}, {error:'token_missing'}, {error:'config_changed'},
  {failure:{operation:'prepare'}},
 ])assert.equal(admissionChecked(node,state({...failedAttempt,...change}),now),false,JSON.stringify(change));
 assert.equal(admissionChecked(node,{...state(failedAttempt),claim:{key:'a'}},now),false);
 const explicit={...failedAttempt,completedAttempt:{nodeKey:'a',sourceId:'source',configVersion:'v1',startedAt:now-2000,finishedAt:now-1000,error:'tls_failed'}};
 assert.equal(admissionChecked(node,state(explicit),now),true);
 for(const change of [{nodeKey:'other'},{sourceId:'other'},{configVersion:'old'}]){
  assert.equal(admissionChecked(node,state({...explicit,completedAttempt:{...explicit.completedAttempt,...change}}),now),false);
 }
 const excluded={...state(explicit),manualExclusions:[{scope:'global',startAt:now-3000,endAt:now-500}]};
 assert.equal(admissionChecked(node,excluded,now),false);
});

async function fixture(t){
 const store=new StabilityStore(':memory:');t.after(()=>store.close());store.start(now);
 const rotation=new Rotation(store);rotation.configure({regionRules:{}},now);
 const nodes=Array.from({length:6},(_,i)=>({...node,key:'n'+i,id:'n'+i,name:'n'+i}));
 const live={profile:'p',nodes,multiSource:true};
 store.meta('geolocation',{enabled:true,useLookup:true,results:{},cache:{},jobs:[],overrides:{},claim:null});
 rotation.sync(live,[],now);
 await rotation.apply(()=>{},()=>now);
 rotation.beginRound(now);
 let clock=now;
 const calls=[];
 const geo=new Geolocation(store,{admissionPlan:(s,time)=>rotation.expectedAdmission(s,time)});
 const deps={now:()=>clock,token:async()=>'fixture',resolveNode:async job=>nodes.find(n=>n.key===job.key),
  openSession:async target=>({lookupSelf:true,requestJSON:async()=>{
   calls.push(target.key);
   if(target.key==='n0')throw Error('request_timeout');
   return {ip:'192.0.2.1',country_code:'US'};
  },close:async()=>{}})};
 return {store,rotation,nodes,live,geo,deps,calls,setTime:time=>{clock=time;}};
}

test('five completed attempts admit the FIFO batch, persist failures, honor budget and retry hourly after entry',async t=>{
 const f=await fixture(t);
 await f.geo.tick(f.deps);
 f.rotation.sync(f.live,[],now);
 await f.rotation.apply(()=>{},()=>now);
 assert.deepEqual(f.calls,['n0','n1','n2','n3','n4']);
 assert.deepEqual(Object.keys(f.rotation.state().profiles.p.active),f.calls);
 assert.deepEqual(f.rotation.state().profiles.p.queue,['n5']);
 const g=geoState(f.store);
 assert.equal(g.results.n0.error,'request_timeout');
 assert.equal(g.results.n0.valid,undefined);
 assert.equal(regionDetails(f.nodes[0],g,now).effectiveRegion,'HK');
 assert.equal(regionDetails(f.nodes[0],g,now).regionBasis,'label');
 const log=JSON.parse(f.store.db.prepare("SELECT data FROM rotation_log WHERE kind='configuration' AND status='applied' ORDER BY at DESC LIMIT 1").get().data);
 assert.deepEqual(log.admissionEvidence.find(row=>row.key==='n0').times,[now,now]);
 const report=f.rotation.report(now);
 assert.equal(report.active.find(n=>n.key==='n0').admissionChecked,true);
 assert.equal(report.active.find(n=>n.key==='n0').admissionVerified,false);
 // Fill scheduling consumes at most five admissions in this round.
 f.rotation.sync(f.live,[],now);
 assert.equal(Object.keys(f.rotation.state().profiles.p.active).length,5);
 const state=f.rotation.state();state.enabled=false;f.rotation.save(state);
 f.setTime(now+61000);await f.geo.tick(f.deps);
 assert.equal(f.calls.length,5);
 f.setTime(now+3600000);await f.geo.tick(f.deps);
 assert.deepEqual(f.calls,['n0','n1','n2','n3','n4','n0']);
 assert.equal(geoState(f.store).results.n0.nextAt,now+7200000);
 await f.geo.tick(f.deps);assert.equal(f.calls.length,6);
});

test('setup failures do not count, and configuration changes invalidate a completed failure before commit',async t=>{
 const f=await fixture(t);
 await f.geo.tick({...f.deps,token:async()=>null});
 assert.equal(admissionChecked(f.nodes[0],geoState(f.store),now),false);
 f.setTime(now+3600000);
 await f.geo.tick(f.deps);
 f.rotation.sync(f.live,[],now+3600000);
 assert.equal(Object.keys(f.rotation.state().profiles.p.active).length,5);
 const state=f.rotation.state();state.profiles.p.nodes.n0.configVersion='v2';f.rotation.save(state);
 await f.rotation.apply(()=>{},()=>now+3600000);
 assert.deepEqual(Object.keys(f.rotation.state().profiles.p.active),[]);
 assert.deepEqual(f.rotation.state().profiles.p.queue,f.nodes.map(n=>n.key));
});

test('three concurrent exit checks drain one FIFO batch, even with out-of-order completion',async t=>{
 const f=await fixture(t),started=[],closed=[],gates=f.nodes.map(()=>Promise.withResolvers());
 const pending=f.geo.tick({...f.deps,openSession:async n=>{
  started.push(n.key);
  return {lookupSelf:true,requestJSON:async()=>{
   await gates[f.nodes.indexOf(n)].promise;
   return {ip:'192.0.2.1',country_code:'US'};
  },close:async()=>{closed.push(n.key);}};
 }});
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 await flush();
 assert.deepEqual(started,['n0','n1','n2']);
 assert.equal(f.geo.request(started,now).duplicate,3);
 assert.equal(f.rotation.report(now).preview.incoming.filter(n=>n.preparation==='running').length,3);
 await f.geo.tick(f.deps);
 assert.deepEqual(f.calls,[]);
 gates[2].resolve();await flush();
 assert.deepEqual(started,['n0','n1','n2','n3']);
 gates[1].resolve();await flush();
 assert.deepEqual(runningClaims(geoState(f.store)).map(j=>j.key),['n0','n3','n4']);
 gates[3].resolve();gates[4].resolve();await flush();
 f.rotation.sync(f.live,[],now);
 assert.deepEqual(f.rotation.state().profiles.p.active,{});
 gates[0].resolve();await pending;
 assert.equal(closed.length,5);
 assert.deepEqual(runningClaims(geoState(f.store)),[]);
 f.rotation.sync(f.live,[],now);
 assert.deepEqual(Object.keys(f.rotation.state().profiles.p.active),['n0','n1','n2','n3','n4']);
});

test('a fresh 40-slot pool fills in eight batches, then verifies one candidate per round',async t=>{
 const store=new StabilityStore(':memory:');t.after(()=>store.close());store.start(now);
 const rotation=new Rotation(store);rotation.configure({capacity:40,regionRules:{}},now);
 const nodes=Array.from({length:50},(_,i)=>({...node,key:'q'+i,id:'q'+i,name:'q'+i}));
 const geo=new Geolocation(store,{admissionPlan:(s,time)=>rotation.expectedAdmission(s,time)});
 geo.configure({enabled:true,useLookup:true},now);
 const calls=[];
 for(let round=0;round<=10;round++){
  const at=now+round*60000;
  rotation.beginRound(at);
  rotation.sync({profile:'p',nodes,multiSource:true},[],at);
  await rotation.apply(()=>{},()=>at);
  assert.equal(Object.keys(rotation.state().profiles.p.active).length,Math.min(40,Math.max(0,round-1)*5));
  await geo.tick({now:()=>at,token:async()=>'fixture',resolveNode:async j=>nodes.find(n=>n.key===j.key),
   openSession:async n=>({lookupSelf:true,requestJSON:async()=>{
    calls.push(n.key);return {ip:'192.0.2.1',country_code:'US'};
   },close:async()=>{}})});
  assert.deepEqual(calls,nodes.slice(0,round<=8?round*5:40+round-8).map(n=>n.key));
 }
});

test('a partial fill caps the next forecast at actual vacancies and reuses cached results',async t=>{
 const f=await fixture(t);
 f.rotation.configure({capacity:7},now);
 await f.geo.tick(f.deps);
 f.rotation.sync(f.live,[],now);await f.rotation.apply(()=>{},()=>now);
 const s=f.rotation.state(),p=s.profiles.p;
 for(const key of ['n6','n7','n8']){
  p.nodes[key]={...node,key,id:key,name:key};p.queue.push(key);f.nodes.push(p.nodes[key]);
 }
 f.rotation.save(s);
 const g=geoState(f.store);
 g.results.n5={valid:{nodeKey:'n5',sourceId:'source',configVersion:'v1',source:'fixture',
  ip:'192.0.2.1',region:'US',queriedAt:now,verifiedAt:now}};
 f.store.meta('geolocation',g);
 assert.deepEqual(f.rotation.expectedAdmission(s,now).incoming,['n5','n6']);
 await f.geo.tick(f.deps);
 assert.deepEqual(f.calls.slice(5),['n6']);
});

test('manual work shares the five slots and a restart recovers every in-flight claim',async t=>{
 const f=await fixture(t);
 f.geo.request(['n5'],now);
 await f.geo.tick(f.deps);
 assert.deepEqual(f.calls,['n5','n0','n1','n2','n3']);
 const g=geoState(f.store);
 g.claim={key:'n1',id:'first',at:now};
 g.extraClaims=[{key:'n2',id:'second',at:now},{key:'n3',id:'third',at:now}];
 f.store.meta('geolocation',g);
 const restarted=new Geolocation(f.store);
 await restarted.tick(f.deps);
 assert.equal(runningClaims(geoState(f.store)).length,3);
 f.setTime(now+61000);await restarted.tick(f.deps);
 const latest=geoState(f.store);
 assert.deepEqual(runningClaims(latest),[]);
 for(const key of ['n1','n2','n3']){
  assert.equal(latest.results[key].error,'interrupted');
  assert.equal(latest.results[key].nextAt,now+61000+3600000);
 }
});
