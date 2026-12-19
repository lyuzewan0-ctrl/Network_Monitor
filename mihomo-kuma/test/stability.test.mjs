import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { StabilityStore, classify, RETENTION_MS } from '../stability-store.mjs';
import { analyzeNode, rankNodes, snapshot, WINDOWS, SCORE_VERSION, csv } from '../stability-analysis.mjs';
import { createServer } from '../stability-server.mjs';
import { probe, TEST_URL, fail } from '../core.mjs';

const now = 1800000000000;
const node = {key:'n',profile:'p',name:'日本01',region:'JP',active:1,first_seen:now-86400000,id:'runtime',monitorId:4};
const producer = {state:'running',heartbeat:now};
const make = (kind,at,i=at) => ({id:String(i),detected_at:at,kind,raw_code:kind.toUpperCase(),latency:kind==='success'?100:null,
  admitted:1,provenance:'production'});
const analysis = (kinds,events=[],duration=WINDOWS['6h']) => analyzeNode(node,kinds.map((k,i)=>make(k,now-(kinds.length-i)*1000)),events,{now,duration,producer});
// Sorting tests use a fully covered minute-cadence window, independently of the
// production-window admission tests in ranking-coverage.test.mjs.
const rankableAnalysis = kinds => analyzeNode(node,kinds.map((k,i)=>make(k,now-(kinds.length-1-i)*60000)),[],{now,duration:kinds.length*60000,producer});
function fixture(file=':memory:') {const s=new StabilityStore(file);s.start(now-100000);s.syncNodes('p',[node],now-100000);s.touch(now);return s;}
function record(s,kind,at,id=String(at),round='round') {
  s.begin(node,'p',round,at-20,id);
  const codes={success:'HTTP_204_VERIFIED',timeout:'API_HTTP_504',connection_failure:'API_HTTP_503',http_status:'EXPECTED_STATUS_FAILED',collection_error:'API_TIMEOUT',acceptance:'HTTP_204_VERIFIED'};
  s.complete(id,{code:codes[kind],phase:['timeout','connection_failure','collection_error'].includes(kind)?'delay':'evidence',startedAt:at-10,detectedAt:at,completedAt:at+1,ping:kind==='success'?88:null,provenance:kind==='acceptance'?'acceptance':'production'});
  s.confirm(round);return id;
}

test('table scores skip paused nodes but preserve full ranking, region choices and CSV data',t=>{
 const s=fixture();t.after(()=>s.close());
 const paused={...node,key:'paused',region:'US'};
 s.syncNodes('p',[node,paused],now-90000);s.syncNodes('p',[node],now-80000);
 record(s,'timeout',now-2000);record(s,'success',now-1000);
 for(const window of Object.keys(WINDOWS)){
  let reads=0;
  const table=snapshot(s,{now,window,table:true,check:()=>reads++});
  assert.equal(reads,1);assert.deepEqual(table.paused,[]);assert.ok(table.regions.includes('US'));
  const full=snapshot(s,{now,window});assert.equal(full.paused.length,1);
  assert.ok(full.insufficient[0].timeline.length);assert.ok(csv(full).includes('paused'));
  full.paused=[];
  for(const row of full.insufficient){delete row.timeline;delete row.manualExclusions;delete row.failureSegments;}
  assert.deepEqual(table,full);
 }
 assert.throws(()=>snapshot(s,{now,check:()=>{throw Error('cancelled');}}),/cancelled/);
 assert.equal(s.db.isTransaction,false);
});
test('raw classification distinguishes actual failure from collection errors, never Kuma state',()=>{
  for(const status of [0,1,2]) {
    assert.equal(classify({code:'API_HTTP_504',phase:'delay',status}),'timeout');
    assert.equal(classify({code:'API_HTTP_503',phase:'delay',status}),'connection_failure');
    assert.equal(classify({code:'EXPECTED_STATUS_FAILED',phase:'evidence',status}),'http_status');
    assert.equal(classify({code:'HTTP_204_VERIFIED',phase:'evidence',status}),'success');
  }
  for(const code of ['API_HTTP_404','API_TIMEOUT','API_UNAVAILABLE','NODE_CHANGED','EVIDENCE_MISSING','EVIDENCE_STALE_OR_CONCURRENT','KUMA_PUSH_IO'])
    assert.equal(classify({code,phase:'delay'}),'collection_error');
  assert.equal(classify({code:'API_HTTP_504',phase:'before'}),'collection_error');
  assert.equal(classify({code:'HTTP_204_VERIFIED',phase:'evidence',provenance:'acceptance'}),'acceptance');
});
test('mixed failure causes form one run; exact weighted formula and no decay',()=>{
  const n=analysis(['success','timeout','connection_failure','http_status','success','timeout']);
  assert.equal(n.samples,6);assert.equal(n.failures,4);assert.equal(n.timeouts,2);
  assert.equal(n.failureSegments,2);assert.equal(n.longestFailure,3);assert.equal(n.consecutiveExtra,2);
  assert.equal(n.twoFailureSegments,0);assert.equal(n.threePlusFailureSegments,1);
  assert.equal(n.consecutivePenalty,3);assert.equal(n.consecutiveIntensity,3/6);
  assert.ok(Math.abs(n.riskScore-100*(.4*4/6+.6*3/6))<1e-12);assert.equal(n.strictUnstable,true);
  assert.equal(analysis(['timeout','success']).riskScore,analysis(['success','timeout']).riskScore);
});
test('mixed run lengths sum quadratic penalties while preserving category counts',()=>{
  const n=analysis(['timeout','connection_failure','success','timeout','http_status','connection_failure','success',
    'http_status','timeout','connection_failure','timeout','success','timeout']);
  assert.equal(n.samples,13);assert.equal(n.failures,10);assert.equal(n.failureSegments,4);
  assert.equal(n.twoFailureSegments,1);assert.equal(n.threePlusFailureSegments,2);
  assert.equal(n.twoFailureExtra,1);assert.equal(n.threePlusFailureExtra,5);
  assert.equal(n.twoFailureExtraRate,1/13);assert.equal(n.threePlusFailureExtraRate,5/13);
  assert.equal(n.consecutiveExtra,6);
  assert.equal(n.consecutivePenalty,10);assert.equal(n.consecutiveIntensity,10/13);
  assert.ok(Math.abs(n.riskScore-100*10/13)<1e-12);
});
test('ongoing runs move entirely from exact-two into three-plus on the third failure',()=>{
  for(const [length,penalty,score] of [[1,0,40],[2,1,70],[3,3,100],[4,6,130],[10,45,310]]){
    const n=analysis(Array(length).fill('timeout'));
    assert.equal(n.twoFailureSegments,length===2?1:0);
    assert.equal(n.threePlusFailureSegments,length>=3?1:0);
    assert.equal(n.twoFailureExtra,length===2?1:0);
    assert.equal(n.threePlusFailureExtra,length>=3?length-1:0);
    assert.equal(n.consecutiveExtra,n.twoFailureExtra+n.threePlusFailureExtra);
    assert.equal(n.consecutivePenalty,penalty);
    assert.equal(n.consecutiveIntensity,penalty/length);
    assert.ok(Math.abs(n.riskScore-score)<1e-12);
    assert.equal(n.currentFailureStreak,length);
  }
});
test('accepted 100-sample examples penalize longer consecutive outages more heavily',()=>{
  for(const [runs,penalty,score] of [[[1,1,1,1,1,1],0,2.4],[[2,2,2],3,4.2],[[3,3],6,6],[[6],15,11.4]]){
    const kinds=runs.flatMap(length=>[...Array(length).fill('timeout'),'success']);
    const n=analysis([...kinds,...Array(100-kinds.length).fill('success')]);
    assert.equal(n.samples,100);assert.equal(n.failures,6);
    assert.equal(n.consecutivePenalty,penalty);assert.equal(n.consecutiveIntensity,penalty/100);
    assert.ok(Math.abs(n.riskScore-score)<1e-12);
  }
});
test('risk scores above 100 remain distinct in recommendation ranking',()=>{
  const long={...rankableAnalysis(Array(30).fill('timeout')),key:'long'};
  const shorter={...rankableAnalysis([...Array(15).fill('timeout'),...Array(15).fill('success')]),key:'shorter'};
  assert.ok(Math.abs(long.riskScore-910)<1e-12);assert.ok(Math.abs(shorter.riskScore-230)<1e-12);
  assert.deepEqual(rankNodes([long,shorter]).ranked.map(n=>n.key),['shorter','long']);
});
test('all segment boundaries finalize the category without joining adjacent runs',()=>{
  for(const kind of ['paused','service_start','service_stop','config_change','collection_error']){
    const n=analysis(Array(5).fill('timeout'),[{id:kind,at:now-3500,kind,node_key:null}]);
    assert.equal(n.twoFailureSegments,1);assert.equal(n.threePlusFailureSegments,1);
    assert.equal(n.twoFailureExtra,1);assert.equal(n.threePlusFailureExtra,2);
    assert.equal(n.consecutivePenalty,4);assert.ok(Math.abs(n.riskScore-88)<1e-12);
  }
  const n=analysis(['timeout','timeout','collection_error','timeout','timeout','timeout']);
  assert.equal(n.samples,5);assert.equal(n.twoFailureSegments,1);assert.equal(n.threePlusFailureSegments,1);
  assert.equal(n.consecutivePenalty,4);assert.ok(Math.abs(n.riskScore-88)<1e-12);
});
test('window expiry reclassifies a three-plus run into exact-two then a singleton',()=>{
  for(const duration of Object.values(WINDOWS)){
    const rows=[1,2,3].map(i=>make('timeout',now-duration+i));
    const at=offset=>analyzeNode(node,rows,[],{now:now+offset,duration,producer});
    assert.equal(at(0).threePlusFailureSegments,1);assert.equal(at(0).twoFailureSegments,0);assert.equal(at(0).consecutivePenalty,3);assert.equal(at(0).riskScore,100);
    assert.equal(at(1).threePlusFailureSegments,0);assert.equal(at(1).twoFailureSegments,1);assert.equal(at(1).consecutivePenalty,1);assert.equal(at(1).riskScore,70);
    assert.equal(at(2).twoFailureSegments,0);assert.equal(at(2).consecutivePenalty,0);assert.equal(at(2).riskScore,40);
    assert.equal(at(3).riskScore,null);assert.equal(at(3).twoFailureExtraRate,null);assert.equal(at(3).threePlusFailureExtraRate,null);
    assert.equal(at(3).consecutivePenalty,0);assert.equal(at(3).consecutiveIntensity,null);
  }
});
test('success, collection failure and all explicit lifecycle boundaries reset runs',()=>{
  for(const middle of ['success','collection_error'])assert.equal(analysis(['timeout',middle,'http_status']).longestFailure,1);
  for(const kind of ['paused','service_start','service_stop','config_change','collection_error']) {
    const n=analysis(['timeout','http_status'],[{id:kind,at:now-1500,kind,node_key:null}]);
    assert.equal(n.longestFailure,1);assert.equal(n.strictUnstable,false);
  }
});
test('missing data and acceptance never count as recovery or denominator',()=>{
  const n=analyzeNode(node,[make('timeout',now-300000),make('acceptance',now-200000),make('http_status',now-1000)],[],{now,duration:WINDOWS['6h'],producer});
  assert.equal(n.samples,2);assert.equal(n.longestFailure,2);assert.equal(n.riskScore,70);assert.equal(n.excluded,1);assert.equal(n.continuityUnknown,true);
  assert.equal(n.consecutivePenalty,1);assert.equal(n.consecutiveIntensity,.5);
  const empty=analysis([]);assert.equal(empty.failureRate,null);assert.equal(empty.riskScore,null);
});
test('SQLite snapshots and CSV expose quadratic intensity, descriptive categories and score version',()=>{
  const s=fixture();try{
    ['timeout','timeout','success','timeout','timeout','timeout'].forEach((kind,i)=>record(s,kind,now-6000+i*1000));
    const report=snapshot(s,{now});const n=report.insufficient[0];
    assert.equal(report.scoreVersion,SCORE_VERSION);assert.equal(n.samples,6);
    assert.equal(n.twoFailureSegments,1);assert.equal(n.threePlusFailureSegments,1);
    assert.equal(n.twoFailureExtraRate,1/6);assert.equal(n.threePlusFailureExtraRate,2/6);
    assert.equal(n.consecutivePenalty,4);assert.equal(n.consecutiveIntensity,4/6);
    assert.ok(Math.abs(n.riskScore-100*(.4*5/6+.6*4/6))<1e-12);
    const [header,line]=csv(report).trim().split('\r\n').map(line=>line.split(',').map(value=>value.replace(/^"|"$/g,'')));
    const exported=Object.fromEntries(header.map((key,i)=>[key,line[i]]));
    assert.equal(exported.scoreVersion,SCORE_VERSION);
    for(const key of ['consecutivePenalty','consecutiveIntensity','twoFailureSegments','threePlusFailureSegments','twoFailureExtra','threePlusFailureExtra','twoFailureExtraRate','threePlusFailureExtraRate','riskScore'])assert.equal(Number(exported[key]),n[key]);
  }finally{s.close();}
});
test('window uses (start,now], excludes future records, clips runs and expires without inserts',()=>{
  for(const duration of Object.values(WINDOWS)) {
    const rows=[make('timeout',now-duration),make('timeout',now-duration+1),make('http_status',now),make('timeout',now+1)];
    const n=analyzeNode(node,rows,[],{now,duration,producer});assert.equal(n.samples,2);assert.equal(n.longestFailure,2);
    const expired=analyzeNode(node,rows.slice(0,3),[],{now:now+duration,duration,producer});assert.equal(expired.samples,0);
  }
});
test('sample threshold, strict classification even under 30, all sort modes and P95 tie-break',()=>{
  const short={...analysis(['timeout','timeout']),key:'short'};
  const enough={...rankableAnalysis(Array(30).fill('success')),key:'enough'};
  const more={...rankableAnalysis(Array(31).fill('success')),key:'more',p95:500};
  const fast={...enough,key:'fast',p95:20};
  for(const mode of ['weighted','timeout','failure']) {
    assert.deepEqual(rankNodes([short,enough,more,fast],mode).ranked.map(n=>n.key),['more','fast','enough']);
    assert.deepEqual(rankNodes([short,enough],mode,true).unstable.map(n=>n.key),['short']);
    assert.equal(rankNodes([short,enough],mode).insufficient.length,1);
  }
  const rows=Array.from({length:20},(_,i)=>({...make('success',now-100+i),latency:i+1}));
  rows.push({...make('timeout',now-1),latency:8000});
  assert.equal(analyzeNode(node,rows,[],{now,duration:WINDOWS['6h'],producer}).p95,19);
});
test('SQLite idempotency and unconfirmed/acceptance exclusion',()=>{
  const s=fixture();try {
    const id=record(s,'timeout',now-1000);record(s,'success',now-1000,id);
    assert.equal(s.db.prepare('SELECT count(*) n FROM records').get().n,1);
    assert.equal(s.db.prepare('SELECT kind FROM records').get().kind,'timeout');
    record(s,'acceptance',now-900);s.begin(node,'p','unconfirmed',now-500,'pending');
    s.complete('pending',{code:'HTTP_204_VERIFIED',phase:'evidence',detectedAt:now-400,completedAt:now-400});
    const n=snapshot(s,{now}).insufficient[0];assert.equal(n.samples,1);assert.equal(n.timeouts,1);
    s.confirm('unconfirmed',['n']);assert.equal(snapshot(s,{now}).insufficient[0].samples,1);
  }finally{s.close();}
});
test('durable restart recovers unfinished detections, starts a boundary and keeps identities',()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'stability-test-'));const file=path.join(dir,'db.sqlite');
  let s=fixture(file);
  try {
    record(s,'timeout',now-5000);s.begin(node,'p','old',now-4000,'unfinished');s.close();
    s=new StabilityStore(file);s.start(now-2000);s.touch(now);
    assert.equal(s.db.prepare("SELECT kind FROM records WHERE id='unfinished'").get().kind,'collection_error');
    record(s,'timeout',now-1000);
    assert.equal(s.db.prepare('SELECT count(*) n FROM nodes').get().n,1);
    assert.equal(snapshot(s,{now}).insufficient[0].longestFailure,1);
    assert.equal(s.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  }finally{s.close();assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('stability-test-'));rmSync(dir,{recursive:true});}
});
test('retention preserves at least 14 days and prunes only older than 15 days',()=>{
  const s=fixture();try {
    for(const [i,age] of [14*86400000,RETENTION_MS,RETENTION_MS+1].entries())record(s,'success',now-age,'retention'+i);
    s.prune(now);assert.equal(s.db.prepare('SELECT count(*) n FROM records').get().n,2);
  }finally{s.close();}
});
test('current streak is independent of historical window, missing is unknown not recovered',()=>{
  const s=fixture();try {
    s.db.prepare('DELETE FROM events').run();
    record(s,'timeout',now-WINDOWS['6h']-10000);record(s,'timeout',now-1000);
    let n=snapshot(s,{now}).insufficient[0];assert.equal(n.longestFailure,1);assert.equal(n.currentFailureStreak,2);
    s.touch(now+WINDOWS['6h']);n=snapshot(s,{now:now+WINDOWS['6h']}).insufficient[0];
    assert.equal(n.samples,0);assert.equal(n.currentState,'missing');assert.equal(n.currentFailureStreak,2);assert.ok(n.lastDetection);
    s.stop(now+WINDOWS['6h']+1);n=snapshot(s,{now:now+WINDOWS['6h']+2}).insufficient[0];assert.equal(n.currentState,'service_stop');assert.equal(n.currentFailureStreak,0);
  }finally{s.close();}
});
test('no extra probe requests and timestamps preserve actual result time',async()=>{
  let delayRequests=0;let last;
  const result=await probe(async route=>{
    if(route.includes('/delay?')){delayRequests++;last={time:new Date().toISOString(),delay:100};return{delay:100};}
    return{id:'r',extra:last?{[TEST_URL]:{alive:true,history:[last]}}:{}};
  },{id:'r',name:'日本01'});
  assert.equal(delayRequests,1);assert.equal(result.detectedAt,Date.parse(last.time));assert.equal(classify(result),'success');
  const timeout=await probe(async route=>{if(route.includes('/delay?'))throw fail('API_HTTP_504');return{id:'r'};},{id:'r',name:'日本01'});
  assert.equal(classify(timeout),'timeout');assert.ok(timeout.detectedAt>=timeout.startedAt);
});
test('HTTP read-only API validates host/origin, filters, CSV and exposes no filesystem',async()=>{
  const s=fixture();record(s,'timeout',now-1000);const server=createServer(s);
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(url+'/api/analysis')).status,200);
    assert.equal((await fetch(url+'/api/analysis?window=bad')).status,400);
    assert.equal((await fetch(url+'/api/analysis',{headers:{Origin:'https://example.com'}})).status,403);
    const hostStatus=await new Promise((resolve,reject)=>{const req=http.get(url+'/api/analysis',{headers:{Host:'attacker.test'}},r=>{r.resume();resolve(r.statusCode);});req.on('error',reject);});
    assert.equal(hostStatus,403);
    assert.equal((await fetch(url+'/api/analysis',{method:'POST'})).status,405);
    assert.equal((await fetch(url+'/runtime/stability.sqlite')).status,404);
    const response=await fetch(url+'/export.csv');assert.equal(response.status,200);assert.match(await response.text(),/riskScore/);
    const report=snapshot(s,{now});report.insufficient[0].name='=HYPERLINK("malicious")';assert.match(csv(report),/'=HYPERLINK/);
  }finally{await new Promise(r=>server.close(r));s.close();}
});
