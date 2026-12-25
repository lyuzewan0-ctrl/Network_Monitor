import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {resolveDocument,reconcile,exportConfig,signature,yaml} from '../subscription-model.mjs';
import {SubscriptionManager,publicSources} from '../subscription-manager.mjs';
import {UnifiedCatalog} from '../unified-catalog.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {qualifiedDirect} from '../unified-chain-sources.mjs';
import {createServer} from '../stability-server.mjs';
import {collectionHealth} from '../collection-health.mjs';
const p=(name='日本 A',password='secret')=>({name,type:'trojan',server:'node.example.test',port:443,password,sni:'example.test'});
const raw=proxies=>Buffer.from(yaml.stringify({proxies}));
const doc=async proxies=>resolveDocument(raw(proxies),()=>{throw Error('UNEXPECTED_DOWNLOAD');});
const source=(id='s')=>({id,slug:id,name:id,kind:'front',enabled:true,url:'https://example.test/private-token',intervalMs:3600000,nextAt:0,nodes:[],settingsRevision:0});
function vault(value){return {data:structuredClone(value),async read(){return structuredClone(this.data);},async write(d){this.data=structuredClone(d);}};}
test('native binding checks role and vacancy inside the serialized source transaction',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'binding-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const s={...source(),url:''},v=vault({sources:{s},revision:1});
 const m=await new SubscriptionManager(root,{vault:v,validate:async()=>{}}).init();
 const input={id:'s',enabled:true,emptyKind:'front',intervalMinutes:30,url:'https://example.test/feed'};
 await assert.rejects(m.configure({...input,emptyKind:'back'}),/SETTINGS/);
 await assert.rejects(m.configure({...input,url:'https://example.test/ordinary-concord.yaml?token=x'}),/URL/);
 const results=await Promise.allSettled([m.configure(input),m.configure({...input,url:'https://example.test/other'})]);
 assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
 assert.equal(v.data.sources.s.url,input.url);
});
test('deterministic Clash YAML/JSON and providers resolve fully; incomplete, unknown, cyclic and empty input fail',async()=>{
 const d=await resolveDocument(Buffer.from(JSON.stringify({'proxy-providers':{a:{type:'http',url:'https://a.test/feed',override:{'additional-prefix':'A '}}}})),async()=>raw([p()]));assert.equal(d.proxies[0].name,'A 日本 A');assert.deepEqual(d['proxy-providers'],{});
 await assert.rejects(resolveDocument(Buffer.from('not a subscription'),async()=>raw([p()])),/FORMAT/);
 await assert.rejects(doc([]),/NO_DIRECT/);
 await assert.rejects(doc([{...p(),type:'unknown'}]),/TYPE/);
 await assert.rejects(resolveDocument(Buffer.from(JSON.stringify({'proxy-providers':{a:{type:'http',url:'https://a.test/feed'}}})),async()=>Buffer.from(JSON.stringify({'proxy-providers':{a:{type:'http',url:'https://a.test/feed'}}}))),/CYCLE/);
 await assert.rejects(resolveDocument(Buffer.from(JSON.stringify({'proxy-providers':{a:{type:'file',path:'anything'}}})),async()=>null),/UNSUPPORTED/);
 const direct=await doc([p(),{...p('chain'),'dialer-proxy':'selector'}]);assert.equal(direct.proxies.length,1);
});
test('rename and reorder preserve identities/versions; credential changes delimit versions; no IP-only merge; confirmed deletions',async()=>{
 const s=source(),one=reconcile(s,await doc([p(),{...p('美国 B'),port:444}]),10);s.nodes=one.nodes;
 const two=reconcile(s,await doc([{...p('美国 B'),port:444},p('日本 A 速度 100')]),20);assert.equal(two.stats.added,0);assert.equal(two.stats.changed,0);assert.equal(two.stats.renamed,1);assert.equal(two.nodes[1].key,one.nodes[0].key);assert.equal(two.nodes[1].configVersion,one.nodes[0].configVersion);
 s.nodes=two.nodes;const three=reconcile(s,await doc([p('日本 A 速度 100','new-secret')]),30);assert.equal(three.nodes[0].key,one.nodes[0].key);assert.notEqual(three.nodes[0].configVersion,one.nodes[0].configVersion);assert.equal(three.stats.removed,1);assert.equal(three.stats.changed,1);
 const different=reconcile(s,await doc([{...p('X'),type:'http',port:8080}]),30);assert.equal(different.stats.added,1);
});
test('source locks, independent failures, safe reports, settings race, schedule and last valid snapshots survive restart',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'subscription-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const a=source('a'),b=source('b');a.url='https://a.test/private-token';b.url='https://b.test/private-token';const v=vault({sources:{a,b},revision:1});let calls=0;
 const manager=await new SubscriptionManager(root,{vault:v,fetch:async u=>{calls++;if(u.hostname==='b.test')throw Error('DOWNLOAD_NETWORK');return raw([p()]);},validate:async()=>{},retryDelay:1}).init();
 await Promise.all([manager.refresh('a'),manager.refresh('a')]);assert.equal(calls,1);const key=manager.data.sources.a.nodes[0].key;
 await manager.tick();assert.equal(manager.data.sources.a.nodes[0].key,key);assert.equal(manager.data.sources.b.error,'DOWNLOAD_NETWORK');assert.ok(!JSON.stringify(manager.report()).includes('private-token'));assert.ok(!JSON.stringify(manager.report()).includes('secret'));
 manager.fetch=async()=>Buffer.from('');await manager.refresh('a');assert.equal(manager.data.sources.a.nodes[0].key,key);
 const restored=await new SubscriptionManager(root,{vault:v,validate:async()=>{}}).init();assert.equal(restored.data.sources.a.nodes[0].key,key);
 let finish;manager.fetch=()=>new Promise(r=>finish=r);const pending=manager.refresh('a');while(!finish)await new Promise(r=>setTimeout(r,1));await manager.configure({id:'a',enabled:true,intervalMinutes:1,url:'https://new.test/feed'});finish(raw([p('changed','new')]));await pending;assert.equal(manager.data.sources.a.nodes[0].config.password,'secret');assert.equal(manager.data.sources.a.intervalMs,60000);
 assert.equal(manager.data.sources.a.pendingURL,true);assert.equal(v.data.sources.a.pendingURL,true);
});
test('pendingURL survives failed downloads, settings-only edits, restart and failed vault commit until the replacement succeeds',async()=>{
 const v=vault({sources:{s:source()},revision:1});let validations=0;
 const start=async()=>{
  const manager=await new SubscriptionManager('',{vault:v,readKernel:async()=>'mihomo',
   fetch:async()=>raw([p()]),validate:async()=>{validations++;},retryDelay:0}).init();
  manager.writeExport=async()=>{};return manager;
 };
 let m=await start();
 const save=(options={})=>m.configure({id:'s',enabled:true,intervalMinutes:30,...options});
 const current=()=>m.report().sources[0];
 await m.refresh('s');assert.equal(current().pendingURL,false);
 const originalKey=m.data.sources.s.nodes[0].key;
 const same='https://EXAMPLE.test:443/private-token#local';
 await save({url:same});assert.equal(current().pendingURL,false);
 m.fetch=async()=>{throw Object.assign(Error('DOWNLOAD_HTTP'),{statusCode:403});};
 await m.refresh('s');const failure=current().status;
 assert.match(failure,/HTTP 403/);
 for(const options of [{url:same},{intervalMinutes:15},{enabled:false},{enabled:true}]){
  await save(options);assert.equal(current().error,'DOWNLOAD_HTTP');assert.equal(current().status,failure);
 }
 const next='https://example.test/private-token?new-token';
 await save({url:next});
 assert.equal(current().pendingURL,true);assert.equal(v.data.sources.s.pendingURL,true);
 assert.doesNotMatch(JSON.stringify(m.report()),/private-token|new-token/);
 await m.refresh('s');assert.equal(current().pendingURL,true);
 await save({url:next});assert.equal(current().pendingURL,true);assert.equal(current().error,'DOWNLOAD_HTTP');
 m=await start();assert.equal(current().pendingURL,true);
 const write=v.write.bind(v);
 v.write=async data=>{if(!data.sources.s.pendingURL)throw Error('VAULT_UNAVAILABLE');await write(data);};
 await m.refresh('s');assert.equal(current().pendingURL,true);assert.equal(v.data.sources.s.pendingURL,true);
 assert.equal(m.data.sources.s.nodes[0].key,originalKey);
 v.write=write;const before=validations;await m.refresh('s');
 assert.ok(validations>before);assert.equal(current().pendingURL,false);
 assert.equal(current().error,null);assert.equal(v.data.sources.s.pendingURL,false);
 assert.equal(m.data.sources.s.nodes[0].key,originalKey);
 await save({url:''});assert.equal(current().pendingURL,true);assert.equal(current().configured,false);
 delete v.data.sources.s.pendingURL; // Legacy snapshot with no URL is still gated.
 m=await start();assert.equal(current().pendingURL,true);
 await save({enabled:false});await save({enabled:true});assert.equal(current().pendingURL,true);
 await assert.rejects(m.request('s'),/NOT_CONFIGURED/);
});
test('pendingURL exempts empty unconfigured slots, including an aborted initial setup',async()=>{
 const v=vault({sources:{s:{...source(),url:''}}});
 const m=await new SubscriptionManager('',{vault:v,readKernel:async()=>'mihomo'}).init();
 const options={id:'s',enabled:true,intervalMinutes:60};
 assert.equal(m.report().sources[0].pendingURL,false);
 await m.configure({...options,url:'https://example.test/private-token'});
 assert.equal(m.report().sources[0].pendingURL,true);
 await m.configure({...options,url:''});assert.equal(m.report().sources[0].pendingURL,false);
 assert.equal(v.data.sources.s.pendingURL,false);assert.equal(v.data.sources.s.error,null);
});
test('unchanged, reordered and renamed subscriptions do not rebuild a monitoring core',async t=>{
 const store=new StabilityStore(':memory:');t.after(()=>store.close());const s=source();s.doc=await doc([p(),{...p('B'),port:444}]);s.nodes=reconcile(s,s.doc).nodes;const v=vault({revision:1,pool:'legacy',sources:{s}});let starts=0;
 const start=async config=>{starts++;return {version:'test',get:async route=>route==='/version'?{}:route==='/providers/proxies'?{}:{proxies:Object.fromEntries(config.proxies.map(n=>[n.name,{name:n.name,id:n.name,type:'Trojan'}]))},close:async()=>{}};};
 const c=await new UnifiedCatalog({root:'.',store,library:v,start}).init();await c.sync();assert.equal(starts,1);
 v.data.revision++;v.data.sources.s.status='更新失败 · 保留快照';v.data.sources.s.error='DOWNLOAD_NETWORK';await c.sync();assert.equal(collectionHealth(store).sourceErrors.length,0);assert.equal(store.meta('sources').sources.s.subscriptionError,'DOWNLOAD_NETWORK');
 v.data.revision++;v.data.sources.s.nodes.reverse();await c.sync();assert.equal(starts,1);
 v.data.revision++;v.data.sources.s.nodes[0].name='renamed';v.data.sources.s.nodes[0].config.name='renamed';await c.sync();assert.equal(starts,1);await c.close();
});
function meta(){return {unified:true,fronts:Array.from({length:48},(_,i)=>({key:'f'+i,sourceId:i<16?'fixture-a':i<32?'fixture-b':'edge',name:'F'+i,configVersion:'v'+i})),backs:Array.from({length:12},(_,i)=>({key:'b'+i,sourceId:'webshare',name:'B'+i,configVersion:'b'+i})),selected:Array.from({length:45},(_,i)=>'f'+i),qualified:[]};}
test('unified cross-source candidates replace frozen-only selection; removal repairs at boundary and pending old versions are invalidated',t=>{
 const store=new ChainStore(':memory:');t.after(()=>store.close());let now=1700000000000;const c=new ChainCampaign(store,{clock:()=>now});const m=meta();c.init({...m,unified:false});const s=c.state();s.frozen={at:now,rows:[],batchId:'historic'};c.open(s,'steady',m.fronts.slice(0,9).map(n=>n.key),m.backs.slice(0,5).map(n=>n.key),now,'fixture');c.save(s);
 m.qualified=m.fronts.slice(16,20).map(n=>({key:n.key,configVersion:n.configVersion,at:now}));c.updateMetadata(m);assert.deepEqual(c.candidateFronts(),['f16','f17','f18','f19']);const before=c.batch().id;
 m.fronts=m.fronts.filter(n=>n.key!=='f0');c.updateMetadata(m);assert.notEqual(c.batch().id,before);assert.equal(c.batch().targets.length,40);assert.equal(c.state().pending.kind,'repair');assert.equal(c.state().phase,'steady');assert.equal(c.state().frozen.batchId,'historic');assert.equal(c.recheckTargets().length,1);
 const check=c.recheckTargets()[0];c.finishRechecks([{...check,kind:'success',exitVerified:true}]);assert.equal(c.batch().targets.length,45);assert.ok(c.batch().fronts.includes('f16'));assert.equal(c.state().repair,null);
 const prior=c.batch().id;m.fronts.find(n=>n.key==='f47').configVersion='candidate-update';c.updateMetadata(m);assert.equal(c.batch().id,prior);
 m.fronts.find(n=>n.key==='f16').configVersion='new-connection';c.updateMetadata(m);assert.notEqual(c.batch().id,prior);assert.equal(c.state().frozen.batchId,'historic');
 m.backs=[];c.updateMetadata(m);assert.equal(c.batch().targets.length,0);assert.match(c.state().reason,/候选不足/);
});
test('ordinary eligibility uses recent production observations of the same connection version only',t=>{
 const store=new StabilityStore(':memory:');t.after(()=>store.close());const now=1700000000000;store.start(now);const n={key:'k',name:'n',sourceId:'s',configVersion:'v',config:p()};
 const query=store.db.prepare(`INSERT INTO records(id,node_key,profile,session,round_id,started_at,detected_at,kind,raw_code,latency,admitted,provenance,recorded_at) VALUES (?,'k','p','s','r',?,?,'success','HTTP_204_VERIFIED',10,1,'production',?)`);
 for(let i=0;i<360;i++){const id=randomUUID(),at=now-i*60000;query.run(id,at,at,at);store.db.prepare('INSERT INTO record_versions VALUES (?,?,?)').run(id,'s','v');}
 store.meta('rotation',{currentProfile:'p',profiles:{p:{active:{k:{enteredAt:now-86400000}},queue:[],nodes:{k:n}}}});
 assert.equal(qualifiedDirect(store,[n],now).length,1);assert.equal(qualifiedDirect(store,[{...n,configVersion:'new'}],now).length,0);assert.equal(qualifiedDirect(store,[n],now+7200000).length,0);
 const pending=store.begin({...n,id:'ordinary'},'p','overlap',now+1000);
 assert.equal(qualifiedDirect(store,[n],now+1000)[0].samples,360);
 store.complete(pending,{code:'HTTP_204_VERIFIED',phase:'evidence',detectedAt:now+2000});
 assert.equal(qualifiedDirect(store,[n],now+2000)[0].samples,360);
 store.confirm('overlap',['k']);
 assert.equal(qualifiedDirect(store,[n],now+2000).length,0);
 store.db.exec("UPDATE records SET provenance='acceptance'");assert.equal(qualifiedDirect(store,[n],now).length,0);
});
test('export uses complete concrete dialers with no cycles, provider refreshes or third sampler',async()=>{
 const s=source();s.nodes=reconcile(s,await doc([p()])).nodes;const b={...source('b'),kind:'back',nodes:[{key:'back',config:{name:'b',type:'socks5',server:'proxy.test',port:1080,username:'u',password:'p'}}]};
 const out=exportConfig({sources:{s,b}}),link=out.proxies.find(p=>p['dialer-proxy']);assert.ok(out.proxies.some(p=>p.name===link['dialer-proxy']&&!p['dialer-proxy']));assert.deepEqual(out['proxy-providers'],{});assert.equal(out.tun.enable,false);
 s.enabled=false;const empty=exportConfig({sources:{s,b}});assert.deepEqual(empty.proxies,[]);assert.deepEqual(empty.rules,['MATCH,REJECT']);
});
test('web settings accept and encrypt links, redact all ordinary responses, enforce origin controls and schedule refresh',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'subscription-web-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const store=new StabilityStore(':memory:');t.after(()=>store.close());const s=source();s.url='';
 let now=1000,calls=0;const v=vault({sources:{s},revision:1}),m=await new SubscriptionManager(root,{vault:v,clock:()=>now,fetch:async()=>{calls++;return raw([p()]);},validate:async()=>{}}).init();
 const client=async(route,input)=>{const result=route==='/status'?m.report():route==='/settings'?await m.configure(input):route==='/refresh'?await m.request(input.id):exportConfig(m.data);return {status:200,body:JSON.stringify(result),type:'application/json'};};
 const server=createServer(store,{subscriptionClient:client});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 assert.equal((await fetch(base+'/subscriptions')).status,200);
 const settings={id:'s',url:'https://subscription.test/secret-token',enabled:true,intervalMinutes:60},opts={method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(settings)};
 assert.equal((await fetch(base+'/api/subscriptions/settings',{...opts,headers:{...opts.headers,Origin:'https://evil.test'}})).status,403);
 const saved=await fetch(base+'/api/subscriptions/settings',opts);assert.equal(saved.status,200);assert.ok(!(await saved.text()).includes('secret-token'));assert.equal(v.data.sources.s.url,settings.url);
 await m.tick();assert.equal(calls,1);await m.tick();assert.equal(calls,1);now+=3600000;await m.tick();assert.equal(calls,2);
 const r=await fetch(base+'/api/subscriptions/refresh',{...opts,body:JSON.stringify({id:'s'})});assert.equal(r.status,200);await Promise.all(m.locks.values());assert.equal(calls,3);
 assert.ok(!(await(await fetch(base+'/api/subscriptions')).text()).includes('secret-token'));
});
