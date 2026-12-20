import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainPool,fairMapLimit} from '../chain-pool.mjs';
import {buildChainConfig} from '../chain-transport.mjs';
import {chainPlan,finishChainPlan} from '../chain-concurrency.mjs';

function fixture(t,n=18){
 let now=1800000000000;
 const store=new ChainStore(':memory:');store.start(now);t.after(()=>store.close());
 const campaign=new ChainCampaign(store,{clock:()=>now,settings:{frontCount:n,preferences:{enabled:false}}});
 const nodes=(type,count)=>Array.from({length:count},(_,i)=>({key:type+i,name:type+i,sourceId:type,configVersion:'v1',config:{type:'http',server:'127.0.0.1',port:1234}}));
 const fronts=nodes('f',24),backs=nodes('b',5);
 const metadata={unified:true,selected:[],fronts,backs,frontQueue:fronts.map(({key})=>({key})),qualified:fronts.map(({key,configVersion})=>({key,configVersion,at:now}))};
 campaign.init(metadata);
 const state=campaign.state();state.repair=null;
 const batch=campaign.open(state,'steady',fronts.slice(0,n).map(f=>f.key),backs.map(b=>b.key),now,'fixture');
 campaign.save(state);
 const transport={ensure:async()=>{},sample:async()=>{await setImmediate();return {code:'HTTP_204_VERIFIED',phase:'evidence',startedAt:now,detectedAt:now,completedAt:now,ping:1};},verify:async()=>({ip:'192.0.2.1'})};
 const pool=new ChainPool({store,campaign,transport,clock:()=>now});
 return {store,campaign,batch,pool,transport,metadata,tick(){now+=60000;store.touch(now);}};
}

test('fixed budget follows admitted count, enforces single-flight fronts and balances backs',async t=>{
 const {batch}=fixture(t,24);
 for(const [n,expected] of [[2,2],[8,6],[9,6],[10,8],[12,8],[13,12],[18,12],[24,12]]){
  const items=batch.targets.slice(0,n*5),active=new Set(),backs=new Map();
  const {limit}=chainPlan({}, {...batch,fronts:batch.fronts.slice(0,n),targets:items});
  assert.equal(limit,expected);
  let peak=0,started=0;
  const out=await fairMapLimit(items,async v=>{
   assert(!active.has(v.frontKey));active.add(v.frontKey);
   peak=Math.max(peak,active.size);backs.set(v.backKey,1+(backs.get(v.backKey)??0));
   // The initial wave has all five backs available. Later waves may only
   // have one remaining partner for a particular front.
   if(++started===limit){
    assert.equal(backs.size,Math.min(5,limit));
    assert(Math.max(...backs.values())<=Math.ceil(limit/5));
   }
   await setImmediate();active.delete(v.frontKey);backs.set(v.backKey,backs.get(v.backKey)-1);return v.key;
  },{limit});
  assert.equal(peak,limit);assert.deepEqual(out,items.map(v=>v.key));
 }
});

test('adaptive chain settings are opt-in, persist separately and reset after interrupted rounds',t=>{
 const {campaign,batch,store}=fixture(t);
 assert.equal(campaign.report().concurrency.adaptive,false);
 assert.throws(()=>campaign.configure({adaptiveConcurrency:1}),/INVALID_CHAIN_SETTINGS/);
 campaign.configure({adaptiveConcurrency:true});
 const settings=new ChainCampaign(store).state().settings;
 let last;
 function step(durationMs,errors=0){
  const plan=chainPlan(settings,batch,last,'a',1000);
  last={purpose:'sample',session:'a',batchId:batch.id,completedAt:1000,targets:90,durationMs,collectionErrors:errors};
  last.concurrency=finishChainPlan(plan,last,18);return last.concurrency.nextTier;
 }
 assert.deepEqual([45000,45000,60000].map(n=>step(n)),[12,16,16]);
 assert.equal(chainPlan(settings,batch,last,'b',1000).limit,12);
 assert.equal(chainPlan(settings,batch,last,'a',92000).limit,12);
 assert.deepEqual([1,1,1,25001,1,1,1,1,25000].map(n=>step(n)),[16,16,16,16,16,16,16,16,12]);
 step(45000);step(45000);assert.equal(step(65000,1),12);
 step(45000);step(45000);campaign.configure({adaptiveConcurrency:false});
 assert.equal(chainPlan(campaign.state().settings,batch,last,'a',1000).limit,12);
 campaign.configure({adaptiveConcurrency:true});
 assert.equal(chainPlan(campaign.state().settings,batch,last,'a',1000).limit,12);
});

test('growing 9×5 to 18×5 retains observation and consumes one verified FIFO front per round',async t=>{
 const f=fixture(t,9);
 f.campaign.configure({frontCount:18});f.campaign.advance();
 f.campaign.configure({adaptiveConcurrency:true});
 const candidates=f.campaign.candidateFronts.bind(f.campaign);
 let scans=0;
 f.campaign.candidateFronts=(...args)=>{scans++;return candidates(...args);};
 for(let n=9;n<18;n++){
  scans=0;
  f.tick();const r=await f.pool.runRound();
  assert(scans<=2,'one eligibility check and at most one refresh of the remaining FIFO');
  assert.equal(r.targets,n*5+1);assert.equal(r.valid,r.targets);assert.equal(r.exitChecks,4);
  assert.equal(r.peakConcurrency,n<=9?6:n<=12?8:12);
  assert.equal(f.campaign.batch().fronts.length,n+1);
 }
 const b=f.campaign.batch();
 assert.equal(b.targets.length,90);assert.equal(f.campaign.state().pending,null);
 assert.equal(b.targets[0].observationSince,f.batch.targets[0].observationSince);
 assert.equal(f.campaign.report().matrixPlan.effective,true);
 assert.equal(f.store.db.prepare("SELECT count(*) n FROM chain_observations WHERE purpose='recheck'").get().n,9);
});

test('deferred paths cannot reuse a verified exit from before their latest admission',async t=>{
 const {batch,store,campaign,pool}=fixture(t,4);
 const insert=store.db.prepare('INSERT INTO chain_exits VALUES (?,?,?,?,?)');
 for(const v of batch.targets){
  const proof={key:v.key,version:v.configVersion,verified:true,at:v.observationSince-1000,ip:'192.0.2.2'};
  insert.run(v.key,v.key,proof.version,proof.at,JSON.stringify(proof));
 }
 assert.equal(campaign.latestExits().length,0);
 const round=await pool.runRound();
 assert.equal(round.valid,20);
 assert.equal(round.exitDeferred,17);
 const exits=campaign.latestExits({targets:batch.targets});
 assert.equal(exits.length,3);
 assert(exits.every(e=>e.ip==='192.0.2.1'));
 assert.equal(new Set(exits.map(e=>batch.targets.find(v=>v.key===e.key).frontKey)).size,3);
});

test('120 paths use distinct listeners and deferred exit proofs drain without skipping probes',async t=>{
 const f=fixture(t,24),{fronts,backs}=f.metadata;
 const sources={data:{dns:{}},front:k=>fronts.find(n=>n.key===k),back:k=>backs.find(n=>n.key===k)};
 let port=21000;
 const config=await buildChainConfig(f.batch.targets,sources,{allocate:async()=>port++});
 assert.equal(config.ports.size,120);assert.equal(config.config.listeners.length,120);
 await assert.rejects(buildChainConfig([...f.batch.targets,f.batch.targets[0]],sources),/CHAIN_CAPACITY/);
 const verified=new Set();
 f.transport.verify=async t=>{assert(!verified.has(t.key));verified.add(t.key);return {ip:'192.0.2.1'};};
 for(let n=0;n<40;n++){
  f.tick();const r=await f.pool.runRound();
  assert.equal(r.valid,120);assert.equal(r.exitChecks,3);assert.equal(r.exitDeferred,117-n*3);
  assert.equal(r.exitErrors,0);
 }
 assert.equal(verified.size,120);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM records WHERE admitted=1').get().n,4800);
});
