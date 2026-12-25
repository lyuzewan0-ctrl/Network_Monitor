import {msg,locale} from './i18n.mjs';
const $ = id => document.getElementById(id);
const collectionReasons={UNVERIFIED_MIHOMO_VERSION:msg('presentation.unverifiedMihomoVersion'),CORE_BINARY_INVALID:msg('presentation.monitoringCoreMissingOrFailedVerification'),CORE_START_FAILED:msg('app.isolatedCollectorCoreFailedToStart'),CORE_START_TIMEOUT:msg('app.isolatedCollectorCoreStartupTimedOut'),CORE_UNAVAILABLE:msg('app.isolatedCollectorCoreUnavailable'),READ_OR_CORE_INVALID:msg('app.sourceReadOrCoreVerificationFailed'),COLLECTION_ERRORS:msg('app.collectionErrorsInThisRound'),NO_RECENT_COMPLETE_ROUND:msg('app.waitingForACompleteValidRound'),PROFILE_METADATA_UNAVAILABLE:msg('app.sourceMetadataUnavailable'),COLLECTOR_STOPPED:msg('app.collectorStoppedOrDisconnected')};
const names = {success:msg('presentation.success'),timeout:msg('presentation.timeout'),connection_failure:msg('app.connectionRequestFailed'),http_status:msg('app.unexpectedHttpStatus'),collection_error:msg('presentation.collectionError'),
  missing:msg('app.missingCheckUnknownStatus'),service_stop:msg('app.collectorStoppedDisconnected'),paused:msg('app.nodePaused'),service_start:msg('app.waitingForNextCheck'),config_change:msg('app.configurationSwitch'),acceptance:msg('app.acceptanceExcluded'),in_progress:msg('app.checking')};
const pct = n => n == null ? '—' : (n*100).toFixed(2)+'%';
const fmt = t => t ? new Date(t).toLocaleString(locale,{hour12:false}) : '—';
const ms = n => n == null ? '—' : Math.round(n)+' ms';
const elapsed = n => n >= 86400000 ? (n/86400000).toFixed(2)+msg('app.days') : (n/3600000).toFixed(2)+msg('app.hours');
const rankingReasons = {current_version_pending:msg('app.currentFingerprintNeeds30RecentSamples'),current_version_degraded:msg('app.currentFingerprintUnderperformingReviewPending'),samples:msg('presentation.tooFewValidSamples'),history_span:msg('app.insufficientObservationSpan'),window_coverage:msg('presentation.insufficientWindowCoverage')};
function el(tag,text,cls) { const x=document.createElement(tag); if(text!==undefined)x.textContent=text;if(cls)x.className=cls;return x; }
let paused=false,busy=false,queued=false;
function query() { return new URLSearchParams({window:$('window').value,mode:$('mode').value,region:$('region').value,source:$('source-filter')?.value??'all',strict:$('strict').checked?'1':'0'}); }
const sourceMatches=n=>!$('source-filter')||$('source-filter').value==='all'||n.sourceId===$('source-filter').value;
async function refreshSources(){
 const response=await fetch('/api/sources');if(!response.ok)return;const s=await response.json(),selected=$('source-filter').value;
 const signature=JSON.stringify(s.sources.map(x=>[x.id,x.name]));
 if($('source-filter').dataset.signature!==signature){$('source-filter').replaceChildren(new Option(msg('workspace.allSources'),'all'));for(const x of s.sources)$('source-filter').append(new Option(x.name,x.id));$('source-filter').value=s.sources.some(x=>x.id===selected)?selected:'all';$('source-filter').dataset.signature=signature;}
 $('source-status').textContent=msg('app.lastValidationChainSourcesExcluded', {v0: fmt(s.checkedAt), v1: s.error?msg('app.metadataUnavailablePreviousInventoryRetained'):''});
 simpleTable('source-list',[msg('node_filter.source'),msg('app.actualNodes'),msg('app.syncStatus'),msg('presentation.lastSuccess'),msg('app.enableMonitoring')],s.sources.map(x=>{const b=el('button',x.enabled?msg('app.disableSource'):msg('workspace.enableSource'));b.disabled=x.status==='removed';b.onclick=async()=>{b.disabled=true;try{await control('/api/sources/settings',{id:x.id,enabled:!x.enabled},'source-status');await refresh();}catch{$('source-status').textContent=msg('app.couldNotSaveSourceSettingsRetry');}};return [x.name,x.count,x.error?(collectionReasons[x.error]??x.error):({synced:msg('app.synced'),stale:msg('app.readFailedInventoryRetained'),removed:msg('app.removed')})[x.status]??x.status,fmt(x.lastSuccessAt),b];}));
 const a=await fetch('/api/sources/acceptance').then(r=>r.json());if(a)$('source-acceptance').textContent=msg('app.frozenAdditionsPassedExpectedReachableSubset', {v0: a.overall.success, v1: a.overall.total, v2: pct(a.overall.rate), v3: a.overall.reachableSuccess, v4: a.overall.reachable, v5: pct(a.overall.reachableRate), v6: Object.entries(a.protocols).map(([k,v])=>`${k} ${v.success}/${v.total}`).join(msg('punctuation.separator')), v7: a.outdated?msg('app.configurationsChangedOnlyFrozenVersionsAreShown', {v0: a.outdated}):a.passed?msg('app.exitAcceptanceThresholdMet'):msg('app.exitAcceptanceThresholdMissed')});
}
$('source-filter')?.addEventListener('change',refresh);
function cell(row,text,small,cls) {const td=el('td');td.append(el('span',text,cls));if(small)td.append(el('small',small,'muted'));row.append(td);return td;}
function render(report) {
  const regionValue=$('region').value;
  if(JSON.stringify(report.regions)!==$('region').dataset.regions){
    $('region').dataset.regions=JSON.stringify(report.regions);$('region').replaceChildren(new Option(msg('workspace.allRegions'),'all'));
    for(const r of report.regions??[])$('region').append(new Option(r==='OTHER'?msg('app.otherUnknownRegion'):r,r));
    $('region').value=[...$('region').options].some(o=>o.value===regionValue)?regionValue:'all';
  }
  const all=[...report.ranked,...report.unstable,...report.insufficient];
  $('total').textContent=report.totalNodes;
  $('samples').textContent=all.reduce((s,n)=>s+n.samples,0).toLocaleString(locale);
  $('unstable').textContent=all.filter(n=>n.strictUnstable).length;
  const active=report.producer?.state==='running' && report.now-report.producer.heartbeat<=70000;
  $('producer').textContent=report.collection?.ok?msg('presentation.collectionHealthy'):active?msg('presentation.collectionError'):msg('app.stoppedDisconnected');
  $('producer').title=report.collection?.code?(collectionReasons[report.collection.code]??report.collection.code):msg('app.lastFullRoundHealthy');
  $('history-start').textContent=(report.collection?.code?(collectionReasons[report.collection.code]??report.collection.code)+' · ':'')+msg('app.historyStarts')+fmt(report.historyStart);
  $('updated').textContent=msg('app.analyzedAt')+fmt(report.now);
  const incomplete=all.filter(n=>!n.rankingEligible).length,policy=report.rankingPolicy;
  $('coverage-title').textContent=msg('app.rankedObservingBelowHistoryThreshold', {v0: report.ranked.length, v1: report.insufficient.length, v2: report.strict?msg('app.strictMatches')+report.unstable.length+msg('app.nodes1395'):'', v3: incomplete});
  $('coverage-note').textContent=msg('app.rankingRequiresAtLeastValidSamplesSpanning', {v0: policy.minSamples, v1: elapsed(policy.minObservedMs), v2: pct(policy.minSpanRatio), v3: pct(policy.minWindowCoverageRatio)});
  $('export').href='/export.csv?'+query();
  const groups=$('groups');groups.replaceChildren();
  for(const [key,title] of [['ranked',msg('app.rankedRecommendedOrder')],['unstable',msg('app.strictRuleUnstable')],['insufficient',msg('app.observationInsufficientHistoryOrChecks')]]) {
    if(key==='unstable'&&!report.strict)continue;
    const list=report[key],heading=el('h3',title,'group-title');heading.append(el('span',list.length+msg('app.nodes1395'),'count'));groups.append(heading);
    if(!list.length){groups.append(el('div',key==='ranked'?msg('app.noNodesMeetTheHistoryAndFilter'):msg('app.noNodesInThisGroup'),'empty'));continue;}
    const wrap=el('div',undefined,'table-wrap'),table=el('table'),head=el('thead'),hr=el('tr');
    for(const t of [msg('app.nodeConfiguration'),msg('app.exitIpRegion'),msg('node_filter.timeoutRate')+(report.mode==='timeout'?' ↓':''),msg('app.overallFailureRate')+(report.mode==='failure'?' ↓':''),msg('app.2Failures3Failures'),msg('app.failureStreakSeverity60'),msg('node_filter.riskScore')+(report.mode==='weighted'?' ↓':''),msg('app.samplesCoverage'),msg('app.failureStreaksLongest'),msg('app.currentStatusStreak'),msg('app.lastCheckLatency'),msg('app.p95OnSuccess'),msg('app.windowTimeline')])hr.append(el('th',t));
    head.append(hr);table.append(head);const body=el('tbody');
    for(const [index,n] of list.entries()) {
      const tr=el('tr');cell(tr,(key==='ranked'?`${index+1}. `:'')+n.name,msg('app.kumaConfig', {v0: n.region, v1: n.monitor_id??'—', v2: n.profile.slice(0,8)}),'node');
      const geoCell=el('td');geoCell.append(lookupCell(n));tr.append(geoCell);
      cell(tr,pct(n.timeoutRate),msg('app.checks', {v0: n.timeouts}),'metric');cell(tr,pct(n.failureRate),msg('app.checks', {v0: n.failures}),'metric');
      cell(tr,msg('app.streaks', {v0: n.twoFailureSegments, v1: n.threePlusFailureSegments}),msg('app.exactly2AtLeast3'),'metric');
      cell(tr,n.consecutiveIntensity?.toFixed(4)??'—',msg('app.totalPenalty', {v0: n.consecutivePenalty}),'metric');
      cell(tr,n.riskScore?.toFixed(2)??'—',msg('app.canExceed100RiskIndex'),'risk');
      const coverage=cell(tr,`${n.samples} / ${n.coverage.expected}`,msg('app.fullWindowCoverageExcludedPending', {v0: pct(n.coverage.ratio), v1: n.excluded}),'metric');
      coverage.classList.add('coverage-cell');
      if(n.currentVersion){coverage.append(el('small',msg('app.currentVersionSamplesFailures', {v0: n.scoreScope==='connection_history_across_fingerprints'?msg('app.connectionHistoryAcrossFingerprints'):msg('presentation.currentConfiguration'), v1: n.currentVersion.samples, v2: pct(n.currentVersion.failureRate), v3: {pending:msg('app.underReview'),verified:msg('app.rechecked'),degraded:msg('app.underperforming')}[n.currentVersion.state]}),'muted'));}
      coverage.append(el('small',msg('app.observationSpanRequired', {v0: elapsed(n.coverage.observedMs), v1: elapsed(policy.minObservedMs)}),'muted'));
      coverage.append(el('small',msg('app.windowCoverageRequired', {v0: pct(n.coverage.ratio), v1: pct(policy.minWindowCoverageRatio)}),'muted'));
      coverage.append(el('small',n.rankingEligible?msg('app.historyThresholdMet'):n.rankingReasons.map(r=>rankingReasons[r]??r).join(' · '),n.rankingEligible?'muted':'badge warn'));
      cell(tr,msg('app.streaksFailures', {v0: n.failureSegments, v1: n.longestFailure}),n.strictUnstable?msg('app.strictRuleMatched'):msg('app.noMatch'),'metric');
      const status=cell(tr,names[n.currentState]??n.currentState,msg('app.currentStreakOfFailures', {v0: n.currentFailureStreak, v1: n.currentState==='missing'?msg('app.lastKnown'):''}),
        'badge '+(['timeout','connection_failure','http_status'].includes(n.currentState)?'bad':n.currentState==='success'?'':'neutral'));
      if(n.insufficient)status.append(el('small',msg('node_filter.tooFewSamples'),'muted'));
      cell(tr,n.lastDetection?`${names[n.lastDetection.kind]??n.lastDetection.kind} · ${ms(n.lastDetection.latency)}`:'—',
        fmt(n.lastDetection?.at)+(n.lastDetection?.confirmation==='pending'?msg('app.awaitingRoundConfirmation'):n.lastDetection?.confirmation==='excluded'?msg('app.excluded'):''));
      cell(tr,ms(n.p95),msg('app.successfulSamplesOnly'));const timeline=el('div',undefined,'timeline');
      for(const b of n.timeline){const bin=el('span',undefined,'bin '+(b.failure?'bad':b.success?'ok':b.excluded||b.boundary?'excluded':''));bin.title=msg('app.passedFailedExcludedBoundaries', {v0: fmt(b.at), v1: b.success, v2: b.failure, v3: b.excluded, v4: b.boundary});timeline.append(bin);}
      const td=el('td');td.append(timeline);td.append(el('small',n.continuityUnknown?msg('app.gapsInDataContinuityUnknown'):msg('app.continuousRecords'),'muted'));tr.append(td);body.append(tr);
    }
    table.append(body);wrap.append(table);groups.append(wrap);
  }
}
async function refresh() {
  if(busy){queued=true;return;}busy=true;
  try{await refreshSources();const [response,rotation]=await Promise.all([fetch('/api/analysis?'+query()),fetch('/api/rotation')]);if(!response.ok||!rotation.ok)throw new Error();render(await response.json());renderRotation(await rotation.json());$('error').hidden=true;}
  catch{$('error').hidden=false;$('error').textContent=msg('app.analysisUnavailableShowingPreviousResultsCheckThe');$('geo-message').textContent=msg('app.couldNotLoadOrUpdateNodesThe');}
  finally{busy=false;updateRefreshState();if(queued){queued=false;refresh();}}
}
function updateRefreshState() {$('refresh-state').textContent=paused?msg('app.refreshPaused'):$('realtime').checked?msg('app.liveAnalysisEvery3Seconds'):msg('app.manualAnalysis');$('pause').textContent=paused?msg('workspace.resumeUpdates'):msg('workspace.pauseUpdates');}
for(const id of ['window','mode','region','strict'])$(id).addEventListener('change',refresh);
$('refresh').onclick=refresh;
$('pause').onclick=()=>{paused=!paused;updateRefreshState();if(!paused)refresh();};
$('realtime').onchange=()=>{updateRefreshState();if(!paused&&$('realtime').checked)refresh();};
setInterval(()=>{if(!paused&&$('realtime').checked)refresh();},3000);
let rotationReport=null,rotationDirty=false,rotationSaving=false,logCursor=null,olderLogs=[];
const reasons={history_span:msg('app.observationSpanBelow90OfTheInterval'),window_coverage:msg('app.validCoverageBelow90OfTheFull'),pinned:msg('presentation.pinnedMonitoring'),observation:msg('app.underObservation'),samples:msg('app.under30ValidSamples'),recovery:msg('app.under30NewSamplesSinceRecovery'),collection:msg('app.collectionErrorOrMissingChecksThisRound'),collector:msg('app.waitingForAHealthyRound'),queue_empty:msg('presentation.candidateQueueEmpty'),insufficient:msg('app.waitingForObservationAndValidSamples')};
reasons.persistent_failure=msg('app.persistentFailuresMeetTheEarlyRemovalThreshold');
Object.assign(reasons,{region_full_at_start:msg('app.regionFullAtRoundStartNoAdmissions'),region_limit:msg('app.regionalLimit'),region_protected:msg('app.tooFewEligibleRegionalNodesDueTo'),shared_budget:msg('app.sharedCapacityBasedQuotaLongestWaitTakes'),candidate_constraints:msg('app.tooFewEligibleRegionalCandidatesReduceReplacements'),region_exploration:msg('app.periodicRegionalExploration'),global_eviction:msg('app.removalByGlobalWeightedRank'),fifo:msg('app.fifoBackfill1334'),persistent_exclusion:msg('app.persistentExclusion'),inventory_change:msg('app.inventoryChange')});
const geoErrors={token_missing:msg('app.backendTokenMissing'),route_unverified:msg('app.targetRouteUncertainUnconfirmed'),node_unavailable:msg('app.targetUnavailableUnconfirmed'),invalid_response:msg('app.invalidLookupResponse'),query_failed:msg('app.lookupFailedHistoryRetained'),interrupted:msg('app.lastLookupInterrupted'),disabled:msg('presentation.verificationDisabled')};
function lookupCell(n,historical=false){
  const l=n.lookup??{},box=el('div'),label=l.region?l.region+(l.verified?'':msg('app.historicalUnconfirmed')):msg('app.unconfirmed1304');
  const button=el('button',label,'lookup-button');button.onclick=()=>{
    $('geo-detail-body').replaceChildren(...[
      n.name,msg('app.advertisedRegionQuotaRegion', {v0: n.labeledRegion??n.region, v1: n.effectiveRegion??n.region, v2: {label:msg('app.advertised'),manual:msg('app.manualOverride'),lookup:msg('workspace.validLookup')}[n.regionBasis]??msg('app.advertised')}),
      msg('app.configurationSourceCurrentVersionEntryAddress', {v0: n.sourceName??msg('workspace.originalConfiguration'), v1: n.configVersion??msg('app.unmarkedHistory'), v2: n.entryAddress??msg('app.unrecorded')}),
      ...(l.evidence??[]).map(p=>msg('app.systemDnsReferenceSeparateFromExitVerified', {v0: (p.resolvedAddresses??[]).map(x=>x.address).join(', ')||msg('app.unrecorded'), v1: p.configVersion??msg('app.unmarkedHistory')})),
      msg('app.previousExitIpRegion1317', {v0: l.ip??msg('app.unconfirmed1304'), v1: l.region??msg('app.unconfirmed1304')}),
      msg('app.sourceRegionLookup', {v0: l.source??'—', v1: fmt(l.queriedAt)}),
      msg('app.exitVerifiedAtLastAttempted', {v0: fmt(l.verifiedAt), v1: fmt(l.lastAttemptAt)}),
      l.observedIP&&l.observedIP!==l.ip?msg('app.latestNewExitIpRegionUnconfirmed', {v0: l.observedIP}):'',
      [historical?msg('app.historicalCandidateDataOnly'):'',l.stale?msg('app.resultExpired'):'',l.mismatch?msg('app.differsFromAdvertisedRegion'):'',l.fallback?msg('app.quotaRevertedToAdvertisedRegion'):'',geoErrors[l.error],l.queued?msg('app.awaitingIndependentVerification'):''].filter(Boolean).join(msg('punctuation.separator')),
      msg('app.latestResultCompleted', {v0: {failed_empty:msg('app.failedNoHistory'),failed_history:msg('app.failedHistoryRetained'),expired:msg('app.historyExpired'),verified:msg('presentation.success'),never:msg('app.neverVerified')}[l.status]??msg('app.unconfirmed1304'), v1: fmt(l.finishedAt)}),
      l.failure?`${l.failure.stage} / ${l.failure.operation??'prepare'}${msg('punctuation.colon')}${l.failure.message}${l.failure.detail?' · '+l.failure.detail:''}`:'',
      ...(l.evidence??[]).map(p=>msg('app.pathEvidence443TcpLocalPortTls', {v0: p.chains.join(' ← '), v1: p.host, v2: p.sourcePort, v3: p.tls.protocol, v4: p.tls.authorized?msg('app.validCertificate'):msg('app.unconfirmed'), v5: fmt(p.provedAt), v6: p.tls.fingerprint256})),
      msg('app.apiLocationsAreApproximate')
    ].filter(Boolean).map(text=>el('p',text)));$('geo-detail').showModal();
  };box.append(button);
  box.append(el('small',l.region?`${historical?msg('app.historical'):''}${fmt(l.queriedAt)}${l.stale?msg('app.expired'):''}${l.mismatch?msg('app.mismatch'):''}`:l.error?msg('app.failedWithNoHistory', {v0: l.failure?.message??geoErrors[l.error]??msg('presentation.lookupIncomplete')}):msg('app.noPreviousLookup'),'muted'));
  if(l.error&&l.region)box.append(el('small',msg('app.lastAttemptFailedHistoryRetained'),'geo-failure'));
  if(l.fallback)box.append(el('small',msg('app.quotaUsesAdvertisedRegionAgain'),'muted'));return box;
}
function simpleTable(target,head,rows){
  const table=el('table'),thead=el('thead'),tr=el('tr');for(const h of head)tr.append(el('th',h));thead.append(tr);table.append(thead);
  const body=el('tbody');for(const values of rows){const row=el('tr');for(const value of values){const td=el('td');td.append(value instanceof Node?value:document.createTextNode(value??'—'));row.append(td);}body.append(row);}table.append(body);$(target).replaceChildren(table);
}
function renderLogs(report){
  const logs=[...new Map([...report.logs,...olderLogs].map(l=>[l.id,l])).values()];
  const kinds={rotation:msg('app.scheduledRotation'),early_rotation:msg('app.earlyRemovalForPersistentFailure'),geo_calibration:msg('app.applyVerifiedExitRegionsInBulk'),initialize:msg('app.initializeMembers'),configuration:msg('app.configurationInventoryChanged'),settings:msg('app.settingsUpdated'),geo_settings:msg('app.exitRegionSettings'),restart:msg('app.collectorRecovered'),deferred:msg('app.rotationPostponed'),seed_observation_inherited:msg('app.existingObservationPeriodRetained'),schedule_alignment:msg('app.rotationScheduleAligned')};
  const statuses={applied:msg('presentation.completed'),applying:msg('app.runningAwaitingRecovery'),superseded:msg('app.continuedAfterConfigurationChange')};
  $('rotation-logs').replaceChildren(...logs.map(l=>{
    const box=el('article',undefined,'rotation-log');box.append(el('strong',`${fmt(l.at)} · ${kinds[l.kind]??l.kind} · ${statuses[l.status]??l.status}`));
    if(l.data.outgoing){box.append(el('p',msg('app.outgoing')+(l.data.outgoing.map(n=>msg('app.riskSamplesCheckedThrough', {v0: n.name??n.key, v1: n.riskScore?.toFixed(2)??'—', v2: n.samples??0, v3: fmt(n.lastDetection?.at)})).join(msg('punctuation.separator'))||msg('workspace.none'))));box.append(el('p',msg('app.incoming')+(l.data.incoming.map(n=>n.name??n.key).join(msg('punctuation.separator'))||msg('workspace.none'))));}
    else if(l.kind==='deferred')box.append(el('p',reasons[l.data.reason]??l.data.reason));
    else if(l.kind==='restart')box.append(el('p',msg('app.afterRecoveryEachRemovalCandidateNeedsAt')));
    else if(l.kind==='seed_observation_inherited')box.append(el('p',msg('app.existingNodesRetainTheirActualMonitoringStart', {v0: l.data.changes.length, v1: fmt(l.data.previousDue), v2: fmt(l.data.nextDue)})));
    else if(l.kind==='schedule_alignment')box.append(el('p',msg('app.nextRotationAlignedWithTheCompletedMembership', {v0: fmt(l.data.from), v1: fmt(l.data.nextDue)})));
    else if(l.kind==='settings')box.append(el('p',[l.data.enabled===undefined?'':l.data.enabled?msg('app.enableRotation'):msg('app.pauseRotation'),l.data.period?msg('app.interval')+l.data.period:'',l.data.window?msg('app.evaluationWindow')+l.data.window:'',l.data.pin?`${l.data.pin.pinned?msg('presentation.pinned'):msg('app.unpin1235')} ${report.active.find(n=>n.key===l.data.pin.key)?.name??l.data.pin.key}`:''].filter(Boolean).join(' · ')));
    if(l.data.regionRules)box.append(el('p',msg('app.updatedRegionRules')+Object.entries(l.data.regionRules).map(([r,v])=>msg('app.limit1267', {v0: r, v1: v.enabled?msg('presentation.enable'):msg('workspace.disabled'), v2: v.limit, v3: v.mode==='explore'?msg('app.periodicExploration')+v.slots:msg('app.limitOnly')})).join(msg('punctuation.separator'))));
    if(l.kind==='geo_settings')box.append(el('p',[l.data.enabled===undefined?'':l.data.enabled?msg('workspace.enableExitVerification'):msg('app.disableExitVerification'),l.data.useLookup===undefined?'':l.data.useLookup?msg('app.preferValidLookup'):msg('app.useAdvertisedRegionByDefault'),l.data.override?`${l.data.override.key}${msg('punctuation.colon')}${l.data.override.region??msg('app.clearOverride')}`:''].filter(Boolean).join(msg('punctuation.separator'))));
    if(l.kind==='geo_calibration')box.append(el('p',msg('app.adjustedSkipped', {v0: l.data.applied, v1: l.data.skipped})+l.data.rows.filter(r=>r.action==='apply').map(r=>`${r.name}${msg('punctuation.colon')}${r.before} → ${r.after}`).join(msg('punctuation.separator'))));
    if(l.data.outgoing?.some(n=>n.decision))box.append(el('p',msg('app.reason')+l.data.outgoing.map(n=>`${n.name??n.key}${msg('punctuation.colon')}${reasons[n.decision]??n.decision}${n.explorationRegion?' '+n.explorationRegion:''}`).join(msg('punctuation.separator'))));
    if(l.data.reason&&l.kind!=='deferred')box.append(el('p',reasons[l.data.reason]??l.data.reason));
    for(const d of l.data.deferred??[])box.append(el('p',msg('app.deferred', {v0: d.region??msg('app.rotation'), v1: reasons[d.reason]??d.reason, v2: d.allocated??0, v3: d.requested??0})));
    if(l.data.skipped?.length)box.append(el('p',msg('app.skippedFifoCandidates')+l.data.skipped.map(n=>`${n.region} · ${reasons[n.reason]}`).join(msg('punctuation.separator'))));
    return box;
  }));
  if(!olderLogs.length)logCursor=report.nextLogCursor;
  $('rotation-more').hidden=!logCursor;
}
function renderRotation(report){
  if(rotationReport&&report.now<rotationReport.now)return;
  rotationReport=report;
  $('rotation-state').textContent=report.pending?msg('app.applyingMembershipChanges'):report.enabled?msg('workspace.on'):msg('presentation.paused');
  $('rotation-toggle').textContent=report.enabled?msg('app.pauseRotation'):msg('app.enableRotation');$('rotation-toggle').disabled=rotationSaving;
  if(!rotationDirty){$('rotation-period').value=report.period;$('rotation-window').value='follow';}
  $('rotation-schedule').textContent=report.enabled?msg('app.nextRun', {v0: fmt(report.nextDue), v1: report.nextDue&&report.now>=report.nextDue?msg('app.dueWaitingForAnEligibleRoundTo'):'', v2: report.retryAt?msg('app.nextCheck')+fmt(report.retryAt):''}):msg('app.rotationPausedExistingNodesAreStillChecked');
  $('rotation-count').textContent=msg('app.pinned', {v0: report.active.length, v1: report.capacity, v2: report.active.filter(n=>n.pinned).length, v3: report.maxPinned});
  $('rotation-queue-count').textContent=msg('app.nodes', {v0: report.queue.length});
  for(const [id,list] of [['rotation-out',report.preview.outgoing],['rotation-in',report.preview.incoming]]) {
    $(id).replaceChildren(...(list.length?list.map(n=>el('li',n.name+(id==='rotation-out'?msg('app.riskChecks', {v0: n.riskScore?.toFixed(2), v1: n.samples, v2: reasons[n.decision]??'', v3: n.explorationRegion?' '+n.explorationRegion:''}):msg('app.fifoBackfill')))):[el('li',id==='rotation-in'&&report.queue.length?msg('app.waitingForNodesEligibleForRemoval'):msg('app.noQualifyingNodes'))]));
  }
  $('rotation-explanation').textContent=msg('app.thePreviewUsesCurrentDataMembershipIs', {v0: report.preview.reason?(reasons[report.preview.reason]??report.preview.reason)+msg('punctuation.stop'):''});
  $('rotation-explanation').textContent+=(report.preview.deferred??[]).map(d=>` ${d.region??msg('app.rotation')}${msg('punctuation.colon')}${reasons[d.reason]}${msg('punctuation.open')}${d.allocated}/${d.requested}）。`).join('');
  if(report.earlyRotation){
    const {thresholds:t,allowance}=report.earlyRotation;
    $('rotation-explanation').textContent+=msg('app.earlyRemovalRequiresConsecutiveFailedRoundsOn', {v0: t.failures, v1: t.duration/60000, v2: t.interval/60000, v3: t.dailyLimit, v4: allowance?msg('app.withinLimits'):msg('app.rateLimited')});
  }
  simpleTable('rotation-active',[msg('app.nodeKumaId'),msg('workspace.currentAdmission'),msg('app.earliestRoutineRotation'),msg('app.windowSamplesRisk'),msg('app.intervalCoverageSpan'),msg('app.routineRotationEligibility'),msg('presentation.earlyRemovalEvidence'),msg('presentation.pinnedMonitoring')],report.active.filter(sourceMatches).map(n=>{
    const pin=el('button',n.pinned?msg('app.unpin1235'):msg('app.pinNode'));pin.disabled=Boolean(report.pending)||rotationSaving;pin.setAttribute('aria-label',(n.pinned?msg('app.unpin'):msg('app.pin'))+n.name);pin.onclick=()=>saveRotation({pin:{key:n.key,pinned:!n.pinned}});
    const e=n.earlyEvidence,early=n.pinned?msg('app.exemptPinned'):e?msg('app.failuresMinHealthyControls3Rounds', {v0: e.count, v1: Math.floor((e.lastAt-e.firstAt)/60000), v2: e.peerHealthyRounds, v3: n.earlyEligible?msg('app.evidenceThresholdMet'):msg('app.collectingEvidence')}):msg('app.noValidFailureStreakYet');
    return [`${n.name} · ${n.sourceName??msg('workspace.originalConfiguration')} · #${n.monitor_id??'—'}`,fmt(n.enteredAt),fmt(n.observeUntil),`${n.samples} / ${n.riskScore?.toFixed(2)??'—'}`,msg('app.each90OfInterval', {v0: pct(n.coverage.ratio), v1: elapsed(n.coverage.observedMs)}),n.reason?(reasons[n.reason]??n.reason):msg('app.eligibleForRemoval1225'),early,pin];
  }));
  simpleTable('rotation-queue',[msg('app.queuePositionCooldown'),msg('app.nodeSourceAdvertisedQuotaRegion'),msg('app.previousExitIpRegion'),msg('app.retainKumaId'),msg('app.pastRiskSamples'),msg('app.historicalCheckTimePastStatus')],report.queue.filter(sourceMatches).map(n=>[`${n.position}${n.cooldownUntil>report.now?msg('app.cooldownUntil')+fmt(n.cooldownUntil):''}`,`${n.name} · ${n.sourceName??msg('workspace.originalConfiguration')} · ${n.region} → ${n.effectiveRegion}`,lookupCell(n,true),n.monitorId??msg('app.monitoringPending'),n.historical?`${n.historical.riskScore?.toFixed(2)??'—'} / ${n.historical.samples}`:msg('app.noHistoricalSummary'),n.historical?`${fmt(n.historical.firstDetection)} → ${fmt(n.historical.lastDetection?.at)}`:msg('app.unchecked')]));
  renderRegions(report);
  renderLogs(report);
}
async function saveRotation(input){
  if(rotationSaving)return;rotationSaving=true;$('rotation-message').textContent=msg('workspace.saving');
  try{
    const response=await fetch('/api/rotation/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});
    const result=await response.json();if(!response.ok)throw new Error(result.error);
    if('period' in input)rotationDirty=false;
    $('rotation-message').textContent=msg('app.settingsSavedDueRotationsRunAfterA');await refresh();
  }catch(e){$('rotation-message').textContent=e.message==='PIN_LIMIT'?msg('app.pinUpTo5Nodes'):e.message==='ROTATION_APPLYING'?msg('app.waitForMembershipChangesToFinishBefore'):msg('app.saveFailedCheckTheLocalCollector');}
  finally{rotationSaving=false;$('rotation-toggle').disabled=false;for(const button of $('rotation-active').querySelectorAll('button'))button.disabled=Boolean(rotationReport?.pending);}
}
$('rotation-toggle').onclick=()=>rotationReport&&saveRotation({enabled:!rotationReport.enabled});
$('rotation-period').onchange=()=>{rotationDirty=true;};
$('rotation-settings').onsubmit=e=>{e.preventDefault();saveRotation({period:$('rotation-period').value});};
$('rotation-more').onclick=async()=>{
  if(!logCursor)return;
  try{const response=await fetch('/api/rotation?before='+logCursor);if(!response.ok)throw new Error();const report=await response.json();olderLogs.push(...report.logs);logCursor=report.nextLogCursor;renderLogs(rotationReport);}catch{$('rotation-message').textContent=msg('app.couldNotLoadEarlierLogs');}
};
let regionsDirty=false,geoDirty=false,ruleFingerprint='';
function ruleRows(rules){
  simpleTable('region-rules',[msg('node_filter.region'),msg('presentation.enable'),msg('app.maximumCount'),msg('workspace.mode'),msg('presentation.explorationSlots')],Object.entries(rules).sort(([a],[b])=>a.localeCompare(b)).map(([region,r])=>{
    const wrap=el('span',region);wrap.dataset.region=region;
    const enabled=el('input');enabled.type='checkbox';enabled.checked=r.enabled;enabled.dataset.field='enabled';enabled.setAttribute('aria-label',region+msg('app.enabled'));
    const limit=el('input');limit.type='number';limit.min='0';limit.max='120';limit.value=r.limit;limit.required=true;limit.dataset.field='limit';limit.setAttribute('aria-label',region+msg('app.limit'));
    const mode=el('select');mode.append(new Option(msg('presentation.limitOnly'),'limit'),new Option(msg('app.limitAndExplorePeriodically'),'explore'));mode.value=r.mode;mode.dataset.field='mode';mode.setAttribute('aria-label',region+msg('app.mode'));
    const slots=el('input');slots.type='number';slots.min='1';slots.max='5';slots.value=r.slots;slots.required=true;slots.dataset.field='slots';slots.setAttribute('aria-label',region+msg('app.explorationSlots'));
    for(const input of [enabled,limit,mode,slots])input.onchange=()=>{regionsDirty=true;$('region-message').textContent=msg('app.unsavedRegionRules');};
    return [wrap,enabled,limit,mode,slots];
  }));
}
function readRules(){const rules={};for(const row of $('region-rules').querySelectorAll('tbody tr')){
  const code=row.querySelector('[data-region]').dataset.region;const get=k=>row.querySelector(`[data-field="${k}"]`);
  rules[code]={enabled:get('enabled').checked,limit:Number(get('limit').value),mode:get('mode').value,slots:Number(get('slots').value)};
}return rules;}
function renderRegions(report){
  const fingerprint=JSON.stringify(report.regionRules);
  if(!regionsDirty&&ruleFingerprint!==fingerprint){ruleRows(report.regionRules);ruleFingerprint=fingerprint;}
  simpleTable('region-summary',[msg('presentation.quotaRegion500'),msg('app.currentLimit'),msg('presentation.pinned'),msg('app.eligibleForRemoval'),msg('presentation.candidates'),msg('app.roundLimitsExplorationOrder')],report.regions.map(r=>[
    r.region,`${r.current} / ${r.limit??msg('presentation.any')}${r.overLimit?msg('app.overQuotaUntilAnEligibleRound'):''}`,r.fixed,r.eligible,r.candidates,
    (r.blocked?msg('app.fullAtRoundStartAdmissionsBlocked'):msg('app.fillRemainingSlotsInFifoOrder'))+(r.lastOpportunity?msg('app.latestOpportunity')+r.lastOpportunity:msg('app.noExplorationSlotYet'))]));
  $('region-exclusions').textContent=msg('app.persistentExclusionsHistoryRetained')+report.excludedNames.join(msg('punctuation.separator'))+msg('app.otherRemainsEligible');
  if(!geoDirty){$('geo-enabled').checked=report.geolocation.enabled;$('geo-use-lookup').checked=report.geolocation.useLookup;}
  $('geo-status').textContent=msg('app.queued', {v0: report.geolocation.enabled?msg('app.verificationEnabled'):msg('presentation.verificationDisabled'), v1: report.geolocation.tokenConfigured?msg('app.localLookupIpinfoFallback'):msg('app.localLookupNoTokenRequired'), v2: report.geolocation.queued});
  renderGeoPicker(report);
}
async function control(url,input,target){
  $(target).textContent=msg('workspace.saving');
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});
  const result=await response.json();if(!response.ok)throw new Error(result.error);
  $(target).textContent=url.endsWith('/verify')?msg('app.queuedForIndependentVerificationRefreshingWillNot'):msg('app.settingsSaved');return result;
}
function controlError(id,e){$(id).textContent=e.message==='ROTATION_APPLYING'?msg('app.applyingMembershipChangesTryAgainShortly'):e.message==='GEO_DISABLED'?msg('app.enableVerificationFirst'):msg('app.couldNotSaveCheckRegionCodesAnd');}
$('region-add').onclick=()=>{
  const region=$('region-add-code').value.trim().toUpperCase();if(!/^(?:[A-Z]{2}|OTHER)$/.test(region)){$('region-message').textContent=msg('workspace.enterATwoLetterRegionCodeOr');return;}
  const rules=readRules();rules[region]??={enabled:true,limit:5,mode:'explore',slots:1};ruleRows(rules);regionsDirty=true;$('region-add-code').value='';$('region-message').textContent=msg('app.unsavedRegionRules');
};
$('region-settings').onsubmit=async e=>{e.preventDefault();try{await control('/api/rotation/settings',{regionRules:readRules()},'region-message');regionsDirty=false;await refresh();}catch(e){controlError('region-message',e);}};
for(const id of ['geo-enabled','geo-use-lookup'])$(id).onchange=()=>{geoDirty=true;};
$('geo-settings').onsubmit=async e=>{e.preventDefault();try{await control('/api/geolocation/settings',{enabled:$('geo-enabled').checked,useLookup:$('geo-use-lookup').checked},'geo-message');geoDirty=false;await refresh();}catch(e){controlError('geo-message',e);}};

import {createGeoPicker} from './geo-picker.js';
const renderGeoPicker=createGeoPicker({$,el,fmt,simpleTable,sourceMatches,lookupCell,control,controlError,renderRotation,refresh,getReport:()=>rotationReport});
refresh();
