import {defaultBook} from '../rule-model.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState} from '../geolocation.mjs';
import {earlyState} from '../early-rotation.mjs';
import {exchangeRows} from '../stability-web/presentation.mjs';
const now=1800000000000;
async function fixture(t,percent){
 t.mock.method(Date,'now',()=>now);
 const store=new StabilityStore(':memory:');store.start(now);t.after(()=>store.close());
 if(percent){const book=defaultBook();book.plans[0].normalPercent=percent;store.meta('ruleBook',book);}
 const r=new Rotation(store);r.configure({regionRules:{}},now);
 const nodes=Array.from({length:55},(_,i)=>({key:'n'+i,name:'候选'+i,id:'i'+i,configVersion:'v',sourceId:'s',region:'US'}));
 const kuma={ensure:async()=>({id:1}),pauseExcept:async()=>{}};
 r.sync({profile:'p',nodes},nodes.slice(0,45).map(n=>n.key),now);await r.apply(()=>{},()=>now);r.recover(now);
 const s=r.state();s.lastRoundAt=now;s.roundAdmissions=0;r.save(s);
 const g=geoState(store);g.enabled=true;g.useLookup=true;
 g.results.n46={valid:{nodeKey:'n46',sourceId:'s',configVersion:'v',source:'fixture',region:'US',ip:'192.0.2.1',queriedAt:now,verifiedAt:now}};store.meta('geolocation',g);
 return {r,store,nodes,kuma,g};
}

test('full pool before due and during recovery still forecasts FIFO; preview neither queues checks nor commits entries',async t=>{
 const f=await fixture(t,5),before=JSON.stringify(f.r.state()),geoBefore=JSON.stringify(geoState(f.store));
 const report=f.r.report(now);
 assert.equal(report.preview.count,0);assert.equal(report.preview.outgoing.length,0);assert.equal(report.preview.incomingTentative,true);
 assert.deepEqual(report.preview.incoming.map(n=>n.key),['n45','n46']);
 assert.equal(report.preview.incoming[0].admissionVerified,false);assert.equal(report.preview.incoming[1].admissionVerified,true);
 assert.equal(JSON.stringify(f.r.state()),before);assert.equal(JSON.stringify(geoState(f.store)),geoBefore);
 assert.equal(report.geolocation.queued,0);
 assert.equal(await f.r.finishRound({now,healthyKeys:f.nodes.slice(0,45).map(n=>n.key)}),false);
 assert.equal(Object.keys(f.r.state().profiles.p.active).length,45);assert.equal(f.r.state().profiles.p.queue[0],'n45');
 const rows=exchangeRows(report,'incoming');assert.match(rows[0].原因,/FIFO.*暂定/);assert.match(rows[0].等待条件,/等待轮换时间/);assert.match(rows[0].普通节点核验,/尚无有效核验结果/);
});

test('paused or unavailable collection keeps a forecast with its real waiting reason',async t=>{
 const f=await fixture(t);f.store.meta('producer',{state:'stopped'});
 assert.equal(f.r.report(now).preview.incoming[0].waitingReason,'等待采集恢复');
 const s=f.r.state();s.enabled=false;f.r.save(s);
 const report=f.r.report(now);assert.equal(report.preview.incoming.length,1);assert.equal(report.preview.incoming[0].waitingReason,'轮换已暂停');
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

test('automatic checks never query forecast candidates, even after a restart',async t=>{
 const f=await fixture(t,5),g=geoState(f.store);
 for(const n of f.nodes.slice(0,45))g.results[n.key]={valid:{...g.results.n46.valid,nodeKey:n.key}};
 f.store.meta('geolocation',g);
 for(const enabled of [true,false]){
  f.r.configure({enabled},now);
  assert.deepEqual(new Geolocation(f.store).planChecks(now),[]);
  const report=new Rotation(f.store).report(now);
  assert.equal(report.preview.incoming[0].preparation,'after_entry');
  assert.equal(report.preview.incoming[1].preparation,'cached');
  assert.equal(report.geolocation.queued,0);
 }
 g.enabled=false;f.store.meta('geolocation',g);
 assert.equal(f.r.report(now).preview.incoming[0].preparation,'disabled');
});
