import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ReportService} from '../report-service.mjs';
import {createReportService} from '../report-runtime.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {createServer} from '../stability-server.mjs';
import {historyReport} from '../report-history.mjs';
const workerURL=new URL('./report-worker-fixture.mjs',import.meta.url);
test('shared reports survive one disconnected reader and abandoned jobs are never reused',async t=>{
 const service=new ReportService({workerURL});t.after(()=>service.close());
 const a=new AbortController(),b=new AbortController(),options={delay:30};
 const first=service.get('slow',options,a.signal),second=service.get('slow',options,b.signal);
 assert.equal(first,second);a.abort();assert.equal((await second).calls,1);
 service.invalidate();
 const c=new AbortController(),old=service.get('slow',options,c.signal);c.abort();
 const replacement=service.get('slow',options);
 assert.notEqual(old,replacement);await assert.rejects(old,/REPORT_CANCELLED/);assert.equal((await replacement).calls,3);
});

test('coalesces concurrent reads, invalidates writes and clock expiry, never caches an in-flight obsolete result',async t=>{
  let revision=0,clock=0;
  const service=new ReportService({workerURL,revision:()=>revision,clock:()=>clock,ttl:2000});t.after(()=>service.close());
  const first=service.get('echo',{delay:50}),second=service.get('echo',{delay:50});
  assert.equal(first,second);assert.equal((await first).calls,1);assert.equal((await service.get('echo',{delay:50})).calls,1);
  revision++;assert.equal((await service.get('echo',{delay:50})).calls,2);
  clock=2001;assert.equal((await service.get('echo',{delay:50})).calls,3);
  const old=service.get('slow',{delay:80});service.invalidate();await old;
  assert.equal((await service.get('slow',{delay:80})).calls,5);
});
test('worker exceptions are retryable and crashed workers reject pending reads then recover',async t=>{
  const service=new ReportService({workerURL});t.after(()=>service.close());
  await assert.rejects(service.get('retry'),/TEMPORARY/);
  assert.equal((await service.get('retry')).calls,2);
  await assert.rejects(service.get('crash'),/UNAVAILABLE/);
  assert.equal((await service.get('echo')).calls,1);
});
test('static pages respond during CPU-bound report work; ETag retains local-only protections',async t=>{
  const service=new ReportService({workerURL}),store=new StabilityStore(':memory:');
  const server=createServer(store,{reports:{get:()=>service.get('slow',{delay:1500}),invalidate:()=>service.invalidate()}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));await service.close();store.close();});
  const url='http://127.0.0.1:'+server.address().port;let done=false;
  const report=fetch(url+'/api/chain').then(r=>r.json()).then(()=>{done=true;});
  await new Promise(r=>setTimeout(r,75));
  const css=await fetch(url+'/workspace.css');assert.equal(css.status,200);assert.equal(done,false);
  const tag=css.headers.get('etag');assert.ok(tag);assert.equal((await fetch(url+'/workspace.css',{headers:{'If-None-Match':tag}})).status,304);
  assert.equal((await fetch(url+'/workspace.css',{headers:{Origin:'https://example.test'}})).status,403);
  await report;
});
test('real read-only worker observes external SQLite commits, local invalidation and time expiry',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'monitor-report-')),file=path.join(dir,'stability.sqlite');
  const store=new StabilityStore(file);new Rotation(store);store.meta('producer',{heartbeat:1,state:'running'});
  const service=createReportService(store,{stabilityFile:file,chainFile:path.join(dir,'missing.sqlite')});
  t.after(async()=>{await service.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  assert.equal((await service.get('analysis',{window:'24h'})).producer.heartbeat,1);
  const writer=new StabilityStore(file);writer.meta('producer',{heartbeat:2,state:'running'});writer.close();
  assert.equal((await service.get('analysis',{window:'24h'})).producer.heartbeat,2);
  store.meta('producer',{heartbeat:3,state:'running'});service.invalidate();
  assert.equal((await service.get('analysis',{window:'24h'})).producer.heartbeat,3);
  assert.ok((await service.get('rotation')).geolocation);
  assert.equal((await service.get('chain')).state,'not_started');
  const [first,second]=await Promise.all([service.subscriptionHistory(),service.subscriptionHistory()]);
  assert.equal(first,second);
  assert.equal(first.dates.length,14);
  assert.equal(first,await service.subscriptionHistory());
  store.meta('manualExclusions',{items:[],revision:1});
  assert.notEqual(first,await service.subscriptionHistory());
});
test('history reads retain audit pagination without invoking current scoring',()=>{
  const store=new StabilityStore(':memory:');new Rotation(store);
  try {
    for(let i=0;i<55;i++)store.db.prepare('INSERT INTO rotation_log VALUES (?,?,?,?,?)').run('id'+i,i,'test','done',JSON.stringify({i}));
    const first=historyReport(store,{},'missing-test-chain.sqlite');
    assert.equal(first.rotation.logs.length,50);assert.equal(first.rotation.logs[0].data.i,54);
    const next=historyReport(store,{before:first.rotation.nextLogCursor},'missing-test-chain.sqlite');
    assert.equal(next.rotation.logs.length,5);assert.equal(next.rotation.logs.at(-1).data.i,0);assert.equal(next.rotation.nextLogCursor,null);
  } finally {store.close();}
});
