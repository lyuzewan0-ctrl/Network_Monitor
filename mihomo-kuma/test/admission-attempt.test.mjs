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

test('legacy attempts remain diagnostic and never gate admission',()=>{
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
 const geo=new Geolocation(store);
 const deps={now:()=>clock,token:async()=>'fixture',resolveNode:async job=>nodes.find(n=>n.key===job.key),
  openSession:async target=>({lookupSelf:true,requestJSON:async()=>{
   calls.push(target.key);
   if(target.key==='n0')throw Error('request_timeout');
   return {ip:'192.0.2.1',country_code:'US'};
  },close:async()=>{}})};
 return {store,rotation,nodes,live,geo,deps,calls,setTime:time=>{clock=time;}};
}

test('background checks run once per round, retry after an hour and never alter membership',async t=>{
 const f=await fixture(t);
 const before=f.rotation.state().profiles.p;
 assert.equal(Object.keys(before.active).length,6);
 await f.geo.tick(f.deps);
 assert.deepEqual(f.calls,['n0']);
 const g=geoState(f.store);
 assert.equal(g.results.n0.nextAt,now+3600000);
 assert.equal(regionDetails(f.nodes[0],g,now).effectiveRegion,'HK');
 assert.equal(f.rotation.report(now).active.find(n=>n.key==='n0').admissionChecked,true);
 f.setTime(now+60000);await f.geo.tick(f.deps);
 assert.deepEqual(f.calls,['n0','n1']);
 f.setTime(now+3600000);await f.geo.tick(f.deps);
 assert.deepEqual(f.calls,['n0','n1','n0']);
 assert.equal(geoState(f.store).results.n0.nextAt,now+7200000);
 assert.deepEqual(f.rotation.state().profiles.p,before);
});

test('token-free ipify attempts and configuration changes never roll back entry',async t=>{
 const f=await fixture(t);
 await f.geo.tick({...f.deps,token:async()=>null});
 assert.deepEqual(f.calls,['n0']);
 assert.equal(admissionChecked(f.nodes[0],geoState(f.store),now),true);
 f.nodes[0].configVersion='v2';
 f.rotation.sync(f.live,[],now+60000);
 await f.rotation.apply(()=>{},()=>now+60000);
 assert.equal(Object.keys(f.rotation.state().profiles.p.active).length,6);
 assert.equal(f.geo.planChecks(now+60000)[0].key,'n0');
});

test('a slow check does not hold the next fill or permit a second concurrent query',async t=>{
 const f=await fixture(t),gate=Promise.withResolvers();
 const pending=f.geo.tick({...f.deps,openSession:async()=>({lookupSelf:true,
  requestJSON:async()=>{await gate.promise;return {ip:'192.0.2.1',country_code:'US'};},close:async()=>{}})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.geo.request(['n0'],now).duplicate,1);
 assert.equal(runningClaims(geoState(f.store)).length,1);
 f.nodes.push({...node,key:'new',id:'new',name:'new'});
 f.rotation.beginRound(now+60000);f.rotation.sync(f.live,[],now+60000);
 await f.rotation.apply(()=>{},()=>now+60000);
 assert.equal(f.rotation.state().profiles.p.active.new.enteredAt,now+60000);
 await f.geo.tick(f.deps);assert.deepEqual(f.calls,[]);
 gate.resolve();await pending;
 assert.deepEqual(runningClaims(geoState(f.store)),[]);
});

test('first multi-source round fills 90, samples all entrants and scores them before any lookup',async t=>{
 const {round}=await import('../service.mjs');
 const store=new StabilityStore(':memory:');t.after(()=>store.close());store.start();
 const rotation=new Rotation(store);rotation.configure({capacity:90,regionRules:{}});
 const geo=new Geolocation(store);geo.configure({enabled:true,useLookup:true});
 const nodes=Array.from({length:125},(_,i)=>({...node,key:'q'+i,id:'q'+i,name:'q'+i,sourceId:i%2?'b':'a'}));
 const live={profile:'p',nodes,multiSource:true};
 const result=await round({rotation,recorder:store,previous:{},persist:async()=>{},discoverLive:async()=>live,
  probeNode:async()=>({code:'HTTP_204_VERIFIED',phase:'evidence',detectedAt:Date.now(),ping:12,up:true})});
 assert.equal(result.selected.length,90);
 const report=rotation.report();
 assert.equal(report.active.length,90);
 assert(report.active.every(n=>n.samples===1&&n.riskScore===0&&n.observeUntil>n.enteredAt));
 assert.equal(report.queue.length,35);
 assert.deepEqual(geoState(store).results,{});
 rotation.configure({capacity:120});
 rotation.beginRound();rotation.sync(live);await rotation.apply();
 assert.equal(Object.keys(rotation.state().profiles.p.active).length,120);
 assert.deepEqual(rotation.state().profiles.p.queue,report.queue.slice(30).map(n=>n.key));
 assert.equal(rotation.state().roundAdmissions,0);
});

test('partial vacancies use all available slots, reusing valid cache even with lookup quotas off',async t=>{
 const f=await fixture(t);
 f.rotation.configure({capacity:7},now);
 const s=f.rotation.state(),p=s.profiles.p;
 for(const key of ['n6','n7','n8']){
  p.nodes[key]={...node,key,id:key,name:key};p.queue.push(key);f.nodes.push(p.nodes[key]);
 }
 f.rotation.save(s);
 const g=geoState(f.store);g.useLookup=false;
 for(const n of f.nodes.slice(0,6))g.results[n.key]={valid:{nodeKey:n.key,sourceId:'source',configVersion:'v1',source:'fixture',
  ip:'192.0.2.1',region:'US',queriedAt:now,verifiedAt:now}};
 f.store.meta('geolocation',g);
 assert.deepEqual(f.rotation.expectedAdmission(s,now).incoming,['n6']);
 await f.geo.tick(f.deps);assert.deepEqual(f.calls,[]);
 f.rotation.sync(f.live,[],now);await f.rotation.apply(()=>{},()=>now);
 await f.geo.tick(f.deps);assert.deepEqual(f.calls,['n6']);
});

test('manual work uses the only slot and a restart recovers every in-flight claim',async t=>{
 const f=await fixture(t);
 f.geo.request(['n5'],now);
 await f.geo.tick(f.deps);
 assert.deepEqual(f.calls,['n5']);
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
