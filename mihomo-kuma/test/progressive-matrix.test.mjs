import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainPool} from '../chain-pool.mjs';
import {matrixProgressText} from '../stability-web/presentation.mjs';
const H=3600000,BASE=1700000000000;
function fixture(t,{frontCount=4,backCount=9,qualify=true}={}){
 let now=BASE;
 const store=new ChainStore(':memory:');store.start(now);t.after(()=>store.close());
 const fronts=Array.from({length:14},(_,i)=>({key:'f'+i,name:'前置'+i,sourceId:'fs',configVersion:'fv'+i}));
 const backs=Array.from({length:10},(_,i)=>({key:'b'+i,name:'后置'+i,sourceId:'bs',configVersion:'bv'+i}));
 const campaign=new ChainCampaign(store,{clock:()=>now,settings:{stageMs:H,rotationMs:H}});
 campaign.init({fronts,backs,selected:fronts.map(n=>n.key)});
 const s=campaign.state();s.unified=true;s.frontQueue=fronts.map(n=>({key:n.key}));s.qualified=qualify?fronts.map(n=>({...n,at:now})):[];
 campaign.open(s,'back_screen',fronts.slice(0,frontCount).map(n=>n.key),backs.slice(0,backCount).map(n=>n.key),now,'fixture');s.repair={phase:'back_screen',fronts:5,backs:9};campaign.save(s);
 const f={store,campaign,fronts,backs,get now(){return now;},time(v){now=v;store.touch(v);},metadata(qualified=qualify){return {unified:true,fronts:f.fronts,backs:f.backs,frontQueue:f.fronts.map(n=>({key:n.key})),qualified:qualified?f.fronts.map(n=>({...n,at:now})):[]};}};
 return f;
}
function fill(f){
 const b=f.campaign.batch(),round=randomUUID();
 f.store.transaction(()=>{for(const t of b.targets)for(let i=0;i<60;i++){
  const at=b.startedAt+1+i*(H-2)/59,id=randomUUID();
  f.store.db.prepare("INSERT INTO records(id,node_key,profile,session,round_id,started_at,detected_at,kind,raw_code,latency,admitted,provenance,recorded_at) VALUES (?,?,?,?,?,?,?,'success','HTTP_204_VERIFIED',20,1,'production',?)").run(id,t.key,'chain-sample',f.store.session,round,at,at,at);
  f.store.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)').run(id,b.id,'sample');
  f.store.db.prepare('INSERT INTO record_versions VALUES (?,?,?)').run(id,t.sourceId,t.configVersion);
 }});
 f.time(b.startedAt+H);for(const t of b.targets)f.store.db.prepare('INSERT INTO chain_exits VALUES (?,?,?,?,?)').run(randomUUID(),t.key,t.configVersion,f.now,JSON.stringify({key:t.key,version:t.configVersion,at:f.now,verified:true,ip:'192.0.2.'+(Number(t.backKey.slice(1))+1)}));
}
function ready(f){fill(f);f.campaign.updateMetadata(f.metadata());f.campaign.advance();}
function pass(f){const t=f.campaign.recheckTargets()[0];assert.ok(t);f.campaign.finishRechecks([{...t,kind:'success',exitVerified:true}]);return t;}

test('4x9 evidence promotes without old repair or candidates, preserves history and archives actual dimensions',t=>{
 const f=fixture(t,{qualify:false}),old=f.campaign.batch();ready(f);
 const b=f.campaign.batch(),s=f.campaign.state();assert.equal(s.phase,'steady');assert.equal(s.repair,null);assert.equal(s.pending.kind,'grow');assert.equal(s.pending.needed,5);assert.equal(b.targets.length,20);assert.deepEqual(b.fronts,old.fronts);
 assert.equal(f.campaign.recheckTargets().length,0);assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,2160);
 for(const n of b.targets){assert.equal(n.observationSince,old.startedAt);assert.ok(n.observationBatches.includes(old.id));}
 const log=JSON.parse(f.store.db.prepare("SELECT body FROM chain_log WHERE kind='promotion'").get().body);assert.deepEqual(log.evidenceMatrix,{fronts:4,backs:9,combinations:36});
 const report=f.campaign.report();assert.equal(report.evaluation.eligible,20);assert.equal(report.evaluation.complete,false);assert.match(matrixProgressText(report),/还缺 5 个前置/);assert.equal(report.preview.fronts.retained.length,4);assert.equal(report.preview.fronts.incoming.length,5);assert.equal(report.preview.backs.retained.length,5);assert.equal(report.preview.fronts.outgoing.length,0);
 assert.match(report.preview.fronts.note,/不再补回旧5×9/);assert.match(report.preview.fronts.incoming[0].verification,/等待普通池/);
 const resumed=new ChainCampaign(f.store,{clock:()=>f.now});resumed.init(f.metadata());resumed.updateMetadata(f.metadata());assert.equal(resumed.batch().id,b.id);assert.equal(resumed.state().pending.needed,5);
});

test('one verified FIFO front enters immediately; failures retry, survivors retain deadlines and full matrix waits for new observations',t=>{
 const f=fixture(t);ready(f);const old=f.campaign.batch(),first=f.campaign.recheckTargets()[0];
 f.campaign.finishRechecks([{...first,kind:'success',exitVerified:false}]);assert.equal(f.campaign.batch().fronts.length,4);assert.equal(f.campaign.recheckTargets()[0].frontKey,'f5');
 const next=pass(f);assert.equal(next.frontKey,'f5');assert.equal(f.campaign.batch().fronts.length,5);assert.equal(f.campaign.state().pending.checks.f4.up,false);
 for(let i=0;i<4;i++){f.time(f.now+60000);f.campaign.updateMetadata(f.metadata());assert.equal(f.campaign.recheckTargets().length,1);pass(f);}
 const b=f.campaign.batch();assert.equal(b.targets.length,45);assert.equal(f.campaign.state().pending,null);assert.equal(f.campaign.state().expansion,null);assert.equal(b.fronts.includes('f4'),false);
 for(const n of b.targets.filter(n=>old.fronts.includes(n.frontKey))){const prior=old.targets.find(t=>t.key===n.key);assert.equal(n.observationSince,prior.observationSince);assert.equal(n.observationUntil,prior.observationUntil);}
 const last=b.targets.filter(n=>n.frontKey===b.fronts.at(-1));assert.ok(last.every(n=>n.observationSince===f.now&&n.observationUntil===f.now+H));assert.equal(f.campaign.evaluation().complete,false);f.campaign.advance();assert.equal(f.campaign.batch().id,b.id);
 assert.equal(f.store.db.prepare("SELECT count(*) n FROM chain_log WHERE kind='promotion'").get().n,1);assert.equal(f.store.db.prepare("SELECT count(*) n FROM chain_log WHERE kind='expansion_complete'").get().n,1);
});

test('missing, immature or sparse common evidence and insufficient fresh path proofs cannot promote',t=>{
 for(const mode of ['short','sparse','missing','paths','one-front']){
  const f=fixture(t,{frontCount:mode==='one-front'?1:4});fill(f);f.campaign.updateMetadata(f.metadata());const b=f.campaign.batch();
  if(mode==='short')f.time(f.now-1000);
  if(mode==='sparse')f.store.db.prepare('DELETE FROM records WHERE node_key=? AND detected_at>?').run(b.targets[0].key,BASE+H/2);
  if(mode==='missing'){b.targets.pop();f.store.db.prepare('UPDATE chain_batches SET body=? WHERE id=?').run(JSON.stringify(b),b.id);}
  if(mode==='paths')f.store.db.exec('DELETE FROM chain_exits');
  f.campaign.advance();assert.equal(f.campaign.state().phase,'back_screen',mode);assert.equal(f.campaign.state().expansion??null,null);
 }
});

test('changed or removed candidates cannot use in-flight checks; loss during growth still targets9x5',t=>{
 const f=fixture(t);ready(f);let check=f.campaign.recheckTargets()[0];
 f.fronts=f.fronts.map(n=>n.key===check.frontKey?{...n,configVersion:'changed'}:n);f.campaign.updateMetadata(f.metadata());f.campaign.finishRechecks([{...check,kind:'success',exitVerified:true}]);assert.equal(f.campaign.batch().fronts.length,4);
 check=f.campaign.recheckTargets()[0];f.fronts=f.fronts.filter(n=>n.key!==check.frontKey);f.campaign.updateMetadata(f.metadata());f.campaign.finishRechecks([{...check,kind:'success',exitVerified:true}]);assert.equal(f.campaign.batch().fronts.length,4);
 f.fronts=f.fronts.filter(n=>n.key!=='f0');f.campaign.updateMetadata(f.metadata());assert.equal(f.campaign.batch().fronts.length,3);assert.equal(f.campaign.state().pending.needed,6);assert.equal(f.campaign.state().repair,null);assert.equal(f.campaign.batch().backs.length,5);
});

test('expansion round keeps all active combinations, uses one slot and never queries front final geography',async t=>{
 const f=fixture(t);ready(f);for(let i=0;i<4;i++)pass(f);assert.equal(f.campaign.batch().fronts.length,8);
 const sampled=[],geo=[];const transport={ensure:async ts=>assert.equal(ts.length,41),sample:async n=>{sampled.push(n);return {code:'HTTP_204_VERIFIED',phase:'evidence',ping:20,startedAt:f.now,detectedAt:f.now+1,completedAt:f.now+1};},verify:async()=>({ip:'192.0.2.1'})};
 const regions={needsLookup:()=>true,lookup:async n=>{geo.push(n);return {networkRequests:0,lookup:{cacheHit:true}};}};
 const pool=new ChainPool({store:f.store,campaign:f.campaign,transport,regions,clock:()=>f.now,beforeRecheckCommit:async()=>f.campaign.updateMetadata(f.metadata())});
 const r=await pool.runRound();assert.equal(r.targets,41);assert.equal(r.peakConcurrency,6);assert.equal(sampled.filter(n=>n.backKey).length,40);assert.equal(sampled.filter(n=>!n.backKey).length,1);assert.ok(geo.every(n=>n.backKey));assert.equal(f.campaign.batch().targets.length,45);
 const purposes=f.store.db.prepare('SELECT purpose,count(*) n FROM chain_observations c JOIN records r ON r.id=c.id WHERE r.round_id=? GROUP BY purpose').all(r.id);assert.equal(purposes.find(n=>n.purpose==='sample').n,40);assert.equal(purposes.find(n=>n.purpose==='recheck').n,1);
});

test('no qualified or retry-ready front still samples all admitted combinations',async t=>{
 const f=fixture(t,{qualify:false});ready(f);const b=f.campaign.batch();
 const pool=new ChainPool({store:f.store,campaign:f.campaign,clock:()=>f.now,transport:{ensure:async ts=>assert.equal(ts.length,20),sample:async()=>({code:'HTTP_204_VERIFIED',phase:'evidence',ping:20,detectedAt:f.now,completedAt:f.now}),verify:async()=>({ip:'192.0.2.1'})}});
 assert.equal((await pool.runRound()).targets,20);assert.equal(f.campaign.batch().id,b.id);assert.equal(f.campaign.state().pending.needed,5);
});
