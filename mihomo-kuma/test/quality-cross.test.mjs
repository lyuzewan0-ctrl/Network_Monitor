import http from 'node:http';
import {download} from '../quality-probe.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {QualityStore} from '../quality-store.mjs';
import {QualityService} from '../quality-service.mjs';
import {defaults,validate,stats,MiB,DAY,quality,signature} from '../quality-model.mjs';
import {downloads,balanced} from '../quality-data.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {defaultPlan,compilePlan} from '../rule-model.mjs';
import {qualityPlan,measurements} from '../rule-quality.mjs';
import {readSpeeds,ordinaryCompare} from '../ordinary-export.mjs';
import {inheritObservation,observationIdentity} from '../observation-policy.mjs';
import {digest} from '../core.mjs';

const urls=['https://one.example.org/a','https://one.example.org/b','https://two.example.org/c'];
const config=()=>({...defaults(),url:urls[1],cross:true,endpoints:urls.map(url=>({url,enabled:true}))});
const node=(key,kind='ordinary')=>({key,id:kind+':'+key,name:key,kind,configVersion:'old',online:true});
const ok={bytes:MiB,elapsed:1000,mbps:12,reason:'LIMIT'};
const now=1800000000000;
function dir(t){
 const root=mkdtempSync(join(tmpdir(),'nm-download-'));
 t.after(()=>rmSync(root,{force:true,recursive:true}));
 return join(root,'quality.sqlite');
}
test('all endpoints validated, disabled endpoints excluded, upstream bound to order',()=>{
 const c=config();
 validate(c);
 for(const url of ['http://a.com','https://127.1','https://a.internal','https://a:b@a.com',urls[0]]){
  assert.throws(()=>validate({...c,endpoints:[...c.endpoints,{url,enabled:false}]}));
 }
 const before=signature(c,c.tasks[0]);c.endpoints.reverse();
 assert.notEqual(signature(c,c.tasks[0]),before);
 c.endpoints[0].enabled=false;c.endpoints[2].enabled=false;
 assert.throws(()=>validate(c));c.cross=false;validate(c);
 c.endpoints[1].enabled=false;assert.throws(()=>validate(c));
});
test('two pools rotate independently, stagger starts, failures consume one turn, restart and refresh keep progress',async t=>{
 const file=dir(t),c=config(),nodes=[node('a'),node('b','chain'),node('c')],visits=new Map();
 let time=now;
 for(let i=0;i<7;i++){
  const q=new QualityStore(file);
  if(!i)q.save(c,0);
  const svc=new QualityService(q,null,{clock:()=>time,candidates:async()=>nodes,sample:async(n,c)=>{
   if(!visits.has(n.id))visits.set(n.id,[]);
   visits.get(n.id).push(c.url);
   return i%2?ok:{reason:'TIMEOUT'};
  }});
  svc.tick();await svc.running;
  assert.equal(q.latest('@pool').steps[1].tested,3);
  for(const n of nodes)n.configVersion='v'+i;
  assert.ok(nodes.every(n=>q.last(n)===time));
  await svc.close();
  time+=900000;
 }
 assert.equal(visits.size,3);
 for(const [i,values] of [...visits.values()].entries()){
  assert.deepEqual(values,Array.from({length:7},(_,j)=>urls[(i+j)%3]));
 }
});
test('reservation rollback, interruption, single mode and live reorder do not reset cross cursor',()=>{
 const q=new QualityStore(':memory:'),c=config(),n=node('n');
 try{
  c.dailyMiB=c.sampleMiB;
  assert.equal(q.endpoint(q.reserve(1,n,c,now)),urls[0]);
  assert.equal(q.reserve(2,n,c,now+1),null);
  c.cross=false;assert.equal(q.endpoint(q.reserve(3,n,c,now+DAY)),urls[1]);
  c.cross=true;c.endpoints.reverse();
  assert.equal(q.endpoint(q.reserve(4,n,c,now+2*DAY)),urls[2]);
  c.endpoints[2].enabled=false;
  assert.equal(q.endpoint(q.reserve(5,n,c,now+3*DAY)),urls[1]);
 }finally{q.close();}
});
test('zero policy, single success, all failure, shared outage, invalid and ambiguous failures',()=>{
 const c=defaults(),failed={mbps:null,reason:'TLS',endpoint:urls[0]};
 for(const reason of ['ROUTE','CORE','STALE','CANCELLED','PROBE_INTERFACE_CHANGED','CONTENT','HTTP_503','INTERRUPTED','CERTIFICATE','LOCAL_CONNECT','TARGET_CHANGED','UNKNOWN','NETWORK']){
  assert.equal(stats([{reason}],c).invalid,1);
 }
 const s=stats([ok,failed,{reason:'ROUTE'}],c);
 assert.equal(s.effectiveAvg,6);assert.equal(s.successAvg,12);assert.equal(s.cv,1);assert.equal(s.successRate,.5);
 assert.equal(quality({},s,{...c,weights:{speed:100}}).score,20);
 const filtered=stats([ok,failed],{...c,zeroFailures:false});
 assert.equal(filtered.avg,12);assert.equal(filtered.cv,null);assert.equal(filtered.tests,2);
 const zeros=stats([failed,{reason:'CONNECT'},{reason:'TIMEOUT'}],c);
 assert.equal(zeros.avg,0);assert.equal(zeros.cv,null);assert.equal(zeros.successAvg,null);
 assert.equal(stats([{reason:'CORE'}],c).avg,null);
 const group=[{...failed,target:'a',run:1,host:'a'},{...failed,target:'b',run:1,host:'a'}];
 assert.equal(stats(group,c).invalid,2);
 assert.equal(stats([...group,{...ok,target:'c',run:1,host:'b'}],c).invalid,2);
 assert.equal(stats([...group,{...ok,target:'c',run:1,host:'a',endpoint:urls[0]}],c).validFailures,2);
 assert.equal(stats([{reason:'TLS',host:'legacy'}],c).invalid,1);
 assert.equal(failed.mbps,null);
});
for(const kind of ['ordinary','chain'])test(kind+' fingerprint continuity, evidence isolation, original rows and rule parity',t=>{
 const file=dir(t),q=new QualityStore(file),s=new StabilityStore(':memory:'),c=defaults();
 s.qualityDb=q.db;
 try{
  const base={server:'s',port:1,type:'p',password:'a',network:'tcp','client-fingerprint':'x'};
  const version=(x,back='b')=>kind==='ordinary'?observationIdentity(x):digest([observationIdentity(x),back]);
  const a={...node('a',kind),observationVersion:version(base)};
  q.finish(q.reserve(1,a,c,now-DAY),ok);
  const b=inheritObservation(a,{...a,configVersion:'new',observationVersion:version({...base,'client-fingerprint':'y'}),versionSince:now});
  q.finish(q.reserve(2,b,c,now),{reason:'TIMEOUT'});
  const h=q.history(b.id,'new',7,now,c,b);
  assert.equal(h.summary.inherited,1);assert.equal(h.summary.avg,6);
  assert.equal(q.ranking([b],7,now,c).length,1);
  assert.deepEqual(h.rows.map(r=>[r.version,r.mbps,r.reason]),[['old',12,'LIMIT'],['new',null,'TIMEOUT']]);
  for(const diff of [{port:2},{type:'z'},{password:'b'},{network:'ws'},{server:'other'}]){
   const other=inheritObservation(b,{...a,configVersion:'different',observationVersion:version({...base,...diff})});
   assert.equal(downloads(q.db,0,now).forNode(a.id,other).length,0);
  }
  if(kind==='chain')assert.equal(downloads(q.db,0,now).forNode(a.id,inheritObservation(b,{configVersion:'x',observationVersion:version(base,'other')})).length,0);
  const plan=defaultPlan();
  plan[kind].formula='effectiveAvg + successAvg + successRate + tests + cv';
  plan[kind].samples=2;
  plan.rules=['tag','protect','preferExport','triggerQuality'].map(action=>({action,enabled:true,name:action,scope:'all',tag:action==='tag'?'x':'',
   when:{join:'all',items:[{field:'tests',op:'ge',value:2},{field:'successRate',op:'lt',value:.8},{field:'zeroFailures',op:'eq',value:1}]}}));
  const r=qualityPlan(s,kind,[b],compilePlan(plan),now).checks[0];
  assert.equal(r.mean,6);assert.equal(r.score,21.5);assert.equal(r.tests,2);assert.equal(r.cv,1);
  assert.ok(r.ruleFlags.protect&&r.ruleFlags.preferExport&&!r.ruleFlags.triggerQuality);assert.deepEqual(r.ruleTags,['x']);
  plan[kind].ruleMetrics={exact:true,speed:5};
  const policy=compilePlan(plan);
  const custom=measurements(s,kind,[b],plan[kind],now,policy.quality[kind],true).stats.get('a');
  assert.equal(custom.tests,0);assert.equal(custom.downloadScore,r.score);
  assert.equal(measurements(s,kind,[b],plan[kind],now).stats.get('a').tests,2);
  if(kind==='ordinary'){
   const row={...b,active:true};readSpeeds(file,[row],'1week',now,[]);
   assert.equal(row.mbps,undefined);assert.equal(row.download.effectiveAvg,6);
   assert.ok(ordinaryCompare('effectiveAvg')(row,{download:{effectiveAvg:1}})<0);
  }
 }finally{q.close();s.close();}
});
test('legacy host stays unknown, new URLs remain separate and incomplete circuits remain visible to custom rules',()=>{
 const q=new QualityStore(':memory:'),c=config(),n=node('a');
 try{
  q.db.prepare("INSERT INTO samples(target,version,at,reason,bytes,elapsed,mbps,host) VALUES(?,?,?,'LIMIT',1,1,12,'one.example.org')").run(n.id,n.configVersion,now-1);
  for(let i=0;i<3;i++)q.finish(q.reserve(i,n,c,now+i),ok);
  const h=q.history(n.id,n.configVersion,1,now+3,c);
  assert.equal(h.addresses.length,4);assert.ok(h.addresses[0].hostOnly);
  assert.equal(h.rows[0].endpoint,null);
  assert.equal(balanced(h.rows,c),false);assert.equal(balanced(h.rows.slice(1),c),true);
  assert.equal(balanced(h.rows.slice(2),c),false);
 }finally{q.close();}
});

test('historical task filters reuse evidence, reject missing CV, change lineage and never download',async()=>{
 const q=new QualityStore(':memory:'),n=node('k'),c=defaults();
 const svc=new QualityService(q,null,{clock:()=>now,candidates:async()=>[n],sample:async()=>assert.fail('unexpected request')});
 const task=c.tasks[0],step={type:'history',days:7,tests:1,cv:100,effectiveAvg:6,successAvg:12,successRate:50};
 task.steps=[step];validate(c);
 try{
  q.finish(q.reserve(100,n,c,now-DAY),ok);
  await svc.run(task,c);assert.equal(q.latest(task.id).passed.length,0);
  q.finish(q.reserve(101,n,c,now-10),{reason:'TIMEOUT'});
  await svc.run(task,c);assert.equal(q.latest(task.id).passed.length,1);
  const prior=signature(c,task);c.zeroFailures=false;
  assert.notEqual(signature(c,task),prior);
  await svc.run(task,c);assert.equal(q.latest(task.id).passed.length,0);
  assert.equal(q.db.prepare('select count(*) n from samples').get().n,2);
 }finally{await svc.close();}
});

test('local core unreachable, proxy authentication and tunnel failure have distinct attribution',async t=>{
 const server=http.createServer();
 let status=502;
 server.on('connect',(_,socket)=>socket.end('HTTP/1.1 '+status+' Rejected\r\n\r\n'));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>server.close());
 const core={port:server.address().port,authorization:'test'};
 const run=()=>download(core,{},defaults(),new AbortController().signal);
 const failed=await run();assert.equal(failed.reason,'CONNECT');assert.equal(failed.detail,'CONNECT_502');
 status=407;assert.equal((await run()).reason,'CORE');
 await new Promise(resolve=>server.close(resolve));
 assert.equal((await run()).reason,'LOCAL_CONNECT');
});
