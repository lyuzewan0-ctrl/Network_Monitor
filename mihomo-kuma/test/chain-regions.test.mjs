import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {ChainPool} from '../chain-pool.mjs';
import {ChainTransport} from '../chain-transport.mjs';
import {ChainRegions,chainRegionReport,REGION_TTL,REGION_RETRY} from '../chain-regions.mjs';
const BASE=1800000000000;
function fixture(t){
 let now=BASE;const store=new ChainStore(':memory:');store.start(now);t.after(()=>store.close());
 const campaign=new ChainCampaign(store,{clock:()=>now});
 const fronts=Array.from({length:3},(_,i)=>({key:'f'+i,name:'前置'+i,sourceId:'front',configVersion:'fversion'+i})),backs=[{key:'b0',name:'后置',sourceId:'back',configVersion:'bversion'}];
 campaign.init({fronts,backs,selected:fronts.map(n=>n.key)});const s=campaign.state();campaign.open(s,'steady',['f0','f1'],['b0'],now,'fixture');campaign.save(s);
 const regions=new ChainRegions(store,{clock:()=>now,token:async()=>'fixture-secret'});
 return {store,campaign,regions,clock:()=>now,advance:ms=>{now+=ms;store.touch(now);}};
}
function transport(f,{failRegion=false,sharedIP=true}={}){
 const calls={verify:0,region:0};let running=0,peak=0;
 return {calls,get peak(){return peak;},ensure:async()=>{},sample:async()=>({code:'HTTP_204_VERIFIED',phase:'evidence',ping:25,startedAt:f.clock(),detectedAt:f.clock(),completedAt:f.clock()}),
  verify:async target=>{calls.verify++;return {ip:sharedIP?'192.0.2.1':target.frontKey==='f0'?'192.0.2.1':'192.0.2.2'};},
  queryRegion:async(target,ip,token)=>{calls.region++;assert.equal(token,'fixture-secret');running++;peak=Math.max(peak,running);await new Promise(r=>setTimeout(r,2));running--;if(failRegion)throw Object.assign(Error('private-unsafe-body'),{geoCode:'http_rate_limited'});return {ip,country_code:'HK'};}};
}
const pool=(f,tr)=>new ChainPool({...f,transport:tr});
const insertExit=(f,target,extra={})=>{const row={key:target.key,version:target.configVersion,at:f.clock(),verified:true,ip:'192.0.2.1',...extra};f.store.db.prepare('INSERT INTO chain_exits VALUES (?,?,?,?,?)').run(randomUUID(),row.key,row.version,row.at,JSON.stringify(row));return row;};

test('new admitted combinations obtain their own path proof then share IP geography without extra probes or admission writes',async t=>{
 const f=fixture(t),tr=transport(f),before=JSON.stringify(f.campaign.batch());const round=await pool(f,tr).runRound();
 assert.equal(tr.calls.verify,2);assert.equal(tr.calls.region,1);assert.equal(round.valid,2);assert.equal(round.regionChecks,2);assert.equal(round.regionQueries,1);assert.equal(round.regionCacheHits,1);assert.ok(round.peakConcurrency<=3);
 const report=f.campaign.report();assert.ok(report.exits.filter(e=>e.regionLookup).every(e=>e.region==='HK'&&e.verified));
 assert.equal(JSON.stringify(f.campaign.batch()),before);assert.ok(!JSON.stringify(report).includes('fixture-secret'));
});

test('region failure is separate from successful sampling and path verification, survives restart and respects retry time',async t=>{
 const f=fixture(t),tr=transport(f,{failRegion:true});let p=pool(f,tr);await p.runRound();
 const failed=f.campaign.report();assert.equal(failed.round.valid,2);assert.equal(failed.round.exitErrors,0);assert.equal(failed.round.regionErrors,2);
 assert.ok(failed.exits.filter(e=>e.regionLookup).every(e=>e.verified&&e.regionStatus==='failed'&&e.regionRetryAt===BASE+REGION_RETRY));
 assert.ok(!JSON.stringify(failed).includes('private-unsafe-body'));
 f.advance(60000);p=pool({...f,regions:new ChainRegions(f.store,{clock:f.clock,token:async()=>'fixture-secret'})},tr);await p.runRound();assert.equal(tr.calls.region,1);
 f.advance(REGION_RETRY);const good=transport(f);const result=await pool({...f,regions:new ChainRegions(f.store,{clock:f.clock,token:async()=>'fixture-secret'})},good).runRound();
 assert.equal(result.regionChecks,1);assert.equal(good.calls.verify,0);assert.equal(good.calls.region,1);
 const latest=f.campaign.latestExits();assert.ok(latest.some(e=>e.regionLookup?.region==='HK'));assert.ok(latest.every(e=>e.at===BASE));
});

test('legacy admitted paths are supplemented one per natural round; no forecast or direct front recheck queries geography',async t=>{
 const f=fixture(t),tr=transport(f),targets=f.campaign.batch().targets;for(const target of targets)insertExit(f,target);
 f.campaign.report();assert.equal(tr.calls.region,0);let result=await pool(f,tr).runRound();assert.equal(result.regionChecks,1);assert.equal(tr.calls.verify,0);
 result=await pool(f,tr).runRound();assert.equal(result.regionChecks,1);assert.equal(tr.calls.region,1);assert.equal(result.regionCacheHits,1);
 const s=f.campaign.state();s.pending={kind:'promote',needed:2,retained:[],backs:['b0'],candidates:['f2'],checks:{},evaluatedAt:f.clock(),report:{}};f.campaign.save(s);
 result=await pool(f,tr).runRound();assert.equal(result.purpose,'recheck');assert.equal(result.regionChecks,0);assert.equal(tr.calls.region,1);
});

test('version and IP binding prevent historical geography from masquerading as current; cache expiry and a changed IP query anew',async t=>{
 const f=fixture(t),target=f.campaign.batch().targets[0],exit=insertExit(f,target),tr=transport(f);
 const first=await f.regions.lookup(target,exit,tr.queryRegion);exit.regionLookup=first.lookup;
 assert.equal(chainRegionReport(target,exit,f.clock(),21600000).region,'HK');
 assert.equal(chainRegionReport(target,{...exit,ip:'192.0.2.2'},f.clock(),21600000).region,null);
 assert.equal(chainRegionReport({...target,configVersion:'changed'},exit,f.clock(),21600000).region,null);
 const changed=await f.regions.lookup(target,{...exit,ip:'192.0.2.2'},tr.queryRegion);assert.equal(changed.networkRequests,1);
 f.advance(REGION_TTL);assert.equal(chainRegionReport(target,exit,f.clock(),21600000).region,null);
 const fresh=await f.regions.lookup(target,{...exit,at:f.clock()},tr.queryRegion);assert.equal(fresh.networkRequests,1);
});

test('a newly entered batch rechecks reused combination paths after entry while reusing only IP geography',async t=>{
 const f=fixture(t),tr=transport(f);await pool(f,tr).runRound();f.advance(60000);
 const s=f.campaign.state();f.campaign.open(s,'steady',['f0','f1'],['b0'],f.clock(),'new_batch');f.campaign.save(s);
 await pool(f,tr).runRound();assert.equal(tr.calls.verify,4);assert.equal(tr.calls.region,1);assert.equal(f.campaign.report().round.regionCacheHits,2);
});

test('invalid response, unavailable local and remote providers and invalid path never produce trusted geography',async t=>{
 const f=fixture(t),target=f.campaign.batch().targets[0],exit=insertExit(f,target);
 await assert.rejects(()=>f.regions.lookup({...target,backKey:null},exit,()=>{throw Error('NO_QUERY');}),/ADMITTED_PATH/);
 await assert.rejects(()=>f.regions.lookup(target,{...exit,verified:false},()=>{throw Error('NO_QUERY');}),/ADMITTED_PATH/);
 const bad=await f.regions.lookup(target,exit,async()=>({ip:'192.0.2.99',country_code:'HK'}));assert.equal(bad.lookup.error,'invalid_response');
 const missing=new ChainRegions(f.store,{clock:f.clock,token:async()=>null});
 const absent=await missing.lookup(target,{...exit,ip:'192.0.2.2'},()=>{throw Error('NO_QUERY');});assert.equal(absent.lookup.error,'geo_unavailable');assert.equal(absent.networkRequests,0);
});

test('region transport uses the admitted combination listener and routes IPinfo authorization through the proven TLS path',async()=>{
 let call;const tr=new ChainTransport({}, {routed:(get,opts)=>async(node,url,headers)=>{call={node,url,headers,opts,config:await get('/configs')};return {ip:'2001:db8::1',country_code:'US'};}});
 tr.prepared={available:new Set(['link']),ports:new Map([['link',12345]]),authorization:'Basic fixture-listener'};tr.live={'l-link':{id:'runtime-link'}};
 await tr.queryRegion({key:'link',backKey:'back'},'2001:db8::1','fixture-secret');
 assert.equal(call.node.name,'l-link');assert.equal(call.config['mixed-port'],12345);assert.equal(call.url,'https://api.ipinfo.io/lite/2001%3Adb8%3A%3A1');assert.equal(call.headers.Authorization,'Bearer fixture-secret');
 await assert.rejects(()=>tr.queryRegion({key:'link'},'192.0.2.1','fixture-secret'),/TARGET_INVALID/);
});

test('local city results bind to each proved combination, with no credential access or external region queries',async t=>{
 const f=fixture(t),tr=transport(f);
 let tokens=0;
 const database={version:'city-2026-12',lookup:()=>({region:'US',subdivision:'Washington',city:'Seattle',source:'DBIP-City-Lite'})};
 f.regions=new ChainRegions(f.store,{clock:f.clock,token:async()=>{tokens++;return null;},database});
 const round=await pool(f,tr).runRound();
 assert.equal(round.regionQueries,0);assert.equal(tokens,0);
 assert.equal(tr.calls.verify,2);assert.equal(round.regionCacheHits,1);
 const report=f.campaign.report(),target=report.batch.targets[0],exit=report.exits.find(e=>e.key===target.key);
 assert.equal(exit.city,'Seattle');assert.equal(exit.subdivision,'Washington');
 assert.equal(chainRegionReport(target,{...exit,ip:'192.0.2.42'},f.clock(),21600000).city,null);
 assert.equal(chainRegionReport(target,exit,f.clock()+21600001,21600000).subdivision,null);
});
