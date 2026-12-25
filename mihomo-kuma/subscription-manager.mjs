import fs from 'node:fs/promises';
import path from 'node:path';
import {downloadIndependent} from '../shared/download.mjs';
export {downloadIndependent};
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {startInstance} from './geo-instance.mjs';
import {configHash,isolatedConfig} from './source-catalog.mjs';
import {SourceVault,vaultName} from './source-vault.mjs';
import {atomicWrite,readOptional} from '../shared/files.mjs';
import {parseSubscription} from '../shared/subscriptions.mjs';
import {usesWebshareAPI,readWebshareKey,webshareRecords} from './webshare-api.mjs';
import {readProbeKernel} from './probe-choice.mjs';
import {secureDirectory} from './export-files.mjs';
import {adaptExport,validateExport} from './export-validation.mjs';
import {digest} from './core.mjs';
import {checkedURL,resolveDocument,reconcile,exportConfig,yaml,signature,parseDocument} from './subscription-model.mjs';
export function libraryVault(root){return new SourceVault(root,'subscriptions');}
// A missing vault on a previously populated installation is a recovery case.
// Do not silently replace it with new identities or an empty generated file.
async function newLibrary(root,now){
 const dir=path.join(root,'runtime'),exists=async name=>{
  try{await fs.stat(path.join(dir,name));return true;}
  catch(e){if(e.code==='ENOENT')return false;throw e;}
 };
 for(const file of [...['subscriptions','sources','chain-sources'].map(vaultName),'generated/chain.yaml']){
  if(await exists(file))throw Error('SUBSCRIPTIONS_MIGRATION_REQUIRED');
 }
 for(const file of ['stability.sqlite','chain.sqlite']){
  if(!await exists(file))continue;
  const db=new DatabaseSync(path.join(dir,file),{readOnly:true,timeout:5000});
  try{
   const tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
   for(const name of ['nodes','records','chain_batches'])if(tables.has(name)&&db.prepare('SELECT 1 FROM '+name+' LIMIT 1').get())throw Error('SUBSCRIPTIONS_MIGRATION_REQUIRED');
   if(tables.has('meta')&&db.prepare("SELECT 1 FROM meta WHERE key='sources'").get())throw Error('SUBSCRIPTIONS_MIGRATION_REQUIRED');
  }finally{db.close();}
 }
 const sources={};
 for(const [slug,name,kind] of [['front-1','前置 1','front'],['front-2','前置 2','front'],['front-3','前置 3','front'],['back-1','后置 1','back']]){
  const id=digest(['subscription',slug]);
  sources[id]={id,slug,name,kind,url:'',enabled:true,intervalMs:3600000,nextAt:now,status:'待配置',nodes:[],settingsRevision:0};
 }
 return {version:2,revision:1,createdAt:now,pool:'multi-source-pool-v1',sources,chain:{selected:[],createdAt:now,dns:{}}};
}

// Webshare lists are strict IPv4:port:user:password records. All other
// backends use the same safe Clash YAML/JSON and provider parser as fronts.
function resolveWebshare(records,fetch){
 const proxies=records.map(p=>({name:'Webshare '+configHash([p.server,p.port,p.username]).slice(0,10),type:'socks5',...p,udp:false}));
 return resolveDocument(Buffer.from(JSON.stringify({proxies})),fetch);
}
async function resolveSource(kind,raw,fetch){
 if(kind==='back'&&/^\s*\d+\.\d+\.\d+\.\d+:/.test(raw.toString()))return resolveWebshare(parseSubscription(raw),fetch);
 return resolveDocument(raw,fetch);
}
// Compare exactly what the HTTPS client requests. Fragments are never sent.
function requestURL(value){
 if(!value)return '';
 try{const u=checkedURL(value);u.hash='';return u.href;}
 catch{return null;} // A malformed legacy value can still be replaced.
}
function sourceStatus(s){
 if(s.refreshing)return 'refreshing';
 if(s.error==='SUBSCRIPTION_FILE_WRITE_FAILED')return 'write_failed';
 if(s.error)return s.nodes?.length?'snapshot_retained':'update_failed';
 if(!s.url)return 'unconfigured';
 if(s.pendingURL||!s.lastSuccessAt)return 'pending';
 return 'verified';
}
export const publicSources=data=>({version:2,revision:data.revision,exportAt:data.exportAt??null,sources:Object.values(data.sources??{}).map(s=>({id:s.id,slug:s.slug,name:s.name,kind:s.kind,enabled:s.enabled,intervalMinutes:s.intervalMs/60000,configured:!!s.url,pendingURL:!!s.pendingURL,statusCode:sourceStatus(s),urlKind:usesWebshareAPI(s)?'webshare':s.url?'saved':'unconfigured',urlMasked:usesWebshareAPI(s)?'Webshare API · 默认套餐':s.url?'已保存 · ••••••••':'待配置',status:s.status??(s.url?'待刷新':'待配置'),lastAttemptAt:s.lastAttemptAt??null,lastSuccessAt:s.lastSuccessAt??null,nextAt:s.enabled&&s.url?s.nextAt:null,count:s.nodes?.length??0,stats:s.stats??null,error:s.error??null,refreshing:!!s.refreshing,snapshotAt:s.snapshotAt??null,templateError:s.templateError??null}))});
export class SubscriptionManager{
 constructor(root,{vault=libraryVault(root),fetch,validate,clock=Date.now,retryDelay=1000,allowProxyFallback=false,onTemplate=null,
  start=startInstance,direct=downloadIndependent,readKernel=()=>readProbeKernel(root)}={}){
  Object.assign(this,{root,vault,clock,retryDelay,allowProxyFallback,onTemplate,start,direct,readKernel});
  this.fetch=fetch??(u=>this.download(u));this.locks=new Map();this.routers=new Map();this.writeQueue=Promise.resolve();
  this.validate=validate??(async (doc,target)=>{
   target??=await this.readKernel();
   await validateExport(adaptExport(doc,target).config,root,{target});
  });
 }
 async download(url,webshareToken){
  try{const b=await this.direct(url,0,false,webshareToken);if(/<!doctype\s+html|<html[\s>]/i.test(b.subarray(0,2048).toString()))throw Error('DOWNLOAD_UNEXPECTED_CONTENT');return b;}catch(e){if(!this.allowProxyFallback||!/^DOWNLOAD_(NETWORK|TIMEOUT|HTTP|UNEXPECTED_CONTENT)$/.test(e.message))throw e;}
  // Bootstrap through one already-observed node in our own isolated kernel.
  // This is a downloader, with no URLTest, health-check or sampling loop.
  const kernel=await this.readKernel();
  let router=this.routers.get(kernel),agent;
  if(!router){router={users:0,core:this.openRouter(kernel)};this.routers.set(kernel,router);}
  router.users++;
  try{const core=await router.core;
   const credentials=Buffer.from(core.authorization.slice(6),'base64').toString();
   agent=new HttpsProxyAgent('http://'+credentials+'@127.0.0.1:'+core.port);return await this.direct(url,0,agent,webshareToken);
  }finally{agent?.destroy();if(--router.users===0&&this.routers.get(kernel)===router){this.routers.delete(kernel);await (await router.core.catch(()=>null))?.close();}}
 }
 async openRouter(kernel){
  kernel??=await this.readKernel();
  let status;try{status=JSON.parse(await fs.readFile(path.join(this.root,'runtime','status.json'),'utf8'));}catch{}
  const nodes=Object.values(this.data.sources).filter(s=>s.enabled&&s.kind==='front').flatMap(s=>s.nodes.map(n=>({n,doc:s.doc})));
  const age=this.clock()-Date.parse(status?.completedAt);
  const good=age>=0&&age<600000&&(!status.error||status.error==='COLLECTION_UNAVAILABLE')?
    (status.selected??[]).filter(n=>n.up&&n.code==='HTTP_204_VERIFIED').sort((a,b)=>a.ping-b.ping):[];
  const chosen=good.map(n=>nodes.find(x=>x.n.key===n.key&&x.n.configVersion===n.configVersion)).find(Boolean);
  if(!chosen)throw Error('DOWNLOAD_NO_BOOTSTRAP');
  return this.start(isolatedConfig({...chosen.doc,proxies:[{...chosen.n.config,name:'subscription-download'}],'proxy-groups':[],'proxy-providers':{}},'subscription-download'),{persistent:true,kernel});
 }
 async close(){
  const routers=[...this.routers.values()];this.routers.clear();
  await Promise.all(routers.map(async r=>(await r.core.catch(()=>null))?.close()));
 }
 async init(){
  this.data=await this.vault.read();
  if(!this.data.sources){
   if(Object.keys(this.data).length)throw Error('SUBSCRIPTIONS_MIGRATION_REQUIRED');
   this.data=await newLibrary(this.root,this.clock());await this.vault.write(this.data);
  }
  for(const s of Object.values(this.data.sources)){
   if(s.refreshing){s.status='待刷新';s.nextAt=this.clock();}
   // A cleared address cannot vouch for retained nodes. An unused empty slot
   // has no snapshot or address and never holds up publication.
   s.pendingURL=s.url?!!s.pendingURL||!s.nodes?.length:!!s.nodes?.length;
   s.refreshing=false;
  }
  return this;
 }
 report(){return publicSources(this.data);}
 async commit(fn){const task=this.writeQueue.then(async()=>{const next=structuredClone(this.data);await fn(next);next.revision=(next.revision??0)+1;await this.vault.write(next);this.data=next;});this.writeQueue=task.catch(()=>{});return task;}
 async validateLibrary(data,target){
  // This runs inside the serialized vault transaction. Two concurrent source
  // refreshes must validate their actual combination, never two stale copies.
  const doc=adaptExport(exportConfig(data),target).config,hash=configHash(doc);
  if(data.generated?.target!==target||data.generated.hash!==hash){
   await this.validate(doc,target);
   if(data.generated?.hash!==hash)data.exportAt=this.clock();
   data.generated={target,hash};
  }
  if(target!==await this.readKernel())throw Error('SUBSCRIPTION_PROBE_CHANGED');
 }
 async configure(input){
  if(!input||Object.keys(input).some(k=>!['id','url','enabled','intervalMinutes','emptyKind'].includes(k))||typeof input.id!=='string'||!Object.hasOwn(this.data.sources,input.id)||typeof input.enabled!=='boolean'||!Number.isInteger(input.intervalMinutes)||input.intervalMinutes<1||input.intervalMinutes>10080)throw Error('INVALID_SUBSCRIPTION_SETTINGS');
  if(input.url!==undefined&&(typeof input.url!=='string'||input.url&& !checkedURL(input.url)))throw Error('INVALID_SUBSCRIPTION_URL');
  if(input.emptyKind!==undefined){
   if(!['front','back'].includes(input.emptyKind)||!input.url)throw Error('INVALID_SUBSCRIPTION_SETTINGS');
   const url=new URL(input.url);
   if(url.protocol!=='https:'||url.username||url.password||url.hash||
    /\/(?:ordinary-)?(?:concord|mihomo|chain)\.yaml$/i.test(decodeURIComponent(url.pathname)))throw Error('INVALID_SUBSCRIPTION_URL');
  }
  await this.commit(async d=>{
   const s=d.sources[input.id],membership=s.enabled!==input.enabled&&s.nodes.length>0;
   if(input.emptyKind!==undefined&&(s.kind!==input.emptyKind||s.url||s.pendingURL||s.nodes.length||s.refreshing||s.doc))throw Error('INVALID_SUBSCRIPTION_SETTINGS');
   const changed=input.url!==undefined&&requestURL(input.url)!==requestURL(s.url);
   s.enabled=input.enabled;s.intervalMs=input.intervalMinutes*60000;if(input.url!==undefined)s.url=input.url;
   s.settingsRevision=(s.settingsRevision??0)+1;s.nextAt=this.clock();
   if(changed){
    s.pendingURL=!!s.url||!!s.nodes.length;
    s.error=null;
   }
   if(!s.error)s.status=s.url?'待刷新':'待配置';
   if(membership&&s.enabled){
    const target=await this.readKernel();
    if(s.doc&&s.validatedKernel!==target){await this.validate(s.doc,target);s.validatedKernel=target;}
    await this.validateLibrary(d,target);
   }else if(membership&&d.generated){
    // Removing a source remains possible even when a core is unavailable.
    d.generated.hash=null;
   }
  });return this.report();
 }
 async request(id){if(typeof id!=='string'||!Object.hasOwn(this.data.sources,id))throw Error('INVALID_SUBSCRIPTION_SETTINGS');if(!this.data.sources[id].url)throw Error('SUBSCRIPTION_NOT_CONFIGURED');this.refresh(id).catch(()=>{});return {accepted:true};}
 async tick(){await Promise.allSettled(Object.values(this.data.sources).filter(s=>s.enabled&&s.url&&(s.nextAt??0)<=this.clock()).map(s=>this.refresh(s.id)));}
 refresh(id){if(this.locks.has(id))return this.locks.get(id);const task=this.runRefresh(id).finally(()=>this.locks.delete(id));this.locks.set(id,task);return task;}
 async runRefresh(id){
  const initial=structuredClone(this.data.sources[id]);if(!initial?.url)return;
  const revision=initial.settingsRevision??0,at=this.clock();await this.commit(d=>{Object.assign(d.sources[id],{lastAttemptAt:at,refreshing:true,status:'更新中'});});
  try{
   let doc,error,fullTemplate;
   const key=usesWebshareAPI(initial)?await readWebshareKey(this.root,id):null;
   for(let attempt=0;attempt<3;attempt++){
    try{
     if(key){
      const records=await webshareRecords(key,(url,token)=>this.download(url,token));
      doc=await resolveWebshare(records,this.fetch);
     }else{
      const raw=await this.fetch(checkedURL(initial.url));
      fullTemplate=initial.kind==='front'?parseDocument(raw):null;
      doc=await resolveSource(initial.kind,raw,this.fetch);
     }
     error=null;break;
    }catch(e){error=e;if(!/^DOWNLOAD_/.test(e.message)||attempt===2)break;await sleep(this.retryDelay*2**attempt);}
   }if(error)throw error;
   doc.proxies=doc.proxies.map(p=>({p,sort:signature(p)+p.name})).sort((a,b)=>a.sort.localeCompare(b.sort)).map(r=>r.p);
   const hash=configHash(doc),target=await this.readKernel();
   if(hash===initial.hash&&initial.doc)doc=initial.doc; // preserve stable mapping order
   const result=reconcile(initial,doc,this.clock());
   const templateHash=this.onTemplate&&(fullTemplate?.rules||fullTemplate?.['proxy-groups'])?configHash(fullTemplate):null;
   if(initial.pendingURL||hash!==initial.hash||target!==initial.validatedKernel)await this.validate(doc,target);
   await this.commit(async d=>{
    const s=d.sources[id];if((s.settingsRevision??0)!==revision){s.refreshing=false;return;}
    Object.assign(s,result,{doc,hash,validatedKernel:target});
    await this.validateLibrary(d,target);
    // The template lives in its own vault. Block automatic releases that
    // refer to it until the corresponding new snapshot is durably saved.
    if(templateHash&&s.templateHash!==templateHash)s.templateError='TEMPLATE_SNAPSHOT_PENDING';
    // The new address becomes publishable only with its own validated nodes
    // in the same atomic vault write. A superseded or failed write leaves the gate set.
    const now=this.clock();Object.assign(s,{lastSuccessAt:now,snapshotAt:now,nextAt:now+s.intervalMs,pendingURL:false,error:null,status:'已验证',refreshing:false});
   });
   if(templateHash&&(this.data.sources[id].settingsRevision??0)===revision){
    let failed=false;
    try{await this.onTemplate(id,initial.name,fullTemplate,this.data.sources[id].snapshotAt);}
    catch{failed=true;}
    if(failed||this.data.sources[id].templateError)await this.commit(d=>{
     const s=d.sources[id];if((s.settingsRevision??0)!==revision)return;
     s.templateError=failed?'TEMPLATE_SNAPSHOT_SAVE_FAILED':null;
     if(!failed)s.templateHash=templateHash;
    });
   }
   try{await this.writeExport();}catch{throw Error('SUBSCRIPTION_FILE_WRITE_FAILED');}
  }catch(e){await this.commit(d=>{
   const s=d.sources[id];s.refreshing=false;if((s.settingsRevision??0)!==revision)return;
   s.error=/^(DOWNLOAD_|SUBSCRIPTION_|PROVIDER_|NODE_|CORE_|MIHOMO_|EXPORT_|CONCORD_|PROBE_)[A-Z0-9_]+$/.test(e.message)?e.message:'SUBSCRIPTION_VALIDATION_FAILED';
   s.status=s.error==='SUBSCRIPTION_FILE_WRITE_FAILED'?'已验证 · 全量文件写入失败':s.nodes?.length?'更新失败 · 保留快照':'更新失败';
   if(['DOWNLOAD_HTTP','SUBSCRIPTION_WEBSHARE_HTTP'].includes(s.error)&&Number.isInteger(e.statusCode)&&e.statusCode>=100&&e.statusCode<=599)s.status+=' · HTTP '+e.statusCode;
   s.nextAt=this.clock()+Math.min(s.intervalMs,300000);
  });}
 }
 async writeExport(){
  const task=(this.exportQueue??Promise.resolve()).then(async()=>{
   // The vault is authoritative. Keep the historical all-pairs file separate
   // from the two published subscription snapshots, including on recovery.
   const data=this.data,dir=path.join(this.root,'runtime','generated'),file=path.join(dir,'chain.yaml');
   await secureDirectory(dir);
   const doc=exportConfig(data);
   const config=data.generated?adaptExport(doc,data.generated.target).config:doc;
   // Preserve the legacy serializer until a newly validated snapshot exists.
   const raw=Buffer.from(yaml.stringify(config,data.generated?{lineWidth:0}:undefined));
   if((await readOptional(file))?.equals(raw))return;
   await atomicWrite(file,raw);
  });
  this.exportQueue=task.catch(()=>{});return task;
 }
}
