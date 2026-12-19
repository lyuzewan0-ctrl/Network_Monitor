import {config} from '../network-monitor.config.cjs';
import {checkingExit} from './geo-campaign.mjs';
import {ordinaryCapacity,validateCapacity,ORDINARY_BATCH,MAX_CAPACITY} from './pool-capacity.mjs';
import {concurrencyPlan,thresholds} from './ordinary-concurrency.mjs';
import {undoOrdinary,blocksEvaluation} from './exclusion-decisions.mjs';
import {activeRules,readPolicy,excludedAt,excludedDuration,evaluationRecords} from './manual-exclusions.mjs';
import {ADMISSION,admissionReady,admissionQueue,admissionStatus,admissionChecked,completedExitAttempt,preAdmissionKeys,syncFrontFifo,trustedExit} from './admission.mjs';
import { randomUUID } from 'node:crypto';
import {sameObservation,versionFilter,withEvidence} from './observation-policy.mjs';
import { analyzeNode, evictionOrder, evaluationStart, observationReader, WINDOWS, SCORE_VERSION, RANKING_POLICY } from './stability-analysis.mjs';
import { VALID_TYPES } from './stability-store.mjs';
import { DEFAULT_RULES, validateRules, planRegions, takeCandidates, regionCounts } from './regions.mjs';
import { geoState, regionDetails } from './geolocation.mjs';
import {EARLY,earlyState,resetEarly,candidateQueue,recordEarlyRound,earlyEligible,earlyAllowance} from './early-rotation.mjs';

export {DEFAULT_CAPACITY as CAPACITY} from './pool-capacity.mjs';
export const BATCH = ORDINARY_BATCH;
export const MAX_PINNED = 5;
const RETRY_MS = 60000;
// Slow, healthy rounds can exceed 90 seconds. This freshness limit does not
// invent samples or change the analyzer's continuity semantics.
const FRESH_MS = 300000;
const cleanNode = n => ({ key:n.key, name:n.name, id:n.id, region:n.region ?? 'OTHER',...(n.sourceId?{sourceId:n.sourceId,sourceName:n.sourceName,configVersion:n.configVersion,observationVersion:n.observationVersion,observationVersions:n.observationVersions,versionSince:n.versionSince,entryAddress:n.entryAddress,entryPort:n.entryPort}:{} ) });
// Evenly distribute newcomers across the whole queue, preserving each stream's order.
export function mergeCandidates(old,added) {
 const merged=[];let i=0,j=0;
 while(i<old.length||j<added.length){if(i<old.length&&(j>=added.length||(i+1)/(old.length+1)<=(j+1)/(added.length+1)))merged.push(old[i++]);else merged.push(added[j++]);}
 return merged;
}
// One-time repair for candidates imported under the former protected-prefix policy.
export function mixCandidateSources(queue,nodes) {
 const groups=new Map();
 for(const key of queue){const source=nodes[key]?.sourceId??'';if(!groups.has(source))groups.set(source,[]);groups.get(source).push(key);}
 return [...groups.values()].flatMap(keys=>keys.map((key,index)=>({key,rank:(index+1)/(keys.length+1)})))
   .sort((a,b)=>a.rank-b.rank).map(n=>n.key);
}
const summary = n => Object.fromEntries(['key','name','monitor_id','samples','failures','riskScore','p95',
  'consecutivePenalty','longestFailure','firstDetection','lastDetection','enteredAt','scoreStart','scoredAt',
  'effectiveRegion','decision','explorationRegion','earlyEvidence','coverage','rankingEligible','rankingReasons'].map(k=>[k,n[k]??null]));

export class Rotation {
  constructor(store,{readOnly=false,excludedNames=config.filters.excludedNodeNames}={}) {
    this.store = store;
    if(readOnly)return;
    store.db.exec(`CREATE TABLE IF NOT EXISTS rotation_log (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS rotation_log_time ON rotation_log(at);
      CREATE TABLE IF NOT EXISTS rotation_history (
        id TEXT NOT NULL, node_key TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(id,node_key));
      CREATE INDEX IF NOT EXISTS rotation_history_node ON rotation_history(node_key,at);`);
    store.transaction(()=>{
      if (!this.state()) this.save({ enabled:true, period:'24h', window:'24h', currentProfile:null,
        profiles:{}, nextDue:null, retryAt:null, recoveryAfter:null, lastRoundAt:null, pending:null, revision:0, historyRankingVersion:1 });
      const s=this.state();
      if(!s.regionVersion){
        s.regionRules=structuredClone(DEFAULT_RULES);s.fairness={sequence:0,last:{}};
        s.excludedNames=s.excludedNames??[];
        s.regionVersion=1;this.save(s);
      }
      // Preserve exclusions already stored in older databases. Track configured
      // entries separately so future configuration changes can remove them.
      const previousConfigured=new Set(s.configuredExcludedNames??[]);
      s.excludedNames=[...new Set([...(s.excludedNames??[]).filter(name=>!previousConfigured.has(name)),...excludedNames])];
      s.configuredExcludedNames=[...excludedNames];
      this.save(s);
      if(!s.historyRankingVersion) {
        // Repair the first rollout: continuously monitored seed nodes already
        // had usable history. Starting rotation must not empty their ranking.
        // A node that has exited must still qualify afresh on reentry.
        const prior=store.db.prepare(`SELECT 1 FROM records WHERE node_key=? AND detected_at<?
          AND admitted=1 AND provenance='production' AND kind IN ('success','timeout','connection_failure','http_status') LIMIT 1`);
        const exited=store.db.prepare('SELECT 1 FROM rotation_history WHERE node_key=? LIMIT 1');
        for(const p of Object.values(s.profiles))for(const [key,entry] of Object.entries(p.active))
          if(entry.enteredAt!=null&&!exited.get(key)&&prior.get(key,entry.enteredAt))entry.preserveHistory=true;
        s.historyRankingVersion=1;this.save(s);
      }
      if(!s.scheduleAlignmentVersion) {
        // Repair an unmodified legacy cycle deadline using its actual apply
        // completion. Do not shift manual schedules or mid-cycle vacancy fills.
        const applied=store.db.prepare(`SELECT at,data FROM rotation_log WHERE status='applied'
          AND kind IN ('initialize','configuration','rotation') ORDER BY at DESC,rowid DESC LIMIT 1`).get();
        const period=applied?JSON.parse(applied.data).period:null;
        if(!s.pending&&applied&&period===s.period&&s.nextDue===applied.at+WINDOWS[period]&&s.lastAppliedAt>applied.at){
          const from=s.nextDue;s.nextDue=s.lastAppliedAt+WINDOWS[period];
          this.log('schedule_alignment',{from,nextDue:s.nextDue,appliedAt:s.lastAppliedAt},Date.now());
        }
        s.scheduleAlignmentVersion=1;this.save(s);
      }
      if(!s.seedObservationVersion&&!s.pending) {
        const initial=store.db.prepare("SELECT at,data FROM rotation_log WHERE kind='initialize' AND status='applied' ORDER BY at,rowid").all()
          .find(l=>JSON.parse(l.data).profile===s.currentProfile);
        const changes=[];
        if(initial) {
          const details=JSON.parse(initial.data),seeds=new Set(details.incoming.map(n=>n.key));
          for(const [key,entry] of Object.entries(s.profiles[s.currentProfile].active)) {
            if(!seeds.has(key)||!entry.preserveHistory||entry.enteredAt==null||entry.observationOrigin)continue;
            const start=this.retainedObservationStart(key,s.currentProfile,entry.enteredAt);
            if(start==null||start>=entry.enteredAt)continue;
            const before={enteredAt:entry.enteredAt,observeUntil:entry.observeUntil};
            entry.observeUntil=start+(entry.observeUntil-entry.enteredAt);entry.enteredAt=start;
            entry.observationOrigin='retained_history';
            changes.push({key,before,enteredAt:entry.enteredAt,observeUntil:entry.observeUntil});
          }
          // Only advance the original, unedited first cycle. Later exchanges,
          // vacancy fills and user schedule changes retain their own deadlines.
          const rescheduled=store.db.prepare('SELECT kind,data FROM rotation_log WHERE at>?').all(initial.at).some(l=>
            ['rotation','configuration'].includes(l.kind)||(l.kind==='settings'&&['enabled','period'].some(k=>Object.hasOwn(JSON.parse(l.data),k))));
          const initialApply=changes.length?Math.max(...changes.map(c=>c.before.enteredAt)):null;
          const previousDue=s.nextDue;
          if(changes.length&&!rescheduled&&s.period===details.period&&
             [initial.at+WINDOWS[s.period],initialApply+WINDOWS[s.period]].includes(s.nextDue)) {
            s.nextDue=Math.max(...changes.map(c=>c.observeUntil));s.retryAt=null;
          }
          if(changes.length){s.revision++;this.log('seed_observation_inherited',{changes,previousDue,nextDue:s.nextDue},Date.now());}
        }
        s.seedObservationVersion=1;this.save(s);
      }
    });
  }
  retainedObservationStart(key,profile,before) {
    // Inventory first_seen can belong to an unmonitored candidate. Only real,
    // confirmed production observations of an active, never-exited seed count.
    const node=this.store.db.prepare('SELECT active,profile FROM nodes WHERE key=?').get(key);
    if(!node?.active||node.profile!==profile||
       this.store.db.prepare('SELECT 1 FROM rotation_history WHERE node_key=? LIMIT 1').get(key)||
       this.store.db.prepare("SELECT 1 FROM events WHERE node_key=? AND kind='paused' AND at<=? LIMIT 1").get(key,before))return null;
    const rows=this.store.db.prepare(`SELECT detected_at FROM records WHERE node_key=? AND profile=? AND detected_at<?
      AND admitted=1 AND provenance='production' AND kind IN ('success','timeout','connection_failure','http_status') ORDER BY detected_at DESC`).all(key,profile,before);
    if(!rows.length||before-rows[0].detected_at>FRESH_MS)return null;
    let start=rows[0].detected_at;
    for(const row of rows.slice(1)){if(start-row.detected_at>FRESH_MS)break;start=row.detected_at;}
    return start;
  }
  // Normalize legacy independent windows on every read/write, including while
  // applying an already committed batch. Do not reset schedule or node history.
  state() { const s=this.store.meta('rotation');if(s)s.window=s.period;return s; }
  save(s) { syncFrontFifo(s.profiles[s.currentProfile]);s.window=s.period;this.store.meta('rotation',s); }
  log(kind, data, at, status='applied', id=randomUUID()) {
    this.store.db.prepare('INSERT INTO rotation_log VALUES (?,?,?,?,?)').run(id,at,kind,status,JSON.stringify({...data,exclusionRevision:readPolicy(this.store).revision}));
    return id;
  }
  recover(now=Date.now()) {
    this.store.transaction(()=>{
      const s=this.state(); s.recoveryAfter=now; s.retryAt=null;
      resetEarly(s);
      this.log('restart',{freshSamplesRequired:30,overdue:Boolean(s.nextDue && s.nextDue<=now)},now);
      this.save(s);
    });
  }
  collectionError(now=Date.now()) {
    this.store.transaction(()=>{const s=this.state();s.recoveryAfter=now;resetEarly(s);this.save(s);});
  }
  beginRound(now=Date.now()) {
    return this.store.transaction(()=>{
      const s=this.state();
      if(s.lastStartedAt && now-s.lastStartedAt>FRESH_MS){s.recoveryAfter=now;resetEarly(s);}
      s.lastStartedAt=now;this.save(s);
      // A batch recovered at this round's start also consumes its admission
      // budget; acknowledgement loss must not permit a second five-node fill.
      const pending=s.pending?this.store.db.prepare('SELECT data FROM rotation_log WHERE id=?').get(s.pending.id):null;
      s.roundAdmissions=pending?Math.min(BATCH,JSON.parse(pending.data).incoming.length):0;
      s.roundExitedKeys=[];this.save(s);
      return {adaptiveConcurrency:s.adaptiveConcurrency,concurrencyGeneration:s.concurrencyGeneration};
    });
  }
  configure(input,now=Date.now()) {
    if (!input || typeof input!=='object' || Array.isArray(input) || !Object.keys(input).length ||
      Object.keys(input).some(k=>!['enabled','period','window','pin','regionRules','capacity','adaptiveConcurrency'].includes(k)) ||
      ('adaptiveConcurrency' in input && typeof input.adaptiveConcurrency!=='boolean') ||
      ('enabled' in input && typeof input.enabled!=='boolean') ||
      ('period' in input && !Object.hasOwn(WINDOWS,input.period)) ||
      ('window' in input && !Object.hasOwn(WINDOWS,input.window))) throw new Error('INVALID_ROTATION_SETTINGS');
    if('regionRules' in input)validateRules(input.regionRules);
    if('capacity' in input)validateCapacity(input.capacity);
    return this.store.transaction(()=>{
      const s=this.state();
      if('capacity' in input){
        if(s.pending)throw Error('ROTATION_APPLYING');
        const fixed=Object.values(s.profiles[s.currentProfile]?.active??{}).filter(n=>n.pinned).length;
        if(input.capacity<fixed)throw Error('CAPACITY_BELOW_PINNED');
        s.capacity=input.capacity;s.retryAt=null;
      }
      if('adaptiveConcurrency' in input && input.adaptiveConcurrency!==(s.adaptiveConcurrency??false)){
        s.adaptiveConcurrency=input.adaptiveConcurrency;
        s.concurrencyGeneration=(s.concurrencyGeneration??0)+1;
      }
      if(input.window&&input.window!==(input.period??s.period))throw new Error('INVALID_ROTATION_SETTINGS');
      if('regionRules' in input){if(s.pending)throw new Error('ROTATION_APPLYING');s.regionRules=structuredClone(input.regionRules);s.retryAt=null;}
      if (input.pin) {
        const {key,pinned}=input.pin;
        const p=s.profiles[s.currentProfile];
        if (s.pending) throw new Error('ROTATION_APPLYING');
        if (typeof key!=='string' || typeof pinned!=='boolean' || !p || !Object.hasOwn(p.active,key)) throw new Error('INVALID_PIN');
        if (pinned && !p.active[key].pinned && Object.values(p.active).filter(n=>n.pinned).length>=MAX_PINNED) throw new Error('PIN_LIMIT');
        p.active[key].pinned=pinned;
      } else if ('pin' in input) throw new Error('INVALID_PIN');
      if (input.period && input.period!==s.period) {
        s.period=input.period;
        s.window=input.period;
        s.nextDue=now+WINDOWS[s.period]; s.retryAt=null;
        for (const p of Object.values(s.profiles)) for(const n of Object.values(p.active))
          if(n.enteredAt!=null)n.observeUntil=Math.max(n.observeUntil,n.enteredAt+WINDOWS[s.period]);
      }
      if(input.window)s.window=input.window;
      if ('enabled' in input && input.enabled!==s.enabled) {
        s.enabled=input.enabled; s.nextDue=now+WINDOWS[s.period]; s.retryAt=null;
        if(s.enabled)s.recoveryAfter=now;
        resetEarly(s);
      }
      s.revision++;
      this.log('settings',input,now); this.save(s);
      return {enabled:s.enabled,period:s.period,window:s.window,revision:s.revision,capacity:ordinaryCapacity(s),adaptiveConcurrency:s.adaptiveConcurrency??false,regionRules:s.regionRules};
    });
  }
  capacityPreview(capacity,now=Date.now(),s=this.state(),scores=this.scores(s,now)) {
    validateCapacity(capacity);
    const current=scores.length;
    const excess=Math.max(0,current-capacity);
    const ordered=evictionOrder(scores.filter(n=>n.eligible));
    const outgoing=ordered.slice(0,excess).map(summary);
    const deadlines=scores.filter(n=>!n.pinned).map(n=>Math.max(n.observeUntil??now,(n.enteredAt??now)+WINDOWS[s.period])).sort((a,b)=>a-b);
    const due=Math.max(s.nextDue??now,now,excess?deadlines[excess-1]??now:now);
    return {current,target:capacity,excess,outgoing,waiting:excess-outgoing.length,
      notBefore:due,ready:excess>0&&outgoing.length===excess&&!s.pending&&now>=(s.nextDue??0),
      pending:Boolean(s.pending),fixed:scores.filter(n=>n.pinned).length,
      waitingReason:scores.some(n=>n.reason==='excluded_decision_window')?'评价窗口包含手动排除时段，等待保护解除':excess?'等待轮换时间、观察及有效覆盖达标':'按自然轮次应用',
      note:excess?'轮次结束且观察及有效覆盖达标后，按风险排序缩容；固定节点保留。名单会在执行时复评，历史和保留成员的观察进度不变。':current<capacity?'下一自然轮次按已有 FIFO、地区规则和核验条件逐步补位，每轮最多 5 个。':'已达到目标容量。'};
  }
  async finishCapacity(now,onProgress) {
    let changed=false;
    this.store.transaction(()=>{
      const s=this.state(),p=s.profiles[s.currentProfile];
      if(!p||s.pending||Object.keys(p.active).length<=ordinaryCapacity(s))return;
      const plan=this.capacityPreview(ordinaryCapacity(s),now,s);
      s.lastRoundAt=now;
      if(!plan.ready){this.save(s);return;}
      const outgoing=plan.outgoing.map(n=>n.key);
      for(const key of outgoing){delete p.active[key];if(!p.queue.includes(key))p.queue.push(key);if(p.waiting)p.waiting[key]=now;}
      s.roundExitedKeys=[...(s.roundExitedKeys??[]),...outgoing];
      this.prepare(s,'capacity',outgoing,[],plan.outgoing,now,{capacity:ordinaryCapacity(s),reason:'manual_capacity'});
      s.nextDue=now+WINDOWS[s.period];s.retryAt=null;s.revision++;this.save(s);changed=true;
    });
    if(changed)await this.apply(onProgress);
    return changed;
  }
  archive(id, nodes, now) {
    const insert=this.store.db.prepare('INSERT OR IGNORE INTO rotation_history VALUES (?,?,?,?)');
    for(const n of nodes)insert.run(id,n.key,now,JSON.stringify(summary(n)));
  }
  prepare(s,kind,outgoing,incoming,scores,now,details={}) {
    if(s.pending)this.store.db.prepare("UPDATE rotation_log SET status='superseded' WHERE id=?").run(s.pending.id);
    const p=s.profiles[s.currentProfile];
    const geolocation=geoState(this.store);
    const data={admissionEvidence:incoming.map(key=>{
      const node=p.nodes[key],valid=geolocation.results?.[key]?.valid;
      const attempt=completedExitAttempt(node,geolocation,now);
      return {key,times:trustedExit(node,geolocation,now)?[valid.queriedAt,valid.verifiedAt]:attempt?[attempt.startedAt,attempt.finishedAt]:[]};
    }),undoBefore:s.admissionRollback??null,profile:s.currentProfile,period:s.period,window:s.window,scoreVersion:SCORE_VERSION,rankingPolicy:RANKING_POLICY,
      outgoing:outgoing.map(k=>scores.find(n=>n.key===k)?summary(scores.find(n=>n.key===k)):{key:k}),
      incoming:incoming.map(k=>p.nodes[k]??{key:k}),...details};
    const id=this.log(kind,data,now,'applying');
    this.archive(id,scores.filter(n=>outgoing.includes(n.key)),now);
    for(const key of outgoing)this.store.event('paused',now,key,'rotation:'+id+':'+key);
    s.pending={id,profile:s.currentProfile,at:now,resetCycle:kind==='rotation'||Boolean(details.resetSchedule)};
  }
  // Inventory reconciliation is called only outside probe execution. A pending
  // desired roster is durable before the first remote pause/resume operation.
  sync(live,initialKeys=[],now=Date.now()) {
    this.store.transaction(()=>{
      const s=this.state(), switched=s.currentProfile!==live.profile;
      const old=s.profiles[s.currentProfile];
      const excludedKeys=new Set(Object.values(old?.nodes??{}).filter(n=>s.excludedNames.includes(n.name)).map(n=>n.key));
      const oldScores=switched&&old?this.scores(s,now):[];
      let p=s.profiles[live.profile];
      const first=!p;
      if(!p)p=s.profiles[live.profile]={active:{},queue:[],nodes:{}};
      const unique=[...new Map(live.nodes.filter(n=>!s.excludedNames.includes(n.name)).map(n=>[n.key,cleanNode(n)])).values()];
      const keys=new Set(unique.map(n=>n.key));
      const outgoing=switched?Object.keys(old?.active??{}):Object.keys(p.active).filter(k=>!keys.has(k));
      const scores=switched?oldScores:outgoing.length?this.scores(s,now):[];
      s.currentProfile=live.profile;
      for(const n of unique){const entry=p.active[n.key],old=p.nodes[n.key];if(entry&&old?.configVersion&&n.configVersion&&!sameObservation(old,n)){entry.enteredAt=now;entry.observeUntil=now+WINDOWS[s.period];entry.preserveHistory=false;this.store.event('config_change',now,n.key);}}
      p.nodes=Object.fromEntries(unique.map(n=>[n.key,n]));
      for(const key of Object.keys(p.active))if(!keys.has(key))delete p.active[key];
      if(first) {
        for(const key of [...new Set(initialKeys)].filter(k=>keys.has(k)).slice(0,ordinaryCapacity(s)))
          p.active[key]={enteredAt:null,observeUntil:null,pinned:false,preserveHistory:true};
      }
      p.queue=[...new Set(p.queue)].filter(k=>keys.has(k)&&!p.active[k]);
      const queued=new Set(p.queue);
      const added=unique.filter(n=>!p.active[n.key]&&!queued.has(n.key)).map(n=>n.key);
      if(live.multiSource){
        p.waiting??={};p.queuedRound??={};
        for(const k of p.queue)p.waiting[k]??=now;
        p.queue=mergeCandidates(p.queue,added);
        for(const k of added){p.waiting[k]=now;p.queuedRound[k]=s.lastStartedAt;}
        if(!p.candidateMixVersion){
          const before=[...p.queue];p.queue=mixCandidateSources(p.queue,p.nodes);p.candidateMixVersion=1;
          if(before.some((k,i)=>k!==p.queue[i])){s.revision++;this.log('candidate_mix',{profile:live.profile,before,after:p.queue},now);}
        }
      }else p.queue.push(...added);
      const g=geoState(this.store),regionOf=n=>regionDetails(n,g,now).effectiveRegion;
      const counts=regionCounts(Object.keys(p.active).map(k=>p.nodes[k]),regionOf);
      const available=admissionQueue(this.queue(s,p,now),p.nodes,g,now);
      const slots=first&&!live.multiSource?ordinaryCapacity(s)-Object.keys(p.active).length:Math.min(BATCH-(s.roundAdmissions??0),ordinaryCapacity(s)-Object.keys(p.active).length);
      const selected=takeCandidates(available,p.nodes,counts,s.regionRules,new Set(),slots,regionOf);
      const incoming=admissionReady(selected.incoming,p.nodes,g,now)?selected.incoming:[],skipped=selected.skipped;
      if(!first||live.multiSource)s.roundAdmissions=(s.roundAdmissions??0)+incoming.length;
      s.admissionQueueBefore=[...p.queue];
      p.queue=p.queue.filter(k=>!incoming.includes(k));
      for(const key of incoming)p.active[key]={enteredAt:null,observeUntil:null,pinned:false};
      if(switched) {
        resetEarly(s);
        for(const n of Object.values(p.active)){n.enteredAt=null;n.observeUntil=null;if(!first)n.preserveHistory=false;}
        s.nextDue=now+WINDOWS[s.period];s.recoveryAfter=now;s.retryAt=null;
      }
      const inherited=[];
      if(first)for(const [key,entry] of Object.entries(p.active))if(entry.preserveHistory) {
        const start=this.retainedObservationStart(key,live.profile,now);
        if(start!=null){entry.enteredAt=start;entry.observeUntil=start+WINDOWS[s.period];entry.observationOrigin='retained_history';inherited.push({key,enteredAt:start,observeUntil:entry.observeUntil});}
      }
      if(inherited.length)s.nextDue=Math.max(...inherited.map(n=>n.observeUntil));
      const entering=Object.keys(p.active).filter(k=>first||p.active[k].enteredAt==null);
      if(switched||outgoing.length||incoming.length) {
        this.prepare(s,first?'initialize':'configuration',outgoing,entering,scores,now,{skipped,resetSchedule:switched&&!inherited.length,inherited,
          reason:outgoing.some(k=>excludedKeys.has(k))?'persistent_exclusion':'inventory_change'});
        s.revision++;
      }
      // Candidates exist in the independent catalog without pretending that
      // they have ever been monitored. They do not become active until admission commits.
      const insert=this.store.db.prepare(`INSERT INTO nodes VALUES (?,?,?,?,NULL,?,0)
        ON CONFLICT(key) DO UPDATE SET name=excluded.name,region=excluded.region`);
      for(const n of unique)insert.run(n.key,live.profile,n.name,n.region,now);
      this.save(s);
    });
  }
  undoExclusions(onProgress=()=>{},now=Date.now()){return undoOrdinary(this,onProgress,now);}
  selected(live) {
    const s=this.state();
    if(s.currentProfile!==live.profile)return [];
    return [...new Map(live.nodes.filter(n=>s.profiles[s.currentProfile]?.active[n.key]).map(n=>[n.key,n])).values()];
  }
  revalidatePending(now) {
    return this.store.transaction(()=>{
      const s=this.state(),p=s.profiles[s.currentProfile],g=geoState(this.store);if(!s.pending)return false;
      const detail=JSON.parse(this.store.db.prepare('SELECT data FROM rotation_log WHERE id=?').get(s.pending.id).data);
      const incoming=detail.incoming.filter(n=>p.active[n.key]?.enteredAt==null).map(n=>n.key);
      const regionOf=n=>regionDetails(n,g,now).effectiveRegion;
      const counts=regionCounts(Object.keys(p.active).filter(k=>!incoming.includes(k)).map(k=>p.nodes[k]),regionOf);
      const policy=readPolicy(this.store);
      const valid=(!s.admissionRollback||(detail.exclusionRevision??0)===policy.revision)&&admissionReady(incoming,p.nodes,g,now)&&takeCandidates(incoming,p.nodes,counts,s.regionRules,new Set(),incoming.length,regionOf).incoming.length===incoming.length;
      if(this.store.db.prepare('SELECT kind FROM rotation_log WHERE id=?').get(s.pending.id)?.kind==='exclusion_undo')return false;
      if(valid)return false;
      if(s.admissionRollback){p.active=s.admissionRollback.profile.active;p.frontFifo=s.admissionRollback.profile.frontFifo;s.nextDue=s.admissionRollback.nextDue;s.fairness=s.admissionRollback.fairness;if(s.admissionRollback.early)s.early=s.admissionRollback.early;s.roundExitedKeys=(s.roundExitedKeys??[]).filter(k=>!detail.outgoing.some(n=>n.key===k));}else for(const k of incoming)delete p.active[k];
      p.queue=[...new Set([...(s.admissionQueueBefore??[]),...p.queue])].filter(k=>p.nodes[k]&&!p.active[k]);
      this.prepare(s,'admission_deferred',incoming,[],[],now,{reason:'verification_changed'});
      s.admissionRollback=null;s.retryAt=now+RETRY_MS;this.save(s);return true;
    });
  }
  async apply(onProgress=()=>{},clock=Date.now) {
    this.revalidatePending(clock());
    const s=this.state(),p=s.profiles[s.currentProfile];
    if(!p||!s.pending)return;
    const nodes=Object.keys(p.active).map(key=>p.nodes[key]);
    onProgress();
    const now=clock();
    if(this.revalidatePending(now))return this.apply(onProgress,clock);
    this.store.transaction(()=>{
      this.store.syncNodes(s.currentProfile,nodes,now);
      const latest=this.state();
      // Web settings may change before membership is committed. They are retained.
      if(latest.pending?.id!==s.pending?.id)throw new Error('ROTATION_STATE_CHANGED');
      for(const [key,n] of Object.entries(latest.profiles[latest.currentProfile].active)) {
        if(n.enteredAt==null){n.enteredAt=now;n.observeUntil=now+WINDOWS[latest.period];this.store.event('config_change',now,key);}
      }
      if(latest.pending){
        const entry=this.store.db.prepare('SELECT kind,data FROM rotation_log WHERE id=?').get(latest.pending.id);
        const details=JSON.parse(entry.data);
        if(entry.kind==='early_rotation'){
          const e=earlyState(latest),event=e.events.find(v=>v.id===latest.pending.id);
          if(event)event.at=now;
          for(const n of details.outgoing)e.cooldowns[n.key]=Math.max(e.cooldowns[n.key]??0,now+EARLY.day);
        }
        const resetCycle=latest.pending.resetCycle??(
          ['initialize','rotation'].includes(entry.kind)&&latest.nextDue===latest.pending.at+WINDOWS[details.period]);
        // Use the SAME instant as enteredAt/observeUntil, including after a
        // crash retry. Keep settings changed before membership was committed.
        if(resetCycle)latest.nextDue=Math.max(latest.nextDue??0,now+WINDOWS[latest.period]);
        this.store.db.prepare("UPDATE rotation_log SET status='applied',data=? WHERE id=?")
          .run(JSON.stringify({...details,appliedAt:now,nextDue:latest.nextDue}),latest.pending.id);
        if(entry.kind==='exclusion_undo'){
          const results=this.store.meta('exclusionUndo')??{};if(results[details.exclusionId])results[details.exclusionId]={...results[details.exclusionId],state:'complete',completedAt:now};this.store.meta('exclusionUndo',results);
        }
        latest.lastAppliedAt=now;latest.pending=null;latest.admissionRollback=null;
      }
      this.save(latest);
    });
  }
  queue(s,p,now){const rules=activeRules(this.store);return candidateQueue(s,p,now).filter(k=>!excludedAt(rules,p.nodes[k],now));}
  scores(s,now,check) {
    const p=s.profiles[s.currentProfile];if(!p)return [];
    const events=this.store.db.prepare('SELECT * FROM events WHERE at>? AND at<=? ORDER BY at,id').all(now-WINDOWS[s.window],now);
    const read=observationReader(this.store.db),rules=activeRules(this.store);
    const producer=this.store.meta('producer');
    return Object.entries(p.active).map(([key,entry])=>{
      check?.();
      const node=this.store.db.prepare('SELECT * FROM nodes WHERE key=?').get(key)??{...p.nodes[key],active:1,first_seen:now};
      const start=evaluationStart(entry,now,WINDOWS[s.window]);
      const version=versionFilter(p.nodes[key]);const records=evaluationRecords(read(key,start,now,version),p.nodes[key],rules);
      const score=withEvidence(analyzeNode({...node,...p.nodes[key]},records,events.filter(e=>e.at>start),{now,duration:WINDOWS[s.window],producer,exclusions:rules}),records,p.nodes[key],now);
      const fresh=records.filter(r=>r.detected_at>(s.recoveryAfter??0)&&r.admitted&&r.provenance==='production'&&VALID_TYPES.has(r.kind));
      const last=records.filter(r=>r.kind!=='acceptance'&&r.kind!=='in_progress').at(-1);
      let reason=null;
      if(excludedAt(rules,p.nodes[key],now))reason='manual_exclusion';
      else if(blocksEvaluation(this.store,start,now))reason='excluded_decision_window';
      else if(entry.pinned)reason='pinned';
      else if(entry.enteredAt==null||now<Math.max(entry.observeUntil??0,entry.enteredAt+WINDOWS[s.period])+excludedDuration(rules,p.nodes[key],entry.enteredAt??now,now))reason='observation';
      else if(score.insufficient)reason='samples';
      else if(fresh.length<30)reason='recovery';
      else if(!last?.admitted||!VALID_TYPES.has(last.kind)||now-last.detected_at>FRESH_MS)reason='collection';
      else if(!score.evaluationEligible)reason=score.rankingReasons[0];
      return {...score,...p.nodes[key],...entry,freshSamples:fresh.length,reason,eligible:!reason,scoreStart:start,scoredAt:now};
    });
  }
  candidatePlan(s,now,{kind='auto',healthyKeys=null,startCounts,geolocation=geoState(this.store),check}={}) {
    const p=s.profiles[s.currentProfile],g=geolocation;
    const regionOf=n=>regionDetails(n,g,now).effectiveRegion;
    const enriched=this.scores(s,now,check).map(n=>({...n,...regionDetails(n,g,now)}));
    const queue=p?this.queue(s,p,now):[],nodes=p?.nodes??{};
    const remaining=Math.max(0,BATCH-(s.roundAdmissions??0));
    const vacant=ordinaryCapacity(s)-Object.keys(p?.active??{}).length;
    if(vacant<0)return {kind:'capacity',count:0,incoming:[],outgoing:[],awards:{},deferred:[],blocked:[],skipped:[],enriched,worst:[]};
    if(kind==='auto'&&p&&vacant>0){
      const plan=takeCandidates(queue,nodes,regionCounts(Object.keys(p.active).map(k=>nodes[k]),regionOf),s.regionRules,new Set(),Math.min(vacant,remaining),regionOf);
      return {...plan,kind:'vacancy',count:plan.incoming.length,outgoing:[],awards:{},deferred:[],blocked:[],enriched,worst:[]};
    }
    const healthy=healthyKeys===null?null:new Set(healthyKeys);
    const normal=()=>evictionOrder(enriched.filter(n=>n.eligible&&(!healthy||healthy.has(n.key))));
    const early=()=>evictionOrder(enriched.filter(n=>earlyEligible(s,n.key,now)&&!blocksEvaluation(this.store,s.early?.evidence[n.key]?.firstAt, s.early?.evidence[n.key]?.lastAt)&&!n.exclusionActive&&!activeRules(this.store).some(r=>excludedDuration([r],n,s.early?.evidence[n.key]?.firstAt??now,now)>0)));
    const plan=(worst,type)=>({...planRegions({worst,active:enriched,queue,nodes,rules:s.regionRules,fairness:s.fairness,regionOf,batch:type==='early'?Math.min(1,remaining):remaining,startCounts}),kind:type,enriched,worst});
    if(kind==='normal')return plan(normal(),'normal');
    if(kind==='early')return plan(early(),'early');
    if(s.nextDue&&s.nextDue-now<=ADMISSION.leadMs){const selected=plan(normal(),'normal');if(selected.count)return selected;}
    return plan(earlyAllowance(s,now)?early():[],'early');
  }
  expectedAdmission(s,now,{geolocation=geoState(this.store),plan=null}={}) {
    const selected=plan??this.candidatePlan(s,now,{geolocation});
    if(selected.kind==='capacity')return {...selected,tentative:false};
    if(selected.incoming.length)return {...selected,tentative:false};
    const p=s.profiles[s.currentProfile];if(!p||s.pending)return {incoming:[],skipped:[],tentative:true};
    const regionOf=n=>regionDetails(n,geolocation,now).effectiveRegion;
    const counts=regionCounts(Object.keys(p.active).map(k=>p.nodes[k]),regionOf);
    // The visible next group is also the preparation group, regardless of the
    // due window or outgoing recovery protections. This never commits entry.
    const vacancies=ordinaryCapacity(s)-Object.keys(p.active).length;
    const limit=vacancies>0?Math.min(vacancies,BATCH):BATCH;
    return {...takeCandidates(this.queue(s,p,now),p.nodes,counts,s.regionRules,new Set(),limit,regionOf),tentative:true};
  }
  preview(s,now,healthyKeys=null,kind='auto',{plan:preparedPlan,geolocation=geoState(this.store)}={}) {
    const p=s.profiles[s.currentProfile],g=geolocation;
    const plan=preparedPlan??this.candidatePlan(s,now,{kind,healthyKeys,geolocation:g}),{enriched,worst}=plan;
    const regionOf=n=>regionDetails(n,g,now).effectiveRegion;
    const ready=admissionReady(plan.incoming,p?.nodes??{},g,now);
    const producer=this.store.meta('producer');
    const available=producer?.state==='running'&&now-producer.heartbeat<=70000&&
      s.lastRoundAt!=null&&now-s.lastRoundAt<=FRESH_MS;
    const regions=[...new Set([...Object.keys(s.regionRules),...Object.values(p?.nodes??{}).map(regionOf)])].sort().map(region=>{
      const members=enriched.filter(n=>n.effectiveRegion===region),rule=s.regionRules[region];
      return {region,current:members.length,limit:rule?.enabled?rule.limit:null,fixed:members.filter(n=>n.pinned).length,
        eligible:worst.filter(n=>n.effectiveRegion===region).length,candidates:(p?.queue??[]).filter(k=>regionOf(p.nodes[k])===region).length,
        overLimit:Boolean(rule?.enabled&&members.length>rule.limit),blocked:plan.blocked.includes(region),lastOpportunity:s.fairness.last[region]??null};
    });
    return {scores:enriched,kind:plan.kind,ready,count:available&&ready?plan.count:0,plannedCount:plan.count,outgoing:available?plan.outgoing.map(summary):[],
      pendingVerification:(p?.queue??[]).filter(k=>g.useLookup&&!admissionChecked(p.nodes[k],g,now)).length,
      incoming:available?plan.incoming.map(k=>({...p.nodes[k],...regionDetails(p.nodes[k],g,now),...admissionStatus(p.nodes[k],g,now),decision:'fifo'})):[],available,
      awards:available?plan.awards:{},deferred:plan.deferred,skipped:plan.skipped,regions,
      reason:!available?'collector':!p?.queue.length?'queue_empty':!plan.count&&!worst.length?'insufficient':!plan.count?'candidate_constraints':!ready?'verification_pending':null};
  }
  async finishRound({now=Date.now(),onProgress=()=>{},healthyKeys=[],roundId=null,sampledKeys=[]}={}) {
    if(await this.undoExclusions(onProgress,now))return true;
    if(await this.finishCapacity(now,onProgress))return true;
    const capacityState=this.state();
    if(Object.keys(capacityState.profiles[capacityState.currentProfile]?.active??{}).length>ordinaryCapacity(capacityState))return false;
    let apply=false,natural=false,startCounts;
    this.store.transaction(()=>{
      const s=this.state();s.lastRoundAt=now;
      if(roundId&&earlyState(s).lastRoundId===roundId)return;
      natural=recordEarlyRound(this.store,s,{roundId,now,sampledKeys});
      const p0=s.profiles[s.currentProfile],g=geoState(this.store);
      startCounts=regionCounts(Object.keys(p0?.active??{}).map(k=>p0.nodes[k]),n=>regionDetails(n,g,now).effectiveRegion);
      if(!s.enabled||s.pending||!s.nextDue||now<s.nextDue||now<(s.retryAt??0)){this.save(s);return;}
      const view=this.preview(s,now,healthyKeys,'normal');
      // Only nodes with valid observations in the just-completed round can go.
      const p=s.profiles[s.currentProfile];
      const count=Math.min(view.count,BATCH-(s.roundAdmissions??0));
      if(!count){
        const reason=view.reason??'collection';
        if(s.deferReason!==reason)this.log('deferred',{reason,nextCheckAt:now+RETRY_MS,deferred:view.deferred,skipped:view.skipped,regions:view.regions},now);
        s.deferReason=reason;s.retryAt=now+RETRY_MS;this.save(s);return;
      }
      const outgoing=view.outgoing.slice(0,count).map(n=>n.key);
      s.roundExitedKeys=[...(s.roundExitedKeys??[]),...outgoing];
      // Capture the old queue head BEFORE appending exits. Equal-size exchange.
      const incoming=view.incoming.slice(0,count).map(n=>n.key);
      s.admissionRollback={profile:structuredClone(p),nextDue:s.nextDue,fairness:structuredClone(s.fairness),early:structuredClone(s.early)};
      s.admissionQueueBefore=[...p.queue];
      p.queue=p.queue.filter(k=>!incoming.includes(k));
      for(const key of outgoing){delete p.active[key];p.queue.push(key);if(p.waiting)p.waiting[key]=now;}
      for(const key of incoming)p.active[key]={enteredAt:null,observeUntil:null,pinned:false};
      for(const region of Object.keys(view.awards))s.fairness.last[region]=++s.fairness.sequence;
      this.prepare(s,'rotation',outgoing,incoming,view.outgoing,now,{awards:view.awards,deferred:view.deferred,skipped:view.skipped,regions:view.regions});
      s.roundAdmissions=(s.roundAdmissions??0)+incoming.length;
      s.nextDue=now+WINDOWS[s.period];s.retryAt=null;s.deferReason=null;s.revision++;
      this.save(s);apply=true;
    });
    if(apply)await this.apply(onProgress);
    const early=natural?await this.finishEarly({now:Date.now(),onProgress,startCounts}):false;
    return apply||early;
  }
  async finishEarly({now,onProgress,startCounts}) {
    let apply=false;
    this.store.transaction(()=>{
      const s=this.state(),p=s.profiles[s.currentProfile];
      if(!s.enabled||s.pending||!p||(s.roundAdmissions??0)>=BATCH||!earlyAllowance(s,now))return;
      if(!Object.keys(p.active).some(k=>earlyEligible(s,k,now)))return;
      const g=geoState(this.store);
      // A due ordinary exchange waiting on verification keeps its selected group.
      const normal=this.candidatePlan(s,now,{kind:'normal'});
      if(s.nextDue<=now&&normal.count&&!admissionReady(normal.incoming,p.nodes,g,now))return;
      const view=this.candidatePlan(s,now,{kind:'early',startCounts});
      if(!view.count||!admissionReady(view.incoming,p.nodes,g,now))return;
      const outgoing=view.outgoing.map(n=>n.key),incoming=view.incoming;
      s.admissionRollback={profile:structuredClone(p),nextDue:s.nextDue,fairness:structuredClone(s.fairness),early:structuredClone(s.early)};
      s.roundExitedKeys=[...(s.roundExitedKeys??[]),...outgoing];
      const e=earlyState(s);
      const archived=view.outgoing.map(n=>({...n,decision:'persistent_failure',earlyEvidence:e.evidence[n.key]}));
      s.admissionQueueBefore=[...p.queue];
      p.queue=p.queue.filter(k=>!incoming.includes(k));
      for(const key of outgoing){delete p.active[key];p.queue.push(key);if(p.waiting)p.waiting[key]=now;e.cooldowns[key]=now+EARLY.day;delete e.evidence[key];}
      for(const key of incoming)p.active[key]={enteredAt:null,observeUntil:null,pinned:false};
      for(const region of Object.keys(view.awards))s.fairness.last[region]=++s.fairness.sequence;
      this.prepare(s,'early_rotation',outgoing,incoming,archived,now,{awards:view.awards,skipped:view.skipped,thresholds:EARLY});
      e.events=e.events.filter(v=>now-v.at<EARLY.day);e.events.push({id:s.pending.id,at:now,keys:outgoing});
      s.roundAdmissions=(s.roundAdmissions??0)+incoming.length;s.revision++;this.save(s);apply=true;
    });
    if(apply)await this.apply(onProgress);
    return apply;
  }
  report(now=Date.now(),{before=Infinity,table=false,limit=table?0:50,check}={}) {
    this.store.db.exec('BEGIN');
    try {
      const s=this.state(),p=s.profiles[s.currentProfile],g=geoState(this.store);
      const execution=this.candidatePlan(s,now,{geolocation:g,check});
      const view=this.preview(s,now,null,'auto',{plan:execution,geolocation:g});
      const expected=this.expectedAdmission(s,now,{plan:execution,geolocation:g});
      if(table)for(const n of view.scores)delete n.timeline;
      const history=this.store.db.prepare('SELECT at,data FROM rotation_history WHERE node_key=? ORDER BY at DESC LIMIT 1');
      const queue=(p?.queue??[]).map((key,index)=>{
        const row=history.get(key);
        const monitor=this.store.db.prepare('SELECT monitor_id FROM nodes WHERE key=?').get(key);
        return {...p.nodes[key],...regionDetails(p.nodes[key],g,now),...admissionStatus(p.nodes[key],g,now),position:index+1,cooldownUntil:earlyState(s).cooldowns[key]??null,monitorId:monitor?.monitor_id??null,
          historical:row?{...JSON.parse(row.data),archivedAt:row.at}:null};
      });
      // Read-only view of the SAME expected group used by the collector's
      // preparation scheduler. Reading the page itself never queues a job.
      if(p&&!s.pending){
        const nodes=Object.fromEntries(queue.map(n=>[n.key,n]));
        const waitingReason=!s.enabled?'轮换已暂停':!view.available?'等待采集恢复':s.nextDue&&now<s.nextDue?'等待轮换时间及保护条件':'等待可轮出成员满足保护条件';
        view.incoming=expected.incoming.map(k=>({...nodes[k],decision:expected.tentative?'fifo_forecast':'fifo',forecast:expected.tentative,waitingReason}));
        if(expected.tentative)view.incomingTentative=true;
        view.forecastNote='按 FIFO、冷却及地区名额确定预计轮入，补位时每轮最多核验 5 个节点，同时最多 3 个。满池后每轮最多核验 1 个。整批成员完成一次核验尝试即可入场，成功和失败均计入完成；有效成功缓存可复用。失败后每小时重试，实际入场同时等待轮换时间和保护条件。';
        view.forecastSkipped=expected.skipped;
        for(const n of view.incoming){
          const result=g.results[n.key]??{};
          n.preparation=n.admissionVerified?'cached':checkingExit(g,n.key)?'running':!g.enabled||!g.useLookup?'disabled':!s.enabled?'paused':result.attemptedVersion===(n.configVersion??n.id)&&now<(result.nextAt??0)?'retry_wait':'scheduled';
          n.preparationRetryAt=n.preparation==='retry_wait'?result.nextAt:null;
          Object.assign(nodes[n.key],{preparation:n.preparation,preparationRetryAt:n.preparationRetryAt});
        }
      }
      const logs=this.store.db.prepare('SELECT * FROM rotation_log WHERE rowid<? ORDER BY rowid DESC LIMIT ?')
        .all(Number.isFinite(before)?before:Number.MAX_SAFE_INTEGER,limit);
      const withCursor=logs.map(l=>({...l,cursor:this.store.db.prepare('SELECT rowid FROM rotation_log WHERE id=?').get(l.id).rowid,data:JSON.parse(l.data)}));
      const last=this.store.meta('collectionRound');
      const plan=concurrencyPlan(s,last,this.store.meta('producer')?.session,now);
      return {now,enabled:s.enabled,period:s.period,window:s.window,rankingPolicy:RANKING_POLICY,nextDue:s.nextDue,retryAt:s.retryAt,
        maxCapacity:MAX_CAPACITY,adaptiveConcurrency:plan.adaptive,
        concurrency:{nextLimit:plan.limit,last:last?.concurrency??null,thresholds},
        pending:s.pending,lastAppliedAt:s.lastAppliedAt,lastRoundAt:s.lastRoundAt,recoveryAfter:s.recoveryAfter,
        revision:s.revision,capacity:ordinaryCapacity(s),capacityPlan:this.capacityPreview(ordinaryCapacity(s),now,s,execution.enriched),batch:BATCH,maxPinned:MAX_PINNED,profile:s.currentProfile,
        regionRules:s.regionRules,excludedNames:s.excludedNames,fairness:s.fairness,regions:view.regions,
        geolocation:{enabled:g.enabled,useLookup:g.useLookup,manualQueued:g.jobs.length,
          queued:new Set([...g.jobs,...(g.enabled?preAdmissionKeys(s,g,expected,now):[])]).size},
        earlyRotation:{thresholds:EARLY,events:earlyState(s).events,allowance:earlyAllowance(s,now),lastRoundId:earlyState(s).lastRoundId},
        scoreVersion:SCORE_VERSION,active:view.scores.map(n=>({...n,...admissionStatus(n,g,now),earlyEvidence:earlyState(s).evidence[n.key]??null,earlyEligible:earlyEligible(s,n.key,now)&&!blocksEvaluation(this.store,s.early?.evidence[n.key]?.firstAt,s.early?.evidence[n.key]?.lastAt)})),queue,preview:{...view,scores:undefined},logs:withCursor,
        nextLogCursor:limit&&withCursor.length===limit?withCursor.at(-1).cursor:null};
    } finally {this.store.db.exec('COMMIT');}
  }
}
