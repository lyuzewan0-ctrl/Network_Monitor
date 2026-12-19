import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionHealth,roundHealth} from '../collection-health.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {createServer} from '../stability-server.mjs';
import {verifiedCore,verifyKernel} from '../kernel-policy.mjs';
test('only audited versions are accepted; dedicated executable checksum matches',async()=>{
 for(const version of ['v1.19.29','v1.19.31'])assert.ok(verifiedCore({version,meta:true}));
 for(const v of [{version:'v1.19.32',meta:true},{version:'v1.19.31',meta:false},null])assert.ok(!verifiedCore(v));
 assert.ok(await verifyKernel());
});
test('health separates node failure from collection failure, stale heartbeat, stale round and source outage',async()=>{
 const s=new StabilityStore(':memory:');s.start();const now=Date.now(),session=s.session;
 try{
  s.meta('collectionRound',roundHealth([{phase:'delay',code:'API_HTTP_504'}],{session,now}));assert.equal(collectionHealth(s,now).ok,true);
  s.meta('collectionRound',roundHealth([{phase:'before',code:'API_UNAVAILABLE'}],{session,now}));assert.equal(collectionHealth(s,now).ok,false);
  s.meta('collectionRound',roundHealth([{phase:'delay',code:'API_HTTP_503'},{phase:'before',code:'API_UNAVAILABLE'}],{session,now}));assert.equal(collectionHealth(s,now).state,'degraded');
  s.meta('collectionRound',roundHealth([{phase:'evidence',code:'HTTP_204_VERIFIED'}],{session,now}));
  s.meta('sources',{sources:{a:{enabled:true,status:'stale',error:'UNVERIFIED_MIHOMO_VERSION'}}});assert.equal(collectionHealth(s,now).code,'UNVERIFIED_MIHOMO_VERSION');
  const server=createServer(s);await new Promise(r=>server.listen(0,'127.0.0.1',r));try{
   const url='http://127.0.0.1:'+server.address().port+'/api/health';assert.equal((await fetch(url)).status,503);
   s.meta('sources',{sources:{a:{enabled:true,status:'synced',error:null}}});assert.equal((await fetch(url)).status,200);
  }finally{await new Promise(r=>server.close(r));}
  s.touch(now+100000);assert.equal(collectionHealth(s,now+100000).code,'NO_RECENT_COMPLETE_ROUND');
  s.meta('collectionRound',roundHealth([{phase:'evidence',code:'HTTP_204_VERIFIED'}],{session:'other',now:now+100000}));assert.equal(collectionHealth(s,now+100000).ok,false);
  s.stop(now);assert.equal(collectionHealth(s,now).code,'COLLECTOR_STOPPED');
 }finally{s.close();}
});
