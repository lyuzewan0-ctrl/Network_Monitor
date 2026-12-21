import {config} from '../network-monitor.config.cjs';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto';
import {SourceVault} from './source-vault.mjs';
import {yaml} from './subscription-model.mjs';

export const PUBLICATION_PORT=config.ports.publication;
export const freshToken=()=>randomBytes(32).toString('base64url');
const loopback=ip=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip);
const routes=new Map([['mihomo','/chain.yaml'],['concord','/concord.yaml'],
 ['ordinary-mihomo','/ordinary-mihomo.yaml'],['ordinary-concord','/ordinary-concord.yaml']]);
const route=target=>routes.get(target);
const fingerprint=raw=>createHash('sha256').update(raw).digest('hex');
const valid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
export function funnelConfig(network){
 if(network.funnel===undefined)return null;
 const {baseUrl,localPort}=network.funnel??{};
 if(typeof baseUrl!=='string'||!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::8443|:10000)?$/.test(baseUrl)
   ||!Number.isInteger(localPort)||localPort<1||localPort>65535||Object.values(config.ports).includes(localPort)
   ||network.baseUrl===baseUrl||network.hosts?.includes(new URL(baseUrl).host))throw Error('PUBLICATION_FUNNEL_INVALID');
 return {baseUrl,localPort,host:new URL(baseUrl).host};
}
export function authorized(req,token,hosts,target='mihomo'){
 if(!routes.has(target)||!loopback(req.socket.remoteAddress)||!hosts.includes(req.headers.host)||req.headers.origin||req.headers['sec-fetch-site']==='cross-site')return false;
 const prefix=route(target)+'?token=';
 if(!valid(token)||!req.url?.startsWith(prefix))return false;
 const supplied=req.url.slice(prefix.length);
 return valid(supplied)&&timingSafeEqual(Buffer.from(supplied),Buffer.from(token));
}
export function createPublicationServer({snapshot,token,hosts,onDownload=()=>{},intervalHours=()=>24}){
 // No control routes, filesystem routing, proxying, request or credential logs.
 const server=http.createServer((req,res)=>{
  const send=(code,body,extra={})=>{res.writeHead(code,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',...extra});res.end(req.method==='HEAD'?undefined:body);};
  const target=[...routes].find(([,path])=>req.url?.startsWith(path+'?'))?.[0];
  if(!target)return send(404,'NOT_FOUND');
  if(!authorized(req,token(target),hosts,target))return send(404,'NOT_FOUND');
  if(!['GET','HEAD'].includes(req.method))return send(405,'READ_ONLY',{Allow:'GET, HEAD'});
  const last=snapshot(target);if(!last?.output)return send(503,'NO_PUBLISHED_CONFIGURATION',{'Retry-After':'60'});
  const raw=Buffer.from(last.output),etag='"'+fingerprint(raw)+'"';
  const headers={ETag:etag,'profile-update-interval':String(intervalHours(target))};
  if(req.headers['if-none-match']?.split(',').some(v=>v.trim()===etag))return send(304,undefined,headers);
  res.once('finish',()=>{if(req.method==='GET')onDownload(target);});
  const file='network-monitor-'+route(target).slice(1);
  send(200,raw,{...headers,'Content-Type':'application/yaml; charset=utf-8','Content-Length':raw.length,'Content-Disposition':'attachment; filename="'+file+'"'});
 });
 server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;
 server.on('clientError',(_e,socket)=>socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'));
 return server;
}
export class Publication{
 constructor(root,exporter,{vault,network={},target=exporter.target??'mihomo'}={}){
  if(!['mihomo','concord'].includes(target)||exporter.target&&exporter.target!==target)throw Error('EXPORT_INVALID_TARGET');
  Object.assign(this,{root,exporter,network,target});
  this.funnel=funnelConfig(network);
  this.key=exporter.ordinary?'ordinary-'+target:target;
  this.queue=Promise.resolve();this.downloads=0;this.lastDownloadAt=null;
  this.vault=vault??new SourceVault(root,this.key==='mihomo'?'publication-token':'publication-'+this.key+'-token');
 }
 async init(){
  this.state=await this.vault.read();
  if(!this.state.token){const next={token:freshToken(),createdAt:Date.now()};await this.vault.write(next);this.state=next;}
  if(!valid(this.state.token))throw Error('PUBLICATION_TOKEN_INVALID');
  if(this.funnel)try{
   if(this.state.funnelToken===undefined){
    const next={...this.state,funnelToken:freshToken()};
    await this.vault.write(next);this.state=next;
   }
   if(!valid(this.state.funnelToken)||this.state.funnelToken===this.state.token)throw Error('PUBLICATION_TOKEN_INVALID');
  }catch{
   // A failed public token migration must not interrupt existing private links.
   this.funnel=null;
   console.error(JSON.stringify({event:'PUBLICATION_FUNNEL_TOKEN_UNAVAILABLE',target:this.key}));
  }
  return this;
 }
 reset(scope='private'){
  const task=this.queue.then(async()=>{
   if(scope!=='private'&&!(scope==='funnel'&&this.funnel))throw Error('PUBLICATION_SCOPE_INVALID');
   const next=scope==='funnel'?{...this.state,funnelToken:freshToken()}:{...this.state,token:freshToken(),createdAt:Date.now()};
   await this.vault.write(next);
   this.state=next;this.downloads=0;this.lastDownloadAt=null;return this.status();
  });
  this.queue=task.catch(()=>{});return task;
 }
 links(){
  const suffix=route(this.key)+'?token='+this.state.token;
  const links={local:'http://127.0.0.1:'+PUBLICATION_PORT+suffix,tailscale:this.network.baseUrl?this.network.baseUrl+suffix:null};
  if(this.funnel)links.funnel=this.funnel.baseUrl+route(this.key)+'?token='+this.state.funnelToken;
  return links;
 }
 async status(){
  const links=this.links(),last=this.exporter.publishedLast;
  return {target:this.target,ordinary:!!this.exporter.ordinary,ready:!!last?.output,publishedAt:last?.at??null,revision:last?.output?fingerprint(last.output).slice(0,16):null,
   links,network:this.network,downloads:this.downloads,lastDownloadAt:this.lastDownloadAt,client:await this.clientStatus(links)};
 }
 async clientStatus(links){
  const unavailable={available:false,hasCurrent:false,imported:{}};
  if(this.target!=='mihomo')return unavailable;
  try{
   const binding=JSON.parse(await fs.readFile(path.join(this.root,'../clash-chain.binding.json'),'utf8'));
   const doc=yaml.parse(await fs.readFile(path.join(binding.app_data_directory,'profiles.yaml'),'utf8'),{logLevel:'silent'});
   return {available:true,hasCurrent:!!doc.current,imported:Object.fromEntries(Object.entries(links).map(([kind,url])=>[kind,!!url&&(doc.items??[]).some(i=>i.type==='remote'&&i.url===url)]))};
  }catch{return unavailable;}
 }
 server(...others){
  return this.readonlyServer(false,others);
 }
 funnelServer(...others){
  if(!this.funnel)throw Error('PUBLICATION_FUNNEL_DISABLED');
  return this.readonlyServer(true,others);
 }
 readonlyServer(publicAccess,others){
  const all=new Map([this,...others].filter(item=>!publicAccess||item.funnel).map(item=>[item.key,item]));
  return createPublicationServer({
   hosts:publicAccess?[this.funnel.host]:['127.0.0.1:'+PUBLICATION_PORT,...(this.network.hosts??[])],
   snapshot:target=>all.get(target)?.exporter.publishedLast,
   token:target=>publicAccess?all.get(target)?.state.funnelToken:all.get(target)?.state.token,
   intervalHours:target=>{
    const auto=all.get(target).exporter.automation?.();
    return auto?.enabled?Math.max(1,Math.ceil(auto.intervalMinutes/60)):24;
   },
   onDownload:target=>{const p=all.get(target);p.downloads++;p.lastDownloadAt=Date.now();}
  });
 }
}
