import {reservedExit} from './pool-policy.mjs';
import {movable,omitted} from './stability-web/tree-plan.mjs';
import {targetFronts} from './pool-capacity.mjs';
import {VALID_TYPES} from './stability-store.mjs';
import {readPolicy,excludedAt} from './manual-exclusions.mjs';
import {blocksEvaluation} from './exclusion-decisions.mjs';
import {RANKING_POLICY} from './stability-analysis.mjs';

const HOUR=3600000,DAY=24*HOUR,WEEK=7*DAY;
const group=(key,count)=>({key,count,pinned:false,locked:[]});
export function independentDefaults(s,b){
 const count=targetFronts(s);
 const keys=[...new Set([...b.backs,...s.backs.map(n=>n.key)])].slice(0,5);
 return {enabled:true,client:'manual',budget:5*count,groups:keys.map(k=>group(k,count)),autoFill:true,items:[],omit:[],explore:0};
}
export function fillInitial(s,plan,available){
 const p=s.settings.preferences;
 if(!p.autoFill||plan.length>=5)return;
 for(const k of available){
  if(!plan.some(g=>g.key===k))plan.push({...group(k,p.budget/5),kind:'explore'});
  if(plan.length===5)break;
 }
}
const period=s=>(s.settings.backRotationDays??7)*DAY;
const protection=s=>(s.settings.backProtectionDays??7)*DAY;
const validScore=r=>r.evaluationEligible&&Number.isFinite(r.riskScore)&&
 !r.exclusionActive&&(!r.currentVersion||r.currentVersion.samples>=RANKING_POLICY.minSamples);
const good=r=>validScore(r)&&r.riskScore<=5&&(!r.currentVersion||r.currentVersion.state==='verified');
const testedCount=e=>Object.values(e.paths).filter(n=>n.samples>=RANKING_POLICY.minSamples).length;

// A residency starts on admission. Retain only versioned hints between visits,
// never reuse an old test as an admission proof or a current ranking.
export function syncResidencies(s,plan,now,revision){
 const x=s.exploration??={active:{},history:{},lastSwap:now,revision};
 const current=new Map(s.backs.map(n=>[n.key,n.configVersion]));
 const live=new Set(plan.map(g=>g.key));
 for(const [k,e] of Object.entries(x.active)){
  if(!live.has(k)||current.get(k)!==e.version){
   x.history[k]={version:e.version,left:now,tested:testedCount(e),best:e.best};
   delete x.active[k];delete s.focus.next[k];
   if(s.focus.normalUsed)delete s.focus.normalUsed[k];
  }
 }
 if(x.revision!==revision){
  // Retrospective exclusions invalidate cached scores and evidence. The
  // persisted raw observations still drive the ordinary evaluation window.
  for(const h of Object.values(x.history))h.best=[];
  for(const e of Object.values(x.active)){e.best=[];e.hours=[];e.paths={};e.validMs=0;delete e.last;}
  x.revision=revision;
 }
 for(const {key} of plan){
  if(!current.has(key)||x.active[key])continue;
  const version=current.get(key),prior=x.history[key];
  x.active[key]={version,since:now,validMs:0,hours:[],paths:{},best:prior?.version===version?prior.best:[]};
 }
 return x;
}

// Called once with confirmed natural samples, inside the round transaction.
// No extra traffic, no credit for downtime, direct rechecks or shared outages.
export function recordExploration(c,s,b,results,started){
 const x=s.exploration;
 if(!x||!s.settings.preferences?.groups||!b.focus||b.id!==s.batchId||s.sourceError||s.focus?.revision!==s.settings.preferenceRevision)return;
 const policy=readPolicy(c.store);
 if(policy.revision!==x.revision||blocksEvaluation(c.store,started,started))return;
 const samples=results.filter(t=>t.backKey&&VALID_TYPES.has(t.kind)&&
   (!policy.items.length||!excludedAt(policy.items,c.policyNode(t,s),t.detectedAt??started)));
 if(!samples.some(t=>t.kind==='success'))return;
 const hour=Math.floor(started/HOUR);
 for(const [key,e] of Object.entries(x.active)){
  const rows=samples.filter(t=>t.backKey===key);
  if(!rows.length||rows.length<.9*b.targets.filter(t=>t.backKey===key).length)continue;
  if(e.last!=null&&started<=e.last)continue;
  const elapsed=e.last==null||started-e.last>1.5*s.settings.periodMs?0:started-e.last;
  e.last=started;e.validMs+=elapsed;
  e.hours=e.hours.filter(h=>h.hour>hour-168);
  if(e.hours.at(-1)?.hour!==hour)e.hours.push({hour,total:0,up:0});
  const bin=e.hours.at(-1);bin.total++;
  if(rows.some(t=>t.kind==='success'))bin.up++;
  for(const t of rows){
   if(e.paths[t.frontKey]?.version!==t.configVersion)e.paths[t.frontKey]={version:t.configVersion,samples:0};
   e.paths[t.frontKey].samples++;
  }
 }
}

export function gradeExit(rows,e,now){
 const ranked=rows.filter(validScore).sort((a,b)=>a.riskScore-b.riskScore);
 const top=ranked.slice(0,3);
 const hours=e.hours.filter(h=>h.hour>Math.floor(now/HOUR)-168);
 const total=hours.reduce((v,h)=>v+h.total,0);
 const availability=total?hours.reduce((v,h)=>v+h.up,0)/total:null;
 const risk=top.length?top.reduce((a,r)=>a+r.riskScore,0)/top.length:null;
 const goodCount=ranked.filter(good).length;
 const score=risk==null||availability==null?null:
  50/(1+risk/5)+25*Math.min(goodCount,5)/5+25*availability;
 return {score,risk,goodCount,availability,ranked:ranked.length};
}
function depth(s,g,e,eligible){
 const tested=testedCount(e);
 const extra=eligible.filter(k=>!omitted(s.settings.preferences.omit,g.key,k)&&
   !(e.paths[k]?.samples>=RANKING_POLICY.minSamples)).length;
 return {tested,required:Math.min(Math.ceil(g.count*5/3),tested+extra)};
}
export function exploreFast(s,g,eligible){
 const e=s.exploration?.active[g.key];
 if(!e||g.count<3)return false;
 const {tested,required}=depth(s,g,e,eligible);
 return tested<required;
}
export function rememberScores(s,rows,now){
 for(const [key,e] of Object.entries(s.exploration.active)){
  const scores=rows.filter(r=>r.backKey===key&&validScore(r));
  if(!scores.length)continue;
  const best=e.best.filter(h=>!scores.some(r=>r.frontKey===h.front)&&now-h.at<90*DAY);
  for(const r of scores.filter(good))best.push({front:r.frontKey,version:r.configVersion,risk:r.riskScore,at:now});
  e.best=best.sort((a,b)=>a.risk-b.risk||b.at-a.at).slice(0,12);
 }
}
export function orderCandidates(c,s,g,queue,reserved,now){
 const e=s.settings.preferences?.groups?s.exploration?.active[g.key]:null,history=s.focus.admitted?.[g.key]??{};
 const hints=new Map();
 if(e&&g.rows.length<Math.ceil(g.count/2)){
  for(const h of e.best)if(queue.includes(h.front)&&now>=h.at&&now-h.at<90*DAY&&
    c.pair(s,h.front,g.key).configVersion===h.version)
    hints.set(h.front,h.risk+(now-h.at)/(7*DAY));
 }
 // Give each new group a different starting point in the same eligible FIFO.
 // Locked requests and usable memory precede unseen candidates.
 const offset=e&&queue.length?Math.floor(s.focus.plan.findIndex(n=>n.key===g.key)*queue.length/s.focus.plan.length):0;
 if(offset>0)queue.push(...queue.splice(0,offset));
 const seen=k=>e?(e.paths[k]?history[k]??e.since:0):history[k]??0;
 queue.sort((a,b)=>Number(reserved.includes(b))-Number(reserved.includes(a))||
  (hints.get(a)??Infinity)-(hints.get(b)??Infinity)||seen(a)-seen(b));
}

function candidates(s,plan,now,includeCooling=false){
 const x=s.exploration;
 return s.backs.filter(n=>!plan.some(g=>g.key===n.key)&&(includeCooling||(s.cooldown.back[n.key]??0)<=now))
  .sort((a,b)=>Number(s.cooldown.back[a.key]>now)-Number(s.cooldown.back[b.key]>now)||
   Number(s.testedBacks.includes(a.key))-Number(s.testedBacks.includes(b.key))||
   (x.history[a.key]?.left??0)-(x.history[b.key]?.left??0));
}
export function explorationView(s,plan,eligible,now,evaluation){
 const x=s.exploration;
 if(!x||!s.settings.preferences?.groups)return null;
 const due=x.lastSwap+(x.pausedMs??0)+period(s);
 const groups=plan.map(g=>{
  const e=x.active[g.key];if(!e)return {key:g.key,status:'missing'};
  const {tested,required}=depth(s,g,e,eligible);
  const stats=gradeExit(evaluation.targets.filter(r=>r.backKey===g.key),e,now);
  const remaining=Math.max(0,protection(s)-e.validMs);
  const status=!movable(g)?'fixed':g.kind==='client'?'client':remaining?'protected':
   tested<required?'testing':!stats.ranked||stats.ranked<Math.min(3,g.count)||stats.score==null||
    now-e.last>2*s.settings.periodMs||s.sourceError||evaluation.decisionExclusionHold?'waiting':'mature';
  const early=s.focus?.early,outage=early?.exits[g.key];
  const outageMinutes=outage&&now-early.at<=2*s.settings.periodMs?Math.floor((early.at-outage.first)/60000):0;
  return {key:g.key,status,remaining,validMs:e.validMs,tested,required,outageMinutes,...stats};
 });
 const worst=groups.filter(r=>r.status==='mature').sort((a,b)=>a.score-b.score||b.validMs-a.validMs)[0];
 const pool=candidates(s,plan,now,true);
 const pending=pool.map(n=>({key:n.key,coolingUntil:s.cooldown.back[n.key]>now?s.cooldown.back[n.key]:null,seen:s.testedBacks.includes(n.key),left:x.history[n.key]?.left,tested:x.history[n.key]?.tested??0,
   remembered:x.history[n.key]?.version===n.configVersion?x.history[n.key].best.filter(h=>now-h.at<90*DAY).length:0}));
 const next=pending.find(n=>!n.coolingUntil&&eligible.some(k=>!omitted(s.settings.preferences.omit,n.key,k)));
 return {groups,due,pending,out:next?worst?.key:null,in:worst?next?.key:null};
}

export function rotateExit(c,s,b,plan,now,eligible,evaluate,earlyExit){
 const x=s.exploration;
 if(s.sourceError||!eligible.length)return;
 if(!earlyExit&&(now<x.lastSwap+(x.pausedMs??0)+period(s)||
    !plan.some(g=>movable(g)&&g.kind!=='client'&&x.active[g.key]?.validMs>=protection(s))))return;
 if(now<(x.retryAt??0)||!candidates(s,plan,now).length)return;
 const evaluation=evaluate();
 const view=explorationView(s,plan,eligible,now,evaluation);
 if(earlyExit)view.out=earlyExit;
 const next=view.pending.find(n=>!n.coolingUntil&&c.allowed(s.backs.find(b=>b.key===n.key),now,now,s)&&
   eligible.some(k=>!omitted(s.settings.preferences.omit,n.key,k)&&c.allowed(c.pair(s,k,n.key),now,now,s)));
 if(!view.out||!next){x.retryAt=now+15*60000;return;}
 const g=plan.find(n=>n.key===view.out);
 if(!movable(g)||reservedExit(s,g.key,now)||g.kind==='client'||evaluation.targets.some(r=>r.backKey===g.key&&
   (r.ruleFlags?.holdExplore||earlyExit&&r.ruleFlags?.holdEarly)))return;
 const priorPlan=structuredClone(plan);
 rememberScores(s,evaluation.targets,now);
 g.key=next.key;x.lastSwap=now;x.pausedMs=0;delete x.retryAt;
 s.cooldown.back[view.out]=now+s.settings.cooldownMs;
 syncResidencies(s,plan,now,x.revision);
 return {fromBatch:b.id,outBack:view.out,inBack:g.key,priorPlan,revision:s.settings.preferenceRevision,
  ...(earlyExit?{reason:'整组持续失败满 6 小时，提前更换后置'}:{}),
  evaluation:{windowStart:earlyExit?s.focus.early.exits[earlyExit].first:now-Math.max(WEEK,b.durationMs),windowEnd:now},quality:view.groups};
}
