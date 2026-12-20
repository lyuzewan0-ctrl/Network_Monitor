import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chainFailures,recordChainFailures} from '../chain-early.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainPool} from '../chain-pool.mjs';
import {startingPlan} from '../stability-web/tree-plan.mjs';
import {gradeExit,recordExploration,syncResidencies,orderCandidates,rememberScores,explorationView} from '../chain-exploration.mjs';

const H=3600000,D=24*H,W=7*D,BASE=1780000000000;
const nodes=(kind,n)=>Array.from({length:n},(_,i)=>({sourceId:kind,key:kind+i,name:kind+i,configVersion:'v'+i}));
function fixture(t,n=3,settings={}){
 const store=new ChainStore(':memory:');store.start(BASE);t.after(()=>store.close());
 const f={store,now:BASE,fronts:nodes('f',54),backs:nodes('b',20)};
 const clock=()=>f.now;
 const c=f.c=new ChainCampaign(store,{clock,settings:{frontCount:n,rotationMs:H,...settings}});
 f.metadata=()=>({unified:true,selected:[],backs:f.backs,fronts:f.fronts,frontQueue:f.fronts.map(({key})=>({key})),
  qualified:f.fronts.map(n=>({...n,at:f.now}))});
 f.refresh=()=>{store.touch(f.now);c.updateMetadata(f.metadata());};
 c.init(f.metadata());
 const pool=new ChainPool({store,campaign:c,clock,beforeRecheckCommit:f.refresh,transport:{
  ensure:async rows=>{assert.ok(rows.length<=5*n);assert.ok(rows.filter(t=>!t.backKey).length<=1);},
  sample:async t=>f.fail?.(t)?{phase:'delay',code:'API_HTTP_504',up:false,startedAt:f.now,detectedAt:f.now,completedAt:f.now}:({phase:'evidence',up:true,code:'HTTP_204_VERIFIED',startedAt:f.now,detectedAt:f.now,completedAt:f.now,ping:10}),
  verify:async t=>{if(f.reject&&!t.backKey)throw Error('FAILED');return {ip:'192.0.2.1'};}
 }});
 f.run=async count=>{for(let i=0;i<count;i++){f.now+=60000;f.refresh();assert.equal((await pool.runRound()).error,null);}};
 return f;
}
const score=(t,riskScore=0)=>({...t,riskScore,evaluationEligible:true,currentVersion:{samples:100,state:'verified'}});
test('new independent groups diversify, progress and exchange front paths within budget',async t=>{
 const f=fixture(t);await f.run(17);
 const b=f.c.batch(),s=f.c.state();
 assert.equal(b.targets.length,15);assert.ok(b.fronts.length>3);
 assert.equal(s.settings.preferences.groups.length,5);
 assert.equal(s.exploration.active.b0.validMs,15*60000);
 const groups=b.backs.map(k=>b.targets.filter(n=>n.backKey===k).map(n=>n.frontKey));
 assert.ok(groups[0].every(k=>!groups[1].includes(k)));
 await f.run(74);
 assert.deepEqual(f.c.batch().backs.sort(),b.backs.sort());
 assert.ok(f.c.batch().targets.some(n=>!b.targets.some(t=>n.key===t.key)));
 const report=f.c.report({table:true});
 assert.equal(report.tree.exploration.groups[0].status,'protected');
 assert.equal(report.tree.exploration.pending.length,15);
 assert.equal(report.preview.backs.outgoing.length,0);
 assert.ok(report.tree.exploration.groups.some(g=>g.tested>=3));
});
test('implicit 18x5 migration retains all paths and timestamps; explicit balanced mode survives restart',t=>{
 const f=fixture(t,18,{preferences:{enabled:false}});
 const s=f.c.state();s.repair=null;
 const before=f.c.open(s,'steady',f.fronts.slice(0,18).map(n=>n.key),f.backs.slice(0,5).map(n=>n.key),BASE,'matrix');
 delete s.settings.preferences;f.store.meta('chain',s);
 f.now+=2*D;f.c.init(f.metadata());f.refresh();
 assert.equal(f.c.state().settings.preferences.budget,90);
 const next=f.c.batch();
 assert.ok(next.focus);assert.equal(next.targets.length,90);
 assert.deepEqual(next.targets.map(t=>t.key).sort(),before.targets.map(t=>t.key).sort());
 assert.ok(next.targets.every(t=>t.observationSince===BASE&&t.observationBatches.includes(before.id)));
 assert.equal(f.c.state().pending,null);
 f.c.configure({preferences:{enabled:false}});f.refresh();f.c.init(f.metadata());f.refresh();
 assert.ok(!f.c.batch().focus);assert.equal(f.c.state().settings.preferences.enabled,false);
});
test('only confirmed successful-control rounds count and no gap earns catch-up credit',async t=>{
 const f=fixture(t);await f.run(18);
 const s=f.c.state(),b=f.c.batch(),e=s.exploration.active.b0,initial=e.validMs;
 const rows=b.targets.map(n=>({...n,kind:'timeout'}));
 recordExploration(f.c,s,b,rows,f.now+D);
 assert.equal(e.validMs,initial);
 rows.find(t=>t.backKey==='b2').kind='success';
 recordExploration(f.c,s,b,rows,f.now+D+60000);
 assert.equal(e.validMs,initial);
 recordExploration(f.c,s,b,rows,f.now+D+60000);
 assert.equal(e.validMs,initial);
 f.store.meta('manualExclusions',{revision:1,items:[{scope:'global',startAt:f.now,endAt:null,undoRequestedAt:f.now}]});
 recordExploration(f.c,s,b,rows,f.now+D+120000);assert.equal(e.validMs,initial);
});
test('score uses best three, capped reliable paths and rolling seven-day availability',()=>{
 const e={hours:[{hour:Math.floor(BASE/H)-168,up:0,total:900},{hour:Math.floor(BASE/H),up:8,total:10}]};
 const rows=[0,0,0,1,2,3,99].map(v=>score({},v));
 assert.deepEqual(gradeExit(rows,e,BASE),{score:95,risk:0,goodCount:6,availability:.8,ranked:7});
 assert.equal(gradeExit(rows.slice(0,5),e,BASE).score,95);
 assert.equal(gradeExit([score({},5)],e,BASE).score,50);
 assert.equal(gradeExit([{...score({}),evaluationEligible:false}],e,BASE).score,null);
});
test('weekly competition needs time, sufficient independent coverage, a mature unlocked group and an available successor',async t=>{
 const f=fixture(t,18);await f.run(91);
 const c=f.c,s=c.state(),b=c.batch();
 const draft=startingPlan(c.report({table:true}));draft.groups[0].pinned=true;draft.groups[1].locked=[b.targets.find(t=>t.backKey==='b1').frontKey];
 c.configure({preferences:draft});f.refresh();
 const state=c.state(),x=state.exploration;
 f.now+=W;
 const ev={targets:b.targets.map(n=>score(n,n.backKey==='b3'?1:8)),backs:[],windowStart:f.now-H,windowEnd:f.now};
 c.evaluation=()=>ev;
 const eligible=f.fronts.map(n=>n.key);
 const view=()=>explorationView(state,state.focus.plan,eligible,f.now,ev);
 for(const [k,e] of Object.entries(x.active)){
  e.last=f.now;e.validMs=k==='b2'?W-1:W;e.hours=[{hour:Math.floor(f.now/H),up:60,total:60}];
  e.paths=Object.fromEntries(eligible.slice(0,k==='b4'?29:30).map(k=>[k,{samples:30}]));
  state.focus.next[k]=f.now+H;
 }
 assert.deepEqual(view().groups.map(g=>g.status),['fixed','fixed','protected','mature','testing']);
 assert.equal(view().out,'b3');
 x.active.b4.paths.f29={samples:30};
 assert.equal(view().out,'b4');
 state.testedBacks.push('b5');
 assert.equal(view().in,'b6');
 x.lastSwap=f.now-W+1;
 c.save(state);f.refresh();assert.ok(c.batch().backs.includes('b4'));
 f.now++;f.refresh();
 const after=c.state();
 assert.deepEqual(after.focus.plan.map(g=>g.key),['b0','b1','b2','b3','b6']);
 assert.equal(after.focus.plan[4].count,18);assert.equal(after.exploration.active.b6.validMs,0);
 assert.equal(c.batch().targets.length,72);assert.equal(after.pending.backs[0],'b6');
 assert.equal(after.exploration.history.b4.tested,30);
 f.refresh();assert.equal(c.state().exploration.lastSwap,f.now);
 assert.equal(s.settings.preferences.budget,90);
 assert.equal(f.store.db.prepare("SELECT count(*) n FROM chain_log WHERE kind='rotation'").get().n,1);
 f.store.meta('manualExclusions',{revision:1,items:[{id:'week',scope:'global',startAt:f.now-D,endAt:f.now-D+60000,undoRequestedAt:f.now}]});
 assert.ok(c.undoExclusions());
 assert.deepEqual(c.state().focus.plan.map(g=>g.key),['b0','b1','b2','b3','b4']);
 assert.equal(c.batch().targets.length,90);
 assert.equal(c.undoExclusions(),false);
 f.refresh();assert.ok(c.batch().backs.includes('b4'));
});
test('versioned memory gives an eligible returning front priority and never replaces admission recheck',async t=>{
 const f=fixture(t);await f.run(17);
 const c=f.c,s=c.state(),g=s.focus.plan[0],t0=c.pair(s,'f22',g.key);
 rememberScores(s,[score(t0,1)],f.now);
 syncResidencies(s,s.focus.plan.slice(1),f.now,0);
 syncResidencies(s,s.focus.plan,f.now+D,0);
 const pick=(now,reserved=[])=>{
  const queue=['f0','f22'];orderCandidates(c,s,{...g,rows:[]},queue,reserved,now);return queue[0];
 };
 assert.equal(pick(f.now+D),'f22');assert.equal(pick(f.now+D,['f0']),'f0');
 assert.equal(pick(f.now+91*D),'f0');
 s.fronts[22].configVersion='changed';assert.equal(pick(f.now+D),'f0');
 s.backs[0].configVersion='changed';syncResidencies(s,s.focus.plan,f.now+D,0);
 assert.deepEqual(s.exploration.active.b0.best,[]);
});
test('independent periods validate separately and explicit weighted mode survives restart',t=>{
 const f=fixture(t);
 for(const backRotationDays of [0,-1,1.5,91,'3'])assert.throws(()=>f.c.configure({backRotationDays}),/INVALID_CHAIN_SETTINGS/);
 f.c.configure({backRotationDays:14,backProtectionDays:10});f.refresh();
 assert.equal(f.c.report({table:true}).tree.exploration.due,BASE+14*D);
 f.c.configure({preferences:{enabled:true,budget:10,items:[{key:'b0',min:2,weight:1}]}});
 f.refresh();f.c.init(f.metadata());f.refresh();
 assert.equal(f.c.state().settings.preferences.groups,undefined);
 assert.equal(f.c.state().focus.plan[0].count,10);
});

test('real one-hour scoring admits the replacement one verified front at a time after protection',async t=>{
 const f=fixture(t,2);f.fronts=f.fronts.slice(0,2);
 await f.run(78);
 const s=f.c.state(),before=f.c.batch();
 const x=s.exploration;
 x.lastSwap=f.now-W;
 for(const [key,e] of Object.entries(x.active)){
  e.validMs=key==='b2'?W:W-2*H;
  e.since=f.now-e.validMs;
 }
 s.testedBacks.push('b5');
 f.c.save(s);
 const preview=f.c.report({table:true});
 assert.equal(preview.tree.exploration.out,'b2');
 assert.equal(preview.tree.exploration.in,'b6');
 assert.equal(preview.preview.backs.incoming[0].key,'b6');
 await f.run(1);
 const first=f.c.batch();
 assert.equal(first.targets.filter(n=>n.backKey==='b6').length,1);
 assert.equal(first.targets.filter(n=>n.backKey==='b2').length,0);
 assert.equal(first.targets.filter(n=>before.targets.some(v=>v.key===n.key)).length,8);
 assert.equal(f.store.meta('chainRound').targets,9);
 await f.run(2);
 assert.equal(f.c.batch().targets.length,10);
 assert.equal(f.c.report({table:true}).tree.exploration.groups.find(g=>g.key==='b6').status,'protected');
});

test('30 failed natural rounds replace just one path after verification, preserving other observations and normal due time',async t=>{
 const f=fixture(t,3,{rotationMs:D});await f.run(17);
 const before=f.c.batch(),path=before.targets[0],due=f.c.state().focus.next[path.backKey];
 f.fail=t=>t.key===path.key;
 await f.run(29);f.refresh();assert.equal(f.c.state().pending,null);
 await f.run(1);f.refresh();assert.equal(f.c.state().pending?.outgoing,path.key);
 await f.run(1);
 const b=f.c.batch();assert.equal(b.targets.length,15);
 assert.ok(!b.targets.some(t=>t.key===path.key));
 assert.equal(b.targets.filter(t=>before.targets.some(r=>r.key===t.key&&r.observationSince===t.observationSince)).length,14);
 assert.equal(f.c.state().focus.next[path.backKey],due);
 const event=f.c.report().logs.find(n=>n.kind==='rotation');
 assert.equal(event.evaluation.failures,30);
 assert.equal(event.backKey,path.backKey);
});
test('failed recheck retains an incumbent, and locked paths or a recovering path cannot be removed',async t=>{
 const f=fixture(t,3,{rotationMs:D});await f.run(17);
 const path=f.c.batch().targets[0];f.fail=t=>t.key===path.key;
 await f.run(30);f.reject=true;await f.run(1);
 assert.ok(f.c.batch().targets.some(t=>t.key===path.key));
 const p=startingPlan(f.c.report({table:true}));p.groups.find(g=>g.key===path.backKey).locked.push(path.frontKey);
 f.c.configure({preferences:p});f.reject=false;await f.run(2);f.refresh();
 assert.equal(f.c.state().pending,null);assert.ok(f.c.batch().targets.some(t=>t.key===path.key));
 f.fail=null;await f.run(1);assert.equal(f.c.state().focus.early.paths[path.key],undefined);
});
test('multi-exit outage suspends replacements, success restarts the six hour clock and non-fixed exit alone can leave',async t=>{
 const f=fixture(t,3,{rotationMs:D});await f.run(17);
 f.fail=t=>['b0','b1'].includes(t.backKey);
 await f.run(33);f.refresh();
 assert.equal(f.c.state().focus.early.shared,true);assert.equal(f.c.state().pending,null);
 f.fail=t=>t.backKey==='b0';await f.run(30);
 const p=startingPlan(f.c.report({table:true}));p.groups[0].pinned=true;f.c.configure({preferences:p});
 await f.run(331);f.refresh();
 assert.equal(f.c.state().focus.early.exits.b0.count,361);
 assert.equal(f.c.report({table:true}).tree.exploration.groups[0].outageMinutes,360);
 assert.equal(f.c.state().pending,null);assert.ok(f.c.batch().backs.includes('b0'));
 f.fail=null;await f.run(1);assert.equal(f.c.state().focus.early.exits.b0,undefined);
 f.fail=t=>t.backKey==='b1';await f.run(360);f.refresh();assert.ok(f.c.batch().backs.includes('b1'));
 await f.run(1);f.refresh();assert.ok(!f.c.batch().backs.includes('b1'));
 assert.equal(f.c.state().focus.plan.length,5);
 assert.equal(f.c.state().pending.backs[0],'b5');
 assert.ok(f.c.state().cooldown.back.b1>f.now);
});

test('concurrent eligible failures keep the in-flight recheck stable across metadata refresh',async t=>{
 const f=fixture(t,3,{rotationMs:D});await f.run(17);
 const bad=f.c.batch().backs.slice(0,2).map(k=>f.c.batch().targets.find(t=>t.backKey===k).key);
 f.fail=t=>bad.includes(t.key);
 await f.run(32);
 assert.equal(f.c.batch().targets.filter(t=>bad.includes(t.key)).length,0);
});

test('retry after a failed admission first samples the incumbent and does not credit the skipped round',async t=>{
 const f=fixture(t,3,{rotationMs:D});await f.run(17);
 const path=f.c.batch().targets[0];f.fail=t=>t.key===path.key;
 f.reject=true;await f.run(31);f.refresh();
 assert.equal(f.c.state().pending,null);
 assert.equal(f.c.state().focus.early.paths[path.key].count,30);
 f.reject=false;await f.run(1);assert.equal(f.c.state().focus.early.paths[path.key].count,31);
 await f.run(1);assert.ok(!f.c.batch().targets.some(t=>t.key===path.key));
});
test('a failing common front has priority and invalid, changed or interrupted evidence cannot trigger an exit',async t=>{
 const f=fixture(t,3,{rotationMs:D});await f.run(17);
 const s=f.c.state(),b=f.c.batch();
 const link=(i,j)=>({...f.c.pair(s,'f'+j,'b'+i),observationSince:f.now});
 const targets=[0,1,2].flatMap(i=>[i?1:0,2,3].map(j=>link(i,j)));
 const batch={...b,targets};
 const round=()=>recordChainFailures(f.c,s,batch,targets.map(t=>({...t,kind:['f0','f1'].includes(t.frontKey)?'timeout':'success'})),f.now+=60000);
 for(let i=0;i<30;i++)round();
 const plan=()=>chainFailures(f.c,s,batch,f.now);
 assert.equal(plan().paths.size,3);
 assert.equal([...plan().paths.values()][0].frontKey,'f1');
 targets[0].configVersion='changed';round();assert.ok(!plan().paths.has('b0'));
 f.now+=300000;round();assert.equal(plan().paths.size,0);
 for(let i=0;i<29;i++)round();
 assert.equal(plan().paths.size,3);
 f.store.meta('manualExclusions',{revision:1,items:[]});
 assert.equal(plan().paths.size,0);
 round();assert.equal(plan().paths.size,0);
 s.sourceError='offline';round();assert.equal(s.focus.early,undefined);
});
