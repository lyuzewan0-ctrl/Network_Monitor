import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState} from '../geolocation.mjs';
import {preAdmissionKeys} from '../admission.mjs';
import {earlyState} from '../early-rotation.mjs';
import {exchangeRows} from '../stability-web/presentation.mjs';
const now=1800000000000;
async function fixture(t){
 t.mock.method(Date,'now',()=>now);
 const store=new StabilityStore(':memory:');store.start(now);t.after(()=>store.close());
 const r=new Rotation(store);r.configure({regionRules:{}},now);
 const nodes=Array.from({length:55},(_,i)=>({key:'n'+i,name:'候选'+i,id:'i'+i,configVersion:'v',sourceId:'s',region:'US'}));
 const kuma={ensure:async()=>({id:1}),pauseExcept:async()=>{}};
 r.sync({profile:'p',nodes},nodes.slice(0,45).map(n=>n.key),now);await r.apply(()=>{},()=>now);r.recover(now);
 const s=r.state();s.lastRoundAt=now;s.roundAdmissions=0;r.save(s);
 const g=geoState(store);g.enabled=true;g.useLookup=true;
 g.results.n46={valid:{nodeKey:'n46',sourceId:'s',configVersion:'v',source:'fixture',region:'US',ip:'192.0.2.1',queriedAt:now,verifiedAt:now}};store.meta('geolocation',g);
 return {r,store,nodes,kuma,g};
}

test('full pool before due and during recovery still forecasts FIFO; it shares preparation membership but cannot become an entry transaction',async t=>{
 const f=await fixture(t),before=JSON.stringify(f.r.state()),geoBefore=JSON.stringify(geoState(f.store));
 const report=f.r.report(now);
 assert.equal(report.preview.count,0);assert.equal(report.preview.outgoing.length,0);assert.equal(report.preview.incomingTentative,true);
 assert.deepEqual(report.preview.incoming.map(n=>n.key),['n45','n46','n47','n48','n49']);
 assert.equal(report.preview.incoming[0].admissionVerified,false);assert.equal(report.preview.incoming[1].admissionVerified,true);
 assert.equal(JSON.stringify(f.r.state()),before);assert.equal(JSON.stringify(geoState(f.store)),geoBefore);
 assert.deepEqual(preAdmissionKeys(f.r.state(),f.g,f.r.expectedAdmission(f.r.state(),now),now),['n45','n47','n48','n49']);assert.equal(report.geolocation.queued,4);
 assert.equal(await f.r.finishRound({now,healthyKeys:f.nodes.slice(0,45).map(n=>n.key)}),false);
 assert.equal(Object.keys(f.r.state().profiles.p.active).length,45);assert.equal(f.r.state().profiles.p.queue[0],'n45');
 const rows=exchangeRows(report,'incoming');assert.match(rows[0].原因,/FIFO.*暂定/);assert.match(rows[0].等待条件,/等待轮换时间/);assert.match(rows[0].普通节点核验,/待执行核验/);
});

test('paused or unavailable collection keeps a forecast with its real waiting reason',async t=>{
 const f=await fixture(t);f.store.meta('producer',{state:'stopped'});
 assert.equal(f.r.report(now).preview.incoming[0].waitingReason,'等待采集恢复');
 const s=f.r.state();s.enabled=false;f.r.save(s);
 const report=f.r.report(now);assert.equal(report.preview.incoming.length,5);assert.equal(report.preview.incoming[0].waitingReason,'轮换已暂停');
 assert.equal(exchangeRows(report,'incoming')[0].预计时间,'轮换已暂停');
});

test('forecast respects real region caps and cooldown, including an explicit all-blocked result',async t=>{
 const f=await fixture(t),s=f.r.state();s.profiles.p.nodes.n45.region='HK';s.regionRules={HK:{enabled:true,limit:0,mode:'limit',slots:1}};earlyState(s).cooldowns.n46=now+3600000;f.r.save(s);
 let report=f.r.report(now);assert.equal(report.preview.incoming[0].key,'n47');assert.equal(report.preview.forecastSkipped[0].key,'n45');
 s.regionRules.US={enabled:true,limit:45,mode:'limit',slots:1};f.r.save(s);report=f.r.report(now);
 assert.equal(report.preview.incoming.length,0);assert.equal(report.preview.incomingTentative,true);assert.ok(report.preview.forecastSkipped.length);
});

test('an actual planned incoming group takes precedence over a tentative forecast',async t=>{
 const f=await fixture(t),s=f.r.state();delete s.profiles.p.active.n44;f.r.save(s);
 const report=f.r.report(now);assert.equal(report.preview.incoming.length,1);assert.equal(report.preview.incoming[0].key,'n45');assert.equal(report.preview.incomingTentative,undefined);
});

test('a forecast head is automatically verified before the due window; cache reuse, failure throttle and restart retain FIFO without expanding the group',async t=>{
 const f=await fixture(t),g=geoState(f.store),before=structuredClone(f.r.state());let clock=now,calls=[];
 for(const n of f.nodes.slice(0,45))g.results[n.key]={valid:{...g.results.n46.valid,nodeKey:n.key}};
 f.store.meta('geolocation',g);
 let geo=new Geolocation(f.store,{admissionPlan:(s,t)=>f.r.expectedAdmission(s,t)});
 const deps={now:()=>clock,token:async()=>'fixture',resolveNode:async job=>f.r.state().profiles.p.nodes[job.key],openSession:async n=>({lookupSelf:true,requestJSON:async()=>{calls.push(n.key);if(n.key==='n45'&&calls.filter(k=>k==='n45').length===1)throw Error('request_timeout');return {ip:'192.0.2.2',country_code:'US'};},close:async()=>{}})};
 await geo.tick(deps);assert.deepEqual(calls,['n45']);assert.equal(geoState(f.store).results.n45.nextAt,now+3600000);
 let report=f.r.report(now);assert.equal(report.preview.incoming[0].preparation,'retry_wait');assert.equal(report.preview.incoming[0].preparationRetryAt,now+3600000);
 const restarted=new Rotation(f.store);geo=new Geolocation(f.store,{admissionPlan:(s,t)=>restarted.expectedAdmission(s,t)});
 for(let i=0;i<10;i++)await geo.tick(deps);
 assert.deepEqual(calls,['n45','n47','n48','n49']);assert.equal(f.r.state().profiles.p.queue[0],'n45');
 assert.deepEqual(f.r.state().profiles.p.active,before.profiles.p.active);assert.equal(f.r.state().nextDue,before.nextDue);
 clock+=3600000;await geo.tick(deps);assert.deepEqual(calls,['n45','n47','n48','n49','n45']);
 report=f.r.report(clock);assert.equal(report.preview.incoming[0].preparation,'cached');assert.equal(report.preview.incoming[0].admissionVerified,true);assert.equal(report.preview.count,0);assert.ok(clock<report.nextDue);
});

test('paused rotation or disabled lookup does not automatically verify forecast candidates',async t=>{
 const f=await fixture(t),s=f.r.state();s.enabled=false;f.r.save(s);
 assert.deepEqual(preAdmissionKeys(s,f.g,f.r.expectedAdmission(s,now),now),[]);
 s.enabled=true;f.r.save(s);f.g.useLookup=false;f.store.meta('geolocation',f.g);
 assert.deepEqual(preAdmissionKeys(s,f.g,f.r.expectedAdmission(s,now),now),[]);
 assert.equal(f.r.report(now).preview.incoming[0].preparation,'disabled');
});
