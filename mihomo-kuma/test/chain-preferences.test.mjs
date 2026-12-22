import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultBook} from '../rule-model.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainPool} from '../chain-pool.mjs';
import {ChainStore} from '../chain-store.mjs';
import {preferences,quotas,trackChoice,selectedBack} from '../chain-preferences.mjs';
import {pathSuffix} from '../path-policy.mjs';
import {fixture,now} from './export-fixture.mjs';
import {selectExport} from '../export-selection.mjs';
import {ExportManager} from '../export-manager.mjs';
import {digest} from '../core.mjs';

const minute=60000,hour=60*minute;
const nodes=(kind,count)=>Array.from({length:count},(_,i)=>({key:kind+i,sourceId:kind,name:kind+i,configVersion:kind+i+'v'}));
const pref={enabled:true,budget:5,explore:0,items:[{key:'b0',min:2,weight:3},{key:'b1',min:2,weight:2}]};
function simulation(t){
 const store=new ChainStore(':memory:');t.after(()=>store.close());
 const f={at:now,store,fronts:nodes('f',40),backs:nodes('b',7)};
 const clock=()=>f.at;
 store.start(f.at);
 const campaign=f.c=new ChainCampaign(store,{clock,settings:{rotationMs:hour}});
 const metadata=()=>({unified:true,selected:[],fronts:f.fronts,backs:f.backs,qualified:f.fronts.map(n=>({...n,at:f.at}))});
 campaign.init(metadata());
 campaign.configure({preferences:pref});
 f.refresh=()=>campaign.updateMetadata(metadata());
 const transport={ensure:async targets=>{f.last=targets;},verify:async t=>{
   if(f.fail&&!t.backKey)throw Error('fixture');
   return {ip:'192.0.2.1'};
 },sample:async t=>({up:true,phase:'evidence',code:'HTTP_204_VERIFIED',ping:t.frontKey==='f0'?20:60,startedAt:f.at,detectedAt:f.at,completedAt:f.at})};
 const pool=new ChainPool({store,campaign,transport,clock,beforeRecheckCommit:f.refresh});
 f.run=async(count=1)=>{
  for(let i=0;i<count;i++){
   f.at+=minute;store.touch(f.at);f.refresh();
   const result=await pool.runRound();
   assert.equal(result.error,null);
   assert.ok(result.targets<=campaign.state().settings.preferences.budget);
  }
 };
 return f;
}

test('weighted groups independently finish multi-seat rotation while new paths remain protected',async t=>{
 const f=simulation(t);
 const book=defaultBook();book.plans[0].chainNormalPercent=50;f.store.meta('ruleBook',book);
 await f.run(62);const before=f.c.batch();
 await f.run(10);
 const after=f.c.report();
 assert.deepEqual(after.focus.normal.groups.map(g=>[g.capacity,g.quota,g.used]),[[3,2,2],[2,1,1]]);
 assert.equal(after.batch.targets.filter(n=>!before.targets.some(t=>t.key===n.key)).length,3);
});
test('manual guarantees, weighted seats, exploration and strict validation',()=>{
 const backs=nodes('b',7),keys=backs.map(b=>b.key);
 const p=preferences({...pref,budget:25,explore:5},backs);
 const q=quotas(p,keys);
 assert.deepEqual(q.map(n=>n.count),[12,8,2,2,1]);
 for(const input of [{budget:121},{budget:3},{items:[]},{items:[pref.items[0],pref.items[0]]},{items:[{key:'b0',min:1,weight:6}]}])
  assert.throws(()=>preferences({...pref,...input},backs),/INVALID_CHAIN_SETTINGS/);
 assert.deepEqual(quotas(p,[]),[]);
});

test('recognizes only generated exits and accounts for continuous client selections without offline time',()=>{
 const backs=nodes('b',3),name='出口｜重名'+pathSuffix('exit:b1'),group={now:name,all:[name]};
 assert.equal(selectedBack({'链式出口':group},backs),'b1');
 assert.equal(selectedBack({'链式出口':group,'链式出口（2）':group},backs),null);
 assert.equal(selectedBack({'链式出口':{all:['重名'],now:'重名'}},backs),null);
 const choice={client:'verge',key:'b1',status:'observing'};
 let history;
 for(let i=0;i<15;i++)history=trackChoice(history,choice,now+i*minute);
 assert.deepEqual(history.recent,[]);
 history=trackChoice(history,choice,now+15*minute);
 assert.equal(history.status,'active');
 history=trackChoice(history,{client:'verge',status:'offline'},now+hour);
 assert.equal(history.recent[0].key,'b1');
 history=trackChoice(history,{...choice,key:'b2'},now+hour+minute);
 assert.equal(history.lastActive,'b1');
 assert.equal(history.buckets[0].ms,15*minute);
 assert.equal(quotas({...pref,client:'verge',items:[]},['b1','b2'],history)[0].count,5);
});

test('sparse pool grows within budget and retains independent sample histories on restart, removal and return to balanced',async t=>{
 const f=simulation(t);await f.run(6);
 const b=f.c.batch();assert.equal(b.targets.length,5);
 assert.equal(b.fronts.length,3);assert.equal(b.backs.length,2);
 const report=new ChainCampaign(f.store,{clock:()=>f.at}).report({window:'6h',table:true});
 assert.equal(report.preview.kind,'focus');
 assert.deepEqual(report.evaluation.backs.map(n=>n.partners).sort(),[2,3]);
 assert.equal(Math.max(...report.evaluation.targets.map(t=>t.samples)),5);
 f.backs.splice(1,1);f.refresh();
 assert.deepEqual(f.c.batch().backs,['b0']);
 assert.ok(f.c.batch().targets.every(t=>t.observationSince<f.at));
 f.c.configure({preferences:{...pref,enabled:false}});f.refresh();
 assert.ok(!f.c.batch().focus);assert.equal(f.c.batch().backs.length,5);
 assert.equal(f.c.batch().targets.length,f.c.batch().fronts.length*5);
});

test('full pool spends a single outgoing seat on recheck, preserves on failure and rotates only one path on success',async t=>{
 const f=simulation(t);await f.run(63);
 const before=f.c.batch();
 f.fail=true;await f.run();
 assert.equal(f.last.filter(t=>!t.backKey).length,1);
 assert.equal(f.c.batch().id,before.id);
 f.fail=false;await f.run();
 const after=f.c.batch();
 assert.equal(after.targets.length,5);
 assert.equal(after.targets.filter(t=>before.targets.some(a=>a.key===t.key)).length,4);
 assert.deepEqual(after.backs.sort(),before.backs.sort());
 assert.equal(after.targets.filter(t=>t.observationSince===f.at).length,1);
});

test('one back may monitor more than 24 independent fronts without crossing the hard cap',async t=>{
 const f=simulation(t);f.c.configure({preferences:{...pref,budget:30,items:pref.items.slice(0,1)}});
 await f.run(31);
 assert.equal(f.c.batch().fronts.length,30);assert.equal(f.c.batch().targets.length,30);
});

function ranked(){
 const {data,evidence}=fixture(),chain=evidence.chain;
 chain.batch.targets=[];chain.ranking.targets=[];
 for(const [b,risks] of [['b1',[1,2,4]],['b2',[5,2,1]]])for(const [i,riskScore] of risks.entries()){
  const f='f'+(i+1);
  const row={frontKey:f,backKey:b,key:digest(['chain-link-v1','s',f,'b',b]),configVersion:digest(['v1','v1'])};
  chain.batch.targets.push(row);
  chain.ranking.targets.push({...row,riskScore,rankingEligible:true,samples:100,p95:[120,40,100][i]});
 }
 return {data,evidence};
}
const settings={routingMode:'per-back',independent:true,perBackLimit:1,pinBacks:['b1','b2'],backLimit:2};
test('independent export strictly gates current evidence, group caps, diversity, latency and pins',()=>{
 const {data,evidence}=ranked();
 const rows=opts=>selectExport(data,evidence,{...settings,...opts},now);
 assert.deepEqual(rows().selected.map(n=>n.id),['f1::b1','f3::b2']);
 assert.deepEqual(rows({pathRules:{b1:{limit:1,by:'latency'}}}).selected.map(n=>n.id),['f2::b1','f3::b2']);
 data.sources.s.nodes[2].sourceId='new';
 for(const row of [...evidence.chain.batch.targets,...evidence.chain.ranking.targets])if(row.frontKey==='f3')row.key=digest(['chain-link-v1','new','f3','b',row.backKey]);
 assert.deepEqual(rows({perBackLimit:2,diverse:true}).selected.filter(n=>n.backKey==='b1').map(n=>n.frontKey),['f1','f3']);
 assert.ok(rows({pinPairs:['f4::b1']}).errors.length);
 assert.ok(rows({pinPairs:['f1::b1','f2::b1']}).errors.length);
 evidence.chain.ranking.targets[0].rankingEligible=false;
 assert.ok(!rows().selected.some(n=>n.id==='f1::b1'));
});

test('automatic replacement needs two spaced confirmations while a valid incumbent exists',async()=>{
 const {data,evidence}=ranked();let at=now;
 const m=await new ExportManager('.',{target:'concord',clock:()=>at,library:()=>data,evidence:()=>evidence,
  vault:{read:async()=>({}),write:async()=>{}},validate:async()=>{},publish:async()=>{}}).init();
 await m.draft({settings:{...settings,confirmChanges:true}});
 const p=await m.prepare();assert.deepEqual(p.public.errors,[]);await m.generate(p.public.token);
 evidence.chain.ranking.targets[1].riskScore=0;
 await m.run();assert.equal(m.automation().result,'confirming');
 at+=minute;await m.run();assert.equal(m.automation().result,'published');
 assert.ok(m.state.last.selected.some(n=>n.id==='f2::b1'));
});

test('an exclusion withdraws only affected sparse paths and cannot create a Cartesian product',async t=>{
 const f=simulation(t);await f.run(5);
 const b=f.c.batch();await f.run();
 f.store.meta('manualExclusions',{revision:1,items:[{id:'one',scope:'global',startAt:b.startedAt,endAt:b.startedAt+1,undoRequestedAt:f.at}]});
 assert.ok(f.c.undoExclusions());
 assert.equal(f.c.batch().targets.length,4);
 assert.ok(f.c.batch().focus);
 assert.equal(f.c.undoExclusions(),false);
});

test('switching client or losing a source never admits unverified replacement pairs',async t=>{
 const f=simulation(t);await f.run(5);
 f.c.configure({preferences:{...pref,items:[],client:'flclash'}});
 f.refresh();assert.equal(f.c.batch().targets.length,5);
 f.backs=[];f.refresh();assert.equal(f.c.batch().targets.length,0);
 assert.deepEqual(f.c.recheckTargets(),[]);
});

test('a group without alternatives never delays another back and cannot publish a missing preference',async t=>{
 const f=simulation(t);f.fronts=f.fronts.slice(0,3);
 f.c.configure({preferences:{...pref,budget:7,items:[{key:'b0',min:5,weight:5},{key:'b1',min:2,weight:1}]}});
 await f.run(8);
 assert.equal(f.c.batch().targets.filter(r=>r.backKey==='b1').length,2);
 const {data,evidence}=ranked();
 assert.ok(selectExport(data,evidence,{...settings,pinBacks:['b3']},now).errors.length);
});
import {startingPlan,donors,assigned} from '../stability-web/tree-plan.mjs';
const planOf=f=>startingPlan(f.c.report({window:'6h',table:true}));
test('tree validates locked paths, budget, transfers and stale edits before changing settings',async t=>{
 const f=simulation(t);await f.run(6);
 const p=planOf(f),[a,b]=p.groups;
 a.pinned=false;b.pinned=false;
 assert.equal(assigned(p.groups),5);
 const donor=donors(p.groups,b.key)[0];
 assert.equal(donor.key,a.key);
 b.count++;
 assert.throws(()=>f.c.configure({preferences:p}),/INVALID_CHAIN_SETTINGS/);
 donor.count--;a.locked=['f0','f1'];
 assert.deepEqual(donors(p.groups,b.key),[]);
 assert.throws(()=>f.c.configure({preferences:{...p,omit:[[a.key,'f0']]}}),/INVALID_CHAIN_SETTINGS/);
 f.c.configure({preferences:p});
 assert.throws(()=>f.c.configure({preferences:p}),/CHAIN_TREE_CHANGED/);
 assert.deepEqual(planOf(f).groups,p.groups);
 f.refresh();assert.deepEqual(planOf(f).groups,p.groups);
 assert.equal(f.c.batch().targets.length,4);
 await f.run();assert.equal(f.c.batch().targets.length,5);
});
test('tree reserves a nominated front through failure, preserves locks and excludes a path only for its back',async t=>{
 const f=simulation(t);await f.run(6);
 const p=planOf(f),[a,b]=p.groups;
 a.locked=['f1','f20'];p.omit=[[a.key,'f0']];
 b.pinned=false;b.locked=['f0'];
 f.c.configure({preferences:p});f.refresh();
 const paths=key=>f.c.batch().targets.filter(n=>n.backKey===key).map(n=>n.frontKey);
 assert.equal(f.c.report({window:'6h',table:true}).tree.scheduled.front,'f20');
 assert.ok(!paths(a.key).includes('f20'));
 f.fail=true;await f.run();f.fail=false;
 await f.run(3);
 assert.equal(paths(a.key).length,2);
 assert.ok(paths(b.key).includes('f0'));
 await f.run(62);assert.ok(paths(a.key).includes('f20'));
 const next=planOf(f);next.groups[0].count=2;
 f.c.configure({preferences:next});await f.run(65);
 assert.deepEqual(paths(a.key).sort(),['f1','f20']);
 assert.ok(paths(b.key).includes('f0'));
 assert.equal(f.c.batch().targets.length,4);
});
test('tree protects new backs beyond a front cycle and restores missing pinned sources through recheck',async t=>{
 const f=simulation(t);await f.run(6);
 const p=planOf(f),[a,b]=p.groups;b.pinned=false;
 f.c.configure({preferences:p});f.refresh();
 const missing=f.backs.shift();f.refresh();
 assert.equal(planOf(f).groups[0].key,a.key);
 assert.ok(!f.c.batch().backs.includes(a.key));
 f.backs.unshift(missing);f.refresh();
 assert.equal(f.c.state().pending.backs[0],a.key);
 await f.run(61);
 assert.equal(planOf(f).groups[0].key,a.key);
 assert.equal(planOf(f).groups[1].key,b.key);
 assert.equal(f.c.batch().targets.filter(t=>t.backKey===a.key).length,3);
});
test('tree follows the last stable choice in a single rotating slot even after an earlier choice',async t=>{
 const f=simulation(t);await f.run(6);
 const p=planOf(f);p.client='verge';p.groups[1].pinned=false;
 f.c.configure({preferences:p});f.refresh();
 for(const key of ['b2','b3']){
  const s=f.c.state();
  s.focus.follow={client:'verge',recent:[{key:'b2'},{key:'b3'}],lastActive:key};
  f.c.save(s);f.refresh();
  assert.deepEqual(planOf(f).groups.map(n=>n.key),['b0',key]);
 }
});
test('monitored pins use the live chain identity and version, only in the chosen draft',async()=>{
 const {data,evidence}=ranked();
 const create=target=>new ExportManager('.',{target,library:()=>data,evidence:()=>evidence,clock:()=>now,
  vault:{read:async()=>({}),write:async()=>{}},publish:async()=>assert.fail('draft published')}).init();
 const m=await create('concord'),other=await create('mihomo');
 const front=data.sources.s.nodes[0];front.chainKey=front.key;front.key='ordinary';
 const action={target:'concord',action:'pin-monitored',frontKey:'f1',backKey:'b1',version:digest(['v1','v1'])};
 await m.draft({settings:{...settings,perBackLimit:2}});
 await m.draft(action);await m.draft(action);
 assert.deepEqual(m.current().pinPairs,['ordinary::b1']);
 assert.equal(m.current().perBackLimit,2);
 assert.deepEqual(other.current().pinPairs,[]);
 assert.equal(m.publishedLast,null);
 const view=(await m.prepare()).public;
 assert.deepEqual(view.monitoredBacks[0],{key:'b1',count:3,ranked:3});
 assert.deepEqual(view.priorPaths,[]);
 await assert.rejects(other.draft(action),/EXPORT_INVALID_TARGET/);
 await assert.rejects(m.draft({...action,version:'old'}),/EXPORT_INVALID_SETTINGS/);
 front.present=false;
 await assert.rejects(m.draft(action),/EXPORT_INVALID_SETTINGS/);
 front.present=true;evidence.chain.batch.targets.shift();
 await assert.rejects(m.draft(action),/EXPORT_INVALID_SETTINGS/);
});
