import {msg,locale} from './i18n.mjs';
import {reportLabel} from './report-labels.mjs';
export function createGeoPicker({$,el,fmt,simpleTable,sourceMatches,lookupCell,control,controlError,renderRotation,refresh,getReport}){
const geoSelection=new Set();let geoProfile=null,geoRows=[],geoFiltered=[],geoPreview=null,geoBusy=false,geoRequest=0,geoLoaded=false;
const calibrationReasons={no_result:msg('geo_picker.noExitEvidenceVerificationPending'),expired:msg('geo_picker.resultExpiredRecheckPending'),config_mismatch:msg('geo_picker.configurationVersionMismatchRecheckPending'),identity_mismatch:msg('geo_picker.sourceOrNodeMismatchOrMissingBinding'),unverified:msg('geo_picker.invalidExitPathOrResultRecheckPending'),no_change:msg('geo_picker.alreadyMatchesTheVerifiedRegion')};
const geoStatusNames={failed_history:msg('geo_picker.failedHistoryRetained'),failed_empty:msg('geo_picker.failedNoHistory'),never:msg('app.neverVerified'),expired:msg('app.historyExpired'),verified:msg('geo_picker.verificationPassed')};
async function renderGeoCampaign(){try{
 const response=await fetch('/api/geolocation/campaign');if(!response.ok)return;
 const c=await response.json();$('geo-campaign').hidden=!c;if(!c)return;
 const rate=s=>`${s.success} / ${s.total}${msg('punctuation.open')}${s.rate===null?'—':(s.rate*100).toFixed(1)+'%'}）`;
 $('geo-campaign-note').textContent=msg('geo_picker.fixedSampleOfNodesWithScheduledSuccesses', {v0: c.overall.total, v1: c.reachable.total, v2: c.maxAttempts, v3: c.executionAllowed?msg('geo_picker.controlledRunInProgress'):msg('geo_picker.pausedOrFinished'), v4: fmt(c.startedAt)});
 simpleTable('geo-campaign-summary',[msg('geo_picker.scopeProtocol'),msg('geo_picker.successWithPathEvidence'),msg('geo_picker.successAmongReachableNodes'),msg('geo_picker.successesThisRun'),msg('geo_picker.successesBeforeStartupOldFailuresPendingUpdate'),msg('geo_picker.queuedRunning'),msg('geo_picker.failureBreakdown')],
   [[msg('geo_picker.overall'),{...c.overall,reachable:c.reachable}],...Object.entries(c.protocols)].map(([name,s])=>[name,rate(s),rate(s.reachable),s.currentSuccess,`${s.oldHistory} / ${s.legacyFailureCount}`,`${s.queued} / ${s.running}`,Object.entries(s.currentFailures).map(([k,v])=>`${k}: ${v}`).join(msg('punctuation.separator'))||msg('workspace.none')]));
 }catch{}}
function clearGeoPreview(){geoRequest++;geoPreview=null;$('geo-impact').hidden=true;}
async function refreshGeoAfterWrite(){
  const response=await fetch('/api/rotation');if(!response.ok)throw new Error('ANALYSIS_UNAVAILABLE');
  renderRotation(await response.json());void refresh();
}
function geoRegion(n){const basis=$('geo-region-basis').value;return basis==='lookup'?n.lookup?.region:basis==='override'?n.lookup?.override:n[basis];}
function geoSelectionChanged(){clearGeoPreview();$('geo-message').textContent=geoSelection.size?msg('geo_picker.nodesSelectedChooseCorrectionOrManualRegion', {v0: geoSelection.size}):msg('geo_picker.searchAndSelectNodesOrSelectAll');renderGeoPicker(getReport());}
function renderGeoPicker(report){
  if(!report)return;
  if(!geoLoaded){geoLoaded=true;$('geo-message').textContent=msg('geo_picker.nodesLoadedSearchAndSelectNodesOr');}
  void renderGeoCampaign();
  if(geoProfile!==report.profile){geoSelection.clear();clearGeoPreview();geoProfile=report.profile;}
  geoRows=[...report.active.map(n=>({...n,role:'monitor'})),...report.queue.map(n=>({...n,role:'candidate'}))];
  const keys=new Set(geoRows.map(n=>n.key));for(const k of geoSelection)if(!keys.has(k)){geoSelection.delete(k);clearGeoPreview();}
  const regions=[...new Set(geoRows.map(geoRegion).filter(Boolean))].sort(),current=$('geo-region').value;
  $('geo-region').replaceChildren(new Option(msg('workspace.allRegions'),'all'),new Option(msg('geo_picker.noRecordsForThisRegion'),'none'),...regions.map(r=>new Option(r,r)));
  $('geo-region').value=['all','none',...regions].includes(current)?current:'all';
  const terms=$('geo-search').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean),role=$('geo-role').value,status=$('geo-filter').value,region=$('geo-region').value;
  geoFiltered=geoRows.filter(n=>{const l=n.lookup??{};return sourceMatches(n)&&terms.every(q=>n.name.toLocaleLowerCase().includes(q))&&(role==='all'||n.role===role)&&
    (status==='all'||status==='never'&&!l.hasHistory||status==='expired'&&l.stale||status==='failed'&&l.error||status==='verified'&&l.verified)&&
    (region==='all'||region==='none'&&!geoRegion(n)||geoRegion(n)===region);});
  const visibleSelected=geoFiltered.filter(n=>geoSelection.has(n.key)).length;
  $('geo-selection').textContent=msg('geo_picker.nodesMatchingSelectedVisibleFilteredOut', {v0: geoRows.length, v1: geoFiltered.length, v2: geoSelection.size, v3: visibleSelected, v4: geoSelection.size-visibleSelected});
  $('geo-select-all').disabled=geoBusy||!geoFiltered.length;
  $('geo-clear-selection').disabled=geoBusy;
  $('geo-override').disabled=geoBusy;
  $('geo-verify').disabled=geoBusy||!report.geolocation.enabled||!geoSelection.size;
  for(const id of ['geo-preview-set','geo-preview-clear','geo-preview-calibrate'])$(id).disabled=geoBusy||!geoSelection.size||Boolean(report.pending);
  $('geo-apply').disabled=geoBusy||!geoPreview||geoPreview.applicable===0||Boolean(report.pending);
  $('geo-verify-pending').disabled=geoBusy||!report.geolocation.enabled||!geoPreview?.pendingKeys?.length;
  simpleTable('geo-nodes',[msg('export.select'),msg('geo_picker.nodeIdentity'),msg('node_filter.region'),msg('geo_picker.verificationTime'),msg('geo_picker.exitLookupFailureReason')],geoFiltered.map(n=>{
    const box=el('input');box.type='checkbox';box.checked=geoSelection.has(n.key);box.disabled=geoBusy;box.setAttribute('aria-label',msg('workspace.select')+n.name);
    box.onchange=()=>{if(box.checked)geoSelection.add(n.key);else geoSelection.delete(n.key);geoSelectionChanged();};
    const name=el('div',n.name);name.append(el('small',`${n.role==='monitor'?msg('geo_picker.monitor'):msg('presentation.candidates')} · ${n.sourceName??msg('workspace.originalConfiguration')} · ${n.key.slice(0,10)}`,'muted'));
    const l=n.lookup??{},status=el('div',(l.queued?msg('geo_picker.queuedVerifying'):'')+(geoStatusNames[l.status]??msg('app.unconfirmed1304')));
    status.append(el('small',msg('geo_picker.attemptCompleted', {v0: fmt(l.lastAttemptAt), v1: fmt(l.finishedAt)}),'muted'));
    if(l.failure)status.append(el('small',`${l.failure.stage} / ${l.failure.operation??'prepare'}${msg('punctuation.colon')}${l.failure.message}${l.failure.detail?' · '+l.failure.detail:''}`,'geo-failure'));
    return [box,name,msg('geo_picker.advertisedQuota', {v0: n.labeledRegion, v1: n.effectiveRegion, v2: l.override?msg('geo_picker.manual')+l.override:n.calibration?msg('geo_picker.exitAdjustment'):''}),status,lookupCell(n,n.role==='candidate')];
  }));
  if(!geoFiltered.length)$('geo-nodes').append(el('p',msg('geo_picker.noNodesMatchTheFilters'),'method'));
}
for(const id of ['geo-search','geo-role','geo-filter','geo-region','geo-region-basis'])$(id).addEventListener(id==='geo-search'?'input':'change',()=>renderGeoPicker(getReport()));
$('geo-select-all').onclick=()=>{for(const n of geoFiltered)geoSelection.add(n.key);geoSelectionChanged();};
$('geo-clear-selection').onclick=()=>{geoSelection.clear();geoSelectionChanged();};
$('geo-override').oninput=clearGeoPreview;
async function verifyGeo(keys){if(!keys.length){$('geo-message').textContent=msg('geo_picker.noPendingNodesSelected');return;}geoBusy=true;renderGeoPicker(getReport());$('geo-message').textContent=msg('geo_picker.submittingNodesToTheVerificationQueue', {v0: keys.length});try{
  const r=await control('/api/geolocation/verify',{keys},'geo-message');clearGeoPreview();await refreshGeoAfterWrite();
  $('geo-message').textContent=msg('geo_picker.newAlreadyQueuedThrottledFor60S', {v0: r.added, v1: r.duplicate, v2: r.throttled, v3: r.queued});
}catch(e){controlError('geo-message',e);}finally{geoBusy=false;renderGeoPicker(getReport());}}
$('geo-verify').onclick=()=>verifyGeo([...geoSelection]);
$('geo-verify-pending').onclick=()=>verifyGeo(geoPreview?.pendingKeys??[]);
async function previewGeo(region,calibration=false){clearGeoPreview();if(!geoSelection.size){$('geo-message').textContent=msg('geo_picker.findAndSelectNodesFirst');return;}
 const request=geoRequest;geoBusy=true;renderGeoPicker(getReport());$('geo-message').textContent=msg('geo_picker.previewingNodes', {v0: geoSelection.size});try{
  const input={keys:[...geoSelection],...(calibration?{}:{region})};const response=await fetch(calibration?'/api/geolocation/calibration/preview':'/api/geolocation/preview',{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});
  const result=await response.json();if(!response.ok)throw new Error(result.error);if(request!==geoRequest)return;
  geoPreview={input:{...input,token:result.token},calibration,pendingKeys:result.pendingKeys??[],applicable:calibration?result.applied:result.rows.length};
  $('geo-impact-note').textContent=msg('geo_picker.nodes', {v0: calibration?msg('app.applyVerifiedExitRegionsInBulk'):region===null?msg('geo_picker.clearOverrideCorrection'):msg('geo_picker.assignAllTo')+region, v1: result.rows.length, v2: reportLabel(result.note)});
  simpleTable('geo-impact-regions',[msg('presentation.quotaRegion500'),msg('geo_picker.monitoredNowAfter'),msg('geo_picker.limitImpact')],result.regions.map(r=>[r.region,`${r.before} → ${r.after}`,`${r.limit??msg('presentation.any')}${r.overLimit?msg('app.overQuotaUntilAnEligibleRound'):''}`]));
  simpleTable('geo-impact-nodes',[msg('geo_picker.nodeSource'),msg('geo_picker.identityConfigurationVersion'),calibration?msg('geo_picker.currentVerifiedRegion'):msg('geo_picker.currentTargetRegion'),msg('geo_picker.result')],result.rows.map(r=>[`${r.name} · ${r.sourceName??msg('workspace.originalConfiguration')}`,`${r.role==='monitor'?msg('geo_picker.monitor'):msg('presentation.candidates')} · ${r.key} · ${r.configVersion??'—'}`,`${r.before} → ${calibration?r.verifiedRegion??msg('geo_picker.noResult'):r.after}`,calibration?(r.reason?msg('geo_picker.skipped')+calibrationReasons[r.reason]:msg('geo_picker.pending')+r.calibration.source):msg('presentation.pending')]));
  $('geo-verify-pending').hidden=!result.pendingKeys?.length;
  $('geo-impact').hidden=false;$('geo-message').textContent=msg('geo_picker.previewReadyEligibleUnsaved', {v0: geoPreview.applicable, v1: calibration?msg('geo_picker.skippedPendingVerification', {v0: result.skipped, v1: result.pendingKeys.length}):'', v2: !getReport().geolocation.enabled&&result.pendingKeys?.length?msg('geo_picker.enableVerificationBeforeSubmittingPendingNodes'):msg('geo_picker.reviewEachNodeBeforeApplying')});
}catch(e){controlError('geo-message',e);}finally{geoBusy=false;renderGeoPicker(getReport());}}
$('geo-preview-calibrate').onclick=()=>previewGeo(undefined,true);
$('geo-preview-set').onclick=()=>previewGeo($('geo-override').value.trim().toUpperCase());
$('geo-preview-clear').onclick=()=>previewGeo(null);
$('geo-apply').onclick=async()=>{if(!geoPreview)return;const preview=geoPreview;let saved=false;geoBusy=true;renderGeoPicker(getReport());$('geo-message').textContent=msg('geo_picker.checkingVersionsAndApplyingBatch');try{
  const result=await control(preview.calibration?'/api/geolocation/calibration/apply':'/api/geolocation/settings',preview.calibration?preview.input:{overrides:preview.input},'geo-message');saved=true;clearGeoPreview();await refreshGeoAfterWrite();
  $('geo-message').textContent=preview.calibration?msg('geo_picker.appliedSkippedUnselectedNodesKeptTheirAssignments', {v0: result.applied, v1: result.skipped}):msg('geo_picker.manualRegionAssignmentComplete');
}catch(e){if(saved){$('geo-message').textContent=msg('geo_picker.regionChangesSavedSelectAnalyzeNowTo');}else if(e.message==='GEO_PREVIEW_CHANGED'){$('geo-message').textContent=msg('geo_picker.nodesRegionsOrMembershipChangedPreviewAgain');clearGeoPreview();}else controlError('geo-message',e);}
finally{geoBusy=false;renderGeoPicker(getReport());}};
return renderGeoPicker;
}
