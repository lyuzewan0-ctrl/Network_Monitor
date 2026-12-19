import {activeRules,readPolicy,excludedAt} from './manual-exclusions.mjs';
import {digest} from './core.mjs';
import {VALID_TYPES} from './stability-store.mjs';

export const EARLY = Object.freeze({failures:60,duration:3600000,healthyRounds:3,peerRate:0.8,interval:1800000,day:86400000,dailyLimit:5});
export function earlyState(s) {
  return s.early??={evidence:{},events:[],cooldowns:{},lastRoundId:null,lastAt:null,context:null};
}
export function resetEarly(s) {
  const e=earlyState(s);e.evidence={};e.lastAt=null;e.context=null;
}
export function candidateQueue(s,p,now,includeNew=false) {
  const e=earlyState(s);
  return p.queue.filter(k=>(e.cooldowns[k]??0)<=now&&!(s.roundExitedKeys??[]).includes(k)&&(includeNew||!p.queuedRound||p.queuedRound[k]!==s.lastStartedAt));
}
// Called once, after confirmation, pushes and service health acknowledgement.
// Historical rows are never backfilled into this evidence on deployment/recovery.
export function recordEarlyRound(store,s,{roundId,now,sampledKeys}) {
  const e=earlyState(s),p=s.profiles[s.currentProfile];
  if(!roundId||e.lastRoundId===roundId)return false;
  e.lastRoundId=roundId;
  const producer=store.meta('producer');
  const sources=store.meta('sources');
  const keys=[...new Set(sampledKeys??[])];
  const rules=activeRules(store);
  const context=digest([readPolicy(store).revision,s.currentProfile,Object.keys(p?.active??{}).sort().map(k=>[k,p.nodes[k].sourceId,p.nodes[k].configVersion??p.nodes[k].id])]);
  if(e.context!==context||e.lastAt==null||now-e.lastAt>300000)resetEarly(s);
  e.context=context;e.lastAt=now;
  const rows=store.db.prepare(`SELECT r.*,v.source_id,v.config_version FROM records r LEFT JOIN record_versions v ON v.id=r.id WHERE r.round_id=?`).all(roundId);
  const byKey=new Map(rows.map(r=>[r.node_key,r]));
  const valid=r=>r&&!excludedAt(rules,p.nodes[r.node_key],r.detected_at)&&r.admitted===1&&r.provenance==='production'&&VALID_TYPES.has(r.kind)&&!r.exclusion&&
    r.profile===s.currentProfile&&r.session===producer?.session&&r.started_at>=s.lastStartedAt&&
    r.detected_at>=r.started_at&&r.detected_at<=now&&Number.isFinite(r.completed_at)&&r.completed_at<=now&&
    (p.nodes[r.node_key]?.configVersion?r.config_version===p.nodes[r.node_key].configVersion&&r.source_id===p.nodes[r.node_key].sourceId:
      Boolean(p.nodes[r.node_key]?.id)&&r.runtime_id===p.nodes[r.node_key].id);
  // Any missing/invalid observation prevents a claim that collection was healthy.
  if(!p||!keys.length||keys.length!==rows.length||byKey.size!==keys.length||
    producer?.state!=='running'||!Number.isFinite(producer.heartbeat)||now-producer.heartbeat<0||now-producer.heartbeat>70000||
    sources&&(sources.error||keys.some(k=>{const n=p?.nodes[k],source=sources.sources[n?.sourceId];return !source?.enabled||source.status!=='synced'||!sources.nodes[k]?.present||sources.nodes[k].configVersion!==n?.configVersion;}))||
    Object.keys(p.active).some(k=>!keys.includes(k))||keys.some(k=>!p.active[k]||!valid(byKey.get(k)))) {
    resetEarly(s);return true;
  }
  const successes=rows.filter(r=>r.kind==='success').length;
  for(const key of keys){
    const r=byKey.get(key);
    if(r.kind==='success'){delete e.evidence[key];continue;}
    const old=e.evidence[key],peerRate=keys.length>1?successes/(keys.length-1):0;
    const consecutive=old&&r.detected_at>old.lastAt&&r.detected_at-old.lastAt<=300000;
    e.evidence[key]={count:consecutive?old.count+1:1,firstAt:consecutive?old.firstAt:r.detected_at,lastAt:r.detected_at,
      peerHealthyRounds:peerRate>=EARLY.peerRate?(consecutive?old.peerHealthyRounds:0)+1:0,peerRate,
      sourceId:p.nodes[key].sourceId??null,configVersion:p.nodes[key].configVersion??p.nodes[key].id};
  }
  return true;
}
export function earlyEligible(s,key,now) {
  const p=s.profiles[s.currentProfile],e=earlyState(s),v=e.evidence[key];
  return Boolean(!p?.active[key]?.pinned&&p?.active[key]?.enteredAt!=null&&v&&v.count>=EARLY.failures&&
    v.lastAt-v.firstAt>=EARLY.duration&&v.peerHealthyRounds>=EARLY.healthyRounds&&now-v.lastAt<=300000);
}
export function earlyAllowance(s,now) {
  const events=earlyState(s).events;
  return !events.some(e=>now-e.at<EARLY.interval)&&events.filter(e=>now-e.at<EARLY.day).length<EARLY.dailyLimit;
}
