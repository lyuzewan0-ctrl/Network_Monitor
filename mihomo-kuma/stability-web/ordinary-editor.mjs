import {msg,locale} from './i18n.mjs';
const labels=new Intl.DisplayNames(locale,{type:'region'});
const regionName=code=>code==='OTHER'?msg('ordinary_editor.otherRegions'):labels.of(code)+' · '+code;
const cards=[
 ['chooseGrouped','region',msg('ordinary_editor.optimizeByRegion'),msg('ordinary_editor.chooseIndependentlyPerRegion')],
 ['chooseFree','global',msg('export.optimizeGlobally'),msg('ordinary_editor.rankAllRegionsTogether')],
 ['choosePairs','manual',msg('ordinary_editor.chooseNodes'),msg('ordinary_editor.keepCheckedNodesOnly')]
];
const order={risk:msg('export.stabilityFirst'),latency:msg('export.lowLatencyFirst'),speed:msg('export.latestSuccessLegacy'),avg:msg('export.selectedAverage'),effectiveAvg:msg('node_filter.effectiveAverage'),successAvg:msg('node_filter.averageOnSuccess'),successRate:msg('node_filter.speedTestSuccessRate'),cv:msg('export.lowVariationFirst')};
export function ordinaryEditor({$,E,Option,button,table,addPolicyOptions,getDraft,changed,showPolicy}){
 const expanded=new Set(),seen=new Set();
 let last,valid=false;
 function controls(){
  const s=getDraft(),manual=s.selectionMode==='manual',regional=s.selectionMode==='region';
  for(const [id,mode,title,hint] of cards){
   const card=$(id);
   card.querySelector('strong').textContent=title;
   card.querySelector('small').textContent=hint;
   card.setAttribute('aria-pressed',String(!s.tree&&mode===s.selectionMode));
   card.onclick=()=>{
    if(mode===s.selectionMode&&!s.tree)return;
    s.tree=null;
    s.selectionMode=mode;
    s.mode=mode==='manual'?'fixed':'follow';
    controls();showPolicy();changed();
   };
  }
  $('ordinaryLimitField').hidden=$('ordinaryConfirmLabel').hidden=manual;
  $('ordinaryLimitTitle').textContent=regional?msg('ordinary_editor.maximumPerRegion'):msg('ordinary_editor.maximumNodes');
  const field=regional?'regionLimit':'totalLimit';
  $('ordinaryLimit').value=s[field];
  $('ordinaryLimit').oninput=()=>{s[field]=Number($('ordinaryLimit').value);changed();};
  $('ordinarySort').value=s.by;
  $('ordinarySort').onchange=()=>{s.by=$('ordinarySort').value;changed();};
  $('rankWindow').value=s.window;
  for(const key of ['globalGroup','regionGroups','ordinaryConfirm']){
   const field=key==='ordinaryConfirm'?'confirmChanges':key;
   $(key).checked=s[field];
   $(key).onchange=()=>{s[field]=$(key).checked;showPolicy();changed();};
  }
  $('ordinarySearch').oninput=()=>render(last,valid);
  $('recipeHint').textContent=manual?msg('ordinary_editor.expandRegionsToChooseAvailableSubscriptionNodes'):
    msg('ordinary_editor.automaticSelectionUsesQualifiedActiveNodesPins');
 }
 function toggle(s,field,key,on){
  s[field]=s[field].filter(k=>k!==key);
  if(on)s[field].push(key);
 }
 function render(p,updated){
  last=p;valid=updated;
  const root=$('exitEditor'),s=getDraft(),manual=s.selectionMode==='manual',regional=s.selectionMode==='region';
  root.replaceChildren();
  $('recipeCount').textContent=updated&&p?msg('export.estimatedExport')+p.counts.regions+msg('ordinary_editor.regions')+p.counts.nodes+msg('export.nodes'):
   manual?msg('export.specified2254')+s.manualNodes.length+msg('export.nodes'):msg('export.previewNeeded');
  if(!p){root.textContent=msg('ordinary_editor.loadingSingleHopMonitoring');return;}
  const selected=new Map(p.selected.map((n,i)=>[n.id,i]));
  const wanted=new Set(manual?s.manualNodes:s.pinFronts),excluded=new Set(s.excludeFronts);
  const missing=new Set([...wanted,...excluded]),groups=new Map();
  for(const n of p.members){
   missing.delete(n.id);
   if(!manual&&!n.active&&!wanted.has(n.id)&&!excluded.has(n.id))continue;
   if(!groups.has(n.region))groups.set(n.region,[]);
   groups.get(n.region).push(n);
  }
  for(const id of missing)root.append(button(msg('ordinary_editor.removeMissingNode')+String(id).slice(0,8),()=>{
   for(const k of ['pinFronts','excludeFronts','manualNodes'])toggle(s,k,id,false);
   changed();
  }));
  if(!groups.size){root.append(E('p',manual?msg('ordinary_editor.addASingleHopSourceUnderSubscriptions'):msg('ordinary_editor.noActiveNodesYouCanSelectNodes')));return;}
  const query=$('ordinarySearch').value.trim().toLowerCase();
  const rowClass='recipe-row'+(regional?'':' exact');
  const header=E('div');header.className=rowClass+' recipe-head';
  for(const text of regional?[msg('export.export2252'),msg('node_filter.region'),msg('export.activeEligible'),msg('export.exportLimit'),msg('export.rankBy'),msg('ordinary_editor.regionGroupPolicy'),msg('export.selected2081')]:[msg('node_filter.region'),manual?msg('ordinary_editor.available'):msg('export.active'),manual?msg('export.specified'):msg('export.selected2081')])header.append(E('span',text));
  root.append(header);
  let shown=0;
  for(const code of [...groups.keys()].sort()){
   const all=groups.get(code),label=regionName(code);
   const rows=all.filter(n=>!query||[n.name,n.source,label].join(' ').toLowerCase().includes(query));
   if(!rows.length)continue;
   shown++;
   const rule=s.regionRules[code]??{},enabled=rule.enabled!==false;
   if(manual&&!seen.has(code)){
    seen.add(code);
    if(all.some(n=>wanted.has(n.id)))expanded.add(code);
   }
   const line=E('div'),body=E('div');line.className=rowClass;
   body.className='recipe-paths region-table';body.hidden=!expanded.has(code)&&!query;
   const display=()=>{
    if(body.hidden||body.childElementCount)return;
    const top=n=>manual&&wanted.has(n.id)?-1:selected.get(n.id)??Infinity;
    const ordered=rows.sort((a,b)=>top(a)-top(b)||(a.riskScore??Infinity)-(b.riskScore??Infinity));
    table(body,[msg('geo_picker.nodeSource'),msg('presentation.status'),msg('node_filter.riskScore'),'P95',msg('node_filter.failureRate'),msg('export.downloadMbps'),manual?msg('ordinary_editor.specified'):msg('presentation.action590')],ordered.map(n=>{
     const name=E('span',n.name);name.append(E('small',n.source));
     const waiting=!manual&&n.awaitingRotation&&!$('allowNewAdmissions').checked;
     const state=!n.available?msg('workspace.unavailable907'):excluded.has(n.id)?msg('ordinary_editor.excluded'):updated&&selected.has(n.id)?(n.awaitingRotation?msg('export.selectedNewAdmission'):msg('export.selected2081')):!n.active?msg('export.outsidePool'):waiting?msg('export.awaitingRotation'):(n.qualified??n.eligible)?msg('export.qualified'):msg('node_filter.underObservation');
     const actions=E('div');actions.className='recipe-actions';
     if(manual){
      const check=E('input');check.type='checkbox';check.checked=wanted.has(n.id);
      check.disabled=!check.checked&&!n.available;check.setAttribute('aria-label',msg('export.specify')+n.name);
      check.onchange=()=>{toggle(s,'manualNodes',n.id,check.checked);if(check.checked)toggle(s,'excludeFronts',n.id,false);changed();};
      actions.append(check);
     }else{
      for(const [field,other,title,pressed] of [['pinFronts','excludeFronts',msg('presentation.pinned'),wanted.has(n.id)],['excludeFronts','pinFronts',msg('export.exclude'),excluded.has(n.id)]]){
       const action=button((pressed?msg('workspace.cancel'):'')+title,()=>{
        toggle(s,field,n.id,!pressed);toggle(s,other,n.id,false);changed();
       });
       action.disabled=field==='pinFronts'&&!pressed&&(!n.available||regional&&!enabled);
       action.setAttribute('aria-pressed',String(pressed));actions.append(action);
      }
     }
     const d=n.download,legacy=(regional?rule.by??s.by:s.by)==='speed';
     const speed=E('span',(legacy?n.mbps:d?.avg)?.toFixed(1)??'—');
     if(d)speed.title=msg('ordinary_editor.effectiveAverage')+(d.effectiveAvg?.toFixed(2)??'—')+msg('ordinary_editor.averageOnSuccess')+(d.successAvg?.toFixed(2)??'—')+
       msg('ordinary_editor.successRate')+(d.successRate==null?'—':(100*d.successRate).toFixed(1)+'%')+msg('ordinary_editor.variation')+(d.cv==null?'—':(100*d.cv).toFixed(1)+'%')+msg('ordinary_editor.valid')+d.tests;
     return [name,state,n.riskScore?.toFixed(2),n.p95==null?'—':n.p95+' ms',n.failureRate==null?'—':(100*n.failureRate).toFixed(1)+'%',speed,actions];
    }));
   };
   const title=button(label,()=>{
    body.hidden=!body.hidden;
    if(body.hidden)expanded.delete(code);else expanded.add(code);
    title.setAttribute('aria-expanded',String(!body.hidden));display();
   });
   title.className='recipe-name';title.setAttribute('aria-expanded',String(!body.hidden));
   const count=manual?all.filter(n=>wanted.has(n.id)).length:updated?all.filter(n=>selected.has(n.id)).length:'—';
   const active=all.filter(n=>n.active).length;
   if(regional){
    const update=change=>{s.regionRules[code]={...rule,...change};changed();};
    const check=E('input');check.type='checkbox';check.checked=enabled;
    check.setAttribute('aria-label',msg('export.export')+label);check.onchange=()=>update({enabled:check.checked});
    const step=E('div');step.className='recipe-step';
    const limit=rule.limit??s.regionLimit;
    for(const delta of [-1,1]){
     const btn=button(delta<0?'−':'＋',()=>update({limit:limit+delta}));
     btn.disabled=!enabled||limit+delta<1||limit+delta>1000;
     btn.setAttribute('aria-label',label+(delta<0?msg('export.decrease'):msg('export.increase'))+msg('ordinary_editor.quota'));
     if(delta>0)step.append(E('strong',limit));step.append(btn);
    }
    const select=E('select');select.add(new Option(msg('ordinary_editor.defaultRanking'),''));
    for(const [key,name] of Object.entries(order))select.add(new Option(name,key));
    select.value=rule.by??'';select.disabled=!enabled;select.setAttribute('aria-label',label+msg('ordinary_editor.ranking'));
    select.onchange=()=>update({by:select.value||undefined});
    const policy=E('select');policy.add(new Option(s.regionGroups?msg('export.useDefault'):msg('ordinary_editor.regionGroupsOff'),''));addPolicyOptions(policy);
    policy.value=s.regionGroups?s.policy.overrides[code]??'':'';
    policy.disabled=!enabled||!s.regionGroups;policy.setAttribute('aria-label',label+msg('ordinary_editor.policy'));
    policy.onchange=()=>{
     if(policy.value)s.policy.overrides[code]=policy.value;else delete s.policy.overrides[code];
     showPolicy();changed();
    };
    if(s.format&&['base64','uri','loon','qx'].includes(s.format))policy.hidden=true;
    line.append(check,title,E('span',active+' / '+all.filter(n=>(n.qualified??n.eligible)&&(!n.awaitingRotation||$('allowNewAdmissions').checked)).length),step,select,policy,E('b',count));
    if(rule.limit!==undefined){
     const reset=button('↺',()=>update({limit:undefined}));
     reset.title=msg('ordinary_editor.resetQuota2509');reset.setAttribute('aria-label',label+msg('ordinary_editor.resetQuota'));
     reset.className='reset-region';step.append(reset);
    }
   }else line.append(title,E('span',manual?all.filter(n=>n.available).length:active),E('b',count));
   root.append(line,body);display();
  }
  if(!shown)root.append(E('p',msg('ordinary_editor.noMatchingNodes')));
 }
 return {controls,render};
}
