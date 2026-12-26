import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {Rotation} from '../rotation.mjs';
import {managePool} from '../pool-management.mjs';
import {createServer} from '../stability-server.mjs';

const epoch=1800000000000;
const nodes=(prefix,size)=>Array.from({length:size},(_,i)=>({
  key:prefix+i,id:'id'+i,sourceId:prefix,sourceName:'Test',name:'Node '+i,region:i>6?'HK':'US',
  configVersion:'v1',entryAddress:'private.test',config:{secret:'NEVER_DISPLAY'}
}));
function driver(engine,chain){
  const read=()=>managePool(engine,chain,null,epoch);
  const preview=input=>managePool(engine,chain,input,epoch);
  const edit=(action,ids,opts={})=>{
    const input={action,ids,...opts,basis:read().basis};
    const {at,token}=preview(input);
    return managePool(engine,chain,{...input,at,token},epoch+1).event;
  };
  return {engine,read,edit,preview,undo:()=>edit('undo',[],{id:read().undo})};
}
async function ordinary(t){
  const store=new StabilityStore(':memory:');t.after(()=>store.close());
  const r=new Rotation(store);r.configure({capacity:6,regionRules:{HK:{enabled:true,limit:0,slots:1,mode:'limit'}}});
  const live={profile:'test',nodes:nodes('f',14),multiSource:true};
  r.sync(live,[],epoch-50000);await r.apply(()=>{},()=>epoch-50000);
  return {...driver(r,false),live,store};
}
function chain(t){
  const store=new ChainStore(':memory:');t.after(()=>store.close());
  const engine=new ChainCampaign(store,{clock:()=>epoch,settings:{frontCount:2}});
  const meta={unified:true,fronts:nodes('f',14),backs:nodes('b',5),selected:[]};
  engine.init(meta);engine.updateMetadata(meta);
  return {...driver(engine,true),meta,store};
}

test('atomic preview, stale edits, full pinning, capacity and observation continuity',async t=>{
  const {engine:r,edit,read,preview,undo,store}=await ordinary(t);
  const active=()=>r.state().profiles.test.active;
  const initial=active().f0;
  const input={basis:read().basis,action:'add',ids:['f7','f8'],pin:true};
  const plan=preview(input);
  assert.equal(plan.capacity,8);assert.ok(plan.warnings.includes('quota'));
  assert.equal(read().members.length,6);
  assert.doesNotMatch(JSON.stringify(read()),/private.test|NEVER_DISPLAY/);
  edit('pin',read().members);
  assert.throws(()=>preview({...input,token:plan.token,at:epoch}),/STALE/);
  assert.throws(()=>edit('add',['f7'],{strategy:'worst'}),/PROTECTED/);
  edit('add',['f7','f8'],{pin:true});
  assert.equal(read().pins.length,8);
  edit('unpin',['f7']);
  edit('add',['f9'],{strategy:'worst'});
  assert.equal(active().f7,undefined);assert.ok(active().f9);
  undo();assert.ok(active().f7);assert.equal(active().f9,undefined);
  assert.equal(active().f0.enteredAt,initial.enteredAt);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM nodes WHERE active=1').get().n,8);
  assert.throws(()=>edit('pin',['__proto__']),/STALE/);
});
test('manual freezes, holds reserve seats and subscriptions recover by ID',async t=>{
  const {engine:r,edit,read,live}=await ordinary(t);
  edit('mode',[],{mode:'manual'});
  edit('remove',['f1']);
  r.sync(live,[],epoch+500);
  assert.equal(read().members.length,5);
  edit('pin',['f2']);edit('pause',['f2'],{minutes:5});
  r.sync({...live,nodes:live.nodes.filter(n=>n.key!=='f0')},[],epoch+1000);
  await r.apply(()=>{},()=>epoch+1001);
  assert.equal(read().reserved,2);
  r.sync(live,[],epoch+301000);
  assert.equal(read().reserved,0);
  assert.deepEqual(read().pins,['f2']);
  edit('mode',[],{mode:'auto'});assert.deepEqual(read().pins,[]);
  edit('exclude',['f4','f10']);r.sync(live,[],epoch+700000);
  assert.ok(!read().members.includes('f4'));assert.equal(read().holds.f10.kind,'excluded');
  edit('restore',['f4','f10']);assert.equal(read().holds.f4,undefined);
});
test('explicit replacement, synchronous shrink, refill and undo',async t=>{
  const {edit,read,undo}=await ordinary(t);
  edit('add',['f7'],{strategy:'choose',replace:['f0']});
  assert.ok(read().members.includes('f7'));assert.ok(!read().members.includes('f0'));
  edit('remove',['f7'],{shrink:true});assert.equal(read().capacity,5);
  undo();assert.equal(read().capacity,6);
  edit('remove',['f7'],{shrink:false});assert.ok(read().members.includes('f6'));
  undo();assert.ok(read().members.includes('f7'));
});
test('sparse chains preserve compatible observations, cancel pending and restore pinned dependencies',t=>{
  const {engine:c,edit,read,meta,undo}=chain(t);
  edit('add',['f1::b1','f2::b1','f3::b2'],{pin:true});
  const first=c.batch();
  assert.equal(first.targets.length,3);
  edit('add',['f6::b3'],{strategy:'choose',replace:['f2::b1']});
  assert.equal(c.batch().targets.length,3);
  assert.ok(c.batch().targets[0].observationBatches.includes(first.id));
  undo();assert.deepEqual(read().pins.sort(),['f1::b1','f2::b1','f3::b2']);
  c.updateMetadata({...meta,fronts:meta.fronts.filter(n=>n.key!=='f2')});
  assert.equal(c.batch().targets.length,2);
  c.updateMetadata(meta);assert.equal(c.batch().targets.length,3);
  edit('mode',[],{mode:'manual'});
  edit('pause',['f1::b1'],{minutes:1});
  c.updateMetadata(meta);assert.equal(c.batch().targets.length,2);assert.equal(c.state().pending,null);
  c.clock=()=>epoch+61000;c.updateMetadata(meta);assert.equal(c.batch().targets.length,3);
  edit('exclude',['f3::b2']);assert.equal(c.batch().targets.length,2);
  edit('restore',['f3::b2']);edit('add',['f3::b2']);
  assert.equal(c.batch().targets.length,3);
  assert.throws(()=>edit('add',['f3::bad']),/STALE/);
});
test('pool API enforces origin, control header, preview and read-only preview server',async t=>{
  const {store,read}=await ordinary(t);
  for(const readOnly of [false,true]){
    const server=createServer(store,{readOnly});t.after(()=>server.close());
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const url='http://127.0.0.1:'+server.address().port+'/api/pool?scope=ordinary';
    assert.equal((await fetch(url,{headers:{origin:'https://example.org'}})).status,403);
    const body=JSON.stringify({basis:read().basis,action:'pin',ids:['f5']});
    assert.equal((await fetch(url,{method:'POST',body})).status,readOnly?405:403);
    const res=await fetch(url,{method:'POST',body,headers:{'Content-Type':'application/json','X-Rotation-Control':'1'}});
    assert.equal(res.status,readOnly?405:200);
    assert.deepEqual(read().pins,[]);
  }
});

test('failed commit rolls the roster, SQL flags and audit trail back together',async t=>{
  const {edit,store,read}=await ordinary(t);
  const before=read();
  store.db.exec("CREATE TRIGGER broken BEFORE INSERT ON meta WHEN NEW.key='poolLedger' BEGIN SELECT RAISE(ABORT,'disk full'); END");
  assert.throws(()=>edit('add',['f8'],{strategy:'choose',replace:['f0']}),/disk full/);
  assert.deepEqual(read(),before);
  assert.equal(store.db.prepare("SELECT active FROM nodes WHERE key='f0'").get().active,1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM rotation_history').get().n,0);
});
test('vacancies do not consume reserved seats, expiry restores and readmission starts fresh scoring',async t=>{
  const {engine:r,live,edit,read,store}=await ordinary(t);
  edit('pause',['f0'],{minutes:10});
  r.sync(live,[],epoch+3000);
  assert.equal(read().members.length,5);assert.equal(read().reserved,1);
  r.sync(live,[],epoch+600001);
  assert.equal(read().members.length,6);
  const profile=r.state().profiles.test;
  assert.equal(profile.active.f0.enteredAt,epoch+600001);
  assert.equal(profile.active.f1.enteredAt,epoch-50000);
  assert.equal(store.db.prepare("SELECT count(*) n FROM rotation_history WHERE node_key='f0'").get().n,1);
});
test('chain group limits survive full pin, shrink and timed return without automatic removal',t=>{
  const {engine:c,edit,meta,read}=chain(t);
  const ids=Array.from({length:10},(_,i)=>'f'+i+'::b'+Math.floor(i/2));
  edit('add',ids,{pin:true});c.updateMetadata(meta);
  assert.equal(read().pins.length,10);
  assert.throws(()=>edit('add',['f11::b0'],{strategy:'worst'}),/PROTECTED/);
  edit('pause',['f1::b0'],{minutes:1});
  c.updateMetadata(meta);
  assert.equal(read().reserved,1);assert.equal(c.state().pending,null);
  edit('remove',['f4::b2'],{shrink:true});
  assert.equal(c.state().focus.plan.find(g=>g.key==='b2').count,1);
  c.clock=()=>epoch+61000;c.updateMetadata(meta);
  assert.equal(read().members.length,9);assert.equal(read().pins.length,9);
  edit('mode',[],{mode:'auto'});assert.equal(read().pins.length,0);
  assert.ok(c.state().focus.plan.every(g=>!g.locked.length));
});
test('stale chain checks and unknown duplicate pairs cannot overwrite a manual choice',t=>{
  const {engine:c,edit,read,store}=chain(t);
  const old=c.state();
  old.pending={kind:'focus',backs:['b0'],fromBatch:old.batchId,outgoing:null};
  store.meta('chain',old);
  assert.ok(edit('add',['f2::b3']).warnings.includes('pending'));
  assert.equal(c.state().pending,null);
  c.finishRechecks([]);
  assert.deepEqual(read().members,['f2::b3']);
  assert.throws(()=>edit('add',['f3::b3','f3::b3']),/INVALID/);
  assert.throws(()=>edit('add',['f2::b3']),/STALE/);
});

test('pausing all nodes leaves the ordinary collector alive without issuing probes',async t=>{
  const {engine,store,live,edit,read}=await ordinary(t);
  const {round}=await import('../service.mjs');
  const {collectionHealth}=await import('../collection-health.mjs');
  t.mock.method(Date,'now',()=>epoch+500);
  store.start();
  edit('pause',read().members,{minutes:30});
  const status=await round({recorder:store,rotation:engine,previous:{profile:'test',selected:[]},
    discoverLive:async()=>live,probeNode:async()=>assert.fail('paused node was sampled'),persist:async()=>{}});
  assert.equal(status.service,'up');
  assert.equal(collectionHealth(store).state,'idle');
});

test('one save spans multiple gestures, opt-in pins and multiple undos survive reload',async t=>{
  const {edit,read,undo,engine:r,store,live}=await ordinary(t);
  const before=read();
  edit('edit',[],{steps:[{action:'add',ids:['f9','f8'],pin:true},{action:'remove',ids:['f1']},
    {action:'pause',ids:['f9'],minutes:65}]});
  assert.equal(read().capacity,7);
  assert.deepEqual(read().pins,['f8']);
  assert.equal(read().holds.f9.pinned,true);
  assert.equal(read().members.length,6);
  edit('unpin',['f8']);
  const fresh=driver(new Rotation(store),false);
  fresh.undo();assert.deepEqual(read().pins,['f8']);
  undo();assert.deepEqual(read().members.sort(),before.members.sort());
  edit('remove',read().members);
  r.sync(live,[],epoch+500);
  assert.equal(read().capacity,0);
  assert.equal(read().members.length,0);
  edit('add',['f0']);
  assert.deepEqual(read().pins,[]);
  assert.equal(r.report().batch,1);
  edit('pin',['f0']);
  assert.equal(r.report().batch,0);
});

test('a concrete multi-exit draft can merge, release and pin without disturbing peer observations',t=>{
  const {edit,read,engine:c,undo}=chain(t);
  edit('edit',[],{steps:[{action:'add',ids:['f1::b1','f2::b1','f1::b2'],pin:true},{action:'exit',key:'b2',fixed:true}]});
  const first=c.batch().targets.find(n=>n.backKey==='b2');
  edit('edit',[],{steps:[{action:'remove',ids:['f1::b1']},{action:'add',ids:['f2::b2']}]});
  assert.deepEqual(read().pins.sort(),['f1::b2','f2::b1']);
  assert.equal(c.batch().targets.find(n=>n.key===first.key).observationSince,first.observationSince);
  assert.deepEqual(read().exits,['b2']);
  undo();undo();assert.equal(read().members.length,0);
});

test('admissions stay unpinned in automatic mode and only explicit pins switch to mixed',async t=>{
  for(const [pool,ids] of [[await ordinary(t),['f8','f9','f10']],[chain(t),['f1::b1','f2::b1','f1::b2']]]){
    const {read,edit,undo}=pool;
    edit('mode',[],{mode:'auto'});
    const apply=steps=>edit('edit',[],{steps});
    assert.throws(()=>apply([{action:'add',ids,pin:'false'}]),/POOL_INVALID/);
    apply([{action:'add',ids:ids.slice(0,1)},{action:'add',ids:ids.slice(1,2),pin:false}]);
    assert.equal(read().mode,'auto');
    assert.deepEqual(read().pins,[]);
    apply([{action:'add',ids:ids.slice(2),pin:true}]);
    assert.equal(read().mode,'mixed');
    assert.deepEqual(read().pins,[ids[2]]);
    apply([{action:'pin',ids:ids.slice(0,2)},{action:'unpin',ids:[ids[1]]}]);
    assert.deepEqual(read().pins.sort(),[ids[0],ids[2]].sort());
    undo();assert.deepEqual(read().pins,[ids[2]]);
    undo();assert.equal(read().mode,'auto');assert.deepEqual(read().pins,[]);
  }
});

test('coverage discounts only confirmed work, never invents valid samples',async()=>{
  const {analyzeNode}=await import('../stability-analysis.mjs');
  const now=epoch,duration=6*3600000;
  const records=Array.from({length:180},(_,i)=>({id:String(i),round_id:String(i),detected_at:now-i*120000,
    kind:'success',raw_code:'HTTP_204_VERIFIED',admitted:1,provenance:'production'}));
  const delays=new Map(records.map(r=>[r.round_id,60000]));
  const score=(rows,delays)=>analyzeNode({key:'f',active:true},rows,[],{now,duration,delays,producer:{state:'running',heartbeat:now}});
  assert.equal(score(records).rankingEligible,false);
  assert.equal(score(records,delays).rankingEligible,true);
  assert.equal(score(records,delays).failures,0);
  assert.equal(score(records.slice(0,29),delays).insufficient,true);
  assert.equal(score(records.slice(0,120),delays).rankingEligible,false);
});

test('resource pressure, shared probe leases and independent entries',async t=>{
  const {ProbeCoordinator,resourcePlan}=await import('../probe-coordinator.mjs');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'leases-')),file=join(dir,'test.sqlite');
  const a=new ProbeCoordinator('ordinary',file),b=new ProbeCoordinator('chain',file);
  t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true});});
  const idle={cpu:.1,free:4e9,freeRatio:.5,kernelMs:10,total:100,errors:0,timeouts:0};
  for(const load of [{cpu:.95},{freeRatio:.01},{kernelMs:5000},{timeouts:50},{errors:40}]){
    assert.ok(resourcePlan({...idle,...load}).slots<resourcePlan(idle).slots);
  }
  const release=await a.acquire('shared');
  const order=[];
  const blocked=b.run('shared',()=>order.push('second'));
  await b.run('independent',()=>order.push('first'));
  release();await blocked;
  assert.deepEqual(order,['first','second']);
});

test('older weighted requests get capacity before new arrivals and cancelled waiters release it',async t=>{
  const {ProbeCoordinator}=await import('../probe-coordinator.mjs');
  const a=new ProbeCoordinator('ordinary',':memory:');
  t.after(()=>a.close());
  a.db.prepare('INSERT INTO loads VALUES(?,?,?)').run('chain',3,Date.now()+30000);
  const release=await a.acquire('held');
  const order=[];
  const older=a.acquire('quality',undefined,3).then(done=>{order.push('older');done();});
  const cancel=new AbortController();
  const pending=a.acquire('cancelled',cancel.signal);
  cancel.abort();
  await assert.rejects(pending,{name:'AbortError'});
  release();
  await Promise.all([older,...Array.from({length:8},(_,i)=>a.run('new'+i,()=>order.push(i)))]);
  assert.equal(order[0],'older');
  assert.equal(order.length,9);
  for(const table of ['jobs','waiting'])assert.equal(a.db.prepare('SELECT count(*) n FROM '+table).get().n,0);
});
