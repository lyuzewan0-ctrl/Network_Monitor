import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,now} from './export-fixture.mjs';
import {ExportManager} from '../export-manager.mjs';
import {ordinarySettings,selectOrdinary} from '../ordinary-export.mjs';
import {selectExport} from '../export-selection.mjs';
import {markChainAdmissions} from '../export-rotation.mjs';
import {ChainStore} from '../chain-store.mjs';
import {snapshot} from '../stability-analysis.mjs';

function setup(){
 const {data,evidence}=fixture();
 evidence.healthy=true;
 evidence.ordinary=data.sources.s.nodes.map(({key,configVersion},i)=>({
  key,configVersion,active:true,effectiveRegion:'US',rankingEligible:i!==3,samples:100,
  riskScore:4-i,enteredAt:now-2+i
 }));
 evidence.chain.ranking.targets[0].rankingEligible=true;
 const manager=ordinary=>new ExportManager('.',{ordinary,clock:()=>now,library:()=>data,evidence:()=>evidence,
  vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{},validate:async()=>{}}).init();
 return {data,evidence,manager};
}
const ids=p=>p.selected.map(n=>n.id);
test('ordinary boundary follows the current profile and only applied regular exchanges',t=>{
 const store=new ChainStore(':memory:');t.after(()=>store.close());
 store.meta('rotation',{currentProfile:'p',profiles:{p:{active:{}}}});
 const boundary=()=>snapshot(store,{now,table:true}).lastRotationAt;
 assert.equal(boundary(),null);
 store.db.exec('CREATE TABLE rotation_log(at INTEGER,kind TEXT,status TEXT,data TEXT)');
 const log=(kind,status,profile,incoming,appliedAt)=>store.db.prepare('INSERT INTO rotation_log VALUES(?,?,?,?)')
  .run(now-10,kind,status,JSON.stringify({profile,incoming,appliedAt}));
 log('rotation','applied','p',['a'],now-8);
 log('early_rotation','applied','p',['b'],now-7);
 log('rotation','applied','q',['c'],now-6);
 log('rotation','applied','p',[],now-5);
 log('rotation','reverted','p',['d'],now-4);
 assert.equal(boundary(),now-8);
});
test('global and regional picks wait even with better scores, including same-time reentry and later repairs',()=>{
 const {data,evidence}=setup();
 for(const selectionMode of ['region','global']){
  const pick=opts=>selectOrdinary(data,evidence,ordinarySettings('mihomo',{selectionMode,...opts}),now);
  evidence.lastRotationAt=null;
  assert.deepEqual(ids(pick()),['f3','f2','f1']);
  evidence.lastRotationAt=now-1;
  const p=pick();
  assert.deepEqual(ids(p),['f1']);
  assert.match(p.warnings.join(),/跳过 2/);
  assert.equal(p.members[1].qualified,true);
  assert.equal(p.members[1].eligible,false);
  assert.deepEqual(ids(pick({allowNewAdmissions:true})),['f3','f2','f1']);
  for(const opts of [{pinFronts:['f2']},{selectionMode:'manual',manualNodes:['f2']}]){
   const selected=pick(opts);
   assert.ok(ids(selected).includes('f2'));
   assert.match(selected.warnings.join(),/手动.*新入监/);
  }
  evidence.lastRotationAt=now;
  assert.deepEqual(ids(pick()),['f2','f1']);
 }
 assert.throws(()=>ordinarySettings('mihomo',{allowNewAdmissions:'false'}),/INVALID/);
});
test('each exit keeps its own regular exchange boundary through removals, repairs and busy logs',t=>{
 const store=new ChainStore(':memory:');t.after(()=>store.close());
 store.meta('chain',{exploration:{active:{c:{since:90}}}});
 let id=0;
 const log=(at,backKey,extra={},kind='rotation')=>store.db.prepare('INSERT INTO chain_log VALUES(?,?,?,?)')
  .run(String(++id),at,kind,JSON.stringify({backKey,outFront:'old',...extra}));
 log(20,'a');log(30,'c');log(50,'b');
 log(60,'a',{evaluation:{failures:30}});log(70,'a',{revertedBy:'decision'});
 log(80,'a',{},'expansion_admission');log(90,'a',{outFront:null,outBack:'b'});
 for(let i=0;i<45;i++)log(100+i,'other');
 const batch={phase:'steady',focus:true,startedAt:150,targets:[
  ['a',19],['a',20],['a',40],['b',40],['b',130],['c',90],['d',150]
 ].map(([backKey,observationSince])=>({backKey,observationSince}))};
 markChainAdmissions(store,batch);
 assert.deepEqual(batch.targets.map(n=>n.awaitingRotation),[false,true,true,false,true,false,false]);
 log(150,'a');markChainAdmissions(store,batch);
 assert.equal(batch.targets[2].awaitingRotation,false);
 assert.equal(batch.targets[4].awaitingRotation,true);
});
test('a matrix-wide observation reset retains continuous paths but not new or readmitted ones',t=>{
 const store=new ChainStore(':memory:');t.after(()=>store.close());
 function save(id,startedAt,end,keys){
  const batch={id,phase:'steady',startedAt,backs:['b'],targets:keys.map(key=>({key,backKey:'b',configVersion:'v1',observationSince:startedAt}))};
  store.db.prepare('INSERT INTO chain_batches VALUES(?,?,?,?,?)').run(id,'steady',startedAt,end,JSON.stringify(batch));
  return batch;
 }
 save('before',1,2,['a','b','c']);save('rotation',2,3,['a','d']);
 const batch=save('repair',3,null,['a','d','b']);
 store.db.prepare('INSERT INTO chain_log VALUES(?,?,?,?)').run('log',2,'rotation',JSON.stringify({fromBatch:'before',outFront:'c'}));
 markChainAdmissions(store,batch);
 assert.deepEqual(batch.targets.map(n=>n.awaitingRotation),[false,true,true]);
});
test('only explicit path choices bypass the wait, without weakening score or verification gates',()=>{
 const {data,evidence}=setup();
 evidence.chain.batch.targets[0].awaitingRotation=true;
 const pick=opts=>selectExport(data,evidence,{guided:true,routingMode:'per-back',...opts},now);
 assert.deepEqual(ids(pick({pinBacks:['b1']})),[]);
 assert.deepEqual(ids(pick({allowNewAdmissions:true})),['f1::b1']);
 for(const opts of [{pinPairs:['f1::b1']},{pinFronts:['f1']},{routingMode:'fixed-paths',fixedPairs:['f1::b1']}]){
  const p=pick(opts);
  assert.deepEqual(ids(p),['f1::b1']);
  assert.match(p.warnings.join(),/手动.*新入监/);
 }
 assert.ok(ids(pick({routingMode:'free'})).includes('f1::b1'));
 evidence.chain.exits=[];
 assert.deepEqual(ids(pick({allowNewAdmissions:true,verifiedOnly:true})),[]);
 evidence.chain.ranking.targets[0].rankingEligible=false;
 assert.deepEqual(ids(pick({allowNewAdmissions:true})),[]);
});
for(const ordinary of [true,false])test((ordinary?'ordinary':'chain')+' preview locks and old automatic recipes cannot bypass reentry',async()=>{
 const {manager,evidence}=setup(),m=await manager(ordinary);
 await m.generate((await m.prepare()).public.token);
 const last=m.publishedLast;
 delete last.settings.allowNewAdmissions;
 const {token}=(await m.prepare()).public;
 if(ordinary)evidence.lastRotationAt=now-2;
 else evidence.chain.batch.targets[0].awaitingRotation=true;
 await assert.rejects(m.generate(token),/PREVIEW_BLOCKED/);
 await assert.rejects(m.run(),/PREVIEW_BLOCKED/);
 assert.equal(m.publishedLast,last);
});

test('pool holds veto even explicit publication pins and never cross pool boundaries',()=>{
 const {data,evidence}=setup();
 evidence.poolHolds={f1:{kind:'paused'}};
 const pick=()=>selectExport(data,evidence,{guided:true,routingMode:'per-back',pinPairs:['f1::b1']},now);
 const ordinary=()=>selectOrdinary(data,evidence,ordinarySettings('mihomo',{selectionMode:'manual',manualNodes:['f1']}),now);
 assert.deepEqual(ids(pick()),['f1::b1']);
 assert.ok(!ids(ordinary()).includes('f1'));
 evidence.chain.poolHolds={'f1::b1':{kind:'excluded'}};
 delete evidence.poolHolds.f1;
 assert.deepEqual(ids(ordinary()),['f1']);
 assert.deepEqual(ids(pick()),[]);
 assert.ok(pick().errors.length);
});
