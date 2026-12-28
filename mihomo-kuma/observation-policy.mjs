import {evaluationRecords} from './manual-exclusions.mjs';
import {configHash} from './source-catalog.mjs';

// Only the explicit TLS client fingerprint is a soft boundary. Credentials,
// transport, TLS verification, DNS and every unknown option remain strict.
export function connectionIdentity(config){
  const {name,'client-fingerprint':fingerprint,...connection}=config;
  return connection;
}
export function observationIdentity(config,doc={}){
  return configHash([connectionIdentity(config),doc.dns,doc.hosts,doc.ipv6]);
}
export const versionsFor=node=>[...new Set([...(node?.observationVersions??[]),node?.configVersion].filter(Boolean))];
export const versionFilter=node=>node?.configVersion?JSON.stringify(versionsFor(node)):null;
export const sameObservation=(a,b)=>Boolean(a&&b&&(a.configVersion===b.configVersion||a.observationVersion&&a.observationVersion===b.observationVersion));
export function inheritObservation(prior,next){
  return {...next,observationVersions:sameObservation(prior,next)?[...new Set([...versionsFor(prior),...versionsFor(next)])]:versionsFor(next)};
}
export function currentEvidence(records,node,now,resumedAt=null){
  const rows=records.filter(r=>r.config_version===node.configVersion&&r.detected_at>=(node.versionSince??0)&&r.admitted&&r.provenance==='production'&&['success','timeout','connection_failure','http_status'].includes(r.kind));
  const latest=rows.at(-1),failures=rows.filter(r=>r.kind!=='success').length;
  let streak=0;for(let i=records.length-1;i>=0;i--){const r=records[i];if(r.detected_at<resumedAt||r.exclusion==='MANUAL_EXCLUSION'||r.kind==='success')break;if(rows.includes(r))streak++;}
  const samples=rows.length,failureRate=samples?failures/samples:null;
  const awaitingSuccess=resumedAt!=null&&!rows.some(r=>r.detected_at>=resumedAt&&r.kind==='success');
  const state=!latest||awaitingSuccess||now-latest.detected_at>90000?'pending':streak>=3||samples>=10&&failureRate>=.3?'degraded':samples<30?'pending':'verified';
  return {configVersion:node.configVersion,since:node.versionSince??null,samples,failures,failureRate,currentFailureStreak:streak,lastAt:latest?.detected_at??null,state};
}
export function withEvidence(analysis,records,node,now){
  const currentVersion=currentEvidence(evaluationRecords(records,node,analysis.manualExclusions??[]),node,now,analysis.resumedAt),mixed=versionsFor(node).length>1;
  const reasons=[...analysis.rankingReasons];
  const pendingResume=analysis.resumedAt!=null&&(!analysis.lastDetection?.admitted||analysis.lastDetection.at<analysis.resumedAt);
  if(pendingResume)reasons.push('current_version_pending');
  else if(mixed&&currentVersion.state!=='verified')reasons.push(currentVersion.state==='degraded'?'current_version_degraded':'current_version_pending');
  const evaluationEligible=!pendingResume&&analysis.rankingEligible&&(!mixed||currentVersion.samples>=30&&currentVersion.lastAt!=null&&now-currentVersion.lastAt<=90000);
  return {...analysis,evaluationEligible,scoreScope:mixed?'connection_history_across_fingerprints':'current_config',currentVersion,rankingReasons:reasons,rankingEligible:reasons.length===0};
}
