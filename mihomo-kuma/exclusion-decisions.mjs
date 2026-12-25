import {MAX_CAPACITY,MAX_CHAIN_TARGETS} from './pool-capacity.mjs';
import {readPolicy} from './manual-exclusions.mjs';

const HOURS={'6h':6,'24h':24,'1week':168};
export const overlaps=(rule,start,end)=>Number.isFinite(start)&&Number.isFinite(end)&&end>=rule.startAt&&start<(rule.endAt??Infinity);
export const undoRules=store=>readPolicy(store).items.filter(r=>r.undoRequestedAt&&!r.revokedAt);
// Scope filters scoring samples. Decision withdrawal deliberately uses TIME only.
export const blocksEvaluation=(store,start,end)=>undoRules(store).some(r=>overlaps(r,start,end));
const keys=rows=>(rows??[]).map(n=>typeof n==='string'?n:n.key);
const range=(start,end)=>Number.isFinite(start)&&Number.isFinite(end)?[start,end]:null;
export function ordinaryDecisions(store){
  if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='rotation_log'").get())return [];
  return store.db.prepare("SELECT rowid sequence,* FROM rotation_log WHERE kind IN ('rotation','early_rotation','quality_rotation','configuration','capacity') AND status='applied' ORDER BY rowid").all().map(row=>{
    const d=JSON.parse(row.data),end=d.scoredAt??row.at;
    const windows=[...(row.kind==='configuration'?[]:d.outgoing??[]).map(n=>row.kind==='early_rotation'&&n.earlyEvidence?range(n.earlyEvidence.firstAt,n.earlyEvidence.lastAt):range(n.scoreStart,n.scoredAt??end)),...(d.admissionEvidence??[]).flatMap(n=>n.times.map(t=>range(t,t)))].filter(Boolean);
    if(!windows.length&&['rotation','early_rotation'].includes(row.kind))windows.push([end-(HOURS[d.window]??24)*3600000,end]);
    // Old vacancy logs predate proof capture; the admission instant is known.
    if(!windows.length&&!Object.hasOwn(d,'admissionEvidence')&&d.incoming?.length)windows.push([d.appliedAt??row.at,d.appliedAt??row.at]);
    return {...row,data:d,incoming:keys(d.incoming),outgoing:keys(d.outgoing),windows};
  }).filter(d=>d.incoming.length||d.outgoing.length);
}
export function chainDecisions(store){
  const batches=store.db.prepare('SELECT rowid sequence,body,ended_at FROM chain_batches ORDER BY rowid').all().map(r=>({...JSON.parse(r.body),sequence:r.sequence,endedAt:r.ended_at}));
  return store.db.prepare("SELECT rowid sequence,* FROM chain_log WHERE kind IN ('rotation','promotion','expansion_admission','repair','fronts_frozen','capacity') ORDER BY rowid").all().flatMap(row=>{
    const d=JSON.parse(row.body);if(d.revertedBy)return [];
    const before=batches.find(b=>b.id===(d.fromBatch??d.batchId));if(!before)return [];
    const after=batches.find(b=>b.sequence>before.sequence&&b.startedAt>=row.at);if(!after)return [];
    const fronts=d.fronts??after.fronts,backs=d.backs??after.backs;
    const windows=[];
    if(d.evaluation)windows.push([d.evaluation.windowStart,d.evaluation.windowEnd]);
    else if(row.kind==='fronts_frozen')windows.push([d.windowStart??d.at-before.durationMs,d.at]);
    if(d.admissionEvidence?.length)for(const evidence of d.admissionEvidence){for(const t of evidence.times??[])windows.push([t,t]);windows.push(...(evidence.windows??[]));}
    if(!windows.length)windows.push([row.at-6*3600000,row.at]);
    const changes=axis=>({incoming:(axis==='front'?fronts:backs).filter(k=>!before[axis+'s'].includes(k)),outgoing:before[axis+'s'].filter(k=>!(axis==='front'?fronts:backs).includes(k))});
    const front=changes('front'),back=changes('back');
    if(row.kind==='capacity'&&!before.focus&&!after.focus&&![...front.incoming,...front.outgoing,...back.incoming,...back.outgoing].length)return [];
    return [{...row,data:d,before,after,front,back,windows,incoming:[...front.incoming.map(k=>'f:'+k),...back.incoming.map(k=>'b:'+k)],outgoing:[...front.outgoing.map(k=>'f:'+k),...back.outgoing.map(k=>'b:'+k)]}];
  });
}
export function affectedDecisions(decisions,rule){
  const affected=[],touched=new Set();let chainDependent=false;
  for(const d of decisions){
    const direct=d.windows.some(([a,b])=>overlaps(rule,a,b));
    const dependent=chainDependent||[...d.incoming,...d.outgoing].some(k=>touched.has(k));
    if(!direct&&!dependent)continue;
    affected.push({...d,dependency:!direct});if(d.before)chainDependent=true;for(const k of [...d.incoming,...d.outgoing])touched.add(k);
  }
  return affected;
}
export function withdrawalPreview(store,chain,rule){
  const ordinary=affectedDecisions(ordinaryDecisions(store),rule),links=chain?affectedDecisions(chainDecisions(chain),rule):[];
  const summarize=rows=>rows.map(d=>({id:d.id,at:d.at,kind:d.kind,incoming:d.incoming.length,outgoing:d.outgoing.length,dependency:d.dependency}));
  return {ordinary:summarize(ordinary),chain:summarize(links),total:ordinary.length+links.length};
}

// Called only by the collector, between rounds. Desired membership and the
// durable pending operation are committed together; local retries reuse the operation ID.
function undoQuality(store,s,id,at){
  const q=s.quality;
  if(!q)return;
  const removed=(q.events??[]).filter(e=>e.id===id);
  q.events=(q.events??[]).filter(e=>e.id!==id);
  for(const row of removed)if(!q.events.some(e=>e.key===row.key))delete q.cooldown[row.key];
  const reviews=store.meta('qualityReviews')??[];
  const review=reviews.find(r=>r.at===at);
  if(review){
    for(const row of review.checks)if(row.applied&&(removed.some(e=>e.key===row.key)||!removed.length&&review.pool==='ordinary')){
      row.applied=false;row.outcome='手动排除已撤回轮换';
      if(!q.events.some(e=>e.key===row.key))delete q.cooldown[row.key];
    }
    store.meta('qualityReviews',reviews);
  }
}
export async function undoOrdinary(rotation,onProgress=()=>{},now=Date.now()){
  const store=rotation.store;
  if(rotation.state().pending)await rotation.apply(onProgress);
  let changed=false;
  for(const rule of undoRules(store)){
    const results=store.meta('exclusionUndo')??{};if(results[rule.id])continue;
    store.transaction(()=>{
      const latest=store.meta('exclusionUndo')??{};if(latest[rule.id])return;
      const s=rotation.state(),p=s.profiles[s.currentProfile];if(s.pending)return;
      const affected=affectedDecisions(ordinaryDecisions(store),rule),decisions=[],before=new Set(Object.keys(p?.active??{})),restored=[],removed=[],unavailable=[];
      for(const d of [...affected].reverse()){
        if(s.pool?.mode==='manual'||[...d.incoming,...d.outgoing].some(k=>d.at<=s.pool?.touched?.[k])||
          d.incoming.some(k=>p?.active[k]?.pinned)||
          d.outgoing.some(k=>Object.hasOwn(s.pool?.holds??{},k))){
          unavailable.push({decision:d.id,reason:'manual_pool_change'});continue;
        }
        decisions.unshift(d);
        if(!p||d.data.profile!==s.currentProfile){unavailable.push({decision:d.id,reason:'profile_changed'});continue;}
        for(const k of d.incoming){if(p.active[k]){delete p.active[k];removed.push(k);}if(p.nodes[k]&&!p.queue.includes(k))p.queue.unshift(k);}
        for(const k of d.outgoing){
          if(!p.nodes[k]){unavailable.push({key:k,reason:'node_removed_or_source_disabled'});continue;}
          if(!p.active[k]){p.active[k]={enteredAt:null,observeUntil:null,pinned:false,preserveHistory:false};restored.push(k);}
          p.queue=p.queue.filter(q=>q!==k);if(s.early?.cooldowns)delete s.early.cooldowns[k];
        }
        if(d.kind==='quality_rotation')undoQuality(store,s,d.id,d.data.reviewAt);
        if(s.early)s.early.events=s.early.events.filter(e=>e.id!==d.id);
      }
      if(Object.keys(p?.active??{}).length>MAX_CAPACITY)throw Error('EXCLUSION_UNDO_CAPACITY');
      for(const d of decisions)store.db.prepare("UPDATE rotation_log SET status='reverted',data=? WHERE id=?").run(JSON.stringify({...d.data,revertedBy:rule.id,revertedAt:now}),d.id);
      if(p){p.queue=[...new Set(p.queue)].filter(k=>p.nodes[k]&&!p.active[k]);p.frontFifo=(p.frontFifo??[]).filter(k=>p.active[k]);}
      if(decisions.length){
        s.fairness={sequence:0,last:{}};
        for(const d of ordinaryDecisions(store).filter(d=>d.data.profile===s.currentProfile))for(const region of Object.keys(d.data.awards??{}))s.fairness.last[region]=++s.fairness.sequence;
      }
      const after=new Set(Object.keys(p?.active??{})),incoming=[...after].filter(k=>!before.has(k)),outgoing=[...before].filter(k=>!after.has(k));
      const result={at:now,state:incoming.length||outgoing.length?'applying':'complete',decisions:decisions.map(d=>d.id),restored:[...new Set(restored)],removed:[...new Set(removed)],unavailable};
      if(incoming.length||outgoing.length){
        rotation.prepare(s,'exclusion_undo',outgoing,incoming,[],now,{exclusionId:rule.id,withdrawal:result});
        result.operationId=s.pending.id;s.pending.resetCycle=false;s.admissionRollback=null;s.recoveryAfter=now;s.roundAdmissions=0;s.roundExitedKeys=[];
        if(s.early){s.early.evidence={};s.early.context=null;}changed=true;
      }
      if(decisions.length){s.revision++;rotation.save(s);}
      latest[rule.id]=result;store.meta('exclusionUndo',latest);
    });
    if(rotation.state().pending)await rotation.apply(onProgress);
  }
  return changed;
}

export function undoChain(campaign,now=campaign.clock()){
  const store=campaign.store;let changed=false;
  for(const rule of undoRules(store))store.transaction(()=>{
    const results=store.meta('exclusionUndo')??{};if(results[rule.id])return;
    const s=campaign.state();if(!s)return;
    const decisions=affectedDecisions(chainDecisions(store),rule).filter(d=>s.pool?.mode!=='manual'&&!(d.at<=s.pool?.changedAt));
    const b=campaign.batch(),fronts=new Set(b.fronts),backs=new Set(b.backs),unavailable=[];
    for(const d of [...decisions].reverse())for(const [axis,set]of [['front',fronts],['back',backs]]){
      for(const k of d[axis].incoming)set.delete(k);
      for(const k of d[axis].outgoing){if(s[axis+'s'].some(n=>n.key===k)){set.add(k);delete s.cooldown[axis][k];}else unavailable.push({key:k,reason:'node_removed_or_source_disabled'});}
    }
    // A sparse batch is a set of paths. Reconstructing its Cartesian
    // product would introduce unmeasured pairs, possibly beyond capacity.
    const snapshot=decisions[0]?.before;
    const sparse=b.focus||snapshot?.focus||decisions.some(d=>d.after.focus);
    if(sparse&&snapshot){
      for(const d of decisions)if(d.data.quality?.at&&d.data.quality?.version)undoQuality(store,s,d.data.fromBatch,d.data.quality.at);
      const rows=snapshot.targets.filter(t=>s.fronts.some(n=>n.key===t.frontKey)&&s.backs.some(n=>n.key===t.backKey));
      for(const d of decisions)store.db.prepare('UPDATE chain_log SET body=? WHERE id=?').run(JSON.stringify({...d.data,revertedBy:rule.id,revertedAt:now}),d.id);
      const fs=[...new Set(rows.map(t=>t.frontKey))],bs=[...new Set(rows.map(t=>t.backKey).filter(Boolean))];
      campaign.open(s,snapshot.phase,fs,bs,now,'手动排除撤回偏好轮换',snapshot.focus?rows:null);
      if(s.focus){
        s.focus.cooldown={};
        for(const {data} of [...decisions].reverse()){
          const k=data.backKey;
          if(!k||!data.normal||data.normal.key!==k)continue;
          if(data.normal.next)s.focus.next[k]=data.normal.next;
          else delete s.focus.next[k];
          (s.focus.normalUsed??={})[k]=data.normal.used;
        }
        const swap=decisions.find(d=>d.data.priorPlan&&d.data.revision===s.settings.preferenceRevision);
        if(swap){s.focus.plan=swap.data.priorPlan;delete s.exploration;}
      }
      s.pending=null;s.repair=null;s.expansion=null;
      if(!snapshot.focus&&snapshot.phase==='steady')s.expansion={fromBatch:b.id,evaluatedAt:now};
      campaign.save(s);changed=true;
      results[rule.id]={at:now,state:'complete',decisions:decisions.map(d=>d.id),fronts:fs,backs:bs,unavailable};
      store.meta('exclusionUndo',results);campaign.log('exclusion_undo',{exclusionId:rule.id,...results[rule.id]},now);return;
    }
    if(!sparse&&fronts.size*(backs.size||1)>MAX_CHAIN_TARGETS)throw Error('EXCLUSION_UNDO_CAPACITY');
    for(const d of decisions)store.db.prepare('UPDATE chain_log SET body=? WHERE id=?').run(JSON.stringify({...d.data,revertedBy:rule.id,revertedAt:now}),d.id);
    if(decisions.length){
      const phase=decisions[0].before.phase;
      // Undo a scored shrink as well as rotation. Keep the user's target;
      // restored members must finish a valid observation before shrinking again.
      if(phase==='steady'&&backs.size===5)s.capacityFronts=fronts.size;
      campaign.open(s,phase,[...fronts],[...backs],now,'手动排除撤回轮换');
      s.pending=null;s.repair=null;s.expansion=null;if(phase==='front_screen')s.frozen=null;
      s.reason='已按排除时段撤回相关轮入轮出，继续采样观察';campaign.save(s);changed=true;
    }
    results[rule.id]={at:now,state:'complete',decisions:decisions.map(d=>d.id),fronts:[...fronts],backs:[...backs],unavailable};store.meta('exclusionUndo',results);
    if(decisions.length)campaign.log('exclusion_undo',{exclusionId:rule.id,...results[rule.id]},now);
  });
  return changed;
}
