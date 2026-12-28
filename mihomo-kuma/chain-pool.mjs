import {recordChainFailures} from './chain-early.mjs';
import {recordExploration} from './chain-exploration.mjs';
import {chainCapacity,MAX_CHAIN_TARGETS} from './pool-capacity.mjs';
import {chainPlan,finishChainPlan,MAX_CHAIN_CONCURRENCY,EXIT_BATCH} from './chain-concurrency.mjs';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {classify,VALID_TYPES} from './stability-store.mjs';
import {safeError} from './core.mjs';

// One active job per front prevents avoidable collisions. Input order rotates
// each round so neither partners nor tail entries permanently get first turn.
export async function fairMapLimit(items,worker,{limit=3,offset=0,onActive=()=>{},priority=new Set()}={}){
  if(!Number.isInteger(limit)||limit<1||limit>MAX_CHAIN_CONCURRENCY||items.length>MAX_CHAIN_TARGETS||new Set(items.map(t=>t.key??t)).size!==items.length)throw Error('CHAIN_CAPACITY');
  const pending=items.map((v,i)=>({v,index:i}));if(pending.length)pending.push(...pending.splice(0,offset%pending.length));
  const remaining=new Map(),load=new Map();
  for(const t of items)remaining.set(t.frontKey,(remaining.get(t.frontKey)??0)+1);
  // Start long verification jobs early. Prefer fronts with more work left,
  // then the least busy back. Rotation breaks ties without reordering results.
  function better(a,b){
    if(priority.has(a.key)!==priority.has(b.key))return priority.has(a.key);
    const delta=remaining.get(a.frontKey)-remaining.get(b.frontKey);
    return delta?delta>0:(load.get(a.backKey)??0)<(load.get(b.backKey)??0);
  }
  const active=new Set(),busyFronts=new Set(),results=new Array(items.length);let failure;
  while(pending.length||active.size){
    while(active.size<limit&&pending.length){
      let index=-1;
      for(let i=0;i<pending.length;i++){
        const t=pending[i].v;
        if(!busyFronts.has(t.frontKey)&&(index<0||better(t,pending[index].v)))index=i;
      }
      if(index<0)break;
      const [{v,index:original}]=pending.splice(index,1);busyFronts.add(v.frontKey);
      remaining.set(v.frontKey,remaining.get(v.frontKey)-1);
      load.set(v.backKey,(load.get(v.backKey)??0)+1);
      let job;job=Promise.resolve().then(()=>worker(v)).then(result=>{results[original]=result;},e=>{failure??=e;}).finally(()=>{
        load.set(v.backKey,load.get(v.backKey)-1);
        active.delete(job);busyFronts.delete(v.frontKey);onActive(active.size);
      });active.add(job);onActive(active.size);
    }
    if(active.size)await Promise.race(active);
  }
  if(failure)throw failure;return results;
}
export class ChainPool{
  constructor({recovery,store,campaign,transport,coordinator,regions=null,clock=Date.now,onProgress=()=>{},beforeRecheckCommit=async()=>{}}){Object.assign(this,{recovery,store,campaign,transport,coordinator,regions,clock,onProgress,beforeRecheckCommit});this.running=false;}
  latestExit(target){const row=this.store.db.prepare('SELECT body FROM chain_exits WHERE node_key=? AND version=? ORDER BY at DESC,rowid DESC LIMIT 1').get(target.key,target.configVersion);return row?JSON.parse(row.body):null;}
  exitPlan(targets,s,now,batchStart){
    const exits=new Map(),checks=new Set(),due=[],deferred=new Set();
    for(const t of targets){
      const exit=this.latestExit(t);exits.set(t.key,exit);
      // Direct admission checks must always prove the path before commit.
      if(!t.backKey){checks.add(t.key);continue;}
      const expires=exit?exit.at+(exit.verified?s.settings.exitEveryMs:3600000):0;
      const stale=!exit||exit.at<(t.observationSince??batchStart);
      if(stale||now>=expires||(!this.campaign.allowed(t,exit.at,now,s)&&this.campaign.allowed(t,now,now,s))){
        due.push({t,at:stale?0:expires});
      }
    }
    const chosen=new Set(),backs=new Set(),waiting=new Map();
    for(const {t} of due)waiting.set(t.frontKey,(waiting.get(t.frontKey)??0)+1);
    while(chosen.size<EXIT_BATCH){
      const next=due.filter(({t})=>!chosen.has(t.frontKey)).sort((a,b)=>
        a.at-b.at||waiting.get(b.t.frontKey)-waiting.get(a.t.frontKey)||
        Number(backs.has(a.t.backKey))-Number(backs.has(b.t.backKey)))[0];
      if(!next)break;
      checks.add(next.t.key);chosen.add(next.t.frontKey);backs.add(next.t.backKey);
    }
    for(const {t} of due)if(!checks.has(t.key))deferred.add(t.key);
    return {exits,checks,deferred};
  }
  async runRound(){
    if(this.running)throw Error('CHAIN_ROUND_OVERLAP');this.running=true;
    const started=this.clock(),wall=performance.now(),id=randomUUID(),s=this.campaign.state(),batch=this.campaign.batch(s.batchId),focused=s.pending?.kind==='focus',growing=focused||s.pending?.kind==='grow',purpose=growing?'sample_and_recheck':s.pending?'recheck':'sample';
    // Expansion keeps every admitted path sampling. One free slot is used for
    // a direct front recheck, never exceeding the effective matrix budget.
    const checksForFocus=focused?this.campaign.recheckTargets():[];
    const targets=focused?[...batch.targets.filter(t=>!checksForFocus.length||t.key!==s.pending.outgoing),...checksForFocus]:growing?[...batch.targets,...this.campaign.recheckTargets().slice(0,Math.max(0,chainCapacity(s)-batch.targets.length))]:purpose==='recheck'?this.campaign.recheckTargets():batch.targets;
    const last=this.store.meta('chainRound'),previous=this.store.meta('chainRoundStart')??last;
    let plan=chainPlan(s.settings,batch,last,this.store.session,started);
    let peak=0,exitChecks=0,exitDeferred=0,exitErrors=0,regionChecks=0,regionQueries=0,regionCacheHits=0,regionErrors=0,regionSupplement=false,results=[],error=null;
    this.store.meta('chainRoundStart',{id,batchId:batch.id,startedAt:started});
    try{
      // A disabled source can leave the pool empty. Retire any listeners
      // carrying its old paths and avoid reporting a previous engine as active.
      if(!targets.length)await this.transport.close?.();
      else{
        // Keep listener/port use bounded even when the roster spans thousands of paths.
        const block=this.transport.blockSize??targets.length;
        await this.transport.ensure(targets.slice(0,block));this.onProgress();
        if(last?.kernel!==(this.transport.core?.kernel??null)||last?.probeInterface!==(this.transport.probeInterface?.name??null))
          plan=chainPlan(s.settings,batch,null,this.store.session,started);
        const {exits,checks,deferred}=this.exitPlan(targets,s,this.clock(),batch.startedAt);
        const priority=new Set([...checks,...(this.recovery?.preferred(targets)??[])]);
        exitDeferred=deferred.size;
        // A repair may have no admitted fronts yet.
        plan.limit=Math.min(plan.tier,new Set(targets.map(t=>t.frontKey)).size);
        this.coordinator?.plan(plan,last,Math.round(performance.now()-wall));
        const entries=new Map(s.fronts.map(n=>[n.key,n.ordinaryKey??n.key]));
        const pendingExits=[];
        const sample=async t=>{
          const taskPurpose=growing?(t.backKey?'sample':'recheck'):purpose;
          const detection=this.store.begin({...t,id:'isolated'},'chain-'+taskPurpose,id,this.clock());
          this.store.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)').run(detection,batch.id,taskPurpose);
          let result;
          try{result=await this.transport.sample(t);}catch(e){result={up:false,code:safeError(e),phase:'before',startedAt:this.clock(),detectedAt:this.clock(),completedAt:this.clock()};}
          let exit=exits.get(t.key);
          const due=checks.has(t.key);
          if(due){
            exitChecks++;const at=this.clock();
            try{const proof=await this.transport.verify(t);exit={key:t.key,version:t.configVersion,at,verified:true,...proof};}
            catch(e){exitErrors++;exit={key:t.key,version:t.configVersion,at,verified:false,code:e.safeCode??'EXIT_CHECK_UNAVAILABLE'};}
            pendingExits.push([randomUUID(),t.key,t.configVersion,at,JSON.stringify(exit)]);
          }
          // Only admitted combinations receive final-exit geography. Direct
          // front rechecks and forecast candidates never enter this branch.
          const currentPath=!deferred.has(t.key)&&exit?.verified&&exit.at<=this.clock()&&this.clock()-exit.at<s.settings.exitEveryMs;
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
          return {...t,...result,kind:classify(result),exitVerified:Boolean(currentPath)};
        };
        const worker=t=>this.coordinator?this.coordinator.run(entries.get(t.frontKey)??t.frontKey,()=>sample(t)):sample(t);
        const route=this.transport.probeInterface?.key;
        for(let i=0;i<targets.length;i+=block){
          const chunk=targets.slice(i,i+block);
          if(i){
            await this.transport.ensure(chunk);
            if(this.transport.probeInterface?.key!==route)throw Error('PROBE_INTERFACE_CHANGED');
          }
          const rows=await fairMapLimit(chunk,worker,{limit:plan.limit,priority,offset:s.roundNumber,onActive:n=>{peak=Math.max(peak,n);}});
          results.push(...rows);
          await this.transport.confirmInterface?.();
        }
        this.recovery?.check();
        this.store.transaction(()=>{
          const insert=this.store.db.prepare('INSERT INTO chain_exits VALUES (?,?,?,?,?)');
          for(const row of pendingExits)insert.run(...row);
          this.store.confirm(id,[],purpose==='recheck'?undefined:started,this.clock());
        });
      }
    }catch(e){error=safeError(e);results=[];this.store.abandon(id);}
    finally{
      const ended=this.clock(),valid=results.filter(r=>VALID_TYPES.has(r.kind)).length;
      const status={id,batchId:batch.id,session:this.store.session,exitDeferred,purpose,kernel:this.transport.core?.kernel??null,coreVersion:this.transport.core?.version??null,probeInterface:error?null:this.transport.probeInterface?.name??null,startedAt:started,completedAt:ended,durationMs:Math.round(performance.now()-wall),
        actualIntervalMs:previous?started-previous.startedAt:null,periodMs:s.settings.periodMs,overrunMs:Math.max(0,ended-started-s.settings.periodMs),
        targets:targets.length,completed:results.length,valid,coverage:targets.length?valid/targets.length:null,timeouts:results.filter(r=>r.kind==='timeout').length,
        collectionErrors:results.length-valid,successes:results.filter(r=>r.kind==='success').length,peakConcurrency:peak,exitChecks,exitErrors,regionChecks,regionQueries,regionCacheHits,regionErrors,error};
      status.concurrency=finishChainPlan(plan,status,batch.fronts?.length??0);
      this.store.transaction(()=>{
        this.store.db.prepare('INSERT INTO chain_rounds VALUES (?,?,?,?,?)').run(id,batch.id,started,ended,JSON.stringify(status));this.store.meta('chainRound',status);
        const next=this.campaign.state();next.roundNumber++;
        if(error&&next.focus)delete next.focus.early;
        if(!error&&next.focus&&next.batchId===batch.id)this.campaign.withPolicySnapshot(c=>{
          recordChainFailures(c,next,batch,results,started);
          recordExploration(c,next,batch,results,started);
        });
        this.campaign.save(next);this.store.touch(ended);
      });this.running=false;
    }
    if(!error&&this.campaign.state().batchId===batch.id){if(purpose==='recheck'||growing){await this.beforeRecheckCommit();const pending=this.campaign.state().pending;
      if(focused||pending?.kind==='focus'){
        if(!focused||pending?.kind!=='focus'||pending.fromBatch!==batch.id||pending.backs[0]!==s.pending.backs[0]||
          pending.ruleRevision!==s.pending.ruleRevision||JSON.stringify(pending.quality)!==JSON.stringify(s.pending.quality)||pending.revision!==s.pending.revision||pending.outgoing!==s.pending.outgoing||pending.exclusionRevision!==s.pending.exclusionRevision)return this.store.meta('chainRound');
      }
      this.campaign.finishRechecks(growing?results.filter(t=>!t.backKey):results);}else this.campaign.advance();}
    return this.store.meta('chainRound');
  }
}
export async function runPool(pool,{period=()=>pool.campaign.state().settings.periodMs,signal,once=false,wait=sleep,onRound=()=>{}}={}){
  // Only one awaited round exists. An overrun starts one next round; there is
  // no timer queue to replay missed calendar slots, and no wait on the old pool.
  do{
    const started=performance.now();const result=await pool.runRound();onRound(result);
    if(once||signal?.aborted)break;
    await wait(Math.max(result?.concurrency?.load?.restMs??0,period()-(performance.now()-started)),undefined,{signal}).catch(e=>{if(!signal?.aborted)throw e;});
  }while(!signal?.aborted);
}
