import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {platform} from '../platform/index.mjs';
import path from 'node:path';
import {digest,fail} from './core.mjs';

const run=promisify(execFile);

export function concordConfig(config){
  const {'global-client-fingerprint':fingerprint,...rest}=config;
  const proxies=config.proxies?.map(p=>fingerprint && !p['client-fingerprint'] &&
    (p.tls || p.type==='trojan' || p.type==='anytls') ? {...p,'client-fingerprint':fingerprint} : p);
  return {...rest,proxies};
}

export function checkWarnings(text){
  let warnings;
  try{const result=JSON.parse(text);if(!result.error)warnings=result.warnings;}catch{/* Never propagate core output. */}
  // Concord +3 reports invalid Smart factors as informational and exits 0.
  // A skipped dialer or priority would silently change the reviewed route.
  if(!Array.isArray(warnings)||warnings.some(w=>w?.level!=='info'||
      ['policy-priority','dialer-proxy'].some(k=>w.key===k||w.path===k||String(w.path).endsWith('.'+k))))
    throw fail('CONCORD_CONFIG_WARNING');
}

export async function prepareConcord(binary,home,config,env){
  return prepareConcordBytes(binary,home,Buffer.from(JSON.stringify(concordConfig(config))),env);
}

// Export validation must check the actual published YAML, including adaptations.
export async function prepareConcordBytes(binary,home,raw,env,timeout=6000){
  let release;
  try{
    release=await platform.holdConcordProfile(home,raw,env,timeout);
    const {stdout}=await run(binary,['-t','-c',path.join(home,'config.yaml')],
      {cwd:home,env,windowsHide:true,timeout,maxBuffer:4*1024*1024});
    checkWarnings(stdout);
    return release;
  }catch(e){
    await release?.().catch(()=>{});
    // execFile failures include raw CLI diagnostics. Keep only finite codes.
    throw fail(e.safeCode==='CONCORD_CONFIG_WARNING'?'CONCORD_CONFIG_WARNING':'CONCORD_PROFILE_FAILED');
  }
}

// This release exposes empty IDs. Scope aliases to this authenticated
// instance and its immutable topology, including provider and upstream.
export function concordResponse(route,value,instance){
  function identify(p){
    if(p?.id===''&&typeof p.name==='string'&&typeof p.type==='string'){
      p.id=digest([instance,p.name,p.type,p['provider-name'],p['dialer-proxy'],p.interface]);
    }
  }
  if(route==='/proxies')Object.values(value.proxies??{}).forEach(identify);
  else if(route==='/providers/proxies'){
    for(const provider of Object.values(value.providers??{}))provider.proxies?.forEach(identify);
  }else if(/^\/proxies\/[^/?]+$/.test(route))identify(value);
  return value;
}

export function checkConcordInventory(config,live){
  for(const p of config.proxies??[]){
    const proxy=live?.proxies?.[p.name];
    // Concord v0.1.0 always leaves the REST dialer field empty. Require the
    // dependency to exist, and verify the actual route separately at CONNECT.
    const upstream=p['dialer-proxy'];
    if(!proxy?.id||proxy.name!==p.name||(upstream&&!live.proxies[upstream]?.id)||
       (proxy['dialer-proxy']&&proxy['dialer-proxy']!==upstream))
      throw fail('CONCORD_INVENTORY_MISMATCH');
  }
}
