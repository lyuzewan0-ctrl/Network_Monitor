import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {SourceCatalog,isolatedConfig,excludedSource} from '../source-catalog.mjs';
import {Rotation,mergeCandidates,mixCandidateSources} from '../rotation.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {nodeKey,digest} from '../core.mjs';
import {regionDetails} from '../geolocation.mjs';
import {createHash} from 'node:crypto';
import {createServer} from '../stability-server.mjs';
const proxy=(name,password='secret')=>({name,type:'ss',server:'example.test',port:443,cipher:'aes-128-gcm',password});
async function setup(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'multi-source-test-'));await fs.mkdir(path.join(root,'profiles'));
 const store=new StabilityStore(':memory:');new Rotation(store);let cached={},starts=0;
 const catalog=await new SourceCatalog({root,appRoot:root,store,filters:{excludedSourceIds:['fixture-excluded-profile'],excludedSourceNames:[]},vault:{read:async()=>structuredClone(cached),write:async v=>{cached=structuredClone(v);}},
 start:async config=>{starts++;const proxies=Object.fromEntries(config.proxies.map(p=>[p.name,{name:p.name,id:'id'+starts+p.name,type:'Shadowsocks'}]));return {get:async route=>route==='/version'?{version:'v1.19.29'}:route==='/providers/proxies'?{providers:{}}:{proxies},close:async()=>{}};}}).init();
 const write=(name,doc)=>fs.writeFile(path.join(root,name),typeof doc==='string'?doc:JSON.stringify(doc));
 t.after(async()=>{await catalog.close();store.close();if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('multi-source-test-'))await fs.rm(root,{recursive:true,force:true});});
 return {catalog,store,write,root};
}
test('imports inactive normal profiles, excludes chain before opening it, retains last good data on failures and restart',async t=>{
 const f=await setup(t);const items=[{uid:'a',type:'remote',name:'A',file:'a.yaml'},{uid:'b',type:'remote',name:'B',file:'b.yaml'},{uid:'fixture-excluded-profile',type:'local',name:'renamed',file:'DO_NOT_READ.yaml'}];
 await f.write('profiles.yaml',{current:'a',items});await f.write('profiles/a.yaml',{proxies:[proxy('one')]});await f.write('profiles/b.yaml',{proxies:[proxy('two')]});
 let live=await f.catalog.sync({force:true});assert.equal(live.nodes.length,2);assert.equal(f.catalog.report().sources.length,2);
 const key=live.nodes[0].key;assert.equal(key,nodeKey(digest('a'),{name:'one',type:'Shadowsocks',provider:'',dialer:''}));
 await f.write('profiles/a.yaml','proxies: [');live=await f.catalog.sync({force:true});assert.equal(live.nodes.length,2);assert.equal(f.catalog.report().sources[0].status,'stale');
 await f.catalog.close();await f.catalog.init();live=await f.catalog.sync({force:true});assert.equal(live.nodes.length,2);
 await f.write('profiles.yaml','items: [');live=await f.catalog.sync({force:true});assert.equal(live.nodes.length,2);
 await f.write('profiles.yaml',{current:'a',items:items.slice(0,1)});live=await f.catalog.sync({force:true});assert.equal(live.nodes.length,1);assert.equal(live.nodes[0].key,key);
});
test('parameter changes retain identity/history, version and recheck exit; disabling a source is persistent',async t=>{
 const f=await setup(t);await f.write('profiles.yaml',{items:[{uid:'a',type:'local',name:'A',file:'a.yaml'}]});await f.write('profiles/a.yaml',{proxies:[proxy('one')]});
 const old=(await f.catalog.sync({force:true})).nodes[0];f.store.meta('geolocation',{enabled:true,results:{[old.key]:{valid:{configVersion:old.configVersion}}},jobs:[]});
 await f.write('profiles/a.yaml',{proxies:[proxy('one','changed')]});const next=(await f.catalog.sync({force:true})).nodes[0];
 assert.equal(old.key,next.key);assert.notEqual(old.configVersion,next.configVersion);assert.equal(f.store.meta('sources').versions.length,1);assert.deepEqual(f.store.meta('geolocation').jobs,[old.key]);
 assert.equal(regionDetails(next,{results:{[old.key]:{valid:{ip:'1.2.3.4',region:'US',queriedAt:Date.now(),verifiedAt:Date.now(),configVersion:old.configVersion}}},overrides:{},jobs:[],useLookup:true}).lookup.verified,false);
 f.catalog.configure({id:old.sourceId,enabled:false});assert.equal(f.catalog.live().nodes.length,0);await f.catalog.sync({force:true});assert.equal(f.catalog.live().nodes.length,0);
 const serialized=JSON.stringify(f.catalog.report());assert.ok(!serialized.includes('secret')&&!serialized.includes('changed'));
});
test('incremental provider cache changes alter versions without requiring active Clash profile',async t=>{
 const f=await setup(t);await f.write('profiles.yaml',{items:[{uid:'a',type:'remote',file:'a.yaml'}]});await f.write('provider.yaml',{proxies:[proxy('provider-node')]});
 await f.write('profiles/a.yaml',{proxies:[proxy('one')],'proxy-providers':{pool:{type:'http',url:'https://sensitive.invalid/token',path:'provider.yaml'}}});
 await f.catalog.sync({force:true});const initial=f.catalog.entries[digest('a')].hash;
 await f.write('provider.yaml',{proxies:[proxy('provider-node','v2')]});await f.catalog.sync({force:true});assert.notEqual(f.catalog.entries[digest('a')].hash,initial);
 await fs.unlink(path.join(f.root,'provider.yaml'));await f.catalog.sync({force:true});assert.equal(f.catalog.report().sources[0].status,'stale');
});
test('proportional merge uses the entire queue without old-node priority and keeps both orders',()=>{
 const old=Array.from({length:25},(_,i)=>'old'+i),added=Array.from({length:10},(_,i)=>'new'+i);
 const q=mergeCandidates(old,added,{reserved:['old7'],waiting:{old24:1},now:8*86400000});
 assert.deepEqual(q.filter(k=>k.startsWith('old')),old);assert.deepEqual(q.filter(k=>k.startsWith('new')),added);
 assert.equal(q.indexOf('new0'),2);assert.equal(new Set(q).size,35);
 assert.deepEqual(mergeCandidates([],added),added);assert.deepEqual(mergeCandidates(old,[]),old);
 assert.equal(mergeCandidates(old,Array.from({length:181},(_,i)=>'new'+i))[0],'new0');
});

test('existing source queues mix once at sync, preserve membership and source order, and leave roster and deadlines intact',()=>{
 const store=new StabilityStore(':memory:');try{
  const r=new Rotation(store),active=Array.from({length:45},(_,i)=>({key:'a'+i,name:'active'+i,region:'US',sourceId:'old'}));
  const candidates=['old','new','third'].flatMap((source,i)=>Array.from({length:[25,181,34][i]},(_,j)=>({key:source+j,name:source+j,region:'US',sourceId:source})));
  const nodes=[...active,...candidates],live={profile:'p',multiSource:true,nodes};
  r.sync({...live,multiSource:false},active.map(n=>n.key),100);
  const before=r.state();before.pending=null;before.profiles.p.waiting=Object.fromEntries(candidates.map(n=>[n.key,1]));r.save(before);
  r.sync(live,[],8*86400000);const after=r.state(),p=after.profiles.p;
  assert.equal(p.queue[0],'new0');assert.equal(p.candidateMixVersion,1);
  assert.deepEqual(new Set(p.queue),new Set(candidates.map(n=>n.key)));
  for(const source of ['old','new','third'])assert.deepEqual(p.queue.filter(k=>p.nodes[k].sourceId===source),candidates.filter(n=>n.sourceId===source).map(n=>n.key));
  assert.deepEqual(p.active,before.profiles.p.active);assert.equal(after.nextDue,before.nextDue);assert.equal(after.pending,null);
  assert.deepEqual(p.waiting,before.profiles.p.waiting);
  assert.deepEqual(mixCandidateSources([],{}),[]);
  // Simulate ordinary FIFO advancement, then restart/sync: do not rebalance again.
  p.queue.push(p.queue.shift());r.save(after);const expected=[...p.queue];
  new Rotation(store).sync(live,[],9*86400000);assert.deepEqual(r.state().profiles.p.queue,expected);
 }finally{store.close();}
});
test('default HTTP provider cache uses native URL MD5 path and watcher notices inactive refresh',async t=>{
 const f=await setup(t),url='https://private.invalid/subscription';const filename='proxies/'+createHash('md5').update(url).digest('hex');await fs.mkdir(path.join(f.root,'proxies'));
 await f.write('profiles.yaml',{items:[{uid:'a',type:'remote',file:'a.yaml'}]});await f.write(filename,{proxies:[proxy('provider')]});
 await f.write('profiles/a.yaml',{proxies:[proxy('one')],'proxy-providers':{p:{type:'http',url}}});await f.catalog.sync({force:true});
 assert.equal(f.catalog.report().sources[0].status,'synced');f.catalog.dirty=false;await f.write(filename,{proxies:[proxy('provider','v2')]});
 await new Promise(r=>setTimeout(r,40));assert.equal(f.catalog.dirty,true);await f.catalog.sync();assert.equal(f.catalog.report().sources[0].status,'synced');
});
test('new imports fill ten vacancies before the first sample, leaving excess candidates in FIFO order',async()=>{
 const store=new StabilityStore(':memory:');try{const r=new Rotation(store);const old=Array.from({length:45},(_,i)=>({key:'old'+i,name:'old'+i,region:'US'}));
  r.sync({profile:'p',nodes:old},old.map(n=>n.key));let s=r.state();s.pending=null;for(const a of Object.values(s.profiles.p.active))Object.assign(a,{enteredAt:10,observeUntil:20});r.save(s);
  const added=Array.from({length:12},(_,i)=>({key:'new'+i,name:'new'+i,region:'US',sourceId:'s'}));r.beginRound(100);r.sync({profile:'p',multiSource:true,nodes:[...old.slice(10),...added]},[],100);
  await r.apply(()=>{},()=>100);
  const filled=r.state().profiles.p;
  assert.equal(Object.keys(filled.active).length,45);
  assert.deepEqual(filled.queue,['new10','new11']);
  assert.equal(filled.active.new0.enteredAt,100);
  assert.equal(filled.active.old10.enteredAt,10);
  assert.equal(r.state().roundAdmissions,0);
  r.beginRound(200);r.sync({profile:'p',multiSource:true,nodes:[...old.slice(10),...added]},[],200);
  assert.deepEqual(r.state().profiles.p.active,filled.active);
 }finally{store.close();}
});
test('isolated configuration cannot enable automatic tests, imports, TUN or daily selectors',()=>{
 const c=isolatedConfig({tun:{enable:true},'mixed-port':7890,'external-controller':'0.0.0.0:9090',rules:['MATCH,DIRECT'],proxies:[proxy('one')],
  'proxy-groups':[{name:'auto',type:'url-test',proxies:['one'],url:'https://probe.invalid',interval:10}],
  'proxy-providers':{p:{type:'http',url:'https://subscription.invalid/secret',payload:[proxy('two')],'health-check':{enable:true}}}});
 assert.equal(c.tun.enable,false);assert.equal(c['proxy-groups'][0].type,'select');assert.equal(c['proxy-groups'][0].interval,0);assert.equal(c['proxy-providers'].p['health-check'].enable,false);
 assert.ok(!JSON.stringify(c).includes('subscription.invalid'));assert.equal(c['mixed-port'],undefined);assert.ok(excludedSource({name:'clash_config_chain.yaml'}));
});
test('source API exposes only metadata and controls enable state with same-origin protection',async t=>{
 const f=await setup(t);await f.write('profiles.yaml',{items:[{uid:'a',type:'local',file:'a.yaml',name:'A'}]});await f.write('profiles/a.yaml',{proxies:[proxy('one')]});const n=(await f.catalog.sync({force:true})).nodes[0];
 const server=createServer(f.store);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 const response=await fetch(base+'/api/sources'),body=await response.text();assert.equal(response.status,200);assert.ok(body.includes('synced'));assert.ok(!body.includes('secret')&&!body.includes('example.test'));
 const input=JSON.stringify({id:n.sourceId,enabled:false});assert.equal((await fetch(base+'/api/sources/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:input})).status,403);
 assert.equal((await fetch(base+'/api/sources/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:input})).status,200);assert.equal(f.catalog.live().nodes.length,0);
});

 test('dead handles are discarded; version errors survive fallback and recovery retains node identity',async t=>{
  const f=await setup(t);await f.write('profiles.yaml',{items:[{uid:'a',type:'local',name:'A',file:'a.yaml'}]});await f.write('profiles/a.yaml',{proxies:[proxy('one')]});
  const first=(await f.catalog.sync({force:true})).nodes[0],start=f.catalog.start;
  const prior=f.catalog.cores.get(first.sourceId);prior.core.get=async()=>{throw Error('dead');};
  f.catalog.start=async()=>{throw Object.assign(Error('sensitive'),{geoCode:'core_version'});};
  const unavailable=await f.catalog.sync({force:true});assert.equal(unavailable.nodes[0].key,first.key);
  assert.equal(f.catalog.report().sources[0].error,'UNVERIFIED_MIHOMO_VERSION');assert.equal(f.catalog.cores.size,0);
  assert.throws(()=>f.catalog.getFor(first),/UNVERIFIED_MIHOMO_VERSION/);assert.ok(!JSON.stringify(f.catalog.report()).includes('sensitive'));
  f.catalog.start=start;const recovered=await f.catalog.sync({force:true});assert.equal(recovered.nodes[0].key,first.key);assert.equal(f.catalog.report().sources[0].error,null);
 });
