import {msg,locale,number} from './i18n.mjs';
import {treeExitSummary,exitReputation} from './presentation.mjs';
import {startingPlan,assigned,donors,retain,movable,groupFloor,omitted} from './tree-plan.mjs';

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
let editing=false;
let draft=null,sortBy='riskScore',dir=1,writing=false;
const keyLabel=(map,key)=>map.get(key)??msg('workspace.unavailable')+key.slice(-6);
const backName=(names,g)=>keyLabel(names,g.key);
const labelFor=(map,k)=>keyLabel(map,k);

export function renderTree({state,display,report:r,advanced,names,details,write,json,rebuild,exitFor,filtering}){
 const root=$('tree-board'),base=startingPlan(r),plan=draft??base;
 const {groups,budget}=plan,remaining=budget-assigned(groups);
 const dirty=!!draft,stale=dirty&&plan.basis!==base.basis;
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
 const removed=real.filter(t=>!kept.has(t.key));
 const vacancies=assigned(groups)-kept.size;
 const savedGroups=new Map(base.groups.map(g=>[g.key,g]));
 const byKey=new Map(groups.map(g=>[g.key,g]));
 const editable=!stale&&!writing;
 function update(change){
  if(!editable||writing)return;
  const next=structuredClone(plan);change(next);
  draft=JSON.stringify(next)===JSON.stringify(base)?null:next;
  rebuild();
 }
 function editGroup(g,change){update(p=>change(p.groups.find(n=>n.key===g.key),p));}
 function toggle(g){
  if(expanded.has(g.key))expanded.delete(g.key);else expanded.add(g.key);
  rebuild();
 }
 function changeLimit(g,add=false){
  function take(from){
   expanded.add(g.key);
   update(p=>{
    if(from==='grow')p.budget++;
    else if(from)p.groups.find(n=>n.key===from).count--;
    if(add)p.groups.push({key:g.key,count:1,pinned:true,locked:[]});
    else p.groups.find(n=>n.key===g.key).count++;
   });
  }
  if(remaining>0)return take();
  pop(msg('tree_ui.allSlotsFilled')+backName(names,g),(d,close)=>{
   const list=donors(groups,g.key),auto=list.find(movable);
   const pick=k=>{close();take(k);};
   d.append(el('p',msg('tree_ui.freeASlotOrIncreaseTheTotal')));
   if(auto)d.append(button(msg('tree_ui.reallocateAutomaticallyFrom')+backName(names,auto)+msg('tree_ui.reduceByOne'),()=>pick(auto.key),'primary'));
   if(list.length){
    const menu=select(msg('tree_ui.transferASlotManually'),list.map(n=>[n.key,backName(names,n)+'  '+n.count+' → '+(n.count-1)]),list[0].key,()=>{});
    const row=el('div',null,'tree-bar');row.append(menu,button(msg('tree_ui.transferFromThisGroup'),()=>pick(menu.value)));d.append(row);
   }
   if(budget<120)d.append(button(msg('tree_ui.increaseTotalBudgetTo')+(budget+1)+msg('workspace.paths808'),()=>pick('grow')));
   else d.append(el('p',msg('tree_ui.theTotalBudgetCannotExceed120Pairs')));
  });
 }
 function chooseFront(g){
  const options=r.tree.fronts.filter(n=>n.eligible&&!g.locked.includes(n.key)&&
    !omitted(plan.omit,g.key,n.key)&&!real.some(t=>t.backKey===g.key&&t.frontKey===n.key));
  pop(msg('tree_ui.specifyEntry')+backName(names,g),(d,close)=>{
   d.append(el('p',options.length?msg('tree_ui.onlyQualifiedSingleHopEntriesAppearPassing'):msg('tree_ui.noEligibleEntriesYetWaitingForSingle')));
   if(options.length){
    const menu=select(msg('tree_ui.candidateEntries'),options.map(n=>[n.key,n.name+' · '+n.key.slice(-5)]),options[0].key,()=>{});
    d.append(menu,button(msg('tree_ui.chooseAndPinPair'),()=>{close();editGroup(g,n=>n.locked.push(menu.value));},'primary'));
   }
  });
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
 function review(){
  pop(msg('tree_ui.confirmPoolChanges'),(d,close)=>{
   const changes=el('ul');
   for(const g of groups){
    const before=savedGroups.get(g.key),label=backName(names,g);
    if(!before||g.count!==before.count)changes.append(el('li',label+' · '+(before?.count??0)+' → '+g.count+msg('workspace.paths808')));
    if(!before||g.pinned!==before.pinned)changes.append(el('li',label+(g.pinned?msg('tree_ui.pinExit3377'):msg('tree_ui.allowExitRotation'))));
    const old=before?.locked??[];
    for(const k of new Set([...g.locked,...old]))if(g.locked.includes(k)!==old.includes(k))
      changes.append(el('li',(g.locked.includes(k)?msg('tree_ui.pinPair'):msg('tree_ui.unpin'))+labelFor(fronts,k)+' → '+label));
   }
   for(const g of base.groups)if(!byKey.has(g.key))changes.append(el('li',msg('tree_ui.removeExit')+backName(names,g)));
   for(const [p,other,label] of [[plan,base,msg('export.exclude')],[base,plan,msg('tree_ui.restoreCandidate')]])for(const [b,f] of p.omit)
    if(!omitted(other.omit,b,f))changes.append(el('li',label+' · '+labelFor(fronts,f)+' → '+labelFor(names,b)));
   if(base.client!==plan.client)changes.append(el('li',msg('tree_ui.followSelection')+({verge:'Clash Verge',flclash:'FlClash',manual:msg('export.close')})[plan.client]));
   if(base.followGroup!==plan.followGroup)changes.append(el('li',msg('tree_ui.followPolicyGroup')+(plan.followGroup||msg('workspace.detectAutomatically'))));
   d.append(el('p',msg('tree_ui.totalBudget')+base.budget+' → '+budget+msg('tree_ui.pairsRetained')+kept.size+msg('tree_ui.pairsVacancies')+vacancies+msg('workspace.paths')),changes);
   if(removed.length){
    const list=el('ul');for(const t of removed)list.append(el('li',t.name));
    d.append(el('strong',msg('tree_ui.expectedRemovals')+removed.length+msg('workspace.paths808')),list);
   }
   if(!r.settings.preferences?.groups)d.append(el('p',msg('tree_ui.applyingChangesReplacesMatrixOrWeightedAllocation')));
   if(groups.some(g=>!g.pinned&&g.locked.length))d.append(el('p',msg('tree_ui.aPinnedPairRetainsItsExitUntil')));
   d.append(el('p',msg('tree_ui.theNextScheduledRoundUsesTheLatest')));
   const status=el('p');status.setAttribute('role','alert');
   const apply=button(msg('tree_ui.applyChanges'),async()=>{
    if(writing)return;
    apply.disabled=true;writing=true;
    try{
     await write('/api/chain/settings',{preferences:plan});draft=null;editing=false;close();
    }catch(e){status.textContent=e.message==='CHAIN_TREE_CHANGED'?msg('tree_ui.membersOrSettingsChangedUndoYourEdits'):msg('tree_ui.saveFailedCheckQuotasAndMemberAvailability');apply.disabled=false;}
    finally{writing=false;rebuild();}
   },'primary');
   const bottom=el('div',null,'tree-bar');bottom.append(button(msg('tree_ui.backToEditing'),close),apply);d.append(status,bottom);
  });
 }

 const fragment=document.createDocumentFragment();
 root.classList.toggle('view-only',!editing);
 $('focus-settings').textContent=editing?msg('tree_ui.slotsAndGroups'):msg('tree_ui.manageGroups');
 if(editing){
  const bar=el('div',null,'tree-changes');
  bar.append(el('span',msg('tree_ui.editingGroups')+assigned(groups)+' / '+budget+msg('workspace.paths808')),
   button(msg('tree_ui.cancelEditing'),()=>{if(!writing){draft=null;editing=false;rebuild();}}));
  fragment.append(bar);
 }
 const exploration=r.tree.exploration;
 const progress=new Map(exploration?.groups.map(n=>[n.key,n]));
 const waiting=exploration?.pending.filter(n=>!byKey.has(n.key))??[];
 const adjustBudget=()=>pop(msg('tree_ui.adjustTotalPairBudget'),(d,close)=>{
  const count=el('input');count.type='number';count.min=Math.max(assigned(groups),2);count.max=120;count.value=budget;
  count.setAttribute('aria-label',msg('tree_ui.pairBudget'));count.required=true;
  d.append(el('p',msg('tree_ui.allocated')+assigned(groups)+msg('tree_ui.slotsReduceGroupQuotasBeforeReducingThe')),count,button(msg('tree_ui.preview'),()=>{
    if(!count.reportValidity())return;close();update(p=>{p.budget=count.valueAsNumber;});
  },'primary'));
 });
 const showExcluded=()=>pop(msg('tree_ui.excludedMonitoringPairs'),(d,close)=>{
  if(!plan.omit.length)d.append(el('p',msg('tree_ui.noExcludedPairs')));
  for(const [b,f] of plan.omit){
   const row=el('div',null,'tree-bar');row.append(el('span',labelFor(fronts,f)+' → '+labelFor(names,b)),button(msg('tree_ui.restoreCandidate'),()=>{
    close();update(p=>{p.omit=p.omit.filter(n=>n[0]!==b||n[1]!==f);});
   }));d.append(row);
  }
 });
 const showWaiting=()=>pop(msg('tree_ui.exitsToExplore3349'),(d,close)=>{
   d.append(el('p',msg('tree_ui.untestedExitsComeFirstThenExitsBy')));
   const sources=groups.filter(g=>movable(g)&&progress.get(g.key)?.status!=='client');
   const options=sources.map(g=>[g.key,backName(names,g)+' · '+g.count+msg('workspace.paths808')]);
   const menu=select(msg('tree_ui.chooseAnExitToRemove'),options,options.find(([k])=>k===exploration.out)?.[0]??options[0]?.[0]??'',()=>{});
   if(sources.length)d.append(el('span',msg('tree_ui.takeSlotsFromThisGroup')),menu);
   else d.append(el('p',msg('tree_ui.noReplaceableGroupsUnpinOneOrAdd')));
   for(const n of waiting){
    const row=el('div',null,'tree-bar explore-option');
    const choose=button(msg('tree_ui.exploreNow'),()=>{
     const from=menu.value;
     close();expanded.add(n.key);
     update(p=>{p.groups.find(g=>g.key===from).key=n.key;});
    });
    choose.disabled=!sources.length||!editable;
    row.append(el('strong',labelFor(names,n.key)),el('span',n.coolingUntil?msg('tree_ui.automaticRotationCooldownUntil')+new Date(n.coolingUntil).toLocaleString(locale):n.left?msg('tree_ui.lastLeft')+new Date(n.left).toLocaleDateString()+msg('tree_ui.tested')+n.tested+msg('tree_ui.remembered')+n.remembered+msg('workspace.paths808'):n.seen?msg('tree_ui.previouslyTested'):msg('tree_ui.untested')),choose);
    d.append(row);
   }
  });

 // No persistent management strip. Keep review actions visible while editing.
 if(dirty){
  const changes=el('div',null,'tree-changes');
  const summary=stale?msg('tree_ui.membersChangedUndoYourEditsAndTry'):[
    msg('tree_ui.unappliedChanges'),vacancies?msg('tree_ui.vacancies')+vacancies:'',removed.length?msg('tree_ui.expectedRemovals')+removed.length:'',
    remaining?msg('tree_ui.available')+remaining:''
  ].filter(Boolean).join(' · ');
  const undo=button(msg('tree_ui.undoChanges'),()=>{draft=null;rebuild();});
  const confirm=button(msg('tree_ui.previewChanges'),review,'primary');
  undo.disabled=writing;confirm.disabled=!editable||!groups.length;
  changes.append(el('span',summary),undo,confirm);fragment.append(changes);
 }
 const help=$('tree-help');
 help.replaceChildren(el('strong',msg('tree_ui.exitsAndEntries')),el('p',msg('tree_ui.selectAnExitNameToExpandPairs')),
  el('p',msg('tree_ui.regionsSummarizeValidChecksAcrossTheGroup')));
 if(exploration)help.append(el('strong',msg('tree_ui.persistentFailures')),
  el('p',msg('tree_ui.anEntryMayBeReplacedEarlyAfter')),
  el('strong',msg('tree_ui.exitScoring')),
  el('p',msg('tree_ui.higherIsBetterTheAverageRiskOf')),
  el('p',msg('tree_ui.qualityPathsMustQualifyHaveARisk')));
 function manage(){
  pop(msg('workspace.manageGroups'),(d,close)=>{
   const form=el('div',null,'tree-manage');
   const field=(text,control)=>{const label=el('label',text);label.append(control);form.append(label);};
   const go=fn=>()=>{close();return fn();};
   const spare=[...names].filter(([key])=>!byKey.has(key));
   const add=select(msg('tree_ui.addExit'),[['',msg('tree_ui.chooseExit')],...spare],'',key=>{if(key){close();changeLimit({key},true);}});
   const client=select(msg('tree_ui.followClient'),[['manual',msg('tree_ui.doNotFollow')],['verge','Clash Verge'],['flclash','FlClash']],plan.client,v=>{
    close();update(p=>{p.client=v;p.followGroup='';});
   });
   add.disabled=!editable||!spare.length;client.disabled=!editable;
   const budgetBtn=button(msg('tree_ui.adjustBudget'),go(adjustBudget));budgetBtn.disabled=!editable;
   const budgetRow=el('div',null,'tree-bar');
   budgetRow.append(el('strong',msg('tree_ui.allocated')+assigned(groups)+' / '+budget+msg('workspace.paths808')),budgetBtn);
   form.append(budgetRow);
   field(msg('tree_ui.addExit'),add);field(msg('tree_ui.followClient'),client);
   const noticeLine=el('p',exploration?msg('tree_ui.independentExplorationEvery')+(r.settings.backRotationDays??7)+msg('tree_ui.daysRotateAtMostOneProtectionLasts')+(r.settings.backProtectionDays??7)+msg('tree_ui.activeDays'):
     r.settings.preferences?.enabled?msg('tree_ui.allocateByWeight'):msg('workspace.balancedExploration'));
   if(plan.client!=='manual'){
    const live=plan.client===r.focus?.client?r.focus:null;
    const current=plan.followGroup===base.followGroup?live:null;
    const options=[...new Set([plan.followGroup,...(live?.options??[])])].filter(Boolean);
    const auto=!plan.followGroup&&current?.group?msg('tree_ui.automatic')+current.group+msg('punctuation.close'):msg('workspace.detectAutomatically');
    const picker=select(msg('workspace.followPolicyGroup'),[['',auto],...options.map(n=>[n,n])],plan.followGroup,v=>{
     close();update(p=>{p.followGroup=v;});
    });
    picker.disabled=!editable||!options.length;
    field(msg('workspace.followPolicyGroup'),picker);
    noticeLine.textContent+=' · '+({offline:msg('tree_ui.clientOffline'),active:msg('workspace.following'),observing:msg('tree_ui.waitingFor15MinutesOfStableSelection'),unmatched:msg('tree_ui.noUniqueExitFoundCheckTheCurrent')}[current?.status]??msg('tree_ui.availableGroupsWillLoadInTheNext'));
    if(current?.current)noticeLine.textContent+=msg('tree_ui.currentExit')+labelFor(names,current.current);
    if(!groups.some(movable))noticeLine.textContent+=msg('tree_ui.noExitSlotsAvailableToReassign');
   }
   form.append(noticeLine);
   if(!dirty&&exploration?.out&&exploration.in){
    const when=new Date(exploration.due).toLocaleString(locale,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    form.append(el('p',msg('tree_ui.earliest')+when+msg('tree_ui.review')+labelFor(names,exploration.out)+' → '+labelFor(names,exploration.in)));
   }
   const actions=el('div',null,'tree-bar');
   if(exploration){
    const pool=button(msg('tree_ui.exitsToExplore')+waiting.length,go(showWaiting));pool.disabled=!waiting.length;
    actions.append(pool);
   }
   const omit=button(msg('tree_ui.excluded')+plan.omit.length,go(showExcluded));omit.disabled=!plan.omit.length;
   actions.append(omit);
   const allOpen=groups.length&&groups.every(g=>expanded.has(g.key));
   const expand=button(allOpen?msg('tree_ui.collapseAll'):msg('tree_ui.expandAll'),go(()=>{
    for(const g of groups)if(allOpen)expanded.delete(g.key);else expanded.add(g.key);
    rebuild();
   }));
   const more=button(msg('workspace.advancedAllocation'),go(advanced),'tree-link');
   more.disabled=dirty;
   const bottom=el('div',null,'tree-bar');bottom.append(expand,more);
   form.append(actions,bottom);d.append(form);
  });
 }
 const label=el('div',null,'tree-main tree-label');
 for(const title of [msg('workspace.exitNode'),msg('workspace.activeTarget'),msg('node_filter.online'),msg('node_filter.verified'),...(editing?[msg('tree_ui.targetPairs'),msg('tree_ui.exitRotation'),'']:[msg('presentation.status')])])label.append(el('span',title));
 fragment.append(label);
 if(filtering&&!state.filtered.length)fragment.append(el('p',msg('tree_ui.noPairsMatchYourFilters'),'tree-panel'));
 const scheduled=!dirty?r.tree.scheduled:null;
 for(const g of [...groups,...base.groups.filter(g=>!byKey.has(g.key)).map(g=>({...g,count:0}))]){
  const k=g.key,name=backName(names,g),open=expanded.has(k),paths=real.filter(t=>t.backKey===k);
  const shown=paths.map(t=>visible.get(t.key)).filter(Boolean);
  if(filtering&&!shown.length)continue;
  const online=paths.filter(t=>ranks.get(t.key)?.currentState==='success').length;
  const exits=paths.map(exitFor);
  const {label:region,verified,warning}=treeExitSummary(exits,display);
  const group=el('section',null,'tree-group'),row=el('div',null,'tree-main'+(open?' is-open':''));
  const title=button((open?'▾  ':'▸  ')+name,()=>toggle(g),'tree-name');
  title.setAttribute('aria-expanded',open);title.title=name;
  const titleBox=el('div',null,'tree-title');titleBox.append(title);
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
    metric.status==='mature'?(!dirty&&exploration.out===k?msg('tree_ui.mayLeave'):msg('tree_ui.mature')):msg('tree_ui.gatheringResults');
   const line=el('small',status+msg('tree_ui.entriesTested')+metric.tested+msg('tree_ui.target')+metric.required+msg('punctuation.close')+msg('tree_ui.overallScore')+fmt(metric.score),'explore-stats');
   line.title=msg('tree_ui.qualityPaths')+metric.goodCount+msg('tree_ui.pathsMeanRiskOfBestPaths')+fmt(metric.risk,2)+msg('tree_ui.7DayAvailability')+(metric.availability==null?'—':fmt(metric.availability*100,2)+'%');
   titleBox.append(line);
  }
  const stat=(label,n,css)=>{const s=el('span',null,css);s.append(el('small',label+' ','tree-small'),document.createTextNode(n));return s;};
  const step=el('div',null,'tree-step');
  const less=button('−',()=>editGroup(g,n=>{n.count--; }),null,name+msg('tree_ui.removeOnePair'));
  const more=button('＋',()=>changeLimit(g),null,name+msg('tree_ui.addOnePair'));
  less.disabled=!editable||g.count<=groupFloor(g);more.disabled=!editable||!g.count||g.count>=120;
  step.append(less,el('strong',g.count),more);
  const pin=button(g.pinned?msg('tree_ui.pinned'):msg('tree_ui.pin'),()=>editGroup(g,n=>{n.pinned=!n.pinned;}),'tree-pin',name+msg('tree_ui.pinExit'));
  pin.setAttribute('aria-pressed',g.pinned);pin.disabled=!editable||!g.count;
  const saved=savedGroups.get(k);
  const restore=!g.count&&remaining>=saved.count;
  const drop=button(g.count?msg('tree_ui.removeFromPool'):restore?msg('tree_ui.restore'):msg('tree_ui.addAgain'),()=>{
   if(restore)return update(p=>{
    const pos=base.groups.indexOf(saved);
    p.groups.splice(pos,0,structuredClone(saved));
   });
   if(!g.count)return changeLimit(g,true);
   update(p=>{p.groups=p.groups.filter(n=>n.key!==k);});
  },'tree-link');
  drop.disabled=!editable||!!g.count&&(g.locked.length>0||groups.length<=1||g.pinned);
  row.append(titleBox,stat(msg('export.active'),paths.length+' / '+g.count),stat(msg('node_filter.online'),online,online===paths.length&&online?'tree-good':''),stat(msg('workspace.verification'),verified),step,pin,drop);
  if(!editing){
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
   td.append(button(front,()=>details(t),'tree-link'));td.firstChild.title=t.name;if(t.ruleTags?.length)td.append(el('small',' '+t.ruleTags.join(' · ')));if(fixed&&!editing)td.append(el('small',msg('tree_ui.pinned3251')));
   const lock=button(fixed?msg('tree_ui.pinned'):msg('presentation.pinned'),()=>editGroup(g,n=>{n.locked=fixed?n.locked.filter(v=>v!==t.frontKey):[...n.locked,t.frontKey];}),'tree-link');
   lock.disabled=!editable||!g.count||excluded||(!fixed&&g.count<=g.locked.length);
   const exclude=button(excluded?msg('exclusions.revokeExclusion'):msg('export.exclude'),()=>update(p=>{
    if(excluded)p.omit=p.omit.filter(v=>v[0]!==k||v[1]!==t.frontKey);
    else p.omit.push([k,t.frontKey]);
   }),'tree-link');
   exclude.disabled=!editable||fixed||!g.count;
   actions.append(lock,exclude,button(msg('tree_ui.addToExport'),()=>exportPair(t),'tree-link'));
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
   if(key&&g.locked.includes(key))control.append(button(msg('tree_ui.clearAssignment'),()=>editGroup(g,n=>{n.locked=n.locked.filter(f=>f!==key); }),'tree-link'));
   else if(!key)control.append(button(msg('tree_ui.chooseEntry'),()=>chooseFront(g),'tree-link'));
   path.append(el('td',key?labelFor(fronts,key):msg('tree_ui.emptySlot')+(i+1)),info,control);body.append(path);
  }
 }
 const scroll=[...root.querySelectorAll('.tree-paths')].map(n=>n.scrollLeft);
 root.replaceChildren(fragment);
 root.querySelectorAll('.tree-paths').forEach((n,i)=>{n.scrollLeft=scroll[i]??0;});
 return ()=>{
  if(writing)return;
  if(editing)return manage();
  editing=true;rebuild();
 };
}
