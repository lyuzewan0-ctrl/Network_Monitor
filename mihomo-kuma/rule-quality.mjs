import {compareAction} from './rule-batch.mjs';
import {ruleFacts} from './rule-facts.mjs';
import {downloads,balanced,addressStats} from './quality-data.mjs';
import {stats as summarize,addresses} from './quality-model.mjs';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {activeRules,excludedAt} from './manual-exclusions.mjs';
import {blocksEvaluation} from './exclusion-decisions.mjs';
import {DAY} from './rule-model.mjs';
import {currentRules} from './rule-store.mjs';

const fraction=(rows,predicate)=>rows.filter(predicate).length/rows.length;
const reasonFor=(m,c)=>m.tests<c.samples?'有效测速不足':m.span<c.span?'观测跨度不足':m.age>c.fresh?'测速已过期':
  m.balanced===0?'各地址有效样本不均衡':m.mean==null?'当前口径缺少速度':null;

export function metrics(samples,c,now,config){
  const s=summarize(samples,config);
  const valid=samples.filter(r=>r.outcome!=='invalid');
  const selected=config.zeroFailures?valid:valid.filter(r=>r.outcome==='success');
  const sites=addressStats(samples,config),means=sites.map(x=>x.effectiveAvg).filter(Number.isFinite);
  const worstSite=means.length?Math.min(...means):null,bestSite=means.length?Math.max(...means):null;
  const minSiteTests=config.cross?Math.min(...addresses(config).map(a=>sites.find(s=>s.address===a)?.tests??0)):s.tests;
  return {attempts:s.attempts,worstSite,bestSite,minSiteTests,siteSpread:means.length>1?bestSite-worstSite:null,tests:s.tests,mean:s.avg,cv:s.cv,low:selected.length?fraction(selected,r=>(r.mbps??0)<c.speed):null,
    effectiveAvg:s.effectiveAvg,successAvg:s.successAvg,successRate:s.successRate,successes:s.count,
    validFailures:s.validFailures,invalid:s.invalid,inherited:s.inherited,
    zeroFailures:Number(config.zeroFailures),cross:Number(config.cross),addressCount:addresses(config).length,
    balanced:Number(balanced(samples,config)),span:valid.length?(valid.at(-1).at-valid[0].at)/DAY:0,
    age:valid.length?(now-valid.at(-1).at)/3600000:null};
}
// Never open a second scheduler. A saved pre-upgrade plan keeps its original
// success-only exact-version decisions until its owner opts in.
export function measurements(store,pool,rows,c,now){
  const location=store.db.location(),file=location&&path.join(path.dirname(location),'quality.sqlite');
  let db;
  const stats=new Map();
  try{
    if(!store.qualityDb&&(!file||!existsSync(file)))return {stats,error:'尚无测速库'};
    const source=store.qualityDb??(db=new DatabaseSync(file,{readOnly:true,timeout:800}));
    if(db)db.exec('BEGIN');
    const start=now-c.window*DAY,data=downloads(source,start,now);
    if(!data.full)return {stats,error:'测速库版本不支持'};
    const legacy=c.basis!=='unified';
    const config=legacy?{...data.config,cross:false,zeroFailures:false}:data.config;
    const exclusions=activeRules(store);
    for(const n of rows){
      if(!n.configVersion)continue;
      const from=Math.max(start,n.enteredAt??0,n.observationSince??0,legacy?n.versionSince??0:0);
      const attempts=data.forNode(pool+':'+n.key,n,from,now,legacy)
        .filter(r=>(!legacy||r.outcome==='success')&&!excludedAt(exclusions,n,r.at));
      stats.set(n.key,metrics(attempts,c,now,config));
    }
    const good=[...stats.values()].filter(m=>!reasonFor(m,c));
    for(const m of good)m.rank=good.length<2?.5:good.filter(r=>r.mean>m.mean).length/(good.length-1);
    return {stats,basis:{legacy,revision:data.revision,cross:config.cross,zeroFailures:config.zeroFailures}};
  }catch{return {stats:new Map(),error:'测速库暂不可用'};}
  finally{db?.close();}
}
export function sameDownloadRevision(store,revision){
  let db;
  try{
    const source=store.qualityDb??(db=new DatabaseSync(path.join(path.dirname(store.db.location()),'quality.sqlite'),{readOnly:true}));
    return revision===source.prepare('SELECT revision FROM settings WHERE id=1').get().revision;
  }catch{return false;}finally{db?.close();}
}
export function decorate(store,pool,rows,now,rules=currentRules(store)){
  if(!rules.custom)return rows;
  const {decisions,error}=ruleFacts(store,pool,rows,now,rules);
  for(const [i,row] of rows.entries()){
    Object.assign(row,decisions[i],{ruleRevision:rules.revision});
    if(error)row.ruleDataError=error;
  }
  return rows;
}
export function filterEntries(rules,pool,keys,node,store,now){
  if(!rules.filtersEntry)return keys;
  const rows=keys.map(node);
  const decisions=store?ruleFacts(store,pool,rows,now,rules,{entry:true}).decisions:rules.batch(pool,rows);
  return keys.map((key,i)=>({key,...decisions[i]})).filter(r=>!r.ruleFlags.blockEntry)
    .sort((a,b)=>Number(!!b.ruleFlags.preferEntry)-Number(!!a.ruleFlags.preferEntry)||compareAction(a,b,'preferEntry')).map(r=>r.key);
}
export const preferExit=(a,b)=>Number(!!b.ruleFlags?.preferExit)-Number(!!a.ruleFlags?.preferExit)||compareAction(a,b,'preferExit');
const recent=(state,now)=>(state?.events??[]).filter(e=>!e.rule&&e.at>now-7*DAY);
export function due(state,c,now){
  return c.mode!=='off'&&(!state?.at||now>=state.at+c.interval*DAY||state.mode!==c.mode)&&now>=(state?.retryAt??0);
}
export function recordExchange(state,outgoing,now,c,id){
  // Keep identifiers through the cooldown for exclusion withdrawals.
  state.events=(state.events??[]).filter(e=>e.at>now-7*DAY||state.cooldown?.[e.key]>now);
  state.cooldown=Object.fromEntries(Object.entries(state.cooldown??{}).filter(([,until])=>until>now));
  for(const row of outgoing){
    const exchange=c.exchanges?.[row.key];
    state.events.push({key:row.key,back:row.backKey,at:now,id,rule:exchange?.id});
    state.cooldown[row.key]=now+(exchange?exchange.cooldown*3600000:c.cooldown*DAY);
  }
}
export function qualityPlan(store,pool,rows,rules,now,state={},hold=null,run){
  const c=rules.plan[pool];
  const data=measurements(store,pool,rows,c,now),{stats,basis}=data;
  const ids=run?.ids??[],preview=!!(run?.preview||rules.simulate);
  const {decisions,error:failure}=ruleFacts(store,pool,rows,now,rules,{data,state,preview,jobs:ids,explain:!!rules.simulate});
  const requiresSpeed=rules.rules.some(r=>r.speed&&['all',pool].includes(r.scope)&&(preview||r.run.mode==='auto')&&(!rules.jobs.includes(r)||ids.includes(r.id)));
  const error=ids.length&&!requiresSpeed?null:data.error??failure;
  const blocked=blocksEvaluation(store,now-c.window*DAY,now);
  const checks=rows.map((n,i)=>{
    const m=stats.get(n.key)??{tests:0,span:0};
    const decision=decisions[i];
    const slow=m.mean!=null&&m.mean<c.speed&&m.low>=c.low,volatile=m.cv!=null&&m.cv>c.cv;
    const lack=error??reasonFor(m,c);
    const score=lack?null:rules.quality[pool]({...m,speedLimit:c.speed,cvLimit:c.cv,lowLimit:c.low});
    const facts=Object.fromEntries(['avgLatency','latencySD','availability','failureMinutes','onlineMinutes','frontName','backName','failureRate','consecutiveIntensity','p95','samples','currentFailureStreak','currentState','sourceName','region','effectiveRegion'].map(k=>[k,n[k]]));
    return {...facts,coverage:n.coverage?.ratio??n.coverage,key:n.key,name:n.name,version:n.configVersion,
      frontKey:n.frontKey,backKey:n.backKey,...m,...decision,slow,volatile,score,lack,
      guard:decision.ruleFlags.protect?'规则保护':n.pinned?'固定保护':n.exclusionActive?'手动排除':n.qualityHold||
        (n.eligible===false?'观察、覆盖或恢复保护':null)};
  });
  if(ids.length){
    const hours=Math.max(...rules.jobs.filter(r=>ids.includes(r.id)).map(r=>r.run.hours||c.window*24));
    const excluded=blocksEvaluation(store,now-hours*3600000,now);
    for(const n of checks){
      n.trigger=n.exchange?.name;
      n.reason=n.guard??(!n.exchange?'未入选自定义轮换':error??(excluded?'评价窗口含排除时段':hold));
      if(!n.reason&&pool==='chain'){
        const peers=checks.filter(p=>p.backKey===n.backKey&&p.key!==n.key);
        if(peers.length&&!peers.some(p=>p.currentState==='success'&&!p.exchange))n.reason='同后置缺少健康对照';
      }
    }
    const chosen=checks.filter(n=>!n.reason).sort((a,b)=>b.exchange.priority-a.exchange.priority||
      a.exchange.order-b.exchange.order||a.exchange.rank-b.exchange.rank);
    return {at:now,pool,basis,revision:rules.revision,plan:rules.plan.name,mode:preview?'preview':'auto',settings:c,
      jobs:ids,hours,remaining:null,checks,selected:chosen.map(n=>n.key),error};
  }
  const enough=checks.filter(n=>!n.lack&&n.guard!=='手动排除');
  const bad=n=>n.slow||n.volatile||n.ruleFlags.triggerQuality;
  const healthy=n=>!bad(n)&&n.cv!=null&&(!n.currentState||n.currentState==='success');
  const common=group=>group.length>0&&fraction(group,bad)>=c.shared;
  const events=recent(state,now),remaining=Math.max(0,c.weekly-events.length);
  for(const n of checks){
    const sameBack=enough.filter(x=>x.key!==n.key&&x.backKey===n.backKey);
    const sameFront=enough.filter(x=>x.key!==n.key&&x.frontKey===n.frontKey);
    if(pool==='chain')n.controls={back:sameBack.length,front:sameFront.length,backBad:sameBack.filter(bad).length,frontBad:sameFront.filter(bad).length};
    n.reason=n.lack??n.guard??(n.ruleFlags.holdQuality?'规则保护':
      blocked?'评价窗口含排除时段':!bad(n)?'未触发低速或波动条件':
      n.score==null?'质量公式计算异常':enough.length<=c.peers?'对照不足':
      common(enough)?'全池共同异常':pool==='chain'&&common(sameBack)?'同后置共同异常':
      pool==='chain'&&common(sameFront)?'同前置共同异常':
      pool==='chain'&&!sameBack.some(healthy)?'缺少同后置健康对照':
      state.cooldown?.[n.key]>now?'质量冷却中':hold);
    if(!n.reason&&enough.filter(x=>x.key!==n.key&&healthy(x)).length<c.peers)n.reason='健康对照不足';
    n.trigger=[n.slow&&'长期低速',n.volatile&&'波动过大',n.ruleFlags.triggerQuality&&'自定义条件'].filter(Boolean).join('、');
  }
  const candidates=checks.filter(n=>!n.reason).sort((a,b)=>
    Number(!!b.ruleFlags.preferQuality)-Number(!!a.ruleFlags.preferQuality)||b.score-a.score||a.key.localeCompare(b.key));
  const chosen=[];
  for(const n of candidates){
    if(chosen.length>=remaining)n.reason='本池周额度已满';
    else if(pool==='chain'&&events.filter(e=>e.back===n.backKey).length+chosen.filter(x=>x.backKey===n.backKey).length>=c.perBack)n.reason='同后置周额度已满';
    else chosen.push(n);
  }
  return {at:now,pool,basis,revision:rules.revision,plan:rules.plan.name,mode:c.mode,settings:c,remaining,checks,
    due:due(state,c,now),next:state.at?state.at+c.interval*DAY:null,selected:chosen.map(n=>n.key),error};
}
export function archiveReview(store,state,review){
  const {at,mode}=review;
  if(!review.jobs)Object.assign(state,{at,mode,retryAt:null});
  const index=store.meta('qualityReviews')??[];
  store.meta('qualityReviews',[review,...index].slice(0,12));
}
export function markReview(store,at,key,reason,applied=false){
  const history=store.meta('qualityReviews')??[];
  const row=history.find(r=>r.at===at)?.checks.find(n=>n.key===key);
  if(row){row.outcome=reason;row.applied=applied;store.meta('qualityReviews',history);}
}
