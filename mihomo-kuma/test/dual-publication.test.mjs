import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Keep the ports bound throughout the test, including subscription service
// restarts. Nothing can take their place during DPAPI or core validation.
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'nm-dual-publication-'));
 const saved=process.env.NETWORK_MONITOR_CONFIG;
 const sockets={},ports={};
 let service,store;
 t.after(async()=>{
  for(const socket of Object.values(sockets)){
   socket.closeAllConnections();
   await new Promise(resolve=>socket.close(resolve));
  }
  await service?.close();
  store?.close();
  if(saved===undefined)delete process.env.NETWORK_MONITOR_CONFIG;
  else process.env.NETWORK_MONITOR_CONFIG=saved;
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert.match(path.basename(root),/^nm-dual-publication-/);
  await fs.rm(root,{recursive:true,force:true,maxRetries:3});
 });
 for(const name of ['web','subscriptions','publication']){
  const socket=sockets[name]=http.createServer();
  await new Promise((resolve,reject)=>{
   socket.once('error',reject);
   socket.listen(0,'127.0.0.1',resolve);
  });
  ports[name]=socket.address().port;
 }
 // The test runner isolates this module in its own process. Load application
 // code only after installing the synthetic configuration.
 process.env.NETWORK_MONITOR_CONFIG=path.join(root,'installation.json');
 await fs.writeFile(process.env.NETWORK_MONITOR_CONFIG,JSON.stringify({ports}));
 const {config}=await import('../../network-monitor.config.cjs');
 assert.deepEqual(config.ports,ports);
 const funnelHost='fixture.example.ts.net:10000';
 const funnelSocket=sockets.funnel=http.createServer();
 await new Promise((resolve,reject)=>{
  funnelSocket.once('error',reject);
  funnelSocket.listen(0,'127.0.0.1',resolve);
 });
 const funnelPort=funnelSocket.address().port;
 await fs.writeFile(path.join(root,'publication-network.json'),JSON.stringify({
  funnel:{baseUrl:'https://'+funnelHost,localPort:funnelPort}
 }));
 const {kernelBinary}=await import('../kernel-policy.mjs');
 if(!['mihomo','concord'].every(name=>existsSync(kernelBinary(name)))){
  t.skip('Requires the two pinned Windows cores');return;
 }
 const {createSubscriptionService}=await import('../subscription-service.mjs');
 const {createServer}=await import('../stability-server.mjs');
 const {StabilityStore}=await import('../stability-store.mjs');
 const {yaml}=await import('../subscription-model.mjs');
 const {exportFile}=await import('../export-files.mjs');
 const requests=[];
 const node=(name,port)=>({name,type:'http',server:'127.0.0.1',port,username:'test',password:'synthetic-password'});
 const feed={front:[node('前置甲',19101),node('前置乙',19102)],back:[node('固定后置',19103)]};
 let time=1792400000000;
 const options={
  clock:()=>time,evidence:()=>({healthy:true,ordinary:[],chain:{}}),
  subscriptions:{fetch:async url=>{
   assert.equal(url.hostname,'fixtures.invalid');
   const kind=url.pathname.slice(1);
   requests.push(kind);
   return Buffer.from(JSON.stringify({proxies:feed[kind]}));
  }}
 };
 store=new StabilityStore(':memory:');
 const web=createServer(store);
 sockets.web.on('request',(req,res)=>web.emit('request',req,res));
 sockets.subscriptions.on('request',(req,res)=>service.server.emit('request',req,res));
 sockets.publication.on('request',(req,res)=>service.readonly.emit('request',req,res));
 funnelSocket.on('request',(req,res)=>service.funnel.emit('request',req,res));
 async function restart(){
  await service?.close();
  service=await createSubscriptionService(root,options);
  assert.equal(service.funnelPort,funnelPort);
 }
 await restart();
 async function request(port,route,{body,status=200,headers={}}={}){
  const url=new URL(route,'http://127.0.0.1:'+port);
  assert.equal(url.origin,'http://127.0.0.1:'+port);
  const response=await new Promise((resolve,reject)=>{
   const req=http.request(url,{method:body?'POST':'GET',agent:false,headers},res=>{
    let raw='';res.setEncoding('utf8');
    res.on('data',chunk=>raw+=chunk);
    res.on('error',reject);
    res.on('end',()=>resolve({status:res.statusCode,raw,headers:res.headers}));
   });
   req.on('error',reject);
   req.setTimeout(60000,()=>req.destroy(Error('FIXTURE_REQUEST_TIMEOUT')));
   req.end(body?JSON.stringify(body):undefined);
  });
  const code=response.raw.match(/^\{"error":"([A-Z_]+)"\}$/)?.[1]??'';
  assert.equal(response.status,status,url.pathname+' '+code);
  return response;
 }
 const control=async(route,body,status=200)=>{
  const headers=body?{'Content-Type':'application/json','X-Rotation-Control':'1'}:{};
  const {raw,headers:reply}=await request(ports.web,'/api/subscriptions'+route,{body,status,headers});
  if(reply['content-type']?.includes('yaml'))return raw;
  assert.doesNotMatch(raw,/synthetic-password|subscription-key/);
  return JSON.parse(raw);
 };
 return {feed,requests,node,control,yaml,restart,ports,request,kernelBinary,
  get service(){return service;},file:target=>exportFile(root,target),
  advance(ms=60000){time+=ms;return service.tick();},
  readFunnel(link,status=200){
   const url=new URL(link);
   assert.equal(url.origin,'https://'+funnelHost);
   return request(funnelPort,url.pathname+url.search,{status,headers:{host:funnelHost}});
  },
  read:(route,status=200,headers)=>request(ports.publication,route,{status,headers})};
}

test('HTTP + DPAPI dual publication follows scheduled refresh, isolates failures, persists links and rolls back',
 {skip:process.platform!=='win32',timeout:180000},async t=>{
 const f=await fixture(t);if(!f)return;
 const {control,read,yaml}=f;
 const targets=['mihomo','concord'],prefix={mihomo:'',concord:'/concord'};
 const state=target=>control(prefix[target]+'/export-state');
 const publication=target=>control(prefix[target]+'/publication-state');
 const sources=(await control('')).sources;
 for(const kind of ['front','back']){
  const {id}=sources.find(s=>s.kind===kind);
  await control('/settings',{id,enabled:true,intervalMinutes:1,url:'https://fixtures.invalid/'+kind+'?key=subscription-key'});
 }
 await f.service.tick();
 assert.deepEqual([...f.requests].sort(),['back','front']);
 assert.equal((await control('')).sources.filter(s=>s.configured&&!s.error).length,2);
 const ordinaryLinks=[];
 for(const target of targets){
  const path='/ordinary'+prefix[target];
  const state=await control(path+'/export-state');
  assert.equal(state.ordinary,true);
  assert.equal(state.hasDraft,false);
  const nodes=Object.values(f.service.manager.data.sources).filter(s=>s.kind==='front'&&s.enabled).flatMap(s=>s.nodes.map(n=>n.key));
  await control(path+'/export-draft',{target,settings:{selectionMode:'manual',manualNodes:nodes}});
  const p=await control(path+'/export-preview',{target});
  assert.deepEqual(p.errors,[]);assert.equal(p.selected.length,2);
  const raw=await control(path+'/export',{target,token:p.token});
  const doc=yaml.parse(raw),group=doc['proxy-groups'][0];
  assert.deepEqual(group.proxies.slice(-3),[...doc.proxies.map(n=>n.name),'DIRECT']);
  const {local:url,funnel}= (await control(path+'/publication-state')).links;
  assert.equal((await read(url)).raw,raw);
  assert.equal((await f.readFunnel(funnel)).raw,raw);
  assert.equal(await fs.readFile(f.file('ordinary-'+target),'utf8'),raw);
  assert.equal((await publication(target)).ready,false);
  ordinaryLinks.push({url,raw});
 }
 const links={},first={},etags={};
 for(const target of targets){
  const route=prefix[target],type=target==='concord'?'smart':'fallback';
  const initial=await publication(target);
  links[target]=initial.links.local;
  assert.equal(initial.ready,false);
  await read(links[target],503);
  await control(route+'/export-draft',{target,settings:{target,routingMode:'per-back',policy:{type,url:'http://127.0.0.1:1/204'}}});
  const preview=await control(route+'/export-preview',{target});
  assert.deepEqual(preview.errors,[]);
  assert.equal(preview.policies.length,1);
  assert.equal(preview.policies[0].members.length,2);
  first[target]=await control(route+'/export',{target,token:preview.token});
  const group=yaml.parse(first[target])['proxy-groups'].find(g=>g.type===type);
  assert.equal(group.proxies.length,2);
  assert.equal(!!group['policy-priority'],target==='concord');
  await control(route+'/export-automation',{target,enabled:true,intervalMinutes:1});
  const {raw,headers}=await read(links[target]);
  assert.equal(raw,first[target]);
  etags[target]=headers.etag;
  assert.ok(etags[target]);
  await fs.utimes(f.file(target),100,100);
 }
 assert.equal(new URL(links.mihomo).pathname,'/chain.yaml');
 assert.equal(new URL(links.concord).pathname,'/concord.yaml');
 assert.notEqual(new URL(links.mihomo).search,new URL(links.concord).search);
 for(const [from,to] of [['mihomo','concord'],['concord','mihomo']]){
  await read(new URL(links[to]).pathname+new URL(links[from]).search,404);
 }
 assert.equal((await control('/export-state?target=concord')).target,'concord');
 await f.request(f.ports.web,'/api/subscriptions/concord/export-rollback',{body:{},status:403});
 await f.request(f.ports.subscriptions,'/export-state',{status:403});
 await read('/api/subscriptions/export-state',404);

 // A pending draft on one target must not leak into the scheduled release.
 await control('/concord/export-draft',{target:'concord',settings:{policy:{type:'select'}}});
 f.feed.front.reverse()[0].name='改名前置';
 await f.advance(59999);assert.equal(f.requests.length,2);
 const job=f.advance(1);assert.equal(f.service.tick(),job);await job;
 assert.equal(f.requests.length,4);
 for(const target of targets){
  const s=await state(target);
  assert.equal(s.automation.result,'unchanged');
  assert.equal(s.previousAt,null);
  assert.equal((await fs.stat(f.file(target))).mtimeMs,100000);
  assert.equal((await read(links[target])).raw,first[target]);
  assert.equal((await read(links[target],304,{'If-None-Match':etags[target]})).raw,'');
 }
 // Point only the Concord checker at the wrong signed binary. Real identity
 // checks should reject it before execution, leaving Mihomo free to advance.
 const concord=f.service.exporters.concord,validate=concord.validate;
 concord.validate=(doc,options)=>validate(doc,{...options,binary:f.kernelBinary('mihomo')});
 f.feed.front.push(f.node('前置丙',19104));
 await f.advance();
 assert.equal((await state('concord')).automation.error,'EXPORT_KERNEL_INCOMPATIBLE');
 assert.equal((await read(links.concord)).raw,first.concord);
 assert.equal((await fs.stat(f.file('concord'))).mtimeMs,100000);
 assert.equal((await state('mihomo')).automation.result,'published');
 concord.validate=validate;
 await control('/concord/export-run',{target:'concord'});
 const second={};
 for(const target of targets){
  const s=await state(target);
  assert.equal(s.automation.result,'published');
  assert.ok(s.previousAt<s.lastAt);
  const result=await read(links[target]);
  assert.notEqual(result.headers.etag,etags[target]);
  second[target]=result.raw;
  const group=yaml.parse(result.raw)['proxy-groups'].find(g=>g.type===(target==='concord'?'smart':'fallback'));
  assert.equal(group.proxies.length,3);
  assert.equal(await control(prefix[target]+'/export-download'),result.raw);
 }
 assert.equal((await state('concord')).settings.policy.type,'select');
 const saved=f.feed.front;f.feed.front=[];
 await f.advance();
 for(const target of targets){
  assert.equal((await state(target)).automation.error,'EXPORT_SOURCE_UNAVAILABLE');
  assert.equal((await read(links[target])).raw,second[target]);
 }
 f.feed.front=saved;
 await f.restart();
 for(const target of targets){
  assert.equal((await publication(target)).links.local,links[target]);
  assert.equal((await read(links[target])).raw,second[target]);
  assert.equal((await state(target)).automation.enabled,true);
 }
 for(const {url,raw} of ordinaryLinks){
  assert.equal((await read(url)).raw,raw);
  for(const link of Object.values(links)){
   await read(new URL(link).pathname+new URL(url).search,404);
   await read(new URL(url).pathname+new URL(link).search,404);
  }
 }
 const rolled=await control('/concord/export-rollback',{target:'concord'});
 assert.equal(rolled.automation.enabled,false);
 assert.equal(rolled.automation.result,'rolled-back');
 assert.equal(rolled.hasDraft,true);
 assert.equal((await read(links.concord)).raw,first.concord);
 assert.equal((await read(links.mihomo)).raw,second.mihomo);
 assert.equal((await state('mihomo')).automation.enabled,true);
 const previous=(await publication('concord')).links.funnel;
 const publicReset=await control('/concord/publication-reset',{target:'concord',scope:'funnel'});
 await f.readFunnel(previous,404);
 assert.equal((await f.readFunnel(publicReset.links.funnel)).raw,first.concord);
 assert.equal(publicReset.links.local,links.concord);
 const rotated=await control('/concord/publication-reset',{target:'concord'});
 assert.equal(rotated.links.funnel,publicReset.links.funnel);
 await read(links.concord,404);
 assert.equal((await read(rotated.links.local)).raw,first.concord);
 await f.advance();
 assert.equal((await read(rotated.links.local)).raw,first.concord);
 assert.equal((await read(links.mihomo)).raw,second.mihomo);
 assert.equal((await state('mihomo')).automation.result,'unchanged');

 // A damaged target must never take down the shared source library or
 // trigger a new token on restart. Corrupt only this synthetic vault.
 const tokenFile=f.service.publications.concord.vault.file;
 const bad=Buffer.from('synthetic unreadable token');
 await fs.writeFile(tokenFile,bad);
 await f.restart();
 assert.deepEqual(await control('/concord/export-state',undefined,503),{error:'EXPORT_TARGET_UNAVAILABLE'});
 await read(rotated.links.local,404);
 assert.equal((await read(links.mihomo)).raw,second.mihomo);
 assert.equal((await control('')).sources.filter(s=>s.configured).length,2);
 assert.deepEqual(await fs.readFile(tokenFile),bad);
});
