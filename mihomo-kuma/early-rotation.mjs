import {activeRules,readPolicy,excludedAt} from './manual-exclusions.mjs';
import {ordinaryCapacity} from './pool-capacity.mjs';
import {VALID_TYPES} from './stability-store.mjs';

// Thirty one-minute observations span 29 intervals.
export const EARLY = Object.freeze({failures:30,duration:29*60000,healthyRounds:3,peerRate:0.8,interval:600000,day:86400000});
export const earlyThresholds=s=>({...EARLY,dailyLimit:Math.max(1,Math.floor(ordinaryCapacity(s)/5))});
export function earlyState(s) {
  return s.early??={evidence:{},events:[],cooldowns:{},lastRoundId:null,lastAt:null,context:null};
}
export function resetEarly(s) {
  const e=earlyState(s);e.evidence={};e.rounds=[];e.lastAt=null;e.context=null;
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
  const context=JSON.stringify([readPolicy(store).revision,s.currentProfile]);
  if(e.context!==context||e.lastAt==null||now-e.lastAt>300000)resetEarly(s);
  e.context=context;e.lastAt=now;
  const rows=store.db.prepare(`SELECT r.*,v.source_id,v.config_version FROM records r LEFT JOIN record_versions v ON v.id=r.id WHERE r.round_id=?`).all(roundId);
  const byKey=new Map(rows.map(r=>[r.node_key,r]));
  const valid=r=>r&&!excludedAt(rules,p.nodes[r.node_key],r.detected_at)&&r.admitted===1&&r.provenance==='production'&&VALID_TYPES.has(r.kind)&&!r.exclusion&&
    r.profile===s.currentProfile&&r.session===producer?.session&&r.started_at>=s.lastStartedAt&&
    r.detected_at>=r.started_at&&r.detected_at<=now&&Number.isFinite(r.completed_at)&&r.completed_at<=now&&
    (p.nodes[r.node_key]?.configVersion?r.config_version===p.nodes[r.node_key].configVersion&&r.source_id===p.nodes[r.node_key].sourceId:
      Boolean(p.nodes[r.node_key]?.id)&&r.runtime_id===p.nodes[r.node_key].id);
  // A failed collector or stale inventory invalidates the whole round.
  if(!p||!keys.length||byKey.size!==rows.length||
    producer?.state!=='running'||!Number.isFinite(producer.heartbeat)||now-producer.heartbeat<0||now-producer.heartbeat>70000||
    sources&&(sources.error||Object.keys(p.active).some(k=>{const n=p.nodes[k],source=sources.sources[n.sourceId];return !source?.enabled||source.status!=='synced'||!sources.nodes[k]?.present||sources.nodes[k].configVersion!==n.configVersion;}))) {
    resetEarly(s);return true;
  }
  // Missing or changed peers interrupt the three healthy control rounds.
  // Keep independent valid streaks, even when the roster changed mid-round.
  const observed=keys.filter(k=>p.active[k]&&valid(byKey.get(k)));
  const complete=observed.length===Object.keys(p.active).length&&observed.length===keys.length&&observed.length===rows.length;
  const successes=rows.filter(r=>r.kind==='success').length;
  const previous=e.evidence;
  e.evidence={};
  e.rounds=complete?[...(e.rounds??[]),{successes,size:keys.length}].slice(-EARLY.healthyRounds):[];
  for(const key of observed){
    const r=byKey.get(key);
    if(r.kind==='success')continue;
    const old=previous[key],node=p.nodes[key],sourceId=node.sourceId??null;
    const configVersion=node.configVersion??node.id,enteredAt=p.active[key].enteredAt;
    const consecutive=old&&old.configVersion===configVersion&&old.sourceId===sourceId&&old.enteredAt===enteredAt&&
      r.detected_at>old.lastAt&&r.detected_at-old.lastAt<=300000;
    e.evidence[key]={count:consecutive?old.count+1:1,firstAt:consecutive?old.firstAt:r.detected_at,
      lastAt:r.detected_at,sourceId,configVersion,enteredAt};
  }
  // Every confirmed streak also failed in the last three valid rounds. Remove
  // only those failures, capped at one fifth of each round including the target.
  const failures=Object.values(e.evidence);
  const confirmed=failures.filter(persistent).length;
  for(const v of failures){
    v.peerHealthyRounds=0;
    for(const {successes,size} of e.rounds.slice(-v.count)){
      const excluded=Math.min(Math.max(1,Math.floor(size/5)),confirmed+Number(!persistent(v)));
      v.peerRate=size>excluded?successes/(size-excluded):0;
      v.peerHealthyRounds=v.peerRate>=EARLY.peerRate?v.peerHealthyRounds+1:0;
    }
  }
  return true;
}
const persistent=v=>v.count>=EARLY.failures&&v.lastAt-v.firstAt>=EARLY.duration;
export function earlyEligible(s,key,now) {
  const p=s.profiles[s.currentProfile],e=earlyState(s),v=e.evidence[key];
  return Boolean(!p?.active[key]?.pinned&&p?.active[key]?.enteredAt!=null&&v&&persistent(v)&&
    now>=v.lastAt&&v.peerHealthyRounds>=EARLY.healthyRounds&&now-v.lastAt<=300000);
}
export function earlyAllowance(s,now) {
  const events=earlyState(s).events;
  return !events.some(e=>now-e.at<EARLY.interval)&&events.filter(e=>now-e.at<EARLY.day).length<earlyThresholds(s).dailyLimit;
}
