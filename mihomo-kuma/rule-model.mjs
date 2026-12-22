import {NORMAL_PERCENT} from './pool-capacity.mjs';
import {downloadFormula} from './quality-model.mjs';
import {triggers,timing,options,relative,evaluator,events} from './rule-batch.mjs';
import {formula} from './rule-formula.mjs';

export const DAY=86400000;
export const pools=['ordinary','chain'];
export const defaults={
  // label, default, min, max, step
  interval:['轮换周期（天）',4,1,90,1],window:['统计窗口（天）',7,1,90,1],
  percent:['每轮轮出（%）',5,.1,100,.1],samples:['最少有效测速',5,1,500,1]
};
export const actions={rotate:'等量轮换',record:'仅记录',preferSelect:'优先自动优选',blockSelect:'排除自动优选',tag:'添加标签',protect:'保护轮出',preferExit:'优先轮出',blockEntry:'禁止轮入',
  preferEntry:'优先轮入',holdEarly:'禁止提前轮出',holdExplore:'保护探索后置',blockExport:'排除导出',
  preferExport:'优先导出',holdQuality:'禁止质量轮出'};
export const fields={key:'成员标识',protocol:'协议',operator:'出口运营商',asn:'出口 ASN',residential:'住宅 IP（1 是）',broadcast:'广播 IP（1 是）',fraudScore:'IP 信誉风险',exitIP:'已核验出口 IP',ipVersion:'出口 IP 版本',city:'出口城市',
  frontKey:'前置标识',backKey:'后置标识',frontName:'前置名称',backName:'后置名称',frontRisk:'同前置其他路径平均风险',backRisk:'同后置其他路径平均风险',
  availability:'可用率',avgLatency:'平均延迟 ms',latencySD:'延迟标准差 ms',failureMinutes:'连续失败分钟',onlineMinutes:'连续在线分钟',
  residenceHours:'在池小时',cooldownHours:'剩余冷却小时',observing:'观察期内（1 是）',fixed:'固定（1 是）',qualified:'窗口有效观察（1 是）',
  attempts:'测速总次数',worstSite:'最低站点有效均速',bestSite:'最高站点有效均速',siteSpread:'站点有效均速极差',minSiteTests:'单站最少有效次数',
  percentile:'排序指标百分位',deltaMean:'排序指标减均值',deltaMedian:'排序指标减中位数',riskScore:'风险分',failureRate:'失败率',consecutiveIntensity:'连续失败强度',p95:'P95 毫秒',
  samples:'有效检测',currentFailureStreak:'连续失败',coverage:'窗口覆盖率',p20:'P20 Mbps',downsideCV:'下行波动率',downloadScore:'下载质量分',mean:'均速 Mbps',effectiveAvg:'有效均速 Mbps',successAvg:'成功均速 Mbps',
  successRate:'测速成功率',successes:'测速成功次数',validFailures:'有效测速失败次数',invalid:'无效测速次数',
  cross:'交叉测速（1 开 0 关）',zeroFailures:'失败计零（1 开 0 关）',addressCount:'启用地址数',balanced:'地址样本均衡（1 是 0 否）',cv:'波动 CV',
  low:'低速占比',rank:'慢速百分位（最慢为 1）',tests:'有效测速',span:'跨度（天）',age:'最近测速距今（小时）',
  region:'地区',name:'名称',sourceName:'来源',currentState:'检测状态',tag:'标签'};
export const strings=['key','frontName','backName','frontKey','backKey','protocol','operator','exitIP','city','region','name','sourceName','currentState','tag'];
const numbers=Object.keys(fields).filter(k=>!strings.includes(k));
const qualityNames=['mean','p20','downsideCV','cv','tests','attempts','successes','validFailures','invalid','successRate','effectiveAvg','successAvg'];
const speedFields=[...qualityNames,'downloadScore','worstSite','bestSite','siteSpread','minSiteTests','cross','zeroFailures','addressCount','balanced','low','rank','span','age'];
const riskNames=['riskScore','failureRate','consecutiveIntensity','p95','samples','currentFailureStreak','coverage'];
export const system=[
 ['风险评分','按原窗口和连续失败二次惩罚计分。可覆盖公式，缺数据或计算异常时回退。'],
 ['准入与轮换','沿用原 FIFO、地区名额、固定保护、观察期、手动排除和有效覆盖。'],
 ['持续故障提前轮出','沿用连续失败与健康对照。仅允许加严，和常规轮换共用名额。'],
 ['链式探索','保留独立分组、组合锁定、探索深度、历史记忆和前置复核。'],
 ['配置导出','叠加在原有成员条件上。固定成员冲突时报错，保留预览和发布校验。'],
 ['下载质量','两池独立，默认自动轮换。按下载质量分从低到高轮出，替补须通过复核。']
];
const baseRisk='100 * (0.4 * failureRate + 0.6 * consecutiveIntensity)';
export function defaultPlan(){
  const config=()=>({mode:'auto',formula:downloadFormula,...Object.fromEntries(Object.entries(defaults).map(([k,d])=>[k,d[1]]))});
  return {id:'default',name:'系统默认',enabled:true,parameters:[],risk:baseRisk,normal:true,early:true,explore:true,
    normalPercent:NORMAL_PERCENT,chainNormalPercent:NORMAL_PERCENT,minFailures:30,batch:5,ordinary:config(),chain:config(),rules:[]};
}
export const defaultBook=()=>({revision:0,active:'default',plans:[defaultPlan()]});
function valid(ok){if(!ok)throw Error('INVALID_RULES');}
const label=s=>typeof s==='string'&&s===s.trim()&&s.length>0&&s.length<=48&&!/[\u0000-\u001f<>]/.test(s);
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
function shape(o,fields){
  valid(o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===fields.length&&fields.every(k=>Object.hasOwn(o,k)));
}
function condition(node,depth,tagging,budget,params,names,used){
  valid(node&&depth<5&&++budget.count<=64);
  const not=Object.hasOwn(node,'not');
  if(not)valid(typeof node.not==='boolean');
  const wrap=f=>env=>{
    const v=f(env);
    return v==null?null:node.not?!v:v;
  };
  if(node.items){
    shape(node,['join','items',...(not?['not']:[])]);
    valid(['all','any'].includes(node.join)&&Array.isArray(node.items)&&node.items.length>0);
    const parts=node.items.map(n=>condition(n,depth+1,tagging,budget,params,names,used));
    return wrap(env=>{
      const values=parts.map(f=>f(env)),target=node.join==='any';
      return values.includes(target)?target:values.includes(null)?null:!target;
    });
  }
  shape(node,['field','op','value',...(not?['not']:[])]);
  const {field:k,op,value}=node;
  valid(Object.hasOwn(fields,k)||names.includes(k));
  used.add(k);
  const text=strings.includes(k);
  const v=!text&&typeof value==='string'&&Object.hasOwn(params,value)?params[value]:value;
  if(k==='tag'){
    valid(!tagging&&['has','lacks'].includes(op)&&label(v));
    return wrap(env=>env.tags.includes(v)===(op==='has'));
  }
  if(['missing','present'].includes(op)){
    valid(value===null);
    return wrap(env=>(env[k]==null)===(op==='missing'));
  }
  const scalar=x=>text?typeof x==='string'&&x.length>0&&x.length<=160&&x.trim()===x&&!/[\u0000-\u001f<>]/.test(x):Number.isFinite(x)&&Math.abs(x)<=1e9;
  if(op==='in'||op==='between'){
    valid(Array.isArray(v)&&integer(v.length,1,32)&&v.every(scalar));
    if(op==='between')valid(!text&&v.length===2&&v[0]<=v[1]);
  }else valid(scalar(v)&&(text?['eq','ne','contains']:['gt','ge','lt','le','eq','ne']).includes(op));
  return wrap(env=>{
    const a=env[k];
    if(text?typeof a!=='string':!Number.isFinite(a))return null;
    switch(op){
      case 'in':return v.includes(a);
      case 'between':return a>=v[0]&&a<=v[1];
      case 'gt':return a>v;
      case 'ge':return a>=v;
      case 'lt':return a<v;
      case 'le':return a<=v;
      case 'eq':return a===v;
      case 'ne':return a!==v;
      case 'contains':return a.includes(v);
    }
  });
}
// v1/v2 formulas measured badness in the opposite direction. Require
// explicit consent before running automatic exchanges under the new policy.
function upgradePool(plan,pool){
  const c=plan[pool];
  if(!c||!Object.hasOwn(c,'weekly')||Object.hasOwn(c,'percent'))return;
  shape(c,['mode','formula','interval','window','samples','span','speed','low','cv','weekly','cooldown','shared','peers','fresh',
    ...(pool==='chain'?['perBack']:[]),...(Object.hasOwn(c,'basis')?['basis']:[])]);
  valid(['off','preview','auto'].includes(c.mode));
  const next=defaultPlan()[pool];
  next.mode=c.mode==='off'?'off':'preview';
  if(c.interval!==7)next.interval=c.interval;
  if(c.samples!==8)next.samples=c.samples;
  next.window=c.window;
  // Preserve the inputs of existing custom tags, guards and export rules.
  if((plan.rules?.length||plan.scores?.length)&&(c.basis!=='unified'||c.speed!==5))
    next.ruleMetrics={exact:c.basis!=='unified',speed:c.speed};
  plan[pool]=next;
}
export function compilePlan(plan){
  for(const key of ['normalPercent','chainNormalPercent']){
    if(plan&&typeof plan==='object'&&!Object.hasOwn(plan,key))plan[key]=NORMAL_PERCENT;
    const n=plan?.[key];
    valid(Number.isFinite(n)&&n>=.1&&n<=100&&Math.abs(n*10-Math.round(n*10))<1e-6);
  }
  shape(plan,[...Object.keys(defaultPlan()),...(Object.hasOwn(plan,'scores')?['scores']:[])]);
  valid(!Object.hasOwn(plan,'scores')||Array.isArray(plan.scores)&&plan.scores.length<=12);
  valid(typeof plan.id==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(plan.id)&&label(plan.name));
  for(const k of ['enabled','normal','early','explore'])valid(typeof plan[k]==='boolean');
  valid(integer(plan.minFailures,30,1440)&&integer(plan.batch,1,5));
  valid(Array.isArray(plan.parameters)&&plan.parameters.length<=16);
  const params=Object.create(null);
  for(const entry of plan.parameters){
    shape(entry,['name','value']);
    valid(typeof entry.name==='string'&&/^p_[A-Za-z0-9_]{1,24}$/.test(entry.name)&&!Object.hasOwn(params,entry.name));
    valid(Number.isFinite(entry.value)&&Math.abs(entry.value)<=1e9);
    params[entry.name]=entry.value;
  }
  const bind=(text,names)=>{
    const fn=formula(text,[...names,...Object.keys(params)]);
    return facts=>fn({...facts,...params});
  };
  const risk=bind(plan.risk,riskNames),quality={};
  for(const pool of pools){
    upgradePool(plan,pool);
    const c=plan[pool];
    shape(c,[...Object.keys(defaultPlan()[pool]),...(Object.hasOwn(c,'ruleMetrics')?['ruleMetrics']:[])]);
    if(Object.hasOwn(c,'ruleMetrics')){
      shape(c.ruleMetrics,['exact','speed']);
      valid(typeof c.ruleMetrics.exact==='boolean'&&Number.isFinite(c.ruleMetrics.speed)&&c.ruleMetrics.speed>0);
    }
    valid(['off','preview','auto'].includes(c.mode));
    for(const [k,[,,min,max,step]] of Object.entries(defaults)){
      valid(Number.isFinite(c[k])&&c[k]>=min&&c[k]<=max&&Math.abs(c[k]/step-Math.round(c[k]/step))<1e-6);
    }
    const calculate=bind(c.formula,qualityNames);
    quality[pool]=m=>m.tests===0?null:m.successes===0?0:calculate(m);
  }
  valid(Array.isArray(plan.rules)&&plan.rules.length<=48);
  const names=[],scoreFields=numbers.filter(k=>!relative.includes(k));
  const scores=(plan.scores??[]).map(s=>{
    shape(s,['name','label','formula']);
    valid(typeof s.name==='string'&&/^s_[a-zA-Z0-9_]{1,24}$/.test(s.name)&&!names.includes(s.name)&&label(s.label));
    names.push(s.name);
    return {...s,fn:bind(s.formula,scoreFields)};
  });
  const ids=new Set();
  const rules=plan.rules.map((r,order)=>{
    const obsolete=['triggerQuality','preferQuality'].includes(r.action);
    const modern=Object.hasOwn(r,'run');
    shape(r,['name','enabled','scope','when','action','tag',...(modern?['id','run']:[])]);
    valid(label(r.name)&&typeof r.enabled==='boolean'&&[...pools,'all'].includes(r.scope)&&(obsolete||Object.hasOwn(actions,r.action)));
    valid(r.action==='tag'?label(r.tag):r.tag==='');
    const allowed=timing[r.action]??['before'];
    const o=modern?r.run:{...options,mode:'auto',trigger:allowed[0]};
    if(modern){
      valid(typeof r.id==='string'&&/^[a-zA-Z0-9_-]{1,48}$/.test(r.id)&&!ids.has(r.id));
      ids.add(r.id);
      shape(o,Object.keys(options));
      valid(['preview','auto','off'].includes(o.mode)&&allowed.includes(o.trigger));
      valid(integer(o.hours,0,336)&&integer(o.every,1,8760)&&integer(o.weekday,0,6)&&typeof o.time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(o.time));
      valid(o.sort===''||scoreFields.includes(o.sort)||names.includes(o.sort));
      valid(['asc','desc'].includes(o.direction)&&typeof o.percent==='boolean'&&integer(o.take,0,o.percent?100:5000));
      valid(integer(o.priority,0,999)&&integer(o.cooldown,0,4320)&&integer(o.limit,0,5000));
      if(r.action==='rotate')valid(o.sort!==''&&integer(o.limit,1,30));
    }else valid(!['rotate','record','preferSelect','blockSelect'].includes(r.action));
    const used=new Set();
    const test=condition(r.when,0,r.action==='tag',{count:0},params,names,used);
    valid(o.sort||!relative.some(k=>used.has(k)));
    used.add(o.sort);
    const variables=[...used,...scores.filter(s=>used.has(s.name)).flatMap(s=>s.formula.match(/[a-zA-Z][a-zA-Z0-9_]*/g)??[])];
    const speed=variables.some(k=>speedFields.includes(k));
    const connection=variables.some(k=>[...riskNames,'availability','avgLatency','latencySD','failureMinutes','onlineMinutes','qualified','frontRisk','backRisk'].includes(k));
    return {...r,enabled:r.enabled&&!obsolete,order,run:o,test,speed,connection};
  }).filter(r=>r.enabled&&r.run.mode!=='off');
  valid(new Set(rules.filter(r=>r.connection&&r.run.hours).map(r=>r.run.hours)).size<=4);
  valid(new Set(rules.filter(r=>r.speed&&r.run.hours).map(r=>r.run.hours)).size<=8);
  const batch=evaluator({rules,risk:plan.risk===baseRisk?null:risk,scores,actions});
  const evaluate=(pool,row,stats={})=>batch(pool,[row],{facts:()=>stats})[0];
  const usesSpeed=rules.some(r=>r.speed)||scores.some(s=>s.formula.match(/[a-zA-Z][a-zA-Z0-9_]*/g)?.some(k=>speedFields.includes(k)));
  const jobs=rules.filter(r=>events.includes(r.run.trigger));
  const live=rules.filter(r=>r.run.mode==='auto'&&!jobs.includes(r));
  const filtersEntry=live.some(r=>['preferEntry','blockEntry'].includes(r.action));
  const filtersExport=live.some(r=>['blockExport','preferExport','blockSelect','preferSelect'].includes(r.action));
  return {plan,evaluate,batch,rules,jobs,quality,usesSpeed,filtersEntry,filtersExport,custom:live.length>0||scores.length>0||plan.risk!==baseRisk};
}
export function validateBook(book){
  shape(book,['active','plans','revision']);
  valid(integer(book.revision,0,Number.MAX_SAFE_INTEGER)&&Array.isArray(book.plans)&&integer(book.plans.length,1,12));
  book.plans.forEach(compilePlan);
  valid(new Set(book.plans.map(p=>p.id)).size===book.plans.length&&book.plans.some(p=>p.id===book.active));
  valid(Buffer.byteLength(JSON.stringify(book))<=120000);
  return book;
}
export function basicNotice(policy,pool){
  const plan=policy.plan,custom=policy.jobs.some(r=>r.run.mode==='auto'&&r.action==='rotate'&&['all',pool].includes(r.scope));
  return [!plan.normal&&'方案已停用常规轮换',custom&&'独立轮换规则仍按各自周期和窗口评价'].filter(Boolean).join('。');
}
export function engine(book){
  const plan=book.plans.find(p=>p.id===book.active);
  if(plan.enabled)return {...compilePlan(plan),revision:book.revision};
  const fallback=defaultPlan();
  // A disabled saved plan must not activate automatic exchanges.
  fallback.ordinary.mode=fallback.chain.mode='preview';
  return {...compilePlan(fallback),revision:book.revision};
}
export const schema={version:3,triggers,timing,options,relative,system,fields,strings,actions,defaults,riskNames,qualityNames,template:defaultPlan()};
