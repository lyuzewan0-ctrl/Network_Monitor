import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign,DAY} from '../chain-campaign.mjs';
import {chainCSV} from '../chain-api.mjs';
import {chainWindowText} from '../stability-web/presentation.mjs';
const HOUR=3600000,BASE=1700000000000;
function fixture(t,hours=24){
 const store=new ChainStore(':memory:');store.start(BASE);
 const fronts=Array.from({length:9},(_,i)=>({key:'f'+i,sourceId:'f',configVersion:'v1',name:'前置'+i})),backs=Array.from({length:5},(_,i)=>({key:'b'+i,sourceId:'b',configVersion:'v1',name:'后置'+i}));
 let clock=BASE;const campaign=new ChainCampaign(store,{clock:()=>clock});campaign.init({fronts,backs,selected:fronts.map(f=>f.key)});
 const s=campaign.state();campaign.open(s,'steady',fronts.slice(0,2).map(f=>f.key),backs.slice(0,2).map(b=>b.key),BASE,'fixture');campaign.save(s);
 const batch=campaign.batch(),insert=store.db.prepare("INSERT INTO records(id,node_key,profile,session,round_id,started_at,detected_at,completed_at,kind,raw_code,phase,latency,admitted,provenance,recorded_at) VALUES (?,?, 'chain-sample',?,'fixture',?,?,?,?,'HTTP_204_VERIFIED','evidence',?,1,'production',?)"),attach=store.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)'),version=store.db.prepare('INSERT INTO record_versions VALUES (?,?,?)');
 store.transaction(()=>{for(const target of batch.targets)for(let m=0;m<hours*60;m++){
  const at=BASE+m*60000+1,id=randomUUID(),recent=m>=(hours-6)*60,failed=!recent&&m%4===0;
  insert.run(id,target.key,store.session,at,at,at,failed?'timeout':'success',failed?null:recent?100:1000,at);attach.run(id,batch.id,'sample');version.run(id,target.sourceId,target.configVersion);
 }});
 clock=BASE+hours*HOUR;store.touch(clock);t.after(()=>store.close());return {store,campaign,batch,now:clock};
}
test('6h, 24h and week recompute all three rankings and success P95 from their own records without modifying decision state',t=>{
 const f=fixture(t,168),before=JSON.stringify(f.campaign.state()),decision=f.campaign.evaluation(),pre=f.campaign.report();
 const reports=['6h','24h','1week'].map(window=>f.campaign.report({window}));
 for(const [i,hours] of [6,24,168].entries()){
  const r=reports[i],v=r.ranking;assert.equal(v.durationMs,hours*HOUR);assert.equal(v.windowStart,f.now-hours*HOUR);assert.equal(v.targets[0].samples,hours*60);assert.equal(v.targets[0].rankingEligible,true);
  assert.equal(v.fronts[0].samples,hours*60*2);assert.equal(v.backs[0].samples,hours*60*2);assert.ok(v.fronts.every(x=>x.rankingEligible));assert.equal(v.complete,undefined);
  assert.deepEqual(r.evaluation,decision);assert.deepEqual(r.preview,pre.preview);assert.deepEqual(r.matrixPlan,pre.matrixPlan);assert.deepEqual(r.exits,pre.exits);
  const csv=chainCSV(r);assert.ok(csv.includes(String(v.windowStart)));assert.ok(csv.includes('"'+hours*60+'"'));
 }
 assert.equal(reports[0].ranking.targets[0].failureRate,0);assert.ok(reports[1].ranking.targets[0].failureRate>0);assert.equal(reports[0].ranking.fronts[0].p95,100);assert.equal(reports[1].ranking.fronts[0].p95,1000);assert.equal(JSON.stringify(f.campaign.state()),before);
});
test('table reads retain the latest exit for the matching version and keep decision and ranking separate',t=>{
 const {store,campaign,batch,now}=fixture(t,1),target=batch.targets[0];
 for(const [id,version] of [['old',target.configVersion],['new',target.configVersion],['other','unrelated']]){
  const e={key:target.key,version,at:now,id};
  store.db.prepare('INSERT INTO chain_exits VALUES(?,?,?,?,?)').run(id,target.key,version,now,JSON.stringify(e));
 }
 const full=campaign.report({window:'24h'}),table=campaign.report({window:'24h',table:true});
 assert.equal(full.exits.length,2);assert.deepEqual(table.exits.map(e=>e.id),['new']);
 assert.deepEqual(table.logs,[]);assert.ok(full.logs.length);
 assert.deepEqual(table.evaluation,campaign.evaluation());assert.deepEqual(table.ranking,campaign.ranking(batch,now,'24h'));
 assert.deepEqual(table.preview,full.preview);
});
test('short-window qualification never completes the observation; a week with one day of data remains observation-only',t=>{
 const f=fixture(t,6),six=f.campaign.report({window:'6h'}),day=f.campaign.report({window:'24h'}),week=f.campaign.report({window:'1week'});
 assert.ok(six.ranking.targets.every(n=>n.rankingEligible));assert.equal(six.evaluation.complete,false);assert.ok(!day.ranking.targets.some(n=>n.rankingEligible));assert.ok(!week.ranking.fronts.some(n=>n.rankingEligible));assert.ok(week.ranking.targets[0].coverage.ratio<.04);
 assert.equal(six.evaluation.durationMs,DAY);assert.equal(six.batch.durationMs,DAY);assert.equal(six.matrixPlan.after,BASE+DAY);
 assert.match(chainWindowText(six),/最近6 小时/);assert.match(chainWindowText(week),/最近一周/);assert.match(chainWindowText(week),/仍按 24 小时/);assert.match(chainWindowText(week),/最新核验/);
});
test('historical ranking stops at batch end, rejects unsupported windows, and preserves the saved policy',t=>{
 const f=fixture(t,24),id=f.batch.id,s=f.campaign.state();f.campaign.open(s,'steady',f.batch.fronts,f.batch.backs,f.now,'next');f.campaign.save(s);
 const before=JSON.stringify(f.campaign.state()),r=f.campaign.report({batchId:id,now:f.now+DAY,window:'6h'});assert.equal(r.ranking.windowEnd,f.now);assert.equal(r.ranking.targets[0].samples,360);
 for(const window of ['', '2h','__proto__','constructor'])assert.throws(()=>f.campaign.report({window}),/INVALID_CHAIN_WINDOW/);
 assert.equal(JSON.stringify(f.campaign.state()),before);
});
test('long viewing windows follow retained paths across rotation but stop at hard config changes',t=>{
 const f=fixture(t,24),target=f.batch.targets[0],s=f.campaign.state();
 const versionId=f.store.db.prepare('SELECT id FROM records WHERE node_key=? LIMIT 1').get(target.key).id;
 f.store.db.prepare('UPDATE record_versions SET config_version=? WHERE id=?').run('unrelated',versionId);
 const row=f.campaign.report({window:'1week'}).ranking.targets.find(n=>n.key===target.key);assert.equal(row.samples,1439);
 s.fronts[0].configVersion='v2';const next=f.campaign.open(s,'steady',f.batch.fronts,f.batch.backs,f.now,'hard-change');f.campaign.save(s);
 const r=f.campaign.report({window:'1week'});assert.equal(r.ranking.targets.find(n=>n.frontKey===s.fronts[0].key).samples,0);assert.ok(r.ranking.targets.find(n=>n.frontKey===s.fronts[1].key).samples>0);assert.equal(next.targets[0].observationSince,f.now);assert.ok(r.evaluation.targets.every(n=>n.samples===0));
});
test('a removed then readmitted combination cannot reuse older observations for its week ranking',t=>{
 const f=fixture(t,24),s=f.campaign.state();f.campaign.open(s,'steady',['f1','f2'],f.batch.backs,f.now,'rotation');f.campaign.save(s);
 f.campaign.open(s,'steady',f.batch.fronts,f.batch.backs,f.now+HOUR,'rotation');f.campaign.save(s);
 const r=f.campaign.report({now:f.now+HOUR,window:'1week'});assert.equal(r.ranking.targets.find(n=>n.frontKey==='f0').samples,0);assert.ok(r.ranking.targets.find(n=>n.frontKey==='f1').samples>0);
});
