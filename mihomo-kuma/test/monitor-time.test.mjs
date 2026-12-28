import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {snapshot,WINDOWS} from '../stability-analysis.mjs';
import {monitorWindow,recordPause,observationDue} from '../monitor-time.mjs';
import {MonitorRecovery,transitions} from '../monitor-recovery.mjs';
import {readProbeInterface} from '../probe-interface.mjs';
import {excludedDuration} from '../manual-exclusions.mjs';
import {Rotation} from '../rotation.mjs';

const hour=3600000,day=24*hour,base=1800000000000;
const node={key:'a',name:'A',id:'a',region:'JP'};
function setup(t,Type=StabilityStore){
  const store=new Type(':memory:');
  t.after(()=>store.close());
  store.start(base);
  store.syncNodes('p',[node],base);
  return store;
}
function fill(store,start,minutes,bad=[]){
  store.transaction(()=>{
    for(let i=1;i<=minutes;i++){
      const at=start+i*60000,failed=bad.includes(i);
      const id=store.begin(node,'p',String(start),at);
      store.complete(id,{code:failed?'API_HTTP_504':'HTTP_204_VERIFIED',phase:failed?'delay':'evidence',detectedAt:at,completedAt:at,ping:20});
    }
    store.confirm(String(start));
  });
}

test('three work days qualify for 24 monitored hours and a paused rotation resumes only once',t=>{
  const s=setup(t),now=base+56*hour;
  const rotation=new Rotation(s);
  const state=rotation.state();
  state.currentProfile='p';
  state.profiles.p={active:{a:{enteredAt:base,observeUntil:base+day}},nodes:{a:node},queue:[]};
  state.nextDue=base+day;
  s.meta('rotation',state);
  for(let i=0;i<3;i++){
    if(i)recordPause(s,base+(i-1)*day+8*hour,base+i*day);
    fill(s,base+i*day,480,[1,480]);
  }
  recordPause(s,base+32*hour,base+48*hour);
  s.touch(now);
  const result=snapshot(s,{now,window:'24h'});
  assert.equal(result.windowStart,base);
  const r=result.ranked[0];
  assert.equal(r.samples,1440);
  assert.equal(r.failures,6);
  assert.equal(r.longestFailure,1);
  assert.equal(r.coverage.ratio,1);
  assert.equal(r.coverage.wallRatio,24/56);
  assert.equal(r.observeUntil,now);
  assert.equal(rotation.state().nextDue,now);
  const evaluation=rotation.scores(rotation.state(),now)[0];
  assert.equal(evaluation.eligible,true);
  assert.equal(evaluation.samples,r.samples);
  assert.equal(evaluation.riskScore,r.riskScore);
  assert.equal(r.coverage.missingMs,0);
  assert.equal(r.coverage.observedMs,day-60000);
});

test('collector faults and an empty or ambiguous query do not imply a machine sleep',async t=>{
  const s=setup(t),now=base+day;
  const recovery=new MonitorRecovery(s,base,async()=>[]);
  await recovery.sync(now);
  await assert.rejects(readProbeInterface({listRoutes:async()=>{throw Error();}},'auto',ok=>recovery.network(ok,now)));
  assert.equal(s.meta('monitorPauses'),null);
  assert.equal(monitorWindow(s,now,day).start,base);
  await assert.rejects(readProbeInterface({listRoutes:async()=>[]},'auto',ok=>recovery.network(ok,now)));
  recovery.network(true,now+60000);
  assert.deepEqual(s.meta('monitorPauses'),[[now,now+60000]]);
});

test('power records distinguish boot, sleep, restart and unverified interruptions',async t=>{
  const s=setup(t),wake=base+day;
  const events=[{kind:'wake',at:wake},{kind:'sleep',at:base+hour}];
  const recovery=new MonitorRecovery(s,base,async()=>events);
  recovery.tick(wake);
  assert.throws(()=>recovery.check());
  await recovery.sync(wake+1000);
  assert.deepEqual(s.meta('monitorPauses'),[[base+hour,wake]]);
  assert.deepEqual(transitions([{at:base+hour,kind:'shutdown'},{at:wake,kind:'boot'}],base,wake+1000),[[base+hour,wake+1000]]);
  assert.deepEqual(transitions(events.slice(0,1),base,wake),[]);
});

test('manual exclusions overlapping a pause only charge the uncovered time',()=>{
  const rules=[{scope:'global',startAt:base+hour,endAt:base+4*hour}];
  assert.equal(excludedDuration(rules,node,base,base+day,[[base+2*hour,base+7*hour]]),hour);
});

test('weekly retention extends only when needed and never treats outages as samples',t=>{
  const s=setup(t);
  fill(s,base,10);
  for(let i=0;i<16;i++)recordPause(s,base+i*day+8*hour,base+(i+1)*day);
  s.prune(base+16*day);
  assert.equal(s.db.prepare('SELECT count(*) n FROM records').get().n,10);
  const report=snapshot(s,{now:base+16*day,window:'1week'});
  assert.equal(report.insufficient[0].samples,10);
  assert.ok(report.retentionDays>15);
  s.prune(base+32*day);
  assert.equal(s.db.prepare('SELECT count(*) n FROM records').get().n,0);
});

test('wall time cap does not award missing coverage or allow a stale recommendation',t=>{
  const s=setup(t);
  fill(s,base,360);
  const last=base+6*hour,now=last+hour;
  recordPause(s,last,now);
  s.touch(now);
  const r=snapshot(s,{now,window:'6h'}).insufficient[0];
  assert.equal(r.samples,360);
  assert.ok(r.rankingReasons.includes('current_version_pending'));
  fill(s,now,1);
  assert.equal(snapshot(s,{now:now+60000,window:'6h'}).ranked.length,1);
  const end=now+50*day;
  recordPause(s,now+60000,end);
  for(const [key,limit] of [['6h',3],['24h',14],['1week',45]]){
    const w=monitorWindow(s,end,WINDOWS[key]);
    assert.equal(w.start,end-limit*day);
    assert.equal(w.limited,true);
    assert.equal(w.activeMs,0);
  }
  assert.equal(snapshot(s,{now:end,window:'1week'}).ranked.length,0);
  s.prune(end);
  assert.equal(s.db.prepare('SELECT count(*) n FROM records').get().n,0);
});

test('chain evaluation, browsing and group schedules share pauses without moving cooldowns',t=>{
  const s=setup(t,ChainStore);
  const c=new ChainCampaign(s,{clock:()=>base,settings:{stageMs:6*hour,rotationMs:day}});
  const fronts=Array.from({length:45},(_,i)=>({key:'f'+i,sourceId:'source',configVersion:'v'+i,name:'f'+i}));
  c.init({fronts,backs:[],selected:fronts.map(n=>n.key)});
  const state=c.state();
  state.focus={next:{b:base+day},cooldown:{b:base+day}};
  c.save(state);
  recordPause(s,base+3*hour,base+day);
  const now=base+27*hour;
  const ev=c.evaluation(c.batch(),now),view=c.ranking(c.batch(),now,'6h');
  assert.equal(ev.windowStart,base);
  assert.equal(view.windowStart,base);
  assert.equal(ev.elapsedMs,6*hour);
  assert.equal(ev.targets[0].observationElapsedMs,6*hour);
  assert.equal(ev.targets[0].observationDueAt,now);
  assert.equal(c.state().focus.next.b,base+45*hour);
  assert.equal(c.state().focus.cooldown.b,base+day);
  assert.equal(observationDue(monitorWindow(s,now,day),base,base+hour),base+hour);
});

test('resume scheduling gives recent successful nodes priority only in the first round',t=>{
  const s=setup(t);
  fill(s,base,30);
  const recovery=new MonitorRecovery(s,base);
  assert.deepEqual([...recovery.preferred([{key:'new'},node],base+hour)],['a']);
  assert.equal(recovery.preferred([node],base+hour).size,0);
});
