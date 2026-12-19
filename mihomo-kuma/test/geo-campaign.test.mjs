import test from 'node:test';
import assert from 'node:assert/strict';
import {campaignAllows,campaignReport} from '../geo-campaign.mjs';
import {safeFailure} from '../geo-errors.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {Geolocation} from '../geolocation.mjs';
test('fixed denominator and reachable cohort survive failure, history, queue and absent inventory; no optimistic success',()=>{
 const now=1800000000000,nodes=Array.from({length:132},(_,i)=>({key:''+i,name:'n'+i,id:'id'+i,type:i<114?'Vless':'Mieru'}));
 const g={jobs:['0','131'],results:{0:{valid:{ip:'8.8.8.8',region:'US',verifiedAt:now},observedIP:'8.8.8.8'}},campaign:{nodes,profile:'p',startedAt:now-10,deadline:now+100,leaseUntil:now+50,status:'active',maxAttempts:4,reachable:nodes.slice(0,45).map(n=>n.key),attempts:{0:[]},history:{0:{valid:{}}}}};
 const r=campaignReport(g,now);assert.equal(r.overall.total,132);assert.equal(r.reachable.total,45);assert.equal(r.overall.success,0);assert.equal(r.overall.queued,2);assert.equal(r.overall.oldHistory,1);assert.equal(r.protocols.Mieru.total,18);assert.equal(r.passed,false);
 assert.equal(campaignAllows(g,'0',now),true);assert.equal(campaignAllows(g,'foreign',now),false);g.campaign.attempts[0]=Array(4).fill({});assert.equal(campaignAllows(g,'0',now),false);
 assert.equal(campaignAllows(g,'1',now+50),false);g.campaign.status='paused';assert.equal(campaignAllows(g,'1',now),false);
});
test('persistent attempts cap, lease expiry and restart make zero additional requests without dropping queued nodes',async()=>{
 const store=new StabilityStore(':memory:'),now=1800000000000;try{
  store.meta('rotation',{currentProfile:'p',profiles:{p:{active:{a:{enteredAt:now}},queue:[],nodes:{a:{key:'a',name:'a'}}}}});
  store.meta('geolocation',{enabled:true,overrides:{},results:{},cache:{},jobs:['a'],claim:null,campaign:{profile:'p',status:'active',nodes:[{key:'a'}],deadline:now+1e7,leaseUntil:now+1e7,maxAttempts:4,attempts:{a:Array(3).fill({})}}});
  let calls=0;const deps={now:()=>now,token:async()=>{calls++;return null;}};
  await new Geolocation(store).tick(deps);assert.equal(calls,1);assert.equal(store.meta('geolocation').campaign.attempts.a.length,4);
  const g=store.meta('geolocation');g.jobs=['a'];store.meta('geolocation',g);
  await new Geolocation(store).tick({...deps,now:()=>now+61000});assert.equal(calls,1);assert.deepEqual(store.meta('geolocation').jobs,['a']);
  g.campaign.attempts.a=[];g.campaign.leaseUntil=now;store.meta('geolocation',g);await new Geolocation(store).tick(deps);assert.equal(calls,1);assert.deepEqual(store.meta('geolocation').jobs,['a']);
  g.claim={key:'a',id:'crashed',at:now-61000};g.campaign.attempts.a=[{id:'crashed',at:now-61000,status:'running'}];store.meta('geolocation',g);
  await new Geolocation(store).tick(deps);assert.equal(store.meta('geolocation').campaign.attempts.a[0].status,'failed');assert.equal(store.meta('geolocation').campaign.attempts.a[0].error,'interrupted');assert.equal(calls,1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM records').get().n,0);
 }finally{store.close();}
});
test('diagnostics persist only a finite safe error vocabulary',()=>{
 assert.equal(safeFailure({message:'tls_failed',code:'ECONNRESET'},'exit_ip').detail,'ECONNRESET');
 assert.equal(safeFailure({message:'tls_failed',code:'Bearer private secret'}).detail,undefined);
});
