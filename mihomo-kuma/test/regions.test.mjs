const EXCLUDED_NAME='fixture-excluded-node';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {planRegions,DEFAULT_RULES,validateRules} from '../regions.mjs';
import {Rotation} from '../rotation.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {snapshot,WINDOWS} from '../stability-analysis.mjs';

const node=(key,region='US',riskScore=0)=>({key,name:key,region,riskScore,samples:30,p95:100,eligible:true});
const rule=(limit=5,mode='explore',slots=1)=>({enabled:true,limit,mode,slots});
function plan(active,candidates,rules=DEFAULT_RULES,fairness={}){
  return planRegions({active,worst:active.filter(n=>n.eligible).sort((a,b)=>b.riskScore-a.riskScore||a.key.localeCompare(b.key)),
    queue:candidates.map(n=>n.key),nodes:Object.fromEntries(candidates.map(n=>[n.key,n])),rules,fairness});
}
test('region threshold uses pre-round roster including fixed nodes; cap-only follows global order',()=>{
  const active=[...Array.from({length:4},(_,i)=>node('hk'+i,'HK',i)),{...node('fixed','HK'),eligible:false},...Array.from({length:6},(_,i)=>node('us'+i,'US',100-i))];
  const candidates=[node('hk-a','HK'),node('jp-a','JP'),node('hk-b','HK'),...Array.from({length:6},(_,i)=>node('jp'+i,'JP'))];
  const p=plan(active,candidates);assert.equal(p.count,5);assert.equal(p.before.HK,5);
  assert.deepEqual(p.outgoing.filter(n=>n.explorationRegion).map(n=>n.key),['hk3']);
  assert.ok(!p.incoming.some(k=>k.startsWith('hk')));assert.ok(p.outgoing.some(n=>n.key==='us0'));assert.ok(!p.outgoing.some(n=>n.key==='fixed'));
  const cap=plan(active,candidates,{HK:rule(5,'limit')});assert.ok(cap.outgoing.every(n=>n.region==='US'));assert.equal(cap.awards.HK,undefined);
  active.find(n=>n.key==='hk3').riskScore=200;
  const capped=plan(active,candidates,{HK:rule(5,'limit')});assert.ok(capped.incoming.includes('hk-a'));assert.ok(!capped.incoming.includes('hk-b'));assert.equal(capped.final.HK,5);
});
test('below cap fills FIFO only to limit; skipped candidates retain order and OTHER is admitted',()=>{
  const active=[node('h1','HK'),node('h2','HK'),node('h3','HK'),node('h4','HK'),...Array.from({length:8},(_,i)=>node('u'+i,'US',100-i))];
  const c=[node('a','HK'),node('b','HK'),node('c','HK'),node('d','OTHER'),node('e','US'),node('f','US'),node('g','US')];
  const p=plan(active,c);assert.deepEqual(p.incoming,['a','d','e','f','g']);assert.equal(p.final.HK,5);assert.deepEqual(p.awards,{});
  assert.deepEqual(c.filter(n=>!p.incoming.includes(n.key)).map(n=>n.key),['b','c']);
});
test('global evictions credit exploration quota; worst regional nodes chosen once; allocated slots protected',()=>{
  const active=[node('a','HK',100),node('b','JP',99),node('c','US',98),node('d','US',97),node('e','US',96),node('f','HK',10),node('g','JP',9),node('h','SG',8)];
  const p=plan(active,Array.from({length:5},(_,i)=>node('q'+i,'OTHER')),{HK:rule(2,'explore',2),JP:rule(2,'explore',2),SG:rule(1,'explore',1)});
  assert.equal(p.count,5);assert.equal(new Set(p.outgoing.map(n=>n.key)).size,5);assert.deepEqual(p.awards,{HK:2,JP:2,SG:1});
  assert.deepEqual(new Set(p.outgoing.map(n=>n.key)),new Set(['a','b','f','g','h']));
});
test('more than five competing regions favor oldest opportunity; no permanently favored alphabetical group',()=>{
  const regions=['AU','CA','DE','FR','HK','JP','SG'];const active=regions.map((r,i)=>node(r,r,100-i));
  const rules=Object.fromEntries(regions.map(r=>[r,rule(1)]));const c=Array.from({length:5},(_,i)=>node('q'+i,'OTHER'));
  const a=plan(active,c,rules);assert.equal(Object.keys(a.awards).length,5);assert.ok(a.deferred.length===2);
  const fairness={last:Object.fromEntries(Object.keys(a.awards).map((r,i)=>[r,i+1]))};
  const b=plan(active,c,rules,fairness);assert.ok(b.awards.JP);assert.ok(b.awards.SG);assert.equal(b.count,5);
});
test('candidate shortage replans equal-size exchanges and all constrained queues defer without same-round reentry',()=>{
  const active=[node('a','HK',2),node('b','US',100),node('c','US',99)];
  const p=plan(active,[node('x','HK'),node('y','OTHER')],{HK:rule(1)});assert.equal(p.count,1);assert.deepEqual(p.incoming,['y']);assert.equal(p.outgoing[0].key,'a');
  assert.ok(p.deferred.some(d=>d.reason==='candidate_constraints'));assert.ok(!p.outgoing.some(n=>p.incoming.includes(n.key)));
  const d=plan(active,[node('x','HK')],{HK:rule(1)});assert.equal(d.count,0);assert.deepEqual(d.incoming,[]);
});
test('protected regions defer their quota without displacing eligible global evictions; zero and disabled caps',()=>{
  const active=[{...node('fixed','HK',999),eligible:false},...Array.from({length:6},(_,i)=>node('u'+i,'US',100-i))];
  const c=[node('x','HK'),...Array.from({length:5},(_,i)=>node('q'+i,'OTHER'))];
  const p=plan(active,c,{HK:rule(1)});assert.ok(p.deferred.some(n=>n.region==='HK'&&n.reason==='region_protected'));assert.equal(p.count,5);assert.ok(!p.incoming.includes('x'));
  const zero=plan(active,c,{HK:rule(0,'limit')});assert.ok(!zero.incoming.includes('x'));
  const off=plan(active,c,{HK:{...rule(0),enabled:false}});assert.equal(off.incoming[0],'x');
  assert.doesNotThrow(()=>validateRules({HK:rule(120)}));
  for(const limit of [-1,Infinity,1.5])assert.throws(()=>validateRules({HK:rule(limit)}),/INVALID_REGION_RULES/);
  assert.throws(()=>validateRules(JSON.parse('{"__proto__":{"enabled":true,"limit":1,"mode":"limit","slots":1}}')),/INVALID_REGION_RULES/);
});

async function fixture(t,file=':memory:'){
  let now=1800000000000;t.mock.method(Date,'now',()=>now);
  const f={store:new StabilityStore(file),now:()=>now,set:n=>{now=n;f.store.touch(now);}};f.store.start(now);f.r=new Rotation(f.store,{excludedNames:[EXCLUDED_NAME]});
  f.nodes=[...Array.from({length:5},(_,i)=>node('hk'+i,'HK')),...Array.from({length:40},(_,i)=>node('us'+String(i).padStart(2,'0'),'US')),...Array.from({length:9},(_,i)=>node('q'+i,i<3?'HK':'OTHER')),{...node('excluded','OTHER'),name:EXCLUDED_NAME}];
  f.live={profile:'test',nodes:f.nodes};const sync=f.store.syncNodes.bind(f.store);f.store.syncNodes=(...args)=>{sync(...args);if(f.crash){f.crash=null;throw Error('CRASH');}};
  f.r.sync(f.live,f.nodes.slice(0,45).map(n=>n.key));await f.r.apply();t.after(()=>f.store.close());
  f.mature=()=>{
    f.set(now+WINDOWS['24h']+1000);
    f.store.transaction(()=>{
    for(const key of Object.keys(f.r.state().profiles.test.active))for(let i=0;i<1440;i++){
      const at=now-(1439-i)*60000,id=f.store.begin({key,id:'runtime'},'test','natural',at);
      const fail=key.startsWith('us');f.store.complete(id,{code:fail?'API_HTTP_504':'HTTP_204_VERIFIED',phase:fail?'delay':'evidence',detectedAt:at,ping:80});
    }
    });
    f.store.confirm('natural');const s=f.r.state();s.lastRoundAt=now;f.r.save(s);
  };return f;
}
test('default migration, persistent exact-name exclusion, full protections and UI filter independence',async t=>{
  const f=await fixture(t);assert.deepEqual(f.r.state().regionRules,DEFAULT_RULES);assert.ok(!f.r.report().queue.some(n=>n.key==='excluded'));
  assert.equal(f.r.report().active.length,45);assert.equal(f.r.report().preview.count,0);f.mature();
  f.r.configure({pin:{key:'hk0',pinned:true}});const expected=f.r.report().preview;
  for(const mode of ['weighted','failure','timeout'])for(const region of ['all','US','HK'])snapshot(f.store,{now:f.now(),mode,region,strict:true});
  assert.deepEqual(f.r.report().preview,expected);assert.ok(expected.outgoing.some(n=>n.explorationRegion==='HK'));assert.ok(!expected.outgoing.some(n=>n.key==='hk0'));
  for(const key of ['hk1','hk2','hk3','hk4']){const id=f.store.begin({key,id:'runtime'},'test','bad',f.now()+1);f.store.complete(id,{code:'API_TIMEOUT',phase:'before',detectedAt:f.now()+1});}
  f.store.confirm('bad');f.set(f.now()+2);assert.ok(!f.r.report().preview.outgoing.some(n=>n.effectiveRegion==='HK'));
});
test('region plan and fairness survive apply crash and restart; FIFO order, IDs and old records retained',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'region-test-'));const file=path.join(dir,'db.sqlite');
  const f=await fixture(t,file);
  t.after(()=>{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('region-test-'));rmSync(dir,{recursive:true,force:true});});
  f.mature();const view=f.r.report().preview;f.crash=view.incoming[0].key;
  const finish=()=>f.r.finishRound({now:f.now(),healthyKeys:Object.keys(f.r.state().profiles.test.active)});
  await assert.rejects(finish(),/CRASH/);const committed=f.r.state();assert.ok(committed.pending);assert.ok(committed.fairness.last.HK>0);
  assert.deepEqual(committed.profiles.test.queue.slice(0,3),['q0','q1','q2']);
  const count=f.store.db.prepare('SELECT count(*) n FROM records').get().n;f.store.close();f.store=new StabilityStore(file);f.r=new Rotation(f.store,{excludedNames:[EXCLUDED_NAME]});f.r.recover();f.r.sync(f.live);await f.r.apply();
  assert.deepEqual(f.r.state().fairness,committed.fairness);assert.deepEqual(f.r.state().profiles.test.queue,committed.profiles.test.queue);assert.equal(f.r.state().pending,null);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,count);assert.equal(f.r.report().logs.filter(l=>l.kind==='rotation').length,1);assert.equal(await finish(),false);
});
test('configuration changes respect caps during vacancy fill; existing excess protected and pending edits rejected',async t=>{
  const f=await fixture(t);f.r.configure({regionRules:{HK:rule(2,'limit')}});
  assert.equal(f.r.report().regions.find(r=>r.region==='HK').overLimit,true);
  const live={...f.live,nodes:f.nodes.filter(n=>n.key!=='us00')};f.r.sync(live);
  assert.throws(()=>f.r.configure({regionRules:{}}),/ROTATION_APPLYING/);await f.r.apply();
  assert.ok(f.r.state().profiles.test.active.q3);assert.deepEqual(f.r.state().profiles.test.queue.slice(0,3),['q0','q1','q2']);assert.equal(f.r.report().active.length,45);
  const before=f.r.state();new Rotation(f.store,{excludedNames:[EXCLUDED_NAME]});assert.deepEqual(f.r.state(),before);
});
test('exclusion migration removes exact-name active node but retains raw history, Kuma identity and OTHER candidates',async t=>{
  const f=await fixture(t);f.mature();let s=f.r.state();s.excludedNames=[];f.r.save(s);
  f.nodes.find(n=>n.key==='us00').name=EXCLUDED_NAME;f.r.sync(f.live);await f.r.apply();
  const count=f.store.db.prepare("SELECT count(*) n FROM records WHERE node_key='us00'").get().n;
  const id=f.store.db.prepare("SELECT monitor_id FROM nodes WHERE key='us00'").get().monitor_id;
  s=f.r.state();delete s.regionVersion;f.r.save(s);f.r=new Rotation(f.store,{excludedNames:[EXCLUDED_NAME]});f.r.sync(f.live);await f.r.apply();
  assert.ok(!f.r.report().active.some(n=>n.name===EXCLUDED_NAME));assert.ok(!f.r.report().queue.some(n=>n.name===EXCLUDED_NAME));
  assert.ok(f.r.report().queue.some(n=>n.region==='OTHER'));assert.equal(f.store.db.prepare("SELECT count(*) n FROM records WHERE node_key='us00'").get().n,count);
  assert.equal(f.store.db.prepare("SELECT monitor_id FROM nodes WHERE key='us00'").get().monitor_id,id);
  assert.ok(f.r.report().logs.some(l=>l.data.reason==='persistent_exclusion'));assert.ok(f.store.db.prepare("SELECT 1 FROM rotation_history WHERE node_key='us00'").get());
});
test('randomized multi-region plans preserve capacity, cap, quota and FIFO invariants',()=>{
  let seed=751;const random=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  const regions=['HK','US','JP','SG','OTHER','AU','FR'];
  for(let run=0;run<300;run++){
    const active=Array.from({length:45},(_,i)=>({...node('n'+i,regions[random(regions.length)],random(1000)),eligible:random(5)!==0}));
    const candidates=Array.from({length:random(35)},(_,i)=>node('q'+i,regions[random(regions.length)]));
    const rules=Object.fromEntries(regions.map(r=>[r,{...rule(random(10),random(2)?'limit':'explore',1+random(5)),enabled:random(4)!==0}]));
    const p=plan(active,candidates,rules);assert.ok(p.count<=5);assert.equal(p.count,p.incoming.length);assert.equal(new Set(p.outgoing.map(n=>n.key)).size,p.count);
    const positions=p.incoming.map(k=>candidates.findIndex(n=>n.key===k));assert.deepEqual(positions,[...positions].sort((a,b)=>a-b));
    for(const n of p.outgoing)assert.ok(n.eligible);
    for(const [r,rule] of Object.entries(rules))if(rule.enabled){
      assert.ok((p.final[r]??0)<=Math.max(rule.limit,p.before[r]??0));
      if(rule.mode==='explore'&&(p.before[r]??0)>=rule.limit)assert.ok(!p.incoming.some(k=>candidates.find(n=>n.key===k).region===r));
    }
    for(const [r,allocated] of Object.entries(p.awards))assert.equal(p.outgoing.filter(n=>n.explorationRegion===r).length,allocated);
  }
});
