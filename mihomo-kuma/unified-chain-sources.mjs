import {monitorWindow} from './monitor-time.mjs';
import {blocksEvaluation} from './exclusion-decisions.mjs';
import {activeRules,readPolicy} from './manual-exclusions.mjs';
import {syncFrontFifo} from './admission.mjs';
import {libraryVault} from './subscription-manager.mjs';
import {StabilityStore} from './stability-store.mjs';
import {analyzeNode} from './stability-analysis.mjs';
import path from 'node:path';
import {signature} from './subscription-model.mjs';
import {versionFilter,withEvidence,observationIdentity} from './observation-policy.mjs';
export function qualifiedDirect(store,nodes,now=Date.now()){
 const state=store.meta('rotation'),profile=state?.profiles[state.currentProfile];
 const order=syncFrontFifo(profile);
 nodes=order.map(k=>nodes.find(n=>n.key===k)).filter(Boolean);
 const duration=6*3600000,clock=monitorWindow(store,now,duration),start=clock.start,delays=store.scheduleDelays(start,now);
 // A faster chain round can finish while ordinary results await confirmation.
 // Keep explicit exclusions visible, but pending rows cannot replace evidence.
 const query=store.db.prepare(`SELECT r.*,v.config_version FROM records r JOIN record_versions v ON v.id=r.id
   WHERE r.node_key=? AND v.config_version IN (SELECT value FROM json_each(?)) AND r.detected_at>? AND r.detected_at<=?
   AND (r.admitted=1 OR r.exclusion IS NOT NULL) ORDER BY r.detected_at,r.id`);
 const events=store.db.prepare('SELECT * FROM events WHERE at>? AND at<=?').all(start,now),producer=store.meta('producer');
 return nodes.filter(n=>!n.migrationOnly&&(!n.chainConfig||signature(n.chainConfig)===signature(n.config))).map(n=>{const entry=profile.active[n.key],since=Math.max(start,entry.preserveHistory?start:entry.enteredAt);const rows=query.all(n.key,versionFilter(n),since,now);const r=withEvidence(analyzeNode({...n,active:true},rows,events,{now,duration,producer,clock,delays,exclusions:activeRules(store)}),rows,n,now);return {key:n.chainKey??n.key,configVersion:n.chainVersion??n.configVersion,ordinaryVersion:n.configVersion,windowStart:since,windowEnd:now,exclusionRevision:readPolicy(store).revision,qualified:!blocksEvaluation(store,since,now)&&r.rankingEligible&&r.lastDetection?.admitted&&now-r.lastDetection.at<=3600000&&producer?.state==='running'&&now-producer.heartbeat<70000,score:r.riskScore,samples:r.samples,coverage:r.coverage.ratio,at:now};}).filter(r=>r.qualified);
}
export class UnifiedChainSources{
 constructor(root,{vault=libraryVault(root),ordinaryFile=path.join(root,'runtime','stability.sqlite')}={}){Object.assign(this,{root,vault,ordinaryFile});}
 async init(){await this.refresh();return this;}
 async refresh(){
  const d=await this.vault.read();if(!d.sources)throw Error('LIBRARY_UNAVAILABLE');
  const fronts=Object.values(d.sources).filter(s=>s.enabled&&s.kind==='front').flatMap(s=>s.nodes.map(n=>({...n,sourceName:s.name}))),backs=Object.values(d.sources).filter(s=>s.enabled&&s.kind==='back').flatMap(s=>s.nodes.map(n=>({...n,sourceName:s.name})));
  this.data={fronts:fronts.map(n=>({...n,key:n.chainKey??n.key,ordinaryKey:n.key,ordinarySourceId:n.sourceId,sourceId:n.chainSourceId??n.sourceId,configVersion:n.chainVersion??n.configVersion,observationVersion:observationIdentity(n.chainConfig??n.config,{dns:d.chain.dns??{}}),observationVersions:n.chainKey?n.chainObservationVersions:n.observationVersions,versionSince:n.chainKey?n.chainVersionSince:n.versionSince,config:n.chainConfig??n.config})),backs,selected:d.chain.selected,createdAt:d.chain.createdAt,refreshedAt:Math.max(0,...Object.values(d.sources).map(s=>s.lastSuccessAt??0)),dns:d.chain.dns??{}};
  const store=new StabilityStore(this.ordinaryFile,{readOnly:true});try{
   // Read qualifications and the FIFO queue from one ordinary pool snapshot.
   store.db.exec('BEGIN');
   this.qualified=qualifiedDirect(store,fronts);const s=store.meta('rotation'),p=s?.profiles[s.currentProfile];
   this.frontQueue=syncFrontFifo(p).map(k=>fronts.find(n=>n.key===k)).filter(n=>n&&!n.migrationOnly).map(n=>({key:n.chainKey??n.key,ordinaryKey:n.key,enteredAt:p.active[n.key].enteredAt}));}finally{store.close();}return true;
 }
 metadata(){const clean=({key,sourceId,sourceName,name,configVersion,ordinaryKey,ordinarySourceId,observationVersion,observationVersions,versionSince,config})=>({protocol:config?.type,key,sourceId,sourceName,name,configVersion,ordinaryKey,ordinarySourceId,observationVersion,observationVersions,versionSince});return {fronts:this.data.fronts.map(clean),backs:this.data.backs.map(clean),selected:this.data.selected,createdAt:this.data.createdAt,qualified:this.qualified,frontQueue:this.frontQueue,unified:true};}
 front(key){return this.data.fronts.find(n=>n.key===key);}
 back(key){return this.data.backs.find(n=>n.key===key);}
}
