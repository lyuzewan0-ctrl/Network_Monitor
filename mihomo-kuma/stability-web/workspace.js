import {openPool} from './pool.mjs';
import {reportLabel,sourceLabel} from './report-labels.mjs';
import {msg,locale,number} from './i18n.mjs';
import {poolFilters,poolTags,initQuality,syncQuality,qualityColumns,qualityCell,qualityControls,qualityMatch,qualityDetails,qualitySettings,resetFilters} from './quality.js';
import {ViewRefresh,loadOrdinary,WindowPreview} from './view-refresh.mjs';
import {initializeAppearance,tableColumns,exitReputation} from './presentation.mjs';
import {createComparison} from './subscription-comparison.mjs';
initializeAppearance();
'use strict';
import {fieldNames,valueNames,textValue,quotaRows,protectionRows,exchangeRows,admissionText,preparationText,preparationProgress,chainExchangeRows,chainMemberPlan,regionLabel,ordinaryRegion,ordinaryExitIP,finalRegion,finalRegionStatus,backRegionSummary,validRegionPath,backRegionPathState,chainWindowText,matrixProgressText} from './presentation.mjs';
const $=id=>document.getElementById(id),E=(tag,text)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;return e;};
const date=v=>v?new Date(v).toLocaleString(locale,{hour12:false}):'—',num=v=>v==null?'—':number(v,2),pct=v=>v==null?'—':num(v*100)+'%';
const adjusted=v=>v==null?'—':number(v,4);
const labels={ordinary:msg('workspace.singleHopMonitoring'),chain:msg('workspace.chainMonitoring'),subscriptions:msg('workspace.subscriptions'),history:msg('workspace.history')};
const statusNames={success:msg('presentation.success'),timeout:msg('presentation.timeout'),connection_failure:msg('presentation.connectionFailed'),http_status:msg('workspace.unexpectedStatus'),collection_error:msg('presentation.collectionError'),missing:msg('presentation.missing'),paused:msg('presentation.paused'),service_stop:msg('workspace.collectionStopped'),current_member:msg('presentation.currentChainMember'),cooldown:msg('presentation.coolingDown'),ordinary_unqualified:msg('workspace.singleHopResultsOrCurrentVersionIneligible'),recheck_failed:msg('workspace.admissionRecheckFailed'),front_screen:msg('presentation.entryScreeningHistory'),back_screen:msg('presentation.exitObservation'),steady:msg('presentation.steadyStateMatrix')};
const state={view:location.pathname==='/chain'?'chain':location.pathname==='/subscriptions'?'subscriptions':location.pathname==='/history'?'history':'ordinary',rotation:null,analysis:null,chain:null,subscriptions:null,selected:new Set(),verification:'all',rows:[],filtered:[],columns:[],sort:null,paused:false,busy:false,older:[],cursor:null};
function readPreferences(key){
 try{const v=JSON.parse(localStorage.getItem(key));if(v&&typeof v==='object'&&!Array.isArray(v))return v;}catch{}
 return {};
}
const previousColumns=readPreferences('network-monitor-columns');
const columnChoices=readPreferences('network-monitor-columns-v2');
function saveColumns(key,changes){
 columnChoices[key]=changes;
 try{localStorage.setItem('network-monitor-columns-v2',JSON.stringify(columnChoices));}catch{}
 state.sort=null;
 render();
}
function chooseColumns(view,scope,cols=state.columns){
 const key=view+'-'+scope,choices=columnChoices[key]??{};
 const visible=tableColumns(cols.map(c=>c.key),view,scope,$('score').value,choices,previousColumns[key]);
 const opts=$('column-options');
 // Keep keyboard focus and scroll position while the dashboard refreshes.
 const signature=JSON.stringify([key,cols.map(c=>[c.key,c.title]),visible]);
 if(opts.dataset.signature!==signature){
  opts.dataset.signature=signature;
  opts.replaceChildren();
  for(const col of cols){
   const label=E('label'),check=checkbox(visible.includes(col.key));
   check.disabled=col.key==='name';
   check.onchange=()=>{
    const scroll=opts.parentElement.scrollTop;
    saveColumns(key,{...columnChoices[key],[col.key]:check.checked});
    opts.parentElement.scrollTop=scroll;
    opts.querySelectorAll('input')[cols.indexOf(col)]?.focus({preventScroll:true});
   };
   label.append(check,document.createTextNode(col.title));opts.append(label);
  }
 }
 $('reset-columns').onclick=()=>saveColumns(key,{reset:true});
 return visible.map(k=>cols.find(col=>col.key===k));
}
const help=$('explanation');
function closeHelp(){help.open=false;help.querySelector('summary').focus();}
$('close-help').onclick=closeHelp;
help.ontoggle=()=>{help.querySelector('summary').textContent=help.open?msg('workspace.hideDetails'):msg('workspace.showDetails');};
for(const menu of [$('columns'),$('tools'),$('quality-filter'),help]){
 document.addEventListener('click',event=>{if(!menu.contains(event.target)||event.target.closest('#tools button'))menu.open=false;});
 menu.addEventListener('keydown',event=>{if(event.key==='Escape'&&menu.open){event.stopPropagation();menu.open=false;menu.querySelector('summary').focus();}});
}
async function request(url,input,signal){const r=await fetch(url,input===undefined?{signal}:{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});if(!r.ok){const v=await r.json().catch(()=>({}));throw Error(v.error??msg('workspace.serviceUnavailable1096'));}return r;}
const json=async(url,input,signal)=>(await request(url,input,signal)).json();
function fail(e){$('error').hidden=false;$('error').textContent=e.message==='GEO_PREVIEW_CHANGED'?msg('workspace.membershipOrVerificationChangedPreviewAgain'):e.message;}
function options(id,values){const prior=$(id).value;$(id).replaceChildren(...values.map(([value,label])=>new Option(label,value)));if(values.some(v=>v[0]===prior))$(id).value=prior;}
let diagnosticRequest;
function closePanel(){diagnosticRequest?.abort();$('detail').hidden=true;}
function panel(title){diagnosticRequest?.abort();$('detail-title').textContent=title;$('detail-body').replaceChildren();$('detail').hidden=false;$('detail').scrollTop=0;return $('detail-body');}
function fields(root,data){const dl=E('dl');for(const [k,v]of Object.entries(data)){dl.append(E('dt',k),E('dd',v??'—'));}root.append(dl);}
function compactTable(root,rows){
 if(!rows?.length){root.append(E('p',msg('workspace.noRecordsYet')));return;}
 const wrap=E('div'),table=E('table'),head=E('thead'),body=E('tbody'),keys=[...new Set(rows.flatMap(Object.keys))];wrap.className='compact-table';
 const tr=E('tr');keys.forEach(k=>tr.append(E('th',k)));head.append(tr);
 for(const row of rows){const tr=E('tr');for(const k of keys){const td=E('td'),value=row[k];td.append(value instanceof Node?value:document.createTextNode(value??'—'));tr.append(td);}
  body.append(tr);}
 table.append(head,body);wrap.append(table);root.append(wrap);
}
function dataView(root,data){
 if(data==null){root.append(E('p',msg('workspace.noRecordsYet')));return;}
 if(typeof data!=='object'){root.append(E('p',textValue('',data)));return;}
 if(Array.isArray(data)){
  if(!data.length){root.append(E('p',msg('workspace.noRecordsYet')));return;}
  if(data.every(v=>v==null||typeof v!=='object')){root.append(E('p',data.map(v=>textValue('',v)).join(' / ')));return;}
  const keys=[...new Set(data.flatMap(n=>n&&typeof n==='object'?Object.keys(n):[]))].filter(k=>fieldNames[k]);
  const preferred=['name','at','detected_at','kind','status','reason','riskScore','samples','ip','region','verified','node','provedAt','host','coreVersion','startedAt','endedAt','coverage','decision'];
  const columns=keys.filter(k=>data.some(n=>n?.[k]!=null&&typeof n[k]!=='object')).sort((a,b)=>(preferred.includes(a)?preferred.indexOf(a):99)-(preferred.includes(b)?preferred.indexOf(b):99)).slice(0,5);
  compactTable(root,data.map((n,i)=>{const row=Object.fromEntries(columns.map(k=>[fieldNames[k],['status','state','kind','verified'].includes(k)?badge(textValue(k,n?.[k]),n?.[k]):textValue(k,n?.[k])]));const d=E('details');d.append(E('summary',msg('workspace.evidence')+(i+1)));d.addEventListener('toggle',()=>{if(d.open&&!d.dataset.loaded){d.dataset.loaded='1';dataView(d,n);} });row[msg('workspace.supportingEvidence')]=d;return row;}));return;
 }
 const label=k=>k==='current'&&typeof data[k]==='boolean'?msg('workspace.currentlyValid'):fieldNames[k]??(/^(?:[A-Z]{2}|OTHER)$/.test(k)?k+msg('workspace.region'):null);const entries=Object.entries(data).filter(([k])=>label(k)),plain=entries.filter(([,v])=>v==null||typeof v!=='object');
 fields(root,Object.fromEntries(plain.map(([k,v])=>[label(k),textValue(k,v)])));
 for(const [k,v]of entries.filter(([,v])=>v!=null&&typeof v==='object')){const d=E('details');d.append(E('summary',label(k)+(Array.isArray(v)?msg('workspace.records1089', {v0: v.length}):'')));d.addEventListener('toggle',()=>{if(d.open&&!d.dataset.loaded){d.dataset.loaded='1';dataView(d,v);}});root.append(d);}
}
function showData(root,title,data){root.append(E('h3',title));dataView(root,data);}
function diagnosticRaw(root,data){const d=E('details');d.className='raw-diagnostic';d.append(E('summary',msg('workspace.rawJsonDiagnosticsOnly')));d.addEventListener('toggle',()=>{if(d.open&&!d.dataset.loaded){d.dataset.loaded='1';d.append(action(msg('workspace.copyRawJson'),async()=>{await navigator.clipboard.writeText(JSON.stringify(data,null,2));$('message').textContent=msg('workspace.diagnosticJsonCopied');}),E('pre',JSON.stringify(data,null,2)));}});root.append(d);}
function qualityForecast(root,pool){
 const box=section(root,msg('workspace.downloadQualityRotationPreview'));
 box.addEventListener('toggle',async()=>{
  if(!box.open)return;
  const body=E('div',msg('workspace.loadingCurrentMembers'));
  box.querySelector('div')?.remove();box.append(body);
  try{
   const q=await json('/api/rules?forecast='+pool);
   if(!q){body.textContent=msg('workspace.noMonitoredNodesYet');return;}
   const mode={auto:msg('workspace.automaticRotation'),preview:msg('workspace.simulationOnly'),off:msg('workspace.off')}[q.mode];
   body.textContent=mode+msg('workspace.every')+q.settings.interval+msg('workspace.daysLookBack')+q.settings.window+msg('workspace.daysMinimum')+q.settings.samples+msg('workspace.validSpeedTests')+
    msg('workspace.capacity')+q.capacity+' × '+q.settings.percent+msg('workspace.thisRound')+q.count+msg('workspace.slots')+
    (q.next?msg('workspace.nextEvaluation')+(q.due?msg('presentation.due'):date(q.next))+msg('punctuation.stop'):'')+(reportLabel(q.error??q.hold??q.note)??'');
   if(q.mode==='off')return;
   if(!q.rows.length){body.append(E('p',msg('workspace.noReplacementsAvailable')));return;}
   compactTable(body,q.rows.map(n=>({[msg('presentation.expectedToLeave')]:n.name,[msg('node_filter.downloadQualityScore')]:num(n.score),[msg('presentation.validSpeedTests')]:n.tests,
    'P20 Mbps':num(n.p20),[msg('node_filter.downsideDeviationCv')]:pct(n.downsideCV),[msg('presentation.expectedToJoin')]:n.replacement})));
   body.append(E('p',msg('workspace.estimateBasedOnCurrentMembersEligibilityWill')));
  }catch{body.textContent=msg('workspace.couldNotLoadTheDownloadQualityRotation');}
 });
 return box;
}
function planning(root,r){
 qualityForecast(root,'ordinary');
 root.append(E('h3',msg('workspace.admissionAndExitVerification')),E('p',preparationProgress(r)),E('p',msg('workspace.initialAdmissionAndBackfillUseFifoOrder')));
 compactTable(section(root,msg('presentation.regionalQuota')),quotaRows(r.regions));
 compactTable(section(root,msg('workspace.protectionCriteria')),protectionRows(r));
 root.append(E('h3',msg('presentation.expectedToLeave')));compactTable(root,exchangeRows(r,'outgoing'));
 root.append(E('h3',r.preview.kind==='vacancy'?msg('workspace.expectedBackfillNextRound'):r.preview.incomingTentative?msg('workspace.proposedAdmissionsTentative'):msg('presentation.expectedToJoin')));if(r.preview.forecastNote)root.append(E('p',reportLabel(r.preview.forecastNote)));compactTable(root,exchangeRows(r,'incoming'));
 if(r.preview.incomingTentative&&!r.preview.incoming.length)root.append(E('p',msg('workspace.regionalLimitsOrCooldownsPreventAnyCandidates')));
 root.append(E('p',msg('workspace.currentPlan')+textValue('reason',r.preview.reason??msg('workspace.eligibleWaitingForAScheduledRound'))+msg('workspace.timingIsApproximateQuotasAndExclusionsAre')));
 const waiting=r.active.filter(n=>!n.admissionVerified);
 if(r.geolocation.enabled)compactTable(section(root,msg('workspace.activeNodesAwaitingVerification')+waiting.length+msg('punctuation.close')),waiting.map(n=>({[msg('presentation.node')]:n.name,[msg('presentation.advertisedRegion')]:regionLabel(n.labeledRegion),[msg('presentation.verificationStatus')]:n.lookup?.queued?msg('workspace.queuedOrVerifying'):n.lookup?.error?msg('workspace.waitingToRetry'):msg('workspace.waitingForBackgroundVerification'),[msg('workspace.lastAttempt')]:date(n.lookup?.lastAttemptAt),[msg('presentation.lastFailure')]:n.lookup?.error?textValue('error',n.lookup.error):'—'})));
 evidence(root,msg('workspace.whyRegionExplorationWasDeferred'),r.preview.deferred);evidence(root,msg('workspace.whyCandidatesWereSkipped'),(r.preview.incomingTentative?r.preview.forecastSkipped??[]:r.preview.skipped??[]).map(n=>({...n,name:r.queue.find(q=>q.key===n.key)?.name??n.key})));
}
function chainPlanning(root,r){
 qualityForecast(root,'chain');
 const p=r.preview;if(!p)return;
 root.append(E('h3',msg('workspace.plannedEntryAndExitRotations')),E('p',matrixProgressText(r)),E('p',reportLabel(p.waitingReason)+msg('workspace.timesAreLowerBoundsOnlyTheFinal')));
 for(const [axis,label] of [['fronts',msg('presentation.entry')],['backs',msg('presentation.exit')]]){
  root.append(E('h3',label+msg('workspace.planDetails')),E('p',reportLabel(p[axis].note)));
  for(const [side,title] of [['incoming',msg('presentation.expectedToJoin')],['outgoing',msg('presentation.expectedToLeave')],['retained',msg('presentation.likelyToStay')]]){
   const rows=chainExchangeRows(p,axis,side);
   if(rows.length)compactTable(section(root,label+' · '+title+msg('punctuation.open')+rows.length+msg('punctuation.close')),rows);
  }
  if(p[axis].candidates.length){const d=E('details');d.append(E('summary',msg('workspace.candidatesForSelection', {v0: label, v1: p[axis].candidates.length})));compactTable(d,chainExchangeRows(p,axis,'candidates'));root.append(d);}
 }
}
function badge(text,status){
 const e=E('span',text);
 const tone=['connection_failure','collection_error','timeout','service_stop','missing','http_status','failed'].includes(status)?'bad':
 ['pending','observing','cooldown','ordinary_unqualified','expired','outgoing'].includes(status)?'wait':
 ['verified','success','eligible','ranked','available'].includes(status)?'good':'';
 e.className='badge '+tone;return e;
}
let treeUI,manageTree;
function setup(){
 manageTree=null;
 $('subscription-comparison').hidden=true;
 $('tree-help').hidden=$('quality-runs').hidden=true;
 if(state.view==='subscriptions')$('stop').hidden=true;
 $('tree-board').hidden=true;$('table-wrap').hidden=false;$('columns').hidden=false;
 $('quality-strip').hidden=$('quality-filter').hidden=$('quality-window').hidden=true;
 $('settings').disabled=true;$('diagnostics').disabled=true;
 for(const a of document.querySelectorAll('nav a')){a.removeAttribute('aria-current');if(a.dataset.view===state.view)a.setAttribute('aria-current','page');}
 $('settings').textContent=msg('workspace.monitorSettings');$('window').disabled=false;$('chain-rank-label').hidden=true;$('chain-window-note').hidden=true;$('more-history').hidden=true;
 $('title').textContent=labels[state.view];const ordinary=state.view==='ordinary',chain=state.view==='chain',history=state.view==='history';
 $('pool-manage').hidden=!ordinary&&!chain;$('focus-settings').hidden=!chain;$('back-filter').hidden=true;
 $('risk-help').hidden=!ordinary&&!chain;
 $('search').placeholder=history?msg('workspace.eventOrBatch'):state.view==='subscriptions'?msg('presentation.sourceName'):msg('workspace.nodeExitIpOrRegion');
 $('ordinary-command').hidden=!ordinary;$('window-label').hidden=!ordinary&&!chain;$('score-label').hidden=!ordinary;$('settings').hidden=!ordinary&&!chain;
 $('batch-label').hidden=!history;$('diagnostics').hidden=false;
 if(ordinary)options('scope',[['active',msg('workspace.currentlyMonitored')],['queue',msg('workspace.candidateQueue')],['all',msg('workspace.monitoredAndCandidates')],['ranked',msg('node_filter.ranked')],['observing',msg('workspace.observation')],['unstable',msg('workspace.atLeast2ConsecutiveFailures')]]);
 if(chain)options('scope',[['tree',msg('workspace.groupByExit')],['combinations',msg('workspace.allPairs')],['fronts',msg('workspace.entrySummary')],['backs',msg('workspace.exitSummary')],['plan',msg('workspace.rotationPreview')],['fifo',msg('workspace.entryQueue')]]);
 if(chain){
  const group=E('optgroup');group.label=msg('workspace.manageRotation');
  group.append(...Array.from($('scope').options).slice(4));$('scope').append(group);
 }
 if(history)options('scope',[['rotation',msg('workspace.singleHopRotations')],['batches',msg('workspace.pastChainBatches')],['frozen',msg('presentation.frozenEntryHistory')],['events',msg('workspace.chainRotations')],['runs',msg('workspace.speedTestRuns')],['archive',msg('workspace.speedHistoryRemovedNodesAndOlderVersions')]]);
 if(state.view==='subscriptions'){options('scope',[['all',msg('workspace.allSources')],['enabled',msg('presentation.enable')],['disabled',msg('workspace.disabled')]]);}
}
function column(key,title,value=key,format=v=>v??'—'){return {key,title,value:typeof value==='function'?value:r=>r[value],format};}
const c=column;
function exitFor(target){const e=state.chain?.exits?.find(e=>e.key===target.key&&e.version===target.configVersion);return e?{...e,current:!e.manualExcluded&&e.verified&&state.chain.now>=e.at&&state.chain.now-e.at<state.chain.settings.exitEveryMs}:null;}
const chainForecast=qualityForecast($('main'),'chain');
$('table-wrap').before(chainForecast);
function build(){
 const r=state.rotation,a=state.analysis,ch=state.chain,scope=$('scope').value;
 chainForecast.hidden=state.view!=='chain'||scope!=='plan';
 if(chainForecast.hidden)chainForecast.open=false;
 $('notice').textContent='';
 $('notice').hidden=true;
 const notice=message=>{if(message){$('notice').textContent=message;$('notice').hidden=false;}};
 if(state.view==='ordinary'&&r&&a){
  const scores=new Map([...a.ranked,...a.unstable,...a.insufficient].map(n=>[n.key,n]));const incoming=new Set(r.preview.incoming.map(n=>n.key));
  state.rows=[...r.active.map(n=>({...n,...scores.get(n.key),role:'active'})),...r.queue.map(n=>({...n,role:'queue'}))].map(n=>({...n,
   verified:n.admissionVerified??Boolean(n.lookup?.verified),source:n.sourceName??msg('workspace.originalConfiguration'),ip:n.lookup?.ip??'—',
   admission:n.role==='active'?msg('workspace.monitoring'):incoming.has(n.key)?(r.preview.kind==='vacancy'?msg('workspace.expectedBackfill'):r.preview.incomingTentative?msg('workspace.likelyToJoinTentative'):msg('presentation.expectedToJoin')):msg('workspace.candidateQueued'),
   basis:{manual:msg('presentation.manuallyAssigned'),calibration:msg('presentation.adjustedUsingPriorVerification'),lookup:msg('workspace.validLookup'),label:msg('workspace.fromName')}[n.regionBasis]??msg('workspace.fromName')}));
  state.rows=state.rows.filter(n=>scope==='all'||scope==='active'&&n.role==='active'||scope==='queue'&&n.role==='queue'||scope==='ranked'&&n.role==='active'&&n.rankingEligible||scope==='observing'&&n.role==='active'&&!n.rankingEligible||scope==='unstable'&&n.role==='active'&&n.strictUnstable);
  options('source',[['all',msg('workspace.allSources')],...[...new Map([...r.active,...r.queue].map(n=>[n.sourceId??'',n.sourceName??msg('workspace.originalConfiguration')]))]]);
  options('region',[['all',msg('workspace.allRegions')],...[...new Set([...r.active,...r.queue].map(n=>n.effectiveRegion))].sort().map(v=>[v,v])]);
  state.columns=[c('name',msg('workspace.nodeName')),c('admission',msg('workspace.monitoringAdmission'),r=>r.admission,badge),c('source',msg('node_filter.source')),c('position',msg('workspace.queueOrder')),c('preparation',msg('presentation.automaticVerification'),n=>n.preparation?preparationText(n):r.geolocation.enabled?msg('presentation.verifyInTheBackgroundAfterAdmission'):msg('presentation.verificationDisabled'),badge),c('ip',msg('presentation.verifiedExitIp'),ordinaryExitIP),c('exitRegion',msg('presentation.verifiedExitRegion'),ordinaryRegion),c('effectiveRegion',msg('presentation.quotaRegion'),r=>regionLabel(r.effectiveRegion)),c('basis',msg('presentation.regionSource')),c('verification',msg('presentation.verificationStatus'),r=>r.lookup?.error?msg('workspace.lastFailure')+(r.verified?msg('workspace.validHistory'):msg('presentation.pendingVerification')):r.verified?msg('node_filter.verified'):r.lookup?.queued?msg('workspace.queuedForVerification'):msg('presentation.pendingVerification'),badge),c('rank',msg('workspace.eligibilityBadges'),r=>r.role==='queue'?msg('workspace.historyInDetails'):r.rankingEligible?msg('node_filter.ranked'):msg('workspace.observation'),badge),c('riskScore',msg('node_filter.riskScore'),r=>r.role==='queue'?null:r.riskScore,num),c('failureRate',msg('node_filter.failureRate'),'failureRate',pct),c('timeoutRate',msg('node_filter.timeoutRate'),'timeoutRate',pct),c('manualExcluded',msg('presentation.manuallyExcludedSamples')),c('exclusionActive',msg('workspace.ongoingExclusion'),r=>r.exclusionActive?msg('workspace.excluded'):'—'),c('samples',msg('presentation.validSamples')),c('coverage',msg('workspace.windowCoverage'),r=>r.coverage?.ratio,pct),c('currentState',msg('presentation.lastCheck'),r=>r.role==='queue'?'—':statusNames[r.currentState]??msg('workspace.noChecksYet'),badge),c('p95',msg('workspace.p95OnSuccessMs'),'p95',num),c('verifiedAt',msg('presentation.verifiedAt'),r=>r.lookup?.verifiedAt,date),c('enteredAt',msg('workspace.currentAdmission'),'enteredAt',date)];
  const order=scope==='queue'?['name','admission','position','preparation','ip','exitRegion','effectiveRegion','basis','verification']:['name','rank','riskScore','failureRate','p95','samples','coverage','ip','exitRegion','verification','effectiveRegion','basis'];state.columns.sort((a,b)=>(order.indexOf(a.key)<0?99:order.indexOf(a.key))-(order.indexOf(b.key)<0?99:order.indexOf(b.key)));
  $('summary').textContent=msg('workspace.monitoringCandidates', {v0: r.active.length, v1: r.capacity, v2: r.queue.length, v3: r.poolMode==='manual'?msg('pool.manual'):r.enabled?msg('workspace.nextRotation1013')+date(r.nextDue):msg('presentation.rotationPaused')});
  if(a.collection?.ok===false)notice(msg('workspace.collectionErrorCheckDiagnostics'));
  $('note').textContent=preparationProgress(r)+msg('workspace.vacanciesFilledByAdvertisedRegionAndFifo')+(Object.entries(r.regionRules).filter(([,v])=>v.enabled).map(([k,v])=>k+' '+v.limit).join(' / ')||msg('workspace.unset'));
 }else if(state.view==='chain'&&ch?.batch){
  if(scope==='tree'&&!treeUI){$('scope').value='combinations';return build();}
  showBackChoices(ch,scope);
  if(ch.poolMode==='manual')notice(msg('pool.manualHint'));
  const targets=ch.batch.targets,ev=ch.ranking??ch.evaluation;
  $('chain-rank-label').hidden=!['tree','combinations','fronts','backs'].includes(scope);$('window').disabled=['plan','fifo'].includes(scope);
  if(scope==='plan'){
   state.rows=['fronts','backs'].flatMap(axis=>['incoming','outgoing','retained','candidates'].flatMap(side=>(ch.preview?.[axis]?.[side]??[]).map(n=>({...n,axis:axis==='fronts'?msg('presentation.entry'):msg('presentation.exit'),plan:chainMemberPlan(ch.preview,axis,n.key)}))));
   state.columns=[c('name',msg('presentation.node')),c('axis',msg('workspace.type')),c('plan',msg('workspace.rotationOutlook'),n=>n.plan.planLabel,badge),c('decision',msg('presentation.reason')),c('verification',msg('presentation.verificationStatus')),c('notBefore',msg('workspace.earliestEstimate'),'notBefore',date),c('waitingReason',msg('presentation.waitingFor')),c('verifiedAt',msg('presentation.verifiedAt'),'verifiedAt',date),c('retryAt',msg('presentation.earliestRecheck'),'retryAt',date)];
  }else if(scope==='fifo'){
   state.rows=(ch.frontQueue??[]).map(n=>({...n,plan:chainMemberPlan(ch.preview,'fronts',n.key),status:statusNames[n.skipReason]??msg('workspace.waitingForRecheckInSequence')}));
   state.columns=[c('name',msg('workspace.entryNode')),c('position',msg('workspace.queueOrder')),c('plan',msg('workspace.rotationOutlook'),n=>n.plan?.planLabel??msg('workspace.nextCandidates'),badge),c('status',msg('workspace.selectionStatus'),'status',badge),c('verification',msg('workspace.admissionRecheck'),n=>n.plan?.verification),c('enteredAt',msg('workspace.currentSingleHopAdmission'),'enteredAt',date)];
  }else if(scope==='combinations'||scope==='tree'){
   state.rows=ev.targets.filter(n=>scope==='tree'||!$('back-choice').value||n.backKey===$('back-choice').value).map(n=>{const t=targets.find(t=>t.key===n.key),exit=exitFor(t);return {...n,exit,version:t.configVersion,exitStatus:exit?.current?msg('workspace.pathVerified'):exit?.verified?msg('presentation.verificationExpired'):exit?msg('presentation.pathVerificationFailed'):msg('workspace.pathPending')};});
   state.columns=[c('name',msg('workspace.pairPath')),c('rank',msg('workspace.scoringEligibility'),r=>r.rankingEligible?msg('node_filter.ranked'):msg('workspace.observation'),badge),c('riskScore',msg('node_filter.riskScore'),'riskScore',num),c('failureRate',msg('node_filter.failureRate'),'failureRate',pct),c('manualExcluded',msg('presentation.manuallyExcludedSamples')),c('exclusionActive',msg('workspace.ongoingExclusion'),r=>r.exclusionActive?msg('workspace.excluded'):'—'),c('samples',msg('presentation.validSamples')),c('coverage',msg('workspace.coverage'),r=>r.coverage?.ratio,pct),c('exitIP',msg('workspace.finalExitIp998'),r=>r.exit?.ip),c('exitRegion',msg('workspace.finalExitRegion'),r=>finalRegion(r.exit)),c('regionStatus',msg('presentation.regionVerification'),r=>finalRegionStatus(r.exit),badge),c('regionQueriedAt',msg('presentation.regionLookupTime'),r=>r.exit?.regionQueriedAt,date),c('exitStatus',msg('workspace.pathStatus'),'exitStatus',badge),c('exitAt',msg('workspace.pathVerifiedAt'),r=>r.exit?.at,date),c('p95',msg('workspace.p95OnSuccessMs'),'p95',num)];
  }else{
   const axis=scope==='fronts'?'frontKey':'backKey';state.rows=ev[scope].map(n=>{
    const paths=targets.filter(t=>t[axis]===n.key).map(t=>({name:t.name,exit:exitFor(t)}));
    return {...n,plan:chainMemberPlan(ch.preview,scope,n.key),verifiedPaths:paths.filter(p=>p.exit?.current).length,...(scope==='backs'?{regionPaths:paths,regionSummary:backRegionSummary(paths)}:{})};
   });
   state.columns=[c('name',scope==='fronts'?msg('workspace.entryNode'):msg('workspace.exitNode')),c('rank',msg('workspace.scoringEligibility'),r=>r.rankingEligible?msg('node_filter.ranked'):msg('workspace.observation'),badge),c('plan',msg('workspace.rotationOutlook'),n=>n.plan?.planLabel??msg('workspace.keepObserving'),badge),c('adjustedRisk',msg('presentation.partnerAdjustedRisk'),'adjustedRisk',adjusted),c('riskScore',msg('workspace.equalWeightPartnerRisk'),'riskScore',num),c('adjustedExcluded',msg('presentation.partnerRelatedIncidents')),c('commonRounds',msg('presentation.sharedAnomalyRoundsAttributedToThisNode')),c('failureRate',msg('workspace.meanPartnerFailureRate'),'failureRate',pct),c('verifiedPaths',msg('presentation.verifiedPairs'),r=>`${r.verifiedPaths} / ${r.partners}`),c('covered',msg('workspace.qualifiedPartners'),r=>`${r.coveredPartners} / ${r.partners}`),c('samples',msg('workspace.samples991')),c('coverage',msg('workspace.minimumWindowCoverage'),'coverage',pct),c('p95',msg('workspace.pairP95Ms'),'p95',num)];
   if(scope==='backs')state.columns.splice(1,0,c('exitRegion',msg('presentation.verifiedExitRegion'),r=>r.regionSummary.label));
  }
  if(['tree','combinations','fronts','backs'].includes(scope)){
   const filter=$('chain-rank').value,all=state.rows;state.rows=all.filter(n=>filter==='all'||(filter==='ranked'?n.rankingEligible:!n.rankingEligible));
   for(const n of state.rows){n.windowStart=ev.windowStart;n.windowEnd=ev.windowEnd;}
   state.columns.push(c('windowStart',msg('workspace.windowStarts'),'windowStart',date),c('windowEnd',msg('workspace.windowEnds'),'windowEnd',date));
   $('chain-window-note').textContent=chainWindowText(ch)+msg('workspace.rankedObserving', {v0: all.filter(n=>n.rankingEligible).length, v1: all.filter(n=>!n.rankingEligible).length});
   if(['fronts','backs'].includes(scope)&&ev.partnerPolicy)$('chain-window-note').textContent+=msg('workspace.eachListSortsByAdjustedRiskLowest');
   if(scope==='backs')$('chain-window-note').textContent+=msg('workspace.exitRegionsReflectTheLatestValidChecks');
  }else $('chain-window-note').textContent=msg('workspace.rotationRespectsTheCurrentBatchObservationPeriod');
  $('chain-window-note').hidden=false;
  $('summary').textContent=[ch.batch.fronts.length+msg('workspace.entries'),ch.batch.backs.length+msg('workspace.exits'),targets.length+msg('workspace.pairs'),reportLabel(ch.reason)??statusNames[ch.phase]].filter(Boolean).join(' · ');
  if(ch.state==='stopped')notice(msg('workspace.chainCollectorStopped'));
  else if(ch.round?.error||ch.sourceError)notice(msg('workspace.collectorOrSourceIssueCheckDiagnostics'));
  else if(scope==='plan')notice(reportLabel(ch.preview?.waitingReason));
  else if(['fronts','backs'].includes(scope)&&ch.preview?.kind==='steady'&&!ch.evaluation.decisionExclusionHold){
   const plan=ch.evaluation.rotation;
   if(plan&&(!plan.outFront||!plan.outBack))notice(msg('workspace.expected')+(plan.outFront?msg('workspace.rotateEntriesOnly'):msg('workspace.rotateExitsOnly'))+msg('workspace.reviewAtExpiry'));
  }
  $('note').textContent=scope==='plan'?[ch.preview?.fronts.note,ch.preview?.backs.note].map(reportLabel).join(' '):matrixProgressText(ch)+msg('workspace.seeTheRotationPreviewAndRotationSettings');
 }else if(state.view==='subscriptions'&&state.subscriptions){
  state.rows=state.subscriptions.sources.filter(n=>scope==='all'||scope==='enabled'&&n.enabled||scope==='disabled'&&!n.enabled).map(n=>({...n,key:n.id,displayStatus:sourceLabel(n),displayUrl:({webshare:msg('source.webshare'),saved:msg('source.saved'),unconfigured:msg('source.unconfigured')})[n.urlKind]??reportLabel(n.urlMasked)}));
  state.columns=[c('name',msg('workspace.subscriptionSources')),c('kind',msg('workspace.purpose'),r=>r.kind==='front'?msg('workspace.singleHopEntry'):msg('presentation.exit')),c('enabled',msg('presentation.enable'),r=>r.enabled?msg('presentation.enable'):msg('workspace.disabled')),c('count',msg('workspace.nodes')),c('status',msg('workspace.updateStatus'),'displayStatus',badge),c('error',msg('workspace.lastError')),c('intervalMinutes',msg('workspace.intervalMinutes')),c('lastSuccessAt',msg('presentation.lastSuccess'),'lastSuccessAt',date),c('nextAt',msg('workspace.nextUpdate'),'nextAt',date),c('urlMasked',msg('workspace.subscriptionUrl'),'displayUrl')];
  const failed=state.rows.filter(n=>n.enabled&&n.error).length;
  if(failed)notice(msg('workspace.updateErrorsOnSourcesSelectAName', {v0: failed}));
  $('summary').textContent=state.rows.length+msg('workspace.sources')+state.rows.filter(n=>n.enabled).length+msg('workspace.enabled');
  $('note').textContent=msg('workspace.selectASourceToEditItsSettings');
 }else if(state.view==='history'&&r&&ch){
  $('batch-label').hidden=!['batches','events','frozen'].includes(scope);
  if(scope==='rotation'){state.rows=[...new Map([...r.logs,...state.older].map(n=>[n.id,n])).values()].map(n=>({...n,key:n.id,name:valueNames[n.kind]??n.kind}));state.columns=[c('name',msg('workspace.event')),c('at',msg('presentation.time'),'at',date),c('status',msg('presentation.status'),r=>textValue('status',r.status),badge),c('outgoing',msg('workspace.left'),r=>r.data.outgoing?.map(n=>n.name??n.key).join(' / ')),c('incoming',msg('workspace.joined'),r=>r.data.incoming?.map(n=>n.name??n.key).join(' / ')),c('reason',msg('presentation.reason'),r=>textValue('reason',r.data.reason))];}
  if(scope==='batches'){state.rows=ch.batches.map(n=>({...n,key:n.id,name:date(n.started_at),phase:statusNames[n.phase]??n.phase}));state.columns=[c('name',msg('presentation.startTime'),'started_at',date),c('phase',msg('presentation.phase')),c('ended_at',msg('presentation.endTime'),'ended_at',n=>n?date(n):msg('workspace.inProgress')),c('batchId',msg('presentation.batchId'),'id')];}
  if(scope==='frozen'){state.rows=(ch.frozen?.rows??[]).map(n=>({...n,name:n.name,at:ch.frozen.at}));state.columns=[c('name',msg('workspace.frozenEntriesHistorical')),c('riskScore',msg('workspace.originalRiskScore'),'riskScore',num),c('samples',msg('workspace.originalSamples')),c('at',msg('workspace.frozenAt'),'at',date)];}
  if(scope==='events'){state.rows=ch.logs.map((n,i)=>({...n,key:n.at+'-'+i,name:valueNames[n.kind]??n.kind}));state.columns=[c('name',msg('workspace.chainEvents')),c('at',msg('presentation.time'),'at',date),c('reason',msg('presentation.reason'),r=>textValue('reason',r.reason)),c('batchId',msg('workspace.batch'))];}
  options('batch',[['',msg('workspace.currentBatch')],...ch.batches.map(b=>[b.id,date(b.started_at)+' · '+(statusNames[b.phase]??b.phase)])]);
  $('summary').textContent='';$('note').textContent=msg('workspace.selectARecordForDetailsFrozenEntry');$('more-history').hidden=scope!=='rotation'||!state.cursor;
 }
 qualityColumns(state,scope,c);
 if(state.reputation?.enabled&&(state.view==='ordinary'&&scope!=='queue'||state.view==='chain'&&['combinations','tree'].includes(scope))){
  for(const row of state.rows){
   const result=exitReputation(row,state.reputation);
   row.ipRisk=result?.score??null;
   row.residential=result?.score!=null?result.record.residential:null;
  }
  state.columns.push(c('ipRisk',msg('node_filter.ipRiskScore')));
 }
 render();
}
function filterSummary(){
 const tags=$('filter-tags');tags.replaceChildren();
 const entries=[];
 function add(id,label,initial=''){
  const field=$(id);
  if(field.closest('[hidden]'))return;
  const checked=field.type==='checkbox';
  if(checked?!field.checked:field.value===initial)return;
  const value=field.selectedOptions?.[0]?.textContent??field.value;
  const clear=()=>{
   if(checked)field.checked=false;else field.value=initial;
   if(id==='back-choice')state.selected.clear();
  };
  entries.push(clear);
  const b=action([label,checked?'':value,'×'].filter(Boolean).join(' '),()=>{clear();state.sort=null;build();});
  tags.append(b);
 }
 if(state.view==='ordinary'&&$('scope').value==='queue'){add('source','','all');add('region','','all');}
 add('chain-rank','','all');add('back-choice',msg('presentation.exit'));
 const applied=poolTags(tags,action);add('results',msg('workspace.passedList'));
 const count=applied.count+entries.length;
 const reset=()=>{for(const clear of entries)clear();if(applied.count)applied.clear();state.sort=null;build();};
 $('reset-quality').onclick=reset;
 $('reset-quality').hidden=!count;
 $('quality-filter').querySelector('summary').textContent=count?msg('workspace.filters953')+count+')':msg('workspace.filters');
 if(count>1)tags.append(action(msg('workspace.clearAll'),reset));
}
function render(){
 poolFilters(state);
 const terms=$('search').value.toLowerCase().split(/\s+/).filter(Boolean),ordinary=state.view==='ordinary';
 state.filtered=state.rows.filter(r=>qualityMatch(r)&&terms.every(t=>[r.name,...(r.ruleTags??[]),r.source,r.ip,r.effectiveRegion,r.lookup?.region,r.lookup?.subdivision,r.lookup?.city,r.exit?.ip,r.exit?.region,r.exit?.subdivision,r.exit?.city,r.regionSummary?.label,r.phase,r.batchId,r.id,r.reason].join(' ').toLowerCase().includes(t))&&(!ordinary||($('scope').value!=='queue'||($('source').value==='all'||r.sourceId===$('source').value)&&($('region').value==='all'||r.effectiveRegion===$('region').value))&&(state.verification==='all'||state.verification==='verified'&&r.verified||state.verification==='pending'&&!r.verified||state.verification==='failed'&&r.lookup?.error)));
 const sort=state.sort??(ordinary?{key:$('scope').value==='queue'?'position':$('score').value==='weighted'?'riskScore':$('score').value==='failure'?'failureRate':'timeoutRate',dir:1}:null);
 const sc=state.columns.find(c=>c.key===sort?.key);if(sc)state.filtered.sort((a,b)=>{const av=sc.value(a),bv=sc.value(b);return av==null?(bv==null?0:1):bv==null?-1:(typeof av==='number'&&typeof bv==='number'?av-bv:String(av).localeCompare(String(bv),'zh-CN'))*sort.dir;});
 const useTree=state.view==='chain'&&$('scope').value==='tree'&&!!state.chain?.tree&&!!treeUI;
 $('help-title').textContent=labels[state.view]+' · '+($('scope').selectedOptions?.[0]?.textContent??msg('workspace.currentView'));
 $('tree-help').hidden=!useTree;
 manageTree=null;
 $('tree-board').hidden=!useTree;$('table-wrap').hidden=useTree;$('columns').hidden=false;
 if(useTree){
  $('clear-selection').hidden=true;
  qualityControls('chain','tree');filterSummary();
  const filtering=terms.length>0||$('chain-rank').value!=='all'||state.filtered.length!==state.rows.length;
  $('selection').textContent=filtering?msg('workspace.filtered')+state.filtered.length+msg('workspace.pairsGroupTotalsIncludeAllPaths'):msg('workspace.total')+state.filtered.length+msg('workspace.pairs');
  const options=[c('subdivision',msg('workspace.exitStateProvince')),c('city',msg('workspace.exitCity'))];
  if(state.reputation?.enabled)options.push(c('ipRisk',msg('workspace.exitIpRisk')));
  const display=new Set(chooseColumns('chain','tree',options).map(col=>col.key));
  manageTree=treeUI.renderTree({state,display,report:state.chain,advanced:()=>preferencePanel(),names:backLabels(state.chain),details,write,json,
    rebuild:()=>{if(state.view==='chain'&&state.chain?.batch)build();},exitFor,filtering});
  return;
 }
 const chosen=chooseColumns(state.view,$('scope').value);
 const inlineRank=ordinary&&chosen.some(c=>c.key==='rank');
 const columns=inlineRank?chosen.filter(c=>c.key!=='rank'):chosen;
 const visible=state.filtered.filter(r=>state.selected.has(r.key)).length;
 if(state.view==='subscriptions')renderComparison();
 const tr=E('tr'),selectCell=E('th'),all=checkbox(visible>0&&visible===state.filtered.length);
 all.id='select-all';all.setAttribute('aria-label',msg('workspace.selectAllMatches'));all.title=msg('workspace.selectAllMatches');
 all.indeterminate=visible>0&&visible<state.filtered.length;all.disabled=!state.filtered.length;
 all.onchange=()=>{
  for(const r of state.filtered)if(all.checked)state.selected.add(r.key);else state.selected.delete(r.key);
  render();$('select-all').focus({preventScroll:true});
 };
 selectCell.append(all);tr.append(selectCell);
 for(const col of columns){const th=E('th',col.title+(['speed','medianSpeed'].includes(col.key)?' · '+$('days').selectedOptions[0].textContent:'')+(sort?.key===col.key?(sort.dir===1?' ↑':' ↓'):''));th.tabIndex=0;th.setAttribute('aria-sort',sort?.key===col.key?(sort.dir===1?'ascending':'descending'):'none');const act=()=>{state.sort={key:col.key,dir:state.sort?.key===col.key?-state.sort.dir:['speed','medianSpeed','downloadScore','peak','lastSpeed','lastAt'].includes(col.key)?-1:1};render();};th.onclick=act;th.onkeydown=e=>{if(e.key==='Enter')act();};tr.append(th);}
 if(state.view==='subscriptions')tr.append(E('th',msg('presentation.action590')));
 $('grid').tHead.replaceChildren(tr);
 const body=document.createDocumentFragment();for(const row of state.filtered){const tr=E('tr'),box=E('input');box.type='checkbox';box.checked=state.selected.has(row.key);box.setAttribute('aria-label',msg('workspace.select')+row.name);box.onchange=()=>{box.checked?state.selected.add(row.key):state.selected.delete(row.key);render();};if(box.checked)tr.className='selected';const td=E('td');td.append(box);tr.append(td);
  for(const col of columns){const td=E('td');if(col.key==='name'){const b=E('button',row.name);b.className='name-button';b.title=row.name;b.onclick=()=>details(row);td.append(b);for(const tag of row.ruleTags??[])td.append(badge(tag));if(ordinary&&row.role==='active'&&(inlineRank||!row.rankingEligible))td.append(badge(row.rankingEligible?msg('node_filter.ranked'):msg('node_filter.underObservation'),row.rankingEligible?'ranked':'observing'));if(row.exclusionActive){const tag=badge(msg('workspace.excluded'));tag.classList.add('excluded');td.append(tag);}}else{const value=col.format(col.value(row));td.append(value instanceof Node?value:document.createTextNode(value));}qualityCell(td,col.key,row);tr.append(td);}
  if(state.view==='subscriptions'){
   const actions=E('td');
   const update=action(msg('workspace.updateNow941'),async()=>{
    update.disabled=true;
    try{
     await write('/api/subscriptions/refresh',{id:row.id});
     if(state.view==='subscriptions')$('message').textContent=msg('workspace.updateRequestedFor')+row.name+msg('workspace.checkTheUpdateStatus');
    }
    finally{update.disabled=false;}
   });
   update.setAttribute('aria-label',msg('workspace.updateNow')+row.name);
   actions.append(update,action(msg('workspace.settings'),()=>details(row)));tr.append(actions);
  }
  body.append(tr);
 }if(!state.filtered.length){const tr=E('tr'),td=E('td',msg('workspace.noMatchingRecords'));td.colSpan=columns.length+(state.view==='subscriptions'?2:1);tr.append(td);body.append(tr);}
 $('grid').tBodies[0].replaceChildren(body);
 $('selection').textContent=msg('workspace.records', {v0: state.filtered.length})+(state.selected.size?msg('workspace.selected934', {v0: state.selected.size}):'')+(state.selected.size>visible?msg('workspace.outsideFilter', {v0: state.selected.size-visible}):'');
 $('clear-selection').hidden=!state.selected.size;
 qualityControls(state.view,$('scope').value);filterSummary();
 for(const b of document.querySelectorAll('[data-selection-action]'))b.disabled=!state.selected.size;
 const filterNames={pending:msg('presentation.pendingVerification'),verified:msg('node_filter.verified'),failed:msg('presentation.lastFailure')};
 if(ordinary&&state.verification!=='all')$('selection').textContent+=msg('workspace.verificationFilter')+filterNames[state.verification];
}
function section(root,title){
 const d=E('details');d.className='more-info';d.append(E('summary',title));root.append(d);return d;
}
function evidence(root,title,data){
 const d=section(root,title);
 d.addEventListener('toggle',()=>{if(d.open&&!d.dataset.loaded){dataView(d,data);d.dataset.loaded='1';}});
}
function details(n){
 const root=panel(n.name);
 if(n.ruleHits?.length||n.baseRisk!=null&&n.baseRisk!==n.riskScore)fields(root,{
   [msg('workspace.smartTags')]:n.ruleTags.join(' · ')||msg('workspace.none'),[msg('workspace.systemRiskScore')]:num(n.baseRisk),[msg('workspace.ruleRiskScore')]:num(n.riskScore),[msg('workspace.matchedRules')]:n.ruleHits.join(msg('punctuation.comma'))||msg('workspace.customFormula')});
 if(n.ruleScores)fields(section(root,msg('workspace.customScore')),Object.fromEntries(Object.entries(n.ruleScores).map(([key,v])=>[key,num(v)])));
 if(n.ruleDataError)root.append(E('p',n.ruleDataError));
 if(state.view==='history'&&(n.steps||n.archived)){qualityDetails(root,n);return;}
 if(state.view==='subscriptions'){subscriptionPanel(root,n);return;}
 if(state.view==='history'){fields(root,{[msg('presentation.time')]:date(n.at??n.started_at),...(n.status||n.phase?{[msg('presentation.status')]:textValue('status',n.status??n.phase)}:{}),...(n.reason?{[msg('presentation.reason')]:textValue('reason',n.reason)}:{})});evidence(root,msg('workspace.historyAndEvidence'),n);return;}
 const ordinary=state.view==='ordinary';
 if(state.view==='chain'&&$('scope').value==='backs'){
  const paths=state.chain.ranking.targets.filter(t=>t.backKey===n.key);
  const saved=state.chain.settings.preferences?.items.some(i=>i.key===n.key);
  root.append(state.chain.settings.preferences?.groups?action(msg('workspace.managePinsInTheGroupTable'),()=>{closePanel();$('scope').value='tree';build();}):action(saved?msg('workspace.editExitPreferences'):msg('workspace.addToPreferredExits'),()=>preferencePanel(n.key)),
   action(msg('workspace.showOnlyPairsWithThisExit'),()=>{closePanel();$('scope').value='combinations';$('back-choice').value=n.key;state.selected.clear();state.sort=null;build();}));
  compactTable(root,paths.map(t=>({[msg('workspace.pair')]:t.name,[msg('node_filter.riskScore')]:num(t.riskScore),'P95 ms':t.p95,[msg('workspace.samples')]:t.samples,[msg('presentation.status')]:t.rankingEligible?msg('node_filter.ranked'):msg('node_filter.underObservation'),[msg('workspace.verification')]:exitFor(t)?.current?msg('presentation.valid'):msg('presentation.pendingVerification')})));
 }
 const summary={};
 if(n.adjustedPartners!=null||n.adjustedRisk!=null)summary[msg('presentation.partnerAdjustedRisk')]=adjusted(n.adjustedRisk);
 else if(n.riskScore!=null)summary[msg('node_filter.riskScore')]=num(n.riskScore);
 if(n.rankingEligible!=null)summary[msg('workspace.scoringEligibility')]=n.rankingEligible?msg('node_filter.ranked'):msg('workspace.observation');
 if(n.samples!=null)summary[msg('presentation.validSamples')]=n.samples;
 if(n.failureRate!=null&&n.adjustedPartners==null)summary[msg('node_filter.failureRate')]=pct(n.failureRate);
 if(n.p95!=null)summary[msg('workspace.p95LatencyOnSuccess')]=num(n.p95)+' ms';
 if(n.exclusionActive)summary[msg('workspace.manualExclusion')]=msg('workspace.excluded');
 if(ordinary){
  summary[msg('presentation.status')]=n.admission;
  if(n.role==='active')summary[msg('presentation.lastCheck')]=statusNames[n.currentState]??msg('workspace.noChecksYet');
  summary[msg('node_filter.source')]=n.sourceName;
  summary[msg('presentation.verifiedExitRegion')]=ordinaryRegion(n);summary[msg('workspace.verifiedExitIp')]=ordinaryExitIP(n);
 }else if(n.status||n.exitStatus)summary[msg('presentation.status')]=n.status??n.exitStatus;
 if(n.plan){
  summary[msg('workspace.rotationOutlook')]=n.plan.planLabel;summary[msg('presentation.selectionReason')]=reportLabel(n.plan.decision);
  if(n.plan.notBefore)summary[msg('workspace.earliestEstimate')]=date(n.plan.notBefore);
  if(n.plan.waitingReason)summary[msg('presentation.waitingFor')]=reportLabel(n.plan.waitingReason);
 }
 if(n.exitStatus){
  summary[msg('workspace.finalExitRegion')]=finalRegion(n.exit);
  summary[msg('workspace.finalExitIp')]=n.exit?.ip?n.exit.ip+(n.exit.current?'':msg('presentation.historicalNoLongerValid')):'—';
 }
 fields(root,summary);
 if(state.reputation?.enabled&&(n.role==='active'||n.backKey&&n.exitStatus)){
  const result=exitReputation(n,state.reputation),v=result?.record;
  root.append(E('h3',msg('workspace.exitIpReputationIppure')));
  fields(root,{[msg('workspace.ipRiskLowerIsBetter')]:result?.label??msg('workspace.unavailable907'),
   ...(v?.at?{...(result.score==null?{[msg('workspace.previousScore')]:v.score+msg('workspace.expired')}:{}),
     [msg('workspace.networkType')]:v.residential==null?msg('workspace.unknown'):v.residential?msg('workspace.residential'):msg('workspace.nonResidential'),
     [msg('workspace.addressType')]:v.broadcast==null?msg('workspace.unknown'):v.broadcast?msg('workspace.announced'):msg('workspace.native'),
     ASN:v.asn?'AS'+v.asn:msg('workspace.unknown'),[msg('workspace.operator')]:v.organization||msg('workspace.unknown'),[msg('presentation.lookupTime')]:date(v.at),[msg('workspace.validUntil')]:date(v.expires)}:{}),
   ...(v?.retryAt?{[msg('workspace.earliestRetry')]:date(v.retryAt)}:{})});
 }
 qualityDetails(root,n);
 if((ordinary&&['active','queue'].includes(n.role))||(state.view==='chain'&&n.frontKey&&n.backKey)){
  root.append(action(msg('pool.manage'),()=>managePool([n.key])));
 }
 if(n.plan)fields(section(root,msg('workspace.admissionVerification')),{[msg('workspace.admissionRecheck')]:n.plan.verification,[msg('presentation.verifiedAt')]:date(n.plan.verifiedAt),[msg('presentation.earliestRecheck')]:date(n.plan.retryAt),[msg('workspace.finalExitLookupSchedule')]:msg('workspace.verificationUsesTheActualChainAfterAdmission')});
 if(!ordinary&&n.windowStart!=null){
  const period=section(root,msg('workspace.scoringWindowAndEligibility'));
  fields(period,{[msg('workspace.windowStarts')]:date(n.windowStart),[msg('workspace.windowEnds')]:date(n.windowEnd),[msg('presentation.eligibilityDetails')]:n.rankingEligible?msg('workspace.selectedWindowMeetsCoverageAndEvidenceThresholds'):n.rankingReasons?.map(r=>textValue('reason',r)).join(' / ')||msg('workspace.partnersMeetingCoverage', {v0: n.coveredPartners??0, v1: n.partners??0})});
  period.append(E('p',chainWindowText(state.chain)));
 }
 if(n.adjustedPartners!=null){
  const p=state.chain.ranking?.partnerPolicy??state.chain.evaluation.partnerPolicy;
  const scoring=section(root,msg('workspace.partnerAdjustmentDetails'));
  fields(scoring,{[msg('workspace.meanPartnerFailureRate')]:pct(n.failureRate),[msg('workspace.equalWeightPartnerRisk')]:num(n.riskScore),[msg('presentation.partnerRelatedIncidents')]:n.adjustedExcluded,[msg('presentation.partnersWithAdjustedSamples')]:n.adjustedPartners+'/'+n.partners,[msg('presentation.sharedAnomalyRoundsAttributedToThisNode')]:n.commonRounds,[msg('presentation.sharedFailuresAttributedToThisNode')]:n.commonFailures});
  scoring.append(E('p',msg('workspace.aSharedAnomalyOccursWhenAtLeast', {v0: pct(p.quorum), v1: pct(p.controlRate)})));
  scoring.append(E('p',state.chain.batch.focus?msg('workspace.eachExitGroupRotatesPathsByScore'):msg('workspace.routineRotationRechecksTheCurrentBatchOne', {v0: p.minRounds, v1: pct(p.minRoundShare), v2: pct(p.minFailureShare)})));
 }
 if(n.regionSummary){
  const regions=section(root,msg('workspace.exitRegions'));
  regions.append(E('p',msg('workspace.latestValidChecksForCurrentPairsRegions')));
  fields(regions,{[msg('presentation.verifiedExitRegion')]:n.regionSummary.label,[msg('workspace.pairsWithValidRegions')]:`${n.regionSummary.verified} / ${n.regionSummary.total}`,[msg('workspace.pendingChecks')]:n.regionSummary.pending.join(' / ')||msg('workspace.none')});
  compactTable(regions,n.regionPaths.map(p=>{const e=p.exit,valid=validRegionPath(e);return {[msg('workspace.pairPath')]:p.name,[msg('presentation.verifiedExitRegion')]:valid?finalRegion(e):'—',[msg('presentation.regionVerification')]:valid?finalRegionStatus(e):backRegionPathState(e),[msg('presentation.exitIp')]:e?.ip?e.ip+(e.current?'':msg('presentation.historicalNoLongerValid')):'—',[msg('presentation.regionLookupTime')]:date(e?.regionQueriedAt),[msg('workspace.pathVerifiedAt')]:date(e?.at)};}));
 }
 if(state.view==='ordinary'){
  const l=n.lookup??{},geo=section(root,msg('workspace.regionAndVerificationDetails'));fields(geo,{[msg('presentation.advertisedRegion')]:regionLabel(n.labeledRegion),[msg('presentation.quotaRegion')]:regionLabel(n.effectiveRegion),[msg('presentation.regionSource')]:n.basis,[msg('presentation.manuallyAssigned')]:l.override??msg('workspace.none'),[msg('workspace.adjust')]:n.calibration?`${n.calibration.region} · ${date(n.calibration.verifiedAt)}`:msg('workspace.none'),[msg('presentation.verificationStatus')]:admissionText(n),[msg('presentation.lookupTime')]:date(l.queriedAt),[msg('presentation.verifiedAt')]:date(l.verifiedAt),[msg('presentation.automaticVerification')]:n.preparation?preparationText(n):msg('workspace.verifyInTheBackgroundAfterAdmissionAs'),[msg('workspace.countryDataSource')]:l.source??'—',[msg('workspace.regionDatabaseMonth')]:l.edition??'—',[msg('workspace.lastAttempt')]:date(l.lastAttemptAt),[msg('presentation.lastFailure')]:l.failure?.message??(l.error?textValue('error',l.error):msg('workspace.none')),[msg('presentation.configurationVersion')]:n.configVersion});
  geo.append(E('p',msg('workspace.backgroundChecksBeginAfterAdmissionFailuresLeave')));fields(geo,{[msg('workspace.verificationExpires')]:l.queriedAt&&l.verifiedAt?date(Math.min(l.queriedAt,l.verifiedAt)+7*86400000):msg('workspace.noValidEvidence')});evidence(geo,msg('workspace.singleHopVerificationEvidence'),l.evidence??[]);evidence(root,msg('workspace.windowAndVersionReview'),{key:n.key,enteredAt:n.enteredAt,observeUntil:n.observeUntil,manualExcluded:n.manualExcluded,rankingReasons:n.rankingReasons,currentVersion:n.currentVersion,coverage:n.coverage,earlyEvidence:n.earlyEvidence});evidence(root,msg('workspace.recentRemovals'),n.historical??msg('workspace.noRemovalSummaryForThisNode'));
  void json('/api/node-history?key='+encodeURIComponent(n.key)).then(h=>{if($('detail-title').textContent!==n.name)return;evidence(root,msg('workspace.scheduledChecksLast100'),h.samples);evidence(root,msg('workspace.removalSummaries'),h.rotations);}).catch(()=>{});
 }else{const proof=section(root,msg('presentation.pairVerification'));proof.append(E('p',msg('workspace.theFinalExitRegionIsCheckedWhen')));if(n.exit)fields(proof,{[msg('workspace.finalExitIp')]:n.exit.ip,[msg('workspace.finalExitRegion')]:finalRegion(n.exit),[msg('workspace.regionDataSource')]:n.exit.regionLookup?.source??'—',[msg('workspace.regionDatabaseMonth')]:n.exit.regionLookup?.edition??'—',[msg('presentation.regionVerification')]:finalRegionStatus(n.exit),[msg('presentation.regionLookupTime')]:date(n.exit.regionQueriedAt),[msg('presentation.regionLookupError')]:n.exit.regionError?textValue('error',n.exit.regionError):msg('workspace.none'),[msg('workspace.earliestRegionRetry')]:date(n.exit.regionRetryAt),[msg('workspace.pathVerification')]:n.exitStatus,[msg('presentation.verifiedAt')]:date(n.exit.at),[msg('workspace.verificationExpires')]:date(n.exit.at+state.chain.settings.exitEveryMs),[msg('workspace.currentVersion')]:n.version});if(n.verifiedPaths!=null)proof.append(E('p',msg('workspace.verifiedPairsEachRecordBelowAppliesTo', {v0: n.verifiedPaths, v1: n.partners})));evidence(proof,msg('workspace.pathVerificationEvidence'),n.exit??state.chain.batch.targets.filter(t=>t.frontKey===n.key||t.backKey===n.key).map(t=>({name:t.name,exit:exitFor(t)})));evidence(root,msg('workspace.fullObservationAndScoringHistory'),n);}
}
const {load:loadComparison,render:renderComparison,stop:stopComparison}=createComparison({$,E,state,json,date,readPreferences});

const snapshots=new Map(),viewPreferences=new Map();
const snapshotKey=(view,period)=>['ordinary','chain'].includes(view)?view+'/'+period:view;
async function loadView(key,signal,rotation){
 const [view,window]=key.split('/'),payload={},started=Date.now();
 const reputation=['ordinary','chain'].includes(view)?json('/api/reputation',undefined,signal).catch(()=>null):null;
 if(view==='ordinary')Object.assign(payload,await loadOrdinary(url=>json(url,undefined,signal),window,rotation));
 if(view==='chain')payload.chain=await json('/api/chain?'+new URLSearchParams({window,view:'table'}),undefined,signal);
 if(payload.chain?.tree&&!treeUI){try{treeUI=await import('./tree-ui.mjs');}catch{treeUI=null;}}
 if(view==='subscriptions')payload.subscriptions=await json('/api/subscriptions',undefined,signal);
 if(view==='history')Object.assign(payload,await json('/api/history',undefined,signal));
 payload.reputation=await reputation;
 return {view,window,payload,started,at:Date.now()};
}
const preview=new WindowPreview((key,signal)=>loadView(key,signal,state.rotation));
let previewTimer;
function stopPreview(){clearTimeout(previewTimer);preview.stop();}
function prepareWindows(){
 clearTimeout(previewTimer);
 const view=state.view;
 if(!['ordinary','chain'].includes(view)||preview.pending||state.busy||document.hidden||state.paused||!$('detail').hidden)return;
 // One background read per alternative window per sample period at most.
 const key=['6h','24h','1week'].filter(w=>w!==$('window').value).map(w=>snapshotKey(view,w))
  .find(k=>!snapshots.has(k)||Date.now()-snapshots.get(k).started>=60000);
 if(!key)return;
 previewTimer=setTimeout(()=>preview.start(key,result=>{
  snapshots.set(key,result);
  queueMicrotask(prepareWindows);
 }),250);
}
function displayedTime(){
 const report=state.view==='ordinary'?state.analysis:state.view==='chain'?state.chain:null;
 const period=report?.window??report?.ranking?.window;
 return report?.now?({'6h':msg('presentation.6Hours'),'24h':msg('presentation.24Hours'),'1week':msg('presentation.1Week')}[period]??'')+' · '+date(report.now):msg('workspace.previousData');
}
const refreshLoop=new ViewRefresh({
 enabled:()=>!state.paused&&!document.hidden,
 onBusy:busy=>{
  state.busy=busy;$('refresh').disabled=busy;$('grid').setAttribute('aria-busy',String(busy));
  if(busy)$('updated').textContent=state.rows.length?msg('workspace.updatingShowing')+displayedTime():msg('workspace.loading844');
  else{
   const ready=state.view==='ordinary'?Boolean(state.rotation&&state.analysis):state.view==='chain'?Boolean(state.chain):state.view==='subscriptions'?Boolean(state.subscriptions):Boolean(state.rotation&&state.chain);
   $('settings').disabled=!ready;$('diagnostics').disabled=!ready;
  }
 },
 onError:e=>{fail(e);$('updated').textContent=msg('workspace.updateFailed')+(state.rows.length?msg('workspace.keeping')+displayedTime():'');},
 load:(signal,reason)=>{
  clearTimeout(previewTimer);
  const key=snapshotKey(state.view,$('window').value);
  if(reason?.switching){
   const pending=preview.take(key,signal);
   if(pending)return pending;
   const cached=snapshots.get(key);
   if(cached&&Date.now()-cached.started<10000)return cached;
  }
  preview.stop();
  return loadView(key,signal,reason?.rotation);
 },
 apply:result=>{Object.assign(state,result.payload);if(state.view==='history')state.cursor??=state.rotation.nextLogCursor;
  snapshots.set(snapshotKey(result.view,result.window),result);$('error').hidden=true;build();$('updated').textContent=msg('workspace.readAt841')+date(result.at);
  void syncQuality();void loadComparison();queueMicrotask(prepareWindows);}
});
function refresh(){return refreshLoop.refresh();}
function switchWindow(){
 const rotation=state.rotation;
 state.sort=null;closePanel();
 const cached=snapshots.get(snapshotKey(state.view,$('window').value));
 const age=cached?Date.now()-cached.started:Infinity;
 if(age>=10000&&age<90000){Object.assign(state,cached.payload);build();}
 void refreshLoop.refresh({rotation,switching:true});
}
function navigate(view,push=true){
 if(!Object.hasOwn(labels,view))return;
 refreshLoop.cancel();stopComparison();closePanel();resetFilters();
 const ids=['scope','window','score','search','source','region','chain-rank'];
 viewPreferences.set(state.view,{fields:Object.fromEntries(ids.map(id=>[id,$(id).value])),sort:state.sort,selected:state.selected,older:state.older,cursor:state.cursor});
 state.view=view;state.rotation=null;state.analysis=null;state.chain=null;state.subscriptions=null;state.rows=[];state.filtered=[];state.columns=[];state.sort=null;state.selected=new Set();state.verification='all';state.older=[];state.cursor=null;
 for(const id of ['search','summary','note','notice','selection','message','filter-tags']){if(id==='search')$(id).value='';else $(id).textContent='';}
 $('error').hidden=true;$('detail').hidden=true;$('columns').open=$('tools').open=$('explanation').open=false;$('notice').hidden=$('clear-selection').hidden=true;delete $('column-options').dataset.signature;$('column-options').replaceChildren();$('grid').tHead.replaceChildren();$('grid').tBodies[0].replaceChildren();
 $('window').value='24h';$('score').value='weighted';$('chain-rank').value='all';setup();
 const prior=viewPreferences.get(view);
 if(prior){state.sort=prior.sort;state.selected=prior.selected;state.older=prior.older;state.cursor=prior.cursor;for(const id of ids)if(id!=='source'&&id!=='region')$(id).value=prior.fields[id];}
 const cached=snapshots.get(snapshotKey(view,$('window').value));
 if(cached){Object.assign(state,cached.payload);build();if(prior){$('source').value=prior.fields.source;$('region').value=prior.fields.region;render();} }
 if(push)history.pushState({view},'',view==='ordinary'?'/':view==='subscriptions'?'/subscriptions':'/'+view);
 document.title=labels[view]+' · Network Monitor';void refresh();
}
for(const link of document.querySelectorAll('nav a[data-view]'))link.addEventListener('click',event=>{if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();if(link.dataset.view!==state.view)navigate(link.dataset.view);});
window.addEventListener('popstate',()=>navigate(location.pathname==='/chain'?'chain':location.pathname==='/subscriptions'?'subscriptions':location.pathname==='/history'?'history':'ordinary',false));
document.addEventListener('visibilitychange',()=>{if(document.hidden){stopPreview();stopComparison();refreshLoop.pause();}else if(!state.paused)void refresh();});
window.addEventListener('pagehide',()=>{stopPreview();stopComparison();refreshLoop.cancel();});
async function write(url,input){try{const r=await json(url,input);snapshots.clear();$('message').textContent=msg('workspace.savedChangesTakeEffectAtTheNext');await refresh();return r;}catch(e){fail(e);throw e;}}
function action(label,fn){const b=E('button',label);b.type='button';b.onclick=()=>Promise.resolve().then(fn).catch(fail);return b;}
function checkbox(value){const i=E('input');i.type='checkbox';i.checked=value;return i;}
function input(value,type='text'){const i=E('input');i.type=type;i.value=value??'';return i;}
function field(form,label,control){const l=E('label',label);l.append(control);form.append(l);return control;}
function backLabels(r){
 const entries=r.backOptions??r.ranking?.backs??[],seen=new Set(),duplicates=new Set();
 for(const {name} of entries){if(seen.has(name))duplicates.add(name);seen.add(name);}
 return new Map(entries.map(({key,name})=>[key,duplicates.has(name)?name+' · '+key.slice(-6):name]));
}
function showBackChoices(r,scope){
 const picker=$('back-choice'),key=picker.value,pref=r.settings.preferences;
 $('back-filter').hidden=scope!=='combinations';
 $('focus-settings').textContent=r.tree&&scope==='tree'?msg('workspace.manageGroups'):r.tree?msg('workspace.advancedAllocation'):pref?.enabled?msg('workspace.preferredExits838'):msg('workspace.preferredExits837');
 const plan=r.focus?.plan??[],names=backLabels(r);
 const keys=[...new Set([...plan.map(n=>n.key),...r.batch.backs])];
 picker.replaceChildren(new Option(msg('workspace.allExits'),''));
 for(const k of keys){
  const quota=plan.find(n=>n.key===k),count=r.batch.targets.filter(t=>t.backKey===k).length;
  const label=(quota&&quota.kind!=='explore'?'★ ':'')+(names.get(k)??k);
  picker.add(new Option(label+' · '+count+(quota?' / '+quota.count:''),k));
 }
 if(keys.includes(key))picker.value=key;
}
$('back-choice').onchange=()=>{state.selected.clear();state.sort=null;build();};
function managePool(keys){
 const scope=state.view;
 openPool(scope,json,keys,()=>{
  snapshots.clear();
  if(state.view===scope){state.selected.clear();closePanel();void refresh();}
 });
}
$('pool-manage').onclick=()=>managePool([...state.selected]);
if(['ordinary','chain'].includes(state.view)&&new URLSearchParams(location.search).get('pool')==='1'){
 history.replaceState(history.state,'',location.pathname);
 managePool([]);
}
$('focus-settings').onclick=()=>manageTree?manageTree():preferencePanel();
function preferencePanel(addKey){
 const r=state.chain;
 if(!r?.batch)return;
 const root=panel(msg('workspace.advancedAllocation'));
 const p=r.settings.preferences??{enabled:false,budget:r.matrixPlan.combinations,explore:0,client:'manual',items:[]};
 if(!r.backOptions){root.append(E('p',msg('workspace.restartTheWebAndChainCollectorServices')));return;}
 if(p.groups){
  root.append(E('p',msg('workspace.independentExplorationIsActiveSwitchingToBalanced')));
  const ack=field(root,msg('workspace.confirmAllocationChangeAndClearTheseRules'),checkbox(false));
  ack.id='switch-allocation';
 }
 const choices=r.backOptions,plan=r.focus?.plan??[];
 const names=backLabels(r);
 const selected=new Map(p.items.map(n=>[n.key,{...n}]));
 if(addKey&&!selected.has(addKey))selected.set(addKey,{key:addKey,min:2,weight:3});
 const form=E('form');form.className='preference-form';form.onsubmit=e=>e.preventDefault();root.append(form);
 const mode=field(form,msg('workspace.monitoringMode'),E('select'));
 mode.add(new Option(msg('workspace.independentExplorationDefault'),'independent'));mode.add(new Option(msg('workspace.balancedExploration'),'balanced'));mode.add(new Option(msg('workspace.weightedAllocation'),'focus'));
 mode.value=p.groups?'independent':p.enabled||addKey?'focus':'balanced';
 const client=field(form,msg('workspace.alsoFollow'),E('select'));
 for(const [key,label] of [['manual',msg('workspace.manualOnly')],['verge','Clash Verge'],['flclash','FlClash']])client.add(new Option(label,key));
 client.value=p.client;
 const follow=field(form,msg('workspace.followPolicyGroup'),E('select'));
 function refreshFollow(){
  const current=client.value===p.client;
  follow.replaceChildren(new Option(msg('workspace.detectAutomatically'),''));
  if(current)for(const name of new Set([p.followGroup,...(r.focus?.options??[])]))if(name)follow.add(new Option(name,name));
  follow.value=current?p.followGroup??'':'';
 }
 client.onchange=refreshFollow;refreshFollow();
 const budget=field(form,msg('workspace.pairBudgetPerRound2120'),input(p.budget,'number'));
 const explore=field(form,msg('workspace.reserveForOtherExits'),input(p.explore,'number'));
 budget.min=2;budget.max=120;explore.min=0;explore.max=119;
 const hint=E('p'),summary=E('p'),list=E('div'),search=input('','search');list.className='preference-list';
 search.placeholder=msg('workspace.searchExitNodes');search.setAttribute('aria-label',msg('workspace.searchExitNodes'));
 const status={observing:msg('workspace.selectedForUnder15Minutes'),active:msg('workspace.following'),offline:msg('workspace.clientUnavailablePreviousPreferencesRetained'),unmatched:msg('workspace.noUniqueExitGroupFoundPreviousPreferences')};
 if(r.focus?.status)fields(root,{[msg('workspace.trackingStatus')]:status[r.focus.status],[msg('workspace.lastStableSelection')]:names.get(r.focus.lastActive),[msg('workspace.readAt')]:date(r.focus.at)});
 const weights=E('div');
 root.append(hint,weights);
 weights.append(E('h3',msg('workspace.preferredExits')),E('p',msg('workspace.selectExitsToRetainEachGetsIts')),search,list,summary);
 const rows=[...new Set([...selected.keys(),...choices.map(n=>n.key)])];
 function refreshTotals(){
  const min=[...selected.values()].reduce((n,item)=>n+item.min,0);
  summary.textContent=msg('workspace.selected')+selected.size+msg('workspace.exitsMinimum')+min+msg('workspace.pathsExploration')+explore.value+msg('workspace.pathsRemaining')+(Number(budget.value)-min-Number(explore.value))+msg('workspace.paths808');
  weights.hidden=mode.value!=='focus';
  for(const el of [budget,explore,client])el.parentElement.hidden=weights.hidden;
  follow.parentElement.hidden=weights.hidden||client.value==='manual';
  if(p.groups)$('switch-allocation').parentElement.hidden=mode.value==='independent';
  hint.textContent=mode.value==='independent'?(p.groups?msg('workspace.adjustQuotasPinsAndClientTrackingIn'):msg('workspace.switchingRetainsCurrentGroupsAndQuotasEach')):mode.value==='balanced'?msg('workspace.balancedModeRetainsTheOriginalMatrixCapacity'):
   client.value==='manual'?msg('workspace.onlyEntriesPairedWithTheSameExit'):
   msg('workspace.readsTheLocalGroupSelectionOnlyAfter')+(client.value==='flclash'?msg('workspace.setUpTheLocalFlclashControlApi'):msg('workspace.anExistingVergePipeBindingIsRequired'));
 }
 function draw(){
  list.replaceChildren();
  compactTable(list,rows.filter(k=>(names.get(k)??msg('workspace.unavailable800')).toLowerCase().includes(search.value.trim().toLowerCase())).map(k=>{
   const item=selected.get(k)??{key:k,min:2,weight:3},check=checkbox(selected.has(k));
   const caption=E('label');caption.append(check,document.createTextNode(names.get(k)??msg('workspace.unavailable')+k.slice(-6)));
   const weight=E('select'),min=input(item.min,'number');
   for(let i=1;i<=5;i++)weight.add(new Option(String(i),String(i)));
   weight.value=String(item.weight);min.min=1;min.max=120;
   weight.setAttribute('aria-label',caption.textContent+msg('workspace.weight798'));min.setAttribute('aria-label',caption.textContent+msg('workspace.minimumSlots797'));
   weight.disabled=min.disabled=!check.checked;
   check.onchange=()=>{if(check.checked){selected.set(k,item);mode.value='focus';}else selected.delete(k);weight.disabled=min.disabled=!check.checked;refreshTotals();};
   weight.onchange=()=>{item.weight=Number(weight.value);};min.oninput=()=>{item.min=Number(min.value);refreshTotals();};
   const q=plan.find(n=>n.key===k);
   return {[msg('presentation.exit')]:caption,[msg('workspace.weight')]:weight,[msg('workspace.minimumSlots')]:min,[msg('workspace.activeTarget')]:r.batch.targets.filter(t=>t.backKey===k).length+' / '+(q?.count??'—')};
  }));
 }
 search.oninput=draw;form.oninput=refreshTotals;draw();refreshTotals();
 const feedback=E('p');feedback.setAttribute('role','status');
 const save=action(msg('workspace.saveMonitoringPreferences'),async()=>{
  if(mode.value==='independent'&&p.groups){feedback.textContent=msg('workspace.independentExplorationIsActive');return;}
  if(p.groups&&!$('switch-allocation').checked){feedback.textContent=msg('workspace.confirmTheAllocationChangeFirst');return;}
  const value={basis:r.tree?.basis,enabled:mode.value==='focus',budget:Number(budget.value),explore:Number(explore.value),client:client.value,followGroup:follow.value,items:[...selected.values()]};
  if(value.enabled&&!value.items.length&&value.client==='manual'){feedback.textContent=msg('workspace.selectAtLeastOneExitOrA');return;}
  save.disabled=true;
  try{
   if(mode.value==='independent'){
    const {startingPlan}=await import('./tree-plan.mjs');
    const next=startingPlan(r);
    await write('/api/chain/settings',{preferences:next.groups.length?next:{mode:'independent',basis:r.tree.basis}});
   }else await write('/api/chain/settings',{preferences:value});
   feedback.textContent=msg('workspace.savedChangesTakeEffectNextScheduledRound');
  }catch(e){feedback.textContent=e.message==='INVALID_CHAIN_SETTINGS'?msg('workspace.checkThePairBudgetMinimumSlotsAnd'):e.message;}
  finally{save.disabled=false;}
 });
 save.className='primary';
 const link=E('a',msg('workspace.goToPublishing'));link.href='/chain-export';
 root.append(save,document.createTextNode('　'),link,feedback);
}
function capacitySettings(root,chain,r){
 const plan=r.capacityPlan,target=chain?r.matrixPlan.fronts:r.capacity;
 root.append(E('h3',msg('workspace.poolCapacity')));
 const current=chain?r.batch.fronts.length:r.active.length;
 root.append(E('p',chain?msg('workspace.current5Target5', {v0: current, v1: target}):msg('workspace.currentTarget', {v0: current, v1: target})));
 if(plan?.excess)root.append(E('p',msg('workspace.scheduledReductionOfEarliestCompletionIs', {v0: plan.excess, v1: chain?msg('presentation.entry'):msg('presentation.node'), v2: date(plan.notBefore), v3: reportLabel(plan.note)})));
 if(plan?.excess)root.append(E('p',reportLabel(plan.waitingReason)));
 const count=field(root,chain?msg('workspace.entries2')+(r.maxFronts??9)+msg('workspace.with5Exits'):msg('workspace.nodeLimit5')+(r.maxCapacity??45)+msg('punctuation.close'),input(target,'number'));
 count.id=chain?'chain-capacity':'ordinary-capacity';count.min=chain?2:5;count.max=chain?(r.maxFronts??9):(r.maxCapacity??45);count.step=1;
 const preview=E('div');root.append(action(msg('workspace.previewCapacityChange'),async()=>{
   const value=Number(count.value);
   if(!Number.isInteger(value)||value<Number(count.min)||value>Number(count.max))throw Error(msg('workspace.enterAWholeNumberInRange'));
   const body=chain?{frontCount:value}:{capacity:value},base=chain?'/api/chain':'/api/rotation';
   const p=await json(base+'/capacity-preview',body);preview.replaceChildren();
   preview.append(E('p',chain?msg('workspace.targetOf5Pairs', {v0: p.target, v1: p.combinations}):msg('workspace.targetOfNodes', {v0: p.target})),E('p',reportLabel(p.note)));
   if(p.excess)preview.append(E('p',reportLabel(p.waitingReason)));
   if(p.excess){preview.append(E('p',msg('workspace.observationEndsNoEarlierThanValidCoverage', {v0: date(p.notBefore)})));
     preview.append(E('h4',msg('workspace.proposedRemovalsRecheckedAtExecution')));
     for(const n of p.outgoing)preview.append(E('p',msg('workspace.risk', {v0: n.name, v1: num(n.riskScore)})));
     if(p.waiting)preview.append(E('p',msg('workspace.anotherSlotsArePendingObservationAndCoverage', {v0: p.waiting})));
   }
   if(p.blocked||p.pending){preview.append(E('p',msg('workspace.aSwitchOrBackfillIsInProgress')));return;}
   preview.append(action(msg('workspace.saveTargetCapacity'),async()=>{await write(base+'/settings',body);settings();}));
 }),preview);
}
function chainConcurrencySettings(root,r){
 const c=r.concurrency,last=r.round;
 if(!c)return;
 root.append(E('h3',msg('workspace.chainProbeConcurrency')));
 const adaptive=field(root,msg('workspace.enableAdaptiveChainConcurrency'),checkbox(r.settings.adaptiveConcurrency??false));
 adaptive.id='chain-adaptive-concurrency';
 root.append(E('p',msg('workspace.use6ProbesForUpTo45')),
  E('p',msg('workspace.adaptiveModeUses6812Or')),
  E('p',msg('workspace.plannedConcurrency765')+c.limit+(last?msg('workspace.lastPeak')+last.peakConcurrency+msg('workspace.duration')+(last.durationMs/1000).toFixed(1)+msg('workspace.sValid')+last.valid+'/'+last.targets:'')),
  E('p',msg('workspace.checkUpTo')+c.exitBatch+msg('workspace.pairExitsPerRoundExcludingEntryRechecks')+(last?.exitDeferred??0)+msg('workspace.paths')),
  action(msg('workspace.saveChainConcurrency'),async()=>{await write('/api/chain/settings',{adaptiveConcurrency:adaptive.checked});settings();}),
  E('h3',msg('workspace.monitoringRotation')));
}
function concurrencySettings(root,r){
 const c=r.concurrency;
 if(!c)return;
 const {last,thresholds:t}=c;
 root.append(E('h3',msg('workspace.singleHopProbeConcurrency')));
 const adaptive=field(root,msg('workspace.enableAdaptiveConcurrency'),checkbox(r.adaptiveConcurrency));
 adaptive.id='ordinary-adaptive-concurrency';
 root.append(E('p',msg('workspace.theDefaultIs8ConcurrentProbesAcross')),
  E('p',msg('settings.up',{rounds:t.slowRounds,seconds:t.slowMs/1000,fast:t.fastRounds,limit:t.fastMs/1000})),
  E('p',(last?msg('workspace.lastRound')+(last.durationMs/1000).toFixed(1)+msg('workspace.sPeak')+last.peak+' / '+last.limit+' · ':'')+msg('workspace.plannedConcurrency')+c.nextLimit),
  action(msg('workspace.saveConcurrencySettings'),async()=>{await write('/api/rotation/settings',{adaptiveConcurrency:adaptive.checked});settings();}));
}
function probeSettings(root){
 const box=section(root,msg('workspace.probeCoreAndRecentCollection'));
 const status=E('p'),rounds=E('div'),picker=E('select');
 picker.append(new Option(msg('workspace.useInstallationDefault'),'default'),new Option('Concord','concord'),new Option('Mihomo','mihomo'));
 box.append(E('p',msg('workspace.bothPoolsUseThisSettingStartingNext')));
 field(box,msg('workspace.probeCore'),picker);
 const apply=action(msg('workspace.applyProbeSettings'),()=>load(true));
 box.append(apply,status,rounds);
 let pending=false,loaded=false;
 async function load(save){
  if(pending)return;
  pending=true;apply.disabled=picker.disabled=true;
  status.textContent=save?msg('workspace.saving'):msg('workspace.loading');
  try{
   const probe=save?await json('/api/subscriptions/probe-kernel',{kernel:picker.value,target:'mihomo'}):
    (await json('/api/subscriptions/export-state')).probe;
   if(!probe||probe.error)throw Error();
   picker.value=probe.override??'default';
   status.textContent=(save?msg('workspace.saved'):'')+msg('workspace.currentCore')+probe.kernel;
   rounds.replaceChildren();
   for(const [key,title] of [['ordinary',msg('workspace.singleHop')],['chain',msg('workspace.chain')]]){
    const r=probe[key];
    rounds.append(E('p',[title,r?.kernel,r?.version,r?.at?date(r.at):msg('workspace.waitingForData'),r?.error?msg('presentation.collectionError'):r?.stale?msg('presentation.expired'):r?.kernel!==probe.kernel?msg('workspace.switchPending'):''].filter(Boolean).join(' · ')));
   }
   loaded=true;
  }catch{status.textContent=msg('workspace.probeSettingsUnavailableCheckTheSubscriptionService');}
  finally{pending=false;apply.disabled=picker.disabled=!loaded;}
 }
 box.ontoggle=()=>{if(box.open&&!loaded)void load(false);};
}
function reputationSettings(root){
 const s=state.reputation;
 const box=section(root,msg('workspace.exitIpReputation')+(!s?msg('workspace.serviceUnavailable'):s.blocked?msg('workspace.disabledAfterAccessWasDenied'):s.enabled?msg('workspace.on'):msg('workspace.off')));
 if(!s){box.append(E('p',msg('workspace.couldNotLoadSettingsRefreshAndTry')));return;}
 box.append(E('p',msg('workspace.bothPoolsShareResultsTheWebService')),
  E('p',msg('workspace.lowerIpRiskScoresAreBetterScores')));
 const link=E('a',msg('workspace.ippureTermsOfUse'));
 link.href='https://ippure.com/terms-privacy';link.target='_blank';link.rel='noopener noreferrer';box.append(link);
 if(s.blocked)box.append(E('p',msg('workspace.ippureDeniedAccessCheckYourPermissionsBefore')));
 if(s.enabled&&s.ipCount)box.append(E('p',msg('workspace.eligibleExits')+s.ipCount+msg('workspace.scheduleEvery')+Number((s.intervalMs/60000).toFixed(1))+msg('workspace.minutesPerIp')+(s.ipCount>s.budget?msg('workspace.theNumberOfExitsExceedsTheDaily'):'')));
 if(s.enabled)box.append(E('p',msg('workspace.attemptsInTheLast24Hours')+s.used+' / '+s.budget+msg('workspace.attempts')+(s.next>Date.now()?msg('workspace.earliestNextLookup')+date(s.next):'')));
 const toggle=field(box,msg('workspace.iHavePermissionToAutomateLookupsAnd'),checkbox(s.enabled));
 const save=action(msg('workspace.saveIpReputationSettings'),async()=>{
  save.disabled=true;
  try{
   const enabled=toggle.checked;
   await write('/api/reputation',{enabled,authorized:enabled});
   if(box.isConnected){settings();$('message').textContent=enabled?msg('workspace.ipReputationChecksEnabled'):msg('workspace.ipReputationChecksDisabledAndCacheCleared');}
  }finally{save.disabled=false;}
 });
 box.append(save);
}
function settings(){

 const root=panel($('settings').textContent);
 const rules=section(root,msg('workspace.advancedRulesDownloadQualityRotation'));
 const link=E('a',msg('workspace.openRulesSimulationAndReplay'));
 link.href=state.view==='chain'?'/rules?pool=chain':'/rules';
 rules.append(E('p',msg('workspace.higherDownloadQualityScoresAreBetterAutomatic')),link);
 qualityForecast(rules,state.view);
 qualitySettings(root);
 reputationSettings(root);
 probeSettings(root);
 if(state.view==='chain'&&!state.chain?.batch){root.append(E('p',msg('workspace.chainMonitoringHasYetToStart')));return;}
 const r=state.view==='chain'?state.chain:state.rotation;
 const hint=state.view==='chain'?r.batch.targets.length+msg('workspace.pairs'):r.active.length+'/'+r.capacity+msg('workspace.nodes706')+(r.enabled?({'6h':msg('presentation.6Hours'),'24h':msg('presentation.24Hours'),'1week':msg('presentation.1Week')}[r.period]??r.period):msg('presentation.paused'));
 const rotationGroup=section(root,msg('workspace.rotationAndCapacity')+hint);
 if(r.ruleNotice)rotationGroup.append(E('p',r.ruleNotice+msg('workspace.changesHerePreserveIndividualRules')));
 rotationSettings(rotationGroup);
 if(state.view==='ordinary')regionSettings(section(root,msg('workspace.regionAndExitVerification')+(r.geolocation.enabled?msg('workspace.on'):msg('workspace.off'))),state.rotation);
}
function rotationSettings(root){
 if(state.view==='chain'){const r=state.chain;
  const q=r.focus?.normal;
  if(q?.groups){
   root.append(E('p',msg('workspace.rotateOfEachExitGroupRoundedTo', {v0: q.percent})));
   compactTable(section(root,msg('workspace.routineRotationSlotsByExitGroup')),q.groups.map(g=>({
    [msg('presentation.exit')]:g.name,[msg('workspace.groupCapacity')]:g.capacity,[msg('workspace.slotsPerInterval')]:g.quota,[msg('workspace.used')]:g.used,[msg('presentation.remaining')]:g.remaining,
    [msg('workspace.nextInterval')]:g.next>r.now?date(g.next):msg('workspace.waitingForRotationCriteria')
   })));
  }
  root.append(action(msg('workspace.advancedAllocation'),()=>preferencePanel()));
  if(!r.settings.preferences?.enabled&&!r.batch.focus)capacitySettings(root,true,r);
  chainConcurrencySettings(section(root,msg('workspace.advancedConcurrency')),r);
  if(r.settings.preferences?.groups){
   const protectionBox=section(root,msg('workspace.exitRotationAndProtection'));
   const interval=field(protectionBox,msg('workspace.exitRotationIntervalDays'),input(r.settings.backRotationDays??7,'number'));
   const protection=field(protectionBox,msg('workspace.newExitProtectionActiveDays'),input(r.settings.backProtectionDays??7,'number'));
   for(const n of [interval,protection]){n.min=1;n.max=90;n.required=true;}
   protectionBox.append(E('p',msg('workspace.replaceAtMostOneEligibleExitAt')),
    action(msg('workspace.saveExitInterval'),async()=>{
     if(interval.reportValidity()&&protection.reportValidity())await write('/api/chain/settings',{backRotationDays:interval.valueAsNumber,backProtectionDays:protection.valueAsNumber});
    }),E('p',msg('workspace.groupsWithTooLittleExplorationMayQualify')));
  }
  if(r.settings.preferences?.enabled||r.batch.focus)root.append(E('p',matrixProgressText(r)));
  else fields(root,{[msg('presentation.routineRotation')]:msg('workspace.rotate3OfEntriesAndExitsRounded'),[msg('workspace.currentMatrix')]:msg('workspace.entriesExits', {v0: r.batch.fronts.length, v1: r.batch.backs.length}),[msg('workspace.targetMatrix')]:msg('workspace.entries5ExitsPairs', {v0: r.matrixPlan.fronts, v1: r.matrixPlan.combinations}),[msg('workspace.switchConditions')]:r.matrixPlan?.condition,[msg('workspace.earliestCompletion')]:date(r.matrixPlan?.after)});chainPlanning(section(root,msg('workspace.previewRotations')),r);if(r.backSelection)evidence(root,msg('presentation.exitSelectionCriteria'),r.backSelection);root.append(E('p',msg('workspace.theNewIntervalStartsWithTheNext')));const h=field(root,r.settings.preferences?.groups?msg('workspace.routineEntryRotationHours'):msg('workspace.intervalHours'),input(r.settings.rotationMs/3600000,'number'));h.min=1;h.max=168;root.append(action(msg('workspace.saveNextBatchInterval'),()=>write('/api/chain/settings',{rotationHours:Number(h.value)})));return;}
 const r=state.rotation;capacitySettings(root,false,r);root.append(E('p',msg('workspace.pinsFullObservationPeriodsAndGradualReductions')));
 concurrencySettings(section(root,msg('workspace.advancedConcurrency')),r);
 root.append(E('h3',msg('workspace.singleHopRotation')),E('p',msg('workspace.routineRotationRemovesTheHighestRiskBy', {v0: r.normalPercent, v1: r.batch})));
 if(r.poolMode==='manual'){root.append(E('p',msg('pool.manualHint')));return;}
 const f=E('form'),enabled=field(f,msg('workspace.enableRotation'),checkbox(r.enabled)),period=E('select');period.append(...[['6h',msg('presentation.6Hours')],['24h',msg('presentation.24Hours')],['1week',msg('presentation.1Week')]].map(([v,l])=>new Option(l,v)));period.value=r.period;field(f,msg('workspace.rotationIntervalEvaluationWindow'),period);f.append(action(msg('workspace.saveRotationSettings'),()=>write('/api/rotation/settings',{enabled:enabled.checked,period:period.value})));root.append(f);
}
function regionSettings(root,r){
 const rules=structuredClone(r.regionRules),grid=E('div');grid.className='rules';const refs={};function drawRules(){grid.replaceChildren(...[msg('node_filter.region'),msg('presentation.enable'),msg('presentation.limit'),msg('workspace.mode'),msg('workspace.explore')].map(t=>E('b',t)));for(const [code,v]of Object.entries(rules)){const on=checkbox(v.enabled),limit=input(v.limit,'number'),mode=E('select'),slots=input(v.slots,'number');limit.min=0;limit.max=r.maxCapacity??45;slots.min=1;slots.max=5;mode.append(new Option(msg('presentation.limitOnly'),'limit'),new Option(msg('workspace.limitExplore'),'explore'));mode.value=v.mode;refs[code]={on,limit,mode,slots};grid.append(E('span',code),on,limit,mode,slots);}}drawRules();root.append(E('h3',msg('workspace.regionalLimitsKeepManualSettings')),grid);const add=field(root,msg('workspace.addRegion'),input(''));root.append(action(msg('workspace.addRule'),()=>{const code=add.value.trim().toUpperCase();if(!/^(?:[A-Z]{2}|OTHER)$/.test(code))throw Error(msg('workspace.enterATwoLetterRegionCodeOr'));for(const [k,v]of Object.entries(refs))rules[k]={enabled:v.on.checked,limit:Number(v.limit.value),mode:v.mode.value,slots:Number(v.slots.value)};rules[code]??={enabled:true,limit:5,mode:'limit',slots:1};drawRules();}),action(msg('workspace.saveRegionRules'),()=>write('/api/rotation/settings',{regionRules:Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,{enabled:v.on.checked,limit:Number(v.limit.value),mode:v.mode.value,slots:Number(v.slots.value)}]))})));
 const geo=E('form'),ge=field(geo,msg('workspace.enableExitVerification'),checkbox(r.geolocation.enabled)),gl=field(geo,msg('workspace.preferValidRegionLookupsForQuotas'),checkbox(r.geolocation.useLookup));geo.append(E('p',r.geolocation.tokenConfigured?msg('workspace.ipinfoLiteCanLookUpTheCountry'):msg('workspace.ipinfoLiteIsAnOptionalFallback')),E('p',msg('workspace.theTargetNodeContactsIpifyToFind')),action(msg('workspace.saveVerificationSettings'),()=>write('/api/geolocation/settings',{enabled:ge.checked,useLookup:gl.checked})));root.append(geo);planning(section(root,msg('workspace.viewRotationListAndRegionQuotas')),r);
}
async function previewRegion(mode,regionValue=''){try{const keys=[...state.selected],calibration=mode==='calibration',payload={keys,...(calibration?{}:{region:mode==='clear'?null:regionValue.trim().toUpperCase()})};const v=await json(calibration?'/api/geolocation/calibration/preview':'/api/geolocation/preview',payload),root=panel(calibration?msg('workspace.previewVerifiedRegionCorrections'):msg('workspace.previewRegionAssignments'));root.append(E('p',reportLabel(v.note)));fields(root,{[msg('workspace.readyToApply')]:v.applied??v.rows.length,[msg('presentation.skip')]:v.skipped??0});showData(root,msg('workspace.changesByRegion'),v.regions);const list=E('div');for(const n of v.rows)list.append(E('p',`${n.name}${msg('punctuation.colon')}${n.before} → ${n.after}${n.reason?msg('workspace.skipReason')+textValue('reason',n.reason):''}`));root.append(list,action(msg('workspace.applyPreview'),async()=>{await write(calibration?'/api/geolocation/calibration/apply':'/api/geolocation/settings',calibration?{...payload,token:v.token}:{overrides:{...payload,token:v.token}});$('detail').hidden=true;}));if(v.pendingKeys?.length)root.append(E('p',msg('workspace.pendingChecksRetainTheirQueuePositionsProposed')));}catch(e){fail(e);}}
function subscriptionPanel(root,n){fields(root,{[msg('workspace.purpose')]:n.kind==='front'?msg('workspace.singleHopEntry'):msg('presentation.exit'),[msg('presentation.status')]:n.displayStatus,[msg('workspace.nodes')]:n.count,[msg('presentation.lastSuccess')]:date(n.lastSuccessAt),[msg('workspace.nextUpdate')]:date(n.nextAt),...(n.error?{[msg('workspace.lastError')]:textValue('error',n.error)}:{}),[msg('workspace.url')]:n.displayUrl});const f=E('form'),url=field(f,msg('workspace.newSubscriptionUrlLeaveBlankToKeep'),input('','password')),on=field(f,msg('workspace.enableSource'),checkbox(n.enabled)),interval=field(f,msg('workspace.updateIntervalMinutes'),input(n.intervalMinutes,'number'));url.autocomplete='new-password';interval.min=1;interval.max=10080;f.append(action(msg('workspace.saveSubscriptionSettings'),async()=>{const value={id:n.id,enabled:on.checked,intervalMinutes:Number(interval.value)};if(url.value.trim())value.url=url.value.trim();await write('/api/subscriptions/settings',value);url.value='';}),action(msg('workspace.updateThisSubscriptionNow'),()=>write('/api/subscriptions/refresh',{id:n.id})));root.append(f);evidence(root,msg('workspace.recentChanges'),n.stats);}
async function downloadConfig(){try{const r=await request('/api/subscriptions/export',{});download(await r.blob(),'network-monitor-chain.yaml');}catch(e){fail(e);}}
function download(blob,name){const url=URL.createObjectURL(blob),a=E('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function exportCSV(){const rows=state.filtered.filter(r=>!state.selected.size||state.selected.has(r.key)),quote=v=>'"'+String(v??'').replaceAll('"','""').replace(/^[=+@-]/,"'$&")+'"';const cols=state.columns;download(new Blob(['\ufeff'+[cols.map(c=>quote(c.title)).join(','),...rows.map(r=>cols.map(c=>{const v=c.format(c.value(r));return quote(v instanceof Node?v.textContent:v);}).join(','))].join('\r\n')],{type:'text/csv;charset=utf-8'}),'network-monitor-'+state.view+'.csv');}
initQuality({
 json,panel,close:closePanel,fail,settings,badge,render,
 status:k=>statusNames[k]??msg('workspace.noChecksYet'),view:()=>state.view,paused:()=>state.paused,
 rebuild:()=>{if(state.analysis||state.chain)build();},
 history:()=>{if(state.view!=='history')navigate('history');else closePanel();$('search').value='';$('scope').value='runs';state.sort=null;if(state.chain)build();},
 showResults:(kind,runId)=>{
   navigate(kind);$('results').value=runId;$('scope').value=kind==='chain'?'combinations':'active';
   $('source').value=$('region').value=$('chain-rank').value='all';
   $('search').value='';state.sort=null;
   if(state.analysis||state.chain)build();
 }
});
setup();$('close-detail').onclick=closePanel;document.addEventListener('keydown',e=>{if(e.key!=='Escape'||document.querySelector('dialog[open]'))return;if(help.open)closeHelp();else closePanel();});$('refresh').onclick=()=>{void refresh();void loadComparison(true);void syncQuality(true);};$('pause').onclick=()=>{state.paused=!state.paused;$('pause').textContent=state.paused?msg('workspace.resumeUpdates'):msg('workspace.pauseUpdates');$('tools').querySelector('summary').textContent=state.paused?msg('workspace.pausedMore'):msg('workspace.more');if(state.paused){stopPreview();refreshLoop.pause();}else void refresh();};$('search').oninput=render;
$('chain-rank').onchange=()=>{state.sort=null;build();};$('scope').onchange=()=>{state.sort=null;closePanel();build();};for(const id of ['source','region'])$(id).onchange=render;
$('window').onchange=switchWindow;
$('window').onpointerenter=$('window').onfocus=prepareWindows;
$('score').onchange=()=>{state.sort=null;render();};
$('clear-selection').onclick=()=>{state.selected.clear();render();};$('export').onclick=exportCSV;$('settings').onclick=settings;
async function retrySelected(){try{const r=await write('/api/geolocation/verify',{keys:[...state.selected]});$('message').textContent=msg('workspace.newQueuedRateLimitedTotalUpTo', {v0: r.added, v1: r.duplicate, v2: r.throttled, v3: r.queued});}catch{}};

$('diagnostics').onclick=async()=>{
 stopPreview();
 const view=state.view,window=$('window').value,mode=$('score').value;
 const root=panel(msg('workspace.diagnosticsAndScheduling'));
 if(view==='subscriptions'){showData(root,msg('workspace.sourceUpdates'),state.subscriptions.sources);diagnosticRaw(root,state.subscriptions);return;}
 diagnosticRequest=new AbortController();
 const {signal}=diagnosticRequest,read=url=>json(url,undefined,signal),data={};
 root.append(E('p',msg('workspace.loadingFullDiagnostics')));
 try{
  if(view==='ordinary'){
   [data.rotation,data.analysis]=await Promise.all([read('/api/rotation'),read('/api/analysis?'+new URLSearchParams({window,mode}))]);
  }else if(view==='history'){
   [data.rotation,data.chain]=await Promise.all([read('/api/rotation'),read('/api/chain')]);
  }else data.chain=await read('/api/chain?'+new URLSearchParams({window}));
 }catch(e){if(!signal.aborted){root.replaceChildren(E('p',msg('workspace.couldNotLoadDiagnostics')));fail(e);}return;}
 if(signal.aborted)return;
 root.replaceChildren();
 if(view==='ordinary'||view==='history'){
 const r=data.rotation,collection=data.analysis?.collection;
 fields(root,{[msg('workspace.collectorStatus')]:collection?.ok?msg('presentation.healthy'):textValue('code',collection?.code??'NO_RECENT_COMPLETE_ROUND'),[msg('presentation.probeAdapter')]:collection?.round?.probeInterface??msg('workspace.unconfirmed'),[msg('workspace.nextRotation')]:date(r.nextDue),[msg('workspace.singleHopVerificationQueue')]:r.geolocation.queued});
 if(state.view==='ordinary'){
  root.append(E('h3',msg('workspace.singleHopVerificationAndRegionDiagnostics')));const controls=E('div');controls.className='diagnostic-controls';root.append(controls);
  const filter=E('select');filter.id='verification';filter.append(...[['all',msg('workspace.all')],['pending',msg('presentation.pendingVerification')],['verified',msg('node_filter.verified')],['failed',msg('presentation.lastFailure')]].map(([v,l])=>new Option(l,v)));filter.value=state.verification;filter.onchange=()=>{state.verification=filter.value;render();};field(controls,msg('workspace.verificationFilterMainTable'),filter);
  const manual=field(controls,msg('presentation.manualRegion'),input(''));manual.id='manual-region';manual.maxLength=5;manual.placeholder='JP / OTHER';
  for(const [id,label,fn] of [['calibrate',msg('workspace.useVerifiedRegions'),()=>previewRegion('calibration')],['manual',msg('workspace.previewManualAssignment'),()=>previewRegion('manual',manual.value)],['clear-override',msg('workspace.clearAssignmentOrCorrection'),()=>previewRegion('clear')],['retry-verification',msg('workspace.retryVerificationForSelectedNodes'),retrySelected]]){const b=action(label,fn);b.id=id;b.dataset.selectionAction='1';b.disabled=!state.selected.size;controls.append(b);}
  root.append(E('p',msg('workspace.vacanciesAreFilledInFifoOrderUsing')));
 }
 showData(root,msg('workspace.collectionDetails'),collection);planning(root,r);diagnosticRaw(root,data);
 }else {const round=data.chain.round;
 fields(root,{[msg('presentation.probeAdapter')]:round?.probeInterface??msg('workspace.unconfirmed'),...(round?.error?{[msg('presentation.collectionError')]:textValue('error',round.error)}:{})});
 const {chain}=data;
 showData(root,msg('workspace.chainRoundsCoverageBudget'),{round,producer:chain.producer,coverage:chain.evaluation?.coverage,settings:chain.settings,pending:chain.pending,sourceError:chain.sourceError});if(chain.backSelection)showData(root,msg('presentation.exitSelectionCriteria'),chain.backSelection);diagnosticRaw(root,chain);}};
$('batch').onchange=async()=>{if(!$('batch').value)return;try{const generation=refreshLoop.generation,r=await json('/api/chain?batch='+encodeURIComponent($('batch').value));if(generation!==refreshLoop.generation)return;const root=panel(msg('workspace.pastBatch')+date(r.batch.startedAt));fields(root,{[msg('presentation.phase')]:statusNames[r.batch.phase],[msg('workspace.start')]:date(r.batch.startedAt),[msg('workspace.end')]:date(r.batch.endedAt),[msg('presentation.pairs')]:r.batch.targets.length,[msg('workspace.hoursObserved')]:r.batch.durationMs/3600000});showData(root,msg('workspace.originalBatchEvaluation'),r.evaluation);root.append(action(msg('workspace.exportBatchCsv'),async()=>download(await (await request('/chain.csv?batch='+r.batch.id)).blob(),'chain-batch.csv')));}catch(e){fail(e);}};
$('more-history').onclick=async()=>{try{const generation=refreshLoop.generation,report=await json('/api/history?before='+state.cursor);if(generation!==refreshLoop.generation)return;const r=report.rotation;state.older.push(...r.logs);state.cursor=r.nextLogCursor;build();}catch(e){fail(e);}};
void refresh();
