import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ordinaryFixture,addSpeeds} from './rules-fixture.mjs';
import {finishQuality,ordinaryReview} from '../quality-ordinary.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainPool} from '../chain-pool.mjs';
import {QualityStore} from '../quality-store.mjs';
import {currentRules} from '../rule-store.mjs';
import {defaultBook,DAY,schema} from '../rule-model.mjs';
import {snapshot} from '../stability-analysis.mjs';
import {ordinaryDecisions} from '../exclusion-decisions.mjs';
import {clearExpiredChoices} from '../quality-chain.mjs';

const NOW=1800000000000;
const run=(f,verify=async()=>true)=>finishQuality(f.rotation,{healthyKeys:f.keys,now:f.now,clock:()=>f.now,verify});
const active=f=>Object.keys(f.rotation.state().profiles.ordinary.active);

test('preview produces an audit only without probes, membership, due date or budget changes',async t=>{
  const f=await ordinaryFixture(t,{now:NOW});let called=0;
  const before=f.rotation.state();
  await run(f,()=>{called++;return true;});
  const audit=f.store.meta('qualityReviews')[0];
  assert.deepEqual(audit.selected,['n0']);assert.equal(called,0);
  assert.equal(f.rotation.state().nextDue,before.nextDue);
  assert.deepEqual(f.rotation.state().profiles,before.profiles);
  assert.deepEqual(f.rotation.state().quality.events,undefined);
  await run(f);assert.equal(f.store.meta('qualityReviews').length,1);
});
test('quality exchange uses same cycle budget, recheck, cooling, withdrawal window and persisted history',async t=>{
  const f=await ordinaryFixture(t,{now:NOW,mode:'auto'});
  let checks=0;
  assert.equal(await run(f,n=>{checks++;return n.key==='n5';}),true);
  const s=f.rotation.state(),p=s.profiles.ordinary;
  assert.equal(checks,1);assert.equal(s.nextDue,NOW+60000);assert.equal(s.roundAdmissions,1);
  assert.equal(s.quality.cooldown.n0,NOW+14*DAY);assert.equal(s.quality.events.length,1);
  assert.ok(p.active.n5&&!p.active.n0);assert.ok(!f.rotation.queue(s,p,NOW+10*DAY).includes('n0'));
  assert.ok(f.store.meta('qualityReviews')[0].checks[0].applied);
  assert.ok(ordinaryDecisions(f.store).find(d=>d.kind==='quality_rotation').windows.some(([a])=>a<=NOW-7*DAY));
  assert.equal(await run(f),false);
});
test('failed replacement, changed policy and pinned rows cannot cause removal',async t=>{
  for(const scenario of ['reject','change','pin','region']){
    const f=await ordinaryFixture(t,{now:NOW,mode:'auto'});
    if(scenario==='pin')f.rotation.configure({pin:{key:'n0',pinned:true}},NOW);
    if(scenario==='region')f.rotation.configure({regionRules:{JP:{enabled:true,limit:5,slots:1,mode:'explore'}}},NOW);
    assert.equal(await run(f,()=>{
      if(scenario==='change')f.store.meta('ruleBook',{...defaultBook(),revision:1});
      return scenario!=='reject';
    }),false);
    assert.deepEqual(active(f),f.keys);
  }
});
test('interrupted quality commit recovers within proof TTL, stale pending operation rolls back',async t=>{
  for(const elapsed of [100,91000]){
    const f=await ordinaryFixture(t,{now:NOW,mode:'auto'});
    const sync=f.store.syncNodes.bind(f.store);
    f.store.syncNodes=()=>{throw Error('INTERRUPT');};
    await assert.rejects(run(f),/INTERRUPT/);
    f.store.syncNodes=sync;
    const restart=new (f.rotation.constructor)(f.store);
    await restart.apply(undefined,()=>NOW+elapsed);
    const s=restart.state();
    assert.equal(s.pending,null);assert.equal(!!s.profiles.ordinary.active.n0,elapsed>90000);
    assert.equal(s.quality.events?.length??0,elapsed>90000?0:1);
  }
});
test('collector recovery invalidates a pending quality probe without archiving a false exit',async t=>{
  const f=await ordinaryFixture(t,{now:NOW,mode:'auto'});
  const sync=f.store.syncNodes.bind(f.store);
  f.store.syncNodes=()=>{throw Error('INTERRUPT');};
  await assert.rejects(run(f),/INTERRUPT/);f.store.syncNodes=sync;
  f.rotation.recover(NOW+1000);await f.rotation.apply(undefined,()=>NOW+1100);
  assert.deepEqual(active(f),f.keys);
  assert.equal(f.store.db.prepare('SELECT count(*) count FROM rotation_history').get().count,0);
  assert.equal(f.store.meta('qualityReviews')[0].checks[0].applied,false);
});
test('rules are shared by ranking, queue filtering and quality guard without altering defaults',async t=>{
  const f=await ordinaryFixture(t,{now:NOW,mode:'auto'}),p=f.book.plans[0];
  p.risk='riskScore + p95';
  p.rules=['tag','protect','blockEntry'].map(action=>({name:action,enabled:true,action,scope:'ordinary',
    tag:action==='tag'?'慢':'',when:action==='tag'?{field:'mean',op:'lt',value:5}:
      action==='protect'?{field:'tag',op:'has',value:'慢'}:{field:'name',op:'contains',value:'6'}}));
  f.store.meta('ruleBook',f.book);
  const report=snapshot(f.store,{now:NOW,window:'6h'}),s=f.rotation.state();
  assert.equal(report.ranked[0].riskScore,30);
  assert.ok(!f.rotation.queue(s,s.profiles.ordinary,NOW).includes('n5'));
  const review=ordinaryReview(f.rotation,s,NOW,currentRules(f.store)).review;
  assert.ok(review.checks[0].ruleFlags.protect);assert.deepEqual(review.selected,[]);
});

async function chainFixture(t){
  const store=new ChainStore(':memory:'),q=new QualityStore(':memory:');
  store.start(NOW-6*DAY);store.qualityDb=q.db;t.after(()=>{store.close();q.close();});
  const nodes=(name,n)=>Array.from({length:n},(_,i)=>({name:name+i,key:name+i,sourceId:name,configVersion:name+'v'+i}));
  const fronts=nodes('f',20),backs=nodes('b',5),book=defaultBook();
  book.plans[0].chain.mode='off';book.plans[0].normal=false;book.plans[0].explore=false;
  store.meta('ruleBook',book);
  const f={now:NOW-5*DAY,book,store},clock=()=>f.now;
  const c=f.c=new ChainCampaign(store,{clock,settings:{frontCount:3,rotationMs:3600000}});
  const metadata=()=>({unified:true,selected:[],fronts,backs,frontQueue:fronts.map(({key})=>({key})),qualified:fronts.map(n=>({...n,at:f.now}))});
  const refresh=()=>{store.touch(f.now);c.updateMetadata(metadata());};
  c.init(metadata());
  const pool=new ChainPool({store,campaign:c,clock,beforeRecheckCommit:refresh,transport:{
    ensure:async()=>{},sample:async()=>({phase:'evidence',code:'HTTP_204_VERIFIED',startedAt:f.now,detectedAt:f.now,completedAt:f.now,ping:20}),
    verify:async n=>{if(f.reject&&!n.backKey)throw Error('NO_PROOF');return {ip:'192.0.2.1'};}
  }});
  f.run=async()=>{f.now+=60000;refresh();const status=await pool.runRound();assert.equal(status.error,null);};
  for(let i=0;i<17;i++)await f.run();
  f.now=NOW-62*60000;
  for(let i=0;i<62;i++)await f.run();
  const batch=c.batch();
  assert.equal(batch.targets.length,15);
  addSpeeds(store,'chain',batch.targets,NOW);
  book.plans[0].chain.mode='auto';book.revision=1;store.meta('ruleBook',book);
  f.batch=batch;return f;
}
test('independent custom chain exchange keeps the built-in quality clock and locked peers intact',async t=>{
  const f=await chainFixture(t),p=f.book.plans[0],first=f.batch.targets[0];
  p.chain.mode='off';
  p.rules=[{name:'轮换',action:'rotate',scope:'chain',enabled:true,id:'r',tag:'',
    when:{field:'tests',op:'ge',value:8},run:{...schema.options,mode:'auto',trigger:'monitor',hours:168,
      sort:'effectiveAvg',direction:'asc',take:3,limit:1,cooldown:6}}];
  f.store.meta('ruleBook',f.book);
  await f.run();
  const s=f.c.state(),b=f.c.batch();
  assert.equal(b.targets.length,f.batch.targets.length);
  assert.equal(s.quality.at,undefined);
  assert.equal(s.quality.cooldown[first.key],f.now+6*3600000);
  assert.ok(!b.targets.some(x=>x.key===first.key));
  assert.ok(f.batch.targets.slice(1).every(x=>b.targets.some(y=>y.key===x.key)));
});
test('independent chain rechecks one FIFO front, keeps all other pairs, applies path cooldown and per-back event',async t=>{
  const f=await chainFixture(t),prior=f.batch.targets[0];
  await f.run();
  const s=f.c.state(),b=f.c.batch();
  assert.equal(b.targets.length,15);
  assert.ok(!b.targets.some(n=>n.key===prior.key));
  assert.ok(f.batch.targets.slice(1).every(t=>b.targets.some(n=>n.key===t.key&&n.observationSince===t.observationSince)));
  assert.equal(s.quality.events.length,1);
  assert.equal(s.quality.events[0].back,prior.backKey);
  assert.equal(s.quality.cooldown[prior.key],f.now+14*DAY);
  assert.equal(f.store.meta('qualityReviews')[0].checks.find(n=>n.key===prior.key).applied,true);
});
test('multiple quality paths are revalidated across successive rounds within independent back caps',async t=>{
  const f=await chainFixture(t);
  const selected=[f.batch.targets[0]];
  for(const row of f.batch.targets){
    if(selected.some(n=>n.backKey===row.backKey||n.frontKey===row.frontKey))continue;
    f.store.qualityDb.prepare('UPDATE samples SET mbps=1 WHERE target=?').run('chain:'+row.key);
    selected.push(row);if(selected.length===4)break;
  }
  for(let i=0;i<7;i++)await f.run();
  const events=f.c.state().quality.events;
  assert.equal(events.length,3);assert.equal(new Set(events.map(e=>e.back)).size,3);
  assert.equal(f.c.batch().targets.length,15);
  assert.equal(f.store.meta('qualityReviews').length,1);
});
test('a changed plan releases stale verification and does not spend a slot',async t=>{
  const f=await chainFixture(t),s=f.c.state(),key=f.batch.targets[0].key;
  s.quality={at:NOW,revision:0,exclusion:0,todo:[{key}]};
  clearExpiredChoices(f.c,s,NOW,currentRules(f.store));
  assert.deepEqual(s.quality.todo,[]);assert.ok(!s.quality.events);
});
test('withdrawal reverses ordinary and exact chain membership, quotas, cooldowns and outcome',async t=>{
  const ordinary=await ordinaryFixture(t,{now:NOW,mode:'auto'});
  await run(ordinary);
  const chain=await chainFixture(t);await chain.run();
  const rule={id:'hold',startAt:NOW-2*DAY,endAt:NOW-DAY,scope:'global',undoRequestedAt:NOW};
  for(const f of [ordinary,chain])f.store.meta('manualExclusions',{revision:1,items:[rule]});
  await ordinary.rotation.undoExclusions(undefined,NOW+60000);
  chain.c.undoExclusions();
  assert.deepEqual(active(ordinary).sort(),ordinary.keys);
  assert.deepEqual(chain.c.batch().targets.map(n=>n.key).sort(),chain.batch.targets.map(n=>n.key).sort());
  for(const f of [ordinary,chain]){
    const state=(f.c??f.rotation).state().quality;
    assert.equal(state.events.length,0);assert.deepEqual(state.cooldown,{});
    assert.ok(!f.store.meta('qualityReviews')[0].checks.some(r=>r.applied));
  }
});
test('no verified replacement keeps the original chain combination and spends no weekly quota',async t=>{
  const f=await chainFixture(t);f.reject=true;await f.run();
  assert.equal(f.c.batch().id,f.batch.id);assert.ok(!f.c.state().quality.events?.length);
  assert.match(f.store.meta('qualityReviews')[0].checks.find(n=>n.key===f.batch.targets[0].key).outcome,/复核失败/);
});
