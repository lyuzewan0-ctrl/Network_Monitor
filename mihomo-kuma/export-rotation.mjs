import {sameObservation} from './observation-policy.mjs';

// Expansion can commit a new batch immediately after each sampling round.
// Only trust an uninterrupted path with an admitted sample in the adjacent
// batch, never a recheck, a re-admission or even a soft version change.
export function markRetainedSamples(store,report){
 const {batch,round,producer}=report??{};
 if(!batch||!round||batch.id===round.batchId||round.purpose!=='sample_and_recheck'||
    !round.session||round.session!==producer?.session||round.completedAt>batch.startedAt)return;
 const previous=store.db.prepare('SELECT ended_at FROM chain_batches WHERE id=?').get(round.batchId);
 if(previous?.ended_at!==batch.startedAt)return;
 const samples=store.db.prepare(`SELECT r.node_key,v.config_version,r.detected_at
  FROM records r INDEXED BY records_round JOIN record_versions v ON v.id=r.id
  JOIN chain_observations c ON c.id=r.id
  WHERE r.round_id=? AND r.session=? AND c.batch_id=? AND c.purpose='sample'
    AND r.admitted=1 AND r.provenance='production' AND r.exclusion IS NULL
    AND r.kind IN ('success','timeout','connection_failure','http_status')`).all(round.id,round.session,round.batchId);
 const byKey=new Map(samples.map(r=>[r.node_key,r]));
 for(const t of batch.targets){
  const r=byKey.get(t.key);
  t.retainedSample=!!(r&&r.config_version===t.configVersion&&t.observationBatches?.includes(round.batchId)&&
   t.observationSince<=r.detected_at&&r.detected_at<=round.completedAt);
 }
}

// This is also the dashboard's "retained before last rotation" boundary.
// With no completed rotation the ordinary ranking gates remain sufficient.
export function awaitingRotation(enteredAt,lastRotationAt){
 return Number.isFinite(lastRotationAt)&&(!Number.isFinite(enteredAt)||enteredAt>=lastRotationAt);
}

// Read inside the same transaction as the chain snapshot. The dashboard log
// is truncated and a busy exit can hide the last rotation of a quieter exit.
export function markChainAdmissions(store,batch){
 if(!batch?.targets?.length||batch.phase!=='steady')return;
 const db=store.db;
 const rotations=db.prepare(`SELECT coalesce(json_extract(body,'$.committedAt'),at) boundary,
   json_extract(body,'$.backKey') backKey,json_extract(body,'$.fromBatch') prior
  FROM chain_log WHERE kind='rotation'
   AND json_extract(body,'$.outFront') IS NOT NULL
   AND json_extract(body,'$.revertedBy') IS NULL
   AND json_extract(body,'$.evaluation.failures') IS NULL
   AND coalesce(json_extract(body,'$.committedAt'),at)<=?
  ORDER BY rowid DESC`).iterate(batch.startedAt);
 if(batch.focus){
  const latest=new Map(),active=store.meta('chain')?.exploration?.active;
  const exits=new Set(batch.targets.map(t=>t.backKey));
  for(const {backKey,boundary} of rotations){
   if(!backKey)break; // Previously a matrix pool.
   if(!exits.has(backKey)||latest.has(backKey)||boundary<(active?.[backKey]?.since??0))continue;
   latest.set(backKey,boundary);
   if(latest.size===exits.size)break;
  }
  for(const t of batch.targets)t.awaitingRotation=awaitingRotation(t.observationSince,latest.get(t.backKey));
  return;
 }
 // A full matrix rotation resets observationSince even for retained paths.
 // Check unbroken membership through the pre-rotation batch instead of
 // treating the whole new matrix as a fresh admission.
 for(const {prior,backKey} of rotations){
  if(backKey||!prior)return;
  const retained=new Map(batch.targets.map(t=>[t.key,t]));
  let cursor=batch.startedAt;
  const history=db.prepare(`SELECT id,body,ended_at FROM chain_batches
    WHERE rowid>=(SELECT rowid FROM chain_batches WHERE id=?)
    AND rowid<(SELECT rowid FROM chain_batches WHERE id=?) ORDER BY rowid DESC`);
  for(const row of history.iterate(prior,batch.id)){
   const old=JSON.parse(row.body);
   if(old.focus||row.ended_at!==cursor)return;
   const members=new Map(old.targets.map(t=>[t.key,t]));
   for(const [key,t] of retained){
    if(!sameObservation(members.get(key),t))retained.delete(key);
   }
   cursor=old.startedAt;
   if(row.id===prior){
    for(const t of batch.targets)t.awaitingRotation=old.backs.includes(t.backKey)&&!retained.has(t.key);
   }
  }
  return;
 }
}
