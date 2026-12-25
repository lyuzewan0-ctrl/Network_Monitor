import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {detectBackEvents,eventReport} from '../exclusion-events.mjs';
import {exclusionRequest} from '../exclusion-api.mjs';
import {readPolicy} from '../manual-exclusions.mjs';

const B=300000,base=1800000000000,now=base+10*B;
function series({backs=5,fronts=5,bad=[3,4,5,6],count=10,sourceId='backs'}={}){
  return Array.from({length:count},(_,bucket)=>Array.from({length:backs},(_,b)=>Array.from({length:fronts},(_,f)=>[0,1,2].map(i=>({
    sourceId,backKey:'b'+b,frontKey:'f'+f,node_key:`f${f}-b${b}`,expectedFronts:fronts,expectedBacks:backs,
    detected_at:base+bucket*B+i*60000,kind:bad.includes(bucket)?'connection_failure':'success',admitted:1,provenance:'production',
  }))))).flat(3);
}
const detect=rows=>detectBackEvents(rows,{now});

test('back source counts five independent backs, not 25 paths, and uses ordinary onset/recovery thresholds',()=>{
  const events=detect(series());assert.equal(events.length,1);const e=events[0];
  assert.equal(e.type,'back_source_failure');assert.equal(e.scope,'source');assert.deepEqual(e.targets,['backs']);
  assert.equal(e.startAt,base+3*B);assert.equal(e.endAt,base+7*B);assert.equal(e.recovered,true);
  assert.equal(e.observedNodes,5);assert.equal(e.peakFailedNodes,5);assert.equal(e.samples,300);assert.equal(e.failedSamples,300);
});

test('one back with many paths, two backs, and one front cannot manufacture a collective back failure',()=>{
  for(const args of [{backs:1,fronts:20},{backs:2},{fronts:1}])assert.equal(detect(series(args)).length,0);
  assert.equal(detect(series().map(r=>r.backKey==='b0'?r:{...r,kind:'success'})).length,0);
});

test('a noisy broken front is one vote per back even when its request count dominates',()=>{
  const rows=series().flatMap(r=>r.frontKey==='f0'&&r.kind!=='success'?Array.from({length:50},()=>({...r})):[{...r,kind:'success'}]);
  assert.equal(detect(rows).length,0);
});

test('missing partners, missing backs, collection errors, unconfirmed and synthetic records are not failures',()=>{
  const rows=series();
  const onset=base+3*B;
  for(const invalid of [
    rows.filter(r=>r.detected_at<onset||['f0','f1','f2'].includes(r.frontKey)),
    rows.filter(r=>r.detected_at<onset||['b0','b1','b2'].includes(r.backKey)),
    rows.map(r=>({...r,kind:r.kind==='success'?'success':'collection_error'})),
    rows.map(r=>({...r,admitted:0})),rows.map(r=>({...r,provenance:'acceptance'})),
    rows.filter(r=>r.detected_at% B===0),
  ])assert.equal(detect(invalid).length,0);
});

test('80 percent of back nodes and scheduled front partners is sufficient; source boundaries stay separate',()=>{
  const rows=series().filter(r=>r.backKey!=='b4'&&r.frontKey!=='f4');
  assert.equal(detect(rows).length,1);
  const mixed=series({backs:2,sourceId:'one'}).concat(series({backs:2,sourceId:'two'}));assert.equal(detect(mixed).length,0);
});

test('ongoing, partial recovery, a gap, and absence of a healthy baseline retain ordinary semantics',()=>{
  assert.equal(detect(series({bad:[3,4,5,6,7,8,9]}))[0].endAt,null);
  assert.equal(detectBackEvents(series(),{now:base+8*B+1000})[0].recovered,false);
  const e=detect(series().filter(r=>r.detected_at<base+7*B))[0];assert.equal(e.recovered,false);assert.equal(e.endAt,base+7*B);
  assert.equal(detect(series({bad:[0,1,2,3,4,5,6,7,8,9]})).length,0);
  assert.equal(detect(series({bad:[3]})).length,0);
});

function fixture(t,{purpose='sample',ongoing=false}={}){
  const dir=mkdtempSync(path.join(tmpdir(),'back-events-')),ordinaryFile=path.join(dir,'ordinary.sqlite'),chainFile=path.join(dir,'chain.sqlite');
  const s=new StabilityStore(ordinaryFile),chain=new ChainStore(chainFile,{exclusionFile:ordinaryFile});
  t.after(()=>{chain.close();s.close();rmSync(dir,{recursive:true,force:true});});
  s.start(base);chain.start(base);
  const fronts=Array.from({length:5},(_,i)=>({key:'f'+i,name:'前置'+i,sourceId:'fronts',configVersion:'v'}));
  const backs=Array.from({length:5},(_,i)=>({key:'b'+i,name:'后置'+i,sourceId:'backs',sourceName:'测试后置来源',configVersion:'v'}));
  const campaign=new ChainCampaign(chain,{clock:()=>base});campaign.init({fronts,backs,selected:fronts.map(n=>n.key)});
  const state=campaign.state();campaign.open(state,'steady',fronts.map(n=>n.key),backs.map(n=>n.key),base,'test');campaign.save(state);
  let batch=campaign.batch(),split=false;
  for(const r of series(ongoing?{bad:[3,4,5,6,7,8,9]}:{})){
    if(!split&&r.detected_at>=base+5*B){campaign.open(state,'steady',state.fronts.map(n=>n.key),state.backs.map(n=>n.key),base+5*B,'test');campaign.save(state);batch=campaign.batch();split=true;}
    const target=batch.targets.find(t=>t.frontKey===r.frontKey&&t.backKey===r.backKey),round=r.node_key+'-'+r.detected_at;
    const id=chain.begin({...target,id:'test-runtime'},'chain',round,r.detected_at);
    chain.complete(id,{code:r.kind==='success'?'HTTP_204_VERIFIED':'API_HTTP_503',phase:r.kind==='success'?'evidence':'delay',detectedAt:r.detected_at,completedAt:r.detected_at,ping:50});chain.confirm(round);
    chain.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)').run(id,batch.id,purpose);
  }
  return {s,chain,ordinaryFile,chainFile,campaign,request:(input,time=now)=>exclusionRequest(s,input,{chainFile,now:time})};
}

test('API reads historical batches, offers selectable back source and leaves production rows/policy untouched',t=>{
  const f=fixture(t),before=f.chain.db.prepare('SELECT * FROM records ORDER BY id').all();
  const catalog=f.request();assert.equal(catalog.sources.find(s=>s.id==='backs').name,'测试后置来源');
  assert.equal(eventReport(f.s,{now}).events.length,0);
  const report=f.request({action:'events'}),e=report.events[0];assert.equal(report.events.length,1);assert.equal(e.startAt,base+3*B);assert.equal(e.endAt,base+7*B);assert.equal(e.failedSamples,300);assert.equal(e.alreadyExcluded,false);
  assert.equal(f.request({action:'events'},now+1),report);assert.equal(readPolicy(f.s).revision,0);
  assert.deepEqual(f.chain.db.prepare('SELECT * FROM records ORDER BY id').all(),before);
});

test('detected back source reuses preview/create/revoke, shared policy, scoring and coverage marker',t=>{
  const f=fixture(t),e=f.request({action:'events'}).events[0];
  const rule={scope:e.scope,targets:e.targets,startAt:e.startAt,endAt:e.endAt,reason:'已确认维护'};
  const preview=f.request({action:'preview',rule});assert.equal(preview.totals.nodes,25);assert.equal(preview.totals.samples,300);assert.equal(preview.totals.failures,300);assert.equal(preview.totals.newlyExcluded,300);assert.equal(readPolicy(f.s).revision,0);
  const raw=f.chain.db.prepare('SELECT * FROM records ORDER BY id').all();
  const p=f.request({action:'create',rule,revision:0});assert.deepEqual(readPolicy(f.chain),p);
  assert.equal(f.request({action:'events'}).events[0].alreadyExcluded,true);
  assert.ok(f.campaign.ranking(undefined,now,'6h').targets.every(t=>t.manualExcluded===12));
  assert.equal(f.request({action:'preview',rule}).totals.newlyExcluded,0);
  assert.throws(()=>f.request({action:'revoke',id:p.items[0].id,revision:0}),/EXCLUSION_CHANGED/);
  f.request({action:'revoke',id:p.items[0].id,revision:1},now+1);
  assert.equal(f.request({action:'events'},now+1).events[0].alreadyExcluded,false);
  assert.ok(f.campaign.ranking(undefined,now,'6h').targets.every(t=>t.manualExcluded===0));
  assert.deepEqual(f.chain.db.prepare('SELECT * FROM records ORDER BY id').all(),raw);
});

test('ongoing back exclusion uses the same end action and blocks admission only until ended',t=>{
  const f=fixture(t,{ongoing:true}),e=f.request({action:'events'}).events[0];assert.equal(e.endAt,null);
  const p=f.request({action:'create',revision:0,rule:{scope:e.scope,targets:e.targets,startAt:e.startAt,endAt:null,reason:'维护'}});
  const target=f.campaign.batch().targets[0];assert.equal(f.campaign.allowed(target,now,now),false);
  const ended=f.request({action:'end',id:p.items[0].id,revision:1},now+1);assert.equal(ended.items[0].endAt,now+1);
  assert.equal(f.campaign.allowed(target,now+2,now+2),true);
});

test('recheck observations never become back-source incidents',t=>{
  const f=fixture(t,{purpose:'recheck'});assert.equal(f.request({action:'events'}).events.length,0);
});

test('isolated incident reader preserves all historical batch decisions and never mutates policy',async t=>{
  const f=fixture(t);
  const {ReportService}=await import('../report-service.mjs');
  const reader=new ReportService({files:{stability:f.ordinaryFile,chain:f.chainFile},
    workerURL:new URL('../exclusion-worker.mjs',import.meta.url),isolate:true});
  t.after(()=>reader.close());
  const expected=f.request({action:'events'});
  const [a,b]=await Promise.all([reader.get('events',{now}),reader.get('events',{now})]);
  assert.deepEqual(a,expected);
  assert.equal(a,b);
  assert.equal(readPolicy(f.s).revision,0);
  assert.equal(reader.worker,null);
});
