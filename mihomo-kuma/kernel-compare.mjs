import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {platform} from '../platform/index.mjs';
import {mkdir,writeFile} from 'node:fs/promises';
import {acquireServiceLock} from '../platform/lock.mjs';
import {ROOT} from './local.mjs';
import {digest,fail} from './core.mjs';
import {StabilityStore} from './stability-store.mjs';
import {ChainStore} from './chain-store.mjs';
import {ChainCampaign} from './chain-campaign.mjs';
import {activeRules,excludedAt} from './manual-exclusions.mjs';
import {libraryVault} from './subscription-manager.mjs';
import {ordinaryConfig} from './unified-catalog.mjs';
import {buildChainConfig} from './chain-transport.mjs';
import {startInstance} from './geo-instance.mjs';
import {readProbeInterface} from './probe-interface.mjs';

const {metrics}=platform;
const engines=['mihomo','concord'];
const runtime=path.join(ROOT,'runtime');
const reports=path.join(runtime,'kernel-comparison');

// Offline inventory check only. No delay requests, subscription refreshes or scheduler.
async function snapshot(){
  const data=await libraryVault(ROOT).read();
  if(!data.sources)throw fail('LIBRARY_UNAVAILABLE');
  const now=Date.now();
  const ordinary=new StabilityStore(undefined,{readOnly:true});
  let rules;
  try{rules=activeRules(ordinary);}finally{ordinary.close();}
  const sources=Object.values(data.sources).filter(s=>s.enabled);
  const fronts=sources.filter(s=>s.kind==='front'),backs=sources.filter(s=>s.kind==='back').flatMap(s=>s.nodes);
  const groups=fronts.map(s=>{
    const nodes=s.nodes.filter(n=>!n.migrationOnly);
    return {kind:'ordinary',config:ordinaryConfig(s,nodes)};
  }).filter(g=>g.config.proxies.length);
  const all=fronts.flatMap(s=>s.nodes).map(n=>({...n,key:n.chainKey??n.key,config:n.chainConfig??n.config,configVersion:n.chainVersion??n.configVersion}));
  const chain={data:{dns:data.chain?.dns},front:k=>all.find(n=>n.key===k),back:k=>backs.find(n=>n.key===k)};
  const store=new ChainStore(undefined,{readOnly:true});
  try{
    const campaign=new ChainCampaign(store),state=campaign.state(),batch=state&&campaign.batch(state.batchId);
    const targets=(batch?.targets??[]).filter(t=>{
      const f=chain.front(t.frontKey),b=chain.back(t.backKey);
      return t.backKey&&f&&b&&digest([f.configVersion,b.configVersion])===t.configVersion&&!excludedAt(rules,campaign.policyNode(t,state),now);
    });
    if(targets.length)groups.push({kind:'chain',chain,targets});
  }finally{store.close();}
  return groups;
}

export async function checkGroup(group,route,{start=startInstance,measure=metrics}={}){
  const row={kind:group.kind};
  for(const kernel of engines){
    const config=group.chain?(await buildChainConfig(group.targets,group.chain)).config:group.config;
    const core=await start(config,{kernel,interfaceName:route.name});
    try{
      const live=(await core.get('/proxies')).proxies;
      const count=config.proxies.filter(n=>live[n.name]?.id).length;
      if(count!==config.proxies.length)throw fail('INVENTORY_MISMATCH');
      const [usage]=await measure([core]);
      row[kernel]={version:core.version,count,...usage};
    }finally{await core.close();}
  }
  return row;
}

function safeCode(e){
  const code=e.safeCode??e.geoCode;
  return typeof code==='string'&&/^[A-Za-z_0-9]{1,60}$/.test(code)?code:'COMPARISON_FAILED';
}

export async function main(args){
  if(args.length!==1||args[0]!=='--check')throw fail('USE_CHECK_ONLY');
  const lock=await acquireServiceLock('nm-compare',ROOT,'COMPARE_BUSY');
  try{
    const route=await readProbeInterface(),groups=await snapshot();
    const round={at:Date.now(),rows:[]};
    for(const group of groups){
      try{round.rows.push(await checkGroup(group,route));}
      catch(e){round.rows.push({kind:group.kind,error:safeCode(e)});}
    }
    await mkdir(reports,{recursive:true});
    await writeFile(path.join(reports,round.at+'.jsonl'),JSON.stringify(round)+'\n',{flag:'wx'});
    console.log(JSON.stringify(round));
    if(!round.rows.length||round.rows.some(r=>r.error))process.exitCode=1;
  }finally{lock.close();}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main(process.argv.slice(2)).catch(e=>{console.error(safeCode(e));process.exitCode=1;});
}
