import {rotationCount} from './pool-capacity.mjs';
import {currentRules} from './rule-store.mjs';
import {preferExit,markReview} from './rule-quality.mjs';
import {clearExpiredChoices,frontQueue,qualityChoice,qualityPending,finishChoice,verifyChoice} from './quality-chain.mjs';
import {chainFailures} from './chain-early.mjs';
import {exploreFast,rememberScores,rotateExit,syncResidencies} from './chain-exploration.mjs';
import {retain} from './stability-web/tree-plan.mjs';
import {exactPlan} from './chain-tree.mjs';
import {quotas,trackChoice} from './chain-preferences.mjs';
import {readPolicy} from './manual-exclusions.mjs';
import {blocksEvaluation} from './exclusion-decisions.mjs';

const keys=(rows,field)=>[...new Set(rows.map(t=>t[field]))];
const pairsFor=(rows,key)=>rows.filter(t=>t.backKey===key);
const retriable=(s,k,now)=>{
  const check=s.focus.failures[k];
  return !check||check.version!==s.fronts.find(f=>f.key===k)?.configVersion||now-check.at>s.settings.recheckFreshMs;
};

export function openFocus(c,s,rows,now,reason){
  return c.open(s,'steady',keys(rows,'frontKey'),keys(rows,'backKey'),now,reason,rows);
}

function reconcile(c,s,b,now,plan,available){
  const limit=new Map(plan.map(n=>[n.key,n.count]));
  const valid=b.targets.filter(t=>available.has(t.frontKey)&&limit.has(t.backKey)&&s.backs.some(n=>n.key===t.backKey));
  // On a quota reduction retain the best known concrete paths for that exit.
  let scores;
  const retained=[];
  for(const group of plan){
    const {key,count,locked=[]}=group;
    const rows=pairsFor(valid,key);
    if(rows.filter(t=>!locked.includes(t.frontKey)).length>count-locked.length)
      scores??=new Map(c.evaluation(b,now).targets.map(r=>[r.key,r]));
    retained.push(...retain(rows,group,s.settings.preferences.omit,scores));
  }
  const changed=!b.focus||b.targets.length!==retained.length||retained.some(t=>
    t.configVersion!==c.pair(s,t.frontKey,t.backKey).configVersion);
  if(changed){
    const next=openFocus(c,s,retained,now,'按偏好分配组合名额');
    if(scores)c.log('capacity',{fromBatch:b.id,fronts:next.fronts,backs:next.backs,
      evaluation:{windowStart:now-b.durationMs,windowEnd:now}},now);
    return next;
  }
  return b;
}

function groupQuota(s,plan,now,{key,count,locked=[],rows}){
  const fixed=new Set(locked);
  const capacity=s.pool?.mode==='manual'?0:rows?rows.filter(t=>!fixed.has(t.frontKey)).length:Math.max(0,count-fixed.size);
  const percent=plan.chainNormalPercent,quota=rotationCount(capacity,percent);
  const next=s.focus.next[key]??null;
  const used=next>now?s.focus.normalUsed?.[key]??0:0;
  return {key,capacity,percent,quota,used,next,remaining:Math.max(0,quota-used)};
}

export function focusQuota(s,plan,now,targets){
  const byExit=targets&&Map.groupBy(targets,t=>t.backKey);
  const groups=s.focus.plan.map(g=>({...groupQuota(s,plan,now,byExit?{...g,rows:byExit.get(g.key)??[]}:g),name:s.backs.find(n=>n.key===g.key)?.name??g.key}));
  const sum=field=>groups.reduce((n,g)=>n+g[field],0);
  return {percent:plan.chainNormalPercent,groups,quota:sum('quota'),used:sum('used'),remaining:sum('remaining')};
}

// Each back has its own deadline and ranking. Only the verification slot
// is shared. A multi-seat exchange continues on later collection rounds.
function normalPaths(c,s,b,now,rules,evaluate,groups,candidates,commit=false){
  const paths=[];
  if(!rules.plan.normal||!candidates.length)return paths;
  const independent=!!s.settings.preferences.groups;
  const ordered=[...groups].sort((a,b)=>(s.focus.next[a.key]??0)-(s.focus.next[b.key]??0));
  for(const g of ordered){
    const {key,rows,count,locked=[]}=g,budget=groupQuota(s,rules.plan,now,g);
    if(!budget.remaining||(!budget.used&&now<budget.next)||rows.length!==count)continue;
    if(!rows.some(t=>!locked.includes(t.frontKey)&&now>=t.observationUntil))continue;
    const requireFull=!independent&&!budget.used;
    if(requireFull&&rows.some(t=>now<t.observationUntil))continue;
    const back=s.backs.find(n=>n.key===key);
    if(!back||!c.allowed(back,now,now,s))continue;
    const evaluation=evaluate();
    if(evaluation.decisionExclusionHold)break;
    const scores=pairsFor(evaluation.targets,key);
    const ready=r=>r.evaluationEligible&&r.observationDueAt<=now&&r.observationElapsedMs>=b.durationMs;
    if(requireFull&&!scores.every(ready))continue;
    if(commit&&independent)rememberScores(s,scores,now);
    if(evaluation.backs.find(r=>r.key===key)?.sustained||
      scores.length>1&&scores.filter(r=>r.currentFailureStreak>=3).length>=.8*scores.length)continue;
    const ranked=scores.filter(r=>ready(r)&&!locked.includes(r.frontKey)&&!r.ruleFlags?.protect).reverse().sort(preferExit);
    if(!ranked.length)continue;
    const queue=frontQueue(c,s,g,candidates,now,rules);
    for(const outgoing of ranked.slice(0,Math.min(queue.length,budget.remaining))){
      paths.push({outgoing,queue:[...queue],budget});
      if(commit)return paths;
      queue.shift();
    }
  }
  return paths;
}

export function forecastFocus(c,s,b,now,rules,report){
  if(s.pool?.mode==='manual')return {...focusQuota(s,rules.plan,now,b.targets),enabled:false,out:[],into:[]};
  const groups=s.focus.plan.map(g=>({...g,rows:pairsFor(b.targets,g.key)}));
  const candidates=chainFailures(c,s,b,now).shared?[]:c.candidateFronts(s,now)
    .filter(k=>(s.cooldown.front[k]??0)<=now&&retriable(s,k,now));
  const paths=normalPaths(c,s,b,now,rules,()=>report,groups,candidates);
  return {...focusQuota(s,rules.plan,now,b.targets),enabled:rules.plan.normal,out:paths.map(p=>p.outgoing.name),
    into:paths.map(p=>c.pair(s,p.queue[0],p.outgoing.backKey).name)};
}

function schedule(c,s,b,now,eligible,initialEvaluation){
  const f=s.focus;
  const groups=f.plan.map(n=>{
    const reserved=Object.entries(s.pool?.holds??{}).filter(([id,h])=>h.reserve&&id.split('::')[1]===n.key).map(([id])=>id.split('::')[0]);
    return {...n,locked:[...new Set([...(n.locked??[]),...reserved])],rows:pairsFor(b.targets,n.key)};
  });
  const failures=chainFailures(c,s,b,now);
  const rules=currentRules(c.store);
  let evaluation=initialEvaluation;
  const evaluate=()=>evaluation??=c.evaluation(b,now);
  if(!rules.plan.early)failures.paths.clear();
  for(const [key,t] of failures.paths)if(t.count<rules.plan.minFailures||
    rules.custom&&evaluate().targets.find(r=>r.key===t.key)?.ruleFlags?.holdEarly)failures.paths.delete(key);
  const full=groups.every(g=>g.rows.length===g.count);
  const choice=full&&!failures.shared&&!failures.paths.size?qualityChoice(c,s,b,now,rules,evaluate):null;
  const priority=new Map([...failures.paths.keys()].map((k,i)=>[k,i]));
  const options=groups.filter(g=>choice?choice.back===g.key:g.rows.length<g.count||!failures.shared&&
    failures.paths.has(g.key))
    .sort((a,b)=>a.rows.length/a.count-b.rows.length/b.count||
      (priority.get(a.key)??groups.length)-(priority.get(b.key)??groups.length)||(f.next[a.key]??0)-(f.next[b.key]??0));
  s.pending=null;
  s.reason=b.targets.length<groups.reduce((n,g)=>n+g.count,0)?'等待普通池合格前置或偏好后置恢复':'各后置独立观察，期满复评';
  if(!groups.length){s.reason='等待偏好后置可用或客户端选择稳定';return;}
  if(failures.shared)s.reason='多个后置同时异常，暂停自动淘汰';
  if(!options.length&&(failures.shared||!rules.plan.normal))return;
  const candidates=(eligible??c.candidateFronts(s,now)).filter(k=>(s.cooldown.front[k]??0)<=now&&retriable(s,k,now));
  for(const group of options){
    const {key,rows,count}=group;
    const back=s.backs.find(n=>n.key===key);
    if(!back||!c.allowed(back,now,now,s))continue;
    const locked=group.locked??[];
    if(locked.length===count&&rows.length===count)continue;
    const queue=frontQueue(c,s,group,candidates,now,rules);
    if(!queue.length)continue;
    if(choice)return qualityPending(c,s,b,choice,queue,now,rules);
    const early=rows.length>=count&&failures.paths.get(key);
    const outgoing=early||null;
    s.pending={kind:'focus',ruleRevision:rules.revision,ruleHits:outgoing?.ruleHits,revision:s.settings.preferenceRevision,backs:[key],candidates:queue,needed:1,checks:{},fromBatch:b.id,
      outgoing:outgoing?.key??null,exclusionRevision:readPolicy(c.store).revision,
      early:Boolean(early),report:early?{windowStart:early.first,windowEnd:now,failures:early.count}:null};
    s.reason=early?'组合持续失败，等待替补前置复核':'逐条复核候选前置，补齐各组名额';
    return;
  }
  if(choice||failures.shared)return;
  const paths=normalPaths(c,s,b,now,rules,evaluate,groups,candidates,true);
  if(!paths.length)return;
  const [{outgoing,queue,budget}]=paths;
  s.pending={kind:'focus',ruleRevision:rules.revision,ruleHits:outgoing.ruleHits,revision:s.settings.preferenceRevision,
    backs:[outgoing.backKey],candidates:queue,needed:1,checks:{},fromBatch:b.id,normal:budget,
    outgoing:outgoing.key,exclusionRevision:readPolicy(c.store).revision,early:false,
    report:{windowStart:evaluation.windowStart,windowEnd:now}};
  s.reason='按后置组内风险轮换，等待替补前置复核';
}

export function updateFocus(c,s,b,now,choice){
  const pref=s.settings.preferences;
  const focus=s.focus??={next:{},cooldown:{},failures:{},plan:[],exploreAt:now};
  if(pref.client!==focus.follow?.client||(pref.followGroup??'')!==(focus.follow?.requested??''))delete focus.follow;
  if(choice&&pref.client===choice.client&&(choice.requested??'')===(pref.followGroup??''))focus.follow=trackChoice(focus.follow,choice,now);
  s.repair=null;s.expansion=null;
  const available=s.backs.map(n=>n.key);
  // The previous shared counter has no per-back attribution.
  delete focus.normal;
  for(const key of Object.keys(focus.failures))if(now-focus.failures[key].at>s.settings.recheckFreshMs)delete focus.failures[key];
  let exploring=focus.plan.filter(n=>n.kind==='explore').map(n=>n.key);
  const policy=currentRules(c.store);
  clearExpiredChoices(c,s,now,policy);
  if(policy.plan.explore&&!pref.groups&&now-focus.exploreAt>=s.settings.rotationMs){
    const other=available.filter(k=>!exploring.includes(k)&&!pref.items.some(n=>n.key===k)&&
      !focus.follow?.recent.some(n=>n.key===k));
    if(other.length){
      const cursor=(focus.cursor??0)%other.length;
      exploring=[...exploring.slice(1),other[cursor]];
      focus.cursor=cursor+1;
    }
    focus.exploreAt=now;
  }
  focus.plan=pref.groups?exactPlan(s,available,now):quotas(pref,available,focus.follow,exploring);
  for(const k of Object.keys(focus.normalUsed??{})){
    if(!focus.plan.some(g=>g.key===k)||!(focus.next[k]>now))delete focus.normalUsed[k];
  }
  // While a client-only preference is still unconfirmed keep sampling the
  // existing pool. Never interpret an unavailable controller as a new choice.
  if(!focus.plan.length&&!pref.items.length&&!focus.follow?.recent.length){
    const valid=b.targets.filter(t=>s.fronts.some(n=>n.key===t.frontKey)&&available.includes(t.backKey)).slice(0,pref.budget);
    if(!b.focus||valid.length!==b.targets.length||valid.some(t=>c.pair(s,t.frontKey,t.backKey).configVersion!==t.configVersion))
      openFocus(c,s,valid,now,'等待客户端选择');
    s.pending=null;s.reason='等待客户端选择稳定，暂时保留现有成员';
    return;
  }
  for(const [k,v] of Object.entries(focus.cooldown))if(v<=now)delete focus.cooldown[k];
  let eligible,evaluation,rotation;
  if(!pref.groups&&s.exploration)syncResidencies(s,[],now,readPolicy(c.store).revision);
  if(pref.groups){
    eligible=c.candidateFronts(s,now).filter(k=>(s.cooldown.front[k]??0)<=now&&retriable(s,k,now));
    syncResidencies(s,focus.plan,now,readPolicy(c.store).revision);
    if(!b.focus){
      // A matrix migration keeps every incumbent through the first interval.
      for(const g of focus.plan)focus.next[g.key]=now+s.settings.rotationMs/(exploreFast(s,g,eligible)?2:1);
    }
    if(b.focus&&focus.plan.some(g=>b.backs.includes(g.key))){
      const failures=chainFailures(c,s,b,now);
      if(!failures.shared&&policy.plan.explore&&!s.quality?.todo?.length)
        rotation=rotateExit(c,s,b,focus.plan,now,eligible,()=>evaluation??=c.evaluation(b,now),policy.plan.early?failures.exit:null);
    }
  }
  const current=reconcile(c,s,b,now,focus.plan,new Set(s.fronts.map(n=>n.key)));
  if(rotation)c.log('rotation',{...rotation,fronts:current.fronts,backs:current.backs},now);
  schedule(c,s,current,now,eligible,current===b?evaluation:null);
}

export function finishFocus(c,s,p,results,now){
  const pref=s.settings.preferences,b=c.batch(),key=p.backs[0];
  s.pending=null;
  if(p.ruleRevision!=null&&p.ruleRevision!==currentRules(c.store).revision)return c.save(s);
  if(!pref?.enabled||p.revision!==s.settings.preferenceRevision||!b.focus||b.id!==p.fromBatch||p.exclusionRevision!==readPolicy(c.store).revision||
    p.report&&blocksEvaluation(c.store,p.report.windowStart,p.report.windowEnd))return c.save(s);
  const result=results.find(r=>!r.backKey&&p.candidates.includes(r.frontKey));
  if(!result)return c.save(s);
  const k=result.frontKey,front=s.fronts.find(n=>n.key===k);
  if(!front||front.configVersion!==result.configVersion||!c.candidateFronts(s,now).includes(k)||
    !c.allowed(result,result.detectedAt??now,now,s)||!c.allowed(c.pair(s,k,key),now,now,s))return c.save(s);
  if(p.quality&&!verifyChoice(c,s,b,p,k,now)){
    markReview(c.store,p.quality.at,p.outgoing,'提交前复评未通过');return c.save(s);
  }
  if(result.kind!=='success'||!result.exitVerified){
    if(p.quality)markReview(c.store,p.quality.at,p.outgoing,'替补复核失败，原组合保留');
    s.focus.failures[k]={at:now,version:front.configVersion};
    s.reason='前置复核失败，保留原组合并尝试下一候选';return c.save(s);
  }
  const prior=b.targets.find(t=>t.key===p.outgoing);
  if(p.early&&(!prior||chainFailures(c,s,b,now,p.outgoing).paths.get(key)?.key!==prior.key))return c.save(s);
  const rows=b.targets.filter(t=>t.key!==p.outgoing);
  if(rows.length>=pref.budget||rows.some(t=>t.frontKey===k&&t.backKey===key))return c.save(s);
  if(prior)s.focus.cooldown[key+'::'+prior.frontKey]=now+s.settings.cooldownMs;
  rows.push({frontKey:k,backKey:key});
  const group=s.focus.plan.find(g=>g.key===key);
  const fast=pref.groups&&exploreFast(s,group,c.candidateFronts(s,now));
  if(p.normal){
    const budget=groupQuota(s,currentRules(c.store).plan,now,group);
    if(!budget.used)s.focus.next[key]=now+s.settings.rotationMs/(fast?2:1);
    (s.focus.normalUsed??={})[key]=budget.used+1;
    p.normal=budget;
  }else if(!p.early&&(!p.quality||p.quality.exchange)){
    s.focus.next[key]=now+s.settings.rotationMs/(fast?2:1);
    if(s.focus.normalUsed)delete s.focus.normalUsed[key];
  }
  s.focus.admitted??={};
  s.focus.admitted[key]??={};
  s.focus.admitted[key][k]=now;
  if(p.quality)finishChoice(c,s,p,prior,now,currentRules(c.store).plan.chain);
  const next=openFocus(c,s,rows,now,p.quality?'下载质量轮换完成':p.early?'持续失败组合已更换前置':prior?'组合风险轮换完成':'前置复核通过，组合开始观察');
  const q=s.qualified.find(n=>n.key===k);
  c.log(prior?'rotation':'expansion_admission',{ruleRevision:p.quality?.revision??p.ruleRevision,ruleHits:p.ruleHits,fromBatch:b.id,fronts:next.fronts,backs:next.backs,
    ...(p.normal?{reason:'后置组内风险末位轮换',normal:p.normal}:{}),
    ...(p.quality?{reason:'下载质量轮换',quality:p.quality}:{}),
    ...(p.early?{reason:'组合连续失败，提前更换前置'}:{}),backKey:key,inFront:k,outFront:prior?.frontKey??null,evaluation:p.report,
    admissionEvidence:[{key:k,times:[now],windows:[[q.windowStart??q.at-21600000,q.windowEnd??q.at]]}]},now);
  c.save(s);
}
