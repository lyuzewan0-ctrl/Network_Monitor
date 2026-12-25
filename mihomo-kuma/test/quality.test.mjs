import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {defaults,DAY,MiB,validate,stats,quality} from '../quality-model.mjs';
import {QualityStore,identity} from '../quality-store.mjs';
import {QualityService} from '../quality-service.mjs';
import {createServer} from '../stability-server.mjs';
import {StabilityStore} from '../stability-store.mjs';

const node=(key,opts={})=>({id:'ordinary:'+key,name:'sample '+key,kind:'ordinary',configVersion:'v1',
  online:true,p95:90,riskScore:2,samples:300,region:'JP',...opts});
const success={bytes:MiB,elapsed:1000,mbps:8.388608,reason:'LIMIT'};
function setup(t,nodes,sample=async()=>success){
  const db=new QualityStore(':memory:');
  const time={now:Date.now()};
  const svc=new QualityService(db,null,{clock:()=>time.now,candidates:async()=>nodes,sample});
  t.after(()=>svc.close());
  const c=defaults();c.sampleMiB=1;
  return {db,svc,time,c,task:c.tasks[0]};
}
test('reject malformed settings, dangerous addresses, cycles and out-of-range traffic',()=>{
  for(const url of ['http://a.com','https://a:b@a.com','https://127.1','https://[::1]','https://a.lan','https://a.com:999'])
    assert.throws(()=>validate({...defaults(),url}));
  for(const patch of [{sampleMiB:-1},{dailyMiB:2},{seconds:31},{concurrency:0},{peakEnd:18},{weights:{}}])
    assert.throws(()=>validate({...defaults(),...patch}));
  for(const patch of [{enabled:1},{minutes:14},{minutes:43201},{perRun:0},{perRun:41},{perRun:1.2}])
    assert.throws(()=>validate({...defaults(),pool:{...defaults().pool,...patch}}));
  const c=defaults(),t=c.tasks[0];
  t.minutes=10;assert.throws(()=>validate(c));t.minutes=15;
  c.tasks.push({...t,id:'two',from:t.id});t.from='two';assert.throws(()=>validate(c),/DEPENDENCY/);
  t.from='';t.steps.push({type:'online'});assert.throws(()=>validate(c));
});
test('migration is idempotent, crash reserves bytes, respects rolling budget, rejects newer schema',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'nm-quality-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'quality.sqlite'),now=Date.now(),c={...defaults(),dailyMiB:4};
  let db=new QualityStore(file);
  db.save(c,0);assert.throws(()=>db.save(c,0),/CHANGED/);
  const run=db.begin(c.tasks[0],c,now);
  db.reserve(run,node(1),c,now);db.close();
  db=new QualityStore(file);
  assert.equal(db.settings().revision,1);
  assert.equal(db.latest('standard').status,'INTERRUPTED');
  assert.equal(db.reserve(run,node(2),c,now+DAY-1),null);
  assert.equal(db.used(now+DAY),0);
  assert.equal(db.history('ordinary:1','v1',7,now,c).rows[0].reason,'INTERRUPTED');
  db.close();
  const newer=new DatabaseSync(file);newer.exec('PRAGMA user_version=2');newer.close();
  assert.throws(()=>new QualityStore(file),/NEWER_SCHEMA/);
});
test('filters in order, persists passing versions, blocks stale, changed or empty upstream results',async t=>{
  const attempts=[];
  const pool=[node(1),node(2,{online:false}),node(3,{p95:700}),node(4,{region:'US'}),
    node(5,{riskScore:25}),node(6,{excluded:true}),node(7)];
  const {svc,c,db,task,time}=setup(t,pool,async n=>{attempts.push(n.id);return n.id==='ordinary:7'?{...success,mbps:0.5}:success;});
  task.steps[2].codes=['JP'];
  const downstream={...task,id:'two',from:task.id,steps:[{type:'online'}]};
  c.tasks.push(downstream);validate(c);
  await svc.run(downstream,c);assert.equal(db.latest('two').status,'UPSTREAM');
  await svc.run(task,c);
  assert.deepEqual(attempts,['ordinary:1','ordinary:5','ordinary:7']);
  assert.deepEqual(db.latest(task.id).steps.map(s=>s.output),[5,4,3,2,1]);
  await svc.run(downstream,c);assert.deepEqual(db.latest('two').passed,[identity(pool[0])]);
  pool[0].configVersion='v2';await svc.run(downstream,c);assert.deepEqual(db.latest('two').passed,[]);
  task.steps[1].max=400;await svc.run(downstream,c);assert.equal(db.latest('two').status,'UPSTREAM');
  task.steps[1].max=500;time.now+=DAY;await svc.run(downstream,c);assert.equal(db.latest('two').status,'UPSTREAM');
});
test('parallel workers share reservations, refund short reads and rotate least recently sampled',async t=>{
  let active=0,peak=0;const seen=[];
  const {svc,c,db,time,task}=setup(t,[node(1),node(2),node(3),node(4)],async n=>{
    seen.push(n.id);peak=Math.max(peak,++active);await new Promise(r=>setTimeout(r,10));active--;
    return {...success,bytes:MiB/2};
  });
  c.concurrency=2;c.dailyMiB=2;
  const run=svc.run(task,c);
  assert.throws(()=>svc.run(task,c),/BUSY/);
  await run;
  assert.equal(peak,2);assert.equal(db.used(time.now),MiB*1.5);
  assert.equal(db.latest(task.id).steps[3].budget,1);
  c.dailyMiB=4;await svc.run(task,c);assert.deepEqual(seen,['ordinary:1','ordinary:2','ordinary:3','ordinary:4']);
  time.now+=16*60000;c.perRun=1;await svc.run(task,c);assert.equal(seen.length,5);
});
test('pool automation upgrades untouched settings once, preserves custom budgets and persists opt-out',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'nm-pool-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const revision of [0,2]){
    const file=path.join(dir,revision+'.sqlite');
    let db=new QualityStore(file);
    const {pool,...old}=defaults();
    old.dailyMiB=64;
    if(revision)old.tasks[0].minutes=120;
    db.db.exec('DROP TABLE pool_schedule');
    db.db.prepare('UPDATE settings SET revision=?,body=?').run(revision,JSON.stringify(old));
    db.finish(db.reserve(1,node(1),old,Date.now()),success);
    db.close();
    db=new QualityStore(file);
    const {config,revision:next}=db.settings();
    assert.equal(next,revision+1);
    assert.deepEqual(config,{...old,pool:{enabled:true,minutes:15,perRun:3},dailyMiB:revision?64:1152});
    assert.equal(db.used(Date.now()),MiB);
    config.pool={enabled:false,minutes:60,perRun:2};
    db.save(config,next);
    assert.throws(()=>db.save(defaults(),next),/CHANGED/);
    assert.equal('pool' in JSON.parse(db.db.prepare('SELECT body FROM settings').get().body),false);
    db.close();db=new QualityStore(file);
    assert.deepEqual(db.settings(),{config,revision:next+1});
    db.close();
  }
});
test('default pool shares 1152 MiB across 96 rounds, interleaves both kinds and rotates by oldest attempt',async t=>{
  const visits=[];
  const pool=Array.from({length:93},(_,i)=>node(i,{p95:3000,...(i<32?{kind:'chain',id:'chain:'+i}:{})}));
  const {svc,time,db}=setup(t,[...pool,node(101,{online:false}),node(102,{excluded:true})],async(n,c)=>{
    assert.equal(c.concurrency,1);assert.equal(c.seconds,6);assert.equal(c.sampleMiB,4);
    visits.push(n.id);return {...success,bytes:4*MiB};
  });
  assert.equal(svc.status().schedule.find(t=>t.id==='@pool').next,0);
  for(let i=0;i<96;i++){
    svc.tick();await svc.running;
    assert.equal(visits.length,(i+1)*3);
    assert.equal(svc.status().schedule.find(t=>t.id==='@pool').next,time.now+900000);
    time.now+=899999;svc.tick();assert.equal(svc.running,null);time.now++;
  }
  assert.equal(db.used(time.now-1),1152*MiB);
  assert.equal(db.used(time.now),1140*MiB);
  assert.deepEqual(new Set(visits.slice(0,3).map(id=>id.split(':')[0])),new Set(['chain','ordinary']));
  assert.deepEqual(new Set(visits.slice(0,93)),new Set(pool.map(n=>n.id)));
  assert.equal(db.latest('standard'),undefined);
  assert.deepEqual(db.latest('@pool').steps.map(s=>s.type),['online','speed']);
});
test('pool and manual jobs share the budget, cooldown and scheduler without changing custom schedules',async t=>{
  const {svc,c,time,db}=setup(t,[node(1),node(2),node(3)]);
  c.dailyMiB=2;c.pool.minutes=30;c.pool.perRun=2;
  db.save(c,0);
  svc.action({action:'measure',revision:1,scope:'ordinary',targets:['ordinary:1@v1']});
  svc.tick();assert.equal(db.latest('@pool'),undefined);await svc.running;
  svc.tick();await svc.running;
  const last=db.latest('@pool'),speed=last.steps[1];
  assert.equal(speed.cooldown,1);assert.equal(speed.budget,1);assert.equal(speed.tested,1);
  assert.equal(db.used(time.now),2*MiB);
  time.now+=15*60000;svc.tick();assert.equal(svc.running,null);
  c.pool.enabled=false;svc.action({action:'save',config:c,revision:1});
  assert.equal(svc.status().schedule.find(t=>t.id==='@pool').next,null);
  time.now+=DAY;svc.tick();assert.equal(db.latest('@pool').id,last.id);
  c.pool.enabled=true;db.save(c,2);svc.tick();await svc.running;
  assert.equal(db.latest('@pool').steps[1].tested,2);
  svc.tick();assert.equal(svc.running,null);
});
test('custom scheduling is opt-in, ordered by dependency, persists periods and can be cancelled',async t=>{
  const {svc,c,db,time,task}=setup(t,[node(1)],async(n,c,signal)=>{
    await new Promise(r=>signal.addEventListener('abort',r,{once:true}));return {reason:'CANCELLED',bytes:51};
  });
  c.pool.enabled=false;db.save(c,0);
  svc.tick();assert.equal(svc.running,undefined);
  task.enabled=true;c.tasks.unshift({...task,id:'child',from:task.id,steps:[{type:'online'}]});
  db.save(c,1);svc.tick();assert.equal(svc.current.task,task.id);
  await new Promise(r=>setImmediate(r));
  svc.action({action:'cancel',run:svc.current.id});await svc.running;
  assert.equal(db.used(time.now),51);assert.equal(db.latest(task.id).status,'CANCELLED');
  svc.tick();await svc.running;assert.equal(db.latest('child').status,'UPSTREAM');
  svc.tick();assert.equal(svc.running,null);
  time.now+=360*60000;svc.candidates=async()=>[];svc.tick();await svc.running;
  assert.equal(db.latest(task.id).status,'ok');
});
test('hourly, peak and CV use valid samples only, weights respect missing data and version isolation',t=>{
  const {db,c,time}=setup(t,[]),a=node(1),at=new Date(2026,2,1,19).getTime();
  time.now=at+6*3600000;
  for(const [i,mbps] of [10,30,null].entries()){
    const id=db.reserve(1,a,c,at+i*4*1800000);
    db.finish(id,{...success,mbps,reason:mbps?'LIMIT':'NETWORK'});
  }
  const {hourly,summary:s}=db.history(a.id,a.configVersion,1,time.now,c);
  assert.equal(hourly[19].avg,10);assert.equal(hourly[23].attempts,1);
  assert.equal(s.invalid,1);assert.equal(s.tests,2);assert.equal(s.avg,20);assert.equal(s.cv,0.5);assert.equal(s.peakCount,2);assert.equal(s.attempts,3);
  assert.equal(stats([{at,mbps:1}],c).cv,null);
  c.weights={speed:100,risk:0,delay:0,variation:0};
  assert.ok(Math.abs(quality(a,s,c).score-100*2/3)<0.001);
  const ranked=db.ranking([{...a,configVersion:'v2'}],1,time.now,c);
  assert.equal(ranked.find(n=>!n.archived).score,null);
  assert.equal(ranked.find(n=>n.archived).count,2);
});
test('manual pool measurements bind the exact version, preserve schedules and share cooldown',async t=>{
  const pool=[node(1),node(2,{online:false}),node(3,{excluded:true}),node(4,{id:'chain:4',kind:'chain'})];
  const hits=[];
  const {svc,db,time}=setup(t,pool,async n=>{hits.push(identity(n));return success;});
  const run=(targets,scope='ordinary')=>svc.action({action:'measure',scope,revision:0,targets});
  for(const invalid of [[],['ordinary:1'],['chain:4@v1'],['ordinary:1@v1','ordinary:1@v1'],
    Array.from({length:5},(_,i)=>'ordinary:'+i+'@v1')])assert.throws(()=>run(invalid),/INVALID_SELECTION/);
  run(['ordinary:1@v0']);await svc.running;
  assert.equal(db.latest('@manual').status,'TARGET_CHANGED');
  run(['ordinary:3@v1']);await svc.running;
  assert.equal(db.latest('@manual').status,'TARGET_CHANGED');
  run(['ordinary:1@v1','ordinary:2@v1']);await svc.running;
  assert.deepEqual(db.latest('@manual').passed,['ordinary:1@v1']);
  run(['ordinary:1@v1']);await svc.running;
  assert.equal(db.latest('@manual').steps[1].cooldown,1);
  run(['chain:4@v1'],'chain');await svc.running;
  assert.deepEqual(hits,['ordinary:1@v1','chain:4@v1']);
  assert.equal(db.latest('standard'),undefined);
  assert.deepEqual(db.settings(),{revision:0,config:defaults()});
  assert.equal(db.used(time.now),2*MiB);
  assert.equal(db.ranking(pool,7,time.now,defaults()).find(n=>n.id==='chain:4').lastAt,time.now);
});
test('Web API uses same-origin controls and read-only views never dispatch probes',async t=>{
  const {svc,db,c}=setup(t,[node(1)]),source=new StabilityStore(':memory:');
  const server=createServer(source,{quality:svc});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));source.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(v,h={})=>fetch(base+'/api/quality',{method:'POST',body:JSON.stringify(v),
    headers:{'content-type':'application/json','x-rotation-control':'1',...h}});
  for(const p of ['/quality','/quality.js','/quality.css','/api/quality','/api/quality?view=status'])
    assert.equal((await fetch(base+p)).status,200);
  assert.match(await (await fetch(base+'/quality')).text(),/content="0;url=\/"/);
  for(const path of ['/','/chain','/history','/connectivity','/exclusions','/chain-export','/subscriptions']){
    const response=await fetch(base+path);
    assert.equal(response.status,200);
    const page=await response.text();
    assert.doesNotMatch(page,/href="\/quality"/);
    if(['/','/chain','/history'].includes(path)){
      assert.doesNotMatch(page,/立即测速|综合分|评分完整|id="(?:measure|minScore|full)"/);
      assert.match(page,/id="pool-filter"/);
      assert.match(page,/id="quality-runs"/);
    }
  }
  for(const path of ['/quality.js','/workspace.js','/presentation.mjs']){
    const script=await (await fetch(base+path)).text();
    assert.doesNotMatch(script,/立即测速|综合分|综合评分|权重覆盖|qualityScore|qualityCoverage|minScore|['"]measure['"]/);
    if(path==='/quality.js'){
      assert.match(script,/msg\('quality\.scheduledPoolSpeedTests'\)/);
      assert.match(script,/msg\('quality\.customTestTasks'\)/);
      assert.match(script,/msg\('quality\.trendTitle',\{days\}\)/);
      assert.match(script,/msg\('quality\.trendDay'\)/);
    }
  }
  const invalid=await post({action:'measure',revision:0,scope:'ordinary',targets:[]});
  assert.equal(invalid.status,400);
  assert.equal((await invalid.json()).error,'INVALID_SELECTION');
  assert.equal((await post({},{origin:'http://foreign.invalid'})).status,403);
  assert.equal((await post({},{'x-rotation-control':'0'})).status,403);
  assert.equal((await post({action:'save',revision:0,config:c})).status,200);
  assert.equal((await post({action:'save',revision:0,config:c})).status,409);
  assert.equal(db.used(Date.now()),0);
  const initial=svc.status();
  assert.equal((await svc.read(new URL(base+'/api/quality?view=status&known='+initial.stamp))).runs,undefined);
  assert.equal((await post({action:'run',id:'standard',revision:1})).status,200);
  await svc.running;
  assert.notEqual(svc.status().stamp,initial.stamp);
  const r=await (await fetch(base+'/api/quality?view=history&id=ordinary:1&version=v1')).json();
  assert.equal(r.summary.count,1);
  assert.equal((await post({action:'measure',revision:1,scope:'ordinary',targets:['ordinary:1@v1']})).status,200);
  await svc.running;
  assert.equal(db.latest('@manual').steps[1].cooldown,1);
});
