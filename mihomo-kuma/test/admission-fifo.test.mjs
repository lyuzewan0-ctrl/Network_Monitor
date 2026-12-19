import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState,WEEK} from '../geolocation.mjs';
import {trustedExit,admissionQueue,preAdmissionKeys,syncFrontFifo,ADMISSION} from '../admission.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {earlyState} from '../early-rotation.mjs';
const now=1800000000000;
const node=(key,region='OTHER')=>({key,name:key,id:key,sourceId:'s',configVersion:'v',region});
function result(n,region='US',at=now){return {valid:{nodeKey:n.key,sourceId:n.sourceId,configVersion:n.configVersion,ip:'8.8.8.8',region,source:'fixture',queriedAt:at,verifiedAt:at}};}
function fixture(t){const store=new StabilityStore(':memory:');t.after(()=>store.close());store.start(now);const r=new Rotation(store);r.configure({regionRules:{HK:{enabled:true,limit:1,mode:'limit',slots:1}}});const nodes=Array.from({length:25},(_,i)=>node('n'+i));
 const s=r.state();s.currentProfile='p';s.lastStartedAt=now;s.profiles.p={active:{},queue:nodes.map(n=>n.key),nodes:Object.fromEntries(nodes.map(n=>[n.key,n]))};s.nextDue=now+1000;r.save(s);store.meta('geolocation',{enabled:true,useLookup:true,overrides:{},results:{},cache:{},jobs:[],claim:null});return {store,r,nodes,geo:new Geolocation(store,{admissionPlan:(s,now)=>r.expectedAdmission(s,now)})};}
test('trusted exit rejects stale, future, mismatched identity/source/version and manual OTHER; cached candidates beyond the query window preserve ordinary FIFO',()=>{
 const n=node('a'),g={results:{a:result(n)},overrides:{a:'OTHER'},useLookup:true};assert.ok(trustedExit(n,g,now));
 for(const change of [{nodeKey:'b'},{sourceId:'other'},{configVersion:'old'},{verifiedAt:now-WEEK},{queriedAt:now+1},{region:'OTHER'},{ip:'bad'}]){const bad=structuredClone(g);Object.assign(bad.results.a.valid,change);assert.equal(trustedExit(n,bad,now),false);}
 const q=Array.from({length:30},(_,i)=>'q'+i),nodes=Object.fromEntries(q.map(k=>[k,node(k)]));g.results={q1:result(nodes.q1),q20:result(nodes.q20)};const before=[...q];assert.deepEqual(admissionQueue(q,nodes,g,now),q);assert.deepEqual(q,before);
});
test('pre-admission is on demand, bounded and uses one scheduled job; failures keep FIFO and never expand the selected group',async t=>{
 const f=fixture(t),before=f.r.state().profiles.p.queue;let calls=[];
 const deps={now:()=>now,token:async()=>'fixture',resolveNode:async j=>f.nodes.find(n=>n.key===j.key),openSession:async n=>({lookupSelf:true,requestJSON:async()=>{calls.push(n.key);if(n.key==='n0')throw Error('query_failed');return {ip:'8.8.8.8',country_code:'US'};},close:async()=>{}})};
 await f.geo.tick(deps);assert.deepEqual(calls,['n0']);await f.geo.tick(deps);assert.deepEqual(calls,['n0','n1']);assert.deepEqual(f.r.state().profiles.p.queue,before);
 assert.equal(geoState(f.store).results.n0.nextAt,now+3600000);
 for(let i=0;i<25;i++)await f.geo.tick(deps);assert.equal(calls.length,5);assert.equal(new Set(calls).size,5);assert.ok(calls.length<=ADMISSION.lookahead);
 const s=f.r.state();s.profiles.p.active=Object.fromEntries(Array.from({length:45},(_,i)=>['active'+i,{enteredAt:now}]));s.nextDue=now+2*ADMISSION.leadMs;assert.deepEqual(preAdmissionKeys(s,geoState(f.store),{incoming:[]},now),[]);
});
test('preverified admission reuses result with no immediate query, recomputes quotas on region/version changes',async t=>{
 const f=fixture(t),g=geoState(f.store);g.results.n0=result(f.nodes[0],'HK');g.results.n1=result(f.nodes[1],'HK');g.results.n2=result(f.nodes[2],'US');for(const n of f.nodes.slice(3,6))g.results[n.key]=result(n);f.store.meta('geolocation',g);
 f.r.sync({profile:'p',nodes:f.nodes,multiSource:true},[],now);
 assert.deepEqual(Object.keys(f.r.state().profiles.p.active),['n0','n2','n3','n4','n5']);
 const kuma={pauseExcept:async()=>{},ensure:async k=>({id:Number(k.slice(1))+1})};await f.r.apply(()=>{},()=>now);
 const s=f.r.state();s.enabled=false;f.r.save(s);let requests=0;
 await f.geo.tick({now:()=>now,token:async()=>{requests++;throw Error('UNEXPECTED');}});assert.equal(requests,0);
 const changed=geoState(f.store);changed.results.n1.valid.region='US';for(const n of f.nodes.slice(6,10))changed.results[n.key]=result(n);s.roundAdmissions=0;f.r.save(s);f.store.meta('geolocation',changed);f.r.sync({profile:'p',nodes:f.nodes,multiSource:true},[],now);assert.ok(f.r.state().profiles.p.active.n1);
 changed.results.n1.valid.configVersion='old';f.store.meta('geolocation',changed);await f.r.apply(()=>{},()=>now);assert.equal(f.r.state().profiles.p.active.n1,undefined);assert.equal(f.r.state().profiles.p.queue[0],'n1');
});
test('admission expiry before local membership commits cancels entry and preserves waiting order',async t=>{
 const f=fixture(t),g=geoState(f.store);for(const n of f.nodes.slice(0,5))g.results[n.key]=result(n);g.results.n0=result(f.nodes[0],'US',now-WEEK+100);f.store.meta('geolocation',g);f.r.sync({profile:'p',nodes:f.nodes,multiSource:true},[],now);
 assert.ok(f.r.state().profiles.p.active.n0);let time=now;const kuma={pauseExcept:async()=>{},ensure:async()=>{time=now+101;return {id:1};}};await f.r.apply(()=>{time=now+101;},()=>time);
 assert.equal(f.r.state().profiles.p.active.n0,undefined);assert.equal(f.r.state().profiles.p.queue[0],'n0');assert.equal(f.r.state().pending,null);
});

test('vacancy selects the original FIFO group; pending head blocks later cached nodes and survives restart',async t=>{
 const f=fixture(t),before=f.r.state().profiles.p.queue,g=geoState(f.store);
 for(const n of f.nodes.slice(1))g.results[n.key]=result(n);f.store.meta('geolocation',g);
 const live={profile:'p',nodes:f.nodes,multiSource:true};f.r.sync(live,[],now);
 assert.deepEqual(Object.keys(f.r.state().profiles.p.active),[]);assert.deepEqual(f.r.state().profiles.p.queue,before);
 const restarted=new Rotation(f.store),plan=restarted.candidatePlan(restarted.state(),now);
 assert.deepEqual(plan.incoming,['n0','n1','n2','n3','n4']);assert.deepEqual(preAdmissionKeys(restarted.state(),g,plan,now),['n0']);
 g.results.n0={error:'query_failed',nextAt:now+3600000};f.store.meta('geolocation',g);f.r.sync(live,[],now+1);
 assert.deepEqual(Object.keys(f.r.state().profiles.p.active),[]);assert.deepEqual(f.r.state().profiles.p.queue,before);
 g.results.n0=result(f.nodes[0]);f.store.meta('geolocation',g);f.r.sync(live,[],now+2);
 assert.deepEqual(Object.keys(f.r.state().profiles.p.active),plan.incoming);assert.equal(f.r.state().profiles.p.queue[0],'n5');
});

test('quota and cooldown exclusions remain valid but never exclude solely for missing proof',t=>{
 const f=fixture(t),s=f.r.state(),g=geoState(f.store);s.profiles.p.nodes.n0.region='HK';s.regionRules.HK.limit=0;earlyState(s).cooldowns.n1=now+1000;f.r.save(s);
 g.results.n6=result(f.nodes[6]);f.store.meta('geolocation',g);
 assert.deepEqual(f.r.candidatePlan(f.r.state(),now).incoming,['n2','n3','n4','n5','n6']);
 assert.deepEqual(preAdmissionKeys(f.r.state(),g,f.r.candidatePlan(f.r.state(),now),now),['n2','n3','n4','n5']);
});

test('wrong-source cached region cannot incorrectly skip an unverified FIFO head',t=>{
 const f=fixture(t),s=f.r.state(),g=geoState(f.store);s.regionRules.HK.limit=0;f.r.save(s);
 g.results.n0=result(f.nodes[0],'HK');g.results.n0.valid.sourceId='removed-source';f.store.meta('geolocation',g);
 assert.equal(f.r.candidatePlan(f.r.state(),now).incoming[0],'n0');
 assert.equal(preAdmissionKeys(f.r.state(),g,f.r.candidatePlan(f.r.state(),now),now)[0],'n0');
});

for(const kind of ['normal','early'])test(`${kind} exchange waits for selected FIFO attempts and admits a completed timeout`,async t=>{
 t.mock.method(Date,'now',()=>now);
 const f=fixture(t),s=f.r.state(),p=s.profiles.p,g=geoState(f.store);
 for(let i=0;i<45;i++){const n=node('active'+i,'US');p.nodes[n.key]=n;p.active[n.key]={enteredAt:now-86400000,observeUntil:now,pinned:false};}
 s.lastRoundAt=now;s.nextDue=kind==='normal'?now:now+86400000;s.regionRules={};
 earlyState(s).evidence.active0={count:60,firstAt:now-3600000,lastAt:now,peerHealthyRounds:3};f.r.save(s);
 // Scoring is independently covered by the real-history rotation tests. Here
 // isolate FIFO, proof gating, geo scheduling and roster transaction together.
 t.mock.method(f.r,'scores',state=>Object.entries(state.profiles.p.active).map(([key,e])=>({...state.profiles.p.nodes[key],...e,eligible:kind==='normal',riskScore:1,samples:1440,p95:100})));
 for(const n of f.nodes.slice(1))g.results[n.key]=result(n);f.store.meta('geolocation',g);
 const before=structuredClone(f.r.state()),kuma={pauseExcept:async()=>{},ensure:async()=>({id:1})};
 const finish=()=>kind==='normal'?f.r.finishRound({now,healthyKeys:Object.keys(p.active)}):f.r.finishEarly({now,onProgress:()=>{}});
 assert.equal(await finish(),false);assert.deepEqual(f.r.state().profiles.p.active,before.profiles.p.active);assert.deepEqual(f.r.state().profiles.p.queue,before.profiles.p.queue);assert.equal(f.r.state().nextDue,before.nextDue);
 const view=f.r.preview(f.r.state(),now);assert.equal(view.incoming[0].key,'n0');assert.equal(view.incoming[0].admissionVerified,false);assert.equal(view.reason,'verification_pending');assert.equal(view.count,0);
 let calls=[];await f.geo.tick({now:()=>now,token:async()=>'fixture',resolveNode:async j=>f.nodes.find(n=>n.key===j.key),openSession:async n=>({lookupSelf:true,requestJSON:async()=>{calls.push(n.key);throw Error('request_timeout');},close:async()=>{}})});
 assert.deepEqual(calls,['n0']);const latest=f.r.state();latest.retryAt=null;f.r.save(latest);
 assert.equal(await finish(),true);assert.ok(f.r.state().profiles.p.active.n0);assert.equal(Object.keys(f.r.state().profiles.p.active).length,45);
});
test('front FIFO initializes by entry and stable identity; rename/config refresh do not reorder; exit and reentry append; persistent across restart',t=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),'front-fifo-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'test.sqlite');let store=new StabilityStore(file),r=new Rotation(store),s=r.state();s.currentProfile='p';s.profiles.p={active:{b:{enteredAt:10},a:{enteredAt:10},c:{enteredAt:20}},nodes:{a:node('a'),b:node('b'),c:node('c')},queue:[]};r.save(s);assert.deepEqual(r.state().profiles.p.frontFifo,['a','b','c']);
 s=r.state();s.profiles.p.nodes.a.name='renamed';s.profiles.p.active.a.enteredAt=99;r.save(s);assert.deepEqual(r.state().profiles.p.frontFifo,['a','b','c']);
 store.close();store=new StabilityStore(file);r=new Rotation(store);assert.deepEqual(r.state().profiles.p.frontFifo,['a','b','c']);s=r.state();delete s.profiles.p.active.b;r.save(s);s=r.state();s.profiles.p.active.b={enteredAt:100};r.save(s);assert.deepEqual(r.state().profiles.p.frontFifo,['a','c','b']);store.close();
});
test('chain selection follows ordinary FIFO rather than score, skips members/cooldown/unqualified without reordering, removal only cancels candidate status',t=>{
 const store=new ChainStore(':memory:');t.after(()=>store.close());store.start(now);const campaign=new ChainCampaign(store,{clock:()=>now});
 const fronts=['a','b','c','d'].map(k=>node(k)),backs=Array.from({length:9},(_,i)=>node('back'+i));campaign.init({fronts,backs,selected:['a']});
 const s=campaign.state();campaign.open(s,'back_screen',['a'],backs.map(n=>n.key),now,'fixture');campaign.save(s);
 const qualified=['c','b','a'].map((key,i)=>({key,at:now,configVersion:'v',score:i}));const meta={unified:true,fronts,backs,qualified,frontQueue:['a','b','c','d'].map(key=>({key}))};campaign.updateMetadata(meta);assert.deepEqual(campaign.candidateFronts(),['a','b','c']);
 let report=campaign.report();assert.equal(report.frontQueue[0].skipReason,'current_member');assert.equal(report.frontQueue[3].skipReason,'ordinary_unqualified');
 const state=campaign.state();state.cooldown.front.b=now+1000;campaign.save(state);assert.equal(campaign.report().frontQueue[1].skipReason,'cooldown');
 const batch=campaign.batch();campaign.updateMetadata({...meta,frontQueue:meta.frontQueue.filter(n=>n.key!=='a'),qualified:qualified.filter(n=>n.key!=='a')});assert.equal(campaign.batch().id,batch.id);assert.deepEqual(campaign.batch().fronts,['a']);assert.deepEqual(campaign.candidateFronts(),['b','c']);
 campaign.updateMetadata({...meta,fronts:fronts.filter(n=>n.key!=='a')});assert.ok(!campaign.batch().fronts.includes('a'));assert.ok(campaign.state().repair);
});
test('fresh unified startup waits for ordinary FIFO verification with no independent front screening targets',t=>{
 const store=new ChainStore(':memory:');t.after(()=>store.close());store.start(now);const c=new ChainCampaign(store,{clock:()=>now});
 const fronts=Array.from({length:10},(_,i)=>node('f'+i)),backs=Array.from({length:9},(_,i)=>node('b'+i));
 const metadata={unified:true,fronts,backs,selected:fronts.map(n=>n.key),frontQueue:fronts.map(n=>({key:n.key})),qualified:fronts.map(n=>({key:n.key,at:now,configVersion:'v'}))};
 c.init(metadata);assert.equal(c.state().phase,'steady');assert.equal(c.batch().targets.length,0);c.updateMetadata(metadata);assert.equal(c.recheckTargets().length,9);
 const checks=c.recheckTargets();c.finishRechecks(checks.map(t=>({...t,kind:'success',exitVerified:true})));assert.equal(c.batch().targets.length,45);assert.equal(c.batch().backs.length,5);
});
