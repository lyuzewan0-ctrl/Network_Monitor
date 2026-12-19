import {verifiedCore} from './kernel-policy.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'yaml';
import {isIP} from 'node:net';
import {digest} from './core.mjs';
import {connections,currentProfile} from './local.mjs';
import {geoError} from './geo-errors.mjs';
const supported=new Set(['ss','ssr','vmess','vless','trojan','http','socks5','mieru']);
export function mergeProviderInventory(live,providers){
  const merged={proxies:{...live.proxies}};
  for(const provider of Object.values(providers))for(const p of provider.proxies??[]){
    if(!p['provider-name'])continue;const previous=merged.proxies[p.name];
    if(previous&&previous.id!==p.id)throw geoError('provider_unverified');merged.proxies[p.name]=p;
  }return merged;
}
function checkProxy(p){
  if(!p||!supported.has(p.type)||!p.server||p.plugin||p['smux']?.enabled||p['skip-cert-verify']===true||p.type==='mieru'&&p.transport!=='TCP'||p['ip-version']==='ipv6'||p['interface-name']||p['routing-mark']||
    ['certificate','private-key','ca','ca-str','certificate-path','private-key-path'].some(k=>p[k]))throw geoError('protocol_unsupported');
  if(isIP(p.server)&&/^(198\.(18|19)\.|127\.|0\.)/.test(p.server))throw geoError('config_unverified');
}
export function isolatedDNS(dns){
  if(!dns?.enable||!Array.isArray(dns.nameserver)||!dns.nameserver.length||!Array.isArray(dns['default-nameserver'])||
    dns['nameserver-policy']||dns['proxy-server-nameserver-policy']||dns.fallback?.length||dns['direct-nameserver']?.length)throw geoError('dns_unsupported');
  for(const v of [...dns.nameserver,...dns['default-nameserver'],...(dns['proxy-server-nameserver']??[])]){
    if(typeof v!=='string'||/[#\r\n]/.test(v)||/^(system|dhcp|rcode)/.test(v))throw geoError('dns_unsupported');
    if(isIP(v)&&(/^(127\.|0\.|198\.(18|19)\.)/.test(v)||['::','::1'].includes(v)))throw geoError('dns_unsupported');
    if(!isIP(v)){let u;try{u=new URL(v);}catch{throw geoError('dns_unsupported');}if(!['https:','tls:','udp:','tcp:'].includes(u.protocol)||u.username||u.password||['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw geoError('dns_unsupported');}
  }
  return {enable:true,listen:'',ipv6:Boolean(dns.ipv6),'enhanced-mode':'redir-host','respect-rules':false,
    'use-hosts':dns['use-hosts']??true,'use-system-hosts':false,nameserver:dns.nameserver,
    'default-nameserver':dns['default-nameserver'],'proxy-server-nameserver':dns['proxy-server-nameserver']??dns.nameserver};
}
// Keep provider decoding/renaming/override semantics inside the pinned Mihomo
// version. Inline payload replaces its network vehicle; never refresh a subscription.
export function buildConfig(doc,node,live,providers){
  const output=[],groups=[],usedProviders={},seen=new Set(),visiting=new Set(),refs={};
  function visit(name){
    if(visiting.has(name))throw geoError('chain_unsupported');if(seen.has(name))return;
    const runtime=live.proxies[name];if(!runtime)throw geoError('chain_unsupported');visiting.add(name);
    const group=(doc['proxy-groups']??[]).find(p=>p.name===name);
    if(group){
      if(group.type!=='select'||runtime.type!=='Selector'||!runtime.now||['DIRECT','REJECT','PASS','COMPATIBLE'].includes(runtime.now))throw geoError('chain_unsupported');
      visit(runtime.now);groups.push({name,type:'select',proxies:[refs[runtime.now]??runtime.now]});
    }else if(runtime['provider-name']){
      const key=runtime['provider-name'],p=providers[key];if(!p)throw geoError('provider_unverified');
      for(const proxy of p.payload)checkProxy(proxy);
      if(p.override?.['interface-name']||p.override?.['routing-mark']||p.override?.['skip-cert-verify']===true||p.override?.['override-expr']?.length)throw geoError('provider_unverified');
      usedProviders[key]={type:'inline',payload:p.payload,filter:p.filter,'exclude-filter':p['exclude-filter'],'exclude-type':p['exclude-type'],
        'dialer-proxy':p['dialer-proxy'],override:p.override,'health-check':{enable:false},interval:0};
      // Overrides are applied natively by Mihomo; runtime tells us the final dialer.
      if(runtime['dialer-proxy'])visit(runtime['dialer-proxy']);
      const alias='__geo_target_'+digest(name);if(live.proxies[alias])throw geoError('config_unverified');refs[name]=alias;
      groups.push({name:alias,type:'select',use:[key],filter:'^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$',url:'',interval:0,lazy:true});
    }else{
      const matches=(doc.proxies??[]).filter(p=>p.name===name);if(matches.length!==1)throw geoError('config_unverified');
      const p=matches[0];checkProxy(p);
      if((p['dialer-proxy']??'')!==(runtime['dialer-proxy']??''))throw geoError('config_unverified');
      if(p['dialer-proxy'])visit(p['dialer-proxy']);const copy=structuredClone(p);
      if(copy['dialer-proxy']&&refs[copy['dialer-proxy']])throw geoError('chain_unsupported');output.push(copy);
    }
    visiting.delete(name);seen.add(name);
  }
  visit(node.name);
  const config={mode:'rule','log-level':'warning','allow-lan':false,'bind-address':'127.0.0.1',ipv6:Boolean(doc.ipv6),
    tun:{enable:false},sniffer:{enable:false},dns:isolatedDNS(doc.dns),hosts:doc.hosts??{},
    'geo-auto-update':false,'geodata-mode':false,'unified-delay':false,'tcp-concurrent':false,'find-process-mode':'off',
    'global-client-fingerprint':doc['global-client-fingerprint']??'chrome','keep-alive-interval':0,
    profile:{'store-selected':false,'store-fake-ip':false},'proxy-groups':groups,proxies:output,'proxy-providers':usedProviders,rules:['MATCH,'+(refs[node.name]??node.name)]};
  return {config,dependencies:[...seen].map(name=>({name,id:live.proxies[name].id,now:live.proxies[name].now,isolatedNow:refs[live.proxies[name].now]??live.proxies[name].now,
    type:live.proxies[name].type,provider:live.proxies[name]['provider-name']??'',dialer:live.proxies[name]['dialer-proxy']??''}))};
}
function parse(bytes){try{const d=yaml.parseDocument(bytes.toString('utf8'),{prettyErrors:false,logLevel:'silent'});if(d.errors.length||d.warnings.length)throw 0;return d.toJS({maxAliasCount:100});}catch{throw geoError('config_unverified');}}
export async function loadSource(node,profile,{connect=connections,profileOf=currentProfile}={}){
  const {get,binding}=await connect(),root=path.resolve(binding.app_data_directory),files=new Map();
  async function read(file){const real=await fs.realpath(file);if(!real.toLowerCase().startsWith(root.toLowerCase()+path.sep))throw geoError('provider_unverified');
    const bytes=await fs.readFile(real);files.set(real,digest(bytes.toString('base64')));return parse(bytes);}
  const checkMain=async()=>{
    try{
    const v=await get('/version');if(!verifiedCore(v))throw geoError('core_version');
    const c=await get('/configs');if(typeof c.tun?.enable!=='boolean')throw geoError('config_unverified');if(c.tun.enable)throw geoError('tun_interference');
    if(c['interface-name'])throw geoError('config_unverified');
    if(await profileOf(binding)!==profile)throw geoError('config_changed');
    }catch(e){throw e.geoCode?e:geoError('config_unverified');}
  };
  await checkMain();
  const doc=await read(path.join(root,'clash-verge.yaml')),liveProviders=(await get('/providers/proxies')).providers??{};
  const live=mergeProviderInventory(await get('/proxies'),liveProviders),providers={};
  if(live.proxies[node.name]?.id!==node.id)throw geoError('config_changed');
  for(const [key,p] of Object.entries(doc['proxy-providers']??{})){
    // Load only providers actually referenced by the target/dependency closure
    // below; cache getters allow an unused, incompatible provider to coexist.
    providers[key]=null;
  }
  const needed=new Set(),visiting=new Set();
  function dependency(name){if(visiting.has(name))throw geoError('chain_unsupported');const p=live.proxies[name];if(!p)throw geoError('chain_unsupported');visiting.add(name);
    if(p['provider-name'])needed.add(p['provider-name']);if(p.type==='Selector')dependency(p.now);if(p['dialer-proxy'])dependency(p['dialer-proxy']);visiting.delete(name);}
  dependency(node.name);
  for(const key of needed){
    const p=doc['proxy-providers']?.[key],runtime=liveProviders[key];if(!p||!runtime||p['age-secret-key'])throw geoError('provider_unverified');
    let payload;
    if(p.type==='inline')payload=p.payload;
    else if(['file','http'].includes(p.type)&&p.path){
      const file=path.resolve(root,p.path);let info;try{info=await fs.stat(file);}catch{throw geoError('provider_unverified');}
      const updated=Date.parse(runtime.updatedAt);
      if(!Number.isFinite(updated)||info.mtimeMs>updated+1500)throw geoError('provider_unverified');
      payload=(await read(file)).proxies;
    }else throw geoError('provider_unverified');
    if(!Array.isArray(payload)||!payload.length)throw geoError('provider_unverified');providers[key]={...p,payload};
  }
  const built=buildConfig(doc,node,live,providers);
  const guard=async()=>{
    try{
    await checkMain();for(const [file,hash] of files){if(digest((await fs.readFile(file)).toString('base64'))!==hash)throw geoError('config_changed');}
    const latest=mergeProviderInventory(await get('/proxies'),(await get('/providers/proxies')).providers??{});
    for(const d of built.dependencies){const n=latest.proxies[d.name];if(!n||n.id!==d.id||n.now!==d.now)throw geoError('config_changed');}
    }catch(e){throw e.geoCode?e:geoError('config_unverified');}
  };
  await guard();return {...built,guard,sourceDigest:digest([...files.values()])};
}
