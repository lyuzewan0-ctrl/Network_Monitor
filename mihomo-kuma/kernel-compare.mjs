import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {platform} from '../platform/index.mjs';
import {readFile,appendFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {acquireServiceLock} from '../platform/lock.mjs';
import {ROOT} from './local.mjs';
import {digest,fail,probe} from './core.mjs';
import {StabilityStore,classify} from './stability-store.mjs';
import {ChainStore} from './chain-store.mjs';
import {ChainCampaign} from './chain-campaign.mjs';
import {activeRules,excludedAt} from './manual-exclusions.mjs';
import {libraryVault} from './subscription-manager.mjs';
import {ordinaryConfig} from './unified-catalog.mjs';
import {alias,buildChainConfig} from './chain-transport.mjs';
import {startInstance} from './geo-instance.mjs';
import {readProbeInterface,confirmProbeInterface} from './probe-interface.mjs';

const {metrics}=platform;
const engines=['mihomo','concord'];
const runtime=path.join(ROOT,'runtime');
const reports=path.join(runtime,'kernel-comparison');
const interval=300000;

// Use the same input snapshot for both processes. No production scheduler,
// writes, status updates, exit credentials or subscription refreshes.
async function snapshot(){
  const data=await libraryVault(ROOT).read();
  if(!data.sources)throw fail('LIBRARY_UNAVAILABLE');
  const now=Date.now(),status=JSON.parse(await readFile(path.join(runtime,'status.json'),'utf8'));
  const ordinary=new StabilityStore(undefined,{readOnly:true});
  let rules;
  try{rules=activeRules(ordinary);}finally{ordinary.close();}
  const selected=new Map((status.selected??[]).map(n=>[n.key,n.configVersion]));
  const sources=Object.values(data.sources).filter(s=>s.enabled);
  const fronts=sources.filter(s=>s.kind==='front'),backs=sources.filter(s=>s.kind==='back').flatMap(s=>s.nodes);
  const groups=fronts.map(s=>{
    const nodes=s.nodes.filter(n=>!n.migrationOnly);
    const names=nodes.filter(n=>selected.has(n.key)&&selected.get(n.key)===n.configVersion&&!excludedAt(rules,n,now)).map(n=>'n-'+n.key);
    return {kind:'ordinary',config:ordinaryConfig(s,nodes),names};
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
    if(targets.length)groups.push({kind:'chain',chain,targets,names:targets.map(alias)});
    const last=store.meta('chainRound');
    if(!last||last.error||last.batchId!==batch?.id||last.purpose==='recheck'||!(now-last.completedAt<180000))
      for(const g of groups)if(g.kind==='chain')g.names=[];
  }finally{store.close();}
  if(status.service!=='up'||!(now-Date.parse(status.completedAt)<180000))for(const g of groups)if(g.kind==='ordinary')g.names=[];
  return groups;
}

export function pickGroups(groups,round){
  return ['ordinary','chain'].flatMap(kind=>{
    const pool=groups.filter(g=>g.kind===kind&&g.names.length);
    if(!pool.length)return [];
    const g=pool[round%pool.length];
    return [{...g,name:g.names[Math.floor(round/pool.length)%g.names.length]}];
  });
}

export async function compareGroup(group,route,{start=startInstance,measure=metrics,confirm=confirmProbeInterface,sample=probe}={}){
  const cores=[],row={kind:group.kind};
  try{
    for(const kernel of engines){
      // Never share listener ports across engines. Only aliases and routes match.
      const config=group.chain?(await buildChainConfig(group.targets,group.chain)).config:group.config;
      const core=await start(config,{kernel,interfaceName:route.name});
      cores.push(core);
      const live=(await core.get('/proxies')).proxies;
      const count=config.proxies.filter(n=>live[n.name]?.id).length;
      row[kernel]={version:core.version,count};
      if(count!==config.proxies.length)throw fail('INVENTORY_MISMATCH');
    }
    if(group.name){
      await confirm(route);
      const attempts=await Promise.allSettled(cores.map(async core=>{
        const n=await core.get('/proxies/'+encodeURIComponent(group.name));
        if(n.name!==group.name||!n.id)throw fail('INVENTORY_MISMATCH');
        return sample(core.get,n);
      }));
      await confirm(route);
      for(const [i,result] of attempts.entries()){
        if(result.status==='rejected')throw result.reason;
        Object.assign(row[engines[i]],{outcome:classify(result.value),pingMs:result.value.ping??null});
      }
    }
    const memory=await measure(cores);
    for(const [i,k] of engines.entries())Object.assign(row[k],memory[i]);
    return row;
  }finally{await Promise.allSettled(cores.map(c=>c.close()));}
}

function safeCode(e){
  const code=e.safeCode??e.geoCode;
  return typeof code==='string'&&/^[A-Za-z_0-9]{1,60}$/.test(code)?code:'COMPARISON_FAILED';
}

export function summarize(rounds){
  const rows=rounds.flatMap(r=>r.rows);
  const report={rounds:rounds.length,failedRounds:rounds.filter(r=>r.error).length,emptyRounds:rounds.filter(r=>!r.rows.length&&!r.error).length};
  const avg=values=>values.length?Math.round(100*values.reduce((a,b)=>a+b,0)/values.length)/100:null;
  for(const kind of ['ordinary','chain']){
    const all=rows.filter(r=>r.kind===kind);
    const pairs=all.filter(r=>engines.every(k=>r[k]?.outcome&&r[k].outcome!=='collection_error'));
    const comparable=pairs.filter(r=>engines.every(k=>r[k].outcome==='success'));
    const resource=all.filter(r=>engines.every(k=>Number.isFinite(r[k]?.privateMiB)));
    const summary=report[kind]={runs:all.length,errors:all.filter(r=>r.error).length,validPairs:pairs.length,bothSuccessful:comparable.length,
      disagreements:pairs.filter(r=>r.mihomo.outcome!==r.concord.outcome).length,resourcePairs:resource.length};
    for(const k of engines)summary[k]={
      successes:pairs.filter(r=>r[k].outcome==='success').length,
      onlySuccessful:pairs.filter(r=>r[k].outcome==='success'&&r.mihomo.outcome!==r.concord.outcome).length,
      collectionErrors:all.filter(r=>r[k]?.outcome==='collection_error').length,
      meanPingMs:avg(comparable.map(r=>r[k].pingMs)),
      meanPrivateMiB:avg(resource.map(r=>r[k].privateMiB)),meanCpuMs:avg(resource.map(r=>r[k].cpuMs))
    };
  }
  return report;
}

async function main(args){
  const hours=args[0]==='--hours'?Number(args[1]):0,check=args[0]==='--check';
  if(!(args.length===1&&(check||args[0]==='--once'))&&
     !(args.length===2&&Number.isInteger(hours)&&hours>=1&&hours<=72))throw fail('USE_CHECK_ONCE_OR_HOURS_1_TO_72');
  const lock = await acquireServiceLock('nm-compare', ROOT, 'COMPARE_BUSY');
  const stop=new AbortController();
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>stop.abort());
  try{
    const started=Date.now(),end=started+hours*3600000,rounds=[];
    await mkdir(reports,{recursive:true});
    const file=path.join(reports,started+'.jsonl');
    const save=async state=>{
      const summary={started,end:hours?end:null,updated:Date.now(),pid:process.pid,mode:args[0],state,
        intervalMs:hours?interval:null,...summarize(rounds)};
      await writeFile(file+'.tmp',JSON.stringify(summary,null,2));
      await rename(file+'.tmp',file+'.summary.json');
    };
    if(hours)await save('running');
    do{
      const at=Date.now(),round={at,rows:[]};
      try{
        const route=await readProbeInterface(),groups=await snapshot();
        for(const g of check?groups:pickGroups(groups,rounds.length)){
          if(stop.signal.aborted)break;
          try{round.rows.push(await compareGroup(g,route));}
          catch(e){round.rows.push({kind:g.kind,error:safeCode(e)});}
        }
      }catch(e){round.error=safeCode(e);}
      rounds.push(round);
      await appendFile(file,JSON.stringify(round)+'\n');
      if(!hours){
        console.log(JSON.stringify(round));
        if(round.error||!round.rows.length||round.rows.some(r=>r.error||engines.some(k=>r[k]?.outcome==='collection_error')))process.exitCode=1;
        break;
      }
      await save('running');
      await sleep(Math.max(0,Math.min(at+interval,end)-Date.now()),undefined,{signal:stop.signal}).catch(()=>{});
    }while(!stop.signal.aborted&&Date.now()<end);
    await save(stop.signal.aborted?'stopped':'finished');
  }finally{lock.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main(process.argv.slice(2)).catch(e=>{console.error(safeCode(e));process.exitCode=1;});
}
