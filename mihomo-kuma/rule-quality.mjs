import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {activeRules,excludedAt} from './manual-exclusions.mjs';
import {blocksEvaluation} from './exclusion-decisions.mjs';
import {DAY} from './rule-model.mjs';
import {currentRules} from './rule-store.mjs';

const fraction=(rows,predicate)=>rows.filter(predicate).length/rows.length;
const reasonFor=(m,c)=>m.tests<c.samples?'有效测速不足':m.span<c.span?'观测跨度不足':m.age>c.fresh?'测速已过期':null;
export function metrics(samples,c,now){
  const tests=samples.length;
  if(!tests)return {tests,span:0};
  const mean=samples.reduce((sum,r)=>sum+r.mbps,0)/tests;
  const cv=Math.sqrt(samples.reduce((sum,r)=>sum+(r.mbps-mean)**2,0)/tests)/mean;
  return {tests,mean,cv,low:fraction(samples,r=>r.mbps<c.speed),
    span:(samples.at(-1).at-samples[0].at)/DAY,age:(now-samples.at(-1).at)/3600000};
}
// Use the existing Web-owned database strictly as a read-only input. Opening
// QualityStore here would interrupt running download tasks.
export function measurements(store,pool,rows,c,now){
  const location=store.db.location(),file=location&&path.join(path.dirname(location),'quality.sqlite');
  let db;
  const stats=new Map();
  try{
    if(!store.qualityDb&&(!file||!existsSync(file)))return {stats,error:'尚无测速库'};
    const source=store.qualityDb??(db=new DatabaseSync(file,{readOnly:true,timeout:800}));
    if(source.prepare('PRAGMA user_version').get().user_version!==1)return {stats,error:'测速库版本不支持'};
    const exclusions=activeRules(store);
    const query=source.prepare(`SELECT at,mbps FROM samples WHERE target=? AND version=? AND at>=? AND at<=?
      AND mbps>0 AND bytes>0 AND elapsed>0 AND reason IN ('LIMIT','DURATION','EOF') ORDER BY at,id`);
    if(db)db.exec('BEGIN');
    for(const n of rows){
      if(!n.configVersion)continue;
      const start=Math.max(now-c.window*DAY,n.enteredAt??0,n.observationSince??0,n.versionSince??0);
      const valid=query.all(pool+':'+n.key,n.configVersion,start,now)
        .filter(r=>Number.isFinite(r.mbps)&&r.mbps<=1e9&&!excludedAt(exclusions,n,r.at));
      stats.set(n.key,metrics(valid,c,now));
    }
    const good=[...stats.values()].filter(m=>!reasonFor(m,c));
    for(const m of good)m.rank=good.length<2?.5:good.filter(r=>r.mean>m.mean).length/(good.length-1);
    return {stats};
  }catch{return {stats:new Map(),error:'测速库暂不可用'};}
  finally{db?.close();}
}
export function decorate(store,pool,rows,now,rules=currentRules(store)){
  if(!rules.custom)return rows;
  const {stats,error}=rules.usesSpeed?measurements(store,pool,rows,rules.plan[pool],now):{stats:new Map()};
  for(const row of rows){
    const facts=stats.get(row.key);
    Object.assign(row,rules.evaluate(pool,row,facts),{ruleRevision:rules.revision});
    if(error)row.ruleDataError=error;
  }
  return rows;
}
export function filterEntries(rules,pool,keys,node,store,now){
  if(!rules.filtersEntry)return keys;
  const rows=keys.map(node);
  const {stats}=rules.usesSpeed&&store?measurements(store,pool,rows,rules.plan[pool],now):{stats:new Map()};
  return keys.map((key,i)=>({key,flags:rules.evaluate(pool,rows[i],stats.get(rows[i].key)).ruleFlags}))
    .filter(r=>!r.flags.blockEntry).sort((a,b)=>Number(!!b.flags.preferEntry)-Number(!!a.flags.preferEntry)).map(r=>r.key);
}
export const preferExit=(a,b)=>Number(!!b.ruleFlags?.preferExit)-Number(!!a.ruleFlags?.preferExit);
const recent=(state,now)=>(state?.events??[]).filter(e=>e.at>now-7*DAY);
export function due(state,c,now){
  return c.mode!=='off'&&(!state?.at||now>=state.at+c.interval*DAY||state.mode!==c.mode)&&now>=(state?.retryAt??0);
}
export function recordExchange(state,outgoing,now,c,id){
  // Keep identifiers through the cooldown for exclusion withdrawals.
  state.events=(state.events??[]).filter(e=>e.at>now-7*DAY||state.cooldown?.[e.key]>now);
  state.cooldown=Object.fromEntries(Object.entries(state.cooldown??{}).filter(([,until])=>until>now));
  for(const row of outgoing){
    state.events.push({key:row.key,back:row.backKey,at:now,id});
    state.cooldown[row.key]=now+c.cooldown*DAY;
  }
}
export function qualityPlan(store,pool,rows,rules,now,state={},hold=null){
  const c=rules.plan[pool];
  const {stats,error}=measurements(store,pool,rows,c,now);
  const blocked=blocksEvaluation(store,now-c.window*DAY,now);
  const checks=rows.map(n=>{
    const m=stats.get(n.key)??{tests:0,span:0};
    const decision=rules.evaluate(pool,n,m);
    const slow=m.mean<c.speed&&m.low>=c.low,volatile=m.cv>c.cv;
    const lack=error??reasonFor(m,c);
    const score=lack?null:rules.quality[pool]({...m,speedLimit:c.speed,cvLimit:c.cv,lowLimit:c.low});
    const facts=Object.fromEntries(['failureRate','consecutiveIntensity','p95','samples','currentFailureStreak','currentState','sourceName','region','effectiveRegion'].map(k=>[k,n[k]]));
    return {...facts,coverage:n.coverage?.ratio??n.coverage,key:n.key,name:n.name,version:n.configVersion,
      frontKey:n.frontKey,backKey:n.backKey,...m,...decision,slow,volatile,score,lack,
      guard:n.ruleFlags?.protect?'规则保护':n.pinned?'固定保护':n.exclusionActive?'手动排除':n.qualityHold||
        (n.eligible===false?'观察、覆盖或恢复保护':null)};
  });
  const enough=checks.filter(n=>!n.lack&&n.guard!=='手动排除');
  const bad=n=>n.slow||n.volatile;
  const healthy=n=>!bad(n)&&(!n.currentState||n.currentState==='success');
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
    n.trigger=[n.slow&&'长期低速',n.volatile&&'波动过大'].filter(Boolean).join('、');
  }
  const candidates=checks.filter(n=>!n.reason).sort((a,b)=>
    Number(!!b.ruleFlags.preferQuality)-Number(!!a.ruleFlags.preferQuality)||b.score-a.score||a.key.localeCompare(b.key));
  const chosen=[];
  for(const n of candidates){
    if(chosen.length>=remaining)n.reason='本池周额度已满';
    else if(pool==='chain'&&events.filter(e=>e.back===n.backKey).length+chosen.filter(x=>x.backKey===n.backKey).length>=c.perBack)n.reason='同后置周额度已满';
    else chosen.push(n);
  }
  return {at:now,pool,revision:rules.revision,plan:rules.plan.name,mode:c.mode,settings:c,remaining,checks,
    due:due(state,c,now),next:state.at?state.at+c.interval*DAY:null,selected:chosen.map(n=>n.key),error};
}
export function archiveReview(store,state,review){
  const {at,mode}=review;
  Object.assign(state,{at,mode,retryAt:null});
  const index=store.meta('qualityReviews')??[];
  store.meta('qualityReviews',[review,...index].slice(0,12));
}
export function markReview(store,at,key,reason,applied=false){
  const history=store.meta('qualityReviews')??[];
  const row=history.find(r=>r.at===at)?.checks.find(n=>n.key===key);
  if(row){row.outcome=reason;row.applied=applied;store.meta('qualityReviews',history);}
}
