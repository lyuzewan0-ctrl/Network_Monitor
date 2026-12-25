import {msg,locale} from './i18n.mjs';
import {filterEditor} from './filter-editor.mjs';
import {categoryCode,emptyFilter,evaluate} from './node-filter.mjs';
import {predicate,toggleGroup,toggleItem,quantities,groupRule,limitFor,followsText} from './selection-tree.mjs';

const $=id=>document.getElementById(id);
function element(tag,text,cls){
 const node=document.createElement(tag);
 if(text)node.textContent=text;
 if(cls)node.className=cls;
 return node;
}
function button(text,click,cls){
 const el=element('button',text,cls);el.type='button';el.onclick=click;return el;
}
function check(label,on,mixed,update){
 const el=element('input');el.type='checkbox';
 el.checked=on;el.indeterminate=mixed;el.setAttribute('aria-label',label);
 el.onchange=()=>update(el.checked);
 return el;
}
function quantity(root,name,rule,change,inherit=false){
 const select=element('select'),n=element('input');
 select.setAttribute('aria-label',name+msg('selection_editor.quantityMode'));
 if(inherit)select.add(new Option(msg('export.useDefault'),''));
 for(const [mode,title] of Object.entries(quantities))select.add(new Option(title,mode));
 select.value=rule?.mode??'';
 n.type='number';n.min='1';n.max=rule?.mode==='percent'?'100':'10000';n.value=rule?.n??1;
 n.setAttribute('aria-label',name+msg('selection_editor.quantity'));
 n.hidden=!rule||rule.mode==='all';
 select.onchange=()=>change(!select.value?null:select.value==='all'?{mode:'all'}:{mode:select.value,n:select.value==='percent'?80:1});
 n.onchange=()=>{
  if(!n.value||!n.checkValidity()){n.value=rule.n;n.reportValidity();return;}
  change({mode:rule.mode,n:n.valueAsNumber});
 };
 root.append(select,n);
}
export function selectionEditor({ordinary,draft,client,changed,refresh,policyOptions}){
 const open=new Set(),optionsOpen=new Set(),search=$('treeSearch'),sort=$('treeSort'),root=$('exitEditor');
 let data,owner,filterUI,filterIp;
 function mount(p){
  data=p;
  const s=draft(),ip=!!p?.ipEnabled;
  if(s!==owner||filterIp!==ip){
   owner=s;filterIp=ip;
   filterUI=filterEditor($('publishFilters'),{scope:'publish',value:s.filters??emptyFilter(),ip,
    available:key=>data?.choices?.map(n=>n.values[key])??[],
    onChange:f=>{
     const reload=s.filters?.days!==f.days;
     s.filters=f;changed();
     if(reload||!s.tree)refresh();
    }});
  }
 }
 function render(p){
  mount(p);
  const s=owner,t=s.tree;
  $('treeTools').hidden=$('treeControls').hidden=!t;
  $('useTree').hidden=!!t;
  $('rankDetails').classList.toggle('tree-mode',!!t);
  $('ordinarySearchField').hidden=!!t||!ordinary;
  if(!t)return false;
  for(const id of ['groupDefault','groupScopeField','ordinaryLimitField'])$(id).hidden=true;
  $('rankTitle').textContent=ordinary?msg('selection_editor.selectNodesByRegion'):msg('selection_editor.selectPairsByExit');
  $('combinationsSummary').textContent=msg('export.independentSelection');
  const noun=ordinary?msg('presentation.node'):msg('workspace.pair'),single=!!client()?.single;
  const info=$('treeCount');
  const summary=followsText(t)+' · '+(s.filters?.conditions.length?s.filters.conditions.length+msg('selection_editor.filters'):'')+
    ({'6h':msg('presentation.6Hours'),'24h':msg('presentation.24Hours'),'1week':msg('presentation.7Days')})[$('window').value];
  $('nodesSummary').textContent=summary;
  $('treeQuantity').hidden=single;
  const base=$('treeDefault');base.replaceChildren();
  if(!single)quantity(base,msg('export.default'),t.quantity,v=>{t.quantity=v;changed();});

  root.replaceChildren();
  if(!p?.choices||p.inventoryDays!==s.filters?.days||p.settings.window!==$('window').value){
   info.textContent=msg('selection_editor.loadingResults');return true;
  }
  const scope=predicate(t),names=new Map(p.members.map(n=>[n.key,n.name]));
  const all=p.choices,rows=all.filter(r=>evaluate(s.filters,r.values)===true);
  const groups=Map.groupBy(rows,n=>n.group);
  const title=k=>ordinary?k:names.get(k)??msg('export.unavailableExit');
  const term=search.value.trim().toLowerCase(),by=sort.value;
  const cmp=by==='name'?(a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}):
   (a,b)=>(by==='downloadScore'?(b.values[by]??-Infinity)-(a.values[by]??-Infinity):
    (a.values[by]??Infinity)-(b.values[by]??Infinity))||a.name.localeCompare(b.name);
  const selected=rows.filter(scope.has);
  let total=0;
  for(const [g,items] of groups)total+=limitFor(groupRule(t,g),items.filter(scope.has).length);
  if(single)total=Math.min(1,total);
  const visible=rows.filter(n=>(n.name+' '+title(n.group)+' '+(n.values.source??'')).toLowerCase().includes(term));
  info.textContent=msg('workspace.selected')+selected.length+msg('selection_editor.eligible')+rows.length+(total!==selected.length?msg('selection_editor.withinQuota')+total:'')+(term?msg('selection_editor.matches')+visible.length:'');
  $('rankTitle').textContent+=msg('selection_editor.selected')+selected.length+' / '+rows.length+(total!==selected.length?msg('selection_editor.export')+total+msg('punctuation.close'):'');
  if(!$('rankDetails').open)return true;
  $('recipeHint').textContent=term?msg('selection_editor.searchLocatesItemsGroupCheckboxesAffectWhole'):
   t.all?msg('selection_editor.newlyEligible')+noun+msg('selection_editor.areIncludedAutomaticallyDeselectedItemsStayExcluded'):msg('selection_editor.selectingAGroupIncludesFutureAdditionsSelecting');
  const allToggle=on=>{
   Object.assign(t,{all:on,groups:[],omit:[],include:[],exclude:[]});changed();
  };
  const global=check(msg('selection_editor.allGroups'),t.all&&!t.exclude.length&&!t.omit.length,(!t.all&&!!selected.length)||(t.all&&!!(t.exclude.length+t.omit.length)),allToggle);
  const controls=$('treeActions');controls.replaceChildren(global,button(msg('selection_editor.selectAllAndFollow'),()=>allToggle(true)),button(msg('selection_editor.deselectAll'),()=>allToggle(false)));
  if(term)for(const [text,on] of [[msg('selection_editor.selectMatches'),true],[msg('selection_editor.deselectMatches'),false]])
   controls.append(button(text,()=>{for(const n of visible)toggleItem(t,n,on);changed();}));
  if(t.exclude.length||t.omit.length){
   const exceptions=element('details');
   exceptions.append(element('summary',msg('selection_editor.alwaysExclude')+(t.exclude.length+t.omit.length)));
   const exclusions=element('div',null,'pick-actions');
   for(const field of ['exclude','omit'])for(const key of t[field]){
    const name=field==='omit'?title(key):all.find(n=>n.id===key)?.name??msg('selection_editor.outsidePool')+key.slice(0,8);
    exclusions.append(button(msg('selection_editor.restore')+name,()=>{t[field]=t[field].filter(k=>k!==key);changed();}));
   }
   exceptions.append(exclusions);root.append(exceptions);
  }
  const missing=t.include.filter(id=>!rows.some(r=>r.id===id));
  for(const id of missing)root.append(button(msg('selection_editor.removeIneligibleSelections')+(all.find(r=>r.id===id)?.name??id.slice(0,8)),()=>{
   t.include=t.include.filter(k=>k!==id);changed();
  }));
  for(const k of t.groups)if(!groups.has(k))root.append(button(msg('selection_editor.unfollow')+title(k)+msg('selection_editor.noneEligible'),()=>{
   toggleGroup(t,k,false,all.filter(r=>r.group===k),ordinary);changed();
  }));
  for(const [group,items] of Map.groupBy(visible,n=>n.group)){
   const members=groups.get(group),matched=members.filter(scope.has).length;
   const name=title(group),line=element('div',null,'pick-head'),body=element('div',null,'pick-list');
   const box=check(msg('selection_editor.follow3103')+name,matched===members.length,matched>0&&matched<members.length,on=>{
    toggleGroup(t,group,on,all.filter(r=>r.group===group),ordinary);changed();
   });
   const expand=button(name,()=>{open.has(group)?open.delete(group):open.add(group);render(data);},'recipe-name');
   const expanded=!!term||open.has(group);
   expand.setAttribute('aria-expanded',String(expanded));
   const status=scope.follows(group)?msg('selection_editor.follow'):matched?msg('ordinary_editor.specified'):'';
   line.append(box,expand,element('small',status+' '+matched+' / '+members.length));
   root.append(line);
   if(!expanded)continue;
   for(const row of items.sort(cmp)){
    const label=element('label',null,'pick-row'),v=row.values;
    const item=check(msg('workspace.select')+row.name,scope.has(row),false,on=>{toggleItem(t,row,on);changed();});
    const desc=[v.riskScore!=null?msg('selection_editor.risk')+Number(v.riskScore.toFixed(2)):'',v.p95!=null?v.p95+' ms':'',
      v.downloadScore!=null?msg('selection_editor.download')+Number(v.downloadScore.toFixed(2))+(v.speedState.some(code=>categoryCode('speedState',code)==='failed')?msg('selection_editor.allFailed'):v.speedState.some(code=>categoryCode('speedState',code)==='few')?msg('selection_editor.fewSamples'):''):msg('selection_editor.noValidSpeedTests')].filter(Boolean);
    label.append(item,element('span',row.name),element('small',desc.join(' · ')));body.append(label);
   }
   if(!single){
    const detail=element('details'),options=element('div',null,'pick-quantity');
    const own=Object.hasOwn(t.overrides,group)?t.overrides[group]:null;
    detail.append(element('summary',msg('selection_editor.groupSettings')+(own?quantities[own.mode].replace('N',own.n):msg('export.useDefault'))));
    quantity(options,name,own,v=>{if(v)t.overrides[group]=v;else delete t.overrides[group];changed();},true);
    if(!ordinary){
     const order=element('select');order.setAttribute('aria-label',name+msg('export.rankBy'));
     order.add(new Option(msg('export.stabilityFirst'),'risk'));order.add(new Option(msg('export.lowLatencyFirst'),'latency'));
     order.value=s.pathRules[group]?.by??'risk';
     order.onchange=()=>{s.pathRules[group]={by:order.value};changed();};
     options.append(order);
    }
    if(!client().nodes){
     const policy=element('select');policy.setAttribute('aria-label',name+msg('export.switchingPolicy'));
     policy.add(new Option(msg('selection_editor.inheritSwitchingPolicy'),''));policyOptions(policy);
     policy.value=s.policy.overrides[group]??'';
     policy.onchange=()=>{if(policy.value)s.policy.overrides[group]=policy.value;else delete s.policy.overrides[group];changed();};
     options.append(policy);
    }
    detail.open=optionsOpen.has(group);
    detail.ontoggle=()=>{if(detail.isConnected)detail.open?optionsOpen.add(group):optionsOpen.delete(group);};
    detail.append(options);body.append(detail);
   }
   root.append(body);
  }
  if(!visible.length)root.append(element('p',term?msg('selection_editor.noMatches'):msg('selection_editor.noEligible')+noun+msg('selection_editor.adjustFiltersOrWaitForObservationTo')));
  return true;
 }
 search.oninput=sort.onchange=()=>render(data);
 return {render};
}
