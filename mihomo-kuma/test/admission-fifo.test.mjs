import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState,WEEK} from '../geolocation.mjs';
import {trustedExit,admissionQueue,syncFrontFifo} from '../admission.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {earlyState} from '../early-rotation.mjs';
const now=1800000000000;
const node=(key,region='OTHER')=>({key,name:key,id:key,sourceId:'s',configVersion:'v',region});
function result(n,region='US',at=now){return {valid:{nodeKey:n.key,sourceId:n.sourceId,configVersion:n.configVersion,ip:'8.8.8.8',region,source:'fixture',queriedAt:at,verifiedAt:at}};}
function fixture(t){const store=new StabilityStore(':memory:');t.after(()=>store.close());store.start(now);const r=new Rotation(store);r.configure({regionRules:{HK:{enabled:true,limit:1,mode:'limit',slots:1}}});const nodes=Array.from({length:25},(_,i)=>node('n'+i));
 const s=r.state();s.currentProfile='p';s.lastStartedAt=now;s.profiles.p={active:{},queue:nodes.map(n=>n.key),nodes:Object.fromEntries(nodes.map(n=>[n.key,n]))};s.nextDue=now+1000;r.save(s);store.meta('geolocation',{enabled:true,useLookup:true,overrides:{},results:{},cache:{},jobs:[],claim:null});return {store,r,nodes,geo:new Geolocation(store)};}
test('trusted exit rejects stale, future, mismatched identity/source/version and manual OTHER; cached candidates beyond the query window preserve ordinary FIFO',()=>{
 const n=node('a'),g={results:{a:result(n)},overrides:{a:'OTHER'},useLookup:true};assert.ok(trustedExit(n,g,now));
 for(const change of [{nodeKey:'b'},{sourceId:'other'},{configVersion:'old'},{verifiedAt:now-WEEK},{queriedAt:now+1},{region:'OTHER'},{ip:'bad'}]){const bad=structuredClone(g);Object.assign(bad.results.a.valid,change);assert.equal(trustedExit(n,bad,now),false);}
 const q=Array.from({length:30},(_,i)=>'q'+i),nodes=Object.fromEntries(q.map(k=>[k,node(k)]));g.results={q1:result(nodes.q1),q20:result(nodes.q20)};const before=[...q];assert.deepEqual(admissionQueue(q,nodes,g,now),q);assert.deepEqual(q,before);
});
test('vacancies use labels even when cached exits disagree or expire before the roster commits',async t=>{
 const f=fixture(t),g=geoState(f.store);
 f.r.configure({capacity:10},now);
 f.nodes[1].region=f.nodes[2].region='HK';
 g.results.n0=result(f.nodes[0],'HK',now-WEEK+100);
 g.results.n1=result(f.nodes[1],'HK');
 g.results.n2=result(f.nodes[2],'US');
 f.store.meta('geolocation',g);
 assert.deepEqual(f.geo.planChecks(now),[]);
 f.r.sync({profile:'p',nodes:f.nodes,multiSource:true},[],now);
 const before=Object.keys(f.r.state().profiles.p.active);
 assert.deepEqual(before,['n0','n1','n3','n4','n5','n6','n7','n8','n9','n10']);
 await f.r.apply(()=>{},()=>now+101);
 const p=new Rotation(f.store).state().profiles.p;
 assert.deepEqual(Object.keys(p.active),before);
 assert.equal(p.queue[0],'n2');
 assert.equal(f.geo.planChecks(now+101)[0].key,'n0');
});

test('over-quota verified exits wait for normal rotation, keeping fixed nodes protected',async t=>{
 const f=fixture(t),g=geoState(f.store);
 f.r.configure({capacity:10},now);
 f.r.sync({profile:'p',nodes:f.nodes,multiSource:true},[],now);
 await f.r.apply(()=>{},()=>now);
 f.r.configure({pin:{key:'n8',pinned:true}},now);
 for(const n of f.nodes.slice(8,10))g.results[n.key]=result(n,'HK');
 f.store.meta('geolocation',g);
 const s=f.r.state(),p=s.profiles.p;
 f.r.sync({profile:'p',nodes:f.nodes,multiSource:true},[],now+1000);
 assert.deepEqual(f.r.state().profiles.p.active,p.active);
 t.mock.method(f.r,'scores',()=>Object.keys(p.active).map((key,i)=>({...p.nodes[key],...p.active[key],eligible:!p.active[key].pinned,riskScore:100-i})));
 const plan=f.r.candidatePlan(s,now,{kind:'normal'});
 assert.equal(plan.count,1);
 assert(plan.outgoing.some(n=>n.key==='n9'));
 assert(!plan.outgoing.some(n=>n.key==='n8'));
 assert.equal(plan.final.HK,1);
});

test('quota and cooldown exclusions remain valid but never exclude solely for missing proof',t=>{
 const f=fixture(t),s=f.r.state(),g=geoState(f.store);s.profiles.p.nodes.n0.region='HK';s.regionRules.HK.limit=0;earlyState(s).cooldowns.n1=now+1000;f.r.save(s);
 g.results.n6=result(f.nodes[6]);f.store.meta('geolocation',g);
 assert.deepEqual(f.r.candidatePlan(f.r.state(),now).incoming,f.nodes.slice(2).map(n=>n.key));
});

test('wrong-source cached region cannot incorrectly skip an unverified FIFO head',t=>{
 const f=fixture(t),s=f.r.state(),g=geoState(f.store);s.regionRules.HK.limit=0;f.r.save(s);
 g.results.n0=result(f.nodes[0],'HK');g.results.n0.valid.sourceId='removed-source';f.store.meta('geolocation',g);
 assert.equal(f.r.candidatePlan(f.r.state(),now).incoming[0],'n0');
 assert.deepEqual(f.geo.planChecks(now),[]);
});

for(const kind of ['normal','early'])test(`${kind} exchange admits an unverified FIFO head without a preliminary query`,async t=>{
 t.mock.method(Date,'now',()=>now);
 const f=fixture(t),s=f.r.state(),p=s.profiles.p,g=geoState(f.store);
 s.capacity=60;
 for(let i=0;i<s.capacity;i++){const n=node('active'+i,'US');p.nodes[n.key]=n;p.active[n.key]={enteredAt:now-86400000,observeUntil:now,pinned:false};}
 s.lastRoundAt=now;s.nextDue=kind==='normal'?now:now+86400000;s.regionRules={};
 earlyState(s).evidence.active0={count:60,firstAt:now-3600000,lastAt:now,peerHealthyRounds:3};f.r.save(s);
 // Scoring is independently covered by the real-history rotation tests. Here
 // isolate FIFO selection and the roster transaction.
 t.mock.method(f.r,'scores',state=>Object.entries(state.profiles.p.active).map(([key,e])=>({...state.profiles.p.nodes[key],...e,eligible:kind==='normal',riskScore:1,samples:1440,p95:100})));
 for(const n of f.nodes.slice(1))g.results[n.key]=result(n);f.store.meta('geolocation',g);
 const finish=()=>kind==='normal'?f.r.finishRound({now,healthyKeys:Object.keys(p.active)}):f.r.finishEarly({now,onProgress:()=>{}});
 const view=f.r.preview(f.r.state(),now);
 assert.equal(view.incoming[0].key,'n0');
 assert.equal(view.incoming[0].admissionVerified,false);
 assert.equal(view.reason,null);
 assert.equal(view.count,kind==='normal'?2:1);
 assert.equal(f.r.report(now).batch,2);
 assert.equal(await finish(),true);assert.ok(f.r.state().profiles.p.active.n0);assert.equal(Object.keys(f.r.state().profiles.p.active).length,60);
 assert.equal(f.r.state().roundAdmissions,view.count);
});
test('a first fill skips excluded and capped nodes, retaining their exact FIFO positions',async t=>{
 const f=fixture(t);
 f.r.configure({capacity:10},now);
 f.nodes[0].region=f.nodes[2].region='HK';
 f.store.meta('manualExclusions',{revision:1,items:[{scope:'node',targets:['n1'],startAt:now-1000,endAt:null}]});
 f.r.beginRound(now);
 f.r.sync({profile:'p',nodes:f.nodes,multiSource:true},[],now);
 await f.r.apply(()=>{},()=>now);
 const p=f.r.state().profiles.p;
 assert.deepEqual(Object.keys(p.active),['n0','n3','n4','n5','n6','n7','n8','n9','n10','n11']);
 assert.deepEqual(p.queue.slice(0,3),['n1','n2','n12']);
});

test('recovery commits the same full vacancy roster once, without consuming the daily budget',async t=>{
 const f=fixture(t),live={profile:'p',nodes:f.nodes,multiSource:true};
 f.r.beginRound(now);f.r.sync(live,[],now);
 const restarted=new Rotation(f.store);
 restarted.beginRound(now+60000);
 await restarted.apply(()=>{},()=>now+60000);
 restarted.sync(live,[],now+60000);
 const s=restarted.state();
 assert.equal(s.pending,null);
 assert.equal(s.roundAdmissions,0);
 assert.equal(Object.keys(s.profiles.p.active).length,25);
 assert.equal(s.profiles.p.active.n24.enteredAt,now+60000);
 assert.equal(f.store.db.prepare("SELECT count(*) n FROM rotation_log WHERE kind='configuration' AND status='applied'").get().n,1);
});

test('a fresh exit result does not displace or reorder waiting nodes in a full pool',async t=>{
 const f=fixture(t),live={profile:'p',nodes:f.nodes,multiSource:true};
 f.r.configure({capacity:10},now);f.r.sync(live,[],now);await f.r.apply(()=>{},()=>now);
 const before=f.r.state().profiles.p;
 const g=geoState(f.store);
 for(const n of f.nodes)g.results[n.key]=result(n,'HK');
 f.store.meta('geolocation',g);
 f.r.sync(live,[],now+60000);
 const p=f.r.state().profiles.p;
 assert.deepEqual(p.active,before.active);
 assert.deepEqual(p.queue,before.queue);
 assert.equal(f.r.report(now+60000).regions.find(v=>v.region==='HK').overLimit,true);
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
test('fresh balanced unified startup waits for ordinary FIFO verification with no independent front screening targets',t=>{
 const store=new ChainStore(':memory:');t.after(()=>store.close());store.start(now);const c=new ChainCampaign(store,{clock:()=>now,settings:{preferences:{enabled:false}}});
 const fronts=Array.from({length:10},(_,i)=>node('f'+i)),backs=Array.from({length:9},(_,i)=>node('b'+i));
 const metadata={unified:true,fronts,backs,selected:fronts.map(n=>n.key),frontQueue:fronts.map(n=>({key:n.key})),qualified:fronts.map(n=>({key:n.key,at:now,configVersion:'v'}))};
 c.init(metadata);assert.equal(c.state().phase,'steady');assert.equal(c.batch().targets.length,0);c.updateMetadata(metadata);assert.equal(c.recheckTargets().length,9);
 const checks=c.recheckTargets();c.finishRechecks(checks.map(t=>({...t,kind:'success',exitVerified:true})));assert.equal(c.batch().targets.length,45);assert.equal(c.batch().backs.length,5);
});
