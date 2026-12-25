import {reportLabel,importName,profileTitle} from './report-labels.mjs';
import {msg,locale} from './i18n.mjs';
import {selectionEditor} from './selection-editor.mjs';
import {newSelection} from './selection-tree.mjs';
import {emptyFilter} from './node-filter.mjs';
import {setupTools} from './export-tools.mjs';
export {start,publish,leave,showResult};
const $=id=>document.getElementById(id),E=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
const fields=['allowNewAdmissions','independent','diverse','confirmChanges','perBackLimit','routingMode','scope','window','frontLimit','backLimit','pairLimit','verifiedOnly','templateId','regionFallback','allowExternal'],labels={rules:msg('export.routingRulesRuleSetsAndServiceGroups'),dns:'DNS',hosts:'hosts',sniffer:msg('export.sniffing'),ipv6:'IPv6',geo:'GEO',connections:msg('export.compatibilitySettings')};
let draft,members=[],previewData,timer,queue=Promise.resolve(),revision=0,dirty=false,generating=false,previewing=false;
const errors={
 EXPORT_FORMAT_LOCKED:msg('export.alreadyPublishedCreateASeparateSubscriptionTo'),
 EXPORT_RULESET_EMPTY:msg('export.ruleSetPayloadMissingOrEmptyCompleteness'),
 EXPORT_RULESET_UNSUPPORTED:msg('export.unsupportedRulesSuchAsUrlRegexesProcess'),
 EXPORT_CONFIRM_REQUIRED:msg('export.previewAgainAndAcknowledgeCurrentWarnings'),
 EXPORT_INVALID_FORMAT:msg('export.clientDoesNotSupportThisFormatVersion'),
 EXPORT_TEMPLATE_DOWNLOAD:msg('export.templateOrExternalRuleDownloadOrValidation'),
 EXPORT_PROFILE_INVALID:msg('export.enterANameOf160Characters'),
 EXPORT_PROFILE_DUPLICATE:msg('export.thisTargetAlreadyHasASubscriptionWith'),
 EXPORT_PROFILE_MISSING:msg('export.subscriptionMissingOrTemporarilyUnavailableReturnTo'),
 EXPORT_PUBLICATION_FAILED:msg('export.couldNotSavePublicationTheLastSuccessful'),
 EXPORT_GEO_DATA_MISSING:msg('export.requiredGeoDataMissingNoAutomaticDownload'),
 EXPORT_PREVIEW_BLOCKED:msg('export.checkFiltersDesignatedExitsAndRiskAcknowledgments'),
 EXPORT_PREVIEW_CHANGED:msg('export.subscriptionNodesOrTemplateChangedRefreshAnd'),
 EXPORT_KERNEL_INCOMPATIBLE:msg('export.coreValidationFailedCheckTheTargetCore'),
 EXPORT_FREEZE_BLOCKED:msg('export.scopeIssuesPreventFreezingMembershipCheckThe'),
 EXPORT_TEMPLATE_NOT_COMPLETE:msg('export.chooseACompleteSubscriptionContainingRulesAnd'),
 EXPORT_EVIDENCE_UNAVAILABLE:msg('export.monitoringDataUnavailablePreviewAgainLater'),
 EXPORT_NO_PREVIOUS:msg('export.noRollbackVersionAvailableRefreshStatus'),
 EXPORT_INVALID_RECORD:msg('export.couldNotVerifyHistoryRollbackCanceledCheck'),
 REPORT_WORKER_UNAVAILABLE:msg('export.previewUnavailableRetry'),
 SUBSCRIPTION_SERVICE_UNAVAILABLE:msg('export.cannotReachTheSubscriptionServiceTryAgain'),
 SUBSCRIPTION_OPERATION_FAILED:msg('export.actionFailedCheckSettingsRefreshStatusAnd'),
 ANALYSIS_UNAVAILABLE:msg('export.serviceUnavailableOrTimedOutPreviewAgain'),
 EXPORT_INVALID_SETTINGS:msg('export.checkSettingsUseAnHttpOrHttps'),
 EXPORT_REQUEST_TIMEOUT:msg('export.requestTimedOutRefreshStatusToCheck'),
 EXPORT_SOURCE_UNAVAILABLE:msg('export.sourceUnavailableCheckUpdatesUnderSubscriptions'),
 EXPORT_TARGET_UNAVAILABLE:msg('export.couldNotRestoreThisTargetCheckPublication'),
 EXPORT_TEMPLATES_UNAVAILABLE:msg('export.sharedTemplateLibraryUnavailableCheckEncryptedExport'),
 EXPORT_EXIT_CHANGED:msg('export.verifiedExitIpChangedAutomaticReplacementBlocked'),
 EXPORT_NOT_GENERATED:msg('export.generateAndPublishThisTargetManuallyOnce'),
 PROBE_BINARY_INVALID:msg('export.probeCoreMissingOrVerificationFailedCheck'),
 PROBE_KERNEL_INVALID:msg('export.selectASupportedProbeCore'),
 PROBE_CHOICE_UNAVAILABLE:msg('export.couldNotReadProbeSettingsCheckFile')
};
// A target owns this document and its queued saves for its entire lifetime.
const params=new URLSearchParams(location.search);
const target=params.get('target')??'mihomo';
let capability,registry,tools,editVersion;
const extended=!['mihomo','concord'].includes(target);
const ordinary=new URLSearchParams(location.search).get('kind')==='ordinary';
const profileParams=new URLSearchParams(location.search).getAll('profile');
let profileId=profileParams[0]??'';
const creating=params.has('new');
let pending=creating,initial,showingResult=false;
let profileName='';
const editorURL=()=>'/chain-export?target='+target+'&kind='+(ordinary?'ordinary':'chain')+(profileId?'&profile='+profileId:'')+'&edit=1';
let ordinaryUI;
const concord=target==='concord';let clientName=concord?'FlClash':'Clash Verge';
const kernelName=k=>({concord:'Concord',mihomo:'Mihomo'})[k]??msg('workspace.unknown');
const time=at=>at?new Date(at).toLocaleString(locale,{hour12:false}):'—';
const defaultFile=ordinary?'network-monitor-ordinary-'+target+'.yaml':concord?'network-monitor-concord.yaml':'network-monitor-chain.yaml';
let filename=profileId&&/^[0-9a-f]{24}$/.test(profileId)?defaultFile.replace('.yaml','-'+profileId+'.yaml'):defaultFile;
const restartHint=msg('export.updateAndRestartTheWebAndSubscription');
let supported=false,initialized=false;
// Old servers ignore a target in the body. Never POST a Concord operation
// to the single-client endpoint, including on pagehide after a downgrade.
const routeURL=route=>'/api/subscriptions/'+(ordinary&&route!=='probe-kernel'?'ordinary/':'')+(concord?'concord/':'')+
 (profileId&&route!=='probe-kernel'?'profiles/'+profileId+'/':'')+route+(extended&&route!=='probe-kernel'?'?target='+encodeURIComponent(target):'');
function postOptions(value){
 return {method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(supported?{...value,target}:value)};
}
async function api(route,value){
 if(route!=='export-state'&&(!initialized||concord&&!supported))throw Error(restartHint);
 if(pending&&route==='export-draft'){
  // Never write a new recipe to an existing default profile.
  const created=await (await api('export-profiles',{action:'create'})).json();
  if(!/^[0-9a-f]{24}$/.test(created.id)||!created.editVersion)throw Error(restartHint);
  profileId=created.id;editVersion=created.editVersion;pending=false;
  history.replaceState(null,'',editorURL());
 }
 if(pending&&route==='export-preview')value={...value,recommended:true};
 else if(route==='export-preview')value={...value,editVersion};
 const guarded=['export-draft','export-automation','export-rollback'].includes(route);
 const r=await fetch(routeURL(route),value===undefined?{}:postOptions(guarded?{...value,editVersion}:value));
 if(!r.ok){
  if(extended&&r.status===400&&route==='export-state')throw Error(msg('export.unknownTargetOrUnsupportedChainUseA'));
  if((ordinary||concord)&&r.status===404&&route==='export-state')throw Error(restartHint);
  let code;try{code=(await r.json()).error;}catch{}
  throw Object.assign(Error(errors[code]??msg('export.actionIncompletePreviewAgainAndRetryAfter')),{code});
 }
 if(guarded){
  const state=await r.json();
  editVersion=state.editVersion;
  return {json:async()=>state};
 }
 return r;
}
async function loadState(){
 if(params.getAll('target').length>1||!target||params.getAll('kind').length>1||params.has('kind')&&!['ordinary','chain'].includes(params.get('kind')))throw Error(msg('export.invalidExportTarget'));
 if(profileParams.length&&(profileParams.length!==1||!/^[0-9a-f]{24}$/.test(profileId)))throw Error(errors.EXPORT_PROFILE_MISSING);
 const state=await (await api('export-state')).json();
 if(pending){
  if(!state.recommended||!state.recommendedSchedule)throw Error(restartHint);
  Object.assign(state,{settings:state.recommended,lastAt:null,previousAt:null,hasDraft:false,lastSettings:null,automation:state.recommendedSchedule});
 }
 if((state.profileId??'')!==profileId)throw Error(restartHint);
 if(!!state.ordinary!==ordinary)throw Error(restartHint);
 if(state.target!==target&&(extended||concord||supported||state.target!=null))throw Error(restartHint);
 return state;
}
const fail=e=>{
 $('error').textContent=e.message;
 $('actionError').textContent=e.message;
 $('error').scrollIntoView?.({block:'nearest'});
};
function invalidate(){
 // Keep per-exit +/- controls available for multiple changes in one edit.
 if(!$('previewBody').contains?.(document.activeElement))$('previewBody').hidden=true;
 $('pinStatus').textContent='';
 $('actionStatus').textContent=msg('export.settingsChangedPublicationWillRecheckThem');
 document.dispatchEvent?.(new Event('nm-unsaved'));
 $('actionError').textContent='';dirty=true;revision++;
 previewData=null;$('status').textContent='';
}
const policyTypes={
 select:[msg('export.manualSelection'),msg('export.chooseTheEntryPathForEachGroup')],
 fallback:[msg('export.fallbackAutomaticFailover'),msg('export.tryAvailablePathsInPreviewOrderIf')],
 'url-test':[msg('export.urlTestLowestLatency'),msg('export.selectByLiveLatencyToleranceReducesSwitching')],
 'load-balance':[msg('export.loadBalanceDistributeConnections'),msg('export.distributeConnectionsAcrossAvailableEntriesUsingThe')],
 smart:[msg('export.smartAdaptiveRouting'),msg('export.concordBalancesLivePerformanceWithLongTerm')]
};
const policyKeys=['type','url','interval','timeout','tolerance','strategy','minWeight','maxWeight','weightStep'];
function addPolicyOptions(el){
 for(const [type,[label]] of Object.entries(policyTypes))if(capability?capability.policies.includes(type):type!=='smart'||concord)el.add(new Option(label,type));
}
const modes={'per-back':'chooseGrouped',free:'chooseFree','fixed-paths':'choosePairs'};
let snapshot=null,treeUI,inventoryTimer;
const expanded=new Set();
function modeControls(){
 if(ordinary){
  for(const id of ['legacyRecipe','legacyRoute','scopeField','legacyLimits','legacyHelp','verifiedField','pins','snapshotRules',
   'legacyOverrides','groupScopeField','groupDefault','freeFrontField','freeBackField','manualTools'])$(id).hidden=true;
  for(const id of ['modePicker','guide','ordinaryLimitField','ordinarySortField','ordinarySearchField','ordinaryOptions'])$(id).hidden=false;
  $('limitTitle').textContent=msg('export.restoreSettings');
  $('regionFallback').querySelector('option').textContent=msg('export.nodeSelectionGroup');
  ordinaryUI.controls();
  for(const id of ['globalGroup','regionGroups'])$(id).closest('label').hidden=!!(capability?.nodes||capability?.single);
  return;
 }
 const available=supported&&typeof draft.guided==='boolean';
 const guided=available&&draft.guided,mode=$('routingMode').value;
 const grouped=guided&&mode==='per-back',free=guided&&mode==='free',pairs=guided&&mode==='fixed-paths';
 $('modePicker').hidden=!available||!!capability?.single;
 $('chooseFree').disabled=$('choosePairs').disabled=(draft.scene==='fixed'||draft.exitMode==='fixed');
 $('chooseFree').hidden=!!capability?.experimental&&!['mihomo','stash','sing-box'].includes(capability.validator);
 for(const [key,id] of Object.entries(modes))$(id).setAttribute('aria-pressed',String((!treeUI||!draft.tree)&&guided&&key===mode));
 $('legacyRecipe').hidden=!available||guided;
 $('legacyRecipe').textContent=msg('export.usingPreviousConfiguration')+({'per-back':msg('workspace.groupByExit'),free:msg('export.freePairing'),'fixed-paths':msg('export.fixedPairs')})[mode]+msg('export.selectAModeAboveToSimplifyThe');
 $('guide').hidden=!guided;
 $('legacyRoute').hidden=available;
 $('scopeField').hidden=guided&&!free;
 $('legacyLimits').hidden=$('legacyHelp').hidden=$('pinHelp').hidden=guided;
 $('legacyPreference').hidden=$('legacyGroupSize').hidden=$('legacyOverrides').hidden=guided;
 $('preferenceTitle').hidden=$('legacyGroupHelp').hidden=guided;
 $('limitTitle').textContent=guided?msg('export.verificationAndRecovery'):msg('export.previousFiltersAndLimits');
 $('pinFrontCard').hidden=$('pinBackCard').hidden=$('memberPicker').hidden=pairs;
 $('pickerTitle').textContent=pairs?msg('export.chooseEntriesAndExits'):msg('export.pinEntriesExitsOrSpecificPairs');
 $('manualTools').hidden=!pairs;
 $('groupScopeField').hidden=!grouped||(draft.scene==='fixed'||draft.exitMode==='fixed');
 $('groupDefault').hidden=!grouped||!!capability?.single;
 $('groupWindow').hidden=pairs;
 $('freeFrontField').hidden=$('freeBackField').hidden=!free;
 $('exitEditor').hidden=free;
 $('groupScope').value=draft.groupScope??'all';
 for(const [id,field] of Object.entries({freeFront:'frontLimit',freeBack:'backLimit',groupSize:'perBackLimit',rankWindow:'window'}))$(id).value=$(field).value;
}
function chooseMode(mode){
 if(!draft.tree&&draft.guided&&draft.routingMode===mode)return;
 const s=collect();
 s.tree=null;
 // Explicit combinations are never converted into a list of interchangeable fronts.
 if(mode==='fixed-paths'){
  if(!s.fixedPairs.length)s.fixedPairs=[...s.pinPairs];
  if(!s.fixedPairs.length&&!s.guided&&s.routingMode==='fixed-paths')s.fixedPairs=snapshot?.selected.map(n=>n.id)??[];
 }
 if(mode==='free'&&s.routingMode!=='free')s.scope='pool-first';
 s.guided=true;s.routingMode=mode;s.independent=mode==='per-back';
 s.mode=mode==='fixed-paths'?'fixed':'follow';
 if(s.independent)s.scope='pool';
 const secret=$('secret').value;if(secret)delete s.local.secret;
 fill(s);$('secret').value=secret;renderMembers();changed();
}
function toggleMember(list,id,include){
 draft[list]=draft[list].filter(k=>k!==id);
 if(include)draft[list].push(id);
}
function pathAction(path,action){
 if(action==='include'||action==='remove'){
  toggleMember('fixedPairs',path.id,action==='include');
  if(action==='include')toggleMember('excludePairs',path.id,false);
 }else{
  toggleMember('pinPairs',path.id,action==='pin');
  toggleMember('excludePairs',path.id,action==='exclude');
 }
 changed();renderOverrides();
}
function renderEditor(p,updated=false){
 if(treeUI?.render(p))return;
 if(!$('rankDetails').open)return;
 if(ordinary)return ordinaryUI.render(p,updated);
 const s=draft;
 if(!s.guided||!supported)return;
 const grouped=s.routingMode==='per-back',free=s.routingMode==='free';
 const editor=$('exitEditor'),hint=$('recipeHint'),count=$('recipeCount');
 const names=new Map(members.map(n=>[n.key,n.name]));
 const totals=p?.counts;
 count.textContent=updated&&totals?msg('export.estimatedExport')+totals.backs+msg('export.exits2271')+totals.fronts+msg('export.entries2270')+totals.pairs+msg('workspace.pairs'):msg('export.previewNeeded');
 if(free){
  const n=Number($('frontLimit').value)*Number($('backLimit').value);
  if(!updated)count.textContent=msg('export.upTo')+n+msg('workspace.pairs');
  hint.textContent=n>1000?msg('export.limitOf1000PairsReduceEntries'):msg('export.entriesExitsPairsOnlyFullyInterchangeableSets');
  return;
 }
 if(!p){editor.textContent=msg('export.loadingChainData');return;}
 const paths=p.monitoredPaths??[],pins=new Set(p.monitorPins??[]);
 const selected=new Set(p.selected.map(n=>n.id));
 const stats=new Map((p.monitoredBacks??[]).map(n=>[n.key,n]));
 const locked=s.scene==='fixed'||s.exitMode==='fixed';
 const chosen=new Set(locked?[s.fixedBack]:s.groupScope==='custom'?s.selectedBacks:s.groupScope==='pinned'?pins:stats.keys());
 const hard=new Set([...s.pinBacks,...s.pinPairs.map(id=>id.split('::')[1])]);
 const included=k=>!s.excludeBacks.includes(k)&&(chosen.has(k)||!locked&&hard.has(k));
 const fixed=new Set(s.fixedPairs);
 const keys=new Set([...stats.keys(),...pins,...(grouped?[...hard,...(s.groupScope==='custom'?s.selectedBacks:[])]:s.fixedPairs.map(id=>id.split('::')[1]))]);
 const rows=[...paths];
 if(!grouped)for(const id of fixed)if(!rows.some(n=>n.id===id)){
  const [frontKey,backKey]=id.split('::');rows.push({frontKey,backKey,id,unmonitored:true});
 }
 hint.textContent=grouped?({all:msg('export.selectEntriesForEachMonitoredExitAt'),pinned:msg('export.usesPinnedExitsAndGroupsWithPinned'),custom:msg('export.optimizeOnlyCheckedExits')}[s.groupScope]+
  msg('export.onlyMonitoredPairsWithRankedResultsQualify')+(p.monitoredPaths?.some(n=>n.awaitingRotation)&&!$('allowNewAdmissions').checked?msg('export.pairsAwaitingRotationAreSkipped'):'')+(s.groupScope!=='custom'?msg('export.changingSelectionsSwitchesToCustomMode'):'')+(hard.size?msg('export.manualPinsAreRetainedSeparatelyUnpinThem'):'')):msg('export.expandExitsToChoosePairsMembershipStays');
 if(locked)hint.textContent=capability?.single?msg('export.eachRoundSelectsOneRankedPathFailed'):msg('export.chooseAnExitAboveEntriesAreRanked');
 if(!grouped&&!updated)count.textContent=msg('export.specified2254')+fixed.size+msg('workspace.pairs');
 editor.replaceChildren();
 if(!keys.size){editor.append(E('p',msg('export.noMonitoredPairsAddExitsUnderChain')));return;}
 const header=E('div');header.className='recipe-row recipe-head';
 for(const name of (grouped?[msg('export.export2252'),msg('workspace.exitNode'),msg('export.activeEligible'),msg('export.exportLimit'),msg('export.rankBy'),msg('export.switchingPolicy'),msg('export.selected2081')]:[msg('workspace.exitNode'),msg('export.active'),msg('export.specified')]))header.append(E('span',name));
 if(!grouped)header.className+=' exact';
 editor.append(header);
 for(const [index,key] of [...keys].entries()){
  const name=names.get(key)??msg('export.missingExit'),info=stats.get(key),group=rows.filter(n=>n.backKey===key);
  const line=E('div');line.className='recipe-row'+(grouped?'':' exact');
  const body=E('div');body.className='recipe-paths';body.hidden=!expanded.has(key);
  const title=button(name,()=>{
   body.hidden=!body.hidden;
   if(body.hidden)expanded.delete(key);else expanded.add(key);
   title.setAttribute('aria-expanded',String(!body.hidden));
   if(!body.hidden){
    renderEditor(p,updated);
    $('exitEditor').querySelectorAll?.('.recipe-name')[index]?.focus({preventScroll:true});
   }
  });
  title.className='recipe-name';title.title=name;title.setAttribute('aria-expanded',String(!body.hidden));
  if(grouped){
   const check=E('input');check.type='checkbox';check.checked=included(key);check.disabled=locked||hard.has(key);
   check.setAttribute('aria-label',msg('export.export')+name);
   if(check.disabled)check.title=locked?msg('export.chooseAnExitAbove'):msg('export.unpinUnderManualPinsAndExclusionsFirst');
   check.onchange=()=>{
    if(s.groupScope!=='custom'){
     s.selectedBacks=[...keys].filter(k=>included(k)&&!hard.has(k));
     $('groupScope').value=s.groupScope='custom';
    }
    toggleMember('selectedBacks',key,check.checked);
    if(check.checked)toggleMember('excludeBacks',key,false);
    changed();renderOverrides();
   };
   const rule=s.pathRules[key],limit=rule?.limit??Number($('perBackLimit').value);
   const step=E('div');step.className='recipe-step';
   const adjust=delta=>{
    const n=limit+delta;if(n<1||n>100)return;
    s.pathRules[key]={by:rule?.by??'risk',limit:n};changed();
   };
   for(const delta of [-1,1]){
    const btn=button(delta<0?'−':'＋',()=>adjust(delta));
    btn.setAttribute('aria-label',name+(delta<0?msg('export.decrease'):msg('export.increase'))+msg('export.exportSlots'));
    btn.disabled=!!capability?.single||!check.checked||(delta<0?limit<=1:limit>=100);
    if(delta===1)step.append(E('strong',limit));
    step.append(btn);
   }
   const by=E('select');by.add(new Option(msg('export.stabilityFirst'),'risk'));by.add(new Option(msg('export.lowLatencyFirst'),'latency'));
   by.value=rule?.by??'risk';by.setAttribute('aria-label',name+msg('export.ranking'));
   by.onchange=()=>{s.pathRules[key]={...rule,by:by.value};changed();};
   const policy=E('select');policy.add(new Option(msg('export.useDefault'),''));addPolicyOptions(policy);
   policy.setAttribute('aria-label',name+msg('export.switchingPolicy2239'));policy.value=s.policy.overrides[key]??'';
   policy.onchange=()=>{
    if(policy.value)s.policy.overrides[key]=policy.value;else delete s.policy.overrides[key];
    showPolicy();changed();
   };
   by.disabled=policy.disabled=!check.checked;
   line.append(check,title,E('span',(info?.count??0)+' / '+group.filter(n=>(n.qualified??n.eligible)&&(!n.awaitingRotation||$('allowNewAdmissions').checked)).length),step,by,policy,E('b',updated?group.filter(n=>selected.has(n.id)).length:'—'));
   if(rule)body.append(button(msg('export.resetLimitsAndRanking'),()=>{delete s.pathRules[key];changed();}));
  }else line.append(title,E('span',info?.count??0),E('b',group.filter(n=>fixed.has(n.id)).length));
  if(!expanded.has(key)){
   editor.append(line,body);
   continue;
  }
  if(!group.length)body.append(E('p',msg('export.noActivePaths')));
  else table(body,[msg('workspace.entryNode'),msg('presentation.status'),msg('node_filter.riskScore'),'P95',msg('node_filter.failureRate'),msg('presentation.action590')],group.sort((a,b)=>Number(selected.has(b.id))-Number(selected.has(a.id))).map(n=>{
   const waiting=n.awaitingRotation&&grouped&&!$('allowNewAdmissions').checked;
   const state=updated&&selected.has(n.id)?(n.awaitingRotation?msg('export.selectedNewAdmission'):msg('export.selected2081')):n.unmonitored?msg('export.outsidePool'):waiting?msg('export.awaitingRotation'):!(n.qualified??n.eligible)?msg('node_filter.underObservation'):msg('export.qualified');
   const actions=E('div');actions.className='recipe-actions';
   if(grouped){
    const pinned=s.pinPairs.includes(n.id),excluded=s.excludePairs.includes(n.id);
    const pin=button(pinned?msg('app.unpin1235'):msg('presentation.pinned'),()=>pathAction(n,pinned?'auto':'pin'));
    pin.disabled=!pinned&&(!included(key)||!(n.qualified??n.eligible));
    actions.append(pin,button(excluded?msg('export.undoExclusion'):msg('export.exclude'),()=>pathAction(n,excluded?'auto':'exclude')));
   }else{
    const use=E('input');use.type='checkbox';use.checked=fixed.has(n.id);
    use.setAttribute('aria-label',msg('export.specify')+names.get(n.frontKey)+' → '+name);
    use.onchange=()=>pathAction(n,use.checked?'include':'remove');actions.append(use);
   }
   return [names.get(n.frontKey)??msg('export.missingEntry'),state,n.riskScore?.toFixed(2),n.p95==null?'—':n.p95+' ms',n.failureRate==null?'—':(n.failureRate*100).toFixed(1)+'%',actions];
  }));
  editor.append(line,body);
 }
}

function showPolicy(){
 const mode=$('routingMode').value, policy=draft.policy;
 $('admissionOptions').hidden=typeof draft.allowNewAdmissions!=='boolean'||draft.mode==='fixed'||!ordinary&&mode!=='per-back';
 $('admissionHint').textContent=(ordinary?msg('export.byDefaultOnlyNodesMonitoredSinceBefore'):msg('export.eachExitRanksIndependentlyByDefaultOnly'))+msg('export.originalScoringAppliesUntilTheFirstRotation');
 $('routingNote').textContent={
  'fixed-paths':msg('export.eachEntryExitPairKeepsItsPreviewed'),
  'free':msg('export.chooseAnEntryThenAnExitSwitching'),
  'per-back':msg('export.eachExitHasAGroupThatSwitches')
 }[mode];
 if(ordinary)$('routingNote').textContent=capability?.nodes?msg('export.filterByMonitoringResultsTheClientHandles'):msg('export.theSelectorAlwaysListsAllSelectedNodes');
 $('policyPanel').hidden=ordinary?!draft.globalGroup&&!draft.regionGroups:mode!=='per-back'||!policy;
 $('policyPanel').hidden=capability?.nodes||$('policyPanel').hidden;
 $('policyChoice').hidden=$('policyPanel').hidden||!!capability?.single;
 $('preferenceControls').hidden=ordinary||typeof draft.independent!=='boolean';
 $('preferenceNotice').hidden=ordinary||!$('preferenceControls').hidden;
 $('pathOptions').hidden=!$('independent').checked;
 if($('policyPanel').hidden)return;
 const type=$('policy-type').value,types=[type,...Object.values(policy.overrides)];
 $('policyHint').textContent=ordinary?policyTypes[type][1].replaceAll(msg('export.entryPath'),msg('presentation.node')).replaceAll(msg('presentation.entry'),msg('presentation.node')).replaceAll(msg('export.path'),msg('presentation.node')):policyTypes[type][1];
 $('overrideTitle').textContent=msg('export.exitPolicyAndEntrySelectionOverrides')+(types.length-1)+msg('export.items');
 const visible={checks:types.some(t=>t!=='select'),tolerance:types.some(t=>t==='url-test'||t==='smart'),balance:types.includes('load-balance')};
 for(const el of document.querySelectorAll('[data-policy]'))el.hidden=!visible[el.dataset.policy];
}
function renderPolicyOverrides(){
 const root=$('policyOverrides');root.replaceChildren();
 if(ordinary||!draft.policy||draft.guided||!$('legacyOverrides').open)return;
 const overrides=draft.policy.overrides;
 const backs=new Map(members.filter(n=>n.kind==='back').map(n=>[n.key,n]));
 for(const key of Object.keys(overrides))if(!backs.has(key))backs.set(key,{name:msg('export.missingExit'),source:'—',status:msg('export.invalid')});
 if(!backs.size){root.textContent=msg('export.noExitsUpdateExitSourcesUnderSubscriptions');return;}
 const individual=$('independent').checked;
 table(root,[msg('presentation.exit'),msg('node_filter.source'),msg('presentation.status'),msg('export.policyInUse'),...(individual?[msg('presentation.limit'),msg('export.rankBy')]:[])],[...backs].map(([key,n])=>{
  const el=E('select');el.add(new Option(msg('export.useDefaultPolicy'),''));addPolicyOptions(el);
  el.setAttribute('aria-label',n.name+msg('export.policy2214'));
  el.value=overrides[key]??'';
  el.onchange=()=>{
   if(el.value)overrides[key]=el.value;else delete overrides[key];
   showPolicy();changed();
  };
  if(!individual)return [n.name,n.source,reportLabel(n.status),el];
  const limit=E('input'),by=E('select'),rule=draft.pathRules?.[key];
  limit.type='number';limit.min=1;limit.max=100;limit.placeholder=msg('export.default');limit.value=rule?.limit??'';
  limit.setAttribute('aria-label',n.name+msg('export.entryLimit2212'));
  by.add(new Option(msg('export.stabilityFirst'),'risk'));by.add(new Option(msg('export.lowLatencyFirst'),'latency'));
  by.value=rule?.by??'risk';by.setAttribute('aria-label',n.name+msg('export.rankingCriteria'));
  limit.onchange=by.onchange=()=>{
   draft.pathRules??={};
   if(!limit.value&&by.value==='risk')delete draft.pathRules[key];
   else draft.pathRules[key]={limit:Number(limit.value||$('perBackLimit').value),by:by.value};
   changed();
  };
  return [n.name,n.source,reportLabel(n.status),el,limit,by];
 }));
}
function collect(){
 const value=structuredClone(draft);
 if(capability)value.format=$('outputFormat').value;
 for(const k of fields){if(ordinary&&k==='confirmChanges'||!Object.hasOwn(draft,k))continue;const el=$(k);value[k]=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value;}
 if(ordinary)value.routingMode='ordinary';
 if(value.policy&&(ordinary||value.routingMode==='per-back')){
  for(const key of policyKeys){
   const el=$('policy-'+key);
   if(!el.closest('label').hidden)value.policy[key]=el.type==='number'?el.valueAsNumber:el.value.trim();
  }
 }
 for(const k of Object.keys(labels))value.inherit[k]=$('inherit-'+k).checked;
 value.local={...value.local,port:Number($('port').value),allowLan:$('allowLan').checked,controller:$('controller').value,tun:$('tun').checked};
 if($('secret').value)value.local.secret=$('secret').value;
 return value;
}
function save(){
 clearTimeout(timer);
 const value=collect(),savedRevision=revision;
 queue=queue.catch(()=>{}).then(()=>api('export-draft',{settings:value})).then(()=>{
  if(savedRevision!==revision)return;
  // Keep override callbacks bound to their original object, retain only valid
  // policy values for fields that later become hidden.
  if(value.policy)for(const key of policyKeys)draft.policy[key]=value.policy[key];
  dirty=false;
  $('error').textContent='';$('actionError').textContent='';
 });
 return queue;
}
function activeOverride(key){
 if(key==='fixedPairs')return draft.mode==='fixed';
 return !(draft.guided&&draft.mode==='fixed'&&key.startsWith('pin'));
}
function summarize(){
 const count=Object.keys(labels).filter(k=>$('inherit-'+k).checked).length;
 const template=!!$('templateId').value;
 $('templateOptions').hidden=!template;
 const total=Object.keys(labels).length;
 const inherited=count===total?msg('export.inheritAll'):msg('export.customized')+count+'/'+total;
 $('inheritSummary').textContent=inherited;
 $('limitsSummary').textContent=[$('mode').value==='fixed'?msg('export.frozenList'):msg('export.automaticUpdates'),
   msg('export.entries')+$('frontLimit').value+msg('export.exits2207')+$('backLimit').value+msg('export.pairs')+$('pairLimit').value,
   $('verifiedOnly').checked?msg('export.verifiedOnly'):''].filter(Boolean).join(' · ');
 if(ordinary)$('limitsSummary').textContent='';
 else if(draft.guided)$('limitsSummary').textContent=$('verifiedOnly').checked?msg('export.verifiedOnly'):'';
 const pins=Object.keys(overrideNames).reduce((n,k)=>n+(activeOverride(k)?draft[k].length:0),0);
 $('pinSummary').textContent=pins?pins+msg('export.items'):msg('workspace.unset');
 updateSummaries();
}
function updateSummaries(){
 const s=draft,manual=s.selectionMode==='manual',grouped=s.routingMode==='per-back';
 const windowName={'6h':msg('presentation.6Hours'),'24h':msg('presentation.24Hours'),'1week':msg('presentation.7Days')}[$('window').value];
 const selection=ordinary?(manual?msg('export.specify')+s.manualNodes.length+msg('export.nodes'):s.selectionMode==='global'?msg('export.optimizeGlobally'):msg('export.singleHopPoolOptimizeByRegion')):
  s.exitMode==='fixed'?msg('export.pinExit'):s.groupScope==='custom'?msg('export.specify')+s.selectedBacks.length+msg('workspace.exits'):s.groupScope==='pinned'?msg('export.pinnedExits'):s.scope==='pool'?msg('export.chainPool'):msg('export.selectByScope');
 if(!treeUI||!s.tree)$('nodesSummary').textContent=selection+(manual||s.mode==='fixed'?'':' · '+windowName);
 $('combinations').hidden=!!capability?.single&&!ordinary;
 $('combinationsSummary').textContent=s.tree?msg('export.independentSelection'):grouped?msg('export.optimizePerExitPerGroup')+$('perBackLimit').value+msg('workspace.entries'):s.routingMode==='free'?msg('export.freePairing'):msg('export.specifyPairs');
 $('templates').hidden=!!capability?.nodes;
 $('templatesSummary').textContent=$('scene').selectedOptions?.[0]?.text??'';
 $('strategy').hidden=$('policyChoice').hidden&&$('policyPanel').hidden;
 $('strategySummary').textContent=policyTypes[$('policy-type').value]?.[0]??msg('export.manualSelection');
 $('updatesSummary').textContent=$('autoEnabled').checked?msg('export.every')+$('autoInterval').value+msg('export.minutes2195'):msg('export.manualUpdates');
 $('moreSummary').textContent=capability?.nodes?msg('export.nodesOnlyPreview'):msg('export.dnsExportFormatPreview');
 $('rankDetails').hidden=!ordinary&&(!s.guided||s.routingMode==='free');
 if(!ordinary&&(!treeUI||!s.tree))$('rankTitle').textContent=msg('export.settingsRankingsAndPairsByExit');
}
function changed(){
 clearTimeout(timer);summarize();invalidate();renderEditor(snapshot);
 timer=setTimeout(()=>save().catch(fail),500);
}
function fill(s){
 draft=structuredClone(s);
 if(capability)displayFormat(s.format);
 for(const k of fields){if($(k).type==='checkbox')$(k).checked=s[k];else $(k).value=s[k];}
 $('mode').value=s.mode;
 for(const k of Object.keys(labels))$('inherit-'+k).checked=s.inherit[k];
 for(const k of ['port','controller'])$(k).value=s.local[k];
 for(const k of ['allowLan','tun'])$(k).checked=s.local[k];
 $('secret').value='';$('secret').placeholder=s.local.secretConfigured?msg('export.savedLeaveBlankToKeepIt'):msg('export.requiredWhenTheControllerIsEnabled');
 if(s.policy)for(const key of policyKeys)$('policy-'+key).value=s.policy[key];
 modeControls();showPolicy();renderPolicyOverrides();tools?.render();summarize();renderEditor(snapshot);
}
function templates(list){if(tools)return tools.renderLibrary(list);$('templateId').replaceChildren(new Option(msg('export_tools.simpleMode'),''));for(const t of list)$('templateId').add(new Option(t.name+' · '+new Date(t.updatedAt).toLocaleString(locale),t.id));}
function table(parent,cols,rows){const box=E('div');box.className='table-scroll';const t=E('table'),head=E('tr');for(const c of cols)head.append(E('th',c));const thead=E('thead');thead.append(head);t.append(thead);const body=E('tbody');for(const row of rows){const tr=E('tr');for(const value of row){const td=E('td');td.append(value instanceof Node?value:document.createTextNode(String(value??'—')));tr.append(td);}body.append(tr);}t.append(body);box.append(t);parent.append(box);}
function button(text,fn){const b=E('button',text);b.onclick=()=>Promise.resolve().then(fn).catch(fail);return b;}
function updatePinControls(){
 $('addFront').disabled=previewing||generating||!$('pinFront').value;
 $('addBack').disabled=previewing||generating||!$('pinBack').value;
 $('addPair').disabled=previewing||generating||!$('pairFront').value||!$('pairBack').value;
}
function renderPinControls(){
 for(const [id,kind]of [['pinFront','front'],['pinBack','back'],['pairFront','front'],['pairBack','back']]){
  renderPinOptions(id,kind);
 }
 $('pinModeNote').hidden=draft.guided||draft.mode!=='fixed';updatePinControls();
}
function renderPinOptions(id,kind){
 const select=$(id),old=select.value,all=members.filter(n=>n.kind===kind),role=kind==='front'?msg('presentation.entry'):msg('presentation.exit');
 const terms=$(id+'Search').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
 const nodes=all.filter(n=>terms.every(term=>(n.name+' '+n.source).toLocaleLowerCase().includes(term)));
 select.replaceChildren(new Option(nodes.length?msg('export.select2189')+role:all.length?msg('export.noMatchingNodesTryOtherKeywords'):msg('export.noneYet')+role+msg('export.checkSubscriptionSources'),''));
 for(const n of nodes){const label=n.name+' · '+n.source+(n.available?'':' ('+reportLabel(n.status)+')'),option=new Option(label,n.key);option.title=label;option.disabled=!n.available;select.add(option);}
 select.value=nodes.some(n=>n.key===old&&n.available)?old:'';
 $(id+'Matches').textContent=msg('export.matched', {v0: nodes.length, v1: all.length, v2: role})+(old&&!select.value?msg('export.previousChoiceNoLongerMatchesSelectAgain'):'');
}
function pinMember(kind){
 const front=kind==='front',id=$(front?'pinFront':'pinBack').value,n=members.find(n=>n.key===id&&n.kind===kind&&n.available);if(!n)return;
 const axis=front?'Fronts':'Backs';draft['exclude'+axis]=draft['exclude'+axis].filter(k=>k!==id);
 if(!draft['pin'+axis].includes(id))draft['pin'+axis].push(id);
 changed();renderMembers();$('pinStatus').textContent=msg('export.pinned')+(front?msg('presentation.entry'):msg('presentation.exit'))+msg('punctuation.colon')+n.name+msg('punctuation.stop')+(draft.mode==='fixed'?msg('export.membershipFrozenUseAutomaticScopeUpdatesTo'):msg('export.partnersAreSelectedWithinTheCurrentScope'));
}
function renderMembers(){if(ordinary||!$('pins').open)return;const search=$('memberSearch').value.toLowerCase(),root=$('members');root.replaceChildren();const rows=members.filter(n=>(n.name+' '+n.source).toLowerCase().includes(search)).map(n=>{
 const axis=n.kind==='front'?'Fronts':'Backs',select=E('select');for(const [v,label]of [['auto',msg('export.automatic')],['pin',msg('presentation.pinned')],['exclude',msg('export.exclude')]])select.add(new Option(label,v));select.value=draft['exclude'+axis].includes(n.key)?'exclude':draft['pin'+axis].includes(n.key)?'pin':'auto';select.setAttribute('aria-label',n.name+msg('export.exportSelection'));select.onchange=()=>{for(const prefix of ['pin','exclude'])draft[prefix+axis]=draft[prefix+axis].filter(k=>k!==n.key);if(select.value!=='auto')draft[select.value+axis].push(n.key);changed();renderOverrides();};return [n.kind==='front'?msg('presentation.entry'):msg('presentation.exit'),n.name,n.source,reportLabel(n.status),n.ordinaryMonitored?msg('export.entryMonitoredInSingleHopPool'):n.chainMonitored?msg('export.chainPoolMember'):msg('presentation.candidates'),select];});table(root,[msg('workspace.purpose'),msg('presentation.name'),msg('node_filter.source'),msg('export.availability'),msg('export.monitoringStatus'),msg('export.select')],rows);
 renderPinControls();renderOverrides();}
const overrideNames={pinFronts:msg('export.pinEntry'),pinBacks:msg('export.pinExit'),excludeFronts:msg('export.excludeEntries'),excludeBacks:msg('export.excludeExits'),pinPairs:msg('export.fixedPairs'),excludePairs:msg('export.excludePairs'),fixedPairs:msg('export.frozenList')};
function readablePinErrors(messages,issues=[]){
 const missing=new Set(),result=[];
 for(const [index,raw] of messages.entries()){
  const message=reportLabel(raw),issue=issues[index];
  if(!issue){result.push(message);continue;}
  const {id}=issue,pair=issue.code==='PAIR_MISSING';
  const keys=pair?['pinPairs',...(draft.mode==='fixed'?['fixedPairs']:[])]:['pinFronts','pinBacks'];
  const key=keys.find(k=>draft[k].includes(id));
  if(!key||(!pair&&members.some(n=>n.key===id))){result.push(message);continue;}
  // One missing pin can trigger both availability and allocation errors.
  if(missing.has(id))continue;
  missing.add(id);
  result.push(msg('export.itemInIsMissingASubscriptionMember', {v0: overrideNames[key], v1: draft[key].indexOf(id)+1}));
 }
 return result;
}
function renderOverrides(){
 const root=$('overrides');root.replaceChildren();
 const byKey=new Map(members.map(n=>[n.key,n]));
 for(const [key,label] of Object.entries(overrideNames)){
  if(!activeOverride(key)||!draft[key].length)continue;
  const group=E('details');group.append(E('summary',label+' · '+draft[key].length));
  for(const [index,id] of draft[key].entries()){
   const parts=id.split('::'),missing=parts.filter(k=>!byKey.has(k));
   const text=parts.map(k=>byKey.get(k)?.name??msg('export.missingMember')).join(' → ');
   const line=E('div',(index+1)+'. '+text+' ');
   line.append(button(msg('presentation.remove'),()=>{draft[key]=draft[key].filter(k=>k!==id);changed();renderMembers();}));
   if(missing.length){
    const detail=E('details');detail.append(E('summary',msg('export.showMissingMemberIds')),E('code',missing.join(' / ')));
    line.append(detail);
   }
   group.append(line);
  }
  root.append(group);
 }
}
function list(root,title,values,css){if(!values?.length)return;const d=E('details');d.open=css==='errors';d.append(E('summary',title+' · '+values.length));if(css)d.className=css;const ul=E('ul');for(const value of values)ul.append(E('li',value));d.append(ul);root.append(d);}
function renderPolicies(root,p){
 renderPolicyOverrides();
 if(p.settings.routingMode!=='per-back')return;
 const groups=new Map((p.policies??[]).map(g=>[g.backKey,g]));
 const stats=new Map((p.monitoredBacks??[]).map(g=>[g.key,g]));
 const prior=new Map((p.priorPaths??[]).map(n=>[n.id,n]));
 const paths=new Map(p.selected.map(n=>[n.id,n]));
 const keys=new Set([...groups.keys(),...p.settings.pinBacks,...stats.keys(),...[...prior.values()].map(n=>n.backKey)]);
 const names=new Map(p.members.filter(n=>n.kind==='back').map(n=>[n.key,n.name]));
 const panel=E('div');panel.className='export-tree';
 root.append(E('h3',msg('export.previewByExit')+groups.size+msg('export.groupsSelected')),E('p',msg('export.expandToSeePathsAndChangesSince')),panel);
 for(const key of keys){
  const g=groups.get(key),name=names.get(key)??g?.name??msg('export.unavailableExit');
  const info=stats.get(key),row=E('div'),d=E('details'),summary=E('summary',name);
  row.className='exit-row';
  const removed=[...prior.values()].filter(n=>n.backKey===key&&!paths.has(n.id));
  const added=g?.members.filter(m=>!prior.has(m.id)).length??0;
  const count=g?.members.length??0;
  const label=E('span',msg('export.monitored2160')+(info?.count??0)+msg('export.eligible')+(info?.ranked??0)+msg('export.selected2158')+count);
  const delta=E('span',msg('export.added2157')+added+msg('export.removed2156')+removed.length);
  const controls=E('div');controls.className='exit-step';
  const limit=E('strong');
  const rule=()=>draft.pathRules?.[key]?.limit??Number($('perBackLimit').value);
  const set=n=>{
   if(n<1||n>100)return;
   draft.pathRules??={};draft.pathRules[key]={by:draft.pathRules[key]?.by??'risk',limit:n};
   limit.textContent=String(n);renderPolicyOverrides();changed();delta.textContent=msg('export.awaitingANewPreview');
  };
  if(p.settings.independent&&p.settings.mode==='follow'&&names.has(key)){
   limit.textContent=String(rule());
   const less=button('−',()=>set(rule()-1)),more=button('＋',()=>set(rule()+1));
   less.setAttribute('aria-label',name+msg('export.decreaseExportLimit'));more.setAttribute('aria-label',name+msg('export.increaseExportLimit'));
   controls.append(E('span',msg('presentation.limit')),less,limit,more);
  }
  const strategy=E('span',g?(policyTypes[g.type]?.[0]??g.type):msg('export.unselected'));
  const header=E('div');header.className='exit-header';
  header.append(label,strategy,delta,controls);
  const rows=(g?.members??[]).map((m,i)=>{
   const weight=E('b',m.weight.toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:3}));
   weight.className=g.type==='smart'?'weight active':'weight';
   const path=paths.get(m.id);
   return [i+1,m.name,prior.has(m.id)?msg('export.retained'):msg('presentation.added'),m.score==null?'—':m.score.toFixed(2),path?.p95??'—',weight,reportLabel(m.basis),path?.exitIP??msg('node_filter.unverified')];
  });
  d.append(summary);
  if(count===1)d.append(E('p',msg('export.singlePathNoBackup')));
  if(rows.length||removed.length)table(d,[msg('export.order'),msg('export.completePaths'),msg('export.changes'),msg('node_filter.riskScore'),'P95 ms',msg('workspace.weight'),msg('export.scoringBasis'),msg('export.exitIp')],[...rows,...removed.map(n=>['—',n.name,msg('export.proposedRemovals'),'—','—','—','—','—'])]);
  else d.append(E('p',msg('export.noPathsSelectedCheckPinsVerificationAnd')));
  row.append(header,d);panel.append(row);
 }
}
function fold(parent,title){
 const group=E('details');group.append(E('summary',title));parent.append(group);return group;
}
function renderPreview(p){snapshot=p;renderEditor(p,true);const root=$('previewBody');root.replaceChildren();
 if(p.client)root.append(E('p',[reportLabel(p.client.label),p.client.format,reportLabel(p.client.version),reportLabel(p.client.level)].join(' · ')));
 tools?.preview(p);
 if(p.compatibility){
  const {before,after,backs,issues}=p.compatibility;
  root.append(E('p',msg('export.compatibilityFilter')+(ordinary?msg('presentation.node'):msg('export.completePaths'))+' '+before+' → '+after));
  if(backs.length)table(fold(root,msg('export.remainingPathsPerExit')),[msg('export.exitId'),msg('export.beforeFiltering'),msg('export.retained')],backs.map(b=>[b.back,b.before,b.after]));
  if(issues.length)table(fold(root,msg('export.skippedAndBlocked')+issues.length),[msg('export.actionTaken'),msg('export.entryId'),msg('export.protocolAndRole'),msg('export.exitId'),msg('export.format'),msg('export.category'),msg('presentation.reason'),msg('export.recommendation')],
   issues.map(i=>[i.blocked?msg('export.blocked'):msg('presentation.skip'),i.front,i.protocol+' · '+reportLabel(i.role),i.back,i.format,reportLabel(i.category),reportLabel(i.reason),reportLabel(i.advice)]));
 }
 if(tools&&!capability.nodes)root.append(E('p',tools.describe(p)));
 if(!ordinary&&p.settings.tree&&p.policies?.some(g=>g.type!=='select')){
  const count=p.policies.filter(g=>g.type!=='select').reduce((n,g)=>n+g.members.length,0);
  root.append(E('p',msg('export.autoSwitchGroupsContain')+count+msg('export.pathsScheduledHealthChecksUseDataAdjust')));
 }
 if(!ordinary&&p.policies?.length)root.append(E('p',msg('export.exit2131')+p.counts.backs+msg('workspace.nodes706')+p.policies.map(g=>g.name+' '+g.members.length+msg('export.paths')+policyTypes[g.type][0]).join(msg('punctuation.comma'))));
 if(p.routes?.length)table(fold(root,msg('export.serviceExitsAndRuleOrder')),[msg('export.order'),msg('export.service'),msg('export.exit'),msg('export.rules')],p.routes.map((r,i)=>[i+1,reportLabel(r.label),(p.routing?.initialReject&&r.target!=='REJECT'?msg('export.rejectInitially'):'')+r.target,r.count]));
 list(root,msg('export.conversionAndDifferences'),(p.conversion??[]).map(reportLabel),'warnings');
 list(root,msg('export.confirmationRequired'),(p.risks??[]).map(reportLabel),'warnings');const metrics=E('div');metrics.className='metrics';for(const [key,name]of ordinary?[['regions',msg('node_filter.region')],['nodes',msg('presentation.node')]]:[['fronts',msg('presentation.entry')],['backs',msg('presentation.exit')],['pairs',msg('exclusions.chainPair')],['nodeDefinitions',msg('export.actualNodeDefinitions')]]){const box=E('div',name);box.className='metric';box.append(E('b',p.counts[key]));metrics.append(box);}root.append(metrics);
 const changes=p.changes;
 list(root,msg('export.routingAndExitAdjustments'),(changes.routing??[]).map(reportLabel),'warnings');
 root.append(E('p',p.lastAt?msg('export.lastPublished')+time(p.lastAt)+' · '+(changes.configuration?msg('export.configurationChanged'):msg('export.configurationUnchanged2117'))+msg('export.added')+changes.added.length+msg('export.removed')+changes.removed.length:msg('export.firstPublication')));
 list(root,msg('export.actionNeeded'),readablePinErrors(p.errors,p.pinIssues),'errors');
 list(root,msg('export.notes'),(p.warnings??[]).map(reportLabel),'warnings');
 list(root,msg('export.externalDependencies'),(p.dependencies??[]).map(reportLabel),'warnings');
 if(p.dependencies?.length){
  root.append(E('p',$('allowExternal').checked?msg('export.clientsMayDownloadExternalRuleSetsOr'):msg('export.reviewDependenciesAndChooseWhetherToAllow')),
   button(msg('export.viewInheritanceAndDependencies'),()=>{
    $('advanced').open=$('templates').open=$('templateOptions').open=true;
    $('allowExternal').focus();
   }));
 }
 const info=fold(root,msg('export.scopeAndSelectionCriteria'));
 if(ordinary){
  info.append(E('p',msg('export.theNodeSelectorIncludesAll')+p.counts.nodes+msg('export.selectedNodes2105')+(p.policies.length?msg('export.plus')+p.policies.length+msg('export.selectionGroups'):msg('export.noSelectionGroupsGenerated'))));
  if(p.policies.length)table(info,[msg('export.selectionGroup'),msg('export.policy'),msg('export.members')],p.policies.map(g=>[g.name,policyTypes[g.type][0],g.members.length]));
 }else{
 const free=p.settings.routingMode==='free';
 if(p.limits&&!p.settings.guided)info.append(E('p',msg('export.exportLimitsEntriesExitsAndPairs', {v0: p.limits.fronts, v1: p.limits.backs, v2: p.limits.pairs})));
 for(const cut of p.trimmed??[]){
  const detail=Number.isFinite(cut.score)?msg('export.sharedPartnersMeanRisk', {v0: cut.partners, v1: cut.score.toFixed(2)}):msg('export.ofSharedPartnersQualifyForScoring', {v0: cut.partners, v1: cut.qualified});
  info.append(E('p',msg('export.skipped', {v0: cut.axis==='frontKey'?msg('presentation.entry'):msg('presentation.exit'), v1: cut.name, v2: reportLabel(cut.reason), v3: detail})));
 }
 if(p.settings.routingMode!=='per-back')info.append(E('p',free?msg('export.freePairingAllowsCombinationsAcrossTwoGroups', {v0: p.possiblePairs, v1: p.counts.pairs}):msg('export.fixedPairsPreserveEachEntryExitRelationship')));
 const names=E('details');names.append(E('summary',msg('export.exportNamesAndDialRelationships')+p.naming.length));table(names,[msg('workspace.purpose'),msg('export.exportName'),msg('node_filter.source'),msg('export.dialThroughEntryPolicyGroup')],p.naming.map(n=>[reportLabel(n.kind),n.name,n.source,n.dialer]));info.append(names);
 const excluded=E('details');excluded.append(E('summary',p.settings.guided?msg('presentation.exclusionReason'):msg('export.shortfallsAndExclusions')),E('p',(p.settings.guided?'':msg('export.shortfallEntriesExitsPairs', {v0: p.shortfall.fronts, v1: p.shortfall.backs, v2: p.shortfall.pairs}))+msg('export.excludedPairsInvalidOrDisabledManualRules', {v0: p.excluded.disabled, v1: p.excluded.manual, v2: p.excluded.rule??0, v3: p.excluded.scope, v4: p.excluded.verification, v5: p.excluded.evidence??0, v6: p.excluded.poolTrim??0})));info.append(excluded);
 if(p.settings.routingMode==='per-back'&&!p.settings.guided)renderPolicies(fold(root,msg('export.policiesAndPathsByExit')),p);
 else renderPolicyOverrides();
 }
 const summary=E('details');summary.append(E('summary',msg('export.templateInheritanceSummary')));table(summary,[msg('export.actionTaken'),msg('export.fieldPolicyGroup'),msg('presentation.details')],p.notes.map(n=>[reportLabel(n.status),n.field,reportLabel(n.detail)]));if(p.template)info.append(summary);
 const tags=p.selected.filter(n=>n.ruleHits?.length);
 const omitted=ordinary?p.members.filter(n=>n.ruleExcluded):[];
 if(tags.length||omitted.length)table(fold(root,msg('export.rulesAndTags')+(tags.length+omitted.length)),[msg('presentation.name'),msg('export.decision'),msg('workspace.matchedRules')],
   [...tags,...omitted].map(n=>[n.name,n.ruleExcluded?msg('export.exclude'):msg('export.selected2081'),n.ruleHits.join(msg('punctuation.comma'))]));
 const diff=fold(root,msg('export.configurationChanges'));
 diff.append(E('p',p.lastAt?msg('export.comparedWith')+new Date(p.lastAt).toLocaleString(locale)+msg('export.configuration')+(p.changes.configuration?msg('export.changed'):msg('export.unchanged')):msg('export.firstBuildNoPreviousSuccessfulVersion')));for(const [k,name]of [['added',msg('export.addedPairs')],['removed',msg('export.removedPairs')],['changed',msg('export.connectionChanges')],['fields',msg('export.changedFields')]])list(diff,ordinary?name.replace(msg('workspace.pair'),msg('presentation.node')):name,p.changes[k]);
 if(ordinary)table(fold(root,msg('export.selectedNodes')+p.selected.length),[msg('node_filter.region'),msg('export.exportName'),msg('node_filter.source'),msg('node_filter.riskScore'),'P95',msg('export.downloadMbps')],p.selected.map(n=>[
  n.region,n.exportName,n.source,n.riskScore?.toFixed(2),n.p95==null?'—':n.p95+' ms',n.mbps?.toFixed(1)]));
 else table(fold(root,msg('export.selectedNodes')+p.selected.length),[msg('workspace.pairPath'),msg('workspace.pathVerification'),msg('export.exitRegion'),msg('node_filter.riskScore'),msg('export.selectionDetails'),msg('export.adjusted')],p.selected.map(n=>{
  const details=E('details');
  details.append(E('summary',n.pinned?msg('export.manualPin'):n.fixed?msg('export.frozenList'):msg('export.automaticSelection')),E('p',reportLabel(n.reason)),
   E('p',msg('export.exportedNodeName')+n.exportName),
   E('p',msg('presentation.entry')+(n.frontMonitored?msg('export.monitored'):msg('export.unmonitored'))+msg('export.pair')+(n.pairMonitored?msg('export.monitored'):msg('export.unmonitored'))),
   E('p',msg('export.coverage')+(100*n.coverage).toFixed(1)+'% · '+(n.scoreBasis??msg('export.noEvidenceYet'))));
  const actions=E('div');if(draft.guided&&draft.mode==='fixed')actions.append(button(msg('export.clearSelection'),()=>pathAction(n,'remove')));else actions.append(button(msg('presentation.pinned'),()=>{if(!draft.pinPairs.includes(n.id))draft.pinPairs.push(n.id);changed();renderOverrides();}),button(msg('export.exclude'),()=>{draft.pinPairs=draft.pinPairs.filter(k=>k!==n.id);draft.fixedPairs=draft.fixedPairs.filter(k=>k!==n.id);if(!draft.excludePairs.includes(n.id))draft.excludePairs.push(n.id);changed();renderOverrides();}));return [n.name,reportLabel(n.verification),n.region,n.riskScore==null?msg('export.noEvidence'):Number(n.riskScore).toFixed(4),details,actions];
 }));
 $('previewBody').hidden=false;
 updateSummaries();
 $('actionStatus').textContent=p.errors.length?msg('export.reviewTheIssuesBelowBeforePublishing'):msg('export.previewReadyMembershipAndConfigurationWillBe');
}
async function preview({saveDraft=true}={}){
 if(previewing)return;
 previewing=true;previewData=null;
 const controls=[...document.querySelectorAll('input,select,button')].map(el=>[el,el.disabled]),started=Date.now();
 for(const [el]of controls)el.disabled=true;
 $('error').textContent='';$('actionError').textContent='';
 let phase=saveDraft?msg('export.savingDraft'):msg('export.loadingMonitoringDataAndUpdatingPreview');
 const progress=()=>{$('actionStatus').textContent=msg('export.waitingS', {v0: phase, v1: Math.floor((Date.now()-started)/1000)});};
 progress();const ticker=setInterval(progress,1000);
 try{
  if(saveDraft)await save();
  const rev=revision;phase=msg('export.loadingMonitoringDataAndUpdatingPreview');progress();
  const p=await (await api('export-preview',{inventory:true})).json();
  if(rev!==revision){$('actionStatus').textContent=msg('export.selectionChangedPreviewAgain');return;}
  members=p.members;renderMembers();renderPreview(p);previewData=p;
  $('status').textContent='';
 }catch(e){$('actionStatus').textContent=msg('export.previewIncompleteFollowTheInstructionsBelowAnd');throw e;}
 finally{
  clearInterval(ticker);previewing=false;
  for(const [el,disabled]of controls)el.disabled=disabled;
  $('generate').disabled=false;
  updatePinControls();
 }
}
for(const [key,label]of Object.entries(labels)){const l=E('label');l.className='check';const input=E('input');input.type='checkbox';input.id='inherit-'+key;l.append(input,document.createTextNode(label));$('inherit').append(l);}
for(const [mode,id] of Object.entries(modes))$(id).onclick=()=>chooseMode(mode);
$('groupScope').onchange=()=>{
 if($('groupScope').value==='custom'&&draft.groupScope!=='custom'&&!draft.selectedBacks.length)
  draft.selectedBacks=draft.groupScope==='pinned'?[...(snapshot?.monitorPins??[])]:snapshot?.monitoredBacks.map(n=>n.key)??[];
 draft.groupScope=$('groupScope').value;changed();
};
for(const [id,field] of Object.entries({freeFront:'frontLimit',freeBack:'backLimit',groupSize:'perBackLimit',rankWindow:'window'})){
 $(id).oninput=()=>{$(field).value=$(id).value;changed();};
}
$('pickPair').onclick=()=>{$('pins').open=$('manualPicker').open=true;$('pairFrontSearch').focus();};
$('importTemplate').onclick=()=>$('templateFile').click();
$('scope').onchange=()=>{
 if($('scope').value==='manual'&&!draft.guided){
  $('pins').open=true;
  $('members').closest('details').open=true;
 }
};
$('resetInherit').onclick=()=>{
 for(const key of Object.keys(labels))$('inherit-'+key).checked=true;
 changed();
};

$('usePreferences').onclick=async()=>{
 try{
  const response=await fetch('/api/chain?window=6h&view=table');
  if(!response.ok)throw Error(msg('export.couldNotReadChainPreferences'));
  const report=await response.json(),p=report.settings?.preferences;
  const keys=[...new Set([...(p?.groups??[]).filter(g=>g.pinned||g.locked?.length).map(g=>g.key),...(p?.items??[]).map(n=>n.key),...(p?.enabled?report.focus?.plan??[]:[]).filter(n=>n.kind==='client').map(n=>n.key)])];
  if(!keys.length)throw Error(msg('export.choosePreferredExitsInChainMonitoringOr'));
  if(draft.mode==='fixed')throw Error(msg('export.switchFrozenMembershipToAutomaticScopeUpdates'));
  const combined=[...new Set([...draft.pinBacks,...keys])];
  if(combined.length>100)throw Error(msg('export.moreThan100ExitsAfterMergingReduce'));
  draft.pinBacks=combined;
  $('backLimit').value=draft.pinBacks.length;
  $('independent').checked=true;
  showPolicy();renderMembers();renderPolicyOverrides();changed();
  $('pinStatus').textContent=msg('export.preferencesMergedWithPinnedExitsExitLimit')+draft.pinBacks.length+msg('export.checkTotalLimitsAndPreview');
 }catch(e){fail(e);}
};
$('independent').onchange=()=>{showPolicy();renderPolicyOverrides();};
$('routingMode').addEventListener('input',showPolicy);
for(const key of policyKeys)$('policy-'+key).addEventListener('input',()=>{showPolicy();changed();});
for(const id of [...fields,...Object.keys(labels).map(k=>'inherit-'+k),'port','allowLan','controller','secret','tun'])$(id).addEventListener('input',changed);
$('memberSearch').oninput=renderMembers;
for(const id of ['pinFront','pinBack','pairFront','pairBack'])$(id).onchange=updatePinControls;
for(const [id,kind]of [['pinFront','front'],['pinBack','back'],['pairFront','front'],['pairBack','back']]){
 $(id+'Search').oninput=()=>{renderPinOptions(id,kind);updatePinControls();};
 $(id+'Search').onkeydown=e=>{if(e.key==='ArrowDown'&&!e.isComposing){e.preventDefault();$(id).focus();}};
}
$('addFront').onclick=()=>pinMember('front');$('addBack').onclick=()=>pinMember('back');
$('mode').onchange=async()=>{const mode=$('mode').value;try{await save();const r=await (await api('export-draft',mode==='fixed'?{action:'freeze'}:{settings:{...collect(),mode:'follow'}})).json();fill(r.settings);invalidate();await preview();}catch(e){$('mode').value=draft.mode;fail(e);}};
$('addPair').onclick=()=>{const f=$('pairFront').value,b=$('pairBack').value;if(!f||!b)return;const id=f+'::'+b,key=draft.mode==='fixed'?'fixedPairs':'pinPairs';if(!draft[key].includes(id))draft[key].push(id);draft.excludePairs=draft.excludePairs.filter(k=>k!==id);changed();renderOverrides();$('pinStatus').textContent=msg('export.pinnedPair')+[f,b].map(k=>members.find(n=>n.key===k)?.name??k).join(' → ')+msg('export.previewToConfirm');};
for(const action of ['restore','reset'])$(action).onclick=async()=>{try{clearTimeout(timer);await queue.catch(()=>{});const r=await (await api('export-draft',{action})).json();fill(r.settings);invalidate();await preview();}catch(e){fail(e);}};
$('clearSecret').onclick=()=>{draft.local.secret='';$('controller').value='';$('secret').value='';changed();};
$('preview').onclick=()=>preview().catch(fail);
$('templateFile').onchange=async()=>{try{const file=$('templateFile').files[0];if(!file)return;if(file.size>5*1024*1024)throw Error(msg('export.templateFilesCannotExceed5Mib'));const r=await (await api('export-template',{name:file.name,raw:await file.text()})).json();const state=await loadState();templates(state.templates);if(tools)tools.selectTemplate(r.id,r.hash);else{$('templateId').value=r.id;changed();}await preview();}catch(e){fail(e);}finally{$('templateFile').value='';}};
function schedule(){
 return {enabled:$('autoEnabled').checked,intervalMinutes:$('autoInterval').valueAsNumber,verifiedSnapshot:$('verifiedSnapshot').checked};
}
async function publish(){
 if(!initialized||generating||previewing||actionPending||showingResult)return;
 if(tools&&!tools.checkEdit())return;
 const submit=$('generate'),label=submit.textContent;
 generating=true;$('main').inert=true;submit.disabled=true;$('status').textContent='';
 $('error').textContent='';
 try{
  if(!$('autoInterval').checkValidity())throw Error(msg('export.enterAnUpdateIntervalFrom1To'));
  submit.textContent=msg('export.selectingAndChecking');
  await save();
  const p=await (await api('export-preview',{compact:true})).json();
  if(p.errors.length){
   const errors=readablePinErrors(p.errors,p.pinIssues);
   if(!ordinary&&capability?.single&&!draft.fixedBack){
    $('advanced').open=$('nodes').open=true;
    throw Error(msg('export.thisClientRequiresAFixedExitChoose'));
   }
   throw Error(p.noEligible?errors[0]:errors.slice(0,2).join(' ')+msg('export.reviewTheNodeSelectionOrConfigurationPreview'));
  }
  if(p.risks.length&&!confirm(p.risks.map(reportLabel).join('\n')+msg('export.publishThisConfiguration'))){
   $('status').textContent=msg('export.publicationCanceledDraftRetained');
   return;
  }
  submit.textContent=msg('export.publishing');
  await api('export-publish',{token:p.token,editVersion,...p.risks.length?{confirm:p.token}:{},
   ...autoDirty||creating||initial.recommendOnPublish?{automation:schedule()}:{}});
  dirty=false;autoDirty=false;showingResult=true;
  location.replace(editorURL()+'&result=1&success=1');
 }catch(e){fail(e);}
 finally{
  generating=false;submit.disabled=showingResult;submit.textContent=label;$('main').inert=false;
 }
}
window.addEventListener('pagehide',()=>{
 if(initialized&&!pending&&dirty&&draft&&!generating)fetch(routeURL('export-draft'),{...postOptions({settings:collect(),editVersion}),keepalive:true}).catch(()=>{});
 $('qrClose').click();
});
async function leave(url){
 if(tools&&!tools.checkEdit())return;
 if(autoDirty&&!confirm(msg('export.discardUnsavedScheduleChangesAndLeave')))return;
 $('main').inert=true;
 try{
  if(dirty)await save();else await queue;
  location.assign(url);
 }catch(e){$('main').inert=false;fail(e);}
}

let publication,importTimer,importDeadline=0;
const publicationFail=e=>{$('publicationError').textContent=e.message;};
async function refreshPublication(){
 const state=await (await api('publication-state')).json();
 if(supported&&(state.target!==target||!!state.ordinary!==ordinary))throw Error(restartHint);
 publication=state;tools?.publication(state);
 $('publicationStatus').textContent=publication.ready?msg('export.published2028')+time(publication.publishedAt)+msg('export.version')+publication.revision+msg('export.lastDownload')+time(publication.lastDownloadAt):msg('export.previewAndGenerateAPublicationFirst');
 $('copyTail').hidden=!publication.links?.tailscale;
 $('copyFunnel').hidden=$('resetFunnel').hidden=$('funnelHelp').hidden=!publication.links?.funnel;
 $('copyFunnel').disabled=!publication.ready||!publication.links?.funnel;
 $('copyLocal').disabled=!publication.ready;$('copyTail').disabled=!publication.ready||!publication.links.tailscale;
 $('importClash').disabled=target!=='mihomo'||!publication.ready;$('publishedDownload').hidden=!publication.ready;
 if(showingResult){
  $('importTarget').querySelector('option[value="tailscale"]').disabled=!publication.links.tailscale;
  const kind=capability?.mobile?(publication.links.tailscale?'tailscale':'funnel'):'local';
  const primary=$('copyPrimary');
  primary.hidden=!publication.ready||!publication.links[kind];
  primary.textContent=kind==='funnel'?msg('export.copyPublicUrl'):msg('export.copySubscriptionUrl');
  primary.onclick=()=>copyLink(kind);
  $('vergeImport').hidden=target!=='mihomo'||!publication.client?.hasCurrent;
  if(!$('vergeImport').hidden)$('resultLinks').prepend($('vergeImport'));
  if(primary.hidden)$('publishedDownload').className='download-primary';
 }
 return publication;
}
const linkNames={local:msg('export.local'),tailscale:msg('export.privateTailscale'),funnel:msg('export.public')};
async function copyLink(kind){
 try{
  await refreshPublication();
  const link=publication.links[kind];
  if(capability?.mobile&&link&&(!link.startsWith('https://')||/^(?:localhost\.?$|127\.|0\.0\.0\.0$|\[::1\]$)/i.test(new URL(link).hostname)))
   return publicationFail(Error(msg('export.phonesRequireAnAccessibleCrossDeviceHttps')));
  if(!publication.ready||!link)return publicationFail(Error(msg('export.currentUrlUnavailableCheckPublicationStatus')));
  await navigator.clipboard.writeText(link);
  $('publicationError').textContent='';
  $('publicationStatus').textContent=msg('export.copied')+linkNames[kind]+msg('export.subscriptionUrl');
  $('importStatus').textContent=$('publicationStatus').textContent;
 }catch(e){publicationFail(Error(msg('export.copyFailedCheckClipboardPermissionsAndRetry')));}
}
for(const [id,kind] of [['copyLocal','local'],['copyTail','tailscale'],['copyFunnel','funnel']])$(id).onclick=()=>copyLink(kind);
async function checkImport(){
 await refreshPublication();const kind=$('importTarget').value;
 if(publication.client.imported[kind]){$('importStatus').textContent=msg('export.importConfirmedInLocalClashVergeSubscription');clearInterval(importTimer);return;}
 if(importDeadline&&Date.now()<importDeadline){$('importStatus').textContent=msg('export.waitingForClashVergeAllowTheBrowser');}
 else{$('importStatus').textContent=msg('export.importUnconfirmedIfTheClientDidNot');clearInterval(importTimer);}
}
$('checkImport').onclick=()=>checkImport().catch(publicationFail);
$('importClash').onclick=()=>{
 const kind=$('importTarget').value,url=publication?.links[kind];
 if(!publication?.ready||!url){publicationFail(Error(msg('export.generateAndPublishFirstThenSelectA')));return;}
 if(!publication.client.hasCurrent){publicationFail(Error(msg('export.couldNotConfirmAnActiveLocalClash')));return;}
 if(publication.client.imported[kind]){$('importStatus').textContent=msg('export.alreadyImportedUpdateThisSubscriptionInClash');return;}
 $('publicationError').textContent='';$('importStatus').textContent=msg('export.waitingForClashVergeToOpenImport');
 // v2.5.8 consumes the entire tail after url=, so url MUST be last.
 const link=document.createElement('a');link.href='clash://install-config?name='+encodeURIComponent('Network Monitor '+(profileId?profileName:importName(ordinary)))+'&url='+encodeURIComponent(url);link.click();
 importDeadline=Date.now()+60000;clearInterval(importTimer);importTimer=setInterval(()=>checkImport().catch(()=>{$('importStatus').textContent=msg('export.awaitingConfirmationLocalStatusIsUnavailableCheck');if(Date.now()>importDeadline)clearInterval(importTimer);}),2000);
};
async function resetToken(button,scope){
 const label=scope==='funnel'?msg('export.public'):msg('export.localAndPrivate');
 if(!confirm(msg('export.resettingInvalidatesTheCurrent')+clientName+msg('export.targetSPrevious')+label+msg('export.linksImmediatelyContinue')))return;
 try{
  button.disabled=true;
  await api('publication-reset',{scope});
  if(scope==='private')clearInterval(importTimer);
  await refreshPublication();
  $('importStatus').textContent=label+msg('export.tokenResetCopyTheNewUrlAnd');
 }catch(e){publicationFail(e);}finally{button.disabled=false;}
}
$('resetToken').onclick=()=>resetToken($('resetToken'),'private');
$('resetFunnel').onclick=()=>resetToken($('resetFunnel'),'funnel');

let actionPending=false,autoDirty=false,probeDirty=false,polling=false,pollId=0;
function renderProbe(probe){
 if(!probe)return;
 const choice=$('probeKernel');
 choice.disabled=$('probeApply').disabled=false;
 choice.options[0].text=msg('export.useInstallationDefault')+kernelName(probe.defaultKernel);
 if(!probeDirty)choice.value=probe.override??'default';
 $('probeSummary').textContent=probe.error?errors[probe.error]??msg('export.probeSettingsUnavailable'):msg('export.probeCore')+kernelName(probe.kernel);
 const root=$('probeRounds');root.replaceChildren();
 for(const [key,title] of [['ordinary',msg('workspace.singleHop')],['chain',msg('workspace.chain')]]){
  const r=probe[key],line=E('div'),badge=E('span',title+' · '+(r?.kernel?kernelName(r.kernel):msg('workspace.noRecordsYet')));
  badge.className='badge '+(r?.error?'bad':!r?.at||r.stale||r.kernel!==probe.kernel?'wait':'good');
  const status=r?.error?msg('presentation.collectionError'):r?.stale?msg('presentation.expired'):r?.kernel!==probe.kernel?msg('workspace.switchPending'):'';
  if(status)$('probeSummary').textContent+=' · '+title+status;
  line.append(badge,E('span',r?.at?[r.version,time(r.at),status].filter(Boolean).join(' · '):msg('workspace.waitingForData')));
  root.append(line);
 }
}
const resultLabels={confirming:msg('export.waitingForASecondSelectionConfirmation'),published:msg('export.published'),unchanged:msg('export.configurationUnchanged'),failed:msg('export.publicationFailed'),'rolled-back':msg('export.rolledBack')};
function renderState(state){
 if(registry?.[target]?.native){
  $('outputFormat').disabled=!!state.lastAt;
  $('outputFormat').title=state.lastAt?msg('export.alreadyPublishedCreateANewSubscriptionTo'):'';
 }

 profileName=profileTitle(state.profiles?.find(p=>p.id===profileId)??{id:'',name:''});
 $('restore').hidden=!state.lastAt;
 const description=clientName+' · '+(ordinary?msg('export.singleHopProxy'):msg('export.chainProxy'));
 if(!creating)$('editing').textContent=profileName.startsWith(description)?profileName:profileName+' · '+description;

 const a=state.automation;

 if(!supported)return;
 renderProbe(state.probe);
 if(!a)return;
 const issues=state.sourceIssues??[];
 $('sourceHealth').textContent=issues.length?msg('export.sourceError')+issues.map(s=>s.name+msg('punctuation.open')+s.error+msg('export.lastSuccess')+time(s.lastSuccessAt)+msg('punctuation.close')).join(msg('punctuation.list')):'';
 $('sourceHealth').className=issues.length?'warnings':'';
 if(!autoDirty&&(!creating||state===initial)){
  if(state.recommendOnPublish&&!state.lastAt)Object.assign(a,state.recommendedSchedule);
  $('autoEnabled').checked=a.enabled;
  $('autoInterval').value=a.intervalMinutes;
  $('verifiedSnapshot').checked=!!a.verifiedSnapshot;
 }
 updateSummaries();
 const unavailable=!!a.running;
 for(const id of ['autoApply','autoEnabled','autoInterval','verifiedSnapshot'])$(id).disabled=unavailable;
 $('autoApply').disabled=!state.lastAt||!!a.running;
 $('autoRun').disabled=!state.lastAt||a.running;
 $('rollback').disabled=!state.previousAt||a.running;
 $('rollbackInfo').textContent=state.previousAt?msg('export.previousPublication')+time(state.previousAt)+msg('export.rollingBackPausesAutomaticPublishingAndRetains'):msg('export.noPreviousVersionAvailable');
 $('autoResult').textContent=a.running?msg('export.runningNow'):resultLabels[a.result]??msg('export.noRunsYet');
 $('autoResult').className='badge '+(a.running?'wait':a.result==='failed'?'bad':a.result?'good':'');
 $('autoTime').textContent=msg('export.lastRun')+time(a.lastAt)+(a.enabled?msg('app.nextCheck')+time(a.nextAt):msg('export.automaticPublishingOff'));
 if(a.verifiedSnapshot)$('autoTime').textContent+=msg('export.verifiedSnapshotReuseAllowed');
 if(a.error)$('autoTime').textContent+=' · '+(errors[a.error]??msg('export.checkNodesAndUpdateHistory'))+msg('export.theLastValidVersionRemainsAvailable');
}
function invalidatePublishedPreview(){
 previewData=null;
 $('actionStatus').textContent=msg('export.publishedVersionChangedPreviewAgainBeforeGenerating');
}
async function refreshState(force=false,ownWrite=false){
 const id=++pollId,state=await loadState();
 if(id!==pollId||previewing||generating||actionPending)return;
 if(ownWrite)editVersion=state.editVersion;
 renderState(state);
 if(previewData&&previewData.lastAt!==state.lastAt)invalidatePublishedPreview();
 if(showingResult&&(force||publication?.publishedAt!==state.lastAt||!publication))await refreshPublication();
}
async function action(route,body,progress,success){
 if(actionPending||previewing||generating)return;
 const probe=route==='probe-kernel',error=$(probe?'probeError':'autoError'),feedback=$(probe?'probeFeedback':'autoFeedback');
 actionPending=true;pollId++;$('main').inert=true;
 feedback.textContent=progress;error.textContent='';
 try{
  if(route==='export-rollback'&&dirty)await save();
  const result=await (await api(route,body)).json();
  if(probe){
   probeDirty=false;renderProbe(result);
  }else{
   if(route==='export-automation'||route==='export-rollback')autoDirty=false;
   editVersion=result.editVersion;
   renderState(result);
   if(route==='export-rollback'||route==='export-run'&&result.automation.result==='published'){
    invalidatePublishedPreview();
    if(route==='export-rollback'){
     if(!result.hasDraft){templates(result.templates);fill(result.settings);renderMembers();}
     $('status').textContent=result.hasDraft?msg('export.rolledBackCurrentDraftRetainedChooseRestore'):msg('export.restoredVersionLoaded');
    }
   }
   if(showingResult&&route!=='export-automation')await refreshPublication().catch(publicationFail);
  }
  if(!probe)window.dispatchEvent?.(new Event('subscriptions-changed'));
  feedback.textContent=route==='export-run'?msg('export.runResult')+(resultLabels[result.automation.result]??msg('export.submitted')):success;
 }catch(e){
  error.textContent=e.message;feedback.textContent='';
  if(!probe){await loadState().then(renderState).catch(()=>{});window.dispatchEvent?.(new Event('subscriptions-changed'));}
 }finally{
  $('main').inert=false;actionPending=false;
 }
}
$('verifiedSnapshot').onchange=$('autoEnabled').onchange=$('autoInterval').oninput=()=>{autoDirty=true;updateSummaries();$('autoFeedback').textContent=msg('export.saveTheEditedScheduleToApplyIt');};
$('probeKernel').onchange=()=>{probeDirty=true;$('probeFeedback').textContent=msg('export.probeSettingsPending');};
$('probeApply').onclick=()=>action('probe-kernel',{kernel:$('probeKernel').value},msg('export.verifyingCore'),msg('export.settingsSavedCheckTheNextCollectionRounds'));
$('autoApply').onclick=()=>{

 if(!$('autoInterval').reportValidity())return;
 return action('export-automation',{enabled:$('autoEnabled').checked,verifiedSnapshot:$('verifiedSnapshot').checked,intervalMinutes:$('autoInterval').valueAsNumber},msg('export.savingSchedule'),msg('export.scheduleSaved'));
};
$('autoRun').onclick=()=>action('export-run',{},msg('export.selectingAndVerifyingWithPublishedSettings'));
$('rollback').onclick=()=>{
 if(confirm(msg('export.restore')+clientName+msg('export.toThePreviousVersionAndPauseAutomatic')))return action('export-rollback',{},msg('export.validatingPreviousVersion'),msg('export.rollbackCompleteRefreshTheSubscriptionInYour'));
};
$('refreshState').onclick=async()=>{
 try{$('refreshState').disabled=true;$('autoError').textContent='';await refreshState(true);}
 catch(e){$('autoError').textContent=e.message;}
 finally{$('refreshState').disabled=false;}
};
function displayFormat(format){
 const base=registry[target];
 capability=base.native?.formats.includes(format)?base.native:base;
 const c=capability;
 $('outputFormat').value=format;
 if(extended){
  filename='network-monitor-'+(ordinary?'ordinary-':'')+target+(profileId?'-'+profileId:'')+'.'+c.extension;
  $('publishedDownload').download=filename;
 }
 $('compatibility').textContent=reportLabel(c.importMode)+' · '+reportLabel(c.level)+' · '+c.protocols.join(', ')+' · '+reportLabel(c.transports)+
   (!ordinary&&c.frontOnly?.length?msg('export.entryOnly')+c.frontOnly.join(msg('punctuation.list')):'')+(c.nodes?msg('export.updatesNodesOnlyTheClientManagesRouting'):'')+
   (c.experimental?msg('export.experimentalReleaseConfirmInThisPreview'):c.experimentalTemplates?msg('export.theNewBuiltInTemplateIsExperimental'):'');
}
function setupClient(s){
 registry=s.clients;capability=registry?.[target];
 if(!capability){$('outputControls').hidden=$('scenarioPanel').hidden=$('sceneField').hidden=true;return;}
 const c=capability;
 clientName=reportLabel(c.label.split(' · ')[0]);
 if(extended){
  filename='network-monitor-'+(ordinary?'ordinary-':'')+target+(profileId?'-'+profileId:'')+'.'+c.extension;
  $('publishedDownload').download=filename;
 }
 if(c.native)$('outputFormat').add(new Option(msg('export.fullProfile1962')+c.native.extension+msg('export.recommended'),c.native.formats[0]));
 for(const f of c.formats)$('outputFormat').add(new Option((c.nodes?msg('export.nodesOnly'):msg('export.fullProfile'))+f,f));
 $('outputFormat').onchange=()=>{
  const format=$('outputFormat').value;
  if(!tools.checkEdit()){$('outputFormat').value=draft.format;return;}
  const value=collect(),nodes=capability.nodes;
  displayFormat(format);
  value.clientVersion=capability.version;
  if(!!nodes!==!!capability.nodes){
   Object.assign(value,{scene:capability.nodes?'legacy':'smart',templateId:'',templateHash:'',business:{},dnsMode:'default'});
   if(capability.single&&value.selectionMode!=='manual')Object.assign(value,{selectionMode:'global',totalLimit:1,globalGroup:false,regionGroups:false});
  }
  fill(value);tools.formatChanged();changed();
 };
 $('compatibility').textContent=reportLabel(c.importMode)+' · '+reportLabel(c.level)+(c.nodes?msg('export.updatesNodesOnlyTheClientManagesRouting'):'')+
  (c.experimental?msg('export.experimentalReleaseVerifyThatBrokenChainsBlock'):'');
 const rows=$('evidenceRows');
 for(const [id,item] of Object.entries(registry)){
  const e=item.chainEvidence;
  if(!e)continue;
  const row=E('div'),label=E('strong',reportLabel(item.label));
  row.className='evidence-row'+(id===target?' current':'');
  row.append(label);
  if(!e.format)row.append(E('span',msg('export.unsupportedNodeSubscriptionsCannotPreserveChains')));
  else{
   const badges=E('div');
   for(const [key,name] of [['format',msg('export.format')],['kernel',msg('export.core')],['doubleHop',msg('export.twoHops')],['virtual',msg('export.virtualClient')],['device',msg('export.physicalDevice')]]){
    const badge=E('span',name+(e[key]?msg('export.verified'):msg('export.unverified')));
    badge.className=e[key]?'evidence-ok':'evidence-todo';
    badges.append(badge);
   }
   row.append(badges,E('small',[item.chain,e.kernel,e.virtual||e.partial].filter(Boolean).map(reportLabel).join(' · ')));
  }
  rows.append(row);
 }
 $('templateField').hidden=true;displayFormat(s.settings.format);
 $('localOptions').hidden=!c.legacy;
}
async function start(){
 $('main').inert=true;
 for(const id of ['vergeImport','vergeHelp','vergeDirect'])$(id).hidden=target!=='mihomo';
 $('flclashHelp').hidden=!concord;
 $('publishedDownload').href=routeURL('export-download');$('publishedDownload').download=filename;
 $('preview').disabled=true;$('generate').disabled=true;
 try{
  const s=await loadState();
  if(params.has('result')&&s.lastSettings)s.settings=s.lastSettings;
  initial=s;editVersion=s.editVersion;
  setupClient(s);
  if(typeof setupTools==='function'&&capability)tools=setupTools({$,E,state:s,ordinary,getDraft:()=>draft,getClient:()=>capability,api,loadState,changed,chooseMode});
  addPolicyOptions($('policy-type'));
  if(ordinary){

   const {ordinaryEditor}=await import('./ordinary-editor.mjs');
   ordinaryUI=ordinaryEditor({$,E,Option,button,table,addPolicyOptions,getDraft:()=>draft,changed,showPolicy});
  }
  supported=s.target===target;
  if(!supported){
   $('probeSettings').hidden=false;$('probeSummary').textContent=restartHint;
   $('automation').hidden=true;

   $('routingMode').querySelector('[value="per-back"]').disabled=true;
  }
  templates(s.templates);fill(s.settings);renderState(s);
  initialized=true;
  $('preview').disabled=$('generate').disabled=false;
  $('categories').hidden=false;


  setupDetails();
 }finally{$('main').inert=false;}
 if(initialized&&supported)setInterval(async()=>{
  if(document.hidden||pending||polling||actionPending||previewing||generating)return;
  polling=true;
  try{await refreshState();}catch(e){$('autoError').textContent=msg('export.statusRefreshFailed')+e.message;}finally{polling=false;}
 },30000);
}


function setupDetails(){
 let loading;
 // Rank and pin controls share one snapshot. No inventory fetch on landing.
 async function inventory(){
  if(snapshot&&snapshot.settings.window===$('window').value&&
    (!draft.tree||snapshot.inventoryDays===draft.filters?.days&&snapshot.settings.format===draft.format))return;
  loading??=(async()=>{
   if(dirty)await save();
   const p=await (await api('export-preview',{inventory:true})).json();
   members=p.members;snapshot=p;tools?.preview(p);
  })().finally(()=>{loading=null;});
  await loading;
 }
 function refreshChoices(){
  clearTimeout(inventoryTimer);
  inventoryTimer=setTimeout(async()=>{
   if(!$('nodes').open||generating||previewing)return;
   try{
    await loading;snapshot=null;
    await inventory();renderEditor(snapshot,true);
   }catch(e){fail(e);}
  },650);
 }
 if(typeof selectionEditor==='function'){
  treeUI=selectionEditor({ordinary,draft:()=>draft,client:()=>capability,changed,refresh:refreshChoices,policyOptions:addPolicyOptions});
  $('useTree').onclick=()=>{
   const s=collect();
   if(!confirm(msg('export.followAllEligibleItemsDynamicallyThisResets')))return;
   Object.assign(s,{tree:newSelection(),filters:s.filters??emptyFilter(),pinPairs:[],pinFronts:[],pinBacks:[],excludeFronts:[],excludePairs:[],excludeBacks:[],
    mode:'follow',groupScope:'all',selectedBacks:[],pathRules:{},fixedPairs:[]});
   if(ordinary)Object.assign(s,{selectionMode:capability.single?'global':'region',regionRules:{},manualNodes:[]});
   else Object.assign(s,{guided:true,routingMode:'per-back',independent:true,scope:'pool'});
   snapshot=null;fill(s);changed();$('rankDetails').open=true;refreshChoices();
  };
  for(const id of ['allowNewAdmissions','verifiedOnly','groupScope','fixedBack','exitMode','outputFormat','rankWindow']){
   $(id).addEventListener('change',refreshChoices);
  }
  renderEditor(snapshot);
 }
 for(const id of ['nodes','rankDetails','pins','legacyOverrides','businessPanel','review']){
  $(id).ontoggle=async()=>{
   if(!$(id).open||generating)return;
   try{
    if(id==='review'){
     if(!previewData)await preview({saveDraft:dirty});
     return;
    }
    if(id==='nodes'&&!draft.tree&&(ordinary||draft.exitMode!=='fixed'&&!capability.single))return;
    if(id==='businessPanel')tools?.renderBusiness();
    await inventory();
    if(id==='rankDetails'||id==='nodes')renderEditor(snapshot,true);
    if(id==='pins')renderMembers();
    if(id==='legacyOverrides')renderPolicyOverrides();
   }catch(e){fail(e);}
  };
 }
 $('exitMode').addEventListener('change',()=>inventory().catch(fail));
 $('choosePairs').addEventListener('click',()=>{
  $('nodes').open=$('rankDetails').open=true;
  $('rankDetails').scrollIntoView?.({block:'nearest'});
 });
 $('rankWindow').addEventListener('change',()=>{
  if(!treeUI&&$('rankDetails').open)inventory().then(()=>renderEditor(snapshot)).catch(fail);
 });
 $('groupScope').addEventListener('change',()=>{
  if(draft.groupScope==='custom')$('rankDetails').open=true;
 });
 $('defaults').onclick=async()=>{
  if(!tools?.checkEdit()||!confirm(msg('export.resetTheDraftAndScheduleToRecommended')))return;
  try{
   const base=initial.recommended;
   const locked=initial.lastAt&&registry[target].native&&registry[target].nodes&&initial.lastSettings.format!==base.format;
   if(locked)throw Error(msg('export.thisSubscriptionUsesAFixedNodeFormat'));
   const value=structuredClone(base);
   value.local.secret='';
   snapshot=null;members=[];
   fill(value);tools.formatChanged();
   $('autoEnabled').checked=true;$('autoInterval').value=initial.recommendedSchedule.intervalMinutes;
   $('verifiedSnapshot').checked=false;autoDirty=true;
   for(const panel of document.querySelectorAll('.category'))panel.open=false;
   changed();
  }catch(e){fail(e);}
 };
}
async function showResult(item){
 showingResult=true;
 const {enabled,intervalMinutes,count}=item;
 const c=clientName+' · '+(ordinary?msg('export.singleHopProxy1944')+count+msg('export.nodes'):msg('export.chainProxy1942')+count+msg('export.exits'));
 $('pageTitle').textContent=params.has('success')?msg('export.publishedSuccessfully'):msg('export.subscriptionDetails');
 $('resultName').textContent=profileName;
 $('resultInfo').textContent=(profileName.startsWith(clientName+' · '+(ordinary?msg('export.singleHopProxy'):msg('export.chainProxy')))?c.split(' · ').at(-1):c)+' · '+(enabled?msg('export.every')+intervalMinutes+msg('export.minutes'):msg('export.manualUpdates'));
 $('modify').href=editorURL();
 $('publication').hidden=false;
 $('tutorial').textContent=capability.importMode+msg('export.addTheUrlToYourClientAnd');
 const links=$('resultLinks');
 links.append($('publishedDownload'),$('qrTail'),$('qrPublic'),$('qrClose'));
 $('publishMore').prepend($('publicationStatus'),$('copyLocal').parentElement,$('funnelHelp'));
 $('publication').insertBefore($('qrCanvas'),$('publishMore'));
 if(params.has('reset'))$('publishMore').open=$('resetPanel').open=true;
 await refreshPublication();
}
