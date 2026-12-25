import net from 'node:net';
import {MAX_CHAIN_TARGETS} from './pool-capacity.mjs';
import {randomBytes} from 'node:crypto';
import {startInstance} from './geo-instance.mjs';
import {isolatedConfig,configHash} from './source-catalog.mjs';
import {readProbeKernel} from './probe-choice.mjs';
import {PROBE_KERNEL} from './kernel-policy.mjs';
import {createRoutedJSON} from './geo-transport.mjs';
import {probe,fail} from './core.mjs';
import {confirmProbeInterface} from './probe-interface.mjs';

async function freePort(){const server=net.createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
export const alias=t=>t.backKey?'l-'+t.key:'f-'+t.frontKey;
export async function buildChainConfig(targets,sources,{allocate=freePort}={}){
  if(targets.length>MAX_CHAIN_TARGETS||new Set(targets.map(t=>t.key)).size!==targets.length)throw fail('CHAIN_CAPACITY');
  const fronts=new Map(),links=[],listeners=[],available=new Set(),ports=new Set();
  const password=randomBytes(32).toString('hex');
  for(const t of targets){
    const front=sources.front(t.frontKey),back=t.backKey?sources.back(t.backKey):null;
    if(!front||(t.backKey&&!back))continue;
    fronts.set(front.key,{...front.config,name:'f-'+front.key});
    if(back)links.push({...back.config,name:alias(t),'dialer-proxy':'f-'+front.key});
    let port=await allocate(),tries=0;
    while(ports.has(port)){
      if(++tries>32)throw fail('CHAIN_PORT_UNAVAILABLE');
      port=await allocate();
    }
    ports.add(port);
    listeners.push({name:'exit-'+t.key,type:'mixed',listen:'127.0.0.1',port,proxy:alias(t),users:[{username:'chain',password}]});available.add(t.key);
  }
  const config=isolatedConfig({dns:sources.data.dns,proxies:[...fronts.values(),...links],'proxy-groups':[]});
  config.listeners=listeners;config.rules=[...listeners.map(l=>'IN-NAME,'+l.name+','+l.proxy),'MATCH,REJECT'];
  return {config,available,ports:new Map(listeners.map(l=>[l.name.slice(5),l.port])),authorization:'Basic '+Buffer.from('chain:'+password).toString('base64')};
}
export class ChainTransport{
  blockSize=256;
  constructor(sources,{start=startInstance,routed=createRoutedJSON,readInterface}={}){Object.assign(this,{sources,start,routed,readInterface});this.core=null;this.signature=null;}
  async confirmInterface(){if(this.readInterface)await confirmProbeInterface(this.probeInterface,this.readInterface);}
  async ensure(targets){
    const kernel=this.sources.root?await readProbeKernel(this.sources.root):PROBE_KERNEL;
    this.probeInterface=await this.readInterface?.();
    const members=targets.map(t=>[t.key,t.configVersion,Boolean(this.sources.front(t.frontKey)),!t.backKey||Boolean(this.sources.back(t.backKey))]);
    const dns=isolatedConfig({dns:this.sources.data.dns}).dns;
    const signature=configHash([kernel,this.probeInterface?.key,dns,members.sort(([a],[b])=>a.localeCompare(b))]);
    if(this.core&&this.signature===signature){try{await this.core.get('/version');return;}catch{await this.close();}}
    // Close before replacing: rechecks and chains use the same pool and never
    // leave a third sustained sampler or old kernel behind.
    await this.close();const prepared=await buildChainConfig(targets,this.sources);
    if(!prepared.available.size)throw fail('CHAIN_DEFINITIONS_MISSING');
    const core=await this.start(prepared.config,{kernel,persistent:true,interfaceName:this.probeInterface?.name});
    try{
      const live=(await core.get('/proxies')).proxies;
      for(const t of targets.filter(t=>prepared.available.has(t.key)))if(!live[alias(t)]?.id||!live['f-'+t.frontKey]?.id)throw fail('CHAIN_TOPOLOGY_INVALID');
      Object.assign(this,{core,signature,prepared,live});
    }catch(e){await core.close();throw e;}
  }
  async sample(target){
    if(!this.prepared?.available.has(target.key))throw fail('CHAIN_DEFINITION_MISSING');
    return probe(this.core.get,{name:alias(target),id:this.live[alias(target)].id});
  }
  async verify(target){
    const name=alias(target),node={name,id:this.live[name].id};let evidence=null;
    const get=(route,timeout)=>route==='/configs'?Promise.resolve({'mixed-port':this.prepared.ports.get(target.key)}):this.core.get(route,timeout);
    const request=createRoutedJSON(get,{kernel:this.core.kernel,authorization:this.prepared.authorization,onEvidence:v=>{evidence=v;}});
    const result=await request(node,'https://api.ipify.org?format=json');
    if(!net.isIP(result.ip)||!evidence?.tls.authorized||evidence.chains[0]!==name)throw fail('CHAIN_EXIT_UNVERIFIED');
    return {ip:result.ip,provedAt:evidence.provedAt,chains:evidence.chains,expectedFront:'f-'+target.frontKey,expectedOutbound:name,coreVersion:evidence.coreVersion,tls:true};
  }
  async queryRegion(target,ip,token){
    if(!target.backKey||!net.isIP(ip)||!this.prepared?.available.has(target.key))throw fail('CHAIN_REGION_TARGET_INVALID');
    const name=alias(target),node={name,id:this.live[name].id};
    const get=(route,timeout)=>route==='/configs'?Promise.resolve({'mixed-port':this.prepared.ports.get(target.key)}):this.core.get(route,timeout);
    // createRoutedJSON proves TLS and this exact outbound before sending the
    // credential. Query the IP already proved by this combination, not a name.
    return this.routed(get,{kernel:this.core?.kernel,authorization:this.prepared.authorization})(node,
      'https://api.ipinfo.io/lite/'+encodeURIComponent(ip),{Authorization:'Bearer '+token});
  }
  async close(){await this.core?.close();this.core=null;this.signature=null;this.prepared=null;}
}
