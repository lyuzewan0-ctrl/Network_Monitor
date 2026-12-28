import {elapsed} from './monitor-time.mjs';
import {randomUUID} from 'node:crypto';

export const POLICY_KEY='manualExclusions';
export const readPolicy=store=>store.readExclusionPolicy?.()??store.meta(POLICY_KEY)??{revision:0,items:[]};
export const activeRules=store=>readPolicy(store).items.filter(r=>!r.revokedAt);
export function matches(rule,node){
  if(rule.scope==='global')return true;
  const ids=rule.scope==='source'?[node.sourceId,...(node.sourceIds??[])]:[node.key,node.ordinaryKey,node.frontKey,node.backKey,...(node.nodeKeys??[])];
  return rule.targets.some(k=>ids.includes(k));
}
export const contains=(rule,at)=>at>=rule.startAt&&(rule.endAt===null||at<rule.endAt);
export const excludedAt=(rules,node,at)=>rules.some(r=>!r.revokedAt&&matches(r,node)&&contains(r,at));
export const proofAllowed=(rules,node,at,now)=>Number.isFinite(at)&&!excludedAt(rules,node,now)&&!excludedAt(rules,node,at)&&excludedDuration(rules,node,at,now)===0;
export function excludedDuration(rules,node,start,end,pauses=[]){
  const intervals=rules.filter(r=>!r.revokedAt&&matches(r,node)).map(r=>[Math.max(start,r.startAt),Math.min(end,r.endAt??end)]).filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0]);
  let total=0,last=start;
  for(const [a,b]of intervals){total+=elapsed(pauses,Math.max(last,a),b);last=Math.max(last,b);}return total;
}
export function evaluationRecords(records,node,rules){
  return records.map(r=>excludedAt(rules,node,r.detected_at)?{...r,admitted:0,exclusion:'MANUAL_EXCLUSION'}:r);
}
export function exclusionEvents(rules,node,start,end){
  return rules.filter(r=>!r.revokedAt&&matches(r,node)).flatMap(r=>[r.startAt,r.endAt].filter(t=>t!==null&&t>start&&t<=end).map((at,i)=>({id:r.id+'-'+i,at,kind:'collection_error',node_key:node.key})));
}
export function validateRule(input,now=Date.now()){
  if(!input||!['global','source','node'].includes(input.scope)||!Array.isArray(input.targets)||input.targets.length>500||input.targets.some(k=>typeof k!=='string'||!k||k.length>200)||!Number.isSafeInteger(input.startAt)||input.startAt<0||input.startAt>now||!(input.endAt===null||Number.isSafeInteger(input.endAt)&&input.endAt>input.startAt&&input.endAt<=now)||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500)throw Error('INVALID_EXCLUSION');
  const targets=[...new Set(input.targets)].sort();if(input.scope==='global'?targets.length:!targets.length)throw Error('INVALID_EXCLUSION');
  return {scope:input.scope,targets,startAt:input.startAt,endAt:input.endAt,reason:input.reason.trim()};
}
export function changePolicy(store,input,now=Date.now()){
  return store.transaction(()=>{
    const policy=readPolicy(store);
    if(input.revision!==policy.revision)throw Error('EXCLUSION_CHANGED');
    let item;
    if(input.action==='create'){
      item={...validateRule(input.rule,now),id:randomUUID(),undoRequestedAt:now,createdAt:now,endedAt:null,revokedAt:null};policy.items.push(item);
    }else{
      item=policy.items.find(r=>r.id===input.id);if(!item||item.revokedAt)throw Error('INVALID_EXCLUSION');
      if(input.action==='end'&&item.endAt===null&&now>item.startAt){item.endAt=now;item.endedAt=now;}
      else if(input.action==='revoke')item.revokedAt=now;
      else throw Error('INVALID_EXCLUSION');
    }
    policy.revision++;store.meta(POLICY_KEY,policy);
    // A retrospective correction invalidates accumulated early-eviction proof.
    // Normal scoring is recomputed from immutable raw rows on every decision.
    const rotation=store.meta('rotation');
    if(rotation){if(rotation.early){rotation.early.evidence={};rotation.early.context=null;}rotation.retryAt=null;store.meta('rotation',rotation);}
    return policy;
  });
}
