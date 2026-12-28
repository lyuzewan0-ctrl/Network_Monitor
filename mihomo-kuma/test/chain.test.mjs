import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {frontCandidates,backCandidates,draw,ChainSources} from '../chain-sources.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign,DEFAULTS,DAY,aggregates,linkKey,selectBacks} from '../chain-campaign.mjs';
import {ChainPool,fairMapLimit,runPool} from '../chain-pool.mjs';
import {buildChainConfig,ChainTransport} from '../chain-transport.mjs';
import {excludedSource} from '../source-catalog.mjs';
import {chainReport,chainCSV} from '../chain-api.mjs';
import {markRetainedSamples} from '../export-rotation.mjs';
import {chainIssue,readExportEvidence} from '../export-manager.mjs';
import {StabilityStore} from '../stability-store.mjs';
const HOUR=3600000,BASE=1700000000000;
function metadata(){return {fronts:Array.from({length:50},(_,i)=>({key:'front'+String(i).padStart(2,'0'),sourceId:'front-source',name:'前置'+i,configVersion:'fv'+i})),backs:Array.from({length:20},(_,i)=>({key:'back'+String(i).padStart(2,'0'),sourceId:'back-source',name:'后置'+i,configVersion:'bv'+i})),selected:Array.from({length:45},(_,i)=>'front'+String(i).padStart(2,'0'))};}
function fixture(t,{file=':memory:',settings={stageMs:HOUR,rotationMs:HOUR}}={}){
  let now=BASE;const store=new ChainStore(file);store.start(now);
  const campaign=new ChainCampaign(store,{clock:()=>now,settings,rng:n=>n-1});campaign.init(metadata());
  t.after(()=>store.close());return {store,campaign,time:v=>{now=v;store.touch(v);},get now(){return now;}};
}
test('an outlet change before committing a chain round discards its scores and exit proofs',async t=>{
 const f=fixture(t);
 const transport={
  ensure:async()=>{},sample:async()=>({up:true,code:'HTTP_204_VERIFIED',phase:'evidence',ping:10,startedAt:f.now,detectedAt:f.now,completedAt:f.now}),
  verify:async()=>({ip:'192.0.2.1'}),confirmInterface:async()=>{throw Object.assign(Error(),{safeCode:'PROBE_INTERFACE_CHANGED'});}
 };
 const result=await new ChainPool({store:f.store,campaign:f.campaign,transport,clock:()=>f.now}).runRound();
 assert.equal(result.error,'PROBE_INTERFACE_CHANGED');
 assert.equal(result.valid,0);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM records WHERE admitted=1').get().n,0);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM chain_exits').get().n,0);
});
function fill(f,{fail=()=>false,count=60,duration=HOUR}={}){
  const b=f.campaign.batch(),round=randomUUID();
  const insert=f.store.db.prepare(`INSERT INTO records(id,node_key,profile,session,round_id,started_at,detected_at,completed_at,kind,raw_code,phase,latency,admitted,provenance,recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,'production',?)`);
  const attach=f.store.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)'),version=f.store.db.prepare('INSERT INTO record_versions VALUES (?,?,?)');
  f.store.transaction(()=>{for(const [i,target]of b.targets.entries())for(let n=0;n<count;n++){
    const at=b.startedAt+1+Math.floor(n*(duration-2)/(count-1)),id=randomUUID(),failed=fail(target,n,i);
    insert.run(id,target.key,'chain-sample',f.store.session,round+'-'+n,at,at,at,failed?'timeout':'success',failed?'API_HTTP_504':'HTTP_204_VERIFIED',failed?'delay':'evidence',failed?null:i+10,at);
    attach.run(id,b.id,'sample');version.run(id,target.sourceId,target.configVersion);
  }});f.time(b.startedAt+duration);
  for(const t of b.targets)f.store.db.prepare('INSERT INTO chain_exits VALUES (?,?,?,?,?)').run(randomUUID(),t.key,t.configVersion,b.startedAt+duration,JSON.stringify({key:t.key,version:t.configVersion,at:b.startedAt+duration,verified:true,ip:'192.0.2.'+(Number(t.backKey?.slice(4)??0)+1)}));
}
function passChecks(f){const checks=f.campaign.recheckTargets();f.campaign.finishRechecks(checks.map(t=>({...t,kind:'success',code:'HTTP_204_VERIFIED',exitVerified:true})));return checks;}
test('chain tree health uses chain samples even when the ordinary round was abandoned',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'chain-export-')),dir=path.join(root,'runtime');
 await fs.mkdir(dir);
 const f=fixture(t,{file:path.join(dir,'chain.sqlite')});
 const ordinary=new StabilityStore(path.join(dir,'stability.sqlite'));
 t.after(async()=>{ordinary.close();await fs.rm(root,{recursive:true,force:true});});
 fill(f,{count:3,duration:180000});
 ordinary.start(f.now);
 const {id:batchId,targets}=f.campaign.batch();
 const round={session:f.store.session,batchId,completedAt:f.now,periodMs:60000,purpose:'sample',
  targets:targets.length,valid:targets.length,collectionErrors:0};
 f.store.meta('chainRound',round);
 const read=()=>readExportEvidence(root,'24h',f.now);
 const failed={session:ordinary.session,completedAt:f.now,total:0,valid:0,errors:0,error:'INTERNAL_ERROR'};
 for(const r of [failed,{...failed,total:60,valid:59,errors:1,error:null}]){
  ordinary.meta('collectionRound',r);
  const evidence=read();
  assert.equal(evidence.healthy,false);
  assert.equal(evidence.treeHealthy,true);
  assert.equal(evidence.issue,null);
  const single=readExportEvidence(root,'24h',f.now,true);
  assert.equal(single.healthy,false);
  assert.match(single.issue,/普通池最近一轮检测不完整/);
 }
 f.store.meta('chainRound',{...round,collectionErrors:1});
 assert.match(read().issue,/链式池最近一轮检测不完整/);
 f.store.meta('chainRound',{...round,completedAt:f.now-91000});
 assert.match(read().issue,/链式检测数据已过期/);
 f.store.meta('chainRound',round);
 ordinary.meta('collectionRound',{...failed,error:'PROBE_INTERFACE_UNAVAILABLE'});
 assert.match(read().issue,/网卡不可用/);
 ordinary.meta('collectionRound',failed);
 ordinary.meta('sources',{sources:{s:{enabled:true,status:'stale'}}});
 assert.match(read().issue,/普通池来源异常/);
 ordinary.meta('sources',{sources:{}});
 ordinary.stop(f.now);
 assert.match(read().issue,/普通池采集已停止/);
});
test('subscription ranking preserves path scores and only bridges fresh same-version admitted expansion samples',t=>{
 const f=fixture(t),c=f.campaign,s=c.state();
 const first=c.open(s,'steady',s.fronts.slice(0,2).map(n=>n.key),[s.backs[0].key],f.now,'initial');
 c.save(s);fill(f);
 const last=f.store.db.prepare('SELECT round_id FROM records ORDER BY detected_at DESC LIMIT 1').get();
 const round={id:last.round_id,session:f.store.session,batchId:first.id,completedAt:f.now,periodMs:60000,purpose:'sample_and_recheck',collectionErrors:0};
 f.store.meta('chainRound',round);
 c.open(s,'steady',[...first.fronts,s.fronts[2].key],first.backs,f.now,'逐步补齐9×5');c.save(s);
 const options={now:f.now,window:'24h'};
 const report=c.report({...options,exportOnly:true});
 assert.deepEqual(report.ranking.targets,c.report(options).ranking.targets);
 assert.equal(report.evaluation,undefined);
 markRetainedSamples(f.store,report);
 const [a,b,added]=report.batch.targets;
 assert.ok(a.retainedSample&&b.retainedSample);assert.equal(added.retainedSample,false);
 assert.equal(chainIssue(report,f.now,true),null);
 assert.match(chainIssue(report,f.now,false),/轮换/);
 assert.match(chainIssue(report,f.now+90001,true),/过期/);
 assert.match(chainIssue({...report,round:{...round,collectionErrors:1}},f.now,true),/不完整/);
 assert.match(chainIssue({...report,round:{...round,session:'previous'}},f.now,true),/过期/);
 a.configVersion='changed';b.observationBatches=[report.batch.id];
 markRetainedSamples(f.store,report);
 assert.match(chainIssue(report,f.now,true),/轮换/);
});
function promote(f){fill(f);f.campaign.advance();assert.equal(f.campaign.state().phase,'back_screen');fill(f,{fail:(target,n)=>Number(target.backKey.slice(4))>=5&&n%6===0});f.campaign.advance();assert.ok(f.campaign.state().pending);passChecks(f);assert.equal(f.campaign.state().phase,'steady');}

test('9x5 transition preserves current observation, retains fronts, uses independent FIFO and commits only successful budget rechecks',t=>{
 const f=fixture(t);fill(f);f.campaign.advance();const old=f.campaign.batch(),frozen=f.campaign.state().frozen;
 const metadataNow=()=>{const m=metadata();return {...m,unified:true,qualified:m.fronts.map(n=>({...n,at:f.now})),frontQueue:[...old.fronts,...m.fronts.map(n=>n.key).filter(k=>!old.fronts.includes(k)).reverse()].map(key=>({key}))};};
 f.campaign.updateMetadata(metadataNow());f.campaign.advance();assert.equal(f.campaign.batch().id,old.id);assert.equal(f.campaign.state().pending,null);
 fill(f);f.campaign.updateMetadata(metadataNow());f.campaign.advance();const checks=f.campaign.recheckTargets();assert.equal(checks.length,1);assert.equal(checks[0].frontKey,'front49');
 assert.notEqual(f.campaign.batch().id,old.id);assert.equal(f.campaign.batch().targets.length,25);
 f.campaign.finishRechecks(checks.map(r=>({...r,kind:'success',exitVerified:false})));assert.equal(f.campaign.batch().fronts.length,5);
 assert.equal(f.campaign.recheckTargets().length,1);for(let n=0;n<4;n++)passChecks(f);
 const next=f.campaign.batch();assert.equal(next.fronts.length,9);assert.equal(next.backs.length,5);assert.equal(next.targets.length,45);assert.deepEqual(next.fronts.slice(0,5),old.fronts);
 assert.deepEqual(f.campaign.state().frozen,frozen);assert.equal(f.campaign.state().backs.length,20);assert.equal(f.campaign.state().cooldown.back[old.backs.find(k=>!next.backs.includes(k))],undefined);
 assert.equal(f.campaign.batch(old.id).endedAt,f.now);assert.ok(next.targets.filter(t=>old.fronts.includes(t.frontKey)).every(t=>t.observationSince===old.startedAt));assert.ok(next.targets.filter(t=>!old.fronts.includes(t.frontKey)).every(t=>t.observationSince===f.now));assert.equal(f.campaign.state().settings.periodMs,60000);
 const restart=new ChainCampaign(f.store,{clock:()=>f.now});restart.init(metadataNow());assert.equal(restart.batch().id,next.id);
});

test('rear selection requires all concrete versioned fresh paths, keeps equal-partner scores, and diversifies equal stable exits',t=>{
 const f=fixture(t);fill(f);f.campaign.advance();fill(f);const b=f.campaign.batch(),report=f.campaign.evaluation();
 const exits=f.campaign.latestExits();for(const e of exits)e.ip='192.0.2.1';for(const e of exits.filter(e=>b.targets.find(t=>t.key===e.key)?.backKey===b.backs.at(-1)))e.ip='192.0.2.2';
 const original=JSON.stringify(report);const selected=selectBacks(report,b,exits,f.now,HOUR);assert.equal(selected.selected.length,5);assert.ok(selected.selected.includes(b.backs.at(-1)));assert.equal(JSON.stringify(report),original);
 for(const change of [{verified:false},{version:'old'},{at:f.now+1},{at:f.now-HOUR}]){
  const invalid=structuredClone(exits),target=b.targets[0];Object.assign(invalid.find(e=>e.key===target.key),change);
  assert.ok(!selectBacks(report,b,invalid,f.now,HOUR).selected.includes(target.backKey));
 }
 f.store.db.exec('DELETE FROM chain_exits');f.campaign.advance();assert.equal(f.campaign.state().pending,null);assert.equal(f.campaign.batch().id,b.id);assert.match(f.campaign.state().reason,/自然核验/);
});

test('chain forecast shows 4 FIFO fronts and 4 departing backs before 9x5 transition without scheduling or changing history',t=>{
 const f=fixture(t);fill(f);f.campaign.advance();const b=f.campaign.batch(),m=metadata();
 f.campaign.updateMetadata({...m,unified:true,qualified:[],frontQueue:[...m.fronts].reverse().map(n=>({key:n.key}))});
 const before=JSON.stringify(f.campaign.state()),batches=f.store.db.prepare('SELECT count(*) n FROM chain_batches').get().n;
 const report=f.campaign.report(),p=report.preview;
 assert.equal(p.fronts.retained.length,5);assert.equal(p.fronts.outgoing.length,0);assert.equal(p.fronts.incoming.length,4);
 assert.deepEqual(p.fronts.incoming.map(n=>n.key),['front49','front48','front47','front46']);
 assert.ok(p.fronts.incoming.every(n=>n.tentative&&n.verification.includes('等待普通池')));
 assert.equal(p.backs.incoming.length,0);assert.equal(p.backs.retained.length,5);assert.equal(p.backs.outgoing.length,4);
 assert.equal(report.backSelection.selected.length,0);assert.ok(p.backs.outgoing.every(n=>n.tentative));
 assert.equal(p.notBefore,b.startedAt+b.durationMs);assert.equal(JSON.stringify(f.campaign.state()),before);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM chain_batches').get().n,batches);
 assert.deepEqual(f.campaign.report().preview,p);assert.equal(f.campaign.state().pending,null);
});

test('pending forecast follows the actual recheck group, versioned success, failure cooldown and exact selected backs',t=>{
 const f=fixture(t);fill(f);f.campaign.advance();fill(f);f.campaign.advance();
 let targets=f.campaign.recheckTargets();f.campaign.finishRechecks(targets.map((r,i)=>({...r,kind:'success',exitVerified:i!==0})));
 const p=f.campaign.report().preview,actual=f.campaign.state().pending;
 assert.equal(p.fronts.incoming.length,actual.needed);
 assert.ok(!p.fronts.incoming.some(n=>n.key===targets[0].frontKey));
 assert.ok(p.fronts.incoming.some(n=>n.key===f.campaign.recheckTargets()[0].frontKey));
 assert.deepEqual(new Set(p.backs.retained.map(n=>n.key)),new Set(actual.backs));
 assert.ok(p.fronts.incoming.some(n=>n.verification.includes('复核通过')));
 passChecks(f);fill(f);f.campaign.advance();
 const rotate=f.campaign.state().pending,projection=f.campaign.report().preview;
 assert.equal(projection.fronts.outgoing[0].key,rotate.outFront);assert.equal(projection.backs.outgoing[0].key,rotate.outBack);
 assert.deepEqual(projection.backs.incoming.map(n=>n.key),rotate.backs.filter(k=>!f.campaign.batch().backs.includes(k)));
 assert.equal(projection.backs.incoming[0].tentative,false);
});

test('steady forecast does not draw random replacements, respects cooldown and marks historical batches as inactive',t=>{
 const f=fixture(t);promote(f);const current=f.campaign.batch();
 f.campaign.rng=()=>{throw Error('READ_MUST_NOT_DRAW');};
 const s=f.campaign.state(),cold=s.backs.find(n=>!current.backs.includes(n.key)).key;s.cooldown.back[cold]=f.now+HOUR;f.campaign.save(s);
 const before=JSON.stringify(f.campaign.state()),p=f.campaign.report().preview;
 assert.equal(p.fronts.outgoing.length,1);assert.equal(p.backs.outgoing.length,1);assert.equal(p.backs.incoming.length,0);
 assert.ok(p.backs.candidates.length>0);assert.ok(!p.backs.candidates.some(n=>n.key===cold||current.backs.includes(n.key)));
 assert.match(p.backs.note,/随机抽取/);assert.equal(JSON.stringify(f.campaign.state()),before);
 const old=f.campaign.state().frozen.batchId,historical=f.campaign.report({batchId:old}).preview;
 assert.equal(historical.kind,'historical');assert.equal(historical.fronts.incoming.length,0);assert.equal(historical.backs.outgoing.length,0);
});

test('repair forecast shows actual missing slots and early front-screen forecast never selects random backs',t=>{
 const f=fixture(t);f.campaign.rng=()=>{throw Error('READ_MUST_NOT_DRAW');};
 const early=f.campaign.report().preview;assert.equal(early.fronts.retained.length,5);assert.equal(early.fronts.outgoing.length,40);assert.equal(early.backs.needed,9);
 const s=f.campaign.state();f.campaign.open(s,'steady',[s.fronts[0].key],[s.backs[0].key],f.now,'fixture');s.unified=true;s.frontQueue=s.fronts.map(n=>({key:n.key}));s.qualified=[];s.repair={fronts:9,backs:5,phase:'steady'};f.campaign.save(s);
 const p=f.campaign.report().preview;assert.equal(p.fronts.needed,8);assert.equal(p.backs.needed,4);assert.equal(p.backs.incoming.length,4);assert.equal(p.fronts.outgoing.length,0);
});

test('production periods are >=24h; manual group excludes groups/builtins/chains and duplicate actual definitions',()=>{
 assert.equal(DEFAULTS.stageMs,DAY);assert.equal(DEFAULTS.rotationMs,DAY);assert.equal(DEFAULTS.periodMs,60000);
 const p={name:'real',type:'vless',server:'example.test',port:443,uuid:'credential'};
 const doc={proxies:[p,{...p,name:'alias'},{...p,name:'Webshare x'},{...p,name:'chain','dialer-proxy':'group'},{name:'DIRECT',type:'direct'}],'proxy-groups':[{name:'☑️ 手动切换',proxies:['DIRECT','group','real','alias','Webshare x','chain','real']},{name:'group',type:'select',proxies:['real']}]};
 const actual=frontCandidates(doc);assert.equal(actual.length,1);assert.equal(actual[0].name,'real');assert.ok(excludedSource({file:'fixture-front.yaml'},{excludedSourceIds:[],excludedSourceNames:['fixture-front.yaml']}));
 const backs=backCandidates([{server:'1.2.3.4',port:123,username:'secret-user',password:'secret-pass'}]);assert.ok(!JSON.stringify(backs.map(({config,...r})=>r)).includes('secret'));
 const selected=draw(Array.from({length:100},(_,i)=>i),45,n=>n-1);assert.equal(new Set(selected).size,45);
 assert.equal(linkKey(actual[0],backs[0]),linkKey({...actual[0],configVersion:'changed'},backs[0]));
});
test('calendar time, sparse bursts, excluded and other batch records do not manufacture coverage',t=>{
 const f=fixture(t,{settings:{stageMs:DAY,rotationMs:DAY}});fill(f,{count:32,duration:DAY});f.campaign.advance();assert.equal(f.campaign.state().phase,'front_screen');assert.equal(f.campaign.evaluation().complete,false);
 f.store.db.prepare("UPDATE records SET kind='collection_error',raw_code='API_UNAVAILABLE'").run();assert.equal(f.campaign.evaluation().targets[0].samples,0);
 const b=f.campaign.batch();f.time(BASE+2*DAY);f.campaign.advance();assert.equal(f.campaign.state().phase,'front_screen');assert.equal(f.campaign.batch().id,b.id);
});
test('automatic two promotions freeze history, stop front sampling, and restart does not redraw or duplicate promotion',t=>{
 const f=fixture(t);fill(f);const before=f.campaign.batch().id;f.campaign.advance();const s=f.campaign.state();assert.equal(s.phase,'back_screen');assert.equal(s.frozen.rows.length,45);assert.equal(s.frozen.batchId,before);
 assert.equal(f.campaign.batch().fronts.length,5);assert.equal(f.campaign.batch().backs.length,9);assert.equal(f.campaign.batch().targets.length,45);assert.ok(f.campaign.batch().targets.every(t=>t.backKey));
 const restarted=new ChainCampaign(f.store,{clock:()=>f.now});restarted.init(metadata());assert.equal(restarted.batch().id,f.campaign.batch().id);restarted.advance();assert.equal(f.store.db.prepare('SELECT count(*) n FROM chain_batches').get().n,2);
 fill(f);f.campaign.advance();assert.equal(f.campaign.state().pending.kind,'promote');assert.equal(f.campaign.recheckTargets().length,9);passChecks(f);
 assert.equal(f.campaign.state().phase,'steady');assert.equal(f.campaign.batch().fronts.length,9);assert.equal(f.campaign.batch().backs.length,5);assert.equal(f.campaign.state().frozen.at,s.frozen.at);
 f.campaign.advance();assert.equal(f.store.db.prepare("SELECT count(*) n FROM chain_log WHERE kind='promotion'").get().n,1);
});
test('equal partner scores use one full batch/window and preserve failure streak and successful-only P95',t=>{
 const f=fixture(t);fill(f);f.campaign.advance();fill(f,{fail:(target,n)=>target.backKey==='back08'&&n>=55});
 const e=f.campaign.evaluation();assert.ok(e.complete);const rear=e.backs.find(r=>r.key==='back08');const partners=e.targets.filter(r=>r.backKey===rear.key);
 assert.equal(rear.riskScore,partners.reduce((s,r)=>s+r.riskScore,0)/5);assert.equal(rear.longestFailure,5);assert.equal(rear.p95,Math.max(...partners.map(r=>r.p95)));
 assert.equal(rear.windowStart,e.windowStart);assert.equal(rear.batchId,e.batchId);assert.ok(rear.riskScore>0);
 const incomplete=aggregates(e.targets.slice(1),'back',{...f.campaign.batch(),windowStart:e.windowStart,windowEnd:e.windowEnd});assert.ok(incomplete.some(r=>!r.rankingEligible));
});
test('steady rotation evaluates old matrix, rechecks inside pool, atomically replaces both worst members and applies cooldown',t=>{
 const f=fixture(t);promote(f);const old=f.campaign.batch();
 fill(f,{fail:(target,n)=>(target.frontKey===old.fronts.at(-1)||target.backKey===old.backs.at(-1))&&n>=50});
 const {normalPercent,frontCount,backCount}=f.campaign.evaluation().rotation;
 assert.deepEqual([normalPercent,frontCount,backCount],[3,1,1]);
 f.campaign.advance();const pending=f.campaign.state().pending;assert.equal(pending.kind,'rotate');assert.equal(pending.outFront,old.fronts.at(-1));assert.equal(pending.outBack,old.backs.at(-1));
 assert.equal(f.campaign.batch().id,old.id);assert.equal(f.campaign.recheckTargets().length,1);const tested=[...f.campaign.state().testedBacks];assert.ok(pending.backs.some(k=>!tested.includes(k)));
 passChecks(f);const next=f.campaign.batch();assert.equal(next.targets.length,45);assert.equal(next.fronts.filter(k=>!old.fronts.includes(k)).length,1);assert.equal(next.backs.filter(k=>!old.backs.includes(k)).length,1);
 assert.ok(f.campaign.state().cooldown.front[pending.outFront]>f.now);assert.ok(f.campaign.state().cooldown.back[pending.outBack]>f.now);assert.equal(f.campaign.evaluation().complete,false);
 f.time(f.now+HOUR);f.campaign.advance();assert.equal(f.campaign.batch().id,next.id);assert.ok(f.campaign.state().reason.includes('覆盖不足'));
});
test('sustained rear outage preserves raw risk and all fronts, even without a front candidate',t=>{
 const f=fixture(t);promote(f);const c=f.campaign,b=c.batch(),bad=b.backs[0],front=b.fronts[0];
 const s=c.state();s.frozen.rows=[];c.save(s);
 fill(f,{fail:(r,i)=>r.backKey===bad||r.frontKey===front&&r.backKey===b.backs[1]&&i===42});
 const report=c.report({window:'6h'}),e=report.evaluation;
 assert.ok(e.complete);assert.equal(e.rotation.outFront,null);assert.equal(e.rotation.outBack,bad);
 const impaired=e.backs.find(n=>n.key===bad),victim=e.fronts.find(n=>n.key===front);
 assert.equal(impaired.commonRounds,60);assert.equal(impaired.adjustedRisk,impaired.riskScore);
 assert.equal(victim.adjustedPartners,4);assert.equal(victim.adjustedExcluded,60);
 assert.ok(Math.abs(victim.adjustedRisk-40/60/4)<1e-10);assert.ok(victim.riskScore>300);
 assert.ok(e.fronts.every(n=>n.key===front||n.adjustedRisk===0));
 assert.equal(report.preview.fronts.retained.length,9);assert.equal(report.preview.fronts.needed,0);
 assert.equal(report.preview.backs.outgoing[0].key,bad);assert.match(chainCSV(report),/adjustedRisk/);
 c.advance();assert.deepEqual(c.batch().fronts,b.fronts);assert.equal(c.batch().backs.includes(bad),false);
 assert.equal(c.state().pending,null);assert.deepEqual(c.state().cooldown.front,{});
 assert.ok(c.state().cooldown.back[bad]>f.now);assert.equal(c.evaluation().complete,false);
 const log=c.report().logs.find(n=>n.outBack===bad);assert.equal(log.outFront,null);
 assert.equal(log.evaluation.rotation.reason,e.rotation.reason);
});
test('front-only rotation keeps all backs without drawing, rechecks FIFO and cools only the front',t=>{
 const f=fixture(t);promote(f);const c=f.campaign,b=c.batch(),bad=b.fronts[0];
 c.rng=()=>{throw Error('unexpected rear draw');};
 fill(f,{fail:(r,i)=>r.frontKey===bad&&i>=30});
 const p=c.report().preview;assert.equal(p.backs.retained.length,5);assert.equal(p.backs.candidates.length,0);
 assert.equal(p.fronts.outgoing[0].key,bad);
 c.advance();assert.equal(c.state().pending.outBack,null);assert.equal(c.batch().id,b.id);
 assert.equal(c.report().preview.backs.outgoing.length,0);
 assert.equal(passChecks(f).length,1);assert.deepEqual(c.batch().backs,b.backs);
 assert.ok(!c.batch().fronts.includes(bad));assert.deepEqual(c.state().cooldown.back,{});
 assert.ok(c.state().cooldown.front[bad]>f.now);
});
test('isolated losses, global outages and brief shared losses do not trigger one-sided rotation',t=>{
 const f=fixture(t);promote(f);const c=f.campaign,b=c.batch();
 fill(f,{fail:(r,i)=>i===10||(r.backKey===b.backs[0]&&(i===15||i===16))||
    (r.frontKey===b.fronts[0]&&r.backKey===b.backs[0]&&(i===14||i===17))});
 const e=c.evaluation(),front=e.fronts.find(n=>n.key===b.fronts[0]);
 assert.equal(front.adjustedExcluded,2);assert.equal(e.backs.find(n=>n.key===b.backs[0]).commonRounds,2);
 // The masked gap splits the two remaining failures and they keep their weight.
 assert.ok(Math.abs(front.adjustedRisk-40*7/298)<1e-9);
 assert.ok(e.rotation.outFront&&e.rotation.outBack);
 assert.equal(e.targets.find(t=>t.frontKey===b.fronts[0]&&t.backKey===b.backs[0]).longestFailure,4);
});
test('missing controls cannot vote and changing the display window cannot force a rotation',t=>{
 const f=fixture(t);promote(f);const c=f.campaign,b=c.batch();
 fill(f,{fail:r=>r.backKey===b.backs[0],count:12});
 const report=c.report({window:'24h'});
 assert.equal(report.preview.fronts.needed,0);assert.equal(report.evaluation.complete,false);
 c.advance();assert.equal(c.batch().id,b.id);
 f.store.db.prepare("UPDATE records SET admitted=0,exclusion='MANUAL_EXCLUSION' WHERE node_key IN (SELECT value FROM json_each(?))").run(JSON.stringify(b.targets.filter(r=>b.backs.slice(1,3).includes(r.backKey)).map(r=>r.key)));
 const e=c.evaluation();assert.ok(e.fronts.every(n=>!n.adjustedExcluded));assert.ok(e.backs.every(n=>!n.commonRounds));
});
test('missing replacement keeps both members and explains; failed rechecks never count as success',t=>{
 const f=fixture(t);promote(f);let s=f.campaign.state();s.frozen.rows=s.frozen.rows.filter(r=>f.campaign.batch().fronts.includes(r.frontKey));f.campaign.save(s);const old=f.campaign.batch();fill(f);f.campaign.advance();
 assert.deepEqual(f.campaign.batch().fronts,old.fronts);assert.deepEqual(f.campaign.batch().backs,old.backs);assert.equal(f.campaign.state().pending,null);assert.ok(f.campaign.state().reason.includes('候选不足'));
 const g=fixture(t);fill(g);g.campaign.advance();fill(g);g.campaign.advance();const checks=g.campaign.recheckTargets();g.campaign.finishRechecks(checks.map(r=>({...r,kind:'collection_error',exitVerified:true})));assert.equal(g.campaign.state().phase,'back_screen');assert.equal(Object.values(g.campaign.state().pending.checks).filter(r=>r.up).length,0);
});
test('changing rotation settings applies to the next batch and cannot shorten a member observation already promised',t=>{
 const f=fixture(t,{settings:{stageMs:HOUR,rotationMs:DAY}});promote(f);const batch=f.campaign.batch();assert.equal(batch.durationMs,DAY);
 const stale=f.campaign.state();f.campaign.configure({rotationHours:1});f.campaign.save(stale);assert.equal(f.campaign.state().settings.rotationMs,HOUR);assert.equal(f.campaign.evaluation().durationMs,DAY);
 fill(f,{duration:HOUR});f.campaign.advance();assert.equal(f.campaign.batch().id,batch.id);assert.equal(f.campaign.state().pending,null);
 assert.throws(()=>f.campaign.configure({rotationHours:0}),/INVALID_CHAIN_SETTINGS/);
});
test('path configuration changes keep stable identities but start a new version boundary and preserve frozen batches',t=>{
 const f=fixture(t);fill(f);f.campaign.advance();const old=f.campaign.batch(),frozen=f.campaign.state().frozen.at,data=metadata();data.fronts[0].configVersion='changed';f.campaign.updateMetadata(data);
 const next=f.campaign.batch();assert.notEqual(next.id,old.id);assert.equal(next.targets[0].key,old.targets[0].key);assert.notEqual(next.targets[0].configVersion,old.targets[0].configVersion);assert.equal(f.campaign.evaluation().targets[0].samples,0);assert.equal(f.campaign.state().frozen.at,frozen);
});
test('scheduler respects its default budget, avoids same-front collisions and supports independent pools',async()=>{
 let active=0,peak=0;const fronts=new Set(),items=Array.from({length:45},(_,i)=>({key:String(i),frontKey:'f'+i%9}));const seen=[];
 const work=async t=>{assert.ok(!fronts.has(t.frontKey));fronts.add(t.frontKey);active++;peak=Math.max(peak,active);seen.push(t.key);await sleep(1);active--;fronts.delete(t.frontKey);return t.key;};
 const result=await fairMapLimit(items,work,{offset:7});assert.equal(result.length,45);assert.equal(new Set(seen).size,45);assert.equal(peak,3);assert.equal(seen[0],'7');
 await assert.rejects(()=>fairMapLimit(Array(121).fill(items[0]),work),/CAPACITY/);
 await assert.rejects(()=>fairMapLimit(items,work,{limit:17}),/CAPACITY/);
 let total=0,max=0;const shared=async()=>{total++;max=Math.max(max,total);await sleep(2);total--;};await Promise.all([fairMapLimit(items,shared),fairMapLimit(items,shared)]);assert.equal(max,6);
});
test('round overlap is rejected, exit checks share slots, local errors are excluded and restart cadence has no queued rounds',async t=>{
 const f=fixture(t);let jobs=0,peak=0,verifies=0;const probe=async()=>{jobs++;peak=Math.max(peak,jobs);await sleep(1);jobs--;return {code:'HTTP_204_VERIFIED',phase:'evidence',ping:10,startedAt:f.now,detectedAt:f.now+1,completedAt:f.now+1};};
 const transport={ensure:async()=>{},sample:probe,verify:async()=>{jobs++;peak=Math.max(peak,jobs);verifies++;await sleep(1);jobs--;throw Error('query failed');}};
 const pool=new ChainPool({store:f.store,campaign:f.campaign,transport,clock:()=>f.now});const running=pool.runRound();await assert.rejects(()=>pool.runRound(),/OVERLAP/);await running;assert.equal(peak,3);assert.equal(verifies,45);assert.equal(f.store.meta('chainRound').valid,45);assert.equal(f.store.meta('chainRound').exitErrors,45);
 f.store.meta('chainRoundStart',{startedAt:f.now-30000});
 transport.sample=async()=>({code:'API_UNAVAILABLE',phase:'before',detectedAt:f.now+2,completedAt:f.now+2});await pool.runRound();assert.equal(f.store.meta('chainRound').valid,0);assert.equal(f.store.meta('chainRound').timeouts,0);assert.equal(f.store.meta('chainRound').actualIntervalMs,30000);
 let rounds=0;const abort=new AbortController(),fake={campaign:f.campaign,runRound:async()=>{rounds++;return {};}};await runPool(fake,{signal:abort.signal,period:()=>0,wait:async()=>{abort.abort();}});assert.equal(rounds,1);
});
test('transport fixes every dialer to a concrete front with no selectors, TUN, remote providers or automatic tests',async()=>{
 const data=metadata(),sources={data:{dns:{}},front:key=>({key,config:{name:key,type:'vless',server:'front.invalid',port:443,uuid:'credential'}}),back:key=>({key,config:{name:key,type:'socks5',server:'rear.invalid',port:1234,username:'private',password:'private'}})};
 const store=new ChainStore(':memory:');try{const campaign=new ChainCampaign(store);campaign.init(data);const s=campaign.state(),batch=campaign.open(s,'steady',data.selected.slice(0,9),data.backs.slice(0,5).map(r=>r.key),Date.now(),'test');let port=20000;const p=await buildChainConfig(batch.targets,sources,{allocate:async()=>port++});
 assert.equal(p.config.listeners.length,45);assert.equal(p.config['proxy-groups'].length,0);assert.equal(p.config.tun.enable,false);assert.equal(p.config['unified-delay'],false);assert.equal(p.config.proxies.filter(p=>p['dialer-proxy']).length,45);assert.ok(p.config.proxies.filter(p=>p['dialer-proxy']).every(p=>p['dialer-proxy'].startsWith('f-front')));assert.equal(p.config.rules.at(-1),'MATCH,REJECT');
 }finally{store.close();}
});
test('disk recovery keeps pending random choice, preserves committed batches and excludes interrupted records',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'chain-test-')),file=path.join(directory,'isolated.sqlite');let now=BASE;
 const s=new ChainStore(file);s.start(now);const c=new ChainCampaign(s,{clock:()=>now,settings:{stageMs:HOUR,rotationMs:HOUR},rng:n=>n-1});c.init(metadata());const f={store:s,campaign:c,time:v=>{now=v;s.touch(v);}};promote(f);fill(f);c.advance();const before=c.state();const p=c.recheckTargets()[0];s.begin({...p,id:'runtime'},'chain-recheck','interrupted',now);s.close();
 const recovered=new ChainStore(file);recovered.start(now+1);const next=new ChainCampaign(recovered,{clock:()=>now+1});assert.deepEqual(next.state().pending,before.pending);assert.equal(next.batch().id,before.batchId);assert.equal(recovered.db.prepare("SELECT count(*) n FROM records WHERE raw_code='INTERRUPTED'").get().n,1);
 assert.ok(!JSON.stringify(next.report()).includes('credential'));const csv=chainCSV(next.report());assert.ok(csv.includes('riskScore'));assert.ok(!csv.includes('password'));recovered.close();assert.equal(chainReport({now:now+1},file).state,'running');
 t.after(async()=>{if(path.dirname(directory)===os.tmpdir()&&path.basename(directory).startsWith('chain-test-'))await fs.rm(directory,{recursive:true,force:true});});
});
test('removing a source definition invalidates an existing core instead of silently sampling the cached removed path',async()=>{
 let missing=false,starts=0,closed=0;
 const sources={data:{dns:{}},front:k=>missing&&k==='front1'?null:{key:k,config:{type:'http',server:'127.0.0.1',port:1234}},back:k=>({key:k,config:{type:'socks5',server:'127.0.0.1',port:2345}})};
 const transport=new ChainTransport(sources,{start:async config=>{starts++;return {get:async route=>route==='/version'?{}:{proxies:Object.fromEntries(config.proxies.map(p=>[p.name,{id:'id-'+p.name}]))},close:async()=>{closed++;}};}});
 const targets=[{key:'one',frontKey:'front1',backKey:'back1',configVersion:'v1'},{key:'two',frontKey:'front2',backKey:'back2',configVersion:'v1'}];
 try{await transport.ensure(targets);assert.ok(transport.prepared.available.has('one'));missing=true;await transport.ensure(targets);assert.equal(starts,2);assert.equal(closed,1);assert.equal(transport.prepared.available.has('one'),false);await assert.rejects(()=>transport.sample(targets[0]),/CHAIN_DEFINITION_MISSING/);}finally{await transport.close();}
});
test('source draw survives crash before SQLite initialization and refresh failures retain encrypted snapshot',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chain-source-test-')),frontFile=path.join(dir,'front.yaml'),backFile=path.join(dir,'backs.md');let encrypted=null;
 const proxies=Array.from({length:50},(_,i)=>({name:'node'+i,type:'vless',server:'host'+i+'.test',port:443,uuid:'secret'}));
 await fs.writeFile(frontFile,JSON.stringify({proxies,'proxy-groups':[{name:'☑️ 手动切换',proxies:proxies.map(p=>p.name)}]}));await fs.writeFile(backFile,'https://proxy.webshare.io/api/v2/proxy/list/download/private-token');
 const vault={read:async()=>structuredClone(encrypted??{}),write:async v=>{encrypted=structuredClone(v);}},fetch=async()=>Buffer.from(Array.from({length:12},(_,i)=>'1.2.3.'+(i+1)+':1234:user:secret').join('\n'));
 const first=await new ChainSources(dir,{frontFile,backFile,fetch,vault}).init(),selected=[...first.data.selected];
 const recovered=await new ChainSources(dir,{frontFile,backFile,fetch:async()=>{throw Error('offline');},vault}).init();assert.deepEqual(recovered.data.selected,selected);assert.equal(new Set(selected).size,45);
 await assert.rejects(()=>recovered.refresh(Date.now()+2*HOUR));assert.deepEqual(recovered.data.selected,selected);assert.ok(!JSON.stringify(recovered.metadata()).includes('secret'));
 const original=backCandidates([{server:'1.2.3.4',port:1234,username:'old',password:'old'}])[0],changed=backCandidates([{server:'1.2.3.4',port:1234,username:'new',password:'new'}])[0];assert.equal(original.key,changed.key);assert.notEqual(original.configVersion,changed.configVersion);
 t.after(async()=>{if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('chain-source-test-'))await fs.rm(dir,{recursive:true,force:true});});
});
