import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import os from 'node:os';
import {KERNEL_BINARY,CONCORD_BINARY} from '../kernel-policy.mjs';
import {downloadIndependent,SubscriptionManager} from '../subscription-manager.mjs';
import {exportConfig,yaml} from '../subscription-model.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {UnifiedChainSources} from '../unified-chain-sources.mjs';
import {initChainSources} from '../chain-service.mjs';

const raw=proxies=>Buffer.from(yaml.stringify({proxies}));
const front=(name='Front')=>({name,type:'http',server:'127.0.0.1',port:19031});
const back=()=>({name:'Back',type:'socks5',server:'127.0.0.1',port:19032,username:'fixture',password:'private-value'});
const vault=()=>({value:{},async read(){return structuredClone(this.value);},async write(value){this.value=structuredClone(value);}});
async function workspace(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'nm-library-'));
 t.after(async()=>{
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert.match(path.basename(root),/^nm-library-/);
  await fs.rm(root,{recursive:true,force:true});
 });
 await fs.mkdir(path.join(root,'runtime'));return root;
}
async function enable(m,kind){
 const {id}=m.report().sources.find(s=>s.kind===kind);
 await m.configure({id,enabled:true,intervalMinutes:1,url:'https://'+kind+'.test/private-token'});
 return id;
}

test('a blank installation boots without a desktop binding and an unavailable populated vault fails closed',async t=>{
 const root=await workspace(t),v=vault(),abort=new AbortController();
 const sources=new UnifiedChainSources(root,{vault:v});
 let attempts=0;
 const pending=initChainSources({async init(){
  if(++attempts===2)await new SubscriptionManager(root,{vault:v}).init();
  if(attempts===3)new StabilityStore(path.join(root,'runtime/stability.sqlite')).close();
  return sources.init();
 }},abort.signal,{attempts:3,delay:1});
 assert.equal(await pending,sources);
 assert.equal(attempts,3);assert.ok(v.value.pool);
 assert.deepEqual(sources.metadata().selected,[]);
 const restored=await new SubscriptionManager(root,{vault:v}).init();
 assert.deepEqual(restored.report().sources.map(s=>s.kind),['front','front','front','back']);
 assert.ok(restored.report().sources.every(s=>!s.configured));
 await assert.rejects(restored.configure({id:'__proto__',enabled:true,intervalMinutes:1}),/INVALID_SUBSCRIPTION_SETTINGS/);
 await assert.rejects(restored.request('constructor'),/INVALID_SUBSCRIPTION_SETTINGS/);
 const store=new StabilityStore(path.join(root,'runtime/stability.sqlite'));
 try{store.syncNodes('historical',[{key:'existing',name:'n',region:'JP'}]);}finally{store.close();}
 await assert.rejects(new SubscriptionManager(root,{vault:vault()}).init(),/MIGRATION_REQUIRED/);
 await assert.rejects(initChainSources({async init(){throw Error('VAULT_UNAVAILABLE');}},abort.signal),/VAULT_UNAVAILABLE/);
 abort.abort();assert.equal(await initChainSources(sources,abort.signal),undefined);
});

for(const [kernel,binary] of [['mihomo',KERNEL_BINARY],['concord',CONCORD_BINARY]]){
 test(kernel+' validates scheduled front and back refreshes, preserving the last file and identities on invalid input',{
  skip:!existsSync(binary)||kernel==='concord'&&process.platform!=='win32',timeout:60000
 },async t=>{
  const root=await workspace(t),v=vault();let now=1700000000000,calls=0;
  await fs.writeFile(path.join(root,'runtime/probe-kernel.json'),JSON.stringify({kernel}));
  const fixture={front:raw([front()]),back:raw([back()])};
  const opts={vault:v,clock:()=>now,fetch:async u=>{calls++;return fixture[u.hostname.split('.')[0]];}};
  const m=await new SubscriptionManager(root,opts).init();
  const f=await enable(m,'front'),b=await enable(m,'back');
  await m.tick();assert.equal(calls,2);
  for(const id of [f,b]){
   assert.equal(m.data.sources[id].error,null);
   assert.equal(m.data.sources[id].validatedKernel,kernel);
  }
  assert.equal(m.data.generated.target,kernel);
  const file=path.join(root,'runtime/generated/chain.yaml');
  const initial=await fs.readFile(file),cfg=yaml.parse(initial.toString());
  assert.equal(cfg.proxies.length,2);assert.equal(cfg.proxies[1]['dialer-proxy'],cfg.proxies[0].name);
  assert.equal(cfg.proxies[1].password,'private-value');assert.equal(cfg['global-client-fingerprint'],undefined);
  const before=m.data.sources[f].nodes[0];
  await fs.utimes(file,100,100);
  now+=59999;await m.tick();assert.equal(calls,2);
  fixture.front=raw([front('renamed')]);now++;
  await m.tick();assert.equal(calls,4);
  const after=m.data.sources[f].nodes[0];
  assert.equal(after.name,'renamed');assert.equal(after.key,before.key);assert.equal(after.configVersion,before.configVersion);
  assert.equal((await fs.stat(file)).mtimeMs,100000);
  // Builtin names cannot be used as isolated proxies. Failure must not
  // replace the working snapshot or trigger any alternate-kernel retry.
  fixture.back=raw([{...back(),name:'REJECT',password:'invalid-candidate'}]);
  await m.refresh(b);assert.equal(m.data.sources[b].error,'EXPORT_INVALID_TOPOLOGY');
  assert.equal(m.data.sources[b].nodes[0].config.password,'private-value');
  assert.doesNotMatch(JSON.stringify(m.report()),/private-token|private-value|invalid-candidate/);
  const restored=await new SubscriptionManager(root,opts).init();await restored.writeExport();
  assert.deepEqual(await fs.readFile(file),initial);assert.equal((await fs.stat(file)).mtimeMs,100000);
 });
}

test('Webshare compatibility, refresh merge validation, probe choice changes and oversized matrices',async t=>{
 const root=await workspace(t);let kernel='concord',rejectMerged=true,switched=false;
 const opts={vault:vault(),readKernel:async()=>kernel,
  fetch:async u=>u.hostname==='front.test'?raw([front()]):Buffer.from('192.0.2.1:1080:fixture:password:withcolon\n'),
  validate:async (doc,target)=>{
   assert.equal(target,'concord');
   if(rejectMerged&&doc.proxies.some(n=>n['dialer-proxy']))throw Error('EXPORT_KERNEL_INCOMPATIBLE');
   if(switched)kernel='mihomo';
  }};
 const m=await new SubscriptionManager(root,opts).init();
 const f=await enable(m,'front'),b=await enable(m,'back');await m.tick();
 const failed=[f,b].filter(id=>m.data.sources[id].error==='EXPORT_KERNEL_INCOMPATIBLE');
 assert.equal(failed.length,1);assert.equal(m.data.sources[failed[0]].nodes.length,0);
 rejectMerged=false;switched=true;await m.refresh(failed[0]);
 assert.equal(m.data.sources[failed[0]].error,'SUBSCRIPTION_PROBE_CHANGED');
 kernel='concord';switched=false;await m.refresh(failed[0]);
 assert.equal(m.data.sources[b].nodes[0].config.password,'password:withcolon');
 assert.equal(exportConfig(m.data).proxies.length,2);
 const huge=structuredClone(m.data);for(const id of [f,b])huge.sources[id].nodes=Array(501).fill({});
 assert.throws(()=>exportConfig(huge),/CANDIDATES_TOO_LARGE/);
});

test('a changed full template is gated until saved, and a failed capture can be retried independently',async t=>{
 const root=await workspace(t);let reject=true;
 const m=await new SubscriptionManager(root,{vault:vault(),validate:async()=>{},
  fetch:async()=>Buffer.from(yaml.stringify({proxies:[front()],rules:['MATCH,DIRECT'],'proxy-groups':[]})),
  onTemplate:async id=>{
   assert.ok(m.data.sources[id].templateError);
   if(reject)throw Error('private template error');
  }}).init();
 const f=await enable(m,'front');await m.tick();
 assert.equal(m.data.sources[f].templateError,'TEMPLATE_SNAPSHOT_SAVE_FAILED');
 assert.equal(m.data.sources[f].error,null);
 const key=m.data.sources[f].nodes[0].key;
 reject=false;await m.refresh(f);
 assert.equal(m.data.sources[f].templateError,null);assert.ok(m.data.sources[f].templateHash);
 assert.equal(m.data.sources[f].nodes[0].key,key);
 assert.doesNotMatch(JSON.stringify(m.report()),/private template error/);
});

test('independent downloader uses only the selected isolated core and closes it after parallel fallback',async t=>{
 const root=await workspace(t),started=[],closed=[];
 let kernel='concord';
 const m=await new SubscriptionManager(root,{vault:vault(),allowProxyFallback:true,readKernel:async()=>kernel,
  direct:async (_url,_redirects,agent)=>{
   if(!agent)throw Error('DOWNLOAD_NETWORK');
   return Buffer.from('downloaded');
  },
  start:async (doc,opts)=>{
   started.push(opts.kernel);assert.equal(doc.proxies.length,1);assert.deepEqual(doc['proxy-groups'],[]);
   return {port:9999,authorization:'Basic '+Buffer.from('foo:bar').toString('base64'),close:async()=>closed.push(opts.kernel)};
  }
 }).init();
 Object.values(m.data.sources)[0].nodes=[{key:'f',configVersion:'v1',config:front()}];
 const url='https://subscription.test/private-token';
 const status={completedAt:new Date().toISOString(),selected:[{key:'f',configVersion:'v1',up:true,code:'HTTP_204_VERIFIED'}]};
 const file=path.join(root,'runtime/status.json');await fs.writeFile(file,JSON.stringify(status));
 const results=await Promise.all([m.download(url),m.download(url)]);
 assert.ok(results.every(b=>b.toString()==='downloaded'));
 kernel='mihomo';await m.download(url);
 assert.deepEqual(started,['concord','mihomo']);assert.deepEqual(closed,started);assert.equal(m.routers.size,0);
 status.selected[0].configVersion='stale';await fs.writeFile(file,JSON.stringify(status));
 await assert.rejects(m.download(url),/NO_BOOTSTRAP/);assert.equal(m.routers.size,0);
});

const openssl=existsSync('C:/Program Files/Git/mingw64/bin/openssl.exe')?
 'C:/Program Files/Git/mingw64/bin/openssl.exe':'C:/Program Files/Git/usr/bin/openssl.exe';
test('real HTTPS subscription, redirects, provider retry and authenticated isolated download fallback',{
 skip:!existsSync(openssl),timeout:60000
},async t=>{
 const root=await workspace(t),pem=name=>path.join(root,name+'.pem');
 await promisify(execFile)(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',pem('key'),'-out',pem('cert'),
  '-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],{windowsHide:true});
 const cert=await fs.readFile(pem('cert'),'utf8'),key=await fs.readFile(pem('key'));
 let base,providerErrors=false,providerRequests=0,feedRequests=0,proxyRequests=0;
 const proxy=http.createServer(),sockets=new Set();
 const origin=https.createServer({key,cert},(req,res)=>{
  if(req.url==='/downgrade')return res.writeHead(302,{Location:base.replace('https:','http:')+'/feed'}).end();
  if(req.url==='/loop')return res.writeHead(302,{Location:'/loop'}).end();
  if(req.url==='/start?private-token')return res.writeHead(302,{Location:'/feed'}).end();
  if(req.url==='/feed'){
   feedRequests++;
   return res.end(JSON.stringify({'proxy-providers':{local:{type:'http',url:base+'/provider'}}}));
  }
  if(req.url==='/provider'){
   providerRequests++;
   if(providerErrors)return res.writeHead(503).end('private-upstream-error');
   return res.end(raw([{...front(),port:proxy.address().port}]));
  }
  res.writeHead(404).end();
 });
 const track=s=>{sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));return s;};
 proxy.on('connect',(req,s,head)=>{
  if(req.url!=='127.0.0.1:'+origin.address().port)return s.destroy();
  proxyRequests++;
  const remote=track(net.connect(origin.address().port,'127.0.0.1',()=>{
   s.write('HTTP/1.1 200 Connection Established\r\n\r\n');
   if(head.length)remote.write(head);
   remote.pipe(s);s.pipe(remote);
  }));
  remote.on('error',()=>s.destroy());s.on('close',()=>remote.destroy());
 });
 for(const server of [origin,proxy]){
  server.on('connection',track);
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(async()=>{for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));});
 }
 base='https://127.0.0.1:'+origin.address().port;
 await assert.rejects(downloadIndependent(base+'/feed'),/DOWNLOAD_NETWORK/);
 assert.equal(feedRequests,0);
 // A fixture CA only in this node:test subprocess. No system trust changes.
 const previous=tls.getCACertificates();tls.setDefaultCACertificates([cert]);
 t.after(()=>tls.setDefaultCACertificates(previous));
 for(const unsafe of ['/downgrade','/loop'])await assert.rejects(downloadIndependent(base+unsafe),/DOWNLOAD_REDIRECT/);
 assert.equal(feedRequests,0);
 const m=await new SubscriptionManager(root,{vault:vault(),retryDelay:1,validate:async()=>{}}).init();
 t.after(()=>m.close());
 const id=m.report().sources[0].id;
 await m.configure({id,enabled:true,intervalMinutes:1,url:base+'/start?private-token'});
 await m.tick();assert.equal(m.data.sources[id].error,null);
 assert.equal(providerRequests,1);assert.equal(feedRequests,1);
 const n=m.data.sources[id].nodes[0];
 providerErrors=true;await m.refresh(id);
 assert.equal(m.data.sources[id].error,'DOWNLOAD_HTTP');assert.equal(m.data.sources[id].nodes[0].key,n.key);
 assert.match(m.report().sources.find(s=>s.id===id).status,/HTTP 503/);
 assert.equal(providerRequests,4);assert.equal(feedRequests,4);
 assert.doesNotMatch(JSON.stringify(m.report()),/private-token|private-upstream-error/);
 const status={completedAt:new Date().toISOString(),selected:[{key:n.key,configVersion:n.configVersion,up:true,code:'HTTP_204_VERIFIED'}]};
 await fs.writeFile(path.join(root,'runtime/status.json'),JSON.stringify(status));
 providerErrors=false;m.allowProxyFallback=true;
 // Only the first direct attempt fails synthetically. TLS, CONNECT and the
 // downloader's temporary core are real and confined to this loopback pair.
 m.direct=(url,redirects,agent)=>{if(!agent)throw Error('DOWNLOAD_NETWORK');return downloadIndependent(url,redirects,agent);};
 for(const [kernel,binary] of [['mihomo',KERNEL_BINARY],['concord',CONCORD_BINARY]])if(existsSync(binary)){
  const count=proxyRequests;m.readKernel=async()=>kernel;
  const bytes=await m.download(base+'/provider');
  assert.equal(yaml.parse(bytes.toString()).proxies[0].port,proxy.address().port);
  assert.equal(proxyRequests,count+1);assert.equal(m.routers.size,0);
 }
});
