import {defaultBook} from '../rule-model.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation,CAPACITY} from '../rotation.mjs';
import {WINDOWS,snapshot,evictionOrder} from '../stability-analysis.mjs';
import {OWNER,inventory,fail,TEST_URL} from '../core.mjs';
import {round} from '../service.mjs';
import {createServer} from '../stability-server.mjs';

const epoch=1800000000000;
const makeNodes=(count,profile='p')=>Array.from({length:count},(_,i)=>({key:profile+'-'+String(i).padStart(2,'0'),name:'节点 '+i,region:i%2?'HK':'OTHER',type:'Vless',id:'runtime-'+i}));
function failCommit(f){const sync=f.store.syncNodes.bind(f.store);f.store.syncNodes=(...args)=>{f.store.syncNodes=sync;sync(...args);throw Error('SQLITE_COMMIT_FAILED');};}
async function setup(t,count=52,file=':memory:'){
  let time=epoch;
  t.mock.method(Date,'now',()=>time);
  const store=new StabilityStore(file);store.start(time);
  const r=new Rotation(store);r.recover(time);
  // Legacy behavior regressions explicitly disable the new optional caps.
  r.configure({regionRules:{}});
  const nodes=makeNodes(count),live={profile:'p',nodes};
  const initial=nodes.slice(0,CAPACITY).map(n=>n.key);
  r.sync(live,initial,time);await r.apply();
  const f={store,r,nodes,live,at:()=>time,set:value=>{time=value;f.store.touch(time);},initial};
  t.after(()=>{try{f.store.close();}catch{}});
  return f;
}
function data(f,key,count=30,{failures=0,until=f.at()-1,start,latency=100,kind}={}){
  const node=f.nodes.find(n=>n.key===key)??{key,id:'runtime'};
  const roundId='batch-'+key+'-'+until+'-'+start;
  f.store.transaction(()=>{
  for(let i=0;i<count;i++){
    const at=start===undefined?until-(count-1-i)*60000:start+i*60000;
    const code=kind??(i<failures?'API_HTTP_504':'HTTP_204_VERIFIED');
    const id=f.store.begin(node,'p',roundId,at-1);
    f.store.complete(id,{code,phase:code==='HTTP_204_VERIFIED'?'evidence':'delay',detectedAt:at,completedAt:at,startedAt:at-1,ping:latency});
  }
  });
  f.store.confirm(roundId);
}
function mature(f){f.set(epoch+WINDOWS['24h']+1000);for(const key of f.initial)data(f,key,1440,{failures:key.endsWith('00')?30:0});}
const activeKeys=r=>Object.keys(r.state().profiles.p.active);
// These tests insert complete historical batches, omitting intermediate rounds.
// Start a synthetic round budget without inventing a collector outage in that history.
const finish=f=>{const s=f.r.state();if(s.lastRoundAt!==f.at()){s.roundAdmissions=0;s.roundExitedKeys=[];f.r.save(s);}return f.r.finishRound({now:f.at(),healthyKeys:activeKeys(f.r)});};

test('all real regions enter FIFO; groups, builtins and plan info excluded; seeds retained at cap',async t=>{
  const proxies={};for(const [i,[name,type,all]] of [['香港','Vless'],['南极','Socks5'],['套餐到期','Vless'],['DIRECT','Direct'],['REJECT','Reject'],['组','Selector',['香港']],['URL','URLTest',[]]].entries())proxies[i]={name,type,all,id:String(i)};
  assert.deepEqual(inventory({proxies}).map(n=>n.name),['香港','南极']);
  const f=await setup(t,70);assert.deepEqual(activeKeys(f.r),f.initial);
  assert.equal(f.r.report().queue.length,25);assert.equal(f.store.db.prepare('SELECT count(*) n FROM nodes WHERE active=1').get().n,45);
  f.r.sync({...f.live,nodes:[...f.nodes,...f.nodes]},f.initial);assert.equal(f.r.report().queue.length,25);assert.equal(f.r.selected({...f.live,nodes:[...f.nodes,...f.nodes]}).length,45);
});

test('eviction uses weighted risk with existing sample/P95/stable-key tie order',()=>{
  const base={riskScore:1,samples:30,p95:100,insufficient:false};
  assert.deepEqual(evictionOrder([{...base,key:'b'},{...base,key:'a'},{...base,key:'fast',p95:50},{...base,key:'more',samples:31},{...base,key:'worst',riskScore:900},{...base,key:'short',riskScore:999,insufficient:true}]).map(n=>n.key),['worst','more','fast','a','b']);
});

test('retained initial nodes keep the same historical weighted score when rotation is enabled',async t=>{
  const f=await setup(t);data(f,'p-00',35,{failures:4,until:epoch-1});f.set(epoch+60000);
  for(const mode of ['weighted','failure','timeout']){
    const report=snapshot(f.store,{now:f.at(),window:'6h',mode});
    assert.equal(report.insufficient.find(n=>n.key==='p-00').samples,35);
  }
  const score=f.r.report().active.find(n=>n.key==='p-00');
  assert.equal(score.samples,35);assert.equal(score.reason,'observation');
  assert.equal(score.riskScore,snapshot(f.store,{now:f.at(),window:'24h'}).insufficient.find(n=>n.key==='p-00').riskScore);
  assert.equal(f.r.state().nextDue,epoch+WINDOWS['24h']);
});

test('ranking and rotation have identical samples, weighted scores and P95 for every matching window',async t=>{
  const f=await setup(t);
  data(f,'p-00',35,{failures:8,until:epoch-7*3600000});
  data(f,'p-00',35,{failures:4,until:epoch-1});
  data(f,'p-01',35,{failures:10,until:epoch-1});
  const s=f.r.state();s.profiles.p.active['p-01'].preserveHistory=false;f.r.save(s);
  f.set(epoch+60000);data(f,'p-01',1);
  for(const window of Object.keys(WINDOWS)){
    f.r.configure({period:window,window});
    const rotation=f.r.report().active;
    const report=snapshot(f.store,{now:f.at(),window,mode:'weighted',strict:true});
    const displayed=[...report.ranked,...report.unstable,...report.insufficient];
    for(const actual of rotation){
      const expected=displayed.find(n=>n.key===actual.key);
      for(const field of ['samples','riskScore','failureRate','consecutivePenalty','longestFailure','p95'])
        assert.equal(actual[field],expected[field],`${window} ${actual.key} ${field}`);
    }
    assert.equal(rotation.find(n=>n.key==='p-01').samples,1);
    assert.equal(rotation.find(n=>n.key==='p-01').insufficient,true);
  }
});

test('initial-rollout migration restores only retained history without changing schedule or admitting reentries',async t=>{
  const f=await setup(t);data(f,'p-00',35,{until:epoch-1});data(f,'p-01',35,{until:epoch-1});
  const before=f.r.state();delete before.historyRankingVersion;
  for(const n of Object.values(before.profiles.p.active))delete n.preserveHistory;
  f.r.save(before);f.r.archive('earlier-exit',[{key:'p-01',samples:35}],epoch-1000);
  const migrated=new Rotation(f.store),after=migrated.state();
  assert.equal(after.profiles.p.active['p-00'].preserveHistory,true);
  assert.ok(!after.profiles.p.active['p-01'].preserveHistory);
  assert.equal(after.nextDue,before.nextDue);assert.deepEqual(after.profiles.p.queue,before.profiles.p.queue);
  for(const key of f.initial){assert.equal(after.profiles.p.active[key].enteredAt,before.profiles.p.active[key].enteredAt);assert.equal(after.profiles.p.active[key].observeUntil,before.profiles.p.active[key].observeUntil);}
  const report=snapshot(f.store,{now:f.at(),window:'6h'});
  assert.equal(report.insufficient.find(n=>n.key==='p-00').samples,35);
  assert.equal(report.insufficient.find(n=>n.key==='p-01').samples,0);
  assert.deepEqual(new Rotation(f.store).state(),after);
});

test('strict filters, website modes and region never alter eviction; old queue head wins',async t=>{
  const f=await setup(t);mature(f);
  const strict=snapshot(f.store,{now:f.at(),strict:true,region:'all',mode:'timeout',window:'24h'});
  assert.ok(strict.unstable.some(n=>n.key==='p-00'));
  const before=f.r.state().profiles.p.queue.slice();
  for(const region of ['all','HK','OTHER'])snapshot(f.store,{now:f.at(),strict:true,region,mode:'failure'});
  assert.equal(await finish(f),true);
  const state=f.r.state();const log=f.r.report().logs.find(l=>l.kind==='rotation');
  assert.deepEqual(log.data.outgoing.map(n=>n.key),['p-00']);
  assert.deepEqual(log.data.incoming.map(n=>n.key),before.slice(0,1));
  assert.deepEqual(state.profiles.p.queue,[...before.slice(1),'p-00']);
  assert.equal(activeKeys(f.r).length,45);assert.equal(await finish(f),false);
  assert.equal(f.store.db.prepare("SELECT active FROM nodes WHERE key='p-00'").get().active,0);
  assert.equal(f.store.db.prepare("SELECT count(DISTINCT node_key) n FROM events WHERE kind='paused'").get().n,1);
});

test('short history protects mature nodes from ordinary rotation as well as recommendations',async t=>{
  const f=await setup(t);f.set(epoch+WINDOWS['24h']+1000);for(const key of f.initial)data(f,key,30);
  const report=snapshot(f.store,{now:f.at(),window:'24h'});
  assert.equal(report.ranked.length,0);
  assert.equal(report.insufficient.length,45);
  const observed=report.insufficient.find(n=>n.key==='p-00');
  assert.equal(observed.insufficient,false);
  assert.equal(observed.rankingEligible,false);
  const score=f.r.scores(f.r.state(),f.at()).find(n=>n.key==='p-00');
  assert.equal(score.eligible,false);
  assert.equal(score.reason,'history_span');
  assert.equal(score.riskScore,observed.riskScore);
  assert.equal(evictionOrder(f.r.scores(f.r.state(),f.at()))[0].key,'p-00');
  assert.equal(await finish(f),false);
  assert.ok(activeKeys(f.r).includes('p-00'));
});

test('an eight-hour collection outage defers overdue rotation until full-window coverage returns',async t=>{
  const f=await setup(t);mature(f);const due=f.r.state().nextDue;
  f.r.collectionError();f.set(f.at()+8*3600000);data(f,'p-00',30);
  const deficient=f.r.scores(f.r.state(),f.at()).find(n=>n.key==='p-00');
  assert.equal(deficient.freshSamples,30);assert.equal(deficient.reason,'window_coverage');
  assert.equal(await finish(f),false);assert.equal(f.r.state().nextDue,due);
  f.set(f.at()+WINDOWS['24h']*.9+60000);data(f,'p-00',1297);
  assert.equal(f.r.scores(f.r.state(),f.at()).find(n=>n.key==='p-00').eligible,true);
  assert.equal(await finish(f),true);
  const log=f.r.report().logs.find(l=>l.kind==='rotation');
  assert.deepEqual(log.data.outgoing.map(n=>n.key),['p-00']);
  assert.equal(log.data.rankingPolicy.version,'full-window-90-v2');
  assert.equal(f.r.state().nextDue,f.at()+WINDOWS['24h']);
  assert.equal(await finish(f),false);
});

test('legacy evaluation window follows period without changing schedule; mismatched updates reject atomically',async t=>{
  const f=await setup(t),old=f.r.state();old.window='6h';f.store.meta('rotation',old);
  f.r=new Rotation(f.store);const normalized=f.r.state();
  assert.equal(normalized.window,'24h');assert.equal(normalized.nextDue,old.nextDue);
  assert.deepEqual(normalized.profiles,old.profiles);
  assert.throws(()=>f.r.configure({enabled:false,window:'6h'}),/INVALID_ROTATION_SETTINGS/);
  assert.equal(f.r.state().enabled,true);
  f.r.configure({period:'6h'});assert.equal(f.r.state().window,'6h');
});

test('a slow roster apply gives entrants a full period and lets them compete at the very next cycle',async t=>{
  const f=await setup(t);mature(f);const decision=f.at(),incoming=f.r.state().profiles.p.queue.slice(0,1);
  const apply=f.r.apply.bind(f.r);
  f.r.apply=()=>apply(()=>{f.set(f.at()+60000);});
  assert.equal(await finish(f),true);const applied=f.at(),due=applied+WINDOWS['24h'];
  assert.equal(f.r.state().nextDue,due);
  for(const key of incoming){const n=f.r.state().profiles.p.active[key];assert.equal(n.enteredAt,applied);assert.equal(n.observeUntil,due);}
  // At the OLD deadline, old eligible nodes must not consume the new cycle.
  f.set(decision+WINDOWS['24h']);for(const key of activeKeys(f.r))data(f,key,1440,{failures:incoming.includes(key)?30:0});
  assert.equal(await finish(f),false);assert.ok(incoming.every(k=>f.r.scores(f.r.state(),f.at()).find(n=>n.key===k).reason==='observation'));
  f.set(due-1);assert.equal(await finish(f),false);
  f.set(due);for(const key of activeKeys(f.r))data(f,key,1,{failures:incoming.includes(key)?1:0});
  assert.ok(incoming.every(k=>f.r.scores(f.r.state(),f.at()).find(n=>n.key===k).eligible));
  assert.equal(await finish(f),true);
  const log=f.r.report().logs.find(l=>l.kind==='rotation');assert.deepEqual(log.data.outgoing.map(n=>n.key),incoming);
  assert.equal(Object.keys(f.r.state().profiles.p.active).length,45);assert.equal(log.data.incoming.length,1);
});

test('interrupted apply anchors the next cycle at recovery completion, once only',async t=>{
  const f=await setup(t);mature(f);failCommit(f);await assert.rejects(finish(f),/SQLITE_COMMIT_FAILED/);
  const pending=f.r.state().pending,queue=f.r.state().profiles.p.queue;
  f.set(f.at()+10*60000);f.r=new Rotation(f.store);f.r.recover();await f.r.apply();
  const due=f.at()+WINDOWS['24h'];assert.equal(f.r.state().nextDue,due);
  assert.equal(f.r.state().profiles.p.active['p-45'].observeUntil,due);assert.deepEqual(f.r.state().profiles.p.queue,queue);
  f.set(f.at()+5000);await f.r.apply();assert.equal(f.r.state().nextDue,due);
  const log=f.r.report().logs.find(l=>l.id===pending.id);assert.equal(log.data.appliedAt,due-WINDOWS['24h']);
});

test('a vacancy fill does not restart the global period; pending settings retain their chosen period',async t=>{
  const f=await setup(t);const due=f.r.state().nextDue;f.set(epoch+60000);
  f.r.sync({...f.live,nodes:f.nodes.slice(1)});await f.r.apply();assert.equal(f.r.state().nextDue,due);
  f.set(epoch+2*WINDOWS['24h']);for(const key of activeKeys(f.r))data(f,key,1440);
  const apply=f.r.apply.bind(f.r);let configured=false;
  f.r.apply=()=>apply(()=>{if(!configured){configured=true;f.r.configure({period:'6h',window:'6h',enabled:false});f.set(f.at()+60000);}});
  assert.equal(await finish(f),true);const s=f.r.state();assert.equal(s.enabled,false);assert.equal(s.period,'6h');assert.equal(s.window,'6h');assert.equal(s.nextDue,f.at()+WINDOWS['6h']);
});

test('legacy early deadline migrates once without changing nodes, history or user-rescheduled deadlines',async t=>{
  const f=await setup(t);const s=f.r.state();delete s.scheduleAlignmentVersion;
  s.lastAppliedAt=epoch+60000;for(const n of Object.values(s.profiles.p.active)){n.enteredAt=epoch+60000;n.observeUntil=epoch+60000+WINDOWS['24h'];}
  f.r.save(s);const migrated=new Rotation(f.store).state();assert.equal(migrated.nextDue,s.lastAppliedAt+WINDOWS['24h']);
  assert.deepEqual(migrated.profiles,s.profiles);assert.equal(f.store.meta('historyStart'),epoch);
  assert.deepEqual(new Rotation(f.store).state(),migrated);
  delete migrated.scheduleAlignmentVersion;migrated.nextDue+=3600000;f.r.save(migrated);
  assert.equal(new Rotation(f.store).state().nextDue,migrated.nextDue);
});

test('first adoption inherits proven seed observations; mixed newcomers get a full period at apply',async t=>{
  const f=await setup(t,52);
  // Simulate records collected before rotation was installed. An old inventory
  // timestamp alone is not evidence for the other 44 seeded monitors.
  data(f,'p-00',61,{until:epoch-1});
  f.store.db.exec("DELETE FROM meta WHERE key='rotation'; DELETE FROM rotation_log; DELETE FROM rotation_history;");
  f.r=new Rotation(f.store);f.r.configure({regionRules:{}});
  f.r.sync(f.live,f.initial);const inherited=f.r.state().profiles.p.active['p-00'];
  assert.equal(inherited.enteredAt,epoch-3600000-1);
  const due=inherited.enteredAt+WINDOWS['24h'];assert.equal(f.r.state().nextDue,due);
  f.set(epoch+60000);await f.r.apply();
  assert.equal(f.r.state().nextDue,due);
  assert.equal(f.r.state().profiles.p.active['p-00'].enteredAt,inherited.enteredAt);
  assert.equal(f.r.state().profiles.p.active['p-01'].observeUntil,f.at()+WINDOWS['24h']);
  assert.equal(f.r.report().logs.find(l=>l.kind==='initialize').data.incoming.length,45);
});

test('legacy seed migration advances only the untouched first cycle and preserves scores, IDs and queues',async t=>{
  const f=await setup(t,52);
  for(const key of f.initial)data(f,key,61,{until:epoch-1});
  const before=f.r.state();delete before.seedObservationVersion;before.profiles.p.active['p-00'].pinned=true;f.r.save(before);
  const beforeScores=f.r.scores(before,f.at()).map(n=>[n.key,n.samples,n.riskScore,n.scoreStart]);
  const ids=f.store.db.prepare('SELECT key,monitor_id,first_seen FROM nodes ORDER BY key').all();
  const history=f.store.meta('historyStart');
  f.r=new Rotation(f.store);const after=f.r.state();
  assert.equal(after.nextDue,epoch-3600000-1+WINDOWS['24h']);
  assert.equal(after.profiles.p.active['p-00'].pinned,true);
  assert.deepEqual(after.profiles.p.queue,before.profiles.p.queue);
  assert.deepEqual(after.regionRules,before.regionRules);assert.deepEqual(after.fairness,before.fairness);
  assert.deepEqual(f.r.scores(after,f.at()).map(n=>[n.key,n.samples,n.riskScore,n.scoreStart]),beforeScores);
  assert.deepEqual(f.store.db.prepare('SELECT key,monitor_id,first_seen FROM nodes ORDER BY key').all(),ids);
  assert.equal(f.store.meta('historyStart'),history);
  assert.deepEqual(new Rotation(f.store).state(),after);
  // A normal process recovery and source refresh leave inherited origins intact.
  f.r.recover();f.r.sync(f.live);await f.r.apply();
  assert.deepEqual(f.r.state().profiles,after.profiles);assert.equal(f.r.state().nextDue,after.nextDue);
});

test('inheritance rejects candidates, acceptance, unconfirmed or stale history, pauses and prior exits',async t=>{
  const f=await setup(t,52);
  for(const key of f.initial.slice(0,7))data(f,key,10,{until:epoch-1});
  f.store.db.prepare("UPDATE records SET provenance='acceptance' WHERE node_key='p-01'").run();
  f.store.db.prepare("UPDATE records SET admitted=0 WHERE node_key='p-02'").run();
  f.store.db.prepare("UPDATE nodes SET active=0 WHERE key='p-03'").run();
  f.store.event('paused',epoch-10,'p-04');
  f.store.db.prepare('INSERT INTO rotation_history VALUES (?,?,?,?)').run('old-exit','p-05',epoch-5,'{}');
  f.store.db.prepare("UPDATE records SET detected_at=detected_at-600000 WHERE node_key='p-06'").run();
  assert.equal(f.r.retainedObservationStart('p-00','p',epoch),epoch-9*60000-1);
  for(const key of f.initial.slice(1,8))assert.equal(f.r.retainedObservationStart(key,'p',epoch),null,key);
  assert.equal(f.r.retainedObservationStart('p-00','other-profile',epoch),null);
  // Real gaps bound the inherited segment; age is never inferred across an outage.
  data(f,'p-08',20,{until:epoch-600000});data(f,'p-08',3,{until:epoch-1});
  assert.equal(f.r.retainedObservationStart('p-08','p',epoch),epoch-120000-1);
});

test('migration preserves manual schedules and post-first-cycle deadlines, and defers a pending plan',async t=>{
  const f=await setup(t,52);data(f,'p-00',61,{until:epoch-1});
  let s=f.r.state();delete s.seedObservationVersion;f.r.save(s);
  f.r.configure({enabled:false},epoch+60000);const manualDue=f.r.state().nextDue;
  f.r=new Rotation(f.store);assert.equal(f.r.state().nextDue,manualDue);
  assert.equal(f.r.state().enabled,false);assert.equal(f.r.state().profiles.p.active['p-00'].observationOrigin,'retained_history');
  // Other surviving seeds may be repaired after a rotation, but the completed
  // rotation's cadence and actual entrants are never backdated.
  s=f.r.state();delete s.seedObservationVersion;s.enabled=true;f.r.save(s);
  data(f,'p-01',61,{until:epoch-1});f.r.log('rotation',{profile:'p'},epoch+2);
  f.r=new Rotation(f.store);assert.equal(f.r.state().nextDue,manualDue);
  s=f.r.state();delete s.seedObservationVersion;s.pending={id:'pending',profile:'p',at:epoch};f.r.save(s);
  assert.deepEqual(new Rotation(f.store).state(),s);
});

test('inherited seeds can rotate at their true first deadline; actual entrants and reentries remain protected',async t=>{
  const f=await setup(t,52);for(const key of f.initial)data(f,key,61,{until:epoch-1});
  const old=f.r.state();delete old.seedObservationVersion;f.r.save(old);f.r=new Rotation(f.store);
  f.set(f.r.state().nextDue);for(const key of activeKeys(f.r))data(f,key,1440,{failures:key==='p-00'?30:0});
  assert.ok(f.at()<epoch+WINDOWS['24h']);assert.equal(await finish(f),true);
  const log=f.r.report().logs.find(l=>l.kind==='rotation');assert.equal(log.data.incoming.length,1);
  for(const n of log.data.incoming){const e=f.r.state().profiles.p.active[n.key];assert.equal(e.enteredAt,f.at());assert.equal(e.observeUntil,f.at()+WINDOWS['24h']);assert.equal(e.preserveHistory,undefined);}
  assert.equal(f.r.state().nextDue,f.at()+WINDOWS['24h']);
  // A stale migration marker cannot grant new admissions the old seed history.
  const s=f.r.state();delete s.seedObservationVersion;f.r.save(s);
  assert.deepEqual(new Rotation(f.store).state().profiles,s.profiles);
});

test('observation period, 30-sample threshold and latest collection errors reduce or defer replacement',async t=>{
  const f=await setup(t),book=defaultBook();book.plans[0].normalPercent=7;f.store.meta('ruleBook',book);
  f.set(epoch+WINDOWS['24h']-1000);for(const key of f.initial)data(f,key);
  assert.ok(f.r.report().active.every(n=>n.reason==='observation'));assert.equal(await finish(f),false);
  f.set(epoch+WINDOWS['24h']+1000);
  // Only two nodes have sufficient full-window history and a valid latest result.
  f.store.db.prepare('DELETE FROM records').run();
  data(f,'p-00',1440);data(f,'p-01',1440);data(f,'p-02',29);data(f,'p-03',1440);
  data(f,'p-03',1,{kind:'API_TIMEOUT',until:f.at()});
  assert.equal(await finish(f),true);
  const log=f.r.report().logs.find(l=>l.kind==='rotation');assert.equal(log.data.outgoing.length,2);
  assert.deepEqual(log.data.outgoing.map(n=>n.key),['p-00','p-01']);
  assert.equal(f.r.report().active.find(n=>n.key==='p-02').reason,'samples');
});

test('candidate shortage exchanges equal counts and prevents same-round reentry; empty queue defers',async t=>{
  const f=await setup(t,47),book=defaultBook();book.plans[0].normalPercent=7;f.store.meta('ruleBook',book);
  mature(f);await finish(f);
  const log=f.r.report().logs.find(l=>l.kind==='rotation');assert.equal(log.data.outgoing.length,2);assert.equal(log.data.incoming.length,2);
  assert.ok(!log.data.outgoing.some(n=>log.data.incoming.some(x=>x.key===n.key)));
  assert.equal(activeKeys(f.r).length,45);
  const live={profile:'p',nodes:f.nodes.filter(n=>activeKeys(f.r).includes(n.key))};f.r.sync(live);
  f.set(f.at()+WINDOWS['24h']);assert.equal(await finish(f),false);assert.equal(f.r.state().deferReason,'queue_empty');
});

test('fixed nodes occupy slots and are exempt; no separate pin limit; period shortening preserves initial observation',async t=>{
  const f=await setup(t);mature(f);
  for(const key of f.initial.slice(0,5))f.r.configure({pin:{key,pinned:true}});
  f.r.configure({pin:{key:'p-05',pinned:true}});
  assert.equal(f.r.state().profiles.p.active['p-05'].pinned,true);
  assert.throws(()=>f.r.configure({pin:{key:'__proto__',pinned:true}}),/INVALID_PIN/);
  await finish(f);assert.ok(f.initial.slice(0,5).every(k=>activeKeys(f.r).includes(k)));
  const entering=f.r.report().active.find(n=>n.key==='p-45');
  f.r.configure({period:'6h'});assert.equal(f.r.state().window,'6h');
  assert.equal(f.r.report().active.find(n=>n.key===entering.key).observeUntil,entering.observeUntil);
  f.r.configure({period:'1week'});assert.equal(f.r.report().active.find(n=>n.key===entering.key).observeUntil,entering.enteredAt+WINDOWS['1week']);
});

test('reentry reuses local node identity, resets recommendation samples and breaks consecutive failures; summaries outlive raw data',async t=>{
  const f=await setup(t,46);mature(f);
  const id=f.store.db.prepare("SELECT key FROM nodes WHERE key='p-00'").get().key;
  await finish(f);assert.ok(!activeKeys(f.r).includes('p-00'));
  f.set(f.at()+WINDOWS['24h']+1000);for(const key of activeKeys(f.r))data(f,key,1440,{failures:key==='p-01'?30:0});
  await finish(f);assert.ok(activeKeys(f.r).includes('p-00'));
  const monitor=f.store.db.prepare("SELECT key,active FROM nodes WHERE key='p-00'").get();assert.equal(monitor.key,id);assert.equal(monitor.active,1);
  assert.equal(f.r.report().active.find(n=>n.key==='p-00').samples,0);
  assert.ok(snapshot(f.store,{now:f.at(),window:'1week'}).insufficient.some(n=>n.key==='p-00'&&n.samples===0));
  f.set(f.at()+60000);data(f,'p-00',1,{failures:1});assert.equal(f.r.report().active.find(n=>n.key==='p-00').longestFailure,1);
  const archived=f.r.report().queue.find(n=>n.key==='p-01').historical;assert.ok(archived.lastDetection.at);
  f.store.prune(f.at()+16*86400000);assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,0);
  assert.ok(f.r.report().queue.find(n=>n.key==='p-01').historical.samples>=30);
});

test('inventory changes deduplicate queue, append new arrivals, fill missing slots and restore profile identities',async t=>{
  const f=await setup(t);const oldID=f.store.db.prepare("SELECT key FROM nodes WHERE key='p-00'").get().key;
  const newcomer={...f.nodes[0],key:'p-new',name:'新地区'};
  f.r.sync({profile:'p',nodes:[...f.nodes.slice(1),newcomer,newcomer]});await f.r.apply();
  assert.equal(activeKeys(f.r).length,45);assert.ok(!activeKeys(f.r).includes('p-00'));
  assert.equal(f.r.report().queue.at(-1).key,'p-new');assert.equal(new Set(f.r.report().queue.map(n=>n.key)).size,f.r.report().queue.length);
  const next={profile:'q',nodes:makeNodes(50,'q')};f.r.sync(next);await f.r.apply();
  assert.ok(f.store.db.prepare('SELECT key FROM nodes WHERE active=1').all().every(n=>n.key.startsWith('q-')));
  f.r.sync(f.live);await f.r.apply();
  assert.equal(f.store.db.prepare("SELECT key FROM nodes WHERE key='p-00'").get().key,oldID);
  assert.ok(f.r.report().active.every(n=>n.enteredAt===f.at()));
});

test('durable pause/resume crash recovers the exact plan once; overdue periods are never replayed in a burst',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'rotation-test-'));const file=path.join(dir,'db.sqlite');
  const f=await setup(t,52,file);mature(f);failCommit(f);
  t.after(()=>{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('rotation-test-'));rmSync(dir,{recursive:true});});
  await assert.rejects(finish(f),/SQLITE_COMMIT_FAILED/);
  const pending=f.r.state().pending,queue=f.r.state().profiles.p.queue.slice();assert.ok(pending);
  const id=f.store.db.prepare("SELECT key FROM nodes WHERE key='p-45'").get().key;
  f.store.close();f.store=new StabilityStore(file);f.store.start(f.at()+1000);f.r=new Rotation(f.store);f.r.recover(f.at()+1000);
  f.set(f.at()+1000);f.r.sync(f.live);await f.r.apply();await f.r.apply();
  assert.equal(f.r.state().pending,null);assert.deepEqual(f.r.state().profiles.p.queue,queue);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM nodes WHERE key='p-45'").get().n,1);
  assert.equal(f.store.db.prepare("SELECT key FROM nodes WHERE key='p-45'").get().key,id);
  assert.equal(f.r.report().logs.filter(l=>l.kind==='rotation').length,1);
  f.set(f.at()+8*86400000);f.r.recover();assert.equal(await finish(f),false);
  f.set(f.at()+30*60000);for(const key of activeKeys(f.r))data(f,key,29);
  assert.equal(await finish(f),false);
  f.set(f.at()+60000);for(const key of activeKeys(f.r))data(f,key,1);
  assert.equal(await finish(f),false); // Thirty post-recovery samples do not cover a day.
  f.set(f.at()+WINDOWS['24h']);for(const key of activeKeys(f.r))data(f,key,1440);
  assert.equal(await finish(f),true);assert.equal(await finish(f),false);
  assert.equal(f.r.state().nextDue,f.at()+WINDOWS['24h']);
});

test('web settings persist across connections, validate same-origin JSON and have no probe capability',async t=>{
  const f=await setup(t);const server=createServer(f.store);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));const url=`http://127.0.0.1:${server.address().port}`;
  const post=(body,headers={})=>fetch(url+'/api/rotation/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1',...headers},body:JSON.stringify(body)});
  assert.equal((await post({enabled:false},{Origin:'https://example.com'})).status,403);
  assert.equal((await post({enabled:false},{'X-Rotation-Control':''})).status,403);
  assert.equal((await post({period:'__proto__'})).status,400);
  assert.equal((await post({enabled:false,period:'6h'})).status,200);
  const report=await(await fetch(url+'/api/rotation')).json();assert.equal(report.enabled,false);assert.equal(report.period,'6h');
  assert.equal(new Rotation(f.store).state().enabled,false);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,0);
});

test('controller errors and OS suspension require fresh observations even without process restart',async t=>{
  const f=await setup(t);mature(f);f.r.beginRound();f.r.collectionError();
  assert.equal(await finish(f),false);assert.ok(f.r.report().active.every(n=>n.reason==='recovery'));
  f.set(f.at()+360000);f.r.beginRound();assert.equal(f.r.state().recoveryAfter,f.at());
  for(const key of f.initial)data(f,key,30);assert.equal(await finish(f),false);
  f.set(f.at()+30*60000);for(const key of f.initial)data(f,key,30);assert.equal(await finish(f),true);
});

test('service rotates only after original probes are confirmed locally; no incoming extra probes',async t=>{
  const f=await setup(t,46);mature(f);let probes=0;const calls=[];const histories=new Map();
  const confirm=f.store.confirm.bind(f.store),sync=f.store.syncNodes.bind(f.store);
  f.store.confirm=(...args)=>{calls.push(['confirmed']);return confirm(...args);};
  f.store.syncNodes=(profile,nodes,...args)=>{for(const n of nodes)calls.push(['ensure',n.key]);return sync(profile,nodes,...args);};
  const result=await round({recorder:f.store,rotation:f.r,previous:{profile:'p',selected:f.nodes.slice(0,45)},
    discoverLive:async()=>f.live,persist:async()=>{},get:async route=>{
      const name=decodeURIComponent(route.split('/')[2]);const n=f.nodes.find(n=>n.name===name);
      if(route.includes('/delay?')){probes++;histories.set(name,{time:new Date(f.at()).toISOString(),delay:80});return{delay:80};}
      return{id:n.id,extra:histories.has(name)?{[TEST_URL]:{alive:true,history:[histories.get(name)]}}:{}};
    }});
  assert.equal(result.service,'up');assert.equal(probes,45);assert.ok(activeKeys(f.r).includes('p-45'));
  const incoming=calls.findIndex(c=>c[0]==='ensure'&&c[1]==='p-45');
  assert.ok(incoming>calls.findLastIndex(c=>c[0]==='confirmed'));
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM records WHERE node_key='p-45'").get().n,0);
});
