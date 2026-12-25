import {held,pairId} from './pool-policy.mjs';
import {targetFronts} from './pool-capacity.mjs';
import {pendingJobs,jobRun,tickJobs} from './rule-schedule.mjs';
import {omitted} from './stability-web/tree-plan.mjs';
import {orderCandidates} from './chain-exploration.mjs';
import {chainFailures} from './chain-early.mjs';
import {readPolicy} from './manual-exclusions.mjs';
import {currentRules} from './rule-store.mjs';
import {qualityPlan,archiveReview,due,filterEntries,markReview,recordExchange} from './rule-quality.mjs';

export function frontQueue(c,s,g,keys,now,rules){
  const reserved=(g.locked??[]).filter(k=>!g.rows.some(t=>t.frontKey===k));
  const queue=keys.filter(k=>!held(s,pairId(k,g.key))&&!omitted(s.settings.preferences.omit,g.key,k)&&
    (reserved.includes(k)||g.rows.length+reserved.length<g.count||g.rows.length===g.count)&&
    !g.rows.some(t=>t.frontKey===k)&&(s.focus.cooldown[g.key+'::'+k]??0)<=now&&
    (s.quality?.cooldown?.[c.pair(s,k,g.key).key]??0)<=now&&c.allowed(c.pair(s,k,g.key),now,now,s));
  orderCandidates(c,s,g,queue,reserved,now);
  const allowed=filterEntries(rules,'chain',queue,k=>c.pair(s,k,g.key),c.store,now);
  return allowed.sort((a,b)=>Number(reserved.includes(b))-Number(reserved.includes(a)));
}
function safe(c,s,b,now){
  const last=c.store.meta('chainRound');
  return !s.sourceError&&last?.batchId===b.id&&(!c.store.session||last.session===c.store.session)&&
    last.completedAt<=now&&now-last.completedAt<=2*s.settings.periodMs&&
    !last.error&&!last.collectionErrors&&last.valid===last.targets&&last.targets===b.targets.length&&
    last.successes>=.8*last.targets;
}
export function chainReview(c,s,b,now,rules,report=c.evaluation(b,now),run){
  const f=s.focus,hold=s.pool?.mode==='manual'?'轮换已暂停':!b.focus?'均衡矩阵只显示建议':!safe(c,s,b,now)?'采集或健康对照不足':
    chainFailures(c,s,b,now).shared?'多个后置同时异常':report.decisionExclusionHold?'评价窗口含排除时段':null;
  const rows=report.targets.filter(n=>n.backKey).map(n=>{
    const g=f?.plan.find(g=>g.key===n.backKey);
    const ready=n.evaluationEligible&&n.observationDueAt<=now&&n.observationElapsedMs>=b.durationMs&&c.allowed(n,now,now,s);
    const sustained=report.backs.find(r=>r.key===n.backKey)?.sustained;
    return {...n,pinned:g?.locked?.includes(n.frontKey),eligible:ready,qualityHold:sustained?'后置持续异常':null};
  });
  const capacity=b.focus?s.settings.preferences.budget:targetFronts(s)*5;
  const review=qualityPlan(c.store,'chain',rows,rules,now,s.quality,hold,run,capacity);
  const reserved=new Map();
  const eligible=b.focus?c.candidateFronts(s,now).filter(k=>(s.cooldown.front[k]??0)<=now&&!f.failures[k]):[];
  review.selected=review.selected.filter(key=>{
    const n=review.checks.find(n=>n.key===key),g=f.plan.find(g=>g.key===n.backKey);
    if(g){
      const group={...g,rows:b.targets.filter(t=>t.backKey===g.key)};
      const taken=reserved.get(g.key)??new Set();
      const queue=frontQueue(c,s,group,eligible.filter(k=>!taken.has(k)),now,rules);
      if(group.rows.length===g.count&&queue.length){
        taken.add(queue[0]);reserved.set(g.key,taken);
        n.replacement=c.pair(s,queue[0],g.key).name;
        return true;
      }
    }
    n.reason='无合格替补或分组名额未稳定';return false;
  });
  return review;
}
// One evaluation can nominate several paths. The existing one-slot verification
// budget admits them on separate rounds, never by replacing an entire axis.
// Preserve the complete matrix when individual paths cannot be replaced.
export function reviewMatrix(c,s,b,now,report){
  if(b.phase!=='steady'||b.focus||!b.targets.length||!safe(c,s,b,now))return;
  const rules=currentRules(c.store),config=rules.plan.chain;
  const pending=pendingJobs(c.store,'chain',rules,s.quality,now);
  const run=due(s.quality,config,now)?undefined:jobRun(pending);
  if(!pending.length&&!due(s.quality,config,now))return;
  const review=run||due(s.quality,config,now)?chainReview(c,s,b,now,rules,report,run):null;
  c.store.transaction(()=>{
    const state=s.quality??={};
    tickJobs(state,pending.filter(p=>!p.ready||run?.ids.includes(p.id)),review);
    if(review?.error&&!run)state.retryAt=now+3600000;
    else if(review){archiveReview(c.store,state,review);state.todo=[];}
    c.save(s);
  });
}
export function clearExpiredChoices(c,s,now,rules){
  const state=s.quality;
  if(!state?.todo?.length)return;
  const at=state.jobAt??state.at;
  if((state.jobAt||rules.plan.chain.mode==='auto')&&state.revision===rules.revision&&state.exclusion===readPolicy(c.store).revision&&
    now>=at&&now-at<=3600000)return;
  for(const n of state.todo)markReview(c.store,at,n.key,'复核窗口或规则已变，已取消');
  state.todo=[];
}
export function qualityChoice(c,s,b,now,rules,evaluate){
  const config=rules.plan.chain;
  const state=s.quality??{};
  if(!safe(c,s,b,now))return null;
  const pending=pendingJobs(c.store,'chain',rules,state,now);
  const run=due(state,config,now)?undefined:jobRun(pending);
  if(pending.length&&!state.todo?.length){
    tickJobs(state,pending.filter(p=>!p.ready));s.quality=state;
  }
  if(!state.todo?.length&&(run||due(state,config,now))){
    const review=chainReview(c,s,b,now,rules,evaluate(),run);
    if(run)tickJobs(state,pending.filter(p=>run.ids.includes(p.id)),review);
    if(!run&&review.error){state.retryAt=now+3600000;s.quality=state;return null;}
    archiveReview(c.store,state,review);s.quality=state;
    state.jobAt=run?now:null;state.jobs=run?.ids;state.hours=review.hours;
    state.revision=rules.revision;state.downloadRevision=review.basis?.revision;
    state.exclusion=readPolicy(c.store).revision;
    state.todo=review.mode==='auto'?review.selected.map(k=>{
      const row=review.checks.find(n=>n.key===k);
      const {score,p20,mean,downsideCV,cv,tests,bottomRank}=row;
      return {key:k,version:row.version,back:row.backKey,exchange:row.exchange,
        evidence:{score,p20,mean,downsideCV,cv,tests,bottomRank,formula:config.formula,count:review.count,capacity:review.capacity}};
    }):[];
  }
  if(!state.todo?.length)return null;
  const live=chainReview(c,s,b,now,rules,evaluate(),{ids:state.jobs});
  state.todo=state.todo.filter(n=>{
    if(live.basis?.revision===state.downloadRevision&&live.selected.includes(n.key)&&live.checks.find(x=>x.key===n.key)?.exchange?.id===n.exchange?.id&&b.targets.some(t=>t.key===n.key&&t.configVersion===n.version))return true;
    markReview(c.store,state.jobAt??state.at,n.key,'复评未通过，保留原组合');return false;
  });
  return state.todo[0];
}
export function qualityPending(c,s,b,choice,queue,now,rules){
  const incoming=c.pair(s,queue[0],choice.back);
  s.pending={kind:'focus',revision:s.settings.preferenceRevision,backs:[choice.back],candidates:[queue[0]],
    needed:1,checks:{},fromBatch:b.id,outgoing:choice.key,exclusionRevision:readPolicy(c.store).revision,
    quality:{evidence:choice.evidence,at:s.quality.jobAt??s.quality.at,exchange:choice.exchange,revision:rules.revision,version:choice.version,incoming:incoming.configVersion},
    report:{windowStart:(s.quality.jobAt??s.quality.at)-(s.quality.hours??rules.plan.chain.window*24)*3600000,windowEnd:now}};
  s.reason=choice.exchange?'自定义轮换，等待替补前置和出口复核':'下载质量轮换，等待替补前置和出口复核';
}
export function verifyChoice(c,s,b,p,k,now){
  const rules=currentRules(c.store),config=rules.plan.chain;
  if(!safe(c,s,b,now)||s.quality?.exclusion!==readPolicy(c.store).revision||now<p.quality.at)return false;
  const g=s.focus.plan.find(g=>g.key===p.backs[0]);
  if(!g||(!s.quality.jobAt&&config.mode!=='auto')||p.quality.revision!==rules.revision||p.quality.at!==(s.quality.jobAt??s.quality.at)||
    now-p.quality.at>3600000||!s.quality.todo?.some(n=>n.key===p.outgoing)||
    !b.targets.some(t=>t.key===p.outgoing&&t.configVersion===p.quality.version)||
    c.pair(s,k,g.key).configVersion!==p.quality.incoming||
    !frontQueue(c,s,{...g,rows:b.targets.filter(t=>t.backKey===g.key)},[k],now,rules).length)return false;
  const live=chainReview(c,s,b,now,rules,undefined,{ids:s.quality.jobs});
  return live.basis?.revision===s.quality.downloadRevision&&live.selected.includes(p.outgoing)&&live.checks.find(x=>x.key===p.outgoing)?.exchange?.id===p.quality.exchange?.id;
}
export function finishChoice(c,s,p,prior,now,config){
  const state=s.quality;
  state.todo=state.todo.filter(n=>n.key!==p.outgoing);
  markReview(c.store,p.quality.at,p.outgoing,'前置及出口复核通过，已轮出',true);
  recordExchange(state,[prior],now,{...config,exchanges:{[prior.key]:p.quality.exchange}},p.fromBatch);
}
