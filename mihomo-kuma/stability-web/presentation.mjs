import {reportLabel} from './report-labels.mjs';
import {msg,locale} from './i18n.mjs';
// Shared, read-only presentation helpers; no scheduling or scoring decisions.
// Use the ordinary table report's existing eligibility and exclusion policy.
// Snapshot size and currently monitored membership change at different times.
import {evaluate,facts,needsDownloads} from './node-filter.mjs';
export const needsSpeed=rules=>rules.conditions?needsDownloads(rules):['downloadScore','p20','downsideCV','avg','cv','count','tests','successRate','effectiveAvg','successAvg'].some(key=>rules[key]!=null);

// null means that at least one required measurement is missing. An unknown
// result must not become either an excellent node or a failed observation.
export function excellentNode(node,rules,speed){
 if(rules.conditions)return evaluate(rules,facts(node,speed,node.asOf));
 const values={...node,downloadScore:speed?.downloadScore,p20:speed?.p20,downsideCV:speed?.downsideCV,tests:speed?.tests,avg:speed?.avg,cv:speed?.cv,count:speed?.tests||speed?.count||null,successRate:speed?.successRate,effectiveAvg:speed?.effectiveAvg,successAvg:speed?.successAvg};
 const entries=Object.entries(rules);
 if(!entries.length||entries.some(([key])=>!Number.isFinite(values[key])))return null;
 return entries.every(([key,limit])=>['downloadScore','p20','tests','avg','count','effectiveAvg','successAvg','successRate'].includes(key)?values[key]>=limit:values[key]<=limit);
}
export function compareSubscriptions(sources,report,cohort='ranked',rules={failureRate:.01},speeds){
 if(typeof rules==='number')rules={failureRate:rules};
 const groups=new Map(sources.filter(s=>s.enabled&&s.kind==='front').map(s=>[s.id,{
  id:s.id,name:s.name,count:s.count,active:0,participants:0,samples:0,failures:0,
  histogram:[0,0,0,0,0],grades:[0,0,0,0],regions:{},latencies:[],risks:[],ranked:0,missing:0
 }]));
 for(const n of [...(report?.ranked??[]),...(report?.insufficient??[]),...(report?.unstable??[])]){
  const group=groups.get(n.sourceId);
  if(!group)continue;
  group.active++;
  if(!(n.samples>0)||!Number.isFinite(n.failures))continue;
  if(n.rankingEligible)group.ranked++;
  if(cohort!=='sampled'&&!n.rankingEligible)continue;
  if(cohort==='retained'||cohort==='incoming'){
   if(!Number.isFinite(report.lastRotationAt)||!Number.isFinite(n.enteredAt))continue;
   if((n.enteredAt<report.lastRotationAt)!==(cohort==='retained'))continue;
  }
  group.participants++;
  group.samples+=n.samples;
  group.failures+=n.failures;
  const rate=n.failures/n.samples;
  group.histogram[rate===0?0:rate<=.01?1:rate<=.05?2:rate<=.1?3:4]++;
  const speed=n.configVersion?speeds?.get('ordinary:'+n.key+'@'+n.configVersion):null;
  const result=excellentNode({...n,asOf:report.now,failureRate:rate},rules,speed);
  if(result===null)group.missing++;
  else group.grades[result?0:rate<=.05?1:rate<=.1?2:3]++;
  if(result){
   const region=/^[A-Z]{2}$/.test(n.effectiveRegion)?n.effectiveRegion:'OTHER';
   group.regions[region]=(group.regions[region]??0)+1;
  }
  if(Number.isFinite(n.p95))group.latencies.push(n.p95);
  if(Number.isFinite(n.riskScore))group.risks.push(n.riskScore);
 }
 return Array.from(groups.values(),({latencies,risks,...group})=>{
  latencies.sort((a,b)=>a-b);
  const mid=Math.floor(latencies.length/2);
  return {...group,
   failureRate:group.samples?group.failures/group.samples:null,
   risk:risks.length?risks.reduce((a,b)=>a+b,0)/risks.length:null,
   latency:latencies.length?(latencies[mid]+latencies[Math.floor((latencies.length-1)/2)])/2:null,
   latencyNodes:latencies.length,
   reliable:group.participants>group.missing?group.grades[0]:null
  };
 });
}

// One observation per node per complete day. An unknown day is never a zero.
export function subscriptionTrend(nodes,days,rules,speedDays=7){
 if(typeof rules==='number')rules={failureRate:rules};
 const daily=Array.from({length:days},()=>({tested:0,count:0}));
 const retention=[1,3,7].map(days=>({days,due:0,known:0,kept:0}));
 let tested=0,discovered=0,newTested=0,newExcellent=0,stable=0,weekTested=0;
 for(const {rates,metrics,departures,newNode} of nodes){
  const results=rates.map((failureRate,i)=>{
   if(!Number.isFinite(failureRate))return null;
   const day=metrics?.[i];
   return excellentNode({...day,failureRate},rules,day?.speeds?.[speedDays]);
  });
  if(!results.some(result=>result!==null))continue;
  tested++;
  if(newNode)newTested++;
  results.forEach((result,i)=>{
   if(result===null)return;
   daily[i].tested++;
   if(result)daily[i].count++;
  });
  const week=results.slice(-7);
  if(week.filter(result=>result!==null).length>=5)weekTested++;
  if(week.filter(Boolean).length>=5&&!departures.some(d=>d>=days-7))stable++;
  const first=results.indexOf(true);
  if(first<0)continue;
  discovered++;
  if(newNode)newExcellent++;
  for(const point of retention){
   const target=first+point.days;
   if(target>=days)continue;
   point.due++;
   const left=departures.some(d=>d>=first&&d<=target);
   if(!left&&results[target]===null)continue;
   point.known++;
   if(!left&&results[target])point.kept++;
  }
 }
 return {daily,retention,tested,discovered,newTested,newExcellent,stable,weekTested};
}

export const fieldNames={manualExcluded:msg('presentation.manuallyExcludedSamples'),manualExclusions:msg('presentation.manualExclusions'),exclusionActive:msg('presentation.exclusionActive'),excludedDurationMs:msg('presentation.excludedTimeMs'),name:msg('presentation.name'),key:msg('presentation.nodeId'),id:msg('presentation.recordId'),at:msg('presentation.time'),kind:msg('presentation.eventType'),status:msg('presentation.status'),state:msg('presentation.status'),reason:msg('presentation.reason'),message:msg('presentation.details'),code:msg('presentation.resultDetails'),error:msg('presentation.error'),phase:msg('presentation.phase'),data:msg('presentation.eventEvidence'),detail:msg('presentation.details591'),operation:msg('presentation.action590'),node:msg('presentation.verifiedNode'),source:msg('presentation.lookupSource'),sourceName:msg('presentation.sourceName'),sourceId:msg('presentation.sourceId'),nodeKey:msg('presentation.nodeId'),profile:msg('presentation.configurationId'),version:msg('presentation.version'),configVersion:msg('presentation.configurationVersion'),currentVersion:msg('presentation.currentVersionRecheck'),scoreVersion:msg('presentation.scoringVersion'),scoreScope:msg('presentation.scoringScope'),rankingPolicy:msg('presentation.scoringThresholds'),rankingEligible:msg('presentation.rankingStatus'),evaluationEligible:msg('presentation.evaluationEligibility'),rankingReasons:msg('presentation.eligibilityDetails'),riskScore:msg('node_filter.riskScore'),failureRate:msg('node_filter.failureRate'),timeoutRate:msg('node_filter.timeoutRate'),samples:msg('presentation.validSamples'),failures:msg('presentation.failureCount'),timeouts:msg('presentation.timeouts'),p95:msg('presentation.p95OnSuccessMs'),longestFailure:msg('presentation.longestFailureStreak'),currentFailureStreak:msg('presentation.currentFailureStreak'),consecutivePenalty:msg('presentation.failureStreakPenalty'),coverage:msg('presentation.validCoverage'),ratio:msg('presentation.coverage'),spanRatio:msg('presentation.spanCoverage'),collectionRatio:msg('presentation.collectionCompleteness'),expected:msg('presentation.expectedSamples'),observationExpected:msg('presentation.expectedObservationSamples'),historyInsufficient:msg('presentation.insufficientHistory'),observedMs:msg('presentation.timeObserved'),missingMs:msg('presentation.timeWithoutData'),excluded:msg('presentation.excludedRecords'),firstDetection:msg('presentation.firstCheck'),lastDetection:msg('presentation.lastCheck'),currentState:msg('presentation.lastCheckStatus'),freshSamples:msg('presentation.validSamplesSinceRecovery'),eligible:msg('presentation.eligibleCount'),count:msg('presentation.count'),total:msg('presentation.total'),valid:msg('presentation.validRecords'),errors:msg('presentation.errors'),collectionErrors:msg('presentation.collectionErrors'),successes:msg('presentation.successes'),success:msg('presentation.successes'),failure:msg('presentation.failures'),ok:msg('presentation.collectionHealthy'),round:msg('presentation.scheduledRound'),roundId:msg('presentation.roundId'),purpose:msg('presentation.taskPurpose'),targets:msg('presentation.monitoredItem'),completed:msg('presentation.completed'),peakConcurrency:msg('presentation.peakConcurrency'),periodMs:msg('presentation.targetRoundInterval'),actualIntervalMs:msg('presentation.actualRoundInterval'),durationMs:msg('presentation.duration'),elapsedMs:msg('presentation.timeObserved'),overrunMs:msg('presentation.timeoutDuration'),stageMs:msg('presentation.phaseObservation'),rotationMs:msg('presentation.steadyStateObservation'),cooldownMs:msg('presentation.cooldownDuration'),recheckFreshMs:msg('presentation.entryRecheckValidity'),exitEveryMs:msg('presentation.pairVerificationInterval'),exitChecks:msg('presentation.pathChecks'),exitErrors:msg('presentation.pathVerificationErrors'),startedAt:msg('presentation.startTime'),completedAt:msg('presentation.completedAt'),endedAt:msg('presentation.endTime'),started_at:msg('presentation.startTime'),ended_at:msg('presentation.endTime'),detected_at:msg('presentation.checkedAt'),enteredAt:msg('presentation.admittedAt'),observeUntil:msg('presentation.observeUntilAtLeast'),queriedAt:msg('presentation.lookupTime'),verifiedAt:msg('presentation.verifiedAt'),provedAt:msg('presentation.pathConfirmedAt'),lastAttemptAt:msg('presentation.lastAttempt'),finishedAt:msg('presentation.completedAt'),lastAt:msg('presentation.latestEvidence'),since:msg('presentation.evidenceSince'),windowStart:msg('presentation.evaluationWindowStarts'),windowEnd:msg('presentation.evaluationWindowEnds'),scoreStart:msg('presentation.scoringStarts'),scoredAt:msg('presentation.evaluatedAt'),evaluatedAt:msg('presentation.previousMatrixEvaluated'),committedAt:msg('presentation.switchedAt'),archivedAt:msg('presentation.archivedAt'),nextDue:msg('presentation.earliestRotation'),nextCheckAt:msg('presentation.nextCheck'),appliedAt:msg('presentation.appliedAt'),cooldownUntil:msg('presentation.cooldownEnds'),heartbeat:msg('presentation.collectorHeartbeat'),lastSuccessAt:msg('presentation.lastSuccess'),nextAt:msg('presentation.nextRun'),snapshotAt:msg('presentation.snapshotTime'),ip:msg('presentation.actualExitIp'),region:msg('node_filter.region'),labeledRegion:msg('presentation.advertisedRegion'),effectiveRegion:msg('presentation.quotaRegion500'),regionBasis:msg('presentation.regionSource'),verified:msg('presentation.pathVerified'),stale:msg('presentation.evidenceExpired'),mismatch:msg('presentation.versionMismatch'),fallback:msg('presentation.usingFallbackRegionInformation'),queued:msg('presentation.queued'),override:msg('presentation.manualRegion'),calibration:msg('presentation.adjustedUsingPriorVerification'),lookup:msg('presentation.singleHopExitVerification'),evidence:msg('presentation.verificationEvidence'),exit:msg('presentation.pairVerification'),exits:msg('presentation.pairVerificationHistory'),tls:msg('presentation.tlsVerification'),authorized:msg('presentation.certificateVerified'),protocol:msg('presentation.tlsProtocol'),coreVersion:msg('presentation.coreVersion'),chains:msg('presentation.actualOutboundPath'),expectedFront:msg('presentation.expectedEntry'),expectedOutbound:msg('presentation.expectedFinalOutbound'),host:msg('presentation.verificationTarget'),destinationPort:msg('presentation.destinationPort'),network:msg('presentation.connectionProtocol'),entryAddress:msg('presentation.nodeEntryAddress'),entryPort:msg('presentation.nodeEntryPort'),resolvedAddresses:msg('presentation.entryDnsReference'),address:msg('presentation.address'),family:msg('presentation.addressType'),dnsEvidence:msg('presentation.dnsEvidenceNotes'),requestPath:msg('presentation.requestPath'),transport:msg('presentation.transport'),connectionId:msg('presentation.verifiedConnectionId'),isolatedId:msg('presentation.standaloneNodeId'),targetId:msg('presentation.targetId'),sourceIP:msg('presentation.localSourceIp'),sourcePort:msg('presentation.localPort'),fingerprint256:msg('presentation.certificateFingerprint'),sourceDigest:msg('presentation.sourceFingerprint'),admitted:msg('presentation.countsTowardScore'),provenance:msg('presentation.recordSource'),exclusion:msg('presentation.exclusionReason'),latency:msg('presentation.latencyMs'),confirmation:msg('presentation.confirmationStatus'),fronts:msg('presentation.entry'),backs:msg('presentation.exit'),outFront:msg('presentation.outgoingEntries'),outBack:msg('presentation.outgoingExits'),inBack:msg('presentation.incomingExits'),fromBatch:msg('presentation.originalBatch'),batchId:msg('presentation.batchId'),oldBatch:msg('presentation.originalBatch'),batch:msg('presentation.batchCount'),partners:msg('presentation.partners'),coveredPartners:msg('presentation.partnersMeetingCoverage'),verifiedPaths:msg('presentation.verifiedPairs'),exitIPs:msg('presentation.verifiedExitIp'),worstPartnerRisk:msg('presentation.worstPartnerRisk'),selectable:msg('presentation.eligible'),selectionReason:msg('presentation.selectionCriteria'),selected:msg('presentation.proposedExits'),candidates:msg('presentation.candidates'),policy:msg('presentation.selectionRule'),backSelection:msg('presentation.exitSelectionCriteria'),evaluation:msg('presentation.sameBatchEvaluation'),outgoing:msg('presentation.expectedToLeave'),incoming:msg('presentation.expectedToJoin'),decision:msg('presentation.selectionReason'),explorationRegion:msg('presentation.regionsToExplore'),regions:msg('presentation.regionalQuota'),current:msg('presentation.used'),limit:msg('presentation.limit'),fixed:msg('presentation.pinnedMonitoring'),overLimit:msg('presentation.overCapacity'),blocked:msg('presentation.limitedThisRound'),requested:msg('presentation.requestedSlots'),allocated:msg('presentation.allocatedSlots'),deferred:msg('presentation.reasonForDeferral'),skipped:msg('presentation.skipReason'),pendingVerification:msg('presentation.candidatesAwaitingVerification'),available:msg('presentation.collectionReadyForPlanning'),needed:msg('presentation.entriesNeeded'),checked:msg('presentation.rechecked'),passed:msg('presentation.rechecksPassed'),pending:msg('presentation.phaseTransitionReview'),producer:msg('presentation.collector'),settings:msg('presentation.scheduleSettings'),sourceError:msg('presentation.sourceError'),sourceErrors:msg('presentation.sourceError'),changed:msg('presentation.parametersChanged'),removed:msg('presentation.remove'),added:msg('presentation.added'),renamed:msg('presentation.renamed'),pathsRestored:msg('presentation.retainedPaths'),position:msg('presentation.queuePosition'),skipReason:msg('presentation.reasonForDeferral'),observationSince:msg('presentation.observationStarted'),observationElapsedMs:msg('presentation.totalObservationTime'),firstAt:msg('presentation.firstEvidence'),peerHealthyRounds:msg('presentation.healthyChecksInThisRound'),healthyRounds:msg('presentation.healthyRounds'),earlyEvidence:msg('presentation.earlyRemovalEvidence'),earlyEligible:msg('presentation.eligibleForEarlyRemoval'),stage:msg('presentation.verificationStage'),minSamples:msg('presentation.minimumSamples'),minSpanRatio:msg('presentation.minimumSpanCoverage'),minWindowCoverageRatio:msg('presentation.minimumWindowCoverage'),minObservedMs:msg('presentation.minimumObservationTime'),retentionDays:msg('presentation.daysToKeepRawHistory'),historyPolicy:msg('presentation.historyRetention'),complete:msg('presentation.fullMatrixQualified'),retained:msg('presentation.retainedMembers'),checks:msg('presentation.recheckResult'),up:msg('presentation.checkPassed')};
export const valueNames={quality_rotation:msg('presentation.downloadQualityRotation'),download_quality:msg('presentation.downloadQuality'),rule_protected:msg('presentation.protectedByCustomRule'),excluded_decision_window:msg('presentation.evaluationWindowOverlapsAnExclusion'),exclusion_undo:msg('presentation.rotationCanceledDueToExclusion'),reverted:msg('presentation.withdrawn'),manual_exclusion:msg('presentation.excludedManuallyWaitingForMonitoringToResume'),MANUAL_EXCLUSION:msg('presentation.manualExclusions'),success:msg('presentation.success'),timeout:msg('presentation.timeout'),connection_failure:msg('presentation.connectionFailed'),http_status:msg('presentation.unexpectedStatusCode'),collection_error:msg('presentation.collectionError'),in_progress:msg('presentation.collecting'),production:msg('presentation.scheduledLiveCheck'),acceptance:msg('presentation.acceptanceCheckUnscored'),verified:msg('node_filter.verified'),never:msg('presentation.notYetVerified'),pending_verification:msg('presentation.pendingVerification'),stale:msg('presentation.expired'),failed:msg('presentation.failed'),running:msg('presentation.running'),stopped:msg('presentation.stopped'),applied:msg('presentation.applied'),pending:msg('presentation.pending'),deferred:msg('presentation.deferred'),rotation:msg('presentation.routineRotation375'),early_rotation:msg('presentation.earlyRotationAfterRepeatedFailures'),initialize:msg('presentation.firstAdmission'),settings:msg('presentation.settingsChanged'),recovery:msg('presentation.waitingFor30ValidSamplesAfterRecovery'),observation:msg('presentation.fullObservationPeriodProtected'),pinned:msg('presentation.manuallyPinned'),samples:msg('presentation.tooFewValidSamples'),collection:msg('presentation.awaitingFreshValidData'),collector:msg('presentation.collectorStarting'),queue_empty:msg('presentation.candidateQueueEmpty'),insufficient:msg('presentation.membersProtectedOrEvidenceInsufficient'),candidate_constraints:msg('presentation.tooFewCandidatesMeetRegionalAndProtection'),region_full_at_start:msg('presentation.regionFullAtRoundStart'),region_limit:msg('presentation.regionalLimitReached'),region_protected:msg('presentation.regionMembersStillProtected'),shared_budget:msg('presentation.insufficientSharedSlotsThisRound'),global_eviction:msg('presentation.highOverallRisk'),region_exploration:msg('presentation.regionalExplorationQuota'),fifo:msg('presentation.candidateFifoOrder'),manual:msg('presentation.manuallyAssigned'),calibration:msg('presentation.adjustedUsingPriorVerification'),lookup:msg('presentation.validRegionLookup'),label:msg('presentation.regionInNodeName'),current_config:msg('presentation.currentConfiguration'),connection_history:msg('presentation.compatibleConnectionHistory'),sample:msg('presentation.scheduledPairSampling'),recheck:msg('presentation.entryRecheckWithinTheChainBudget'),front_screen:msg('presentation.entryScreeningHistory'),back_screen:msg('presentation.exitObservation'),steady:msg('presentation.steadyStateMatrix'),promote:msg('presentation.advancedAfterObservation'),repair:msg('presentation.vacancyFilled'),rotate:msg('presentation.twoWayRotation'),promotion:msg('presentation.matrixAdvanced'),evaluated:msg('presentation.matrixEvaluationComplete'),batch_started:msg('presentation.batchStarted'),recheck_started:msg('presentation.budgetedEntryRecheckStarted'),rotation_skipped:msg('presentation.rotationDeferred'),config_boundary:msg('presentation.configurationBoundary'),fingerprint_update:msg('presentation.fingerprintUpdatedObservationRetained'),fronts_frozen:msg('presentation.frozenEntryHistory'),current_member:msg('presentation.currentChainMember'),cooldown:msg('presentation.coolingDown'),ordinary_unqualified:msg('presentation.insufficientEvidenceFromTheSingleHopPool'),recheck_failed:msg('presentation.entryRecheckFailed'),HTTP_204_VERIFIED:msg('presentation.http204AndFreshEvidenceConfirmed'),API_HTTP_504:msg('presentation.checkTimedOut'),API_UNAVAILABLE:msg('presentation.collectorApiUnavailable'),EXIT_CHECK_UNAVAILABLE:msg('presentation.exitVerificationUnavailable'),interrupted:msg('presentation.collectionInterrupted'),unconfirmed:msg('presentation.recordUnconfirmed'),strict_changed:msg('presentation.configurationChanged'),'system-resolution-reference-only':msg('presentation.systemDnsIsForReferenceOnlyVerify'),insufficient_samples:msg('node_filter.tooFewSamples'),insufficient_span:msg('presentation.observationSpanTooShort'),insufficient_window_coverage:msg('presentation.insufficientWindowCoverage'),current_version_pending:msg('presentation.insufficientEvidenceForThisVersion'),current_version_degraded:msg('presentation.currentVersionUnderperforming'),missing:msg('presentation.missing'),paused:msg('presentation.paused'),service_stop:msg('presentation.collectionStopped')};
Object.assign(valueNames,{history_span:msg('presentation.insufficientObservationSpan'),window_coverage:msg('presentation.insufficientValidCoverageAcrossTheWindow'),connection_history_across_fingerprints:msg('presentation.compatibleHistoryAcrossFingerprints'),degraded:msg('presentation.currentVersionUnderperforming'),pending:msg('presentation.awaitingEvidence'),COLLECTION_HEALTHY:msg('presentation.lastScheduledRoundHealthy'),confirmed:msg('presentation.confirmed'),front_pool_changed:msg('presentation.singleHopEntryPoolChanged'),retained_history:msg('presentation.continueExistingHistory')});
export const time=v=>v?new Date(v).toLocaleString(locale,{hour12:false}):'—';
export const textValue=(key,value)=>{
  if(value==null)return '—';if(typeof value==='boolean')return value?msg('node_filter.yes'):msg('node_filter.no');
  if(typeof value==='number'&&(/(?:At|Until|Since)$/.test(key)||['at','since','heartbeat','detected_at','started_at','ended_at','windowStart','windowEnd','scoreStart','firstDetection','nextDue'].includes(key)))return time(value);
  if(typeof value==='number'&&/Ms$/.test(key))return value>=3600000?msg('presentation.hours', {v0: (value/3600000).toFixed(1)}):value>=60000?msg('presentation.minutes', {v0: (value/60000).toFixed(1)}):msg('presentation.seconds', {v0: (value/1000).toFixed(1)});
  if(typeof value==='number'&&(/Rate$|Ratio$/.test(key)||['ratio','spanRatio','coverage'].includes(key)))return (value*100).toFixed(1)+'%';
  if(['name','source','sourceName','node','key','id','profile','tag'].includes(key))return String(value);
  if(typeof value==='string'&&['reason','detail','message','decision','status','waitingReason'].includes(key))return valueNames[value]??reportLabel(value);
  return valueNames[value]??(typeof value==='number'&&!Number.isInteger(value)?value.toFixed(2):String(value));
};
Object.assign(fieldNames,{adaptiveConcurrency:msg('presentation.adaptiveConcurrency'),concurrency:msg('presentation.probeConcurrency'),nextLimit:msg('presentation.plannedConcurrency'),peak:msg('presentation.actualPeakConcurrency'),slowRounds:msg('presentation.consecutiveSlowRounds'),fastRounds:msg('presentation.consecutiveFastRounds'),adaptive:msg('presentation.adaptive'),generation:msg('presentation.settingsVersion')});
fieldNames.probeInterface=msg('presentation.probeAdapter');
Object.assign(valueNames, {
  PROBE_INTERFACE_CHANGED:msg('presentation.theOutboundAdapterChangedThisRoundIs'),
  PROBE_INTERFACE_UNAVAILABLE:msg('presentation.probePathUnconfirmedCheckThePhysicalAdapter'),
  PROBE_INTERFACE_AMBIGUOUS:msg('presentation.severalPhysicalAdaptersHaveEqualPriorityChoose'),
  PROBE_INTERFACE_UNVERIFIED:msg('presentation.theProbeCoreCouldNotConfirmThe'),
});
export function quotaRows(regions){return regions.map(n=>({[msg('node_filter.region')]:n.region,[msg('presentation.limit')]:n.limit??msg('presentation.any'),[msg('presentation.used')]:n.current,[msg('presentation.remaining')]:n.limit==null?msg('presentation.any'):Math.max(0,n.limit-n.current),[msg('presentation.overQuota')]:n.limit==null?0:Math.max(0,n.current-n.limit),[msg('presentation.pinned')]:n.fixed,[msg('presentation.roundConstraints')]:n.blocked?msg('presentation.ineligibleForReadmissionThisRound'):msg('presentation.planByQuota')}));}
export function protectionRows(r){const duration={'6h':21600000,'24h':86400000,'1week':604800000}[r.period]??0;return r.active.filter(n=>n.reason).map(n=>({[msg('presentation.node')]:n.name,[msg('presentation.reasonForProtection')]:textValue('reason',n.reason),[msg('presentation.expiryOrReleaseCondition')]:n.reason==='pinned'?msg('presentation.unpinManually'):n.reason==='observation'?time(Math.max(n.observeUntil??0,(n.enteredAt??0)+duration)):n.reason==='recovery'?msg('presentation.validSamplesSinceRecovery30ProtectionEnds', {v0: n.freshSamples??0}):msg('presentation.protectionEndsWhenTheEvidenceThresholdIs')}));}
export function exchangeRows(r,side){return (r.preview[side]??[]).map(n=>{const node=[...r.active,...r.queue].find(v=>v.key===n.key)??n;return {[msg('presentation.node')]:n.name??node.name,[msg('presentation.verifiedExitRegion')]:ordinaryRegion(node),[msg('presentation.exitIp')]:ordinaryExitIP(node),[msg('presentation.quotaRegion')]:regionLabel(r.preview.kind==='vacancy'?node.labeledRegion:node.effectiveRegion),[msg('presentation.assignmentBasis')]:r.preview.kind==='vacancy'?msg('presentation.regionInNodeName'):textValue('regionBasis',node.regionBasis),[msg('presentation.reason')]:textValue('decision',n.decision??(side==='incoming'?'fifo':'global_eviction')),...(n.forecast?{[msg('presentation.waitingFor')]:reportLabel(n.waitingReason)}:{}),...(n.preparation?{[msg('presentation.automaticVerification')]:preparationText(n)}:{}),[msg('presentation.singleHopVerification')]:admissionText(node),[msg('presentation.verifiedAt')]:time(node.lookup?.verifiedAt),...(node.lookup?.error?{[msg('presentation.lastFailure')]:textValue('error',node.lookup.error)}:{}),[msg('presentation.estimatedTime')]:r.preview.kind==='vacancy'?msg('presentation.nextCollectionRound'):r.enabled?msg('presentation.firstEligibleScheduledRoundFrom', {v0: time(r.nextDue)}):msg('presentation.rotationPaused')};});}

Object.assign(valueNames,{"geo_unavailable":msg('presentation.localRegionDatabaseUnavailableOrIpUnknown'),"token_missing":msg('presentation.backendTokenMissingOrCouldNotBe'),"node_unavailable":msg('presentation.nodeNoLongerInThisConfiguration'),"config_unverified":msg('presentation.compiledConfigurationDoesNotMatchTheRunning'),"config_changed":msg('presentation.nodeIdentityOrConfigurationChangedDuringVerification'),"provider_unverified":msg('presentation.localSubscriptionCacheMissingExpiredOrUsing'),"chain_unsupported":msg('presentation.circularOrMissingChainDependencyOrUnresolved'),"protocol_unsupported":msg('presentation.thisProtocolOrExtensionHasYetTo'),"dns_unsupported":msg('presentation.theIsolatedInstanceCannotSafelyReproduceThe'),"tun_interference":msg('presentation.theMainTunIsActiveAnIndependent'),"core_binary":msg('presentation.monitoringCoreMissingOrFailedVerification'),"core_version":msg('presentation.unverifiedMihomoVersion'),"instance_start":msg('presentation.isolatedStartupOrConfigurationValidationFailed'),"instance_timeout":msg('presentation.isolatedInstanceTimedOutDuringStartup'),"route_unverified":msg('presentation.couldNotConfirmThatTheTargetNode'),"proxy_connect":msg('presentation.couldNotConnectToTheTargetProxy'),"tls_failed":msg('presentation.tlsHandshakeOrCertificateValidationFailed'),"request_timeout":msg('presentation.lookupTimedOut'),"http_unauthorized":msg('presentation.credentialsRejectedHttp401403'),"http_rate_limited":msg('presentation.rateLimitExceededHttp429'),"http_error":msg('presentation.theLookupServiceReturnedAnError'),"response_too_large":msg('presentation.lookupResponseExceededTheSizeLimit'),"invalid_response":msg('presentation.invalidResponseFormatIpAddressOrRegion'),"query_failed":msg('presentation.lookupIncomplete'),"interrupted":msg('presentation.theLastVerificationWasInterruptedHistoryWas'),"disabled":msg('presentation.verificationDisabled')});

Object.assign(fieldNames,{before:msg('presentation.before'),after:msg('presentation.after'),regionRules:msg('presentation.regionRules'),enabled:msg('presentation.enable'),period:msg('presentation.rotationInterval'),window:msg('presentation.evaluationWindow'),mode:msg('presentation.quotaMode'),slots:msg('presentation.explorationSlots'),useLookup:msg('presentation.preferValidLookupResults'),pin:msg('presentation.pinSettings'),pinned:msg('presentation.pinnedMonitoring'),rows:msg('presentation.nodeDetails'),note:msg('presentation.details'),action:msg('presentation.action'),earlyRotation:msg('presentation.earlyRotation'),thresholds:msg('presentation.earlyRemovalThreshold'),minimum:msg('presentation.minimumRequirement'),allowance:msg('presentation.remainingSlots'),minFailures:msg('presentation.minimumFailures'),dailyLimit:msg('presentation.dailyLimit'),nextDue:msg('presentation.earliestRotation'),lastRoundAt:msg('presentation.latestScheduledRound'),lastAppliedAt:msg('presentation.lastRotationCompleted'),recoveryAfter:msg('presentation.recoveryEvidenceSince'),overdue:msg('presentation.due'),resetSchedule:msg('presentation.resetRotationSchedule'),inherited:msg('presentation.continueObservation'),freshSamplesRequired:msg('presentation.samplesNeededAfterRecovery'),retained:msg('presentation.retainedMembers')});
Object.assign(valueNames,{healthy:msg('presentation.healthy'),unavailable:msg('presentation.unavailable'),geo_calibration:msg('presentation.adjustUsingVerifiedRegion'),geo_settings:msg('presentation.verificationSettingsChanged'),limit:msg('presentation.limitOnly'),explore:msg('presentation.limitAndExplore'),no_change:msg('presentation.regionUnchanged'),no_result:msg('presentation.noValidVerification'),config_mismatch:msg('presentation.configurationVersionMismatch'),identity_mismatch:msg('presentation.nodeIdentityMismatch'),expired:msg('presentation.verificationExpired'),unverified:msg('presentation.noTrustedVerificationYet'),skip:msg('presentation.skip'),apply:msg('presentation.apply'),'6h':msg('presentation.6Hours'),'24h':msg('presentation.24Hours'),'1week':msg('presentation.1Week'),COLLECTOR_STOPPED:msg('presentation.collectorStopped'),NO_RECENT_COMPLETE_ROUND:msg('presentation.noRecentCompleteScheduledRound'),NO_ELIGIBLE_NODES:msg('presentation.noNodesAvailableToCheck'),COLLECTION_ERRORS:msg('presentation.collectionErrorsDetected')});

Object.assign(valueNames,{restart:msg('presentation.collectorRestarted'),continuity_repair:msg('presentation.observationContinuityRestored'),front_screen_complete:msg('presentation.entryScreeningComplete'),initial_draw:msg('presentation.initialDraw'),config_change:msg('presentation.configurationChanged'),inventory:msg('presentation.nodeInventoryUpdated'),admission_cancelled:msg('presentation.admissionCanceled'),fill:msg('presentation.fillingAVacancy'),source_change:msg('presentation.sourceChanged'),region_settings:msg('presentation.regionRulesChanged'),queue_source_mix:msg('presentation.interleavedCandidateSources')});
Object.assign(valueNames,{candidate_mix:msg('presentation.fairMergeAcrossCandidateSources'),configuration:msg('presentation.monitoringSettingsUpdated')});

Object.assign(valueNames,{verification_pending:msg('presentation.legacyRecordAwaitingVerification')});

Object.assign(valueNames,{fifo_forecast:msg('presentation.tentativeBasedOnFifoOrderAndRegion')});

export function admissionText(n){
 if(n.admissionVerified)return msg('presentation.identityVersionAndValidityPeriodMatch');
 if(n.lookup?.error)return msg('presentation.exitVerificationFailedScheduledRetriesWillContinue');
 return n.admissionChecked?msg('presentation.verificationAttempted'):msg('presentation.noValidVerificationYet');
}

export function preparationText(n){return ({cached:msg('presentation.validCacheReused'),running:msg('presentation.verifying'),scheduled:msg('presentation.manualVerificationQueued'),after_entry:msg('presentation.verifyInTheBackgroundAfterAdmission'),disabled:msg('presentation.verificationDisabled'),paused:msg('presentation.rotationPaused'),retry_wait:msg('presentation.waitingToRetry')}[n.preparation]??'—')+(n.preparationRetryAt?' · '+time(n.preparationRetryAt):'');}

export function preparationProgress(r){
 if(!r.geolocation?.enabled)return msg('presentation.exitVerificationDisabled');
 const rows=r.active??[],verified=rows.filter(n=>n.admissionVerified).length;
 const retry=rows.filter(n=>!n.admissionVerified&&n.lookup?.error).length;
 return msg('presentation.exitChecks')+verified+'/'+rows.length+msg('presentation.validRetriesPending')+retry+msg('presentation.upToOnePerRound');

}
export function chainExchangeRows(preview,axis,side){
 return (preview?.[axis]?.[side]??[]).map(n=>({[msg('presentation.node')]:n.name,[msg('presentation.selectionStatus')]:n.tentative?msg('presentation.tentativeSubjectToReview'):msg('presentation.selectedAtRoundBoundary'),[msg('presentation.reason')]:reportLabel(n.decision),
  [msg('presentation.verificationStatus')]:reportLabel(n.verification),[msg('presentation.verifiedAt')]:time(n.verifiedAt),[msg('presentation.waitingFor')]:reportLabel(n.waitingReason),
  [msg('presentation.estimatedTime')]:msg('presentation.firstEligibleScheduledRoundFrom', {v0: time(n.notBefore)}),...(n.retryAt?{[msg('presentation.earliestRecheck')]:time(n.retryAt)}:{})}));
}
export function chainMemberPlan(preview,axis,key){
 const p=preview?.[axis];if(!p)return null;
 for(const [side,label] of [['incoming',msg('presentation.expectedToJoin')],['outgoing',msg('presentation.expectedToLeave')],['retained',msg('presentation.likelyToStay')],['candidates',msg('presentation.candidatesForSelection')]]){
  const n=p[side].find(n=>n.key===key);if(n)return {...n,planLabel:label+(n.tentative?msg('presentation.tentative'):'')};
 }
 return null;
}

const regionNames=new Intl.DisplayNames([locale],{type:'region'});
const regionName=code=>({HK:msg('presentation.hongKong'),MO:msg('presentation.macao'),TW:msg('presentation.taiwan')})[code]??regionNames.of(code);
export function regionLabel(code){
 if(!code)return '—';if(code==='OTHER')return msg('presentation.unknownOther');
 if(!/^[A-Z]{2}$/.test(code))return '—';
 return `${regionName(code)}${msg('punctuation.open')}${code}）`;
}
export function placeLabel(place){
 const names=[...new Set([place.subdivision,place.city].filter(Boolean))];
 return [regionLabel(place.region),...names].join(' · ');
}
export function ordinaryRegion(n){
 const l=n.lookup??{};return l.region?placeLabel(l)+(n.admissionVerified?'':msg('presentation.historicalNoLongerValid')):l.error?msg('presentation.verificationFailedRegionUnknown'):msg('presentation.pendingVerification');
}
export function ordinaryExitIP(n){return n.lookup?.ip?n.lookup.ip+(n.admissionVerified?'':msg('presentation.historicalNoLongerValid')):'—';}
export function finalRegion(exit){return exit?.current&&exit.region?placeLabel(exit):msg('presentation.pendingVerification');}
export function finalRegionStatus(exit){
 if(!exit?.current)return msg('presentation.waitingForAVerifiedPath');
 return ({verified:msg('presentation.regionVerified'),cached:msg('presentation.validIpRegionCacheReused'),pending:msg('presentation.regionLookupDueNextRound'),failed:msg('presentation.regionLookupFailed'),expired:msg('presentation.regionCacheExpiredUpdatePending'),not_applicable:msg('presentation.directEntryTestFinalExitLookupSkipped'),waiting_path:msg('presentation.waitingForAVerifiedPath')})[exit.regionStatus]??msg('presentation.regionLookupDueNextRound');
}
// Paths must be the current batch's targets, joined to their exact version's exit.
export function validRegionPath(exit){
 return !!exit?.current&&['verified','cached'].includes(exit.regionStatus)&&/^[A-Z]{2}$/.test(exit.region??'');
}
export function backRegionPathState(exit){
 if(!exit)return msg('presentation.pendingVerification');
 if(!exit.current)return exit.verified?msg('presentation.pathExpired'):msg('presentation.pathVerificationFailed');
 if(exit.regionStatus==='failed')return msg('presentation.regionLookupFailed');
 if(exit.regionStatus==='expired')return msg('presentation.regionExpired');
 if(['verified','cached'].includes(exit.regionStatus)&&/^[A-Z]{2}$/.test(exit.region??''))return msg('presentation.valid');
 return msg('presentation.pendingVerification');
}
// Summarize the whole current group, even when filters hide some paths.
// A current IP can disagree before the region lookup has completed.
export function treeExitSummary(exits,display){
 const current=exits.filter(e=>e?.current&&!e.manualExcluded);
 const ips=new Set(current.map(e=>e.ip).filter(Boolean));
 const valid=current.filter(e=>validRegionPath(e));
 const regions=[...new Set(valid.map(e=>e.region))].sort();
 const multiple=regions.length>1;
 let label=multiple?msg('presentation.multipleRegions')+regions.map(regionName).join(' / '):msg('presentation.pendingVerification');
 if(regions.length===1){
  const parts=[regionName(regions[0])];
  for(const key of ['subdivision','city']){
   if(!display.has(key))continue;
   const places=new Set(valid.map(e=>e[key]).filter(Boolean));
   if(places.size===1)parts.push(...places);
  }
  label=[...new Set(parts)].join(' · ');
 }
 if(!multiple&&ips.size>1)label+=msg('presentation.multipleExitIps');
 return {label,warning:multiple||ips.size>1,verified:current.length};
}
export function backRegionSummary(paths){
 const valid=paths.filter(p=>validRegionPath(p.exit));
 const regions=[...new Set(valid.map(p=>p.exit.region))].sort();
 const pending=[...new Set(paths.filter(p=>!validRegionPath(p.exit)).map(p=>backRegionPathState(p.exit)))];
 const places=[...new Set(valid.map(p=>placeLabel(p.exit)))].sort();
 const label=regions.length>1?msg('presentation.multipleRegions')+regions.join(' / '):places.length?places.join(' / '):pending.join(' / ')||msg('presentation.pendingVerification');
 return {label:label+(valid.length&&valid.length<paths.length?msg('presentation.verified', {v0: valid.length, v1: paths.length}):''),verified:valid.length,total:paths.length,regions,pending};
}
Object.assign(fieldNames,{subdivision:msg('presentation.stateProvince'),city:msg('presentation.city'),edition:msg('presentation.regionDatabaseVersion'),localVersion:msg('presentation.localDatabase'),regionLookup:msg('presentation.finalExitLookup'),regionStatus:msg('presentation.regionVerification'),regionQueriedAt:msg('presentation.regionLookupTime'),regionRetryAt:msg('presentation.regionRetryTime'),regionError:msg('presentation.regionLookupError'),regionHistory:msg('presentation.previousRegionNoLongerValid'),regionChecks:msg('presentation.regionsProcessed'),regionQueries:msg('presentation.regionRequests'),regionCacheHits:msg('presentation.regionCacheHits'),regionErrors:msg('presentation.failedRegionLookups'),cacheHit:msg('presentation.cachedRegionUsed'),checkedAt:msg('presentation.pathLinkedAt'),retryAt:msg('presentation.earliestRetry')});
Object.assign(valueNames,{cached:msg('presentation.validCacheReused'),not_applicable:msg('presentation.nA'),waiting_path:msg('presentation.awaitingPathVerification')});
Object.assign(fieldNames,{adjustedRisk:msg('presentation.partnerAdjustedRisk'),adjustedExcluded:msg('presentation.partnerRelatedIncidents'),adjustedPartners:msg('presentation.partnersWithAdjustedSamples'),commonRounds:msg('presentation.sharedAnomalyRoundsAttributedToThisNode'),commonFailures:msg('presentation.sharedFailuresAttributedToThisNode'),sustained:msg('presentation.persistentSharedIssue'),partnerPolicy:msg('presentation.partnerAdjustmentRules'),quorum:msg('presentation.affectedPartnerThreshold'),controlRate:msg('presentation.successThresholdForOtherPaths'),minPeers:msg('presentation.minimumPartners'),minRounds:msg('presentation.minimumRounds'),minRoundShare:msg('presentation.minimumShareOfAnomalousRounds'),minFailureShare:msg('presentation.minimumShareOfSharedFailures'),rotation:msg('presentation.rotationPolicy')});
// Column choices only affect the table. CSV always uses the complete schema.
// Equal weight per concrete path, regardless of its number of samples.
export function medianSpeed(paths){
 const values=paths.map(p=>p.speed).filter(Number.isFinite).sort((a,b)=>a-b);
 const mid=Math.floor(values.length/2);
 return !values.length?null:values.length%2?values[mid]:(values[mid-1]+values[mid])/2;
}
export function exitReputation(row,status,now=Date.now()){
 if(!status?.enabled||row.exclusionActive)return null;
 const e=row.exit,l=row.lookup;
 const ip=e?.current&&!e.manualExcluded&&e.version===row.configVersion?e.ip:
   row.role==='active'&&row.admissionVerified&&l?.verified&&l.configVersion===row.configVersion?l.ip:null;
 if(!ip)return {label:msg('presentation.awaitingExitVerification')};
 if(ip.includes(':'))return {label:msg('presentation.ipv6ScoresUnavailable')};
 const record=status.entries[ip];
 if(!record)return {label:msg('presentation.lookupPending')};
 const fresh=record.at<=now&&now<record.expires;
 return {record,score:fresh?record.score:null,label:fresh?String(record.score):
   record.error==='mismatch'?msg('presentation.exitMismatch'):record.error==='invalid'?msg('presentation.invalidData'):record.error?msg('presentation.lookupFailed'):msg('presentation.expired')};
}

export function defaultColumns(view,scope,mode='weighted'){
 if(view==='ordinary'){
  if(scope==='queue')return ['name','position','admission','source','exitRegion','verification'];
  const rate=mode==='timeout'?'timeoutRate':'failureRate';
  return ['name',scope==='all'?'admission':'currentState',...(mode==='weighted'?['riskScore',rate]:[rate,'riskScore']),'p95','speed','downloadScore','speedCV','rank','exitRegion'];
 }
 if(view==='chain')return ({
  tree:['city','ipRisk'],
  fronts:['name','adjustedRisk','rank','plan','p95','medianSpeed','verifiedPaths','samples'],
  backs:['name','adjustedRisk','rank','plan','exitRegion','p95','medianSpeed','verifiedPaths','samples'],
  combinations:['name','currentState','riskScore','failureRate','p95','speed','downloadScore','speedCV','rank','exitRegion','exitStatus','samples'],
  plan:['name','axis','plan','decision','notBefore'],
  fifo:['name','position','status','plan']
 })[scope];
 if(view==='subscriptions')return ['name','kind','enabled','count','status','lastSuccessAt'];
 if(view==='history'&&scope==='batches')return ['name','phase','ended_at'];
 if(view==='history'&&scope==='events')return ['name','at','reason'];
}

export function tableColumns(keys,view,scope,mode,choices={},legacy){
 const defaults=defaultColumns(view,scope,mode)??keys;
 // Old settings stored the full list of hidden columns. Carry forward only
 // deliberate differences from the previous defaults, per view.
 const oldHidden=view==='ordinary'?(scope==='queue'
  ?['rank','riskScore','failureRate','timeoutRate','samples','coverage','currentState','p95','enteredAt']
  :['position','timeoutRate','verifiedAt','enteredAt','admission','source','currentState'])
  :view==='chain'?['windowStart','windowEnd']:[];
 const visible=key=>{
  if(key==='name')return true;
  if(typeof choices[key]==='boolean')return choices[key];
  if(!choices.reset&&Array.isArray(legacy)&&oldHidden.includes(key)!==legacy.includes(key))return !legacy.includes(key);
  return defaults.includes(key);
 };
 const order=[...new Set([...defaults,...keys])].filter(key=>keys.includes(key)&&visible(key));
 if(keys.includes('ipRisk')&&choices.ipRisk!==false&&!order.includes('ipRisk'))
   order.splice(order.indexOf('riskScore')+1,0,'ipRisk');
 return order;
}

export function chainWindowText(report){
 const r=report.ranking??report.evaluation;
 if(!r)return '';
 const label=({'6h':msg('presentation.6Hours'),'24h':msg('presentation.24Hours'),'1week':msg('presentation.7Days')})[r.window]??msg('presentation.hours', {v0: r.durationMs/3600000});
 return msg('presentation.lastToOnlyContinuousCompatibleRecordsFor', {v0: label, v1: time(r.windowStart), v2: time(r.windowEnd), v3: report.evaluation.durationMs/3600000});
}
export function matrixProgressText(report){
 const b=report.batch,p=report.matrixPlan;
 if(!b)return '';
 if(b.focus||report.settings?.preferences?.enabled)return (report.settings?.preferences?.groups?msg('presentation.independentExploration'):msg('presentation.weightedAllocation'))+b.targets.length+' / '+(report.settings.preferences?.budget??'—')+msg('presentation.pairsRotateByRiskWithinEachExit');
 const current=msg('presentation.nowPairsTarget5', {v0: b.fronts.length, v1: b.backs.length, v2: b.targets.length, v3: p?.fronts??9});
 if(p?.expanding)return msg('presentation.stillNeededEntriesAndExitsSamplingContinues', {v0: current, v1: Math.max(0,(p?.fronts??9)-b.fronts.length), v2: Math.max(0,5-b.backs.length)});
 if(report.capacityPlan?.excess)return msg('presentation.entriesWillLeaveAtTheNextRegular', {v0: current, v1: report.capacityPlan.excess});
 if(p?.effective)return msg('presentation.matrixCompleteRoutineRotationStartsOnceEvery', {v0: current});
 return msg('presentation.exitSelectionCompletesWhenTheSharedMatrix', {v0: current});
}
Object.assign(valueNames,{grow:msg('presentation.fillingTheTargetMatrix'),sample_and_recheck:msg('presentation.samplingPairsAndRecheckingEntries'),expansion_admission:msg('presentation.admitNewEntries'),expansion_complete:msg('presentation.targetMatrixComplete')});
Object.assign(fieldNames,{evidenceMatrix:msg('presentation.selectionMatrix'),combinations:msg('presentation.pairs'),inFront:msg('presentation.newEntries'),currentFronts:msg('presentation.currentEntries'),currentBacks:msg('presentation.currentExits'),currentCombinations:msg('presentation.currentPairs'),expanding:msg('presentation.expandingGradually'),missingFronts:msg('presentation.entryNodesStillNeeded')});

Object.assign(valueNames,{capacity:msg('presentation.poolCapacityChange'),manual_capacity:msg('presentation.manualReduction'),capacity_change:msg('presentation.capacityChangedObservationContinues')});

// Browser-only preferences shared by all Network Monitor pages.
export function initializeAppearance() {
  const key = 'network-monitor-density';
  const root = document.documentElement;
  const normalize = value => value === 'compact' ? 'compact' : 'comfortable';
  let density = 'comfortable';
  try { density = normalize(localStorage.getItem(key)); } catch {}
  root.dataset.density = density;

  function bind() {
    const picker = document.getElementById('ui-density');
    if (!picker) return;
    const menu=document.getElementById('app-menu');
    if(menu){
      document.addEventListener('click',event=>{if(!menu.contains(event.target))menu.open=false;});
      menu.addEventListener('keydown',event=>{
        if(event.key==='Escape'){menu.open=false;menu.querySelector('summary').focus();event.stopPropagation();}
      });
    }
    picker.value = density;
    picker.addEventListener('change', () => {
      density = normalize(picker.value);
      root.dataset.density = density;
      try { localStorage.setItem(key, density); } catch {}
    });
    window.addEventListener('storage', event => {
      if (event.key !== key && event.key !== null) return;
      density = normalize(event.newValue);
      root.dataset.density = density;
      picker.value = density;
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, {once: true});
  else bind();
}

Object.assign(fieldNames,{normal:msg('presentation.routineRotation'),normalPercent:msg('presentation.routineTurnover'),quota:msg('presentation.slotsThisRound'),used:msg('presentation.usedSlots'),remaining:msg('presentation.remainingSlots'),percent:msg('presentation.rotateOut'),quality:msg('presentation.downloadQualityRotation'),downloadScore:msg('node_filter.downloadQualityScore'),score:msg('presentation.score'),p20:'P20 Mbps',downsideCV:msg('node_filter.downsideDeviationCv'),
  cv:msg('presentation.speedCv'),mean:msg('presentation.averageMbps'),tests:msg('presentation.validSpeedTests'),bottomRank:msg('presentation.bottomRank'),formula:msg('presentation.scoringFormula'),capacity:msg('presentation.poolCapacity'),validFailures:msg('presentation.validTestFailures')});
