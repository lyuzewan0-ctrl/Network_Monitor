import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {createServer} from '../stability-server.mjs';
import {candidates,ReputationService} from '../reputation.mjs';
import {exitReputation,tableColumns} from '../stability-web/presentation.mjs';
import {createRoutedJSON,IPPURE_URL} from '../geo-transport.mjs';

const ip='192.0.2.1',other='192.0.2.2',day=86400000;
const minute=60000,cycle=day*0.8;
const exits=count=>Array.from({length:count},(_,i)=>({ip:'192.0.2.'+(i+1)}));
function fixture(t){
  const db=new StabilityStore(':memory:');
  t.after(()=>db.close());
  const env={now:Date.UTC(2026,0,1),hits:[],loads:0,rows:[{ip,kind:'ordinary'},{ip,kind:'chain'},{ip:other}],
    result:{ip,fraudScore:0,isResidential:false,isBroadcast:true,asn:64500,asOrganization:'Example',token:'never-save'}};
  env.create=()=>new ReputationService(db,{clock:()=>env.now,load:()=>{env.loads++;return env.rows;},
    query:async n=>{env.hits.push(n.ip);if(env.error)throw env.error;return env.result;}});
  env.seed=data=>db.meta('ipReputation',{enabled:true,entries:{},next:0,attempts:[],...data});
  return env;
}

test('disabled by default, shared cache, minimum interval and settings survive restart',async t=>{
  const env=fixture(t),svc=env.create();
  await svc.tick();assert.equal(env.loads,0);
  svc.configure(true);await Promise.all([svc.tick(),svc.tick()]);
  assert.deepEqual(env.hits,[ip]);
  const again=env.create(),s=again.status();
  assert.equal(s.enabled,true);
  assert.equal(s.entries[ip].score,0);
  assert.equal(s.entries[ip].residential,false);
  assert.equal(s.entries[ip].asn,64500);
  assert.doesNotMatch(JSON.stringify(s),/never-save/);
  env.now+=cycle/2-1;await again.tick();assert.deepEqual(env.hits,[ip]);
  env.now++;env.result={ip:other,fraudScore:9};await again.tick();
  assert.deepEqual(env.hits,[ip,other]);
  again.configure(false);env.now+=day;await again.tick();
  assert.deepEqual(env.create().status().entries,{});
  assert.equal(env.hits.length,2);
});

test('48 distinct exits across both pools rotate every 24 minutes and refresh before expiry',async t=>{
  const env=fixture(t),svc=env.create();
  env.rows=[...env.rows,...exits(48)];
  const start=env.now;
  svc.configure(true);
  for(const row of exits(48)){
    env.result={...row,fraudScore:1};
    await svc.tick();
    const s=svc.status();
    assert.equal(s.ipCount,48);
    assert.equal(s.intervalMs,24*minute);
    assert.equal(s.next,env.now+24*minute);
    env.now=s.next;
  }
  assert.deepEqual(env.hits,exits(48).map(n=>n.ip));
  assert.equal(env.now,start+cycle);
  assert.equal(svc.status().entries[ip].expires,start+day);
  env.rows.reverse();
  env.error=Error('temporary');
  await svc.tick();
  assert.equal(env.hits.at(-1),ip);
  const entry=svc.status().entries[ip];
  assert.equal(entry.score,1);
  assert.equal(entry.expires,start+day);
  assert.equal(entry.retryAt,env.now+60*minute);
  // The first IP fails again on retry. Other IPs continue in order.
  for(const expected of [other,'192.0.2.3',ip,'192.0.2.4']){
    env.now+=24*minute;
    env.error=expected===ip?Error('temporary'):null;
    env.result={ip:expected,fraudScore:2};
    await svc.tick();
    assert.equal(env.hits.at(-1),expected);
  }
});

test('a changing pool reschedules from the last start and never queries an empty pool',async t=>{
  const env=fixture(t),svc=env.create();
  env.rows=[];svc.configure(true);await svc.tick();
  assert.equal(svc.status().ipCount,0);assert.equal(env.hits.length,0);
  env.rows=[{ip}];env.now+=5*minute;await svc.tick();
  const start=env.now;
  assert.equal(svc.status().next,start+cycle);
  env.now+=minute;await svc.tick();
  env.rows=exits(48);env.now+=5*minute;await svc.tick();
  assert.equal(svc.status().next,start+24*minute);
  env.now=start+24*minute;env.result={ip:other,fraudScore:2};await svc.tick();
  assert.deepEqual(env.hits,[ip,other]);
  env.rows=exits(3);env.now+=24*minute;await svc.tick();
  assert.equal(svc.status().next,start+24*minute+cycle/3);
  assert.equal(env.hits.length,2);
});

test('existing scores wait for the refresh window, even when the global interval has elapsed',async t=>{
  const env=fixture(t),at=env.now-cycle+minute;
  env.seed({entries:{[ip]:{at,expires:at+day,score:99},[other]:{at:at+minute,expires:at+minute+day,score:12}}});
  const svc=env.create();
  await svc.tick();assert.equal(env.hits.length,0);
  env.now+=minute;await svc.tick();
  assert.deepEqual(env.hits,[ip]);
  assert.equal(svc.status().entries[ip].score,0);
  assert.equal(svc.status().entries[ip].expires,env.now+day);
});

test('legacy attempts at the old rate still enforce the rolling cap after restart',async t=>{
  const env=fixture(t);
  env.rows=exits(48);
  env.seed({attempts:Array.from({length:240},(_,i)=>env.now-day+minute+i*40000)});
  const svc=env.create();
  await svc.tick();assert.equal(env.hits.length,0);
  assert.equal(svc.status().next,env.now+minute);
  env.now+=minute;await svc.tick();assert.deepEqual(env.hits,[ip]);
});

test('mismatched exits and malformed scores never replace a trusted score',async t=>{
  const env=fixture(t),svc=env.create();
  env.rows=[{ip}];svc.configure(true);await svc.tick();
  env.now+=day;env.result={ip:other,fraudScore:3};await svc.tick();
  const row={configVersion:'a',role:'active',admissionVerified:true,lookup:{verified:true,ip,configVersion:'a'}};
  const stale=exitReputation(row,svc.status(),env.now);
  assert.equal(stale.score,null);assert.equal(stale.record.score,0);assert.equal(stale.label,'出口不一致');
  env.now+=30000;await svc.tick();assert.equal(env.hits.length,2);
  for(const score of [null,'0',101,-1]){
    env.now+=cycle;env.result={ip,fraudScore:score};await svc.tick();
    assert.equal(svc.status().entries[ip].error,'invalid');
  }
});

test('provider backoff covers both pools and persists, rejection stops scheduling',async t=>{
  const env=fixture(t),svc=env.create();
  svc.configure(true);
  env.rows=exits(48);
  env.error={geoCode:'http_rate_limited',retryAfter:'1800'};await svc.tick();
  assert.equal(svc.status().next,env.now+30*minute);
  env.now+=24*minute;const again=env.create();await again.tick();assert.equal(env.hits.length,1);
  env.now+=6*minute;env.error.retryAfter=new Date(env.now+40*minute).toUTCString();await again.tick();
  assert.equal(again.status().next,env.now+40*minute);
  env.now+=40*minute;env.error={geoCode:'http_unauthorized'};await again.tick();
  assert.equal(env.create().status().enabled,false);assert.equal(again.status().blocked,true);
  env.now+=day;await again.tick();assert.equal(env.hits.length,3);
});

test('rolling budget cannot be reset with the toggle and late results are discarded',async t=>{
  const env=fixture(t),svc=env.create();
  env.rows=exits(241);
  svc.configure(true);
  const pending=Promise.withResolvers();
  env.result=pending.promise;
  const done=svc.tick();await Promise.resolve();
  assert.equal(env.hits.length,1);svc.configure(false);svc.configure(true);
  pending.resolve({ip,fraudScore:12});await done;
  assert.deepEqual(svc.status().entries,{});
  for(let i=1;i<svc.status().budget;i++){
    env.now+=6*minute;env.result={...env.rows[i-1],fraudScore:42};await svc.tick();
  }
  assert.equal(svc.status().intervalMs,6*minute);
  svc.configure(false);svc.configure(true);env.now+=6*minute-1;await svc.tick();
  assert.equal(env.hits.length,svc.status().budget);
  env.now++;await svc.tick();assert.equal(env.hits.length,svc.status().budget+1);
});

test('only online, enabled, verified current-version IPv4 exits become candidates',t=>{
  const db=new StabilityStore(':memory:'),now=Date.now();t.after(()=>db.close());
  const node={key:'x',configVersion:'a',sourceId:'s',name:'n',id:'i',region:'US'};
  db.start(now);db.syncNodes('p',[node],now);
  db.meta('sources',{nodes:{x:node}});
  const valid={...node,nodeKey:'x',source:'test',ip,verifiedAt:now,queriedAt:now};
  const check=(overrides={},enabled=true)=>{
    db.meta('geolocation',{enabled,results:{x:{valid:{...valid,...overrides}}}});
    return candidates(db,now,null).map(n=>n.ip);
  };
  assert.deepEqual(check(),[]);
  db.complete(db.begin(node,'p','r',now),{code:'HTTP_204_VERIFIED',phase:'evidence',completedAt:now});
  db.confirm('r');assert.deepEqual(check(),[ip]);
  assert.deepEqual(check({ip:'2001:db8::1'}),[]);
  assert.deepEqual(check({configVersion:'b'}),[]);
  assert.deepEqual(check({verifiedAt:now-8*day}),[]);
  assert.deepEqual(check({},false),[]);
  db.stop(now);assert.deepEqual(check(),[]);
});

test('display binds fresh evidence to a specific path and IP, optional columns respect preferences',()=>{
  const status={enabled:true,entries:{[ip]:{at:1,expires:100,score:0}}};
  const row={exit:{current:true,version:'v',ip},configVersion:'v'};
  assert.equal(exitReputation(row,status,99).score,0);
  assert.equal(exitReputation(row,status,100).score,null);
  assert.equal(exitReputation({...row,configVersion:'new'},status,50).score,undefined);
  assert.equal(exitReputation({...row,exit:{...row.exit,manualExcluded:true}},status,50).score,undefined);
  assert.equal(exitReputation(row,{enabled:false},50),null);
  const ordinary={role:'active',configVersion:'v',admissionVerified:true,lookup:{ip,verified:true,configVersion:'v'}};
  assert.equal(exitReputation(ordinary,status,50).score,0);
  assert.equal(exitReputation({...ordinary,admissionVerified:false},status,50).score,undefined);
  const keys=['name','riskScore','ipRisk'];
  assert.deepEqual(tableColumns(keys,'ordinary','active'),keys);
  assert.deepEqual(tableColumns(keys,'chain','combinations','weighted',{ipRisk:false}),keys.slice(0,2));
});

test('IP reputation endpoint cannot receive arbitrary headers, paths or geolocation credentials',async()=>{
  const denied=()=>assert.fail('must reject before connecting');
  const r=createRoutedJSON(denied,{reputationOnly:true});
  await assert.rejects(r({},IPPURE_URL+'?ip=1'),/query_failed/);
  await assert.rejects(r({},IPPURE_URL,{Authorization:'never-send'}),/query_failed/);
  await assert.rejects(createRoutedJSON(denied)({},IPPURE_URL),/query_failed/);
});

test('local API requires explicit authorization and same-origin JSON, reads do not query',async t=>{
  const db=new StabilityStore(':memory:'),server=createServer(db);
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));db.close();});
  const url='http://127.0.0.1:'+server.address().port+'/api/reputation';
  const post=(body,headers)=>fetch(url,{method:'POST',headers:{'content-type':'application/json','x-rotation-control':'1',...headers},body:JSON.stringify(body)});
  assert.equal((await (await fetch(url)).json()).enabled,false);
  assert.equal((await post({enabled:true})).status,400);
  assert.equal((await post({enabled:true,authorized:true},{origin:'https://example.org'})).status,403);
  assert.equal((await post({enabled:true,authorized:true},{'x-rotation-control':'0'})).status,403);
  assert.equal((await post({enabled:true,authorized:true})).status,200);
  assert.equal((await (await fetch(url)).json()).used,0);
  assert.equal((await (await post({enabled:false})).json()).enabled,false);
});
