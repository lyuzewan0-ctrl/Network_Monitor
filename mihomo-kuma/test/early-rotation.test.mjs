import {defaultBook} from '../rule-model.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {EARLY,earlyState,earlyAllowance,candidateQueue} from '../early-rotation.mjs';

// Ordinary/early shared-budget scenarios need genuinely mature, covered peers.
function qualifyOrdinary(f,keys){
  const book=defaultBook();book.plans[0].normalPercent=11; // 45 × 11% rounds to five shared seats.
  f.store.meta('ruleBook',book);
  const s=f.r.state(),now=f.time();
  f.store.transaction(()=>{
    for(const key of keys){
      s.profiles.p.active[key].enteredAt=now-86400000;
      s.profiles.p.active[key].observeUntil=now;
      const node=f.nodes.find(n=>n.key===key);
      for(let i=1;i<=1375;i++){
        const at=now-86400000+i*60000,id=f.store.begin(node,'p','ordinary-history',at);
        f.store.complete(id,{code:'HTTP_204_VERIFIED',phase:'evidence',detectedAt:at,completedAt:at,ping:100});
      }
    }
  });
  f.store.confirm('ordinary-history');f.r.save(s);
}

async function fixture(t){
  let time=1800000000000,sequence=0;
  t.mock.method(Date,'now',()=>time);
  const store=new StabilityStore(':memory:');store.start(time);t.after(()=>store.close());
  const r=new Rotation(store);r.configure({regionRules:{}},time);
  const nodes=Array.from({length:55},(_,i)=>({key:'n'+i,name:'任意名称 '+i,sourceId:'source',configVersion:'v1',id:'id'+i,region:'US'}));
  const live={profile:'p',nodes};r.sync(live,nodes.slice(0,45).map(n=>n.key),time);await r.apply(()=>{},()=>time);
  const f={store,r,nodes,live,time:()=>time,set:n=>{time=n;store.touch(time);},
    async round({step=60000,failures=['n0'],missing=null,error=null,unconfirmed=null,acceptance=null,version=null,finish=true}={}){
      time+=step;store.touch(time);r.beginRound(time);const roundId='natural-'+(++sequence);
      const keys=Object.keys(r.state().profiles.p.active);
      for(const key of keys){if(key===missing)continue;const node=nodes.find(n=>n.key===key),at=time+100;
        const id=store.begin(version===key?{...node,configVersion:'wrong'}:node,'p',roundId,time);
        store.complete(id,{code:key===error?'PIPE_ERROR':failures.includes(key)?'API_HTTP_504':'HTTP_204_VERIFIED',
          phase:failures.includes(key)?'delay':'evidence',detectedAt:at,completedAt:at,startedAt:time,
          provenance:key===acceptance?'acceptance':'production',ping:100});
      }
      store.confirm(roundId,unconfirmed?[unconfirmed]:[]);time+=200;store.touch(time);
      const args={now:time,roundId,sampledKeys:keys,healthyKeys:keys};
      return {applied:finish?await r.finishRound(args):false,args};
    },async accumulate(count,options){for(let i=0;i<count;i++)await f.round(options);},
    logs:()=>store.db.prepare("SELECT * FROM rotation_log WHERE kind='early_rotation'").all()};
  return f;
}
test('29 failures cannot bypass observation; 30 one-minute failures exchange one after a natural round, retain ID/history/schedule and cool for 24h',async t=>{
  const f=await fixture(t),due=f.r.state().nextDue,id=f.store.db.prepare("SELECT key FROM nodes WHERE key='n0'").get().key;
  await f.accumulate(29);assert.equal(f.logs().length,0);
  assert.equal(f.r.state().early.evidence.n0.count,29);
  const last=await f.round();assert.equal(last.applied,true);
  const s=f.r.state();assert.equal(s.nextDue,due);assert.equal(Object.keys(s.profiles.p.active).length,45);
  assert.equal(s.profiles.p.queue.at(-1),'n0');assert.ok(s.early.cooldowns.n0>=f.time()+EARLY.day);
  assert.equal(f.store.db.prepare('SELECT key FROM nodes WHERE key=?').get('n0').key,id);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM records WHERE node_key=?').get('n0').n,30);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM rotation_history WHERE node_key=?').get('n0').n,1);
  assert.equal(await f.r.finishRound(last.args),false);assert.equal(f.logs().length,1);
  assert.ok(!candidateQueue(s,s.profiles.p,f.time()+EARLY.day-1).includes('n0'));
  const future=f.time()+EARLY.day;f.set(future);f.r.beginRound(future);
  assert.ok(candidateQueue(f.r.state(),f.r.state().profiles.p,future).includes('n0'));
});
test('many rapid failures cannot substitute for 29 minutes; success restarts evidence',async t=>{
  const f=await fixture(t);await f.accumulate(50,{step:30000});assert.equal(f.logs().length,0);
  await f.round({failures:[]});assert.equal(f.r.state().early.evidence.n0,undefined);
  await f.round();assert.equal(f.r.state().early.evidence.n0.count,1);
});
test('exactly 30 samples suffice when elapsed failure time is at least 29 minutes',async t=>{
  const f=await fixture(t);await f.accumulate(30,{step:62000});assert.equal(f.logs().length,1);
  assert.equal(JSON.parse(f.logs()[0].data).outgoing[0].earlyEvidence.count,30);
});
test('exactly 80 percent healthy peers is accepted; unknown collector heartbeat is not',async t=>{
  const f=await fixture(t);f.r.sync({profile:'p',nodes:f.nodes.slice(0,6)});await f.r.apply();
  await f.accumulate(61,{failures:['n0','n1']});assert.equal(f.r.state().early.evidence.n0.peerRate,0.8);
  assert.equal(f.r.report().active.find(n=>n.key==='n0').earlyEligible,true);
  const last=await f.round({failures:['n0','n1'],finish:false});f.store.meta('producer',{state:'stopped'});
  await f.r.finishRound(last.args);assert.deepEqual(f.r.state().early.evidence,{});
});
test('when ordinary exchange exhausts the old queue its exits cannot feed an early exchange',async t=>{
  const f=await fixture(t);f.r.sync({profile:'p',nodes:f.nodes.slice(0,49)});await f.accumulate(29);
  qualifyOrdinary(f,['n1','n2','n3','n4']);const s=f.r.state();s.nextDue=f.time();for(const key of ['n1','n2','n3','n4'])s.profiles.p.active[key].observeUntil=f.time();f.r.save(s);
  await f.round();assert.equal(f.r.state().roundAdmissions,4);assert.equal(f.logs().length,0);
});
test('peer health requires three consecutive rounds at 80% or higher, including the last round',async t=>{
  const f=await fixture(t);const failed=Array.from({length:18},(_,i)=>'n'+i);
  await f.accumulate(61,{failures:failed});assert.equal(f.logs().length,0);
  await f.round();await f.round();assert.equal(f.logs().length,0);
  await f.round();assert.equal(f.logs().length,1);
});
for(const bad of ['missing','error','unconfirmed','acceptance','version'])test(`${bad} invalidates peer health without erasing unrelated valid streaks`,async t=>{
  const f=await fixture(t);await f.accumulate(4);await f.round({[bad]:'n1'});
  const e=f.r.state().early.evidence;
  assert.equal(e.n1,undefined);assert.equal(e.n0.count,5);assert.equal(e.n0.peerHealthyRounds,0);
  await f.round();assert.equal(f.r.state().early.evidence.n0.count,6);
});
test('configuration change, collector recovery and long gaps reset evidence; fixed nodes never leave',async t=>{
  const f=await fixture(t);f.r.configure({pin:{key:'n0',pinned:true}});
  await f.accumulate(61);assert.equal(f.logs().length,0);
  f.nodes[0].configVersion='v2';f.r.sync(f.live);await f.round();assert.equal(f.r.state().early.evidence.n0.count,1);
  await f.round();f.r.collectionError();await f.round();assert.equal(f.r.state().early.evidence.n0.count,1);
  await f.round();f.r.recover();await f.round();assert.equal(f.r.state().early.evidence.n0.count,1);
  await f.round({step:300001});assert.equal(f.r.state().early.evidence.n0.count,1);
});
test('rolling 10-minute and 24-hour limits persist across restart; exact endpoints release',async t=>{
  const f=await fixture(t),s=f.r.state(),e=earlyState(s),now=f.time();
  e.events=[{at:now-600000+1,id:'a'}];assert.equal(earlyAllowance(s,now),false);assert.equal(earlyAllowance(s,now+1),true);
  e.events=Array.from({length:9},(_,i)=>({id:String(i),at:now-EARLY.day+1+i*3600000}));
  f.r.save(s);f.r.recover(now);assert.equal(earlyAllowance(f.r.state(),now),false);assert.equal(earlyAllowance(f.r.state(),now+1),true);
});
test('a stale source inventory is collection uncertainty even if cached nodes still return failures',async t=>{
  const f=await fixture(t);await f.accumulate(4);
  f.store.meta('sources',{error:null,sources:{source:{enabled:true,status:'stale'}},nodes:Object.fromEntries(f.nodes.map(n=>[n.key,{...n,present:true}]))});
  await f.round();assert.deepEqual(f.r.state().early.evidence,{});
});
test('ordinary rotation and early rotation share five admissions, do not reenter same-round exits',async t=>{
  const f=await fixture(t);await f.accumulate(29);
  qualifyOrdinary(f,['n1','n2','n3','n4']);const s=f.r.state();s.nextDue=f.time();
  for(const key of ['n1','n2','n3','n4'])s.profiles.p.active[key].observeUntil=f.time();
  f.r.save(s);await f.round();const end=f.r.state();
  assert.equal(end.roundAdmissions,5);assert.equal(f.logs().length,1);
  const logs=f.store.db.prepare("SELECT kind,data FROM rotation_log WHERE kind IN ('rotation','early_rotation')").all();
  assert.deepEqual(logs.map(l=>JSON.parse(l.data).incoming.length),[4,1]);
  assert.deepEqual(logs.flatMap(l=>JSON.parse(l.data).incoming.map(n=>n.key)),['n45','n46','n47','n48','n49']);
  assert.ok(!Object.keys(end.profiles.p.active).includes('n0'));
});
test('five ordinary admissions leave no early allowance in the same round',async t=>{
  const f=await fixture(t);await f.accumulate(29);qualifyOrdinary(f,['n1','n2','n3','n4','n5']);const s=f.r.state();s.nextDue=f.time();
  for(const key of ['n1','n2','n3','n4','n5'])s.profiles.p.active[key].observeUntil=f.time();f.r.save(s);
  await f.round();assert.equal(f.logs().length,0);assert.equal(f.r.state().roundAdmissions,5);
});
test('region constraints block early candidates; durable failed local commit recovers one exchange and cooldown from completion',async t=>{
  const f=await fixture(t);f.r.configure({regionRules:{US:{enabled:true,limit:45,mode:'explore',slots:1}}});
  await f.accumulate(61);assert.equal(f.logs().length,0);
  f.r.configure({regionRules:{}});const sync=f.store.syncNodes.bind(f.store);f.store.syncNodes=(...args)=>{sync(...args);throw Error('COMMIT_LOST');};
  await assert.rejects(f.round(),/COMMIT_LOST/);const s=f.r.state(),queue=[...s.profiles.p.queue];assert.ok(s.pending);
  f.set(f.time()+120000);f.r.recover();f.r.beginRound(f.time());assert.equal(f.r.state().roundAdmissions,1);
  f.store.syncNodes=sync;await f.r.apply();await f.r.apply();
  assert.deepEqual(f.r.state().profiles.p.queue,queue);assert.equal(f.logs().length,1);
  assert.equal(f.r.state().early.cooldowns.n0,f.time()+EARLY.day);assert.equal(f.r.state().nextDue,s.nextDue);
});

test('one fifth persistent failures leave independently despite transient losses; unaffected peers keep their streaks',async t=>{
  const f=await fixture(t),bad=Array.from({length:9},(_,i)=>'n'+i);
  for(let i=0;i<30;i++)await f.round({failures:[...bad,'n'+(10+i%4)]});
  assert.equal(f.logs().length,1);
  assert.equal(f.r.report().earlyRotation.thresholds.dailyLimit,9);
  await f.accumulate(9,{failures:bad});
  assert.equal(f.logs().length,1);
  assert.equal(f.r.state().early.evidence.n1.count,39);
  await f.round({failures:bad});
  assert.equal(f.logs().length,2);
  assert.equal(f.r.state().early.evidence.n2.count,40);
});
test('never successful wins a tie; changing a peer version does not erase other failures',async t=>{
  const f=await fixture(t);
  await f.round({failures:[]});
  const s=f.r.state();s.profiles.p.active.n1.enteredAt=f.time();f.r.save(s);
  const failures=['n0','n1','n2'];
  await f.accumulate(20,{failures});
  f.nodes[2].configVersion='v2';f.r.sync(f.live);
  await f.accumulate(10,{failures});
  assert.equal(JSON.parse(f.logs()[0].data).outgoing[0].key,'n1');
  assert.equal(f.r.state().early.evidence.n2.count,10);
  assert.equal(f.r.state().early.evidence.n0.count,30);
});
