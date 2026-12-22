import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {snapshot} from '../stability-analysis.mjs';
import {subscriptionHistory} from '../subscription-history.mjs';
import {createServer} from '../stability-server.mjs';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('only regular applied changes for the active profile set the comparison boundary',t=>{
 const store=new StabilityStore(':memory:');t.after(()=>store.close());new Rotation(store);
 store.meta('rotation',{currentProfile:'p',profiles:{p:{active:{}}}});
 const log=store.db.prepare('INSERT INTO rotation_log VALUES (?,?,?,?,?)');
 for(const [i,kind,status,profile] of [[1,'rotation','applied','p'],[2,'early_rotation','applied','p'],[3,'rotation','applying','p'],[4,'rotation','applied','q']]){
  log.run(String(i),i,kind,status,JSON.stringify({profile,incoming:[{key:'abc'}],appliedAt:i*100}));
 }
 assert.equal(snapshot(store,{table:true}).lastRotationAt,100);
});

test('daily stats require a full single-version day, ignore unconfirmed samples and apply exclusions',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'comparison-history-'));
 const store=new StabilityStore(path.join(dir,'stability.sqlite'));
 t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
 const now=new Date(2026,11,20,12).getTime(),day=new Date(2026,11,19).getTime();
 const quality=new DatabaseSync(path.join(dir,'quality.sqlite'));
 quality.exec('CREATE TABLE samples(target TEXT,version TEXT,at INTEGER,mbps REAL)');
 const insert=quality.prepare('INSERT INTO samples VALUES (?,?,?,?)');
 for(const [target,version,at,rate] of [
  ['ordinary:a','private-version',day-100,10],['ordinary:a','private-version',day+100,30],
  ['ordinary:a','private-version',day+86400000,1000],['ordinary:a','private-version',day+300,null],
  ['chain:a','private-version',day+200,1000],['ordinary:a','old',day+200,1000]
 ])insert.run(target,version,at,rate);
 quality.close();
 const nodes=['a','b','c','d','e'].map(key=>({key,id:key,region:'JP',name:'private-name',sourceId:'one',configVersion:'private-version'}));
 store.start(day);store.syncNodes('p',nodes,day);
 store.transaction(()=>{
  for(const n of nodes)for(let i=0;i<1440;i++){
   const at=day+i*60000;
   const id=store.begin(n.key==='b'&&i>=720?{...n,configVersion:'v2'}:n,'p',n.key==='c'&&i>900?'skip':'valid',at);
   store.complete(id,{code:i<14?'API_HTTP_504':'HTTP_204_VERIFIED',phase:i<14?'delay':'evidence',ping:125,completedAt:at,detectedAt:at,provenance:n.key==='e'?'acceptance':'production'});
  }
  store.confirm('valid');
  store.event('paused',day+4000000,'d');
 });
 const report=subscriptionHistory(store,{now});
 assert.equal(report.dates.length,14);
 assert.deepEqual(report.sources.one.flatMap(n=>n.rates.filter(Number.isFinite)),[14/1440]);
 const metric=report.sources.one.flatMap(n=>n.metrics).find(Boolean);
 assert.equal(metric.timeoutRate,14/1440);
 assert.equal(metric.p95,125);
 assert.equal(metric.longestFailure,14);
 assert.ok(Math.abs(metric.riskScore-100*(.4*14+.6*91)/1440)<1e-9);
 assert.deepEqual(metric.speeds[1],{count:1,avg:30,cv:null});
 assert.deepEqual(metric.speeds[7],{count:2,avg:20,cv:.5});
 assert.equal(JSON.stringify(report).includes('private-'),false);
 assert.equal(report.sources.one.find(n=>n.departures.length).departures[0],13);
 store.meta('manualExclusions',{revision:1,items:[{scope:'source',targets:['one'],startAt:day,endAt:day+14*60000}]});
 assert.equal(subscriptionHistory(store,{now}).sources.one.flatMap(n=>n.rates.filter(Number.isFinite))[0],0);
 const server=createServer(store);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>server.close());
 const url='http://127.0.0.1:'+server.address().port+'/api/subscription-history';
 assert.equal((await fetch(url)).status,200);
 assert.equal((await fetch(url,{method:'POST'})).status,405);
 assert.equal((await fetch(url,{headers:{Origin:'https://example.test'}})).status,403);
});
