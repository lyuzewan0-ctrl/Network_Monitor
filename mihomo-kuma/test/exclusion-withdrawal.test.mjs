import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {Rotation} from '../rotation.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {changePolicy} from '../manual-exclusions.mjs';
import {chainPreview} from '../chain-preview.mjs';
import {affectedDecisions,ordinaryDecisions,chainDecisions,withdrawalPreview,blocksEvaluation} from '../exclusion-decisions.mjs';
const now=1800000000000,H=3600000;
const rule={scope:'source',targets:['magic'],startAt:now-4*H,endAt:now-3*H,reason:'账户维护'};
const n=key=>({key,name:key,region:'JP',sourceId:key==='magic'?'magic':'unrelated',id:'runtime-'+key,configVersion:'v'});
test('chain preview holds all members when evaluation references an excluded interval',()=>{
 const view=chainPreview({state:{batchId:'b',fronts:[n('a')],backs:[n('x')],settings:{},cooldown:{front:{},back:{}}},batch:{id:'b',fronts:['a'],backs:['x'],targets:[],startedAt:now-H,durationMs:H},evaluation:{decisionExclusionHold:true,complete:false},exits:[],eligibleFronts:[],now});
 assert.equal(view.fronts.outgoing.length,0);assert.equal(view.backs.incoming.length,0);assert.deepEqual(view.fronts.retained.map(n=>n.key),['a']);assert.match(view.waitingReason,/排除/);
});
function ordinary(t){const store=new StabilityStore(':memory:');store.start(now);const r=new Rotation(store),s=r.state();s.currentProfile='p';s.profiles.p={nodes:Object.fromEntries(['a','b','c','d'].map(k=>[k,n(k)])),active:{b:{enteredAt:now-H,observeUntil:now,pinned:false},d:{enteredAt:now-10*H,observeUntil:now,pinned:false}},queue:['a','c'],frontFifo:['b','d']};s.nextDue=now+H;s.lastRoundAt=now;r.save(s);store.syncNodes('p',[n('b'),n('d')],now);
 const calls=[],sync=store.syncNodes.bind(store);store.syncNodes=(...args)=>{calls.push(args);return sync(...args);};t.after(()=>store.close());return {store,r,calls};}

function log(f,{id='decision',at=now-2*H,out='a',incoming='b',start=now-6*H,end=now-2*H,kind='rotation'}={}){f.r.log(kind,{profile:'p',period:'6h',window:'6h',outgoing:[{...n(out),scoreStart:start,scoredAt:end,enteredAt:now-12*H}],incoming:[n(incoming)]},at,'applied',id);return id;}
test('cross-source decisions after the incident are withdrawn by evidence time, without deleting history',async t=>{
 const f=ordinary(t);log(f);const p=changePolicy(f.store,{action:'create',revision:0,rule},now);const before=f.store.db.prepare('SELECT count(*) n FROM records').get().n;
 assert.equal(withdrawalPreview(f.store,null,rule).total,1);await f.r.undoExclusions(()=>{},now);
 assert.deepEqual(Object.keys(f.r.state().profiles.p.active).sort(),['a','d']);assert.ok(f.r.state().profiles.p.queue.includes('b'));assert.ok(!f.r.state().profiles.p.queue.includes('a'));
 assert.equal(f.store.db.prepare('SELECT status FROM rotation_log WHERE id=?').get('decision').status,'reverted');assert.equal(f.store.meta('exclusionUndo')[p.items[0].id].state,'complete');assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,before);
 const count=f.calls.length;await f.r.undoExclusions(()=>{},now);assert.equal(f.calls.length,count);
});
test('newest-first inverse also withdraws later dependent exchange and preserves independent members',async t=>{
 const f=ordinary(t);log(f,{id:'first'});log(f,{id:'later',out:'b',incoming:'c',at:now-H,start:now-2*H,end:now-H});const s=f.r.state();delete s.profiles.p.active.b;s.profiles.p.active.c={enteredAt:now-H,observeUntil:now};f.r.save(s);
 const ds=affectedDecisions(ordinaryDecisions(f.store),rule);assert.deepEqual(ds.map(d=>d.id),['first','later']);assert.equal(ds[1].dependency,true);changePolicy(f.store,{action:'create',revision:0,rule},now);await f.r.undoExclusions(()=>{},now);assert.deepEqual(Object.keys(f.r.state().profiles.p.active).sort(),['a','d']);
});
test('unrelated times are retained; replay is idempotent across overlapping exclusions',async t=>{
 const f=ordinary(t);log(f,{start:now-2*H,end:now-H});changePolicy(f.store,{action:'create',revision:0,rule},now);await f.r.undoExclusions(()=>{},now);assert.deepEqual(Object.keys(f.r.state().profiles.p.active).sort(),['b','d']);
 changePolicy(f.store,{action:'create',revision:1,rule:{...rule,startAt:now-2*H,endAt:now-H}},now);await f.r.undoExclusions(()=>{},now);assert.deepEqual(Object.keys(f.r.state().profiles.p.active).sort(),['a','d']);
 changePolicy(f.store,{action:'create',revision:2,rule:{...rule,startAt:now-2*H,endAt:now-H}},now);const count=f.calls.length;await f.r.undoExclusions(()=>{},now);assert.equal(f.calls.length,count);
});
test('local commit failure leaves durable operation and retry completes same withdrawal',async t=>{
 const f=ordinary(t);log(f);const p=changePolicy(f.store,{action:'create',revision:0,rule},now),sync=f.store.syncNodes.bind(f.store);let fail=true;f.store.syncNodes=(...args)=>{sync(...args);if(fail){fail=false;throw Error('COMMIT_FAILURE');}};
 await assert.rejects(f.r.undoExclusions(()=>{},now),/COMMIT_FAILURE/);assert.ok(f.r.state().pending);assert.equal(f.store.meta('exclusionUndo')[p.items[0].id].state,'applying');await f.r.undoExclusions(()=>{},now);assert.equal(f.r.state().pending,null);assert.equal(f.store.meta('exclusionUndo')[p.items[0].id].state,'complete');
});
test('deleted nodes are reported, not silently restored as invalid configurations',async t=>{
 const f=ordinary(t);log(f);const s=f.r.state();delete s.profiles.p.nodes.a;f.r.save(s);const p=changePolicy(f.store,{action:'create',revision:0,rule},now);await f.r.undoExclusions(()=>{},now);const result=f.store.meta('exclusionUndo')[p.items[0].id];assert.equal(result.unavailable[0].key,'a');assert.ok(!f.r.state().profiles.p.active.a);assert.ok(!f.r.state().profiles.p.active.b);
});
test('future evidence windows referencing the interval are blocked for every source; revoke releases that gate',t=>{
 const f=ordinary(t),p=changePolicy(f.store,{action:'create',revision:0,rule},now);assert.equal(blocksEvaluation(f.store,now-6*H,now),true);assert.equal(blocksEvaluation(f.store,now-2*H,now),false);changePolicy(f.store,{action:'revoke',revision:1,id:p.items[0].id},now);assert.equal(blocksEvaluation(f.store,now-6*H,now),false);
});
test('early rotation uses actual continuous-failure evidence rather than its wall-clock commit',t=>{
 const f=ordinary(t);f.r.log('early_rotation',{profile:'p',outgoing:[{key:'a',earlyEvidence:{firstAt:now-4*H,lastAt:now-3*H}}],incoming:[n('b')]},now-H,'applied','early');assert.equal(withdrawalPreview(f.store,null,rule).total,1);
});
test('revoking an exclusion does not execute the withdrawn exchange again',async t=>{
 const f=ordinary(t);log(f);const p=changePolicy(f.store,{action:'create',revision:0,rule},now);await f.r.undoExclusions(()=>{},now);changePolicy(f.store,{action:'revoke',revision:1,id:p.items[0].id},now);await f.r.undoExclusions(()=>{},now);assert.deepEqual(Object.keys(f.r.state().profiles.p.active).sort(),['a','d']);
});
test('configuration archive scores are not evidence for an inventory removal',t=>{
 const f=ordinary(t);f.r.log('configuration',{profile:'p',outgoing:[{...n('a'),scoreStart:now-6*H,scoredAt:now}],incoming:[n('b')],admissionEvidence:[]},now-4*H,'applied','inventory');
 assert.equal(withdrawalPreview(f.store,null,rule).total,0);
});
test('net-zero inverse persists cleared cooldowns and recalculates surviving fairness awards',async t=>{
 const f=ordinary(t);log(f,{id:'first',out:'b',incoming:'a'});log(f,{id:'second',out:'a',incoming:'b',at:now-H,start:now-2*H,end:now-H});
 f.r.log('rotation',{profile:'p',outgoing:[{key:'q',scoreStart:now-H,scoredAt:now}],incoming:[n('z')],awards:{US:1}},now,'applied','unrelated');
 const s=f.r.state();s.fairness={sequence:4,last:{JP:3,US:4}};s.early={cooldowns:{b:now+H},events:[],evidence:{}};f.r.save(s);
 changePolicy(f.store,{action:'create',revision:0,rule},now);await f.r.undoExclusions(()=>{},now);
 assert.deepEqual(Object.keys(f.r.state().profiles.p.active).sort(),['b','d']);assert.equal(f.r.state().early.cooldowns.b,undefined);assert.deepEqual(f.r.state().fairness,{sequence:1,last:{US:1}});
});
test('chain rollback restores front and back together, reverses descendants, preserves batches and retries once',t=>{
 const s=new ChainStore(':memory:');s.start(now);t.after(()=>s.close());let time=now-8*H;const c=new ChainCampaign(s,{clock:()=>time});c.init({fronts:['a','b','c','d'].map(n),backs:['x','y','z'].map(n),selected:['a','b']});let state=c.state();c.open(state,'steady',['a','b'],['x','y'],time,'test');c.save(state);const first=c.batch();
 time=now-2*H;c.log('rotation',{fromBatch:first.id,fronts:['b','c'],backs:['y','z'],evaluation:{windowStart:now-6*H,windowEnd:time}},time);state=c.state();c.open(state,'steady',['b','c'],['y','z'],time,'test');c.save(state);const second=c.batch();
 time=now-H;c.log('expansion_admission',{fromBatch:second.id,fronts:['b','c','d'],backs:['y','z'],admissionEvidence:[{times:[time],windows:[[now-6*H,now-2*H]]}]},time);state=c.state();c.open(state,'steady',['b','c','d'],['y','z'],time,'test');c.save(state);
 assert.equal(affectedDecisions(chainDecisions(s),rule).length,2);assert.ok(chainDecisions(s)[1].windows.some(([start,end])=>start===now-6*H&&end===now-2*H));const p=changePolicy(s,{action:'create',revision:0,rule},now);time=now;c.undoExclusions();assert.deepEqual(new Set(c.batch().fronts),new Set(['a','b']));assert.deepEqual(new Set(c.batch().backs),new Set(['x','y']));assert.equal(c.state().pending,null);assert.equal(s.meta('exclusionUndo')[p.items[0].id].decisions.length,2);const count=s.db.prepare('SELECT count(*) n FROM chain_batches').get().n;c.undoExclusions();assert.equal(s.db.prepare('SELECT count(*) n FROM chain_batches').get().n,count);assert.ok(c.batch(first.id));
});
