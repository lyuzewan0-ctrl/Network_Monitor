import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Keep the ports bound throughout the test, including subscription service
// restarts. Nothing can take their place during DPAPI or core validation.
export async function fixture(t,{evidence}={}){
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
  clock:()=>time,evidence:()=>evidence?evidence(service.manager.data):({healthy:true,ordinary:[],chain:{}}),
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
