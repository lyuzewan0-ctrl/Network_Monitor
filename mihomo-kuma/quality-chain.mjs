import {omitted} from './stability-web/tree-plan.mjs';
import {orderCandidates} from './chain-exploration.mjs';
import {chainFailures} from './chain-early.mjs';
import {readPolicy} from './manual-exclusions.mjs';
import {DAY} from './rule-model.mjs';
import {currentRules} from './rule-store.mjs';
import {qualityPlan,archiveReview,due,filterEntries,markReview,recordExchange} from './rule-quality.mjs';

export function frontQueue(c,s,g,keys,now,rules){
  const reserved=(g.locked??[]).filter(k=>!g.rows.some(t=>t.frontKey===k));
  const queue=keys.filter(k=>!omitted(s.settings.preferences.omit,g.key,k)&&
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
export function chainReview(c,s,b,now,rules,report=c.evaluation(b,now)){
  const f=s.focus,hold=!b.focus?'均衡矩阵只显示建议':!safe(c,s,b,now)?'采集或健康对照不足':
    chainFailures(c,s,b,now).shared?'多个后置同时异常':report.decisionExclusionHold?'评价窗口含排除时段':null;
  const rows=report.targets.filter(n=>n.backKey).map(n=>{
    const g=f?.plan.find(g=>g.key===n.backKey);
    const ready=n.evaluationEligible&&n.observationDueAt<=now&&n.observationElapsedMs>=b.durationMs&&c.allowed(n,now,now,s);
    const sustained=report.backs.find(r=>r.key===n.backKey)?.sustained;
    return {...n,pinned:g?.locked?.includes(n.frontKey),eligible:ready,qualityHold:sustained?'后置持续异常':null};
  });
  const review=qualityPlan(c.store,'chain',rows,rules,now,s.quality,hold);
  const eligible=b.focus?c.candidateFronts(s,now).filter(k=>(s.cooldown.front[k]??0)<=now&&!f.failures[k]):[];
  review.selected=review.selected.filter(key=>{
    const n=review.checks.find(n=>n.key===key),g=f.plan.find(g=>g.key===n.backKey);
    if(g){
      const group={...g,rows:b.targets.filter(t=>t.backKey===g.key)};
      const queue=frontQueue(c,s,group,eligible,now,rules);
      if(group.rows.length===g.count&&queue.length){
        n.replacement=c.pair(s,queue[0],g.key).name;
        return true;
      }
    }
    n.reason='无合格替补或分组名额未稳定';return false;
  });
  return review;
}
// A week can nominate several paths. The existing one-slot verification
// budget admits them on separate rounds, never by replacing an entire axis.
// Preserve the complete matrix when individual paths cannot be replaced.
export function reviewMatrix(c,s,b,now,report){
  if(b.phase!=='steady'||b.focus||!b.targets.length||!safe(c,s,b,now))return;
  const rules=currentRules(c.store),config=rules.plan.chain;
  if(!due(s.quality,config,now))return;
  const review=chainReview(c,s,b,now,rules,report);
  c.store.transaction(()=>{
    const state=s.quality??={};
    if(review.error)state.retryAt=now+3600000;
    else {archiveReview(c.store,state,review);state.todo=[];}
    c.save(s);
  });
}
export function clearExpiredChoices(c,s,now,rules){
  const state=s.quality;
  if(!state?.todo?.length)return;
  if(rules.plan.chain.mode==='auto'&&state.revision===rules.revision&&state.exclusion===readPolicy(c.store).revision&&
    now>=state.at&&now-state.at<=3600000)return;
  for(const n of state.todo)markReview(c.store,state.at,n.key,'复核窗口或规则已变，已取消');
  state.todo=[];
}
export function qualityChoice(c,s,b,now,rules,evaluate){
  const config=rules.plan.chain;
  const state=s.quality??{};
  if(config.mode==='off'||!safe(c,s,b,now))return null;
  if(due(state,config,now)){
    const review=chainReview(c,s,b,now,rules,evaluate());
    if(review.error){state.retryAt=now+3600000;s.quality=state;return null;}
    archiveReview(c.store,state,review);s.quality=state;
    state.revision=rules.revision;state.downloadRevision=review.basis?.revision;
    state.exclusion=readPolicy(c.store).revision;
    state.todo=config.mode==='auto'?review.selected.map(k=>{
      const row=review.checks.find(n=>n.key===k);
      return {key:k,version:row.version,back:row.backKey};
    }):[];
  }
  if(!state.todo?.length)return null;
  const live=chainReview(c,s,b,now,rules,evaluate());
  state.todo=state.todo.filter(n=>{
    if(live.basis?.revision===state.downloadRevision&&live.selected.includes(n.key)&&b.targets.some(t=>t.key===n.key&&t.configVersion===n.version))return true;
    markReview(c.store,state.at,n.key,'复评未通过，保留原组合');return false;
  });
  return state.todo[0];
}
export function qualityPending(c,s,b,choice,queue,now,rules){
  const incoming=c.pair(s,queue[0],choice.back);
  s.pending={kind:'focus',revision:s.settings.preferenceRevision,backs:[choice.back],candidates:[queue[0]],
    needed:1,checks:{},fromBatch:b.id,outgoing:choice.key,exclusionRevision:readPolicy(c.store).revision,
    quality:{at:s.quality.at,revision:rules.revision,version:choice.version,incoming:incoming.configVersion},
    report:{windowStart:s.quality.at-rules.plan.chain.window*DAY,windowEnd:now}};
  s.reason='下载质量轮换，等待替补前置和出口复核';
}
export function verifyChoice(c,s,b,p,k,now){
  const rules=currentRules(c.store),config=rules.plan.chain;
  if(!safe(c,s,b,now)||s.quality?.exclusion!==readPolicy(c.store).revision||now<p.quality.at)return false;
  const g=s.focus.plan.find(g=>g.key===p.backs[0]);
  if(!g||config.mode!=='auto'||p.quality.revision!==rules.revision||p.quality.at!==s.quality?.at||
    now-p.quality.at>3600000||!s.quality.todo?.some(n=>n.key===p.outgoing)||
    !b.targets.some(t=>t.key===p.outgoing&&t.configVersion===p.quality.version)||
    c.pair(s,k,g.key).configVersion!==p.quality.incoming||
    !frontQueue(c,s,{...g,rows:b.targets.filter(t=>t.backKey===g.key)},[k],now,rules).length)return false;
  const live=chainReview(c,s,b,now,rules);
  return live.basis?.revision===s.quality.downloadRevision&&live.selected.includes(p.outgoing);
}
export function finishChoice(c,s,p,prior,now,config){
  const state=s.quality;
  state.todo=state.todo.filter(n=>n.key!==p.outgoing);
  markReview(c.store,state.at,p.outgoing,'前置及出口复核通过，已轮出',true);
  recordExchange(state,[prior],now,config,p.fromBatch);
}
