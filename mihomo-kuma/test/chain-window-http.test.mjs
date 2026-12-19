import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {createServer} from '../stability-server.mjs';
test('chain HTTP validates all three windows, defaults to 24h and passes matching CSV boundaries',async t=>{
 const store=new StabilityStore(':memory:'),calls=[];
 const server=createServer(store,{chainReader:options=>{calls.push(options);return {ranking:{targets:[{key:'fixture',samples:30}],fronts:[],backs:[],windowStart:options.window==='6h'?6000:24000,windowEnd:99999},evaluation:{targets:[{key:'decision'}],windowStart:1,windowEnd:2}};}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>server.close(r));store.close();});const base='http://127.0.0.1:'+server.address().port;
 for(const window of ['6h','24h','1week']){const r=await fetch(base+'/api/chain?window='+window);assert.equal(r.status,200);assert.equal(calls.at(-1).window,window);}
 await fetch(base+'/api/chain');assert.equal(calls.at(-1).window,'24h');
 await fetch(base+'/api/chain?batch=00000000-0000-0000-0000-000000000001');assert.equal(calls.at(-1).window,undefined);
 const csv=await fetch(base+'/chain.csv?window=6h').then(r=>r.text());assert.match(csv,/6000/);assert.ok(!csv.includes('decision'));
 const before=calls.length;for(const bad of ['2h','__proto__','constructor',''])assert.equal((await fetch(base+'/api/chain?window='+bad)).status,400);assert.equal(calls.length,before);
});
