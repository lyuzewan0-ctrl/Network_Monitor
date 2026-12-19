import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {geoState} from '../geolocation.mjs';
test('132-node report reads geolocation at most twice, preserves all candidate results and remains read-only',async()=>{
 const store=new StabilityStore(':memory:');try{
  const r=new Rotation(store),now=1800000000000,nodes=Array.from({length:132},(_,i)=>({key:'n'+i,name:'node '+i,region:'JP'}));
  r.sync({profile:'fixture',nodes},[],now);await r.apply(()=>{},()=>now);
  const g=geoState(store);for(const n of nodes)g.results[n.key]={valid:{ip:'192.0.2.1',region:'US',queriedAt:now,verifiedAt:now},observedIP:'192.0.2.1'};
  store.meta('geolocation',g);const before=JSON.stringify(store.meta('rotation')),original=store.meta.bind(store);let reads=0;
  store.meta=(key,...args)=>{if(key==='geolocation'&&!args.length)reads++;return original(key,...args);};
  const report=r.report(now);assert.ok(reads<=2,'one snapshot for preview and one for candidate report, never one per node');
  assert.equal(report.active.length,45);assert.equal(report.queue.length,87);assert.ok([...report.active,...report.queue].every(n=>n.lookup.ip==='192.0.2.1'));
  assert.equal(JSON.stringify(store.meta('rotation')),before);assert.equal(store.db.prepare('SELECT count(*) n FROM records').get().n,0);
 }finally{store.close();}
});
