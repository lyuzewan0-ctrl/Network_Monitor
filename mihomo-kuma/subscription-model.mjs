import {config} from '../network-monitor.config.cjs';
import yaml from 'yaml';
import {checkedURL} from '../shared/subscriptions.mjs';
export {checkedURL};
import {randomUUID} from 'node:crypto';
import {configHash,isolatedConfig} from './source-catalog.mjs';
import {region} from './core.mjs';
import {observationIdentity,inheritObservation} from './observation-policy.mjs';
export {yaml};
export const TYPES=new Set(['ss','ssr','vmess','vless','trojan','socks5','http','snell','hysteria','hysteria2','tuic','wireguard','mieru','anytls','ssh']);
const bad=code=>{throw Error(code);};
export const safeName=v=>String(v??'节点').replace(/https?:\/\/\S+/gi,'[URL]').replace(/[\x00-\x1f\x7f]/g,'').slice(0,160);
export function connection(p){const {name,...rest}=p;return rest;}
export const signature=p=>configHash(connection(p));
// An endpoint alone is never an identity. Matching requires protocol, port,
// transport, TLS identity and a unique match on both sides.
export const anchor=p=>configHash(Object.fromEntries(['type','server','port','network','tls','servername','sni','ws-opts','grpc-opts','http-opts','reality-opts'].filter(k=>p[k]!==undefined).map(k=>[k,p[k]])));
export function parseDocument(raw){
 if(!raw?.length||raw.length>5*1024*1024)bad('SUBSCRIPTION_EMPTY_OR_SIZE');
 let d;try{const p=yaml.parseDocument(raw.toString('utf8'),{prettyErrors:false,logLevel:'silent',uniqueKeys:true});if(p.errors.length||p.warnings.length)throw 0;d=p.toJS({maxAliasCount:50});}catch{bad('SUBSCRIPTION_FORMAT_UNSUPPORTED');}
 if(!d||typeof d!=='object'||Array.isArray(d)||(!Array.isArray(d.proxies)&&!Array.isArray(d.payload)&&!d['proxy-providers']))bad('SUBSCRIPTION_FORMAT_UNSUPPORTED');
 return d;
}
export async function resolveDocument(raw,fetch,{depth=0,seen=new Set(),budget={bytes:raw.length,providers:0}}={}){
 if(depth>3)bad('PROVIDER_DEPTH');const doc=parseDocument(raw),rows=[...(doc.proxies??doc.payload??[])];
 for(const p of Object.values(doc['proxy-providers']??{})){
  if(++budget.providers>32)bad('PROVIDER_LIMIT');let values;
  if(p.type==='inline'&&Array.isArray(p.payload))values=p.payload;
  else if(p.type==='http'){
   const u=checkedURL(p.url);if(seen.has(u.href))bad('PROVIDER_CYCLE');
   const b=await fetch(u);budget.bytes+=b.length;if(budget.bytes>10*1024*1024)bad('PROVIDER_SIZE');
   values=(await resolveDocument(b,fetch,{depth:depth+1,seen:new Set([...seen,u.href]),budget})).proxies;
  }else bad('PROVIDER_TYPE_UNSUPPORTED');
  let include,exclude;try{include=p.filter?new RegExp(p.filter):null;exclude=p['exclude-filter']?new RegExp(p['exclude-filter']):null;}catch{bad('PROVIDER_FILTER_INVALID');}
  if(p['dialer-proxy'])bad('PROVIDER_CHAIN_UNSUPPORTED');
  for(const v of values){if(include&&!include.test(v.name)||exclude?.test(v.name)||(p['exclude-type']??'').split('|').includes(v.type))continue;
   const override={...(p.override??{})};const prefix=override['additional-prefix']??'',suffix=override['additional-suffix']??'';delete override['additional-prefix'];delete override['additional-suffix'];
   rows.push({...v,...override,name:prefix+v.name+suffix});
  }
 }
 const names=new Set(),proxies=[];
 for(const p of rows){
  if(!p||!TYPES.has(p.type))bad('NODE_TYPE_UNSUPPORTED');
  if(typeof p.name!=='string'||!p.name||typeof p.server!=='string'||!p.server||!Number.isInteger(Number(p.port))||Number(p.port)<1||Number(p.port)>65535)bad('NODE_SHAPE_INVALID');
  // Only actual direct nodes supply the ordinary pool and chain fronts.
  if(p['dialer-proxy']||/剩余|到期|流量|重置|套餐|traffic|expire/i.test(p.name)
    ||config.filters.ignoredNodeNameFragments.some(name=>p.name.toLowerCase().includes(name.toLowerCase())))continue;
  const n={...p,name:safeName(p.name),port:Number(p.port)};
  if(names.has(n.name))bad('NODE_NAME_COLLISION');names.add(n.name);proxies.push(n);
 }
 if(!proxies.length||proxies.length>10000)bad('SUBSCRIPTION_NO_DIRECT_NODES');
 return {...isolatedConfig({...doc,proxies,'proxy-groups':[],'proxy-providers':{}}),proxies};
}
// Resolve a whole revision before updating any identities. An early changed
// credential must never consume a key belonging to a later exact match.
function uniqueIndex(rows,key){
 const index=new Map();
 for(const row of rows){const k=key(row);index.set(k,index.has(k)?null:row);}
 return index;
}
function matchIdentities(active,retired,incoming){
 const used=new Set();
 function assign(old,rows,key,allowed=()=>true){
  const byKey=uniqueIndex(old,key);
  for(const [k,row] of uniqueIndex(rows,key)){
   const match=byKey.get(k);
   if(!row||row.match||!match||used.has(match.node.key)||!allowed(match,row))continue;
   row.match=match;used.add(match.node.key);
  }
 }
 const namedSignature=r=>r.sig+':'+r.nameHash;
 assign(active,incoming,namedSignature);
 assign(retired,incoming,namedSignature);
 // A rename is safe only when there is one unmatched instance on each side.
 const known=[...active,...retired];
 assign(known.filter(r=>!used.has(r.node.key)),incoming.filter(r=>!r.match),r=>r.sig);
 // Never recover a removed node from an endpoint or name alone. For active
 // credential rotations require uniqueness across the complete revision.
 // An unresolved exact tie must not be broken by a weaker anchor match.
 const oldSigs=new Set(known.filter(r=>!used.has(r.node.key)).map(r=>r.sig));
 const newSigs=new Set(incoming.filter(r=>!r.match).map(r=>r.sig));
 const unambiguous=(old,row)=>!oldSigs.has(row.sig)&&!newSigs.has(old.sig);
 assign(active,incoming,r=>r.anchor+':'+r.nameHash,unambiguous);
 assign(active,incoming,r=>r.anchor,unambiguous);
 return used;
}
const retentionMs=30*86400000,retiredLimit=10000;
const environmentHash=doc=>configHash([doc.dns,doc.hosts,doc.ipv6,doc['global-client-fingerprint']]);
function retire({node:n,sig,nameHash},doc,oldEnv,now){
 // Whitelist identity metadata. Never retain credentials, endpoint, display
 // name or the old profile here, including for migrated chain definitions.
 const {key,configVersion,environment=oldEnv,firstSeen,updatedAt,versionSince,observationVersions,
  chainKey,chainSourceId,chainVersion,chainObservationVersions,chainVersionSince}=n;
 return {at:now,sig,nameHash,chainSig:chainKey?signature(n.chainConfig??n.config):undefined,
  node:{key,configVersion,environment,firstSeen,updatedAt,versionSince,observationVersions,
   observationVersion:n.observationVersion??observationIdentity(n.config,doc),
   chainKey,chainSourceId,chainVersion,chainObservationVersions,chainVersionSince,
   chainObservationVersion:chainKey?n.chainObservationVersion??observationIdentity(n.chainConfig??n.config):undefined}};
}
export function reconcile(source,doc,now=Date.now()){
 const env=environmentHash(doc);
 // Only active nodes belonged to the last snapshot. A returning node must
 // use its own saved environment, never one from a revision it missed.
 const oldEnv=source.doc&&environmentHash(source.doc);
 const active=(source.nodes??[]).map(node=>({node,oldEnv,sig:signature(node.config),nameHash:configHash(node.name),anchor:anchor(node.config)}));
 const retired=(source.retiredIdentities??[]).filter(r=>r.at<=now&&now-r.at<retentionMs);
 const incoming=doc.proxies.map(p=>({p,sig:signature(p),nameHash:configHash(p.name),anchor:anchor(p)}));
 const used=matchIdentities(active,retired,incoming);
 let added=0,changed=0,renamed=0;
 const nodes=incoming.map(({p,sig,nameHash,match})=>{
  const prior=match?.node;
  const unchanged=prior&&match.sig===sig&&(prior.environment??match.oldEnv??env)===env;
  if(!prior||match.at!==undefined)added++;
  if(prior){if(!unchanged)changed++;if(match.nameHash!==nameHash)renamed++;}
  const observationVersion=observationIdentity(p,doc),priorObservation=prior?{...prior,observationVersion:prior.observationVersion??observationIdentity(prior.config,source.doc??doc)}:null;
  const version=unchanged?prior.configVersion:configHash([sig,env]);
  const continuity=inheritObservation(priorObservation,{configVersion:version,observationVersion});
  // Ordinary DNS/environment does not define a chain front's transport version.
  const chainSame=prior?.chainKey&&(match.chainSig??signature(prior.chainConfig??prior.config))===sig;
  const chainVersion=prior?.chainKey?(chainSame?prior.chainVersion:configHash([sig,'chain-node-v2'])):undefined;
  const chainObservationVersion=observationIdentity(p);
  const chainContinuity=prior?.chainKey?inheritObservation({configVersion:prior.chainVersion,observationVersion:prior.chainObservationVersion??observationIdentity(prior.chainConfig??prior.config),observationVersions:prior.chainObservationVersions},{configVersion:chainVersion,observationVersion:chainObservationVersion}):null;
  const chain=prior?.chainKey?{chainConfig:p,chainVersion,chainObservationVersion,chainObservationVersions:chainContinuity.observationVersions,chainVersionSince:chainSame?prior.chainVersionSince??now:now}:{};
  return {...prior,...chain,migrationOnly:false,key:prior?.key??randomUUID().replaceAll('-',''),sourceId:source.id,sourceName:source.name,name:p.name,type:p.type,region:region(p.name),provider:'',dialer:'',
   ...continuity,versionSince:unchanged?prior.versionSince??now:now,changeKind:prior?(priorObservation.observationVersion===observationVersion?(unchanged?'unchanged':'fingerprint'):'connection'):'added',environment:env,config:p,present:true,firstSeen:prior?.firstSeen??now,updatedAt:unchanged?prior.updatedAt:now};
 });
 const removed=active.filter(r=>!used.has(r.node.key));
 const retiredIdentities=[...removed.map(r=>retire(r,source.doc??doc,oldEnv,now)),...retired.filter(r=>!used.has(r.node.key))].slice(0,retiredLimit);
 return {nodes,retiredIdentities,stats:{added,removed:removed.length,changed,renamed,total:nodes.length}};
}
export function exportConfig(data){
 const fronts=Object.values(data.sources).filter(s=>s.kind==='front'&&s.enabled).flatMap(s=>s.nodes??[]),backs=Object.values(data.sources).filter(s=>s.kind==='back'&&s.enabled).flatMap(s=>s.nodes??[]);
 // Same ceiling as selectExport. Check before materializing the cross product.
 if(fronts.length*backs.length>250000)bad('SUBSCRIPTION_CANDIDATES_TOO_LARGE');
 const proxies=fronts.map(n=>({...n.config,name:'f-'+n.key})),groups=[];
 for(const b of backs){const names=[];for(const f of fronts){const name='l-'+f.key+'-'+b.key;proxies.push({...b.config,name,'dialer-proxy':'f-'+f.key});names.push(name);}if(names.length)groups.push({name:'Webshare '+b.key.slice(0,8),type:'select',proxies:names});}
 if(!proxies.length)return isolatedConfig({proxies:[],'proxy-groups':[]},'REJECT');
 return isolatedConfig({dns:data.chain?.dns,proxies,'proxy-groups':[{name:'链式节点',type:'select',proxies:groups.length?groups.map(g=>g.name):fronts.map(f=>'f-'+f.key)},...groups]},'链式节点');
}
