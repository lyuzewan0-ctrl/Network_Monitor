import {pendingJobs,jobRun,tickJobs} from './rule-schedule.mjs';
import {admissionReady} from './admission.mjs';
import {ordinaryCapacity} from './pool-capacity.mjs';
import {regionDetails,geoState} from './geolocation.mjs';
import {planRegions} from './regions.mjs';
import {readPolicy} from './manual-exclusions.mjs';
import {currentRules} from './rule-store.mjs';
import {qualityPlan,due,archiveReview} from './rule-quality.mjs';

export function ordinaryReview(rotation,s,now,rules,healthyKeys,run){
  const p=s.profiles[s.currentProfile],store=rotation.store,g=geoState(store);
  const regionOf=n=>regionDetails(n,g,now).effectiveRegion;
  const rows=rotation.scores(s,now,undefined,rules).map(n=>({...n,...regionDetails(n,g,now)}));
  const healthy=new Set(healthyKeys??rows.map(n=>n.key));
  const producer=store.meta('producer'),sources=store.meta('sources');
  const ready=n=>!sources||!sources.error&&sources.sources?.[n.sourceId]?.status==='synced'&&
    sources.nodes?.[n.key]?.present&&sources.nodes[n.key].configVersion===n.configVersion;
  const hold=s.pool?.mode==='manual'||!s.enabled?'轮换已暂停':s.pending||s.roundAdmissions||rows.length!==ordinaryCapacity(s)?'等待名单稳定':
    producer?.state!=='running'||!(now-producer.heartbeat<=70000&&producer.heartbeat<=now)||
    !rows.every(n=>healthy.has(n.key)&&ready(n))||rows.filter(n=>n.currentState==='success').length<.8*rows.length?'采集或健康对照不足':null;
  const review=qualityPlan(store,'ordinary',rows,rules,now,s.quality,hold,run,s.pool?.mode==='manual'?0:rows.filter(n=>!n.pinned).length);
  const worst=review.selected.map(key=>rows.find(n=>n.key===key));
  const queue=p?rotation.queue(s,p,now,false,rules).filter(k=>ready(p.nodes[k])):[];
  const plan=planRegions({worst,active:rows,queue,nodes:p?.nodes??{},rules:s.regionRules,
    fairness:s.fairness,regionOf,rankedOnly:!review.jobs,batch:review.jobs?rules.plan.batch:review.count});
  for(const n of review.checks)if(review.selected.includes(n.key)){
    const i=plan.outgoing.findIndex(r=>r.key===n.key);
    if(i<0)n.reason='受地区、轮次名额或替补限制';
    else n.replacement=p.nodes[plan.incoming[i]].name;
  }
  review.selected=plan.outgoing.map(n=>n.key);
  return {review,plan,hold,scored:rows};
}

// Probe outside the write transaction. Never turn a candidate recheck into a
// production sample. Any change during I/O invalidates the complete exchange.
export async function finishQuality(rotation,{now,healthyKeys,verify,onProgress,clock=Date.now}){
  const store=rotation.store,s=rotation.state(),rules=currentRules(store),c=rules.plan.ordinary;
  if(!s.currentProfile||s.pending||s.pool?.mode==='manual'||!s.enabled||s.roundAdmissions)return false;
  const pending=pendingJobs(store,'ordinary',rules,s.quality,now);
  const run=due(s.quality,c,now)?undefined:jobRun(pending);
  if(!run&&!due(s.quality,c,now)){
    if(pending.length)store.transaction(()=>{
      const latest=rotation.state();
      if(currentRules(store).revision!==rules.revision)return;
      tickJobs(latest.quality??={},pending);rotation.save(latest);
    });
    return false;
  }
  const revision=readPolicy(store).revision;
  const {review,plan,hold}=ordinaryReview(rotation,s,now,rules,healthyKeys,run);
  if(!run&&(hold||review.error)){
    store.transaction(()=>{const latest=rotation.state();(latest.quality??={}).retryAt=now+3600000;rotation.save(latest);});
    return false;
  }
  const p=s.profiles[s.currentProfile],auto=review.mode==='auto'&&plan.count>0;
  let verified=auto&&!!verify;
  if(verified)for(const key of plan.incoming){
    try{if(!await verify(p.nodes[key]))verified=false;}catch{verified=false;}
    onProgress?.();if(!verified)break;
  }
  const at=auto?clock():now;
  const apply=store.transaction(()=>{
    const latest=rotation.state(),profile=latest.profiles[latest.currentProfile];
    if(latest.pending||latest.revision!==s.revision||latest.currentProfile!==s.currentProfile||
      rules.revision!==currentRules(store).revision||revision!==readPolicy(store).revision)return false;
    const state=latest.quality??={};
    if(run){
      if(JSON.stringify(jobRun(pendingJobs(store,'ordinary',rules,state,now)))!==JSON.stringify(run))return false;
      tickJobs(state,pending.filter(p=>!p.ready||run.ids.includes(p.id)),review);
    }else if(!due(state,c,now))return false;
    const outgoing=review.selected,incoming=plan.incoming;
    if(auto){
      const {plan:current,review:live}=ordinaryReview(rotation,latest,at,rules,healthyKeys,run);
      if(live.basis?.revision!==review.basis?.revision)verified=false;
      if(at<now||at-now>90000||!admissionReady(incoming,profile.nodes,geoState(store),at)||
        JSON.stringify(current.incoming)!==JSON.stringify(incoming)||
        JSON.stringify(current.outgoing.map(n=>n.key))!==JSON.stringify(outgoing)||
        [...outgoing,...incoming].some(k=>profile.nodes[k]?.configVersion!==p.nodes[k]?.configVersion))verified=false;
      for(const n of review.checks)if(outgoing.includes(n.key))n.outcome=verified?'等待名单提交':'替补复核失败，保留原成员';
    }
    archiveReview(store,state,review);
    if(!verified){rotation.save(latest);return false;}
    latest.admissionRollback={profile:structuredClone(profile),nextDue:latest.nextDue,fairness:structuredClone(latest.fairness)};
    latest.admissionQueueBefore=[...profile.queue];
    profile.queue=profile.queue.filter(k=>!incoming.includes(k));
    for(const k of outgoing){delete profile.active[k];profile.queue.push(k);if(profile.waiting)profile.waiting[k]=at;}
    for(const k of incoming)profile.active[k]={enteredAt:null,observeUntil:null,pinned:false};
    for(const region of Object.keys(plan.awards))latest.fairness.last[region]=++latest.fairness.sequence;
    const scores=plan.outgoing.map(n=>{
      const {downloadScore,p20,downsideCV,cv,mean,tests,bottomRank}=review.checks.find(r=>r.key===n.key);
      return {...n,downloadScore,p20,downsideCV,cv,mean,tests,bottomRank,
        scoreStart:Math.min(n.scoreStart,now-(review.hours??c.window*24)*3600000),decision:'download_quality'};
    });
    rotation.prepare(latest,'quality_rotation',outgoing,incoming,scores,at,
      {ranking:!run,capacity:review.capacity,count:review.count,formula:c.formula,reviewAt:now,exchanges:run?Object.fromEntries(review.checks.filter(n=>outgoing.includes(n.key)).map(n=>[n.key,n.exchange])):undefined,downloadRevision:review.basis?.revision,ruleRevision:rules.revision,verifiedAt:at,awards:plan.awards,
        evidence:review.checks.filter(n=>outgoing.includes(n.key))});
    latest.roundAdmissions=(latest.roundAdmissions??0)+incoming.length;
    latest.roundExitedKeys=[...(latest.roundExitedKeys??[]),...outgoing];
    latest.revision++;rotation.save(latest);return true;
  });
  if(apply)await rotation.apply(onProgress,clock);
  return apply;
}
