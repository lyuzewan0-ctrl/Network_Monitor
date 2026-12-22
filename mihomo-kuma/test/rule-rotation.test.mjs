import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ordinaryFixture,addSpeeds} from './rules-fixture.mjs';
import {finishQuality,ordinaryReview} from '../quality-ordinary.mjs';
import {focusQuota,forecastFocus} from '../chain-focus.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainPool} from '../chain-pool.mjs';
import {QualityStore} from '../quality-store.mjs';
import {currentRules} from '../rule-store.mjs';
import {defaultBook,DAY,schema} from '../rule-model.mjs';
import {snapshot} from '../stability-analysis.mjs';
import {ordinaryDecisions} from '../exclusion-decisions.mjs';
import {ruleReport} from '../rule-reports.mjs';
import {chainReview,clearExpiredChoices} from '../quality-chain.mjs';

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
test('quality exchange keeps FIFO and regular clock, rechecks and records evidence without extra cooling',async t=>{
  const f=await ordinaryFixture(t,{now:NOW,mode:'auto'});
  let checks=0;
  assert.equal(await run(f,n=>{checks++;return n.key==='n5';}),true);
  const s=f.rotation.state(),p=s.profiles.ordinary;
  assert.equal(checks,1);assert.equal(s.nextDue,NOW+60000);assert.equal(s.roundAdmissions,1);
  assert.deepEqual(s.quality.cooldown,{});assert.equal(s.quality.events.length,1);
  assert.ok(p.active.n5&&!p.active.n0);assert.equal(f.rotation.queue({...s,roundExitedKeys:[]},p,NOW+DAY).at(-1),'n0');
  assert.ok(f.store.meta('qualityReviews')[0].checks[0].applied);
  assert.ok(ordinaryDecisions(f.store).find(d=>d.kind==='quality_rotation').windows.some(([a])=>a<=NOW-7*DAY));
  assert.equal(await run(f),false);
});
test('quality quota ignores the regular batch limit and keeps the FIFO exchange atomic',async t=>{
  const f=await ordinaryFixture(t,{now:NOW,mode:'auto'}),p=f.book.plans[0];
  p.batch=1;p.ordinary.percent=50;
  f.store.meta('ruleBook',f.book);
  const s=f.rotation.state();
  s.quality={events:[{key:'n5',at:NOW-1}],cooldown:{n5:NOW+DAY}};
  f.rotation.save(s);
  const view=ruleReport(f.store,null,{pool:'ordinary',book:f.book,builtin:true},NOW);
  assert.equal(view.count,3);assert.deepEqual(view.selected,['n0','n1','n2']);
  const verified=[];
  assert.equal(await run(f,n=>{verified.push(n.key);return true;}),true);
  assert.deepEqual(verified,['n5','n6','n7']);
  assert.deepEqual(active(f),['n3','n4','n5','n6','n7']);
  assert.equal(f.rotation.state().nextDue,NOW+60000);
  const decision=ordinaryDecisions(f.store).find(d=>d.kind==='quality_rotation');
  assert.equal(decision.data.outgoing[0].bottomRank,1);
  assert.equal(decision.data.outgoing[0].downloadScore,view.checks[0].score);
});
test('with one FIFO substitute, a region exploration slot never displaces the lowest quality',async t=>{
  const f=await ordinaryFixture(t,{now:NOW,mode:'auto'}),s=f.rotation.state(),p=s.profiles.ordinary;
  f.book.plans[0].ordinary.percent=40;f.store.meta('ruleBook',f.book);
  p.nodes.n1.region='HK';p.queue=['n5'];
  s.regionRules={HK:{enabled:true,mode:'explore',limit:1,slots:1}};
  const {review}=ordinaryReview(f.rotation,s,NOW,currentRules(f.store));
  assert.deepEqual(review.selected,['n0']);
});
test('active formula is consistent across selected-window dashboard, forecast, custom actions and replay',async t=>{
  const f=await ordinaryFixture(t,{now:NOW}),p=f.book.plans[0];
  p.ordinary.formula='100 - p20 + downsideCV';
  p.rules=[{name:'quality',enabled:true,action:'tag',scope:'ordinary',tag:'Q',when:{field:'downloadScore',op:'gt',value:95}}];
  f.store.meta('ruleBook',f.book);
  const rules=currentRules(f.store),config={...f.q.settings().config,zeroFailures:false};
  const node={...f.nodes[0],kind:'ordinary',id:'ordinary:n0'};
  const dashboard=f.q.ranking([node],7,NOW,config,rules.quality).find(r=>!r.archived);
  const history=f.q.history(node.id,node.configVersion,7,NOW,config,node,rules.quality);
  const forecast=ruleReport(f.store,null,{book:f.book,pool:'ordinary',builtin:true},NOW);
  const row=forecast.checks.find(r=>r.key===node.key);
  assert.deepEqual(row.ruleTags,['Q']);assert.equal(row.score,dashboard.downloadScore);
  assert.equal(history.summary.downloadScore,row.score);assert.deepEqual(forecast.selected,['n1']);
  await run(f);p.ordinary.formula='p20';
  const replay=ruleReport(f.store,null,{pool:'ordinary',book:f.book,at:NOW});
  assert.equal(replay.checks[0].draft.score,row.p20);assert.equal(replay.checks[0].score,row.score);
  assert.deepEqual(replay.selected,forecast.selected);
});
test('failed replacement, changed policy and pinned rows cannot cause removal',async t=>{
  for(const scenario of ['reject','change','pin','region']){
    const f=await ordinaryFixture(t,{now:NOW,mode:'auto'});
    if(scenario==='pin')f.rotation.configure({pin:{key:'n0',pinned:true}},NOW);
    if(scenario==='region')f.rotation.configure({regionRules:{JP:{enabled:true,limit:5,slots:1,mode:'explore'}}},NOW);
    const applied=await run(f,()=>{
      if(scenario==='change')f.store.meta('ruleBook',{...defaultBook(),revision:1});
      return scenario!=='reject';
    });
    assert.equal(applied,scenario==='pin');
    if(applied)assert.deepEqual(active(f),['n0','n2','n3','n4','n5']);
    else assert.deepEqual(active(f),f.keys);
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
  assert.ok(review.checks[0].ruleFlags.protect);assert.deepEqual(review.selected,['n1']);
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
test('regular quotas round independently using each back target, ignoring unused pool budget and the old shared counter',()=>{
  const s={backs:[],settings:{preferences:{budget:90}},focus:{next:{},normal:{used:3,until:NOW+DAY},
    plan:[12,12,12,12,18].map((count,i)=>({key:'b'+i,count}))}};
  const p=defaultBook().plans[0],result=focusQuota(s,p,NOW);
  assert.equal(result.quota,5);
  assert.deepEqual(result.groups.map(g=>g.remaining),[1,1,1,1,1]);
  s.focus.plan=[49,50,21].map((count,i)=>({key:'b'+i,count}));
  assert.deepEqual(focusQuota(s,p,NOW).groups.map(g=>g.quota),[1,2,1]);
});
test('each back rotates its own worst path, successful rechecks alone spend its seats, with separate deadlines after restart',async t=>{
  const f=await chainFixture(t),p=f.book.plans[0],s=f.c.state();
  p.normal=true;p.chain.mode='off';f.store.meta('ruleBook',f.book);
  const rules=currentRules(f.store),report=f.c.evaluation(f.batch,NOW);
  const worst=s.focus.plan.map(g=>report.targets.filter(n=>n.backKey===g.key).at(-1));
  const expected=forecastFocus(f.c,s,f.batch,NOW,rules,report);
  assert.equal(expected.quota,5);
  assert.deepEqual(expected.out.sort(),worst.map(n=>n.name).sort());
  f.reject=true;await f.run();assert.equal(f.c.batch().id,f.batch.id);
  assert.equal(focusQuota(f.c.state(),p,f.now).used,0);
  f.reject=false;await f.run();
  const restarted=new ChainCampaign(f.store,{clock:()=>f.now});
  const quota=restarted.report().focus.normal;
  assert.equal(quota.used,1);assert.equal(quota.remaining,4);
  const first=quota.groups.find(g=>g.used);
  assert.equal(first.remaining,0);
  for(let i=0;i<6;i++)await f.run();
  const current=f.c.batch(),done=restarted.report().focus.normal;
  assert.equal(done.used,5);assert.equal(done.remaining,0);
  assert.equal(new Set(done.groups.map(g=>g.next)).size,5);
  assert.equal(focusQuota(restarted.state(),p,first.next).remaining,1);
  assert.equal(current.targets.length,15);
  for(const n of worst){
    assert.ok(!current.targets.some(t=>t.key===n.key));
    assert.equal(current.targets.filter(t=>t.backKey===n.backKey).length,3);
  }
});
test('multiple seats in a single due group are verified separately and cannot borrow from other groups',async t=>{
  const f=await chainFixture(t),p=f.book.plans[0],s=f.c.state(),key=s.focus.plan[0].key;
  p.normal=true;p.chain.mode='off';p.chainNormalPercent=50;p.batch=1;
  f.store.meta('ruleBook',f.book);
  for(const g of s.focus.plan)if(g.key!==key)s.focus.next[g.key]=NOW+DAY;
  f.c.save(s);
  for(let i=0;i<5;i++)await f.run();
  const r=f.c.report(),events=r.logs.filter(e=>e.normal&&e.kind==='rotation');
  assert.deepEqual(r.focus.normal.groups.map(g=>g.used),[2,0,0,0,0]);
  assert.equal(events.length,2);
  assert.ok(events.every(e=>e.backKey===key&&e.normal.key===key&&e.normal.quota===2));
  assert.equal(r.batch.targets.filter(n=>!f.batch.targets.some(t=>t.key===n.key)).length,2);
});
test('chain quota uses configured capacity even when not all slots are assigned',async t=>{
  const f=await chainFixture(t),s=f.c.state();
  s.settings.preferences.budget=50;
  const review=chainReview(f.c,s,f.batch,NOW,currentRules(f.store));
  assert.equal(review.capacity,50);assert.equal(review.count,3);
  assert.equal(review.selected.length,3);
});
test('balanced matrix exposes scores and ranks without breaking the cross product',async t=>{
  const f=await chainFixture(t);
  const b={...f.batch,focus:false},s=f.c.state();
  const review=chainReview(f.c,s,b,NOW,currentRules(f.store),f.c.evaluation(f.batch,NOW));
  assert.deepEqual(review.selected,[]);assert.match(review.hold,/矩阵/);
  assert.equal(review.checks.filter(n=>n.bottomRank).length,b.targets.length);
  assert.deepEqual(f.c.batch(),f.batch);
});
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
test('independent chain rechecks one FIFO front, keeps all other pairs, preserves regular clock and records quality evidence',async t=>{
  const f=await chainFixture(t),prior=f.batch.targets[0],next=f.c.state().focus.next[prior.backKey];
  await f.run();
  const s=f.c.state(),b=f.c.batch();
  assert.equal(b.targets.length,15);
  assert.ok(!b.targets.some(n=>n.key===prior.key));
  assert.ok(f.batch.targets.slice(1).every(t=>b.targets.some(n=>n.key===t.key&&n.observationSince===t.observationSince)));
  assert.equal(s.quality.events.length,1);
  assert.equal(s.quality.events[0].back,prior.backKey);
  assert.deepEqual(s.quality.cooldown,{});
  assert.equal(s.focus.next[prior.backKey],next);
  assert.equal(f.store.meta('qualityReviews')[0].checks.find(n=>n.key===prior.key).applied,true);
});
test('several bottom paths on one back get different replacement fronts, revalidated across rounds',async t=>{
  const f=await chainFixture(t),back=f.batch.targets[0].backKey;
  f.book.plans[0].chain.percent=20;f.store.meta('ruleBook',f.book);
  for(const n of f.batch.targets.filter(n=>n.backKey===back))
    f.store.qualityDb.prepare('UPDATE samples SET mbps=1 WHERE target=?').run('chain:'+n.key);
  for(let i=0;i<5;i++)await f.run();
  const events=f.c.state().quality.events;
  assert.equal(events.length,3);assert.ok(events.every(e=>e.back===back));
  assert.equal(f.c.batch().targets.length,15);
  const reviews=f.store.meta('qualityReviews');
  assert.equal(reviews.length,1);
  assert.equal(new Set(reviews[0].checks.filter(n=>n.applied).map(n=>n.replacement)).size,3);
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
test('no verified replacement keeps the original chain combination and records no exchange',async t=>{
  const f=await chainFixture(t);f.reject=true;await f.run();
  assert.equal(f.c.batch().id,f.batch.id);assert.ok(!f.c.state().quality.events?.length);
  assert.match(f.store.meta('qualityReviews')[0].checks.find(n=>n.key===f.batch.targets[0].key).outcome,/复核失败/);
});
