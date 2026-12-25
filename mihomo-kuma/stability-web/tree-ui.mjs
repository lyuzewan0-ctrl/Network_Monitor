import {msg,locale,number} from './i18n.mjs';
import {treeExitSummary,exitReputation} from './presentation.mjs';
import {startingPlan,retain,movable,omitted} from './tree-plan.mjs';

const $=id=>document.getElementById(id);
function el(tag,text,cls){
 const n=document.createElement(tag);
 if(cls)n.className=cls;
 if(text!=null)n.textContent=text;
 return n;
}
function button(text,run,cls='',label){
 const b=el('button',text,cls);b.type='button';
 if(label)b.setAttribute('aria-label',label);
 b.onclick=()=>Promise.resolve().then(run).catch(e=>{showMessage(e.message,true);});
 return b;
}
function select(label,options,value,change){
 const input=el('select');input.setAttribute('aria-label',label);
 for(const [v,name] of options)input.add(new Option(name,v));
 input.value=value;input.onchange=()=>change(input.value);return input;
}
function pop(title,fill){
 const d=el('dialog',null,'tree-dialog'),top=el('div',null,'tree-bar');
 top.append(el('h2',title),button('×',()=>d.close(),'',msg('export.close')));
 d.append(top);d.setAttribute('aria-label',title);d.onclose=()=>d.remove();
 document.body.append(d);fill(d,()=>d.close());d.showModal();
}
function showMessage(text,error=false){
 const box=$(error?'error':'message');box.hidden=false;box.textContent=text;
}
const fmt=(v,d=1)=>Number.isFinite(v)?number(v,d):'—';
const expanded=new Set();
let sortBy='riskScore',dir=1;
const keyLabel=(map,key)=>map.get(key)??msg('workspace.unavailable')+key.slice(-6);
const backName=(names,g)=>keyLabel(names,g.key);
const labelFor=(map,k)=>keyLabel(map,k);

export function renderTree({state,display,report:r,manage,names,details,json,rebuild,exitFor,filtering}){
 const root=$('tree-board'),base=startingPlan(r),plan=base;
 const {groups}=plan;
 const real=r.batch.targets.filter(t=>t.backKey);
 const scores=new Map(r.evaluation.targets.map(n=>[n.key,n]));
 const ranks=new Map(r.ranking.targets.map(n=>[n.key,n]));
 const visible=new Map(state.filtered.map(n=>[n.key,n]));
 const speed=state.columns.find(c=>c.key==='speed');
 const download=state.columns.find(c=>c.key==='downloadScore');
 const variation=state.columns.find(c=>c.key==='speedCV');
 const fronts=new Map(r.tree.fronts.map(n=>[n.key,n.name]));
 for(const t of real)if(!fronts.has(t.frontKey))fronts.set(t.frontKey,t.name.split(' → ')[0]);
 const kept=new Set(groups.flatMap(g=>retain(real.filter(t=>t.backKey===g.key),g,plan.omit,scores).map(t=>t.key)));
 function toggle(g){
  if(expanded.has(g.key))expanded.delete(g.key);else expanded.add(g.key);
  rebuild();
 }
 function exportPair(t){
  pop(msg('tree_ui.addToExportDraft'),(d,close)=>{
   d.append(el('p',t.name),el('p',msg('tree_ui.pinsApplyOnlyToTheTargetDraft')));
   const status=el('p');status.setAttribute('role','status');
   const client=select(msg('tree_ui.exportClient'),[['mihomo','Clash Verge'],['concord','FlClash']],'mihomo',()=>load());
   const profile=select(msg('workspace.publishSubscription'),[],'',()=>{});
   const add=button(msg('tree_ui.addToSelectedSubscription'),async()=>{
    const target=client.value,id=profile.value;
    const prefix='/api/subscriptions/'+(target==='concord'?'concord/':'')+(id?'profiles/'+id+'/':'');
    add.disabled=true;
    try{
     await json(prefix+'export-draft?target='+target,{target,action:'pin-monitored',frontKey:t.frontKey,backKey:t.backKey,version:t.version});
     close();showMessage(msg('tree_ui.addedToTheSelectedDraftRefreshOpen'));
    }catch{status.textContent=msg('tree_ui.couldNotAddCheckPairVersionDesignated');add.disabled=false;}
   });
   async function load(){
    const target=client.value;
    add.disabled=true;profile.replaceChildren();
    try{
     const state=await json('/api/subscriptions/'+(target==='concord'?'concord/':'')+'export-state?target='+target);
     if(client.value!==target||state.target!==target)return;
     for(const [id,c] of Object.entries(state.clients??{}))if(c.chain&&![...client.options].some(o=>o.value===id))
      client.add(new Option(c.label+(c.legacy?'':msg('tree_ui.experimental')),id));
     for(const item of state.profiles??[{id:'',name:msg('export.defaultSubscription')}])profile.add(new Option(item.name,item.id));
     add.disabled=!profile.options.length;status.textContent='';
    }catch{status.textContent=msg('tree_ui.couldNotLoadSubscriptionsRetry');}
   }
   d.append(client,profile,add);load();
   d.append(status);
  });
 }
 const fragment=document.createDocumentFragment();
 root.classList.add('view-only');
 const exploration=r.tree.exploration;
 const progress=new Map(exploration?.groups.map(n=>[n.key,n]));
 const help=$('tree-help');
 help.replaceChildren(el('strong',msg('tree_ui.exitsAndEntries')),el('p',msg('tree_ui.selectAnExitNameToExpandPairs')),
  el('p',msg('tree_ui.regionsSummarizeValidChecksAcrossTheGroup')));
 if(exploration)help.append(el('strong',msg('tree_ui.persistentFailures')),
  el('p',msg('tree_ui.anEntryMayBeReplacedEarlyAfter')),
  el('strong',msg('tree_ui.exitScoring')),
  el('p',msg('tree_ui.higherIsBetterTheAverageRiskOf')),
  el('p',msg('tree_ui.qualityPathsMustQualifyHaveARisk')));
 const label=el('div',null,'tree-main tree-label');
 for(const title of [msg('workspace.exitNode'),msg('export.active'),msg('node_filter.online'),msg('node_filter.verified'),msg('presentation.status')])label.append(el('span',title));
 fragment.append(label);
 if(filtering&&!state.filtered.length)fragment.append(el('p',msg('tree_ui.noPairsMatchYourFilters'),'tree-panel'));
 const scheduled=r.tree.scheduled;
 for(const g of groups){
  const k=g.key,name=backName(names,g),open=expanded.has(k),paths=real.filter(t=>t.backKey===k);
  const shown=paths.map(t=>visible.get(t.key)).filter(Boolean);
  if(filtering&&!shown.length)continue;
  const online=paths.filter(t=>ranks.get(t.key)?.currentState==='success').length;
  const exits=paths.map(exitFor);
  const {label:region,verified,warning}=treeExitSummary(exits,display);
  const group=el('section',null,'tree-group'),row=el('div',null,'tree-main'+(open?' is-open':''));
  const title=button((open?'▾  ':'▸  ')+name,()=>toggle(g),'tree-name');
  title.setAttribute('aria-expanded',open);title.title=name;
  const titleBox=el('div',null,'tree-title');titleBox.append(title,button(msg('pool.edit'),()=>manage([k]),'tree-link'));
  const location=el('span',(warning?'⚠ ':'')+region,'tree-region'+(warning?' tree-wait':''));
  location.setAttribute('aria-label',msg('tree_ui.exitRegion')+region);
  titleBox.append(location);
  if(display.has('ipRisk')&&paths.length){
   const scores=paths.map((t,i)=>exitReputation({exit:exits[i],configVersion:t.configVersion,
    exclusionActive:ranks.get(t.key)?.exclusionActive},state.reputation)?.score).filter(Number.isFinite);
   const min=Math.min(...scores),max=Math.max(...scores);
   const risk=el('small',msg('tree_ui.ipRisk')+(!scores.length?'—':min===max?min:min+'–'+max));
   risk.title=msg('tree_ui.scoredPairs')+scores.length+' / '+paths.length;
   titleBox.append(risk);
  }
  if(!names.has(k))titleBox.append(el('small',msg('tree_ui.sourceNoLongerValid'),'tree-out'));
  else if(!g.count)titleBox.append(el('small',msg('tree_ui.expectedRemoval'),'tree-out'));
  else {
   const out=paths.filter(t=>!kept.has(t.key)||scheduled?.out===t.key).length;
   const incoming=g.count-paths.length+out;
   const hints=[g.locked.length?msg('tree_ui.pinnedPairs')+g.locked.length:'',out?msg('tree_ui.expectedRemovals')+out:'',
    incoming>0?(scheduled?.back===k?msg('tree_ui.oneExpectedAdmission')+(incoming>1?msg('tree_ui.vacancies3290')+(incoming-1):''):msg('tree_ui.vacancies')+incoming):''].filter(Boolean);
   if(hints.length)titleBox.append(el('small',hints.join(' · '),'tree-wait'));
  }
  const metric=progress.get(k);
  if(metric&&g.count&&metric.status!=='missing'){
   const status=metric.outageMinutes>=30?msg('tree_ui.groupOutage')+metric.outageMinutes+msg('export.minutes2195')+(!movable(g)?msg('tree_ui.pinned3287'):metric.status==='client'?msg('tree_ui.followingClient'):''):!movable(g)?msg('tree_ui.retainPin'):metric.status==='client'?msg('tree_ui.clientTracking'):metric.remaining?
    msg('tree_ui.protectionLeft')+Math.ceil(metric.remaining/3600000)+msg('app.hours'):metric.tested<metric.required?msg('tree_ui.keepExploring'):
    metric.status==='mature'?(exploration.out===k?msg('tree_ui.mayLeave'):msg('tree_ui.mature')):msg('tree_ui.gatheringResults');
   const line=el('small',status+msg('tree_ui.entriesTested')+metric.tested+msg('tree_ui.target')+metric.required+msg('punctuation.close')+msg('tree_ui.overallScore')+fmt(metric.score),'explore-stats');
   line.title=msg('tree_ui.qualityPaths')+metric.goodCount+msg('tree_ui.pathsMeanRiskOfBestPaths')+fmt(metric.risk,2)+msg('tree_ui.7DayAvailability')+(metric.availability==null?'—':fmt(metric.availability*100,2)+'%');
   titleBox.append(line);
  }
  const stat=(label,n,css)=>{const s=el('span',null,css);s.append(el('small',label+' ','tree-small'),document.createTextNode(n));return s;};
  row.append(titleBox,stat(msg('export.active'),paths.length),stat(msg('node_filter.online'),online,online===paths.length&&online?'tree-good':''),stat(msg('workspace.verification'),verified));
  {
   const status=!names.has(k)?msg('tree_ui.sourceUnavailable'):paths.length<g.count?msg('tree_ui.fillingSlots'):!online?msg('tree_ui.noPathsOnline'):
    online<paths.length?msg('tree_ui.partlyOffline'):g.pinned?msg('export.pinned'):g.locked.length?msg('tree_ui.includesPins'):msg('presentation.healthy');
   row.append(stat(msg('presentation.status'),status,online<paths.length?'tree-wait':''));
  }
  group.append(row);fragment.append(group);
  if(!open)continue;
  const wrap=el('div',null,'tree-paths'),table=el('table'),thead=el('thead'),tr=el('tr'),body=el('tbody');
  table.setAttribute('aria-label',name+msg('tree_ui.entryPairs'));
  for(const [key,text] of [['',msg('tree_ui.pairedEntry')],['',msg('tree_ui.pairStatus')],['riskScore',msg('node_filter.riskScore')],['failureRate',msg('node_filter.failureRate')],['p95',msg('tree_ui.p95Ms')],['speed',speed?.title??msg('presentation.averageMbps')],['speedCV',msg('tree_ui.speedVariation')],['downloadScore',msg('node_filter.downloadQualityScore')],['',msg('tree_ui.pairActions')]]){
   const th=el('th');
   if(key===sortBy)th.setAttribute('aria-sort',dir===1?'ascending':'descending');
   if(!key)th.textContent=text;
   else th.append(button(text+(sortBy===key?(dir===1?' ↑':' ↓'):''),()=>{dir=sortBy===key?-dir:['speed','downloadScore'].includes(key)?-1:1;sortBy=key;rebuild();},'tree-link'));
   tr.append(th);
  }
  thead.append(tr);table.append(thead,body);wrap.append(table);group.append(wrap);
  const value=t=>sortBy==='downloadScore'?download?.value(t):sortBy==='speed'?speed?.value(t):sortBy==='speedCV'?variation?.value(t):t[sortBy];
  shown.sort((a,b)=>value(a)==null?(value(b)==null?0:1):value(b)==null?-1:dir*(value(a)-value(b)));
  for(const t of shown){
   const path=el('tr'),front=labelFor(fronts,t.frontKey),fixed=g.locked.includes(t.frontKey);
   const excluded=omitted(plan.omit,k,t.frontKey);
   const outgoing=!kept.has(t.key)||scheduled?.out===t.key;
   const failed=['timeout','connection_failure','http_status'].includes(t.currentState);
   const stateText=excluded?msg('tree_ui.pendingExclusion'):outgoing?msg('presentation.expectedToLeave'):t.exclusionActive?msg('tree_ui.exclusionPeriod'):failed?msg('node_filter.offline'):t.currentState!=='success'?msg('tree_ui.awaitingCheck'):t.rankingEligible?msg('node_filter.ranked'):msg('node_filter.underObservation');
   const td=el('td'),actions=el('td');
   td.append(button(front,()=>details(t),'tree-link'));td.firstChild.title=t.name;if(t.ruleTags?.length)td.append(el('small',' '+t.ruleTags.join(' · ')));if(fixed)td.append(el('small',msg('tree_ui.pinned3251')));
  actions.append(button(msg('tree_ui.addToExport'),()=>exportPair(t),'tree-link'));
   path.append(td,el('td',stateText,outgoing||failed?'tree-out':!excluded&&!t.exclusionActive&&t.currentState==='success'&&t.rankingEligible?'tree-good':'tree-wait'),
     el('td',fmt(t.riskScore,2)),el('td',t.failureRate==null?'—':fmt(t.failureRate*100)+'%'),el('td',fmt(t.p95,0)),
     el('td',fmt(speed?.value(t))),el('td',variation?.format(variation.value(t))??'—'),el('td',fmt(download?.value(t))),actions);
   if(speed?.hint)path.children[5].title=path.children[6].title=path.children[7].title=speed.hint(t);
   body.append(path);
  }
  const pending=g.locked.filter(key=>!paths.some(t=>t.frontKey===key));
  const vacancy=g.count-paths.filter(t=>kept.has(t.key)).length;
  const candidate=scheduled?.back===k?scheduled.front:null;
  if(candidate&&!pending.includes(candidate))pending.unshift(candidate);
  if(!filtering)for(let i=0;i<Math.max(vacancy,pending.length);i++){
   const key=pending[i],path=el('tr',null,'tree-gap'),info=el('td',key===candidate&&key?msg('tree_ui.proposedAdmissionRecheckPending'):key?msg('tree_ui.specifiedEntryAwaitingEligibilityAndRecheck'):msg('tree_ui.waitingForEligibleEntry'));
   info.colSpan=tr.childElementCount-2;
   const control=el('td');
   control.append(button(msg('pool.manage'),()=>manage([k]),'tree-link'));
   path.append(el('td',key?labelFor(fronts,key):msg('tree_ui.emptySlot')+(i+1)),info,control);body.append(path);
  }
 }
 const scroll=[...root.querySelectorAll('.tree-paths')].map(n=>n.scrollLeft);
 root.replaceChildren(fragment);
 root.querySelectorAll('.tree-paths').forEach((n,i)=>{n.scrollLeft=scroll[i]??0;});
}
