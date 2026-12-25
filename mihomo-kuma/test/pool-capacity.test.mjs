import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainPool} from '../chain-pool.mjs';
import {chainCapacity} from '../pool-capacity.mjs';
import {createServer} from '../stability-server.mjs';
import {ordinaryDecisions,chainDecisions} from '../exclusion-decisions.mjs';
import {chainSettings,chainCapacityPreview} from '../chain-api.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const H=3600000,BASE=1800000000000;
async function ordinary(t){
 let now=BASE;t.mock.method(Date,'now',()=>now);
 const store=new StabilityStore(':memory:');store.start(now);t.after(()=>store.close());
 const r=new Rotation(store);r.configure({regionRules:{},period:'6h'});
 const nodes=Array.from({length:55},(_,i)=>({key:'n'+String(i).padStart(2,'0'),name:'节点'+i,region:'US',id:'id'+i}));
 let fail=false;const sync=store.syncNodes.bind(store);store.syncNodes=(...args)=>{sync(...args);if(fail){fail=false;throw Error('COMMIT_LOST');}};
 r.sync({profile:'p',nodes},nodes.slice(0,45).map(n=>n.key),now);await r.apply();
 const f={r,store,nodes,fail(){fail=true;},time(v){now=v;store.touch(v);},get now(){return now;}};
 f.fill=()=>{
  f.time(BASE+6*H+1);const round='round';
  for(const node of nodes.slice(0,45))for(let i=0;i<360;i++){
   const at=BASE+1+i*60000,id=store.begin(node,'p',round,at);
   store.complete(id,{code:node.key==='n00'&&i%5===0?'API_HTTP_504':'HTTP_204_VERIFIED',phase:'evidence',detectedAt:at,completedAt:at,startedAt:at,ping:20});
  }
  store.confirm(round);
 };
 return f;
}
function chain(t){
 let now=BASE;
 const store=new ChainStore(':memory:');store.start(now);t.after(()=>store.close());
 const fronts=Array.from({length:12},(_,i)=>({key:'f'+i,name:'前置'+i,sourceId:'fs',configVersion:'fv'+i}));
 const backs=Array.from({length:6},(_,i)=>({key:'b'+i,name:'后置'+i,sourceId:'bs',configVersion:'bv'+i}));
 const c=new ChainCampaign(store,{clock:()=>now,settings:{rotationMs:H}});
 c.init({fronts,backs,selected:fronts.map(n=>n.key)});
 const s=c.state();s.unified=true;s.frontQueue=fronts.map(n=>({key:n.key}));s.qualified=fronts.map(n=>({...n,at:now}));
 c.open(s,'steady',fronts.slice(0,9).map(n=>n.key),backs.slice(0,5).map(n=>n.key),now,'fixture');c.save(s);
 const f={c,store,fronts,backs,get now(){return now;},time(v){now=v;store.touch(v);},meta(){return {unified:true,fronts,backs,frontQueue:fronts.map(n=>({key:n.key})),qualified:fronts.map(n=>({...n,at:now}))};}};
 f.fill=()=>{
  const b=c.batch();for(const target of b.targets)for(let i=0;i<60;i++){
   const at=BASE+1+i*(H-2)/59,id=randomUUID(),bad=target.frontKey==='f8'&&i%10===0;
   store.db.prepare('INSERT INTO records(id,node_key,profile,session,round_id,started_at,detected_at,kind,raw_code,latency,admitted,provenance,recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)').run(id,target.key,'chain-sample',store.session,'round',at,at,bad?'timeout':'success',bad?'API_HTTP_504':'HTTP_204_VERIFIED',20,'production',at);
   store.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)').run(id,b.id,'sample');
   store.db.prepare('INSERT INTO record_versions VALUES (?,?,?)').run(id,target.sourceId,target.configVersion);
  }
  f.time(BASE+H);c.updateMetadata(f.meta());
 };
 return f;
}
test('ordinary validates bounds and saving/preview never change membership or history',async t=>{
 const f=await ordinary(t),before=f.r.state().profiles.p;
 for(const capacity of [-1,NaN,Infinity,40.5,'40',null])assert.throws(()=>f.r.configure({capacity}),/INVALID_POOL_CAPACITY/);
 const preview=f.r.capacityPreview(40);assert.equal(preview.waiting,5);assert.equal(preview.ready,false);
 f.r.configure({capacity:40});assert.deepEqual(f.r.state().profiles.p,before);assert.equal(new Rotation(f.store).report().capacity,40);
 assert.equal(await f.r.finishRound({now:f.now}),false);assert.equal(Object.keys(f.r.state().profiles.p.active).length,45);
 assert.deepEqual(f.r.expectedAdmission(f.r.state(),f.now).incoming,[]);
});
test('ordinary growth fills every available vacancy once, preserving active observations',async t=>{
 const f=await ordinary(t),live={profile:'p',multiSource:true,nodes:f.nodes};
 const original=f.r.state().profiles.p.active;
 assert.equal(f.r.capacityPreview(120).target,120);
 f.r.configure({capacity:90});
 for(let round=0;round<2;round++){
  f.time(f.now+60000);f.r.beginRound(f.now);
  for(let i=0;i<2;i++){f.r.sync(live);await f.r.apply();}
  const active=f.r.state().profiles.p.active;
  assert.equal(Object.keys(active).length,55);
  for(const [key,value] of Object.entries(original))assert.deepEqual(active[key],value);
 }
 assert.equal(new Rotation(f.store).report().capacity,90);
});
test('ordinary shrinks at boundary by risk, protects pins, retains IDs, history and survivor observations',async t=>{
 const f=await ordinary(t);f.r.configure({pin:{key:'n00',pinned:true}});f.fill();f.r.configure({capacity:40});
 const before=structuredClone(f.r.state().profiles.p.active),ids=new Map(f.store.db.prepare('SELECT key,first_seen FROM nodes').all().map(n=>[n.key,n.first_seen]));
 const preview=f.r.capacityPreview(40);assert.equal(preview.ready,true);assert.equal(preview.outgoing.length,5);assert.ok(!preview.outgoing.some(n=>n.key==='n00'));
 assert.equal(await f.r.finishRound({now:f.now}),true);
 const after=f.r.state().profiles.p;assert.equal(Object.keys(after.active).length,40);assert.equal(after.queue.length,15);
 for(const [key,value]of Object.entries(after.active)){assert.deepEqual(value,before[key]);assert.equal(f.store.db.prepare('SELECT first_seen FROM nodes WHERE key=?').get(key).first_seen,ids.get(key));}
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM nodes WHERE active=1').get().n,40);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM rotation_history').get().n,5);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,45*360);
 f.r.sync({profile:'p',nodes:f.nodes},[],f.now);assert.equal(Object.keys(f.r.state().profiles.p.active).length,40);
 assert.equal(new Rotation(f.store).report().capacity,40);
 f.r.configure({capacity:45});f.r.beginRound(f.now+60000);f.r.sync({profile:'p',nodes:f.nodes},[],f.now+60000);await f.r.apply();
 assert.equal(Object.keys(f.r.state().profiles.p.active).length,45);
});
test('ordinary shrink acknowledgement failure resumes without duplicate history or re-admission',async t=>{
 const f=await ordinary(t);f.fill();f.r.configure({capacity:40});f.fail();
 await assert.rejects(f.r.finishRound({now:f.now}),/COMMIT_LOST/);
 assert.ok(f.r.state().pending);assert.throws(()=>f.r.configure({capacity:35}),/ROTATION_APPLYING/);
 const resumed=new Rotation(f.store);await resumed.apply();
 assert.equal(resumed.state().pending,null);assert.equal(Object.keys(resumed.state().profiles.p.active).length,40);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM rotation_history').get().n,5);
});
test('ordinary capacity change works with rotation paused and does not override pinned protection',async t=>{
 const f=await ordinary(t);f.r.configure({enabled:false});f.fill();f.r.configure({capacity:40});
 await f.r.finishRound({now:f.now});assert.equal(Object.keys(f.r.state().profiles.p.active).length,40);assert.equal(f.r.state().enabled,false);
});
test('chain shrink waits for evidence, removes worst front, preserves 40 observations and historical dimensions',t=>{
 const f=chain(t),old=f.c.batch();
 f.c.configure({frontCount:8});f.c.advance();assert.equal(f.c.batch().id,old.id);assert.equal(f.c.report().matrixPlan.combinations,40);
 assert.equal(chainCapacity(f.c.state()),45);f.fill();assert.equal(f.c.evaluation().complete,true);
 assert.equal(f.c.capacityPreview(8).outgoing[0].key,'f8');f.c.advance();
 const b=f.c.batch();assert.equal(b.targets.length,40);assert.equal(chainCapacity(f.c.state()),40);assert.equal(b.fronts.includes('f8'),false);
 for(const n of b.targets){const prior=old.targets.find(x=>x.key===n.key);assert.equal(n.observationSince,prior.observationSince);assert.equal(n.observationUntil,prior.observationUntil);assert.ok(n.observationBatches.includes(old.id));}
 assert.equal(f.c.evaluation().complete,true);assert.equal(f.c.evaluation().eligible,40);
 assert.equal(f.c.report({batchId:old.id}).batch.targets.length,45);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,45*60);
 f.c.updateMetadata(f.meta());assert.equal(f.c.batch().targets.length,40);assert.equal(f.c.state().pending,null);
 assert.equal(new ChainCampaign(f.store).report({now:f.now}).matrixPlan.fronts,8);
});
test('chain expansion shares 45 job budget, requires FIFO check, and preserves old observations',async t=>{
 const f=chain(t);f.fill();f.c.configure({frontCount:8});f.c.advance();const old=f.c.batch();
 f.c.configure({frontCount:9});f.c.advance();assert.equal(f.c.state().pending.kind,'grow');assert.equal(f.c.state().pending.needed,1);
 const targets=[],transport={ensure:async()=>{},sample:async n=>{targets.push(n);return {up:true,code:'HTTP_204_VERIFIED',phase:'evidence',startedAt:f.now,detectedAt:f.now,completedAt:f.now,ping:20};},verify:async()=>({verified:true,ip:'192.0.2.1'})};
 const pool=new ChainPool({store:f.store,campaign:f.c,transport,clock:()=>f.now});await pool.runRound();
 assert.equal(targets.length,41);assert.equal(targets.filter(t=>!t.backKey).length,1);assert.equal(f.c.batch().targets.length,45);assert.equal(f.c.state().pending,null);
 for(const n of f.c.batch().targets.filter(n=>old.targets.some(t=>t.key===n.key)))assert.equal(n.observationSince,BASE);
 assert.equal(f.c.evaluation().complete,false);
});
test('chain validation, pending protection and stale campaign saves preserve new target',t=>{
 const f=chain(t),before=f.c.state();
 for(const frontCount of [-1,Infinity,8.1,'8',null])assert.throws(()=>f.c.configure({frontCount}),/INVALID_POOL_CAPACITY/);
 f.c.configure({frontCount:8});f.c.save(before);assert.equal(f.c.state().settings.frontCount,8);
 f.fill();f.c.advance();f.c.configure({frontCount:9});f.c.advance();assert.throws(()=>f.c.configure({frontCount:7}),/CHAIN_TRANSITION_PENDING/);
});
test('retrospective exclusion can undo both scored shrinks and retains the smaller target',async t=>{
 const o=await ordinary(t);o.fill();o.r.configure({capacity:40});await o.r.finishRound({now:o.now});
 assert.ok(ordinaryDecisions(o.store).some(d=>d.kind==='capacity'&&d.outgoing.length===5));
 const rule={id:'undo-capacity',startAt:BASE+100,endAt:BASE+200,undoRequestedAt:o.now,scope:'global',targets:[],createdAt:o.now};
 o.store.meta('manualExclusions',{version:1,revision:1,items:[rule]});await o.r.undoExclusions(()=>{},o.now);
 assert.equal(Object.keys(o.r.state().profiles.p.active).length,45);assert.equal(o.r.state().capacity,40);
 const f=chain(t);f.fill();f.c.configure({frontCount:8});f.c.advance();
 assert.ok(chainDecisions(f.store).some(d=>d.kind==='capacity'&&d.front.outgoing.length===1));
 f.store.meta('manualExclusions',{version:1,revision:1,items:[rule]});f.c.undoExclusions();
 assert.equal(f.c.batch().targets.length,45);assert.equal(f.c.state().capacityFronts,9);assert.equal(f.c.state().settings.frontCount,8);
 f.c.advance();assert.equal(f.c.batch().targets.length,45);
});
test('HTTP capacity preview is read-only, validates input and enforces same-origin control',async t=>{
 const f=await ordinary(t),server=createServer(f.store);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const url='http://127.0.0.1:'+server.address().port,post=(route,data,headers={})=>fetch(url+route,{method:'POST',headers:{'content-type':'application/json','x-rotation-control':'1',...headers},body:JSON.stringify(data)});
 assert.equal((await post('/api/rotation/capacity-preview',{capacity:40})).status,200);assert.equal(f.r.report().capacity,45);
 assert.equal((await post('/api/rotation/capacity-preview',{capacity:121})).status,200);
 assert.equal((await post('/api/rotation/capacity-preview',{capacity:40},{origin:'http://example.com'})).status,403);
 assert.equal((await post('/api/rotation/settings',{capacity:40})).status,200);assert.equal(f.r.report().capacity,40);
 assert.equal(f.r.report().adaptiveConcurrency,true);
 assert.equal((await post('/api/rotation/settings',{capacity:90,adaptiveConcurrency:'false'})).status,400);
 assert.equal(f.r.report().capacity,40);
 assert.equal((await post('/api/rotation/settings',{capacity:120,adaptiveConcurrency:true})).status,200);
 const report=new Rotation(f.store).report();
 assert.ok(report.maxCapacity>120);assert.equal(report.capacity,120);
 assert.equal(report.adaptiveConcurrency,true);assert.equal(report.concurrency.nextLimit,8);
 assert.equal((await post('/api/rotation/settings',{adaptiveConcurrency:false})).status,200);
 assert.equal(f.r.report().adaptiveConcurrency,false);assert.equal(f.r.report().capacity,120);
});
test('chain file-backed settings API owns a single transaction and persists across connections',t=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),'capacity-api-')),file=path.join(dir,'chain.sqlite');t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const store=new ChainStore(file),c=new ChainCampaign(store);
 const fronts=Array.from({length:9},(_,i)=>({key:'f'+i,name:'F'+i,sourceId:'s',configVersion:'v'+i})),backs=Array.from({length:5},(_,i)=>({key:'b'+i,name:'B'+i,sourceId:'b',configVersion:'b'+i}));
 c.init({fronts,backs,selected:fronts.map(n=>n.key)});const s=c.state();c.open(s,'steady',fronts.map(n=>n.key),backs.map(n=>n.key),Date.now(),'fixture');c.save(s);store.close();
 assert.equal(chainCapacityPreview({frontCount:8},file).target,8);
 assert.equal(chainSettings({frontCount:8},file).frontCount,8);
 const reopened=new ChainStore(file);try{assert.equal(reopened.meta('chain').settings.frontCount,8);}finally{reopened.close();}
 assert.equal(chainSettings({rotationHours:12},file).frontCount,8);
});
