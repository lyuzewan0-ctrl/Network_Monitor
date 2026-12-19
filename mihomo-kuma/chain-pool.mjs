import {chainCapacity} from './pool-capacity.mjs';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {classify,VALID_TYPES} from './stability-store.mjs';
import {safeError} from './core.mjs';

// One active job per front prevents avoidable collisions. Input order rotates
// each round so neither partners nor tail entries permanently get first turn.
export async function fairMapLimit(items,worker,{limit=3,offset=0,onActive=()=>{}}={}){
  if(limit<1||limit>3||items.length>45)throw Error('CHAIN_CAPACITY');
  const pending=items.map((v,i)=>({v,index:i}));if(pending.length)pending.push(...pending.splice(0,offset%pending.length));
  const active=new Set(),busyFronts=new Set(),results=new Array(items.length);let failure;
  while(pending.length||active.size){
    while(active.size<limit&&pending.length){
      const index=pending.findIndex(j=>!busyFronts.has(j.v.frontKey));if(index<0)break;
      const [{v,index:original}]=pending.splice(index,1);busyFronts.add(v.frontKey);
      let job;job=Promise.resolve().then(()=>worker(v)).then(result=>{results[original]=result;},e=>{failure??=e;}).finally(()=>{
        active.delete(job);busyFronts.delete(v.frontKey);onActive(active.size);
      });active.add(job);onActive(active.size);
    }
    if(active.size)await Promise.race(active);
  }
  if(failure)throw failure;return results;
}
export class ChainPool{
  constructor({store,campaign,transport,regions=null,clock=Date.now,onProgress=()=>{},beforeRecheckCommit=async()=>{}}){Object.assign(this,{store,campaign,transport,regions,clock,onProgress,beforeRecheckCommit});this.running=false;}
  latestExit(target){const row=this.store.db.prepare('SELECT body FROM chain_exits WHERE node_key=? AND version=? ORDER BY at DESC,rowid DESC LIMIT 1').get(target.key,target.configVersion);return row?JSON.parse(row.body):null;}
  async runRound(){
    if(this.running)throw Error('CHAIN_ROUND_OVERLAP');this.running=true;
    const started=this.clock(),wall=performance.now(),id=randomUUID(),s=this.campaign.state(),batch=this.campaign.batch(),growing=s.pending?.kind==='grow',purpose=growing?'sample_and_recheck':s.pending?'recheck':'sample';
    // Expansion keeps every admitted path sampling. One free slot is used for
    // a direct front recheck, never exceeding the existing 45-job budget.
    const targets=growing?[...batch.targets,...this.campaign.recheckTargets().slice(0,Math.max(0,chainCapacity(s)-batch.targets.length))]:purpose==='recheck'?this.campaign.recheckTargets():batch.targets;
    const previous=this.store.meta('chainRoundStart')??this.store.meta('chainRound');let peak=0,exitChecks=0,exitErrors=0,regionChecks=0,regionQueries=0,regionCacheHits=0,regionErrors=0,regionSupplement=false,results=[],error=null;
    this.store.meta('chainRoundStart',{id,batchId:batch.id,startedAt:started});
    try{
      // A disabled source can leave the pool empty. Retire any listeners
      // carrying its old paths and avoid reporting a previous engine as active.
      if(!targets.length)await this.transport.close?.();
      else{
        await this.transport.ensure(targets);this.onProgress();
        const pendingExits=[];
        results=await fairMapLimit(targets,async t=>{
          const taskPurpose=growing?(t.backKey?'sample':'recheck'):purpose;
          const detection=this.store.begin({...t,id:'isolated'},'chain-'+taskPurpose,id,this.clock());
          this.store.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)').run(detection,batch.id,taskPurpose);
          let result;
          try{result=await this.transport.sample(t);}catch(e){result={up:false,code:safeError(e),phase:'before',startedAt:this.clock(),detectedAt:this.clock(),completedAt:this.clock()};}
          let exit=this.latestExit(t);
          const due=taskPurpose==='recheck'||!exit||(exit&&!this.campaign.allowed(t,exit.at)&&this.campaign.allowed(t,this.clock()))||(t.backKey&&exit.at<(t.observationSince??batch.startedAt))||this.clock()-exit.at>=(exit.verified?s.settings.exitEveryMs:3600000);
          if(due){
            exitChecks++;const at=this.clock();
            try{const proof=await this.transport.verify(t);exit={key:t.key,version:t.configVersion,at,verified:true,...proof};}
            catch(e){exitErrors++;exit={key:t.key,version:t.configVersion,at,verified:false,code:e.safeCode??'EXIT_CHECK_UNAVAILABLE'};}
            pendingExits.push([randomUUID(),t.key,t.configVersion,at,JSON.stringify(exit)]);
          }
          // Only admitted combinations receive final-exit geography. Direct
          // front rechecks and forecast candidates never enter this branch.
          const currentPath=exit?.verified&&exit.at<=this.clock()&&this.clock()-exit.at<s.settings.exitEveryMs;
          if(this.regions&&taskPurpose==='sample'&&t.backKey&&currentPath&&this.regions.needsLookup(t,exit)&&(due||!regionSupplement)){
            if(!due)regionSupplement=true; // At most one legacy/retry supplement per natural round.
            this.onProgress();regionChecks++;
            const result=await this.regions.lookup(t,exit,(...args)=>this.transport.queryRegion(...args));
            regionQueries+=result.networkRequests;regionCacheHits+=Number(result.lookup.cacheHit);regionErrors+=Number(Boolean(result.lookup.error));
            exit={...exit,regionLookup:result.lookup};
            // Keep the original path timestamp, including on region retries.
            pendingExits.push([randomUUID(),t.key,t.configVersion,exit.at,JSON.stringify(exit)]);
          }
          // Exit-service/API errors remain separate from the probe's evidence.
          // They never manufacture connection failures or bandwidth samples.
          this.store.complete(detection,result);this.onProgress();
          return {...t,...result,kind:classify(result),exitVerified:exit?.verified===true&&this.clock()-exit.at<s.settings.exitEveryMs};
        },{offset:s.roundNumber,onActive:n=>{peak=Math.max(peak,n);}});
        await this.transport.confirmInterface?.();
        this.store.transaction(()=>{
          const insert=this.store.db.prepare('INSERT INTO chain_exits VALUES (?,?,?,?,?)');
          for(const row of pendingExits)insert.run(...row);
          this.store.confirm(id);
        });
      }
    }catch(e){error=safeError(e);results=[];this.store.abandon(id);}
    finally{
      const ended=this.clock(),valid=results.filter(r=>VALID_TYPES.has(r.kind)).length;
      const status={id,batchId:batch.id,purpose,kernel:this.transport.core?.kernel??null,coreVersion:this.transport.core?.version??null,probeInterface:error?null:this.transport.probeInterface?.name??null,startedAt:started,completedAt:ended,durationMs:Math.round(performance.now()-wall),
        actualIntervalMs:previous?started-previous.startedAt:null,periodMs:s.settings.periodMs,overrunMs:Math.max(0,ended-started-s.settings.periodMs),
        targets:targets.length,completed:results.length,valid,coverage:targets.length?valid/targets.length:null,timeouts:results.filter(r=>r.kind==='timeout').length,
        collectionErrors:results.length-valid,successes:results.filter(r=>r.kind==='success').length,peakConcurrency:peak,exitChecks,exitErrors,regionChecks,regionQueries,regionCacheHits,regionErrors,error};
      this.store.transaction(()=>{
        this.store.db.prepare('INSERT INTO chain_rounds VALUES (?,?,?,?,?)').run(id,batch.id,started,ended,JSON.stringify(status));this.store.meta('chainRound',status);
        const next=this.campaign.state();next.roundNumber++;this.campaign.save(next);this.store.touch(ended);
      });this.running=false;
    }
    if(!error){if(purpose==='recheck'||growing){await this.beforeRecheckCommit();this.campaign.finishRechecks(growing?results.filter(t=>!t.backKey):results);}else this.campaign.advance();}
    return this.store.meta('chainRound');
  }
}
export async function runPool(pool,{period=()=>pool.campaign.state().settings.periodMs,signal,once=false,wait=sleep,onRound=()=>{}}={}){
  // Only one awaited round exists. An overrun starts one next round; there is
  // no timer queue to replay missed calendar slots, and no wait on the old pool.
  do{
    const started=performance.now();const result=await pool.runRound();onRound(result);
    if(once||signal?.aborted)break;
    await wait(Math.max(0,period()-(performance.now()-started)),undefined,{signal}).catch(e=>{if(!signal?.aborted)throw e;});
  }while(!signal?.aborted);
}
