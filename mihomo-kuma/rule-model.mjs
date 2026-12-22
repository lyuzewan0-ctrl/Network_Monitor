import {formula} from './rule-formula.mjs';

export const DAY=86400000;
export const pools=['ordinary','chain'];
export const defaults={
  // label, default, min, max, step
  interval:['评价周期（天）',7,1,90,1],window:['测速窗口（天）',7,1,90,1],
  samples:['最少有效测速',8,2,500,1],span:['最短跨度（天）',4,0.25,89,.25],
  speed:['低速线（Mbps）',5,.1,10000,.1],low:['低速占比下限',.6,.01,1,.01],
  cv:['波动 CV 上限',.8,.01,10,.01],weekly:['每 7 天最多轮出',3,0,30,1],
  cooldown:['冷却（天）',14,1,180,1],shared:['共同异常占比',.7,.5,1,.01],
  peers:['最少同池对照',2,1,20,1],fresh:['测速有效期（小时）',48,1,2160,1]
};
export const actions={tag:'添加标签',protect:'保护轮出',preferExit:'优先轮出',blockEntry:'禁止轮入',
  preferEntry:'优先轮入',holdEarly:'禁止提前轮出',holdExplore:'保护探索后置',blockExport:'排除导出',
  preferExport:'优先导出',triggerQuality:'触发质量轮出评价',preferQuality:'优先质量轮出',holdQuality:'禁止质量轮出'};
export const fields={riskScore:'风险分',failureRate:'失败率',consecutiveIntensity:'连续失败强度',p95:'P95 毫秒',
  samples:'有效检测',currentFailureStreak:'连续失败',coverage:'窗口覆盖率',mean:'所选均速 Mbps',effectiveAvg:'有效均速 Mbps',successAvg:'成功均速 Mbps',
  successRate:'测速成功率',successes:'测速成功次数',validFailures:'有效测速失败次数',invalid:'无效测速次数',
  cross:'交叉测速（1 开 0 关）',zeroFailures:'失败计零（1 开 0 关）',addressCount:'启用地址数',balanced:'地址样本均衡（1 是 0 否）',cv:'波动 CV',
  low:'低速占比',rank:'慢速百分位（最慢为 1）',tests:'有效测速',span:'跨度（天）',age:'最近测速距今（小时）',
  region:'地区',name:'名称',sourceName:'来源',currentState:'检测状态',tag:'标签'};
export const strings=['region','name','sourceName','currentState','tag'];
const numbers=Object.keys(fields).filter(k=>!strings.includes(k));
const qualityNames=['effectiveAvg','successAvg','successRate','successes','validFailures','invalid','cross','zeroFailures','addressCount','balanced','mean','cv','low','rank','tests','span','age','speedLimit','cvLimit','lowLimit'];
const riskNames=['riskScore','failureRate','consecutiveIntensity','p95','samples','currentFailureStreak','coverage'];
export const system=[
 ['风险评分','按原窗口和连续失败二次惩罚计分。可覆盖公式，缺数据或计算异常时回退。'],
 ['准入与轮换','沿用原 FIFO、地区名额、固定保护、观察期、手动排除和有效覆盖。'],
 ['持续故障提前轮出','沿用连续失败与健康对照。仅允许加严，和常规轮换共用名额。'],
 ['链式探索','保留独立分组、组合锁定、探索深度、历史记忆和前置复核。'],
 ['配置导出','叠加在原有成员条件上。固定成员冲突时报错，保留预览和发布校验。'],
 ['下载质量','两池独立，默认只模拟。共同异常、证据不足或没有可验证替补时保留。']
];
const baseRisk='100 * (0.4 * failureRate + 0.6 * consecutiveIntensity)';
const baseQuality='cv / cvLimit + rank + max(0, 1 - mean / speedLimit)';
export function defaultPlan(){
  const config=()=>({mode:'preview',basis:'unified',formula:baseQuality,...Object.fromEntries(Object.entries(defaults).map(([k,d])=>[k,d[1]]))});
  return {id:'default',name:'系统默认',enabled:true,parameters:[],risk:baseRisk,normal:true,early:true,explore:true,
    minFailures:30,batch:5,ordinary:config(),chain:{...config(),perBack:1},rules:[]};
}
export const defaultBook=()=>({revision:0,active:'default',plans:[defaultPlan()]});
function valid(ok){if(!ok)throw Error('INVALID_RULES');}
const label=s=>typeof s==='string'&&s===s.trim()&&s.length>0&&s.length<=48&&!/[\u0000-\u001f<>]/.test(s);
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
function shape(o,fields){
  valid(o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===fields.length&&fields.every(k=>Object.hasOwn(o,k)));
}
function condition(node,depth,tagging,budget,params){
  valid(depth<5&&++budget.count<=64);
  if(node?.items){
    shape(node,['join','items']);
    valid(['all','any'].includes(node.join)&&Array.isArray(node.items)&&node.items.length>0);
    const parts=node.items.map(n=>condition(n,depth+1,tagging,budget,params));
    return env=>node.join==='all'?parts.every(f=>f(env)):parts.some(f=>f(env));
  }
  shape(node,['field','op','value']);
  const {field:k,op,value}=node;
  const v=!strings.includes(k)&&typeof value==='string'&&Object.hasOwn(params,value)?params[value]:value;
  valid(Object.hasOwn(fields,k));
  if(k==='tag'){
    valid(!tagging&&['has','lacks'].includes(op)&&label(v));
    return env=>env.tags.includes(v)===(op==='has');
  }
  if(strings.includes(k))valid(label(v)&&['eq','ne','contains'].includes(op));
  else valid(Number.isFinite(v)&&Math.abs(v)<=1e9&&['gt','ge','lt','le','eq','ne'].includes(op));
  return env=>{
    const a=env[k];
    if(a==null||typeof a!==typeof v)return false;
    switch(op){
      case 'gt':return a>v;
      case 'ge':return a>=v;
      case 'lt':return a<v;
      case 'le':return a<=v;
      case 'eq':return a===v;
      case 'ne':return a!==v;
      case 'contains':return a.includes(v);
    }
  };
}
export function compilePlan(plan){
  shape(plan,Object.keys(defaultPlan()));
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
    const c=plan[pool];
    shape(c,Object.keys(defaultPlan()[pool]).filter(k=>k!=='basis'||Object.hasOwn(c,k)));
    valid(!Object.hasOwn(c,'basis')||['unified','legacy'].includes(c.basis));
    valid(['off','preview','auto'].includes(c.mode)&&c.span<c.window);
    for(const [k,[,,min,max,step]] of Object.entries(defaults)){
      valid(Number.isFinite(c[k])&&c[k]>=min&&c[k]<=max&&Math.abs(c[k]/step-Math.round(c[k]/step))<1e-6);
    }
    if(pool==='chain')valid(integer(c.perBack,1,30));
    quality[pool]=bind(c.formula,qualityNames);
  }
  valid(Array.isArray(plan.rules)&&plan.rules.length<=48);
  const rules=plan.rules.map(r=>{
    shape(r,['name','enabled','scope','when','action','tag']);
    valid(label(r.name)&&typeof r.enabled==='boolean'&&[...pools,'all'].includes(r.scope)&&Object.hasOwn(actions,r.action));
    valid(r.action==='tag'?label(r.tag):r.tag==='');
    return {...r,test:condition(r.when,0,r.action==='tag',{count:0},params)};
  }).filter(r=>r.enabled);
  const evaluate=(pool,row,stats={})=>{
    const tags=[],hits=[],flags={};
    const env={...row,...stats,coverage:row.coverage?.ratio??row.coverage,region:row.effectiveRegion??row.region,tags};
    const base=row.baseRisk??row.riskScore;
    env.riskScore=base;
    if(base!=null&&plan.risk!==baseRisk){
      const value=risk(env);
      if(value==null||value<0||value>1e9)hits.push('公式无有效结果，使用系统评分');
      else env.riskScore=value;
    }
    // Acyclic two-pass evaluation. Tags cannot depend on tags.
    for(const tagging of [true,false])for(const rule of rules){
      if((rule.action==='tag')!==tagging||!['all',pool].includes(rule.scope)||!rule.test(env))continue;
      if(tagging){if(!tags.includes(rule.tag))tags.push(rule.tag);}
      else flags[rule.action]=true;
      hits.push(rule.name+' · '+actions[rule.action]+(tagging?' '+rule.tag:''));
    }
    if(flags.protect){delete flags.preferExit;flags.holdQuality=true;flags.holdEarly=true;flags.holdExplore=true;}
    if(flags.holdQuality)delete flags.preferQuality;
    if(flags.blockEntry)delete flags.preferEntry;
    return {baseRisk:base,riskScore:env.riskScore,ruleTags:tags,ruleHits:hits,ruleFlags:flags};
  };
  const needsSpeed=n=>n.items?n.items.some(needsSpeed):qualityNames.includes(n.field);
  const usesSpeed=rules.some(r=>needsSpeed(r.when));
  const filtersEntry=rules.some(r=>['preferEntry','blockEntry'].includes(r.action));
  const filtersExport=rules.some(r=>['blockExport','preferExport'].includes(r.action));
  return {plan,evaluate,quality,usesSpeed,filtersEntry,filtersExport,custom:rules.length>0||plan.risk!==baseRisk};
}
export function validateBook(book){
  shape(book,['active','plans','revision']);
  valid(integer(book.revision,0,Number.MAX_SAFE_INTEGER)&&Array.isArray(book.plans)&&integer(book.plans.length,1,12));
  book.plans.forEach(compilePlan);
  valid(new Set(book.plans.map(p=>p.id)).size===book.plans.length&&book.plans.some(p=>p.id===book.active));
  valid(Buffer.byteLength(JSON.stringify(book))<=120000);
  return book;
}
export function engine(book){
  const plan=book.plans.find(p=>p.id===book.active);
  return {...compilePlan(plan.enabled?plan:defaultPlan()),revision:book.revision};
}
export const schema={system,fields,strings,actions,defaults,riskNames,qualityNames,template:defaultPlan()};
