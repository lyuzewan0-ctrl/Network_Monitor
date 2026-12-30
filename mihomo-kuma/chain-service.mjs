import {MonitorRecovery} from './monitor-recovery.mjs';
import {normalizeMonitorPriority} from '../platform/windows/priority.mjs';
import {ProbeCoordinator} from './probe-coordinator.mjs';
import {readClientChoice} from './chain-preferences.mjs';
import {chainCapacity} from './pool-capacity.mjs';
import {chainPlan} from './chain-concurrency.mjs';
import {acquireServiceLock} from '../platform/lock.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {ROOT} from './local.mjs';
import {safeError} from './core.mjs';
import {ChainStore} from './chain-store.mjs';
import {UnifiedChainSources as ChainSources} from './unified-chain-sources.mjs';
import {ChainCampaign} from './chain-campaign.mjs';
import {ChainTransport} from './chain-transport.mjs';
import {ChainPool,runPool} from './chain-pool.mjs';
import {GeoDatabase} from './geo-database.mjs';
import {ChainRegions} from './chain-regions.mjs';
const log=v=>console.log(JSON.stringify({at:new Date().toISOString(),...v}));
// PM2 may start all services together on a fresh installation. Never create
// an empty chain campaign as a stand-in for an unavailable source library.
export async function initChainSources(sources,signal,{attempts=30,delay=2000}={}){
  for(let i=1;!signal.aborted;i++){
    try{return await sources.init();}
    catch(e){
      const pending=e.message==='LIBRARY_UNAVAILABLE'||(e.code==='ERR_SQLITE_ERROR'&&
        (e.errcode===14||/^no such table: (meta|records|events|record_versions)$/.test(e.message)));
      if(!pending||i>=attempts)throw e;
      if(i===1)log({event:'chain_waiting_for_subscriptions_or_history'});
      await sleep(delay,undefined,{signal}).catch(e=>{if(!signal.aborted)throw e;});
    }
  }
}
export async function main(){
  const lock = await acquireServiceLock('mihomo-chain', ROOT);
  normalizeMonitorPriority();
  const abort=new AbortController();for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>abort.abort());
  let store,transport,coordinator,heartbeat,watchdog,database;
  try{
    coordinator=new ProbeCoordinator('chain');
    store=new ChainStore();
    const recovery=new MonitorRecovery(store);
    await recovery.sync();
    store.start();heartbeat=setInterval(()=>{recovery.tick();if(recovery.pending==null)store.touch();},10000);
    const sources=await initChainSources(new ChainSources(ROOT),abort.signal,{attempts:process.argv.includes('--once')?1:30});
    if(!sources||abort.signal.aborted)return;
    const campaign=new ChainCampaign(store);campaign.init(sources.metadata());campaign.updateMetadata(sources.metadata());
    database=new GeoDatabase(ROOT,{log}).start();
    transport=new ChainTransport(sources,{readInterface:()=>recovery.route()});
    const progress=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>{log({event:'chain_watchdog',code:'NO_PROGRESS_55S'});process.exit(1);},55000);};
    const pool=new ChainPool({recovery,store,campaign,transport,coordinator,regions:new ChainRegions(store,{database}),onProgress:progress,beforeRecheckCommit:async()=>{
      // Membership/version changes while verification was in flight must be
      // reconciled before selecting a replacement. This is a read, not a probe.
      await sources.refresh();campaign.updateMetadata(sources.metadata());
    }});
    const previous=store.meta('chainRoundStart')??store.meta('chainRound');if(previous)await sleep(Math.max(0,Math.min(60000,previous.startedAt+campaign.state().settings.periodMs-Date.now())),undefined,{signal:abort.signal}).catch(()=>{});
    const rawRun=pool.runRound.bind(pool);pool.runRound=async()=>{
      await recovery.sync();
      try{await sources.refresh();const metadata=sources.metadata();metadata.clientChoice=await readClientChoice(campaign.state(),metadata.backs);campaign.updateMetadata(metadata);const s=campaign.state();s.sourceError=null;s.sourceRefreshedAt=sources.data.refreshedAt;campaign.save(s);}
      catch{const s=campaign.state();s.sourceError='SOURCE_REFRESH_UNAVAILABLE_USING_ENCRYPTED_SNAPSHOT';campaign.save(s);}
      progress();campaign.undoExclusions();try{return await rawRun();}finally{clearTimeout(watchdog);}
    };
    const state=campaign.state(),plan=chainPlan(state.settings,campaign.batch(),null,store.session,Date.now());
    log({event:'chain_started',phase:state.phase,capacity:state.settings.preferences?.enabled?state.settings.preferences.budget:chainCapacity(state),concurrency:plan.limit,adaptive:plan.adaptive});
    if(!abort.signal.aborted)await runPool(pool,{signal:abort.signal,once:process.argv.includes('--once'),onRound:r=>log({event:'chain_round',...r})});
  }finally{clearInterval(heartbeat);clearTimeout(watchdog);await database?.close();await transport?.close();if(store){store.stop();store.close();}coordinator?.close();lock.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{log({event:'chain_fatal',code:safeError(e)});process.exitCode=1;});
