import {MAX_CAPACITY} from './pool-capacity.mjs';
// Pure planning: no browser filters, probe calls or remote mutations.
export const DEFAULT_RULES = { HK: { enabled:true, limit:5, mode:'explore', slots:1 } };
export const validRegion = r => typeof r==='string' && /^(?:[A-Z]{2}|OTHER)$/.test(r);
export function validateRules(rules) {
  if(!rules || typeof rules!=='object' || Array.isArray(rules) || Object.keys(rules).length>250)throw new Error('INVALID_REGION_RULES');
  for(const [region,r] of Object.entries(rules))if(!validRegion(region)||!r||typeof r!=='object'||Array.isArray(r)||
    Object.keys(r).some(k=>!['enabled','limit','mode','slots'].includes(k))||typeof r.enabled!=='boolean'||
    !Number.isInteger(r.limit)||r.limit<0||r.limit>MAX_CAPACITY||!['limit','explore'].includes(r.mode)||
    !Number.isInteger(r.slots)||r.slots<1||r.slots>5)throw new Error('INVALID_REGION_RULES');
  return structuredClone(rules);
}
export function regionCounts(nodes, regionOf) {
  const counts={};for(const n of nodes){const r=regionOf(n);counts[r]=(counts[r]??0)+1;}return counts;
}
export function takeCandidates(queue,nodes,counts,rules,blocked,amount,regionOf) {
  const incoming=[],skipped=[];const final={...counts};
  for(const key of queue){
    if(incoming.length>=amount)break;
    const region=regionOf(nodes[key]),rule=rules[region];
    const reason=blocked.has(region)?'region_full_at_start':rule?.enabled&&(final[region]??0)>=rule.limit?'region_limit':null;
    if(reason){skipped.push({key,region,reason});continue;}
    incoming.push(key);final[region]=(final[region]??0)+1;
  }
  return {incoming,skipped,final};
}
export function planRegions({worst,active,queue,nodes,rules={},fairness={},regionOf=n=>n.effectiveRegion??n.region??'OTHER',batch=5,startCounts=null,correctExcess=false,rankedOnly=false}) {
  const before=regionCounts(active,regionOf);
  const blocked=new Set(Object.keys(rules).filter(r=>rules[r].enabled&&rules[r].mode==='explore'&&((startCounts??before)[r]??0)>=rules[r].limit));
  // Quality exchanges preserve admission caps without moving a region
  // ahead of a worse download score when only part of the batch fits.
  const priority=rankedOnly?[]:[...blocked];
  // Include one eligible member of each over-quota region in ordinary
  // exchanges, including limit-only regions. Use existing fairness and
  // protection rules, without creating extra rotations or early exits.
  if(correctExcess)for(const [region,rule] of Object.entries(rules)){
    if(rule.enabled&&before[region]>rule.limit&&!blocked.has(region)){
      blocked.add(region);priority.push(region);
    }
  }
  priority.sort((a,b)=>(fairness.last?.[a]??0)-(fairness.last?.[b]??0)||a.localeCompare(b));
  const slots=r=>rules[r].mode==='explore'?rules[r].slots:1;
  function select(size){
    const chosen=worst.slice(0,size),locked=new Map(),awards={};
    // Give each waiting region one opportunity before assigning its second.
    for(let slot=0;slot<5;slot++)for(const r of priority){
      if(slot>=slots(r))continue;
      let target=chosen.find(n=>regionOf(n)===r&&!locked.has(n.key));
      if(!target){
        target=worst.find(n=>regionOf(n)===r&&!chosen.some(c=>c.key===n.key));
        const replace=chosen.findLastIndex(n=>!locked.has(n.key));
        if(!target||replace<0)continue;
        chosen.splice(replace,1,target);
        chosen.sort((a,b)=>worst.indexOf(a)-worst.indexOf(b));
      }
      locked.set(target.key,r);awards[r]=(awards[r]??0)+1;
    }
    const remaining={...before};for(const n of chosen)remaining[regionOf(n)]--;
    const candidates=takeCandidates(queue,nodes,remaining,rules,blocked,size,regionOf);
    const deferred=priority.filter(r=>(awards[r]??0)<slots(r)).map(region=>({region,
      requested:rules[region].slots,allocated:awards[region]??0,
      reason:worst.filter(n=>regionOf(n)===region).length<rules[region].slots?'region_protected':'shared_budget'}));
    return {...candidates,awards,deferred,outgoing:chosen.map(n=>({...n,decision:locked.has(n.key)?'region_exploration':'global_eviction',explorationRegion:locked.get(n.key)??null}))};
  }
  const maximum=Math.min(batch,worst.length,queue.length);
  let result=select(maximum);
  // A smaller exchange is replanned in full, so no protected exploration slot
  // can disappear during a late truncation and skipped FIFO order stays intact.
  for(let size=maximum;size>=0;size--){result=select(size);if(result.incoming.length===size)break;}
  if(result.outgoing.length<maximum)result.deferred.push({reason:'candidate_constraints',requested:maximum,allocated:result.outgoing.length});
  return {...result,before,blocked:[...blocked],count:result.outgoing.length};
}
