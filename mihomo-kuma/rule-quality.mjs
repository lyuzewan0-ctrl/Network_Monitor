import {compareAction} from './rule-batch.mjs';
import {ruleFacts} from './rule-facts.mjs';
import {downloads,balanced,addressStats} from './quality-data.mjs';
import {stats as summarize,addresses,forSource,exitSource} from './quality-model.mjs';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {activeRules,excludedAt} from './manual-exclusions.mjs';
import {blocksEvaluation} from './exclusion-decisions.mjs';
import {rotationCount} from './pool-capacity.mjs';
import {DAY} from './rule-model.mjs';
import {currentRules} from './rule-store.mjs';

const fraction=(rows,predicate)=>rows.filter(predicate).length/rows.length;
export {rotationCount as qualityCount};

export function metrics(samples,c,now,config,score){
  const s=summarize(samples,config,score);
  const valid=samples.filter(r=>r.outcome!=='invalid');
  const selected=config.zeroFailures?valid:valid.filter(r=>r.outcome==='success');
  const sites=addressStats(samples,config),means=sites.map(x=>x.effectiveAvg).filter(Number.isFinite);
  const worstSite=means.length?Math.min(...means):null,bestSite=means.length?Math.max(...means):null;
  const minSiteTests=config.cross?Math.min(...addresses(config).map(a=>sites.find(s=>s.address===a)?.tests??0)):s.tests;
  return {attempts:s.attempts,worstSite,bestSite,minSiteTests,siteSpread:means.length>1?bestSite-worstSite:null,
    tests:s.tests,mean:s.avg,cv:s.cv,p20:s.p20,downsideCV:s.downsideCV,downloadScore:s.downloadScore,
    low:selected.length?fraction(selected,r=>(r.mbps??0)<(c.ruleMetrics?.speed??5)):null,
    effectiveAvg:s.effectiveAvg,successAvg:s.successAvg,successRate:s.successRate,successes:s.count,
    validFailures:s.validFailures,invalid:s.invalid,inherited:s.inherited,
    zeroFailures:Number(config.zeroFailures),cross:Number(config.cross),addressCount:addresses(config).length,
    balanced:Number(balanced(samples,config)),span:valid.length?(valid.at(-1).at-valid[0].at)/DAY:0,
    age:valid.length?(now-valid.at(-1).at)/3600000:null};
}
// Read the sampler snapshot without starting a second scheduler.
export function measurements(store,pool,rows,c,now,score,custom=false){
  const location=store.db.location(),file=location&&path.join(path.dirname(location),'quality.sqlite');
  let db;
  const stats=new Map();
  try{
    if(!store.qualityDb&&(!file||!existsSync(file)))return {stats,error:'尚无测速库'};
    const source=store.qualityDb??(db=new DatabaseSync(file,{readOnly:true,timeout:800}));
    if(db)db.exec('BEGIN');
    const start=now-c.window*DAY,data=downloads(source,start,now);
    if(!data.full)return {stats,error:'测速库版本不支持'};
    const exact=!!(custom&&c.ruleMetrics?.exact);
    const config=exact?{...data.config,zeroFailures:false,cross:false}:custom?data.config:{...data.config,zeroFailures:true};
    const exclusions=activeRules(store);
    for(const n of rows){
      if(!n.configVersion)continue;
      const from=Math.max(start,n.enteredAt??0,n.observationSince??0);
      const attempts=data.forNode(pool+':'+n.key,n,from,now)
        .filter(r=>!excludedAt(exclusions,n,r.at));
      if(!exact){
        stats.set(n.key,metrics(attempts,c,now,forSource(config,exitSource(n)),score));
        continue;
      }
      // Only pre-existing fields use the old rule's success-only scope.
      const previous=data.forNode(pool+':'+n.key,n,Math.max(from,n.versionSince??0),now,true)
        .filter(r=>r.outcome==='success'&&!excludedAt(exclusions,n,r.at));
      const {p20,downsideCV,downloadScore}=summarize(attempts,config,score);
      stats.set(n.key,{...metrics(previous,c,now,config,score),p20,downsideCV,downloadScore});
    }
    const good=[...stats.values()].filter(m=>m.tests>=c.samples);
    for(const m of good)m.rank=good.length<2?.5:good.filter(r=>r.mean>m.mean).length/(good.length-1);
    return {stats,reusable:data.config.zeroFailures&&!c.ruleMetrics?.exact,basis:{ranking:true,revision:data.revision,cross:config.cross,zeroFailures:config.zeroFailures}};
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
// Older builds used the same map for custom jobs and a built-in cooldown.
// Only explicitly configured job cooldowns still apply.
export function normalizeQuality(state){
  if(!state||state.ranking)return;
  const custom=new Set((state.events??[]).filter(e=>e.rule).map(e=>e.key));
  if(state.cooldown)state.cooldown=Object.fromEntries(Object.entries(state.cooldown).filter(([k])=>custom.has(k)));
  if(!state.jobAt&&state.todo)state.todo=[];
  state.ranking=true;
}
export function due(state,c,now){
  return c.mode!=='off'&&(!state?.at||now>=state.at+c.interval*DAY)&&now>=(state?.retryAt??0);
}
export function recordExchange(state,outgoing,now,c,id){
  // Retain exchange IDs for exclusion withdrawals, never as a budget.
  normalizeQuality(state);
  state.events=(state.events??[]).filter(e=>e.at>now-7*DAY||state.cooldown?.[e.key]>now);
  state.cooldown=Object.fromEntries(Object.entries(state.cooldown??{}).filter(([,until])=>until>now));
  for(const row of outgoing){
    const exchange=c.exchanges?.[row.key];
    state.events.push({key:row.key,back:row.backKey,at:now,id,rule:exchange?.id});
    if(exchange?.cooldown)state.cooldown[row.key]=now+exchange.cooldown*3600000;
  }
}
export function qualityPlan(store,pool,rows,rules,now,state={},hold=null,run,capacity=rows.length){
  const c=rules.plan[pool];
  const data=measurements(store,pool,rows,c,now,rules.quality[pool]),{stats,basis}=data;
  const ids=run?.ids??[],preview=!!(run?.preview||rules.simulate);
  const {decisions,error:failure}=ruleFacts(store,pool,rows,now,rules,{data:data.reusable?data:null,state,preview,jobs:ids,explain:!!rules.simulate});
  const requiresSpeed=rules.rules.some(r=>r.speed&&['all',pool].includes(r.scope)&&(preview||r.run.mode==='auto')&&(!rules.jobs.includes(r)||ids.includes(r.id)));
  const error=ids.length&&!requiresSpeed?null:data.error??failure;
  const blocked=blocksEvaluation(store,now-c.window*DAY,now);
  const checks=rows.map((n,i)=>{
    const m=stats.get(n.key)??{tests:0,span:0};
    const decision=decisions[i];
    const lack=error??(m.tests<c.samples?'有效测速不足':null);
    const score=m.downloadScore??null;
    const facts=Object.fromEntries(['avgLatency','latencySD','availability','failureMinutes','onlineMinutes','frontName','backName','failureRate','consecutiveIntensity','p95','samples','currentFailureStreak','currentState','sourceName','region','effectiveRegion'].map(k=>[k,n[k]]));
    return {...facts,coverage:n.coverage?.ratio??n.coverage,key:n.key,name:n.name,version:n.configVersion,
      frontKey:n.frontKey,backKey:n.backKey,...m,...decision,score,lack,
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
    return {at:now,pool,basis,revision:rules.revision,plan:rules.plan.name,planId:rules.plan.id,mode:preview?'preview':'auto',settings:c,
      jobs:ids,hours,remaining:null,checks,selected:chosen.map(n=>n.key),error};
  }
  const count=rotationCount(capacity,c.percent);
  for(const n of checks){
    n.reason=n.guard??n.lack??(n.ruleFlags.holdQuality?'规则保护':
      blocked?'评价窗口含排除时段':n.score==null?'质量公式计算异常':hold);
  }
  const ranked=checks.filter(n=>!n.lack&&n.score!=null)
    .sort((a,b)=>a.score-b.score||a.key.localeCompare(b.key));
  const selected=[];
  for(const [i,n] of ranked.entries()){
    n.bottomRank=i+1;
    if(n.reason)continue;
    if(selected.length>=count){n.reason='本轮名额外';continue;}
    n.trigger='下载质量末位';
    selected.push(n.key);
  }
  const next=c.mode==='off'?null:Math.max(state.retryAt??0,
    state.at?state.at+c.interval*DAY:now);
  return {at:now,pool,basis,revision:rules.revision,plan:rules.plan.name,planId:rules.plan.id,mode:c.mode,settings:c,capacity,count,checks,
    due:due(state,c,now),next,selected,error,hold:blocked?'评价窗口含排除时段':hold};
}
export function archiveReview(store,state,review){
  normalizeQuality(state);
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
