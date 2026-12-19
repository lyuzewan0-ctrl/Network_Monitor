import {overlaps} from './exclusion-decisions.mjs';
import {excludedAt,proofAllowed} from './manual-exclusions.mjs';
import {isIP} from 'node:net';
import {checkingExit} from './geo-campaign.mjs';
import {invalidatesPath,GEO_ERRORS} from './geo-errors.mjs';
export const ADMISSION = Object.freeze({lookahead:15,leadMs:3600000,validMs:7*86400000});
// A manual assignment is a quota policy, never proof of an exit path.
export function trustedExit(node,g,now=Date.now()) {
 if(excludedAt(g.manualExclusions??[],node,now))return false;
 const r=g.results?.[node.key],v=r?.valid;
 if(v&&[v.queriedAt,v.verifiedAt].some(at=>!proofAllowed(g.manualExclusions??[],node,at,now)||(g.manualExclusions??[]).some(r=>r.undoRequestedAt&&overlaps(r,at,at))))return false;
 if(!v||!isIP(v.ip)||!/^[A-Z]{2}$/.test(v.region)||!v.source||invalidatesPath(r.error))return false;
 const version=node.configVersion??node.id;
 if(!version||v.configVersion!==version)return false;
 const bound=v.nodeKey?v.nodeKey===node.key&&v.sourceId===(node.sourceId??null):
   node.id&&v.evidence?.length&&v.evidence.every(e=>e.targetId===node.id&&e.sourceId===node.sourceId&&e.configVersion===version);
 return Boolean(bound&&[v.queriedAt,v.verifiedAt].every(t=>Number.isFinite(t)&&now>=t&&now-t<ADMISSION.validMs)&&(!r.observedIP||r.observedIP===v.ip));
}
// A completed network query counts even when the provider or proxy fails.
// Preparation failures and interrupted jobs still need an actual query attempt.
export function completedExitAttempt(node,g,now=Date.now()) {
 const r=g.results?.[node.key];
 if(!r)return null;
 let attempt=r.completedAttempt;
 // Older records bind attempts through their stable node key and config version.
 if(!attempt&&!checkingExit(g,node.key)&&r.attemptedVersion&&
   (r.valid?.configVersion===r.attemptedVersion&&!r.error||
    ['exit_ip','region'].includes(r.failure?.operation)&&['connect','tls','request','response','route'].includes(GEO_ERRORS[r.error]?.[0]))) {
  attempt={nodeKey:node.key,sourceId:node.sourceId??null,configVersion:r.attemptedVersion,
   startedAt:r.lastAttemptAt,finishedAt:r.finishedAt,error:r.error??null};
 }
 if(!attempt||attempt.nodeKey!==node.key||attempt.sourceId!==(node.sourceId??null)||
   attempt.configVersion!==(node.configVersion??node.id)||!attempt.configVersion)return null;
 const {startedAt,finishedAt}=attempt;
 if(!Number.isFinite(startedAt)||!Number.isFinite(finishedAt)||startedAt>finishedAt||finishedAt>now)return null;
 const rules=g.manualExclusions??[];
 if(![startedAt,finishedAt].every(at=>proofAllowed(rules,node,at,now))||
   rules.some(rule=>rule.undoRequestedAt&&overlaps(rule,startedAt,finishedAt)))return null;
 return attempt;
}
export function admissionChecked(node,g,now=Date.now()) {
 return trustedExit(node,g,now)||Boolean(completedExitAttempt(node,g,now));
}
export function admissionStatus(node,g,now) {
 const verified=trustedExit(node,g,now);
 const checked=verified||Boolean(completedExitAttempt(node,g,now));
 return {admissionVerified:verified,admissionChecked:checked,
  admissionState:verified?'verified':checked?'attempted':'pending_verification'};
}
// Verification is a commit gate, never a FIFO filter.
export function admissionQueue(queue) { return [...queue]; }
export function admissionReady(keys,nodes,g,now) {
 return keys.every(k=>!excludedAt(g.manualExclusions??[],nodes[k],now)&&(!g.useLookup||admissionChecked(nodes[k],g,now)));
}
// The collector supplies the very same region/FIFO plan used for admission.
// Do not expand the search when a selected candidate fails or is throttled.
export function preAdmissionKeys(s,g,planned,now) {
 const p=s?.profiles?.[s.currentProfile];
 if(!p||!s.enabled||s.pending||!g.useLookup)return [];
 return (planned?.incoming??[]).filter(k=>p.queue.includes(k)&&!trustedExit(p.nodes[k],g,now));
}
export function syncFrontFifo(p) {
 if(!p)return [];
 const active=Object.keys(p.active).filter(k=>p.active[k].enteredAt!=null);
 const keys=new Set(active);
 const prior=[...new Set(p.frontFifo??[])].filter(k=>keys.has(k));
 const added=active.filter(k=>!prior.includes(k)).sort((a,b)=>p.active[a].enteredAt-p.active[b].enteredAt||a.localeCompare(b));
 p.frontFifo=[...prior,...added];return p.frontFifo;
}
