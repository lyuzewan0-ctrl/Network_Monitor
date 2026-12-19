import {config} from '../network-monitor.config.cjs';
import fs from 'node:fs/promises';
import {watch} from 'node:fs';
import path from 'node:path';
import yaml from 'yaml';
import {createHash} from 'node:crypto';
import {digest,inventory,nodeKey,fail} from './core.mjs';
import {startInstance} from './geo-instance.mjs';
import {mergeProviderInventory} from './geo-source.mjs';
import {SourceVault} from './source-vault.mjs';
export const EXCLUDED_SOURCES=new Set(config.filters.excludedSourceIds);
export function excludedSource(item, filters=config.filters) {
 const names=[item.name,item.file,item.path].filter(Boolean).join(' ').toLowerCase();
 return filters.excludedSourceIds.includes(item.uid)
  || filters.excludedSourceNames.some(name=>names.includes(name.toLowerCase()))
  || /clash[_\\ ]*config[_\\ ]*chain|链式代理/i.test(names);
}
const coreFailure=(e,fallback)=>({core_version:'UNVERIFIED_MIHOMO_VERSION',core_binary:'CORE_BINARY_INVALID',instance_start:'CORE_START_FAILED',instance_timeout:'CORE_START_TIMEOUT'})[e?.geoCode]??fallback;
const parse=b=>{const d=yaml.parseDocument(b.toString('utf8'),{prettyErrors:false,logLevel:'silent'});if(d.errors.length||d.warnings.length)throw new Error('SOURCE_INVALID');const v=d.toJS({maxAliasCount:100});if(!v||typeof v!=='object')throw new Error('SOURCE_INVALID');return v;};
export const configHash=v=>digest(JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x));
export function isolatedConfig(doc,target='REJECT'){
 // Only outbound configuration is imported; all client listeners, rules,
 // downloads, health checks and system integrations are deliberately absent.
 const dns=doc.dns??{};
 const providers=Object.fromEntries(Object.entries(doc['proxy-providers']??{}).map(([k,p])=>[k,{
  type:'inline',payload:p.payload,filter:p.filter,'exclude-filter':p['exclude-filter'],'exclude-type':p['exclude-type'],
  override:p.override,'dialer-proxy':p['dialer-proxy'],'health-check':{enable:false},interval:0}]));
 const groups=(doc['proxy-groups']??[]).map(g=>({name:g.name,type:'select',proxies:g.proxies,use:g.use,filter:g.filter,
  'exclude-filter':g['exclude-filter'],'exclude-type':g['exclude-type'],'include-all':g['include-all'],
  'include-all-proxies':g['include-all-proxies'],'include-all-providers':g['include-all-providers'],url:'',interval:0,lazy:true}));
 return {mode:'rule','log-level':'warning','allow-lan':false,'bind-address':'127.0.0.1',ipv6:Boolean(doc.ipv6),tun:{enable:false},sniffer:{enable:false},
  dns:{enable:true,listen:'',ipv6:Boolean(doc.ipv6),'enhanced-mode':'redir-host','respect-rules':false,'use-hosts':true,'use-system-hosts':false,
   nameserver:dns.nameserver?.length?dns.nameserver:['https://dns.alidns.com/dns-query'],
   'default-nameserver':dns['default-nameserver']?.length?dns['default-nameserver']:['223.5.5.5','1.1.1.1'],
   'proxy-server-nameserver':dns['proxy-server-nameserver']?.length?dns['proxy-server-nameserver']:dns.nameserver?.length?dns.nameserver:['223.5.5.5']},
  hosts:doc.hosts??{},'global-client-fingerprint':doc['global-client-fingerprint']??'chrome',
  'geo-auto-update':false,'geodata-mode':false,'unified-delay':false,'tcp-concurrent':false,'find-process-mode':'off',
  profile:{'store-selected':false,'store-fake-ip':false},'proxy-groups':groups,proxies:doc.proxies??[],'proxy-providers':providers,rules:['MATCH,'+target]};
}
export class SourceCatalog{
 constructor({root,appRoot,store,start=startInstance,vault=new SourceVault(root),filters=config.filters}){Object.assign(this,{root,appRoot,store,start,vault,filters});this.entries={};this.cores=new Map();this.dirty=true;this.lastScan=0;this.watcher=null;}
 async init(){this.entries=await this.vault.read();try{this.watcher=watch(this.appRoot,{recursive:true},()=>{this.dirty=true;});this.watcher.on('error',()=>{this.dirty=true;});}catch{}return this;}
 state(){return this.store.meta('sources')??{version:1,pool:this.store.meta('rotation')?.currentProfile,sources:{},nodes:{},versions:[],batches:[]};}
 async readDoc(item){
  const files=[];const root=await fs.realpath(this.appRoot);
  const read=async file=>{const real=await fs.realpath(file);if(!real.toLowerCase().startsWith(root.toLowerCase()+path.sep))throw new Error('SOURCE_PATH');
   const bytes=await fs.readFile(real);files.push({path:real,hash:configHash(bytes.toString('base64'))});return parse(bytes);};
  const doc=await read(path.join(root,'profiles',item.file));
  if(!Array.isArray(doc.proxies)&&!doc['proxy-providers'])throw new Error('SOURCE_EMPTY_SHAPE');
  for(const p of Object.values(doc['proxy-providers']??{})){
   if(p.type==='inline'&&Array.isArray(p.payload))continue;
   if(!['file','http'].includes(p.type))throw new Error('PROVIDER_CACHE_UNAVAILABLE');
   // Matches pinned v1.19.29 Path.GetPathByHash("proxies", URL).
   const cachePath=p.path||(p.type==='http'&&typeof p.url==='string'?path.join('proxies',createHash('md5').update(p.url).digest('hex')):null);
   if(!cachePath)throw new Error('PROVIDER_CACHE_UNAVAILABLE');
   p.payload=(await read(path.resolve(root,cachePath))).proxies;if(!Array.isArray(p.payload))throw new Error('PROVIDER_CACHE_INVALID');
  }
  // Reject a partially-written refresh; keep the previous complete snapshot.
  for(const f of files)if(configHash((await fs.readFile(f.path)).toString('base64'))!==f.hash)throw new Error('SOURCE_CHANGING');
  return {doc,files,hash:configHash(doc)};
 }
 async ensureCore(id,entry){
  const prior=this.cores.get(id);if(prior?.hash===entry.hash){try{await prior.core.get('/version');return prior;}catch{await prior.core.close();this.cores.delete(id);}}
  const core=await this.start(isolatedConfig(entry.doc),{kernel:this.kernel,persistent:true,interfaceName:this.probeInterface?.name});
  try{const live=mergeProviderInventory(await core.get('/proxies'),(await core.get('/providers/proxies')).providers??{});
   const next={core,hash:entry.hash,nodes:inventory(live)};this.cores.set(id,next);if(prior)await prior.core.close();return next;
  }catch(e){await core.close();throw e;}
 }
 async sync({force=false}={}){
  if(!force&&!this.dirty&&Date.now()-this.lastScan<30000)return this.live();
  this.dirty=false;this.lastScan=Date.now();let items,metadata;
  try{metadata=await fs.readFile(path.join(this.appRoot,'profiles.yaml'));items=parse(metadata).items;if(!Array.isArray(items))throw 0;}
  catch{this.store.transaction(()=>{const s=this.state();s.error='PROFILE_METADATA_UNAVAILABLE';s.checkedAt=Date.now();this.store.meta('sources',s);});return this.restore();}
  const updates={},failures={},seen=new Set();let changed=false;
  for(const item of items){
   if(!['remote','local'].includes(item.type)||excludedSource(item,this.filters))continue;
   const id=digest(item.uid);seen.add(id);
   try{const e=await this.readDoc(item);const entry={...e,uid:item.uid,name:String(item.name??'Clash 配置').replace(/https?:\/\/\S+/g,'[URL]'),file:item.file};
    const c=await this.ensureCore(id,entry);updates[id]={entry,nodes:c.nodes};if(this.entries[id]?.hash!==entry.hash)changed=true;
   }catch(e){failures[id]=coreFailure(e,'READ_OR_CORE_INVALID');if(this.entries[id])try{const c=await this.ensureCore(id,this.entries[id]);updates[id]={entry:this.entries[id],nodes:c.nodes};}catch(e){failures[id]=coreFailure(e,'CORE_UNAVAILABLE');}}
  }
  // Metadata must remain stable through the inventory read.
  if(!metadata.equals(await fs.readFile(path.join(this.appRoot,'profiles.yaml')))){this.dirty=true;return this.restore();}
  const nextEntries={...this.entries};for(const [id,u] of Object.entries(updates))nextEntries[id]=u.entry;
  for(const id of Object.keys(nextEntries))if(!seen.has(id)){delete nextEntries[id];changed=true;}
  if(changed)await this.vault.write(nextEntries);this.entries=nextEntries;
  this.store.transaction(()=>{
   const s=this.state(),now=Date.now();s.pool??=this.store.meta('rotation')?.currentProfile??'multi-source-pool-v1';s.error=null;s.checkedAt=now;
   const legacy=new Set(Object.values(this.store.meta('rotation')?.profiles??{}).flatMap(p=>Object.keys(p.nodes)));
   const newNodes=[];
   for(const [id,{entry,nodes}] of Object.entries(updates)){
    const prior=s.sources[id];s.sources[id]={id,name:entry.name,enabled:prior?.enabled??true,status:failures[id]?'stale':'synced',error:failures[id]??null,
     count:nodes.length,checkedAt:now,lastSuccessAt:failures[id]?prior?.lastSuccessAt:now,hash:entry.hash};
    const current=new Set();
    for(const n of nodes){
     const old=Object.values(s.nodes).find(x=>x.sourceId===id&&x.name===n.name&&x.provider===n.provider);
     const key=old?.key??nodeKey(id,n);const p=n.provider?entry.doc['proxy-providers'][n.provider]:null;
     const original=p?{payload:p.payload,override:p.override,filter:p.filter,dialer:p['dialer-proxy']}:(entry.doc.proxies??[]).find(x=>x.name===n.name);
     const dependency=n.dialer?{proxies:entry.doc.proxies,groups:entry.doc['proxy-groups']}:null;
     const configVersion=configHash([original,entry.doc.dns,entry.doc.hosts,entry.doc.ipv6,entry.doc['global-client-fingerprint'],dependency]);
     const config=n.provider?null:original;
     const row={...n,key,sourceId:id,sourceName:entry.name,configVersion,entryAddress:config?.server??null,entryPort:config?.port??null,
      present:true,firstSeen:old?.firstSeen??now,updatedAt:old?.configVersion===configVersion?old.updatedAt:now};
     if(!old&&!legacy.has(key))newNodes.push(row);
     if(old&&old.configVersion!==configVersion){s.versions.push({key,from:old.configVersion,to:configVersion,at:now});this.store.event('config_change',now,key);
      const g=this.store.meta('geolocation');if(g){if(g.results[key])g.results[key]={...g.results[key],error:'config_changed',nextAt:0};if(g.enabled&&!g.jobs.includes(key))g.jobs.push(key);this.store.meta('geolocation',g);}}
     s.nodes[key]=row;current.add(key);
    }
    for(const n of Object.values(s.nodes))if(n.sourceId===id&&!current.has(n.key))n.present=false;
   }
   for(const id of seen)if(!updates[id]){s.sources[id]={...(s.sources[id]??{id,name:'Clash 配置',enabled:true,count:0}),status:'stale',error:failures[id],checkedAt:now};}
   for(const [id,source] of Object.entries(s.sources))if(!seen.has(id)){source.status='removed';for(const n of Object.values(s.nodes))if(n.sourceId===id)n.present=false;}
   if(newNodes.length)s.batches.push({id:digest([now,newNodes.map(n=>n.key)]),at:now,nodes:newNodes.map(n=>({key:n.key,sourceId:n.sourceId,configVersion:n.configVersion,type:n.type}))});
   this.store.meta('sources',s);
  });
  for(const [id,c] of this.cores)if(!seen.has(id)){await c.core.close();this.cores.delete(id);}
  return this.live();
 }
 async restore(){for(const [id,e] of Object.entries(this.entries))try{await this.ensureCore(id,e);}catch{}return this.live();}
 live(){const s=this.state();return {profile:s.pool,version:[...new Set([...this.cores.values()].map(c=>c.core.version).filter(Boolean))].join(',')||null,multiSource:true,nodes:Object.values(s.nodes).filter(n=>n.present&&s.sources[n.sourceId]?.enabled).map(n=>{
  const c=this.cores.get(n.sourceId)?.nodes.find(p=>p.name===n.name&&p.provider===n.provider);return {...n,id:c?.id??n.id};})};}
 getFor(node){const c=this.cores.get(node.sourceId);if(!c)throw fail(this.state().sources[node.sourceId]?.error??'SOURCE_CORE_UNAVAILABLE');return c.core.get;}
 async guard(node){const s=this.state(),n=s.nodes[node.key];if(!n?.present||!s.sources[n.sourceId]?.enabled||n.configVersion!==node.configVersion)throw new Error('config_changed');
  const entry=this.entries[node.sourceId];for(const f of entry.files)if(configHash((await fs.readFile(f.path)).toString('base64'))!==f.hash)throw new Error('config_changed');}
 configure(input){if(!input||Object.keys(input).sort().join(',')!=='enabled,id'||typeof input.enabled!=='boolean')throw new Error('INVALID_SOURCE_SETTINGS');
  return this.store.transaction(()=>{const s=this.state();if(!s.sources[input.id]||s.sources[input.id].status==='removed')throw new Error('INVALID_SOURCE_SETTINGS');s.sources[input.id].enabled=input.enabled;this.store.meta('sources',s);return {id:input.id,enabled:input.enabled};});}
 report(){const s=this.state();return {version:s.version,checkedAt:s.checkedAt,error:s.error,sources:Object.values(s.sources),excludedCount:this.filters.excludedSourceIds.length,batches:s.batches.map(b=>({id:b.id,at:b.at,count:b.nodes.length}))};}
 async close(){this.watcher?.close();await Promise.all([...this.cores.values()].map(c=>c.core.close()));this.cores.clear();}
}
