import { test } from 'node:test';
import assert from 'node:assert/strict';
import { round } from '../service.mjs';
import { OWNER, TEST_URL, nodeKey, fail } from '../core.mjs';
import { StabilityStore } from '../stability-store.mjs';

function fixture() {
  const base = { name: '日本01', type: 'Vless', id: 'runtime-id', provider: '', dialer: '', region: 'JP' };
  const a = { ...base, key: nodeKey('profile-a', base) };
  const b = { ...base, key: nodeKey('profile-b', base) };
  let last;
  const get = async route => {
    if (route.includes('/delay?')) { last = { time: new Date().toISOString(), delay: 75 }; return { delay: 75 }; }
    return { id: base.id, extra: last ? { [TEST_URL]: { alive: true, history: [last] } } : {} };
  };
  const recorder=new StabilityStore(':memory:');recorder.start();recorder.syncNodes('profile-a',[a]);
  return {recorder,a,b,get};
}

test('profile switch pauses old nodes, waits for stable inventory, then admits once', async t => {
  const f = fixture();t.after(()=>f.recorder.close());
  const live = { profile: 'profile-b', version: 'v1.19.29', nodes: [f.b] };
  const args = { ...f, binding: {}, previous: { profile: 'profile-a', selected: [f.a] }, discoverLive: async () => live, persist: async () => {} };
  const pending = await round(args);
  assert.equal(pending.error, 'PROFILE_TRANSITION');
  assert.equal(f.recorder.db.prepare('SELECT active FROM nodes WHERE key=?').get(f.a.key).active,0);
  assert.equal(f.recorder.db.prepare('SELECT count(*) n FROM nodes').get().n,1);
  const ready = await round({ ...args, previous: pending });
  assert.equal(ready.service, 'up');
  assert.equal(ready.profile, 'profile-b');
  assert.equal(f.recorder.db.prepare('SELECT count(*) n FROM nodes').get().n,2);


});

test('node removed during probe is paused and never receives a stale success', async t => {
  const f = fixture();t.after(()=>f.recorder.close()); let count = 0;
  const state = await round({ ...f, binding: {}, previous: { profile: 'profile-a', selected: [f.a] },
    discoverLive: async () => ({ profile: 'profile-a', version: 'v1.19.29', nodes: ++count === 1 ? [f.a] : [] }), persist: async () => {} });
  assert.equal(f.recorder.db.prepare('SELECT active FROM nodes WHERE key=?').get(f.a.key).active,0);

  assert.equal(state.selected[0].code, 'NODE_REMOVED');
});

test('API outage keeps monitors and reports down instead of treating it as removal', async t => {
  const f = fixture();t.after(()=>f.recorder.close());
  const state = await round({ ...f, binding: {}, previous: { profile: 'profile-a', selected: [f.a] },
    discoverLive: async () => { throw new Error('sensitive upstream text'); }, persist: async () => {} });
  assert.equal(state.service, 'down');
  assert.equal(f.recorder.db.prepare('SELECT active FROM nodes WHERE key=?').get(f.a.key).active,1);
  assert.equal(state.error,'INTERNAL_ERROR');
});

test('large slow rounds continue reporting progress without overlapping or losing node results', async t => {
  const f = fixture();t.after(()=>f.recorder.close());
  let clock = Date.now(); let progressCount = 0;
  t.mock.method(Date, 'now', () => clock);
  const nodes = Array.from({ length: 45 }, (_, i) => ({ ...f.a, name: `日本${i}`, key: `node-${i}` }));
  const state = await round({ ...f, binding: {}, previous: {},
    get: async route => {
      if (route.includes('/delay?')) { clock += 8000; throw fail('API_HTTP_504'); }
      return { id: f.a.id };
    },
    discoverLive: async () => ({ profile: 'profile-a', version: 'v1.19.29', nodes }),
    persist: async () => {}, onProgress: () => { progressCount++; } });
  assert.equal(state.selected.length, 45);
  assert.ok(state.selected.every(p => !p.up));
  assert.ok(state.overrunMs > 0);
  assert.ok(progressCount >= 90);
  assert.ok(f.recorder.meta('collectionProgress').completed>0);
  assert.equal(f.recorder.db.prepare('SELECT count(*) n FROM records').get().n,45);
});

test('recorder stores exactly existing probes and excludes a configuration switch during a round', async () => {
  const f=fixture();const recorder=new StabilityStore(':memory:');recorder.start();
  let discovery=0,probes=0;
  try {
    const state=await round({...f,previous:{profile:'profile-a',selected:[f.a]},recorder,
      get:async route=>{if(route.includes('/delay?'))probes++;return f.get(route);},
      discoverLive:async()=>++discovery===1?{profile:'profile-a',nodes:[f.a]}:{profile:'profile-b',nodes:[f.b]},persist:async()=>{}});
    assert.equal(state.error,'PROFILE_CHANGED');assert.equal(probes,1);
    const raw=recorder.db.prepare('SELECT * FROM records').all();assert.equal(raw.length,1);
    assert.equal(raw[0].kind,'success');assert.equal(raw[0].admitted,0);assert.equal(raw[0].exclusion,'ROUND_UNCONFIRMED');
    assert.ok(recorder.db.prepare("SELECT * FROM events WHERE kind='config_change'").all().length);
  }finally{recorder.close();f.recorder.close();}
});

test('sampling and local confirmation work without any external monitor client', async () => {
  const f=fixture();const recorder=new StabilityStore(':memory:');recorder.start();
  Object.defineProperty(f,'kuma',{get(){throw Error('EXTERNAL_CLIENT_ACCESSED');},enumerable:false});
  try {
    await round({...f,previous:{},recorder,discoverLive:async()=>({profile:'profile-a',nodes:[f.a]}),persist:async()=>{}});
    const raw=recorder.db.prepare('SELECT * FROM records').all();assert.equal(raw.length,1);assert.equal(raw[0].admitted,1);assert.equal(raw[0].kind,'success');
    assert.equal(recorder.db.prepare("SELECT * FROM events WHERE kind='collection_error'").all().length,0);
  }finally{recorder.close();f.recorder.close();}
});

 test('all collection errors make the service down, preserve unknown records, and recover next natural round',async()=>{
  const f=fixture(),recorder=new StabilityStore(':memory:');recorder.start();
  try{
   const args={...f,recorder,previous:{profile:'profile-a',selected:[f.a]},discoverLive:async()=>({profile:'profile-a',version:'v1.19.31',nodes:[f.a]}),persist:async()=>{}};
   const state=await round({...args,probeNode:()=>({up:false,code:'API_UNAVAILABLE',phase:'before',startedAt:Date.now(),completedAt:Date.now(),detectedAt:Date.now()})});
   assert.equal(state.service,'down');assert.equal(recorder.meta('collectionRound').valid,0);
   assert.equal(recorder.db.prepare('select kind from records').get().kind,'collection_error');
   const recovered=await round({...args,previous:state});assert.equal(recovered.service,'up');assert.equal(recorder.meta('collectionRound').valid,1);
  }finally{recorder.close();f.recorder.close();}
 });
