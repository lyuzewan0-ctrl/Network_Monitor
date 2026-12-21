import {clients,clientFor} from './export-clients.mjs';
import {digest} from './core.mjs';
import {RANKING_POLICY} from './stability-analysis.mjs';

export const DEFAULT_POLICY = Object.freeze({
  type:'fallback', url:'https://www.gstatic.com/generate_204', interval:300,
  timeout:5000, tolerance:50, strategy:'consistent-hashing',
  minWeight:0.5, maxWeight:1.5, weightStep:0.05, overrides:Object.freeze({})
});

export const supportedType = (target,type,ordinary=false) =>
  Object.hasOwn(clients,target) && clientFor(target,ordinary).policies.includes(type);

export function normalizePolicy(target,input={},ordinary=false) {
  const invalid = () => { throw Error('EXPORT_INVALID_SETTINGS'); };
  const record = o => o && typeof o==='object' && !Array.isArray(o);
  if(!Object.hasOwn(clients,target) || !record(input) ||
     Object.keys(input).some(key=>!Object.hasOwn(DEFAULT_POLICY,key))) invalid();
  const p={...DEFAULT_POLICY,...input};
  if(!supportedType(target,p.type,ordinary) ||
     !['consistent-hashing','round-robin','sticky-sessions'].includes(p.strategy)) invalid();
  if(typeof p.url!=='string' || p.url.length>2048 || !/^https?:\/\/[^\s\\]+$/i.test(p.url)) invalid();
  let url;
  try { url=new URL(p.url); } catch { invalid(); }
  if(url.username || url.password) invalid();
  for(const [key,min,max] of [['interval',1,86400],['timeout',100,60000],['tolerance',0,60000]]){
    if(!Number.isInteger(p[key]) || p[key]<min || p[key]>max) invalid();
  }
  for(const n of [p.minWeight,p.maxWeight,p.weightStep]){
    if(!Number.isFinite(n) || n<0.01 || n>10 || Number(n.toFixed(3))!==n) invalid();
  }
  if(p.weightStep>Number((p.maxWeight-p.minWeight).toFixed(3))) invalid();
  if(!record(p.overrides) || Object.keys(p.overrides).length>2000) invalid();
  for(const [key,type] of Object.entries(p.overrides)){
    if(!key || key.length>200 || /[\x00-\x1f]/.test(key) || !supportedType(target,type,ordinary)) invalid();
  }
  return {...p,overrides:{...p.overrides}};
}

// riskScore is an unbounded, lower-is-better quadratic failure penalty, not a
// percentage. Use an absolute scale so another path joining or leaving the
// group cannot change a retained member's factor. Round in integer milliunits.
export function policyWeight(score,p,source='chain') {
  if(!Number.isFinite(score) || score<0) return p.minWeight;
  const low=Math.round(p.minWeight*1000), high=Math.round(p.maxWeight*1000);
  const step=Math.round(p.weightStep*1000);
  const cap=source==='front'?Math.floor((high-low)/2):high-low;
  const gain=cap/(1+score),nearest=Math.min(cap,step*Math.round(gain/step));
  // Retain the exact upper bound even if the step does not divide the range.
  return (low+(cap-gain<Math.abs(nearest-gain)?cap:nearest))/1000;
}

// Reuse the monitor's history eligibility. A qualified ordinary front can
// supply a cautious prior only for a path outside the measured matrix.
export function pathEvidence(stats,version,current,p) {
  const latest=stats?.currentVersion;
  const valid=stats?.configVersion===version && stats?.rankingEligible===true &&
    !stats.exclusionActive && stats.samples>=RANKING_POLICY.minSamples &&
    (!latest || latest.configVersion===version && latest.state==='verified') &&
    Number.isFinite(stats.riskScore) && stats.riskScore>=0;
  const source=valid?(current?'chain':'front'):'unrated';
  const score=valid?stats.riskScore:null;
  return {policyScore:score,policySource:source,policyWeight:policyWeight(score,p,source)};
}

export const pathSuffix=id=>'-'+digest(['path-policy-v1',id]).slice(0,12);
export const comparePolicy=(a,b)=>b.policyWeight-a.policyWeight ||
  Number(a.policyScore==null)-Number(b.policyScore==null) || a.id.localeCompare(b.id);

export function buildPolicyGroup(name,backKey,rows,pathNames,settings,legacy=false) {
  const p=settings.policy;
  const type=Object.hasOwn(p.overrides,backKey)?p.overrides[backKey]:p.type;
  const ranked=settings.independent&&Object.hasOwn(settings.pathRules,backKey)&&settings.pathRules[backKey].by==='latency';
  const latencies=new Map(rows.map(r=>[r.id,r.p95??Infinity]));
  const members=rows.map(row=>{
    const score=row.policyScore??null;
    const weight=policyWeight(score,p,row.policySource);
    const basis=score===null?'证据不足，采用最低权重':row.policySource==='ordinary'?'节点长期评分':row.policySource==='front'?'前置长期评分，增益折半':'组合长期评分';
    return {id:row.id,name:pathNames.get(row.id),score,weight,basis};
  });
  if(settings.routingMode!=='ordinary')members.sort((a,b)=>(ranked?latencies.get(a.id)-latencies.get(b.id):0)||
    (settings.independent?a.score-b.score:0)||b.weight-a.weight || Number(a.score===null)-Number(b.score===null) || a.id.localeCompare(b.id));
  const group={name,type,proxies:members.map(m=>m.name)};
  if(type!=='select'){
    Object.assign(group,{url:p.url,interval:p.interval,timeout:p.timeout,lazy:settings.routingMode==='ordinary'});
    if(p.url===DEFAULT_POLICY.url) group['expected-status']='204';
  }
  if(type==='url-test'||type==='smart') group.tolerance=p.tolerance;
  if(type==='load-balance') group.strategy=p.strategy;
  if(type==='smart'){
    // Concord splits on semicolons and colons before compiling the regex.
    // Quote each literal name, including both separators, and match it in full.
    const literal=name=>name.replace(/[.*+?^$(){}|[\]\\:;]/g,c=>
      c===';'?'\\x3b':c===':'?'\\x3a':'\\'+c);
    group['policy-priority']=members.map(m=>(legacy?pathSuffix('pair:'+m.id):'^'+literal(m.name))+'$:'+m.weight).join(';');
  }
  return {group,preview:{name,backKey,type,members}};
}
