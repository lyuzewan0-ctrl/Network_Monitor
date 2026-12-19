import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState,regionDetails,WEEK} from '../geolocation.mjs';
import {createServer} from '../stability-server.mjs';
async function fixture(t){
  const now=1800000000000,store=new StabilityStore(':memory:');t.after(()=>store.close());store.start(now);
  const nodes=Array.from({length:48},(_,i)=>({key:'node'+i,name:'arbitrary '+i,region:'US',sourceId:'source',sourceName:'来源 A',configVersion:'v1',id:'runtime'+i}));
  const r=new Rotation(store);r.sync({profile:'p',nodes},nodes.slice(0,45).map(n=>n.key),now);
  await r.apply(()=>{},()=>now);
  const geo=new Geolocation(store),g=geoState(store);
  for(const n of nodes)g.results[n.key]={valid:{nodeKey:n.key,sourceId:n.sourceId,configVersion:n.configVersion,
    ip:'192.0.2.1',region:Number(n.key.slice(4))%2?'JP':'SG',source:'IPinfo Lite',queriedAt:now,verifiedAt:now}};
  store.meta('geolocation',g);return {now,store,nodes,r,geo};
}
test('per-node calibration uses individual exits for any name/region and candidates; preview is read-only and apply is atomic/audited',async t=>{
  const f=await fixture(t),before=f.r.state(),g=geoState(f.store);
  const input={keys:['node0','node1','node46','node0']},preview=f.geo.previewCalibration(input,f.now);
  assert.deepEqual(preview.rows.map(r=>r.after),['SG','JP','SG']);assert.equal(preview.rows[2].role,'candidate');assert.equal(preview.applied,3);
  assert.deepEqual(geoState(f.store),g);assert.deepEqual(f.r.state(),before);
  const result=f.geo.applyCalibration({...input,token:preview.token},f.now);assert.equal(result.applied,3);
  const next=geoState(f.store);assert.equal(next.calibrations.node0.sourceId,'source');assert.equal(next.calibrations.node0.nodeKey,'node0');assert.equal(next.calibrations.node0.configVersion,'v1');
  assert.equal(regionDetails(f.nodes[1],next,f.now).effectiveRegion,'JP');assert.equal(regionDetails(f.nodes[2],next,f.now).effectiveRegion,'US');
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,0);assert.deepEqual(f.r.state(),before);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM rotation_log WHERE kind='geo_calibration'").get().n,1);
  assert.throws(()=>f.geo.applyCalibration({...input,token:preview.token},f.now),/GEO_PREVIEW_CHANGED/);
});
test('explicit skip reasons: unchanged, missing, expired, version mismatch, identity mismatch and invalid route; only pending keys require verification',async t=>{
  const f=await fixture(t),g=geoState(f.store);
  g.results.node0.valid.region='US';delete g.results.node1;
  g.results.node2.valid.queriedAt=f.now-WEEK;g.results.node3.valid.configVersion='v0';
  g.results.node4.valid.sourceId='foreign';g.results.node5.error='tun_interference';
  f.store.meta('geolocation',g);
  const p=f.geo.previewCalibration({keys:f.nodes.slice(0,7).map(n=>n.key)},f.now);
  assert.deepEqual(p.rows.map(r=>r.reason),['no_change','no_result','expired','config_mismatch','identity_mismatch','unverified',null]);
  assert.deepEqual(p.pendingKeys,['node1','node2','node3','node4','node5']);assert.equal(p.applied,1);assert.equal(p.skipped,6);
});
test('calibration does not follow name; config/source changes invalidate results and saved calibration, stale preview rejects all',async t=>{
  const f=await fixture(t),input={keys:['node0','node1']},p=f.geo.previewCalibration(input,f.now);
  f.nodes[0].name='US 韩国 arbitrary';f.r.sync({profile:'p',nodes:f.nodes},[],f.now);
  assert.deepEqual(f.geo.previewCalibration(input,f.now).rows.map(r=>r.after),['SG','JP']);
  assert.throws(()=>f.geo.applyCalibration({...input,token:p.token},f.now),/GEO_PREVIEW_CHANGED/);
  const changed=f.geo.previewCalibration(input,f.now);f.nodes[1].configVersion='v2';f.r.sync({profile:'p',nodes:f.nodes},[],f.now);
  assert.throws(()=>f.geo.applyCalibration({...input,token:changed.token},f.now),/GEO_PREVIEW_CHANGED/);assert.equal(geoState(f.store).calibrations,undefined);
  const current=f.geo.previewCalibration({keys:['node0']},f.now);f.geo.applyCalibration({keys:['node0'],token:current.token},f.now);
  const g=geoState(f.store);assert.equal(regionDetails({...f.nodes[0],configVersion:'v2'},g,f.now).effectiveRegion,'US');
  assert.equal(regionDetails({...f.nodes[0],sourceId:'other'},g,f.now).effectiveRegion,'US');
});
test('expiry, result refresh, foreign keys and pending roster cannot apply an old preview',async t=>{
  const f=await fixture(t),input={keys:['node0']},p=f.geo.previewCalibration(input,f.now);
  assert.throws(()=>f.geo.applyCalibration({...input,token:p.token},f.now+WEEK),/GEO_PREVIEW_CHANGED/);
  const g=geoState(f.store);g.results.node0.valid.ip='192.0.2.2';f.store.meta('geolocation',g);
  assert.throws(()=>f.geo.applyCalibration({...input,token:p.token},f.now),/GEO_PREVIEW_CHANGED/);
  assert.throws(()=>f.geo.previewCalibration({keys:[]}),/INVALID_GEO_REQUEST/);
  assert.throws(()=>f.geo.previewCalibration({keys:['foreign']}),/INVALID_GEO_REQUEST/);
  const s=f.r.state();s.pending={id:'batch'};f.r.save(s);
  assert.throws(()=>f.geo.applyCalibration({...input,token:p.token},f.now),/ROTATION_APPLYING/);
});
test('manual designation stays separate; calibration replaces selected manual value and manual clear removes selected calibration',async t=>{
  const f=await fixture(t);f.geo.configure({override:{key:'node0',region:'HK'}},f.now);
  const p=f.geo.previewCalibration({keys:['node0']},f.now);assert.equal(p.rows[0].before,'HK');
  f.geo.applyCalibration({keys:['node0'],token:p.token},f.now);assert.equal(geoState(f.store).overrides.node0,undefined);
  const manual=f.geo.previewOverride({keys:['node0'],region:'JP'},f.now);f.geo.configure({overrides:{keys:['node0'],region:'JP',token:manual.token}},f.now);
  assert.equal(geoState(f.store).calibrations.node0,undefined);assert.equal(geoState(f.store).overrides.node0,'JP');
});
test('controlled verification uses existing deduplication and throttle, binds a new successful result to source/key/version',async t=>{
  const f=await fixture(t);f.geo.configure({enabled:true},f.now);
  assert.equal(f.geo.request(['node46','node46'],f.now).added,1);assert.equal(f.geo.request(['node46'],f.now).duplicate,1);
  await f.geo.tick({now:()=>f.now,token:async()=>'fixture',resolveNode:async job=>f.nodes.find(n=>n.key===job.key),
    openSession:async()=>({lookupSelf:true,requestJSON:async()=>({ip:'192.0.2.9',country_code:'DE'}),close:async()=>{}})});
  const v=geoState(f.store).results.node46.valid;assert.equal(v.sourceId,'source');assert.equal(v.nodeKey,'node46');assert.equal(v.configVersion,'v1');
  assert.equal(f.geo.request(['node46'],f.now).throttled,1);
});
test('calibration API requires same-origin control JSON and rejects arbitrary target regions',async t=>{
  const f=await fixture(t),server=createServer(f.store);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const url=`http://127.0.0.1:${server.address().port}/api/geolocation/calibration/preview`;
  const headers={'Content-Type':'application/json','X-Rotation-Control':'1'};
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin:'https://foreign.test'},body:'{}'})).status,403);
  assert.equal((await fetch(url,{method:'POST',headers,body:JSON.stringify({keys:['node0'],region:'JP'})})).status,400);
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify({keys:['node0']})});assert.equal(response.status,200);
  // Fixture timestamps are in the future relative to the server clock: rejected as stale/unverified, never blindly applied.
  assert.equal((await response.json()).rows[0].action,'skip');
});
