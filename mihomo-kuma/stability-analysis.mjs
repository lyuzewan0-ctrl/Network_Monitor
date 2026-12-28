import {monitorWindow,elapsed,observationDue} from './monitor-time.mjs';
import {activeRules,matches,excludedAt,excludedDuration,evaluationRecords,exclusionEvents} from './manual-exclusions.mjs';
import {decorate} from './rule-quality.mjs';
import {currentRules} from './rule-store.mjs';
import {collectionHealth} from './collection-health.mjs';
import {versionFilter,withEvidence} from './observation-policy.mjs';
import { VALID_TYPES, BREAK_TYPES } from './stability-store.mjs';
import { geoState, regionDetails } from './geolocation.mjs';

export const WINDOWS = { '6h': 21600000, '24h': 86400000, '1week': 604800000 };
export const MODES = { timeout: 'timeoutRate', failure: 'failureRate', weighted: 'riskScore' };
export const GAP_MS = 90000;
export const SCORE_VERSION = 'weighted-quadratic-40-60-v3';
// Recommendation eligibility is separate from raw scoring and rotation safety.
export const RANKING_POLICY = Object.freeze({version:'full-window-90-v2',minSamples:30,minSpanRatio:.9,minWindowCoverageRatio:.9});

// Both historical ranking and rotation use this exact observation boundary.
// Enabling rotation is not a new admission for continuously retained nodes.
export const evaluationStart = (entry, now, duration) => entry && !entry.preserveHistory
  ? Math.max(now-duration,entry.enteredAt??now) : now-duration;

export function analyzeNode(node, records, events, { now, duration, producer, delays, exclusions=[],clock }) {
  const start=clock?.start??now-duration,pauses=clock?.pauses??[],wallMs=now-start;
  const applicable=exclusions.filter(r=>!r.revokedAt&&matches(r,node));
  const manualExcluded=records.filter(r=>r.detected_at>start&&r.detected_at<=now&&excludedAt(applicable,node,r.detected_at)).length;
  records=evaluationRecords(records,node,applicable);
  events=[...events,...exclusionEvents(applicable,node,start,now)];
  const rows = [...records.filter(r => r.detected_at > start && r.detected_at <= now).map(r => ({ ...r, at: r.detected_at })),
    ...events.filter(e => e.at > start && e.at <= now && (!e.node_key || e.node_key === node.key))]
    .sort((a,b) => a.at - b.at || Number(Boolean(a.raw_code)) - Number(Boolean(b.raw_code)) || String(a.id).localeCompare(String(b.id)));
  let samples = 0, failures = 0, timeouts = 0, run = 0, segments = 0, longest = 0, excluded = 0;
  let twoFailureSegments = 0, threePlusFailureSegments = 0, threePlusFailureExtra = 0;
  let consecutivePenalty = 0;
  // Classify the complete run visible inside this window. A run of 3+ is never
  // also counted as an exact-two run. Legacy extras remain descriptive only;
  // scoring uses the quadratic penalty, with no cap or percent conversion.
  const countRun = () => {
    consecutivePenalty += run * (run - 1) / 2;
    if (run === 2) twoFailureSegments++;
    else if (run >= 3) { threePlusFailureSegments++; threePlusFailureExtra += run - 1; }
  };
  const resetRun = () => { countRun(); run = 0; };
  let onlineSince=null,scheduleDelayMs=0;
  let lastValid = null, lastDetection = null, missingMs = 0, lastObservation = null;
  const latencies = [], validTimes = [];
  const timeline = Array.from({length: 60}, (_, i) => ({ at: start + wallMs * i / 60, success: 0, failure: 0, excluded: 0, boundary: 0 }));
  for (const row of rows) {
    const bucket = timeline[Math.min(59, Math.floor((row.at - start) / wallMs * 60))];
    if (!row.raw_code) { if (BREAK_TYPES.has(row.kind)) { onlineSince=null; resetRun(); bucket.boundary++; lastObservation = row; } continue; }
    lastDetection = row;
    const valid = Boolean(row.admitted) && row.provenance !== 'acceptance' && VALID_TYPES.has(row.kind);
    if (!valid) {
      excluded++; bucket.excluded++;
      // Synthetic acceptance data is ignored completely, and is never evidence of recovery.
      if (row.kind !== 'acceptance' && row.kind !== 'in_progress' && (row.kind === 'collection_error' || row.exclusion)) { onlineSince=null; resetRun(); lastObservation = { ...row, kind: 'collection_error' }; }
      continue;
    }
    const delay=delays?.get(row.round_id)??0;
    scheduleDelayMs+=delay;
    const gap=GAP_MS+Math.max(delay,delays?.get(lastValid?.round_id)??0);
    if (lastValid && row.at - lastValid.at > gap) missingMs += Math.max(0,elapsed(pauses,lastValid.at,row.at)-60000);
    if(row.kind!=='success'||!lastValid||row.at-lastValid.at>gap)onlineSince=null;
    if(row.kind==='success')onlineSince??=row.at;
    lastValid = row; lastObservation = row; samples++; validTimes.push(row.at);
    if (row.kind === 'success') { resetRun(); bucket.success++; if (Number.isFinite(row.latency)) latencies.push(row.latency); }
    else { failures++; bucket.failure++; if (row.kind === 'timeout') timeouts++; if (!run) segments++; run++; longest = Math.max(longest, run); }
  }
  countRun(); // Include an ongoing run without resetting its current streak.
  latencies.sort((a,b) => a-b);
  const stopped = !producer || producer.state !== 'running' || now - producer.heartbeat > 70000;
  const stale = !lastValid || now - lastValid.at > GAP_MS+(delays?.get(lastValid.round_id)??0);
  const currentState = !node.active ? 'paused' : stopped ? 'service_stop' : stale ? 'missing' : lastObservation?.kind ?? 'missing';
  const failureRate = samples ? failures / samples : null;
  const consecutiveIntensity = samples ? consecutivePenalty / samples : null;
  const twoFailureExtra = twoFailureSegments;
  const twoFailureExtraRate = samples ? twoFailureExtra / samples : null;
  const threePlusFailureExtraRate = samples ? threePlusFailureExtra / samples : null;
  const extra = twoFailureExtra + threePlusFailureExtra;
  const extraRate = samples ? extra / samples : null;
  const observedMs = validTimes.length > 1 ? elapsed(pauses,validTimes[0],validTimes.at(-1)) : 0;
  const spanRatio = observedMs / duration;
  // Include trailing missing time: an old dense burst must not look complete.
  // Only confirmed production samples count; failures are valid observations too.
  const expectedMs=Math.max(60000,duration-scheduleDelayMs);
  const observationExpected = validTimes.length ? Math.max(1,Math.floor((elapsed(pauses,validTimes[0],now)-scheduleDelayMs)/60000)+1) : 0;
  const collectionRatio = observationExpected ? Math.min(1,samples/observationExpected) : 0;
  const rankingReasons = [];
  if(excludedAt(applicable,node,now))rankingReasons.push('manual_exclusion');
  if(samples<RANKING_POLICY.minSamples)rankingReasons.push('samples');
  if(spanRatio<RANKING_POLICY.minSpanRatio)rankingReasons.push('history_span');
  if(samples/(expectedMs/60000)<RANKING_POLICY.minWindowCoverageRatio)rankingReasons.push('window_coverage');
  const avgLatency=latencies.length?latencies.reduce((sum,x)=>sum+x,0)/latencies.length:null;
  const latencySD=latencies.length>1?Math.sqrt(latencies.reduce((sum,x)=>sum+(x-avgLatency)**2,0)/latencies.length):null;
  return { ...node, avgLatency,latencySD,availability:failureRate==null?null:1-failureRate,
    failureMinutes:stale||stopped?null:run?(lastValid.at-validTimes.at(-run))/60000:0,
    onlineMinutes:stale||stopped?null:onlineSince==null?0:(lastValid.at-onlineSince)/60000,manualExcluded,manualExclusions:applicable,exclusionActive:excludedAt(applicable,node,now),excludedDurationMs:excludedDuration(applicable,node,start,now), samples, failures, timeouts, timeoutRate: samples ? timeouts / samples : null, failureRate,
    consecutiveExtra: extra, consecutiveExtraRate: extraRate,
    twoFailureSegments, threePlusFailureSegments, twoFailureExtra, threePlusFailureExtra,
    twoFailureExtraRate, threePlusFailureExtraRate,
    consecutivePenalty, consecutiveIntensity,
    riskScore: samples ? 100 * (.4 * failureRate + .6 * consecutiveIntensity) : null,
    failureSegments: segments, longestFailure: longest, strictUnstable: longest >= 2,
    // Keep this sample-only flag for existing rotation/early-eviction guards.
    insufficient: samples < RANKING_POLICY.minSamples,
    rankingEligible: rankingReasons.length === 0, rankingReasons,
    resumedAt:pauses.at(-1)?.[1]??null,
    p95: latencies.length ? latencies[Math.ceil(latencies.length * .95) - 1] : null,
    excluded, firstDetection: validTimes[0] ?? null, lastDetection: lastDetection ? {
      at: lastDetection.at, kind: lastDetection.kind, code: lastDetection.raw_code, latency: lastDetection.latency,
      admitted: Boolean(lastDetection.admitted), id: lastDetection.id } : null,
    currentState, currentFailureStreak: node.active && !stopped ? run : 0,
    lastKnownFailureStreak: run, continuityUnknown: stale || missingMs > 0,
    coverage: { wallMs,activeMs:clock?.activeMs??duration,wallRatio:samples/(wallMs/60000),scheduleDelayMs, expected: Math.floor(expectedMs / 60000), ratio: samples / (expectedMs / 60000),
      historyInsufficient: node.first_seen > start,
      observedMs, spanRatio, observationExpected, collectionRatio, missingMs }, timeline };
}

export function rankNodes(nodes, mode = 'weighted', strict = false) {
  const field = MODES[mode];
  if (!field) throw new Error('INVALID_MODE');
  const compare = (a,b) => (a[field] ?? Infinity) - (b[field] ?? Infinity) || compareTies(a,b);
  // The legacy "insufficient" group now contains all observation-list nodes.
  // Strict failures remain mutually exclusive and keep their eligibility reasons.
  return { ranked: nodes.filter(n => n.rankingEligible && !(strict && n.strictUnstable)).sort(compare),
    insufficient: nodes.filter(n => !n.rankingEligible && !(strict && n.strictUnstable)).sort(compare),
    unstable: strict ? nodes.filter(n => n.strictUnstable).sort(compare) : [] };
}

export const compareTies = (a,b) => b.samples-a.samples || (a.p95??Infinity)-(b.p95??Infinity) || a.key.localeCompare(b.key);
export const evictionOrder = nodes => nodes.filter(n=>!n.insufficient).sort((a,b)=>b.riskScore-a.riskScore||compareTies(a,b));

// The node/time index bounds the scan. Look up each version only once and
// keep unversioned rows for legacy profiles without a version filter.
export function observationReader(db,{chain=false}={}) {
  const select = 'SELECT r.id,r.round_id,r.detected_at,r.kind,r.raw_code,r.latency,r.admitted,r.provenance,r.exclusion,v.config_version FROM records r ';
  const range = ' ON v.id=r.id WHERE r.node_key=? AND r.detected_at>? AND r.detected_at<=? ';
  const order = (chain?" AND EXISTS (SELECT 1 FROM chain_observations c WHERE c.id=r.id AND c.purpose='sample')":'')+
    ' ORDER BY r.detected_at,r.id';
  const all = db.prepare(select+'LEFT JOIN record_versions v'+range+order);
  const filtered = db.prepare(select+'CROSS JOIN record_versions v'+(chain?' INDEXED BY record_versions_config':'')+
    range+'AND v.config_version IN (SELECT value FROM json_each(?))'+order);
  return (key,since,end,filter)=>filter==null?all.all(key,since,end):filtered.all(key,since,end,filter);
}

export function snapshot(store, { window = '6h', mode = 'weighted', region = 'all', source='all', strict = false, now = Date.now(), table=false, check } = {}) {
  if (!Object.hasOwn(WINDOWS,window) || !Object.hasOwn(MODES,mode) || !/^(all|[A-Z]{2,5})$/.test(region)) throw new Error('INVALID_FILTER');
  const duration = WINDOWS[window];
  // A single read transaction prevents a completion/confirmation race across tables.
  store.db.exec('BEGIN');
  try {
    const producer = store.meta('producer'),clock=monitorWindow(store,now,duration);
    const events = store.db.prepare('SELECT * FROM events WHERE at>? AND at<=? ORDER BY at,id').all(clock.start,now);
    const read = observationReader(store.db), exclusions=activeRules(store),delays=store.scheduleDelays(clock.start,now);
    const rotation=store.meta('rotation'),geo=geoState(store);
    const sourceState=store.meta('sources'),sources=sourceState?.nodes??{};
    const catalog=store.db.prepare('SELECT * FROM nodes').all().map(n=>({...n,...(sources[n.key]?{sourceId:sources[n.key].sourceId,sourceName:sources[n.key].sourceName,protocol:sources[n.key].type,configVersion:sources[n.key].configVersion,observationVersion:sources[n.key].observationVersion,observationVersions:sources[n.key].observationVersions,versionSince:sources[n.key].versionSince,entryAddress:sources[n.key].entryAddress}:{} )}));
    const nodes = catalog.filter(n => (!table||n.active)&&(region === 'all' || n.region === region)&&(source==='all'||n.sourceId===source))
      .map(n => {
        check?.();
        const entry=rotation?.profiles[rotation.currentProfile]?.active[n.key];
        const since=evaluationStart(n.active?entry:null,now,clock.wallMs);
        const version=sourceState?.version===2?n.configVersion??null:null;
        const filter=sourceState?.version===2?versionFilter(n):null,records=read(n.key,since,now,filter);
        const score=withEvidence(analyzeNode(n,records,events.filter(e=>e.at>since),{now,duration,producer,exclusions,delays,clock}),records,n,now);
        if(table){delete score.timeline;delete score.failureSegments;delete score.manualExclusions;}
        return {...score,
          ...currentState(store,n,producer,now,version,delays),...regionDetails(n,geo,now),enteredAt:entry?.enteredAt??null,pinned:entry?.pinned,observeUntil:observationDue(clock,entry?.enteredAt,entry?.observeUntil)};
      });
    const rules=currentRules(store);
    decorate(store,'ordinary',nodes.filter(n=>n.active),now,rules);
    const lastRotationAt=rotation?.currentProfile&&store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rotation_log'").get()
      ?store.db.prepare(`SELECT coalesce(json_extract(data,'$.appliedAt'),at) AS applied
        FROM rotation_log WHERE kind='rotation' AND status='applied'
        AND json_extract(data,'$.profile')=? AND json_array_length(data,'$.incoming')>0
        ORDER BY rowid DESC LIMIT 1`).get(rotation.currentProfile)?.applied??null:null;
    return { now, window, mode, region, strict, scoreVersion: rules.custom?SCORE_VERSION+'+rules-'+rules.revision:SCORE_VERSION,lastRotationAt,
      rankingPolicy: {...RANKING_POLICY,minObservedMs:duration*RANKING_POLICY.minSpanRatio},
      historyStart: store.meta('historyStart'), producer, collection:collectionHealth(store,now),
      windowStart:clock.start,activeMs:clock.activeMs,wallMs:clock.wallMs,
      retentionDays: Math.max(15,Math.ceil(monitorWindow(store,now,WINDOWS['1week']).wallMs/86400000)), historyPolicy: '仅使用直接留存的真实检测；旧 Kuma 心跳缺少检测身份与原始检测时间，未计入。',
      ...rankNodes(nodes.filter(n=>n.active),mode,strict), paused:nodes.filter(n=>!n.active),
      regions:[...new Set(catalog.map(n=>n.region??'OTHER'))].sort(),totalNodes:nodes.filter(n=>n.active).length };
  } finally { store.db.exec('COMMIT'); }
}

// Current status deliberately reads outside the selected historical window.
// A disappearing sample at the window edge cannot become evidence of recovery.
function currentState(store, node, producer, now, version=null,delays) {
  const latest = store.db.prepare(`SELECT id,round_id,detected_at,kind,raw_code,latency,admitted,exclusion FROM records
    WHERE node_key=? AND detected_at<=? AND kind NOT IN ('acceptance','in_progress')
    AND (? IS NULL OR EXISTS (SELECT 1 FROM record_versions WHERE id=records.id AND config_version=?)) ORDER BY detected_at DESC,id DESC LIMIT 1`).get(node.key,now,version,version);
  const last = store.db.prepare(`SELECT id,round_id,detected_at,kind,raw_code,latency,admitted,exclusion FROM records
    WHERE node_key=? AND detected_at<=? AND kind NOT IN ('acceptance','in_progress')
    AND (admitted=1 OR exclusion IS NOT NULL) AND (? IS NULL OR EXISTS (SELECT 1 FROM record_versions WHERE id=records.id AND config_version=?)) ORDER BY detected_at DESC,id DESC LIMIT 1`).get(node.key,now,version,version);
  const event = store.db.prepare(`SELECT at,kind FROM events WHERE (node_key IS NULL OR node_key=?) AND at<=? ORDER BY at DESC,id DESC LIMIT 1`).get(node.key,now);
  const reset = store.db.prepare(`SELECT max(detected_at) at FROM records WHERE node_key=? AND detected_at<=?
    AND ((admitted=1 AND kind='success') OR kind='collection_error' OR (exclusion IS NOT NULL AND kind NOT IN ('acceptance','in_progress')))`)
    .get(node.key,now)?.at ?? 0;
  const since = Math.max(reset,event?.at??0);
  const streak = store.db.prepare(`SELECT count(*) n FROM records WHERE node_key=? AND detected_at>? AND detected_at<=?
    AND admitted=1 AND kind IN ('timeout','connection_failure','http_status') AND (? IS NULL OR EXISTS (SELECT 1 FROM record_versions WHERE id=records.id AND config_version=?))`).get(node.key,since,now,version,version).n;
  const stopped = !producer || producer.state !== 'running' || now-producer.heartbeat>70000;
  const stale = !last || now-last.detected_at>GAP_MS+(delays.get(last.round_id)??0);
  const status = !node.active ? 'paused' : stopped ? 'service_stop' : event && event.at >= (last?.detected_at??0) ? (event.kind==='monitor_resume'?'missing':event.kind) :
    stale ? 'missing' : last?.admitted ? last.kind : 'collection_error';
  return { currentState:status, currentFailureStreak:!node.active||stopped?0:streak, lastKnownFailureStreak:streak,
    lastDetection:latest ? { at:latest.detected_at,kind:latest.kind,code:latest.raw_code,latency:latest.latency,
      admitted:Boolean(latest.admitted),confirmation:latest.admitted?'confirmed':latest.exclusion?'excluded':'pending',id:latest.id } : null };
}

export function csv(report) {
  const columns = ['analysisTime','window','mode','scoreVersion','group','name','region','effectiveRegion','lookupRegion','exitIP','lookupSource','lookupTime','lookupVerified','profile','key','monitor_id','samples','timeouts','failures','timeoutRate','failureRate','riskScore',
    'consecutivePenalty','consecutiveIntensity',
    'twoFailureSegments','threePlusFailureSegments','twoFailureExtra','threePlusFailureExtra','twoFailureExtraRate','threePlusFailureExtraRate',
    'consecutiveExtraRate','failureSegments','longestFailure','strictUnstable','insufficient','p95','currentState','currentFailureStreak',
    'manualExcluded','exclusionActive','excludedDurationMs','lastDetectionTime','lastDetectionKind','lastConfirmation','lastLatency','coverageRatio','historyInsufficient','excluded',
    'rankingPolicyVersion','rankingEligible','rankingReasons','observedMs','spanRatio','observationExpected','collectionRatio',
    'minRankingSamples','minObservedMs','minWindowCoverageRatio','scoreScope','currentConfigSamples','currentConfigFailureRate','currentConfigState','currentConfigSince','activeMs','wallMs','wallCoverageRatio'];
  const escape = value => '"' + String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"','""') + '"';
  const lines = [columns.map(escape).join(',')];
  for (const group of ['ranked','unstable','insufficient','paused']) for (const n of report[group]??[]) {
    const row = { ...n,currentConfigSamples:n.currentVersion?.samples,currentConfigFailureRate:n.currentVersion?.failureRate,currentConfigState:n.currentVersion?.state,currentConfigSince:n.currentVersion?.since, group, analysisTime:new Date(report.now).toISOString(),window:report.window,mode:report.mode,scoreVersion:report.scoreVersion,
      lookupRegion:n.lookup?.region,exitIP:n.lookup?.ip,lookupSource:n.lookup?.source,lookupTime:n.lookup?.queriedAt?new Date(n.lookup.queriedAt).toISOString():'',lookupVerified:n.lookup?.verified,
      lastDetectionTime: n.lastDetection ? new Date(n.lastDetection.at).toISOString() : '',
      lastDetectionKind: n.lastDetection?.kind, lastConfirmation:n.lastDetection?.confirmation, lastLatency: n.lastDetection?.latency,
      activeMs:n.coverage.activeMs,wallMs:n.coverage.wallMs,wallCoverageRatio:n.coverage.wallRatio,
      coverageRatio: n.coverage.ratio, historyInsufficient: n.coverage.historyInsufficient,
      rankingPolicyVersion:report.rankingPolicy.version,rankingReasons:n.rankingReasons.join(';'),
      observedMs:n.coverage.observedMs,spanRatio:n.coverage.spanRatio,
      observationExpected:n.coverage.observationExpected,collectionRatio:n.coverage.collectionRatio,
      minRankingSamples:report.rankingPolicy.minSamples,minObservedMs:report.rankingPolicy.minObservedMs,
      minWindowCoverageRatio:report.rankingPolicy.minWindowCoverageRatio };
    lines.push(columns.map(c => escape(row[c])).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}
