import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState,regionDetails,WEEK} from '../geolocation.mjs';
import {routeMatches,createRoutedJSON} from '../geo-transport.mjs';
import {createServer} from '../stability-server.mjs';

async function fixture(t,file=':memory:'){
  let now=1800000000000;const f={store:new StabilityStore(file),now:()=>now,advance:n=>{now+=n;}};
  f.store.start(now);f.r=new Rotation(f.store);f.nodes=[{key:'a',name:'香港测试',region:'HK',id:'live-a'},{key:'b',name:'其他测试',region:'OTHER',id:'live-b'}];
  f.r.sync({profile:'test',nodes:f.nodes},[],now);await f.r.apply(()=>{},f.now);
  f.geo=new Geolocation(f.store);f.calls=[];f.deps={now:f.now,resolveNode:async job=>f.nodes.find(n=>n.key===job.key),token:async()=>'test-only-secret',
    requestJSON:async(n,url,headers)=>{f.calls.push({key:n.key,url,headers});return url.includes('ipify')?{ip:'8.8.8.8'}:{ip:'8.8.8.8',country_code:'US',country:'United States'};}};
  t.after(()=>f.store.close());return f;
}
test('disabled makes zero requests; enabling first admission runs once independently, caches by exit IP, never touches statistics',async t=>{
  const f=await fixture(t);f.deps.token=async()=>{f.tokens=(f.tokens??0)+1;return 'test-only-secret';};
  f.geo.configure({enabled:false});await f.geo.tick(f.deps);assert.equal(f.calls.length,0);assert.equal(f.tokens,undefined);
  f.geo.configure({enabled:true});await f.geo.tick(f.deps);await f.geo.tick(f.deps);await f.geo.tick(f.deps);
  assert.equal(f.calls.length,3);assert.equal(f.calls.filter(c=>c.url.includes('ipinfo')).length,1);
  assert.equal(geoState(f.store).results.b.cacheHit,true);assert.equal(geoState(f.store).cache['8.8.8.8'].region,'US');
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,0);
  assert.ok(!JSON.stringify(geoState(f.store)).includes('test-only-secret'));
  f.geo.configure({enabled:false});f.advance(WEEK+1);await f.geo.tick(f.deps);assert.equal(f.calls.length,3);
});
test('label default, manual override, valid lookup preference, mismatch and expiration fallback',async t=>{
  const f=await fixture(t);f.geo.configure({enabled:true});await f.geo.tick(f.deps);
  let d=regionDetails(f.nodes[0],geoState(f.store),f.now());assert.equal(d.effectiveRegion,'HK');assert.equal(d.lookup.mismatch,true);
  f.geo.configure({useLookup:true});d=regionDetails(f.nodes[0],geoState(f.store),f.now());assert.equal(d.effectiveRegion,'US');
  f.geo.configure({override:{key:'a',region:'JP'}});assert.equal(regionDetails(f.nodes[0],geoState(f.store),f.now()).effectiveRegion,'JP');
  f.geo.configure({override:{key:'a',region:null}});f.advance(WEEK+1);d=regionDetails(f.nodes[0],geoState(f.store),f.now());
  assert.equal(d.effectiveRegion,'HK');assert.equal(d.lookup.stale,true);assert.equal(d.lookup.fallback,true);assert.equal(d.lookup.region,'US');
});
test('self lookup observes IP and region on one target connection; failures do not trigger a hidden retry',async t=>{
 const f=await fixture(t);f.geo.configure({enabled:true});let calls=0,closed=0;
 f.deps.openSession=async()=>({lookupSelf:true,evidence:[],requestJSON:async(n,url,headers)=>{calls++;assert.equal(url,'https://api.ipinfo.io/lite/me');assert.equal(headers.Authorization,'Bearer test-only-secret');return {ip:'1.1.1.1',country_code:'AU'};},close:async()=>{closed++;}});
 await f.geo.tick(f.deps);assert.equal(calls,1);assert.equal(closed,1);assert.equal(geoState(f.store).results.a.valid.ip,'1.1.1.1');assert.equal(geoState(f.store).results.a.valid.region,'AU');
 f.deps.openSession=async()=>({lookupSelf:true,requestJSON:async()=>{calls++;throw Object.assign(Error('tls_failed'),{code:'ECONNRESET'});},close:async()=>{closed++;}});
 await f.geo.tick(f.deps);assert.equal(calls,2);assert.equal(closed,2);assert.equal(geoState(f.store).results.b.failure.detail,'ECONNRESET');assert.equal(f.calls.length,0);
});
test('single failure retains valid history; unprovable routes and changed exit IP fall back without clearing history',async t=>{
  const f=await fixture(t);f.geo.configure({enabled:true,useLookup:true});await f.geo.tick(f.deps);const valid=geoState(f.store).results.a.valid;
  f.advance(61000);f.geo.request(['a'],f.now());f.deps.requestJSON=async()=>{throw new Error('query_failed');};await f.geo.tick(f.deps);
  assert.deepEqual(geoState(f.store).results.a.valid,valid);assert.equal(regionDetails(f.nodes[0],geoState(f.store),f.now()).effectiveRegion,'US');
  f.advance(61000);f.geo.request(['a'],f.now());f.deps.requestJSON=async()=>{throw new Error('route_unverified');};await f.geo.tick(f.deps);
  assert.deepEqual(geoState(f.store).results.a.valid,valid);assert.equal(regionDetails(f.nodes[0],geoState(f.store),f.now()).effectiveRegion,'HK');
  f.advance(61000);f.geo.request(['a'],f.now());f.deps.requestJSON=async(n,url)=>{if(url.includes('ipify'))return {ip:'1.1.1.1'};throw new Error('query_failed');};await f.geo.tick(f.deps);
  const d=regionDetails(f.nodes[0],geoState(f.store),f.now());assert.equal(d.lookup.ip,'8.8.8.8');assert.equal(d.lookup.observedIP,'1.1.1.1');assert.equal(d.lookup.fallback,true);
});
test('weekly refresh expires cache; reentry reuses a still valid exit without additional requests',async t=>{
  const f=await fixture(t);f.geo.configure({enabled:true});await f.geo.tick(f.deps);await f.geo.tick(f.deps);
  f.advance(WEEK+1);await f.geo.tick(f.deps);assert.equal(f.calls.filter(c=>c.url.includes('ipinfo')).length,2);
  await f.geo.tick(f.deps);const count=f.calls.length;
  for(let i=0;i<10;i++)await f.geo.tick(f.deps);assert.equal(f.calls.length,count);
  f.advance(61000);const s=f.r.state();s.profiles.test.active.a.enteredAt=f.now();f.r.save(s);await f.geo.tick(f.deps);
  assert.equal(f.calls.length,count);assert.ok(geoState(f.store).results.a.entry<f.now());
});
test('manual jobs and IP cache survive restart; interrupted claims back off and disabled clears queued requests',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'geo-test-'));const f=await fixture(t,path.join(dir,'db.sqlite'));
  t.after(()=>{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('geo-test-'));rmSync(dir,{recursive:true,force:true});});
  f.geo.configure({enabled:true});await f.geo.tick(f.deps);f.geo.request(['b'],f.now());
  f.store.close();f.store=new StabilityStore(path.join(dir,'db.sqlite'));f.geo=new Geolocation(f.store);assert.deepEqual(geoState(f.store).jobs,['b']);
  await f.geo.tick(f.deps);assert.equal(geoState(f.store).results.b.cacheHit,true);
  const g=geoState(f.store);g.claim={key:'a',at:f.now(),id:'interrupted'};f.store.meta('geolocation',g);
  f.advance(61000);await f.geo.tick(f.deps);assert.equal(geoState(f.store).results.a.error,'interrupted');assert.ok(geoState(f.store).results.a.valid);
  f.geo.request(['a'],f.now());f.geo.configure({enabled:false});assert.deepEqual(geoState(f.store).jobs,[]);assert.throws(()=>f.geo.request(['a']),/GEO_DISABLED/);
});
test('unavailable database without optional token and malformed response stay unverified, redact provider errors and never retry at probe frequency',async t=>{
  const f=await fixture(t);f.geo.configure({enabled:true});f.deps.token=async()=>null;await f.geo.tick(f.deps);
  assert.equal(geoState(f.store).results.a.error,'geo_unavailable');assert.equal(f.calls.length,1);assert.match(f.calls[0].url,/ipify/);
  f.deps.token=async()=>'secret';f.deps.requestJSON=async()=>{throw new Error('secret response body');};await f.geo.tick(f.deps);
  assert.equal(geoState(f.store).results.b.error,'query_failed');assert.ok(!JSON.stringify(geoState(f.store)).includes('secret'));await f.geo.tick(f.deps);assert.equal(f.calls.length,1);
});
test('connection proof requires exact socket and final outbound, not entry server IP, dialer or selected group',()=>{
  const node={name:'target'};const metadata={sourcePort:'51234',sourceIP:'127.0.0.1',host:'api.ipinfo.io',destinationPort:'443',network:'tcp'};
  const c={connections:[{metadata,chains:['target','Group']}]};const socket={port:51234,host:'api.ipinfo.io'};
  assert.equal(routeMatches(c,node,socket),true);
  for(const changes of [{sourcePort:'51235'},{sourceIP:'192.0.2.1'},{host:'other'},{destinationPort:'80'},{network:'udp'}])assert.equal(routeMatches({connections:[{metadata:{...metadata,...changes},chains:['target']}]},node,socket),false);
  assert.equal(routeMatches({connections:[{metadata,chains:['other','target']}]},node,socket),false);assert.equal(routeMatches({connections:[...c.connections,...c.connections]},node,socket),false);
});
test('transport sends token only after route proof on the same TLS socket, rejects mismatch with no HTTP lookup or selector writes',async t=>{
  let lookupCalls=0,matching=true;const apiCalls=[];const node={name:'target',id:'live'};
  const raw=new EventEmitter();raw.localPort=51234;raw.destroy=()=>{};const secure=new EventEmitter();secure.destroy=()=>{};
  t.mock.method(http,'request',options=>{assert.equal(options.method,'CONNECT');assert.equal(options.host,'127.0.0.1');const req=new EventEmitter();req.destroy=()=>{};req.end=()=>queueMicrotask(()=>req.emit('connect',{statusCode:200},raw,Buffer.alloc(0)));return req;});
  t.mock.method(tls,'connect',options=>{assert.equal(options.socket,raw);assert.equal(options.rejectUnauthorized,true);queueMicrotask(()=>secure.emit('secureConnect'));return secure;});
  t.mock.method(https,'get',(url,options,cb)=>{lookupCalls++;assert.equal(options.agent.createConnection(),secure);assert.equal(options.headers.Authorization,'Bearer test-secret');assert.ok(apiCalls.includes('/connections'));
    const req=new EventEmitter();req.destroy=()=>{};queueMicrotask(()=>{const res=new EventEmitter();res.statusCode=200;cb(res);res.emit('data',Buffer.from('{"ip":"8.8.8.8","country_code":"US"}'));res.emit('end');});return req;});
  const get=async route=>{apiCalls.push(route);if(route==='/version')return {version:'v1.19.29',meta:true};if(route==='/configs')return {'mixed-port':7897};
    if(route==='/connections')return {connections:[{metadata:{sourcePort:'51234',sourceIP:'127.0.0.1',host:'api.ipinfo.io',destinationPort:'443',network:'tcp'},chains:[matching?'target':'other']}]};
    if(route==='/proxies/target')return {id:'live'};throw new Error('Unexpected controller request');};
  const request=createRoutedJSON(get);await request(node,'https://api.ipinfo.io/lite/8.8.8.8',{Authorization:'Bearer test-secret'});assert.equal(lookupCalls,1);
  matching=false;await assert.rejects(request(node,'https://api.ipinfo.io/lite/8.8.8.8',{Authorization:'Bearer test-secret'}),/route_unverified/);assert.equal(lookupCalls,1);
  assert.ok(apiCalls.every(p=>['/version','/configs','/connections','/proxies/target'].includes(p)));
});
test('Web GET only exposes persisted lookup in all ranking sections and candidates; POST rejects token and cross-origin input',async t=>{
  const f=await fixture(t);const server=createServer(f.store);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const base=`http://127.0.0.1:${server.address().port}`;const post=(route,body,headers={})=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1',...headers},body:JSON.stringify(body)});
  assert.equal((await post('/api/geolocation/settings',{token:'secret'})).status,400);
  assert.equal((await post('/api/geolocation/settings',{enabled:true},{Origin:'https://example.com'})).status,403);
  assert.equal((await post('/api/geolocation/settings',{enabled:false})).status,200);
  assert.equal((await post('/api/geolocation/verify',{keys:['a']})).status,400);
  assert.equal((await post('/api/geolocation/settings',{enabled:true})).status,200);
  assert.equal((await post('/api/geolocation/verify',{keys:['a']})).status,200);
  for(const path of ['/api/rotation','/api/analysis?strict=1','/api/analysis?mode=timeout','/api/analysis?region=HK']){
    const res=await fetch(base+path);assert.equal(res.status,200);const data=await res.json();
    for(const n of data.active??[...data.ranked,...data.insufficient,...data.unstable])assert.ok(n.lookup);
  }
  assert.equal(f.calls.length,0);assert.deepEqual(geoState(f.store).jobs,['a']);assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,0);
});

test('new installs prove the ipify exit without credentials, use local city and keep quotas country-only',async t=>{
  const f=await fixture(t);
  assert.equal(geoState(f.store).enabled,true);
  f.geo.database={version:'city-2026-12',lookup:ip=>{
    assert.equal(ip,'8.8.8.8');
    return {region:'US',subdivision:'California',city:'Mountain View',source:'DBIP-City-Lite',edition:'2026-12'};
  }};
  let credentials=0;
  f.deps.token=async()=>{credentials++;return 'unused';};
  f.deps.openSession=async()=>({lookupSelf:true,requestJSON:f.deps.requestJSON,close:async()=>{}});
  await f.geo.tick(f.deps);
  assert.deepEqual(f.calls,[{key:'a',url:'https://api.ipify.org?format=json',headers:{}}]);
  assert.equal(credentials,0);
  const g=geoState(f.store),node=f.nodes[0];
  assert.equal(regionDetails(node,g,f.now()).effectiveRegion,'HK');
  g.useLookup=true;
  const result=regionDetails(node,g,f.now());
  assert.equal(result.lookup.city,'Mountain View');
  assert.equal(result.effectiveRegion,'US');
  assert.equal(result.lookup.verified,true);
});

test('existing country proofs gain city labels only on a country match and retain the original timestamps',async t=>{
  const f=await fixture(t);
  await f.geo.tick(f.deps);
  const original=geoState(f.store).results.a.valid;
  const database={version:'city-2026-11',lookup:()=>({region:'CA',city:'Montreal',source:'DBIP-City-Lite'})};
  const geo=new Geolocation(f.store,database);
  geo.enrichExisting();
  assert.deepEqual(geoState(f.store).results.a.valid,original);
  database.version='city-2026-12';
  database.lookup=()=>({region:'US',city:'Mountain View',source:'DBIP-City-Lite',edition:'2026-12'});
  f.advance(60000);geo.enrichExisting();
  const enriched=geoState(f.store).results.a.valid;
  assert.equal(enriched.city,'Mountain View');
  assert.equal(enriched.queriedAt,original.queriedAt);
  assert.equal(enriched.verifiedAt,original.verifiedAt);
});
