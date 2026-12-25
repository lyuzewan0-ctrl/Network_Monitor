import {msg,locale,number} from './i18n.mjs';
import {categoryCode,facts,evaluate,label,emptyFilter} from './node-filter.mjs';
import {filterEditor,savedFilter,storeFilter} from './filter-editor.mjs';
import {medianSpeed} from './presentation.mjs';
const $=id=>document.getElementById(id);
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const fmt=(x,d=1)=>x==null?'—':number(x,d);
const pct=x=>x==null?'—':fmt(x*100,0)+'%';
const date=x=>new Date(x).toLocaleString(locale,{hour12:false});
const mib=x=>fmt(x/1048576,2);
const labels={history:msg('quality.downloadQualityHistory'),online:msg('quality.connectivity'),latency:msg('quality.p95Latency'),region:msg('node_filter.region'),speed:msg('quality.downloadSpeed'),stability:msg('quality.longTermStability'),loading:msg('quality.readMonitorData')};
const messages={INVALID_ENDPOINTS:msg('quality.removeDuplicateUrlsEnableOneSiteIn'),
  CERTIFICATE:msg('quality.testSiteCertificateError'),LOCAL_CONNECT:msg('quality.localCoreConnectionError'),INVALID_BUDGET:msg('quality.the24HourBudgetMustCoverAt'),INVALID_URL:msg('quality.enterAPublicHttpsUrlWithoutCredentials'),
  INVALID_SETTINGS:msg('quality.invalidSettingsCheckRangesStepsAndRegion'),INVALID_DEPENDENCY:msg('quality.upstreamTaskDeletedOrCircularReferenceDetected'),
  CHANGED:msg('quality.configurationOrRunStatusChangedRefreshAnd'),BUSY:msg('quality.taskRunningWaitOrStopItBefore'),
  QUALITY_UNAVAILABLE:msg('quality.speedServiceUnavailableCheckTheDatabaseAnd'),UPSTREAM:msg('quality.upstreamResultsMissingExpiredOrAffectedBy'),
  TASK_ERROR:msg('quality.monitoringDataUnavailable'),INTERRUPTED:msg('quality.previousProcessInterrupted'),CANCELLED:msg('presentation.stopped'),running:msg('exclusions.inProgress'),ok:msg('presentation.completed'),
  LIMIT:msg('quality.dataLimitReached'),EOF:msg('quality.downloadComplete'),DURATION:msg('quality.timeLimitReached'),STALE:msg('quality.staleEvidenceOrOffline'),ROUTE:msg('quality.outboundVerificationFailed'),
  TIMEOUT:msg('quality.downloadTimedOut'),TLS:msg('quality.certificateOrHandshakeFailed'),CONNECT:msg('quality.proxyConnectionFailed'),NETWORK:msg('quality.transferInterrupted'),EMPTY:msg('quality.emptyResponse'),CONTENT:msg('quality.unexpectedContent'),
  CORE:msg('quality.coreOrSubscriptionUnavailable'),TARGET_CHANGED:msg('quality.targetChanged'),EXCLUDED:msg('workspace.excluded'),PENDING:msg('quality.testingSpeed')};
const explain=code=>Object.hasOwn(messages,code)?messages[code]:code;
const option=(key,text,selected)=>`<option value="${esc(key)}" ${selected?'selected':''}>${esc(text)}</option>`;
const badge=(text,cls='')=>`<span class="badge ${cls}">${esc(text)}</span>`;
const num=(name,label,value,min,max,step=1)=>`<label>${label}<input type="number" name="${name}" min="${min}" max="${max}" step="${step}" required value="${value}"></label>`;

let state=null,current=null,editRevision,ui,loading,refreshed=0,generation=0;
let index=new Map();
let pendingDetail;
const identity=n=>n.id+'@'+n.configVersion;
const lookup=(kind,row)=>index.get(kind+':'+row.key+'@'+row.configVersion);
const days=()=>Number($('days').value);
const filterIds=['results','minEffective','speedState'];
let pool,editor,activeFilter=emptyFilter(),poolRows=[];
const values=row=>facts(row,lookup(ui.view(),row),state?.now);
function mirror(){
 const quick=activeFilter.conditions.find(c=>c.key==='effectiveAvg'&&!c.exclude&&c.max==null);
 $('minEffective').value=quick?.min??'';
 if(ui.view()==='ordinary'){
  for(const key of ['source','region']){
   const c=activeFilter.conditions.find(n=>n.key===key&&!n.exclude&&n.values.length===1);
   const el=$(key);
   el.value=[...el.options].find(o=>(key==='region'?o.value:o.text)===c?.values[0])?.value??'all';
  }
 }
 const status=activeFilter.conditions.find(c=>c.key==='speedState'&&!c.exclude&&c.values.length===1);
 $('speedState').value=[...$('speedState').options].find(o=>o.value===categoryCode('speedState',status?.values[0]))?.value??'';
}
function update(next){
 const changed=next.days!==activeFilter.days;
 activeFilter=next;
 if(!storeFilter(ui.view(),next))$('message').textContent=msg('quality.browserStorageUnavailableFiltersApplyToThis');
 mirror();
 if(changed){index.clear();void syncQuality(true);}
 ui.render();
}
export function poolFilters(s){
 const view=s.view;
 if(!['ordinary','chain'].includes(view))return;
 poolRows=s.rows;
 const signature=view+!!s.reputation?.enabled;
 if(pool===signature)return;
 pool=signature;
 activeFilter=savedFilter(view);
 const changed=days()!==activeFilter.days;
 editor=filterEditor($('pool-filter'),{scope:view,value:activeFilter,ip:s.reputation?.enabled,daysControl:$('days'),
  available:k=>poolRows.map(n=>values(n)[k]),onChange:update});
 mirror();
 if(changed){index.clear();void syncQuality(true);}
 const quick=(key,condition)=>{
  const conditions=activeFilter.conditions.filter(c=>c.key!==key||c.exclude||c.max!=null||c.values?.length>1);
  if(condition)conditions.push(condition);
  const next={...activeFilter,conditions};editor.replace(next);update(next);
 };
 for(const key of ['source','region'])$(key).onchange=e=>{
  const el=e.target;
  if(!directScope(ui.view(),$('scope').value)){ui.render();return;}
  quick(key,el.value!=='all'&&{key,values:[key==='region'?el.value:el.selectedOptions[0].text]});
 };
 $('minEffective').oninput=e=>{
  const el=e.target;
  if(el.validity.valid)quick('effectiveAvg',el.value!==''&&{key:'effectiveAvg',min:el.valueAsNumber});
 };
 $('speedState').onchange=e=>quick('speedState',e.target.value&&{key:'speedState',values:[e.target.value]});
}
export function poolTags(tags,action){
 if(!directScope(ui.view(),$('scope').value))return {count:0};
 const remove=c=>{
  const next={...activeFilter,conditions:c?activeFilter.conditions.filter(n=>n!==c):[]};
  editor.replace(next);update(next);
 };
 for(const c of activeFilter.conditions)tags.append(action(label(c)+' ×',()=>remove(c)));
 return {count:activeFilter.conditions.length,clear:()=>remove()};
}

function error(e){
  const reason=explain(e.message)||msg('quality.requestFailed');
  if($('problem'))$('problem').textContent=reason;
  else ui.fail(Error(reason));
}
function panel(title,html){
  const root=ui.panel(title);
  editRevision=state.revision;
  root.innerHTML='<p role="alert" id="problem"></p><div id="body" class="quality-form">'+html+'</div>';
  $('close-detail').focus();
}
function status(data){
  current=data.current;
  Object.assign(state,data);
  if(data.runs){
    const selected=$('results').value;
    $('results').innerHTML=option('',msg('presentation.any'))+data.runs.filter(r=>r.status==='ok').map(r=>option(r.id,r.name+' · '+date(r.started),String(r.id)===selected)).join('');
  }
  const due=state.schedule.filter(t=>t.next!=null).map(t=>t.next);
  const pool=state.config.pool;
  const button=$('pool-speed');
  button.hidden=!pool;
  if(pool){
    button.textContent=pool.enabled?msg('quality.autoTestsEvery')+pool.minutes+msg('quality.min')+pool.perRun+msg('export.items'):msg('quality.autoTestsOff');
    button.title=msg('quality.openDownloadSettingsToAdjustAutomaticPool');
  }
  $('meter').value=Math.min(1,state.used/(state.config.dailyMiB*1048576));
  $('stop').hidden=!current||ui.view()==='subscriptions';
  $('quality-status').textContent=state.error?explain(state.error):current?
    current.name+' · '+labels[current.stage]+(current.total?' '+current.completed+'/'+current.total:''):
    due.length?msg('quality.nextRun')+(Math.min(...due)>state.now?date(Math.min(...due)):msg('quality.waitingForScheduler')):msg('quality.scheduleOff');
}
function install(data){
  state=data;
  state.nodes.sort((a,b)=>a.kind.localeCompare(b.kind)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
  index=new Map(data.nodes.filter(n=>!n.archived).map(n=>[identity(n),n]));
  refreshed=Date.now();
  status(data);
  ui.rebuild();
  const pending=pendingDetail;
  pendingDetail=null;
  if(pending?.block.isConnected&&!$('detail').hidden){
    pending.block.remove();
    qualityDetails(pending.root,pending.row);
  }
}
// Prefer the dashboard's indexed window or pending full request. A cold
// dialog only needs download statistics, not both pools' stability rankings.
const downloads=new Map();
export async function poolQuality(windowDays){
  if(state?.days===windowDays&&Date.now()-refreshed<60000)return state;
  if(downloads.has(windowDays))return downloads.get(windowDays);
  const key='pool:'+windowDays;
  if(!downloads.has(key))downloads.set(key,ui.json('/api/pool-speed?days='+windowDays).finally(()=>downloads.delete(key)));
  return downloads.get(key);
}
function dashboardQuality(windowDays){
  if(!downloads.has(windowDays)){
    const job=ui.json('/api/quality?days='+windowDays).finally(()=>downloads.delete(windowDays));
    downloads.set(windowDays,job);
  }
  return downloads.get(windowDays);
}
export async function syncQuality(force=false){
  if(!ui||ui.view()==='subscriptions'||!force&&(document.hidden||ui.paused()||loading||document.querySelector('.pool-dialog[open]')))return;
  const seq=++generation;
  loading=true;
  const windowDays=days();
  try{
    if(!force&&state&&Date.now()-refreshed<60000){
      const brief=await ui.json('/api/quality?view=status&known='+encodeURIComponent(state.stamp));
      if(seq!==generation)return;
      if(brief.revision===state.revision&&brief.stamp===state.stamp){
        status(brief);return;
      }
    }
    const data=await dashboardQuality(windowDays);
    if(seq===generation)install({...data,days:windowDays});
  }catch{
    if(seq!==generation)return;
    refreshed=0;
    $('quality-status').textContent=msg('quality.speedDataUnavailableRefreshToRetry');
    if(!state)$('quality-summary').textContent=msg('quality.speedDataUnloaded');
  }finally{if(seq===generation)loading=false;}
}

function resultText(r){
  const speed=r.steps.find(s=>s.type==='speed');
  if(r.status!=='ok')return explain(r.status);
  if(!speed)return msg('quality.passed2775')+r.passed.length+msg('export.items');
  const reasons=Object.entries(speed.failures).map(([code,n])=>explain(code)+' '+n);
  return [msg('quality.tested2776')+speed.tested,msg('quality.passed2775')+r.passed.length,speed.cooldown?msg('quality.skippedForCooldown')+speed.cooldown:'',
    speed.budget?msg('quality.skippedForBudget')+speed.budget:'',...reasons].filter(Boolean).join(' · ');
}
async function act(action,extra={}){
  const editing=['run','save'].includes(action);
  try{
    const result=await ui.json('/api/quality',{action,revision:editing?editRevision:state.revision,...extra});
    ++generation;loading=false;
    if(action==='save')state.config=extra.config;
    status(result);
    if(editing)ui.close();
    $('error').hidden=true;
    $('message').textContent=action==='save'?msg('app.settingsSaved'):action==='cancel'?msg('quality.stopRequested'):msg('quality.submittedCheckRunHistoryForEachStep');
    ui.rebuild();
    if(action==='save'||!current)await syncQuality(true);
  }catch(e){error(e);}
}
export function resetFilters(){
  pool=null;
  for(const id of filterIds){
    if($(id).type==='checkbox')$(id).checked=false;
    else $(id).value='';
  }
}
export function initQuality(callbacks){
  ui=callbacks;
  const shortcut=document.createElement('button');
  shortcut.id='pool-speed';shortcut.hidden=true;
  shortcut.onclick=settingsForm;
  $('quality-status').before(shortcut);
  $('days').onchange=()=>{ui.close();syncQuality(true);};
  $('results').onchange=ui.render;
  $('quality-runs').onclick=()=>ui.history();
  $('stop').onclick=()=>current&&act('cancel',{run:current.id});
  setInterval(()=>{if(current)void syncQuality();},4000);
}
const directScope=(view,scope)=>view==='ordinary'&&scope!=='queue'||view==='chain'&&['tree','combinations'].includes(scope);
const basis=q=>q?.zeroFailures===false?msg('quality.successesOnly'):msg('quality.validFailuresAsZero');
const few=q=>(q.zeroFailures?q.tests:q.count)<2;
function summaryText(q){
  if(!q)return msg('quality.matchingSpeedDataUnavailable');
  const status=!q.attempts?msg('quality.untested'):!q.tests?msg('quality.invalidChecksOnly'):!q.count?msg('quality.allSpeedTestsFailed'):few(q)?msg('quality.tooFewSamplesForVariation'):msg('quality.tested');
  return [status,basis(q),msg('quality.downloadQuality')+fmt(q.downloadScore,2)+' · P20 '+fmt(q.p20,2)+msg('quality.mbpsDownsideDeviation')+pct(q.downsideCV),msg('quality.successful')+q.count+msg('quality.valid')+q.tests+msg('ordinary_editor.successRate')+pct(q.successRate),
    msg('quality.validFailures')+q.validFailures+msg('quality.invalid2757')+q.invalid+msg('quality.inherited2756')+q.inherited,
    q.lastAt?msg('quality.lastSuccess')+fmt(q.last,2)+' Mbps · '+date(q.lastAt):''].filter(Boolean).join(' · ');
}
export function qualityMatch(row){
  if(!directScope(ui.view(),$('scope').value))return true;
  const q=lookup(ui.view(),row),run=$('results').value;
  return (!activeFilter.conditions.length||evaluate(activeFilter,values(row))===true)&&
    (!run||q&&state.runs.find(r=>String(r.id)===run)?.passed.includes(identity(q)));
}
export function qualityControls(view,scope){
  const direct=directScope(view,scope);
  const summary=view==='chain'&&['fronts','backs'].includes(scope);
  const history=view==='history'&&['runs','archive'].includes(scope);
  $('quality-filter').hidden=(!['ordinary','chain'].includes(view)&&scope!=='archive')||view==='chain'&&!direct&&!summary&&$('back-filter').hidden&&$('chain-rank-label').hidden;
  $('quality-fields').hidden=!direct;
  $('quality-strip').hidden=!history;
  $('quality-runs').hidden=!['ordinary','chain'].includes(view);
  $('quality-window').hidden=!(direct||summary||history&&scope==='archive');
  if($('quality-filter').hidden)$('quality-filter').open=false;
  if(!state||!history)return;
  $('quality-summary').textContent=msg('quality.last24HoursMibIncludingReservations', {v0: mib(state.used), v1: state.config.dailyMiB});
}

export function qualityColumns(s,scope,c){
  const {view}=s;
  if(view==='history'&&scope==='runs'){
    s.rows=(state?.runs??[]).map(r=>({...r,key:'run-'+r.id,reason:resultText(r)}));
    s.columns=[c('name',msg('quality.testTasks')),c('started',msg('presentation.startTime'),'started',date),c('status',msg('presentation.status'),r=>explain(r.status)),
      c('input',msg('quality.input')),c('passed',msg('quality.passed2737'),r=>r.passed.length),c('reason',msg('quality.runResults'))];
    $('summary').textContent=msg('quality.last30RunsSelectToReviewSteps');return;
  }
  const archive=view==='history'&&scope==='archive';
  if(archive){
    s.rows=(state?.nodes??[]).filter(n=>n.archived).map(n=>({...n,key:identity(n)+'#'+n.policy}));
    s.columns=[c('name',msg('quality.pastItems')),c('kind',msg('workspace.type'),r=>r.kind==='chain'?msg('workspace.chain'):msg('workspace.singleHop')),c('configVersion',msg('presentation.configurationVersion')),c('policy',msg('quality.speedTestPolicy'),r=>'v'+r.policy)];
    $('summary').textContent=msg('quality.removedOrSupersededItemsInTheSelected');
  }
  if(view==='chain'&&['fronts','backs'].includes(scope)){
    const axis=scope==='fronts'?'frontKey':'backKey';
    for(const row of s.rows){
      const paths=s.chain.batch.targets.filter(n=>n[axis]===row.key&&n.backKey);
      row.pathSpeeds=paths.map(p=>({name:p.name,speed:lookup('chain',p)?.avg}));
      row.medianSpeed=medianSpeed(row.pathSpeeds);
    }
    s.columns.push(c('medianSpeed',msg('quality.medianPairSpeedMbps'),'medianSpeed',v=>fmt(v,2)));
    return;
  }
  if(!archive&&!directScope(view,scope))return;
  const item=n=>archive?n:lookup(view,n);
  if(view==='chain')s.columns.push(c('currentState',msg('presentation.lastCheck'),n=>ui.status(n.currentState),ui.badge));
  s.columns.push({...c('speed',state?.config.zeroFailures===false?msg('quality.avgOnSuccessMbps'):msg('quality.effectiveMbps'),n=>item(n)?.avg,v=>fmt(v,2)),hint:n=>summaryText(item(n))},
    c('speedCV',msg('quality.speedCv'),n=>item(n)?.cv,pct),
    c('downloadScore',msg('node_filter.downloadQualityScore'),n=>item(n)?.downloadScore,v=>fmt(v,2)),
    c('p20','P20 Mbps',n=>item(n)?.p20,v=>fmt(v,2)),c('downsideCV',msg('node_filter.downsideDeviationCv'),n=>item(n)?.downsideCV,pct),
    c('peak',msg('quality.eveningMbps'),n=>item(n)?.peak,v=>fmt(v,2)),
    c('lastSpeed',msg('quality.latestMbps'),n=>item(n)?.last,v=>fmt(v,2)),c('lastAt',msg('quality.lastSuccessfulTest'),n=>item(n)?.lastAt,date),
    c('speedCount',msg('quality.successfulTestsAttempts'),n=>item(n)?item(n).count+' / '+item(n).attempts:null));
}
export function qualityCell(td,key,row){
  const q=lookup(ui.view(),row);
  if(['speed','speedCV','downloadScore','p20','downsideCV','peak','speedCount'].includes(key))td.title=summaryText(row.archived?row:q);
  if(key==='medianSpeed')td.title=msg('quality.currentPairsWithAnAverageUnderThe');
  if(key==='name'&&['ordinary','chain'].includes(ui.view())){
    const code=ui.view()==='ordinary'?row.effectiveRegion:row.exit?.current?row.exit.region:null;
    if(/^[A-Z]{2}$/.test(code??'')){
      const tag=document.createElement('small');tag.className='region-code';tag.textContent=code;
      tag.title=ui.view()==='ordinary'?msg('presentation.quotaRegion'):msg('workspace.finalExitRegion');
      td.prepend(tag);
    }
  }
}
export function qualitySettings(root){
  const group=document.createElement('div');group.className='quality-links';
  root.append(group);
  for(const [name,open] of [[msg('quality.downloadTests'),settingsForm],[msg('quality.customTestTasks'),taskList]]){
    const b=document.createElement('button');b.textContent=name;
    if(open===settingsForm&&state?.config?.pool){
      const pool=state.config.pool;
      b.textContent+=' · '+(pool.enabled?msg('export.every')+pool.minutes+msg('export.minutes2195'):msg('workspace.off'));
    }
    b.onclick=async()=>{
      if(!state)await syncQuality(true);
      if(!state)return error(Error('QUALITY_UNAVAILABLE'));
      if(group.isConnected)open();
    };
    group.append(b);
  }
}
function runDetails(root,r){
  const steps=r.steps.map(s=>[labels[s.type],s.input,s.output,s.type==='speed'?resultText(r):'—']);
  root.innerHTML=`<p>${date(r.started)} · ${esc(explain(r.status))}</p>${table([msg('quality.step'),msg('quality.input'),msg('quality.passed2737'),msg('presentation.details')],steps)}`;
  const picks=state.nodes.filter(n=>!n.archived&&r.passed.includes(identity(n)));
  root.insertAdjacentHTML('beforeend',`<h3>${msg('quality.passed')} ${r.passed.length} ${msg('quality.items2736')}</h3>${table([msg('chain.item'),msg('workspace.type'),msg('presentation.configurationVersion')],picks.map(n=>[n.name,n.kind==='ordinary'?msg('workspace.singleHop'):msg('workspace.chain'),n.configVersion]))}`);
  if(picks.length<r.passed.length)root.append(msg('quality.someItemsHaveLeftThePoolOr'));
  for(const kind of ['ordinary','chain']){
    const count=picks.filter(n=>n.kind===kind&&!n.archived).length;
    if(!count)continue;
    const b=document.createElement('button');
    b.textContent=msg('quality.view', {v0: kind==='ordinary'?msg('quality.singleHopNodes'):msg('exclusions.chainPair'), v1: count});
    b.onclick=()=>ui.showResults(kind,r.id);
    root.append(b);
  }
}
export function qualityDetails(root,row){
  if(row.steps&&ui.view()==='history'){runDetails(root,row);return;}
  if(row.pathSpeeds){
    root.insertAdjacentHTML('beforeend',("<h3>"+msg('quality.medianPairSpeed')+" ")+fmt(row.medianSpeed,2)+' Mbps</h3>'+
      table([msg('quality.currentPairs'),msg('presentation.averageMbps')],row.pathSpeeds.map(p=>[p.name,fmt(p.speed,2)])));
    return;
  }
  if(row.role==='queue'||ui.view()==='chain'&&!row.backKey)return;
  const item=row.archived?row:lookup(ui.view(),row);
  const block=document.createElement('div');block.className='quality-data';root.append(block);
  if(!item){
    if(!state)pendingDetail={block,root,row};
    block.textContent=!state&&loading?msg('quality.loadingSpeedData'):msg('quality.noSpeedDataForThisVersion');
    return;
  }
  void historyChart(block,item,state.days,state.config);
}
function activeSites(c,id){
  const o=c.overrides.find(item=>item.id===id&&!item.inherit)??c;
  const urls=o.cross?o.endpoints.filter(e=>e.enabled).map(e=>e.url):[o.url];
  return JSON.stringify(urls.map(u=>URL.canParse(u)?new URL(u).href:u));
}

function siteEditor(c,sources){
  const scope=$('siteScope'),inherit=$('inherit'),cross=$('cross'),list=$('endpoints');
  const draft=structuredClone(c);
  const candidates=[
    ['Cloudflare','https://speed.cloudflare.com/__down?bytes=4194304'],
    ['OVH','https://proof.ovh.net/files/10Mb.dat'],
    ['Init7','https://speedtest.init7.net/1GB.dd'],
    ['wilhelm.tel','https://speedtest.wtnet.de/files/1000mb.rbin']
  ];
  const global={url:draft.url,cross:draft.cross,endpoints:draft.endpoints};
  if(!global.endpoints.length)global.endpoints.push({url:draft.url,enabled:true});
  const drafts=new Map([['',global],...draft.overrides.map(o=>[o.id,o])]);
  const names=new Map(sources.map(s=>[s.id,s.name+' · '+(s.kind==='back'?msg('export_tools.chainExit'):msg('workspace.singleHop'))]));
  for(const o of draft.overrides)if(!names.has(o.id))names.set(o.id,msg('quality.unlinkedSource')+o.id.slice(0,8));
  for(const [id,name] of names)scope.add(new Option(name,id));
  const canonical=url=>URL.canParse(url)?new URL(url).href:url;
  function summary(){
    const local=drafts.get(scope.value);
    const current=local&&!local.inherit?local:global;
    const urls=current.cross?current.endpoints.filter(e=>e.enabled).map(e=>e.url):[current.url];
    $('siteSummary').textContent=(current===global?msg('quality.global'):msg('quality.custom2726'))+' · '+(current.cross?msg('quality.alternating'):msg('quality.singleSite'))+' · '+
      (urls.map(url=>URL.canParse(url)?new URL(url).hostname:msg('quality.required')).join(' → ')||msg('quality.enableAUrl'));
    for(const opt of scope.options)if(opt.value)opt.textContent=names.get(opt.value)+
      (drafts.get(opt.value)?.inherit===false?msg('quality.custom'):msg('quality.inherited'));
  }
  function draw(){
    const id=scope.value,o=drafts.get(id);
    $('inheritRow').hidden=!id;
    inherit.checked=!!id&&(!o||o.inherit);
    $('siteEditor').hidden=inherit.checked;
    list.replaceChildren();
    summary();
    if(inherit.checked)return;
    cross.checked=o.cross;
    cross.onchange=()=>{o.cross=cross.checked;summary();};
    const endpoints=o.endpoints;
    let single=endpoints.find(e=>e.enabled&&canonical(e.url)===canonical(o.url))??endpoints.find(e=>e.enabled);
    o.url=single?.url??'';
    for(const [i,e] of endpoints.entries()){
      const box=document.createElement('div');box.className='endpoint';
      box.innerHTML=("<input type=\"url\" placeholder=\"https://…\" "+'maxlength="1024" required aria-label="'+msg('quality.testUrl')+" ")+(i+1)+'">'+
        ("<div class=\"actions\"><label><input type=\"checkbox\">"+msg('presentation.enable')+"</label><label><input type=\"radio\" name=\"single\">"+msg('quality.singleSite')+"</label>")+
        ("<button type=\"button\" aria-label=\""+msg('quality.moveUp')+"\">↑</button><button type=\"button\" aria-label=\""+msg('quality.moveDown')+"\">↓</button><button type=\"button\">"+msg('quality.delete')+"</button></div>");
      const [url,enabled,pick]=box.querySelectorAll('input');
      url.value=e.url;
      url.oninput=()=>{e.url=url.value.trim();if(single===e)o.url=e.url;summary();};
      enabled.checked=e.enabled;enabled.onchange=()=>{e.enabled=enabled.checked;draw();};
      pick.checked=single===e;pick.disabled=!e.enabled;
      pick.onchange=()=>{single=e;o.url=e.url;summary();};
      const [up,down,remove]=box.querySelectorAll('button');
      up.disabled=!i;down.disabled=i===endpoints.length-1;remove.disabled=endpoints.length===1;
      function move(offset){
        endpoints.splice(i,1);
        if(offset)endpoints.splice(i+offset,0,e);
        draw();
      }
      up.onclick=()=>move(-1);down.onclick=()=>move(1);remove.onclick=()=>move(0);
      list.append(box);
    }
    const add=url=>{endpoints.push({url,enabled:true});draw();list.lastChild.firstChild.focus();};
    $('addEndpoint').disabled=endpoints.length>=32;
    $('addEndpoint').onclick=()=>add('');
    $('siteCandidates').replaceChildren();
    for(const [name,url] of candidates){
      const button=document.createElement('button');
      button.type='button';button.textContent=name;button.title=url;
      button.disabled=endpoints.length>=32||endpoints.some(e=>canonical(e.url)===url);
      button.onclick=()=>add(url);
      $('siteCandidates').append(button);
    }
    summary();
  }
  scope.onchange=draw;
  inherit.onchange=()=>{
    if(!drafts.has(scope.value))drafts.set(scope.value,{...structuredClone(global),id:scope.value});
    drafts.get(scope.value).inherit=inherit.checked;
    draw();
  };
  draw();
  return next=>{
    for(const [id,o] of drafts){
      const urls=o.endpoints.map(e=>canonical(e.url));
      const active=o.endpoints.filter(e=>e.enabled);
      const badURL=urls.some(url=>!URL.canParse(url)||new URL(url).protocol!=='https:');
      if(badURL||!active.length||o.cross&&active.length<2||new Set(urls).size!==urls.length){
        if(o.inherit){
          // Discard incomplete edits when the user switches back to inheritance.
          drafts.set(id,{...(c.overrides.find(x=>x.id===id)??structuredClone(global)),id,inherit:true});
          continue;
        }
        scope.value=id;scope.closest('details').open=true;draw();
        error(Error(badURL?'INVALID_URL':'INVALID_ENDPOINTS'));
        return false;
      }
    }
    Object.assign(next,global,{overrides:[...drafts.values()].slice(1)});
    return true;
  };
}
function settingsForm(){
  const c=state.config;
  const nextPool=state.schedule.find(t=>t.id==='@pool')?.next;
  panel(msg('quality.downloadTests'),`<form id="form">
  <label><strong>${msg('quality.scheduledPoolSpeedTests')}</strong><input type="checkbox" name="poolEnabled" ${c.pool.enabled?'checked':''}></label>
  <div class="hint">${msg('quality.nodesAndPairsShareSlotsTestsSkip')}</div>
  ${num('poolMinutes',msg('quality.testIntervalMinutes'),c.pool.minutes,15,43200)}
  ${num('poolPerRun',msg('quality.maximumItemsPerRound'),c.pool.perRun,1,40)}
  <p class="hint" id="pool-estimate" role="status"></p>
  ${nextPool!=null?("<div class=\"hint\">"+msg('quality.currentSchedule')+" ")+(nextPool>state.now?msg('quality.next')+date(nextPool):msg('quality.waitingForScheduler'))+'</div>':''}
  ${num('dailyMiB',msg('quality.rolling24HourBudgetMib'),c.dailyMiB,0.25,4096,'any')}
  <details><summary>${msg('quality.testSitesAndStatistics')} ${c.cross?msg('quality.alternating'):msg('quality.singleSite')} · ${basis(c)}</summary>
  <p class="hint">${msg('quality.eachTestUsesOneSiteAlternatingTests')}</p>
  <label>${msg('quality.appliesTo')}<select id="siteScope"><option value="">${msg('quality.globalSettings')}</option></select></label>
  <label id="inheritRow">${msg('quality.inheritGlobalSettings')}<input id="inherit" type="checkbox"></label>
  <p class="hint" id="siteSummary" aria-live="polite"></p>
  <div id="siteEditor">
  <label>${msg('quality.alternateSites')}<input id="cross" type="checkbox" ${c.cross?'checked':''}></label>
  <div id="endpoints"></div>
  <button type="button" id="addEndpoint">${msg('quality.addTestUrl')}</button>
  <details class="siteCandidates"><summary>${msg('quality.publicTestSites')}</summary>
  <div class="actions" id="siteCandidates"></div>
  <div class="hint">${msg('quality.selectToAddThenSaveUsePublic')}</div></details>
  </div>
  <label>${msg('quality.countValidFailuresAs0Mbps')}<input id="zeroFailures" type="checkbox" ${c.zeroFailures?'checked':''}></label>
  <div class="hint">${msg('quality.allSourcesShareThisOptionDownloadQuality')}</div>
  </details><details><summary>${msg('quality.advancedDownloadsAndEveningPeak')}</summary>
  ${num('seconds',msg('quality.timeLimit130Seconds'),c.seconds,1,30)}
  ${num('sampleMiB',msg('quality.perTestLimit025128Mib'),c.sampleMiB,0.25,128,'any')}
  ${num('concurrency',msg('quality.concurrentDownloads14'),c.concurrency,1,4)}
  ${num('perRun',msg('quality.maxItemsPerCustomTaskRound'),c.perRun,1,40)}
  <div class="hint">${msg('quality.allTestsShareARollingResponseBody')}</div>
  <h3>${msg('quality.eveningPeakServerLocalTime')}</h3>
  <div class="fields">${num('peakStart',msg('quality.startHour'),c.peakStart,0,23)}${num('peakEnd',msg('quality.endHourExclusive'),c.peakEnd,1,24)}</div>
  </details><div class="actions sticky"><button type="button" id="back">${msg('workspace.monitorSettings')}</button><button class="primary">${msg('index.saveSettings')}</button></div></form>`,'settings');
  $('back').onclick=ui.settings;
  const form=$('form'),fields=form.elements;
  const collect=siteEditor(c,state.sources??[]);
  form.addEventListener('invalid',event=>{
    const section=event.target.closest('details');
    if(section)section.open=true;
  },true);
  const estimate=()=>{
    const enabled=fields.poolEnabled.checked;
    fields.poolMinutes.disabled=fields.poolPerRun.disabled=!enabled;
    const hint=$('pool-estimate');
    if(!enabled){hint.textContent=msg('quality.savingPausesAutomaticPoolSpeedTestsAnd');return;}
    const [period,batch,size,budget]=['poolMinutes','poolPerRun','sampleMiB','dailyMiB'].map(k=>fields[k].valueAsNumber);
    if(![period,batch,size,budget].every(v=>v>0)||size>budget){hint.textContent=msg('quality.checkTheIntervalCountAndBudget');return;}
    const online=state.nodes.filter(n=>!n.archived&&!n.excluded&&n.online&&n.configVersion).length;
    const slots=Math.min(online,batch)*1440/period;
    const capacity=Math.min(slots,Math.floor(budget/size));
    hint.textContent=msg('quality.onlineAndEligible')+online+msg('quality.items')+(capacity?
      msg('quality.atFullCapacityWithNoOtherTasks')+fmt(capacity,1)+msg('quality.testsAbout')+fmt(online*24/capacity,1)+msg('quality.hoursPerCycle'):
      msg('quality.noEligibleItemsRightNow'));
  };
  form.oninput=estimate;estimate();
  form.onsubmit=e=>{
    e.preventDefault();const next=structuredClone(c);
    if(!collect(next))return;
    next.zeroFailures=$('zeroFailures').checked;
    next.pool.enabled=e.target.elements.poolEnabled.checked;
    for(const [k,v] of new FormData(e.target)){
      if(k==='poolEnabled'||k==='single')continue;
      if(k==='poolMinutes')next.pool.minutes=Number(v);
      else if(k==='poolPerRun')next.pool.perRun=Number(v);
      else next[k]=Number(v);
    }
    const changed=next.seconds!==c.seconds||next.sampleMiB!==c.sampleMiB||
      ['',...new Set(next.overrides.map(o=>o.id))].some(id=>activeSites(next,id)!==activeSites(c,id));
    if(changed&&!confirm(msg('quality.samplingConditionsChangedAffectedSourcesWillStart')))return;
    if(!changed&&next.zeroFailures!==c.zeroFailures&&!confirm(msg('quality.displayedAveragesVariationAndRulesThatFollow')))return;
    act('save',{config:next});
  };
};

function taskList(){
  const tasks=state.config.tasks;
  panel(msg('quality.testTasks'),`<div class="actions"><button id="add" class="primary">${msg('quality.newTask')}</button><button id="back">${msg('workspace.monitorSettings')}</button></div>
    <p class="hint">${msg('quality.manualRunsShareTheBudgetSavedSchedules')}</p>
    ${tasks.map((t,i)=>{
      const next=state.schedule.find(v=>v.id===t.id)?.next;
      return `<div class="task"><strong>${esc(t.name)}</strong> ${badge(t.enabled?msg('export.every')+t.minutes+msg('export.minutes2195'):msg('quality.manualOnly'),t.enabled?'good':'')}
      <p>${({ordinary:msg('quality.singleHopNodes'),chain:msg('exclusions.chainPair'),all:msg('quality.bothTypes')})[t.scope]} · ${t.targets.length?msg('export.specify')+t.targets.length+msg('export.items'):msg('quality.allMonitored')} ${t.from?msg('quality.upstream')+esc(tasks.find(v=>v.id===t.from)?.name):''}</p>
      <p>${t.steps.map(s=>labels[s.type]).join(' → ')}</p>
      ${t.enabled?("<small>"+msg('presentation.nextRun')+" ")+(next>state.now?date(next):msg('quality.waitingForScheduler'))+'</small>':''}
      <div class="actions"><button data-run="${i}" ${current?'disabled':''}>${msg('quality.runNow')}</button>
      <button data-edit="${i}">${msg('quality.edit')}</button><button data-delete="${i}">${msg('quality.delete')}</button></div></div>`;
    }).join('')}`,'tasks');
  $('back').onclick=ui.settings;
  $('add').onclick=()=>edit({id:crypto.randomUUID(),name:'',enabled:false,minutes:360,scope:'all',targets:[],from:'',steps:[{type:'online'}]});
  $('body').querySelectorAll('[data-run]').forEach(b=>b.onclick=()=>act('run',{id:tasks[b.dataset.run].id}));
  $('body').querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>edit(structuredClone(tasks[b.dataset.edit])));
  $('body').querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>{
    const t=tasks[b.dataset.delete];
    if(tasks.some(x=>x.from===t.id))return error(Error(msg('quality.removeReferencesInDownstreamTasksFirst')));
    if(confirm(msg('publish.delete')+t.name+msg('quality.existingRecordsWillBeRetained')))act('save',{config:{...state.config,tasks:tasks.filter(x=>x!==t)}});
  });
}

const preset={history:{days:7,tests:2,effectiveAvg:null,successAvg:null,successRate:null,cv:null},online:{},latency:{max:500},region:{codes:[]},speed:{min:1},stability:{max:10,samples:30}};
function edit(t){
  const tasks=state.config.tasks;
  const choices=new Map(state.nodes.filter(n=>!n.archived).map(n=>[n.id,(n.kind==='chain'?msg('quality.chain'):msg('quality.singleHop'))+n.name]));
  for(const id of t.targets)if(!choices.has(id))choices.set(id,msg('quality.removed')+id.slice(-8));
  panel(msg('quality.taskSettings'),`<form id="form">
    <label>${msg('presentation.name')}<input name="title" value="${esc(t.name)}" required maxlength="60"></label>
    <div class="fields"><label><input type="checkbox" name="enabled" ${t.enabled?'checked':''}>${msg('quality.scheduled')}</label>
    ${num('minutes',msg('quality.interval1543200Minutes'),t.minutes,15,43200)}</div>
    <label>${msg('quality.testScope')}<select name="scope">${Object.entries({all:msg('quality.bothTypes'),ordinary:msg('quality.singleHopNodes'),chain:msg('exclusions.chainPair')}).map(([k,v])=>option(k,v,k===t.scope)).join('')}</select></label>
    <label>${msg('quality.upstreamResult')}<select name="from">${option('',msg('quality.none'))+tasks.filter(x=>x.id!==t.id).map(x=>option(x.id,x.name,x.id===t.from)).join('')}</select></label>
    <div class="hint">${msg('quality.intersectTheLastSuccessfulUpstreamPassList')}</div>
    <details><summary id="chosen"></summary>
    <p class="hint">${msg('quality.leaveEmptyToFollowTheCurrentPool')}</p>
    <select multiple name="targets" aria-label="${msg('quality.specificItems')}">${[...choices].map(([id,name])=>option(id,name,t.targets.includes(id))).join('')}</select>
    <button type="button" id="clear">${msg('export.clearSelection')}</button></details>
    <h3>${msg('quality.filterInOrder')}</h3><div class="hint">${msg('quality.downloadsRequireRecentSuccessOnlineStatusAnd')}</div>
    <div id="steps"></div><div class="actions"><select id="type" aria-label="${msg('quality.availableSteps')}"></select><button type="button" id="append">${msg('quality.addStep')}</button></div>
    <div class="actions sticky"><button type="button" id="back">${msg('quality.back')}</button><button class="primary">${msg('quality.saveTask')}</button></div>
  </form>`,'edit');
  const f=$('form'),list=f.elements.targets;
  function chosen(){$('chosen').textContent=list.selectedOptions.length?msg('quality.selectedItems')+list.selectedOptions.length+msg('export.items'):msg('quality.selectedItemsAny');}
  chosen();list.onchange=chosen;$('clear').onclick=()=>{list.selectedIndex=-1;chosen();};
  function draw(){
    const remaining=Object.keys(preset).filter(k=>!t.steps.some(s=>s.type===k));
    $('append').disabled=!remaining.length;
    $('type').innerHTML=remaining.map(k=>option(k,labels[k])).join('');
    $('steps').innerHTML=t.steps.map((s,i)=>{
      const params={
        history:(""+msg('quality.completedRoundsOnlyLeaveBlankForNo')+"<label>"+msg('quality.days')+"<select name=\"days\">")+[1,7,30,90,365].map(d=>option(d,d,d===s.days)).join('')+'</select></label>'+
          num('tests',msg('quality.validTests'),s.tests,1,100000)+
          Object.entries({effectiveAvg:msg('quality.effectiveAverage'),successAvg:msg('quality.averageOnSuccess2643'),successRate:msg('quality.successRate2642'),cv:msg('quality.variation2641')})
            .map(([k,label])=>num(k,label,s[k]??'',0,k==='successRate'?100:100000,'any').replace('required','')).join(''),
        online:msg('quality.recentlyConfirmedOnline'),
        latency:num('max','≤ ms',s.max,1,60000),
        region:`<label>${msg('quality.allow')}<input name="codes" value="${esc(s.codes?.join(','))}" placeholder="${msg('quality.eGHkJpBlankForAll')}"></label>`,
        speed:num('min','≥ Mbps',s.min,0,100000,'any'),
        stability:num('max',msg('quality.risk'),s.max,0,1e7,'any')+num('samples',msg('quality.samples'),s.samples,1,100000)
      };
      return `<div class="step" data-pos="${i}"><b>${i+1} · ${labels[s.type]}</b>${params[s.type]}<div class="order">
      <button type="button" data-move="-1" aria-label="${msg('quality.moveUp')}" ${i?'':'disabled'}>↑</button>
      <button type="button" data-move="1" aria-label="${msg('quality.moveDown')}" ${i+1<t.steps.length?'':'disabled'}>↓</button>
      <button type="button" data-move="0" ${t.steps.length===1?'disabled':''}>${msg('presentation.remove')}</button></div></div>`;
    }).join('');
  }
  $('steps').oninput=e=>{
    const s=t.steps[e.target.closest('.step').dataset.pos],{name,value}=e.target;
    s[name]=name==='codes'?value.toUpperCase().split(/[,，\s]+/).filter(Boolean):value===''?(s.type==='history'?null:''):Number(value);
  };
  $('steps').onclick=e=>{
    const offset=Number(e.target.dataset.move);
    if(Number.isNaN(offset))return;
    const i=Number(e.target.closest('.step').dataset.pos),[s]=t.steps.splice(i,1);
    if(offset)t.steps.splice(i+offset,0,s);
    draw();
  };
  draw();
  $('append').onclick=()=>{const type=$('type').value;t.steps.push({type,...structuredClone(preset[type])});draw();};
  $('back').onclick=taskList;
  f.onsubmit=e=>{
    e.preventDefault();
    const data=new FormData(f);
    Object.assign(t,{name:data.get('title').trim(),enabled:data.has('enabled'),minutes:Number(data.get('minutes')),
      scope:data.get('scope'),targets:data.getAll('targets'),from:data.get('from')});
    if(t.targets.length&&t.scope!=='all'&&!t.targets.some(x=>x.startsWith(t.scope+':')))return error(Error(msg('quality.selectedItemsFallOutsideTheTestScope')));
    const next=[...tasks],i=next.findIndex(x=>x.id===t.id);
    next[i<0?next.length:i]=t;
    act('save',{config:{...state.config,tasks:next}});
  };
}

const axisTime=new Intl.DateTimeFormat(locale,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function plot(rows){
  const valid=rows.filter(r=>r.outcome==='success');
  if(!valid.length)return ("<p class=\"hint\">"+msg('quality.noSuccessfulSamplesInThisWindow')+"</p>");
  const first=rows[0].at,span=rows.at(-1).at-first;
  const max=valid.reduce((m,v)=>Math.max(m,v.mbps),0.01);
  const points=valid.map(r=>[span?50+510*(r.at-first)/span:305,162-138*r.mbps/max]);
  return `<svg viewBox="0 0 585 200" role="img" aria-label="${msg('quality.downloadSpeedInMbpsBySampleTime')}">
    ${[0,.5,1].map(k=>`<path d="M50 ${162-138*k} h510" stroke="#dde4ee"/><text x="42" y="${166-138*k}" text-anchor="end">${fmt(k*max)}</text>`).join('')}
    <polyline points="${points.map(p=>p.join(',')).join(' ')}" fill="none" stroke="#0f6cbd" stroke-width="2"/>
    ${points.map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="3.5" fill="#0f6cbd"><title>${date(valid[i].at)} · ${fmt(valid[i].mbps,2)} Mbps</title></circle>`).join('')}
    <text x="50" y="188">${axisTime.format(first)}</text><text x="560" y="188" text-anchor="end">${span?axisTime.format(first+span):''}</text></svg>`;
}
function table(head,rows){
  return '<div class="compact-table"><table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(r=>'<tr>'+r.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
async function historyChart(content,n,days,c,policy=n.archived?n.policy:null){
  try{
    const {rows,summary:s,hourly,addresses,versions,current,selected}=await ui.json('/api/quality?'+new URLSearchParams({view:'history',id:n.id,version:n.configVersion??'',days,...(policy?{policy}:{})}));
    if(!content.isConnected)return;
    content.insertAdjacentHTML('beforeend',`<p><b>${esc(n.name)}</b> ${badge(n.kind==='chain'?msg('exclusions.chainPair'):msg('quality.singleHopNodes'))} ${badge(msg('quality.version')+(n.configVersion??msg('workspace.unknown')).slice(0,8))}</p>
    <div id="policySelector"></div>
    <h3>${days===1?msg('quality.trendDay'):msg('quality.trendTitle',{days})}</h3>
    <p class="metric">${esc(summaryText(s))}</p>
    <p>${msg('node_filter.effectiveAverage')} ${fmt(s.effectiveAvg,2)} ${msg('quality.averageOnSuccess')} ${fmt(s.successAvg,2)} ${msg('quality.variation')} ${pct(s.cv)} ${msg('quality.eveningPeak')} ${fmt(s.peak,2)}</p>
    ${plot(rows)}
    <p class="hint">${msg('quality.trendHint',{start:c.peakStart,end:c.peakEnd,count:s.peakCount})}</p>
    ${rows.length?("<h3>"+msg('quality.speedTestUrls')+"</h3>")+table([msg('presentation.address'),msg('node_filter.effectiveAverage'),msg('node_filter.averageOnSuccess'),msg('quality.successfulValid'),msg('quality.successRate'),msg('quality.variation2624'),msg('quality.invalid')],addresses.map(a=>[a.address+(a.hostOnly?msg('quality.hostnameOnly'):''),fmt(a.effectiveAvg,2),fmt(a.successAvg,2),a.count+' / '+a.tests,pct(a.successRate),pct(a.cv),a.invalid]))+
    ("<details><summary>"+msg('quality.timeOfDayServerLocalTime')+"</summary>")+table([msg('quality.period'),msg('quality.successfulValid'),msg('presentation.averageMbps'),msg('quality.variation2624')],hourly.flatMap((h,i)=>h.attempts?[[i+'–'+(i+1)+msg('quality.h'),h.count+' / '+h.tests,fmt(h.avg,2),pct(h.cv)]]:[]))+'</details>'+
    ("<h3>"+msg('quality.allRecordsInWindow')+" ")+rows.length+(" "+msg('quality.records')+"</h3>")+table([msg('presentation.time'),msg('quality.verdict'),msg('quality.rawMbps'),'MiB',msg('quality.s2618'),msg('quality.endReason'),msg('quality.attributionEvidence'),msg('quality.downloadUrl'),msg('presentation.configurationVersion')],rows.reverse().map(r=>[date(r.at),{success:msg('presentation.success'),failure:msg('exclusions.validFailures'),invalid:msg('quality.invalid')}[r.outcome],fmt(r.mbps,2),mib(r.bytes),fmt(r.elapsed/1000,2),
      [explain(r.reason),r.reason,r.detail].filter(Boolean).join(' '),{shared:msg('quality.possibleSharedFailure'),uncertain:msg('quality.insufficientEvidence'),control:msg('quality.sameSiteControlPassed'),isolated:msg('quality.likelyIsolatedFailure'),download:msg('quality.downloadComplete'),manual:msg('workspace.manualExclusion'),pending:msg('quality.taskRunning'),excluded:msg('quality.excludedFromTotals')}[r.basis],
      r.endpoint??r.host,(r.inherited?msg('quality.compatibleHistory'):'')+r.version])):''}`);
    const selector=content.querySelector('#policySelector'),chosen=versions.find(v=>v.version===selected);
    const info=v=>'v'+v.version+' · '+(v.version===current?msg('quality.current'):msg('quality.history'))+' · '+v.count+msg('workspace.paths808');
    selector.innerHTML=(versions.length>1?("<label>"+msg('quality.speedTestPolicy')+"<select>")+versions.slice().reverse().map(v=>option(v.version,info(v),v.version===selected)).join('')+'</select></label>':'')+
      '<p class="hint">'+(selected===current?msg('quality.currentPolicy'):msg('quality.historicalOnlyExcludedFromCurrentRanking'))+' v'+selected+' · '+(chosen.at?date(chosen.at)+msg('quality.active'):msg('quality.initialRecord'))+
      ' · '+chosen.seconds+msg('quality.s')+chosen.sampleMiB+' MiB · '+esc(chosen.urls.map(u=>new URL(u).hostname).join(' → '))+'</p>'+
      ("<details><summary>"+msg('quality.policyUrlsAndOrder')+"</summary>")+chosen.urls.map(u=>'<p class="hint">'+esc(u)+'</p>').join('')+
      ("<p class=\"hint\">"+msg('quality.historicalScoresUseTheCurrentFormulaOlder')+"</p></details>");
    const select=selector.querySelector('select');
    if(select)select.onchange=()=>{
      const version=Number(select.value);
      content.replaceChildren();
      void historyChart(content,n,days,c,version);
    };
  }catch{content.append(msg('quality.couldNotLoadSpeedHistory'));}
}
