import {ruleTags} from './legacy-filter.mjs';
import {localizeSchema,weekdays,planName,reportLabel} from './report-labels.mjs';
import {msg,locale} from './i18n.mjs';
import {initializeAppearance} from './presentation.mjs';
initializeAppearance();
const $=id=>document.getElementById(id);
const E=(type,text,cls)=>{
  const el=document.createElement(type);
  if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
};
const line=(...children)=>{const row=E('div',null,'line');row.append(...children);return row;};
const button=(name,run)=>{const b=E('button',name);b.onclick=run;return b;};
const title=(name,input)=>{const label=E('label',name);label.append(input);return label;};
const modes={preview:msg('workspace.simulationOnly'),auto:msg('workspace.automaticRotation'),off:msg('export.close')};
const pools={ordinary:msg('rules.singleHopPool'),chain:msg('rules.chainPool')};
const date=at=>new Date(at).toLocaleString(locale,{hour12:false});
const decimal=x=>Number.isFinite(x)?String(Number(x.toFixed(2))):'—';
const percent=x=>Number.isFinite(x)?decimal(x*100)+'%':'—';
const errors={RULES_CHANGED:msg('rules.anotherWindowChangedThisSetDiscardYour'),RULE_FORMULA:msg('rules.invalidFormulaCheckVariablesParenthesesAndArgument'),
  INVALID_RULES:msg('rules.couldNotSaveCheckNamesConditionsAnd'),
  CONFIRM_AUTO:msg('rules.confirmAutomaticRotationExplicitly'),REVIEW_NOT_FOUND:msg('rules.recordExpired')};
let book,selected,schema,dirty=false,busy=false,generation=0,baseline;
const plan=()=>book.plans.find(p=>p.id===selected);
function message(text,error=false){
  $('message').textContent=text;$('message').classList.toggle('warn',error);
  if(error)$('message').scrollIntoView({block:'nearest'});
}
async function api(data,query=''){
  const r=await fetch('/api/rules'+query,data?{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(data)}:{});
  const result=await r.json();
  if(!r.ok)throw Error(errors[result.error]??msg('rules.couldNotLoadOrSaveRetryLater'));
  return result;
}
function invalidate(){
  generation++;$('decisions').hidden=true;$('normal').replaceChildren();
  $('summary').textContent=msg('rules.simulateCurrentEditsWithoutChangingMembershipUsing');
}
function changed(){
  document.dispatchEvent(new Event('nm-unsaved'));
  dirty=true;invalidate();message(msg('rules.unsavedChangesSimulateToReviewTheImpact'));
}
function select(values,value,change,name){
  const el=E('select');el.setAttribute('aria-label',name);
  for(const [id,label] of Object.entries(values))el.add(new Option(label,id));
  el.value=value;el.onchange=()=>{changed();change(el.value);};return el;
}
function input(o,key,label,range){
  const el=E('input');el.setAttribute('aria-label',label);
  if(typeof o[key]==='boolean'){
    el.type='checkbox';el.checked=o[key];el.onchange=()=>{o[key]=el.checked;changed();};
  }else{
    if(typeof o[key]==='number'){
      el.type='number';el.step='any';el.required=true;
      if(range){[el.min,el.max,el.step]=range;el.title=range[0]+' – '+range[1];}
    }else{el.maxLength=48;el.required=true;}
    el.value=o[key];el.oninput=()=>{o[key]=el.type==='number'?el.valueAsNumber:el.value;changed();};
  }
  return el;
}
function formula(o,key,label,names){
  const field=E('textarea');field.rows=2;field.maxLength=256;field.value=o[key];
  field.oninput=()=>{o[key]=field.value;changed();};
  const row=title(label,field);row.className='formula';
  row.append(E('small',msg('rules.useParenthesesMinMaxAbsSqrtClamp')),
    E('small',names.map(n=>n+' '+schema.fields[n]).join(' · ')));
  return row;
}
function summary(){
  const p=plan();
  $('modeHint').textContent=p.enabled?Object.keys(pools).map(k=>pools[k]+' · '+modes[p[k].mode]).join('　'):msg('rules.setDisabledQualityRotationIsSimulatedOnly');
  $('hint').textContent=book.active!==baseline.active?msg('rules.theImportSpecifiesANewActiveSet'):p.id===book.active?msg('rules.editsToTheActiveSetTakeEffect'):msg('rules.saveChangesUpdatesEveryDraftWhileRetaining');
}
function drawPools(){
  const p=plan();$('pools').replaceChildren();
  for(const [key,name] of Object.entries(pools)){
    const c=p[key],box=E('details'),grid=E('div',null,'parameters');
    const caption=E('summary');
    const update=()=>caption.textContent=name+' · '+modes[c.mode]+msg('workspace.every')+c.interval+msg('rules.daysRemove')+c.percent+'%';
    update();box.ontoggle=update;
    const mode=select(modes,c.mode,v=>{c.mode=v;summary();update();},name+msg('rules.runMode'));
    grid.append(title(msg('rules.runMode'),mode));
    for(const [k,[label,,...range]] of Object.entries(schema.defaults))grid.append(title(label,input(c,k,name+label,range)));
    grid.addEventListener('input',update);
    box.append(caption,grid,E('small',msg('rules.removeTheLowestScoresAcrossThePool')),
      formula(c,'formula',msg('rules.downloadQualityFormulaHigherIsBetter'),schema.qualityNames));
    if(key==='chain')box.append(E('small',msg('rules.rankCompletePairsKeepExitsAndCheck')));
    $('pools').append(box);
  }
  $('policy').replaceChildren(line(...Object.entries({normal:msg('presentation.routineRotation'),early:msg('rules.earlyRemovalForPersistentFailures'),explore:msg('rules.exitExplorationRotation')})
    .map(([k,n])=>title(n,input(p,k,n)))));
  const params=E('div',null,'parameters');
  params.append(title(msg('rules.singleHopTurnover3071'),input(p,'normalPercent',msg('rules.singleHopTurnover'),[.1,100,.1])),
    title(msg('rules.exitGroupTurnover'),input(p,'chainNormalPercent',msg('rules.routineTurnoverPerExitGroup'),[.1,100,.1])),
    title(msg('rules.singleHopCustomRotationLimit'),input(p,'batch',msg('rules.customRotationLimit'),[1,5,1])),
    title(msg('rules.failureStreakForEarlyRemoval'),input(p,'minFailures',msg('rules.consecutiveFailures'),[30,1440,1])));
  $('policy').append(params,E('small',msg('rules.routineRotationRoundsToTheNearestWhole')),formula(p,'risk',msg('rules.riskFormulaRiskscoreIsTheOriginalSystem'),schema.riskNames));
}
const condition=()=>({field:'p95',op:'gt',value:500});
const group=(...items)=>({join:'all',items:items.length?items:[condition()]});
const ruleModes={preview:msg('workspace.simulationOnly'),auto:msg('rules.runAutomatically'),off:msg('workspace.disabled')};
const fields=()=>({...schema.fields,...Object.fromEntries((plan().scores??[]).map(s=>[s.name,s.label]))});
const numeric=()=>Object.fromEntries(Object.entries(fields()).filter(([k])=>!schema.strings.includes(k)&&!schema.relative.includes(k)));
const allowed=action=>schema.timing[action]??['before'];
function makeRule(name=msg('rules.newRule'),action='tag',items=[],options={},tag=ruleTags.highLatency){
  return {id:crypto.randomUUID(),name,enabled:true,action,scope:'all',tag:action==='tag'?tag:'',
    when:group(...items.map(([field,op,value])=>({field,op,value}))),
    run:{...schema.options,trigger:allowed(action)[0],...options}};
}
const interval=(sort,n,every,hours=every,direction='asc')=>({trigger:'interval',every,hours,sort,take:n,limit:n,direction,cooldown:24});
const templates={
 removePersistentFailures:()=>makeRule(msg('rules.removePersistentFailures'),'rotate',[['currentFailureStreak','ge',30]],{trigger:'monitor',sort:'currentFailureStreak',take:1,limit:1,cooldown:24}),
 routineRemoval:()=>makeRule(msg('rules.routineRemoval'),'rotate',[['qualified','eq',1]],{...interval('riskScore',3,24,24,'desc'),percent:true,limit:30}),
 removeByDownloadQuality:()=>makeRule(msg('rules.removeByDownloadQuality'),'rotate',[['tests','ge',5]],{...interval('downloadScore',5,96,168),percent:true,limit:30,cooldown:0}),
 excellentNodes:()=>makeRule(msg('rules.excellentNodes'),'tag',[['tests','ge',8],['effectiveAvg','ge',30],['successRate','ge',.95]],{hours:168},ruleTags.excellentNodes),
 protectExcellentNodes:()=>makeRule(msg('rules.protectExcellentNodes'),'protect',[['tag','has',ruleTags.excellentNodes]]),
 announcedIpLimit:()=>makeRule(msg('rules.announcedIpLimit'),'blockExport',[['tag','has',ruleTags.announcedIp]]),
 highVariationNodes:()=>makeRule(msg('rules.highVariationNodes'),'tag',[['tests','ge',8],['cv','gt',.8]],{hours:168},ruleTags.highVariation),
 removeLowQuality:()=>makeRule(msg('rules.removeLowQuality'),'rotate',[['tests','ge',10],['successRate','lt',.5]],interval('successRate',2,72,168)),
 preferAdmissionsFromSpecificRegions:()=>makeRule(msg('rules.preferAdmissionsFromSpecificRegions'),'preferEntry',[['region','eq','JP']]),
 selectByCompositeScore:()=>{
   const s=addScore();
   if(s)return makeRule(msg('rules.selectByCompositeScore'),'preferSelect',[[s.name,'ge',0]],{sort:s.name,hours:168});
 },
 announcedIpFlag:()=>makeRule(msg('rules.announcedIpFlag'),'tag',[['broadcast','eq',1]],{},ruleTags.announcedIp),
 manualTag:()=>makeRule(msg('rules.manualTag'),'tag',[['key','eq',msg('rules.pasteAMemberId')]],{},ruleTags.customTag),
 temporaryProtection:()=>makeRule(msg('rules.admissionProtection'),'protect',[['residenceHours','lt',48]])
};
const editing=new WeakSet(),picked=new WeakSet();
const ops={gt:'>',ge:'≥',lt:'<',le:'≤',ne:'≠',eq:msg('rules.equals'),contains:msg('filter_editor.include'),has:msg('rules.hasTag'),lacks:msg('rules.missingTag'),between:msg('rules.between'),in:msg('rules.in'),missing:msg('rules.missing'),present:msg('rules.hasValue')};
function sentence(n){
  const text=n.items?n.items.map(sentence).join(n.join==='all'?msg('rules.and'):msg('rules.or')):
    [fields()[n.field],ops[n.op],Array.isArray(n.value)?n.value.join(n.op==='between'?msg('rules.to3033'):msg('punctuation.list')):n.value].join(' ');
  return n.not?msg('rules.doesNotMatch')+text+msg('punctuation.close'):n.items&&n.items.length>1?msg('punctuation.open')+text+msg('punctuation.close'):text;
}
function describe(r){
  const o=r.run;
  const when=o?schema.triggers[o.trigger]+(o.trigger==='interval'?' '+o.every+msg('app.hours'):
    ['daily','weekly'].includes(o.trigger)?(o.trigger==='weekly'?weekdays[o.weekday]:'')+' '+o.time:''):msg('rules.useExistingPolicy');
  return [(pools[r.scope]??msg('rules.bothPools')),when,o?.hours?msg('rules.last')+o.hours+msg('app.hours'):msg('rules.inheritWindow'),sentence(r.when),
    o?.sort?msg('rules.by')+fields()[o.sort]+(o.direction==='desc'?msg('rules.descending'):msg('rules.ascending')):'',
    o?.take?msg('rules.top')+o.take+(o.percent?'%':msg('rules.places')):'',(schema.actions[r.action]??msg('rules.legacyQualityActionDisabled'))+(r.tag?'「'+r.tag+'」':'')+(o?.limit?msg('export.upTo')+o.limit+msg('app.nodes1395'):'')].filter(Boolean).join(' · ');
}
function drawCondition(n,rule,depth,remove){
  const negate=button(n.not?msg('rules.removeNegation'):msg('rules.negate'),()=>{n.not=!n.not;redraw();});
  if(n.items){
    const box=E('div',null,'group');
    const bar=line(select({all:msg('rules.all'),any:msg('rules.any')},n.join,v=>n.join=v,msg('rules.matchConditions')),
      button(msg('rules.addCondition'),()=>{n.items.push(condition());redraw();}),negate);
    if(depth<3)bar.append(button(msg('rules.addConditionGroup'),()=>{n.items.push(group());redraw();}));
    if(remove)bar.append(button(msg('rules.removeGroup'),remove));
    box.append(bar);
    n.items.forEach((c,i)=>box.append(drawCondition(c,rule,depth+1,n.items.length>1?()=>{n.items.splice(i,1);redraw();}:null)));
    return box;
  }
  const choices=fields();if(rule.action==='tag')delete choices.tag;
  if(!rule.run?.sort)for(const k of schema.relative)delete choices[k];
  const pick=select(choices,n.field,v=>{
    n.field=v;n.op=v==='tag'?'has':schema.strings.includes(v)?'eq':'ge';
    n.value=schema.strings.includes(v)?'':0;redraw();
  },msg('rules.conditionField'));
  const number=!schema.strings.includes(n.field);
  const keys=n.field==='tag'?['has','lacks']:[...(number?['gt','ge','eq','ne','lt','le','between']:['eq','ne','contains']),'in','present','missing'];
  const row=line(pick,select(Object.fromEntries(keys.map(k=>[k,ops[k]])),n.op,v=>{
    const plain=!['in','between','missing','present'].includes(n.op);
    n.op=v;n.value=['missing','present'].includes(v)?null:v==='between'?[0,1]:v==='in'?[number?0:'']:plain?n.value:number?0:'';redraw();
  },msg('rules.operator')));
  if(n.op==='between')row.append(input(n.value,0,msg('filter_editor.minimum')),E('span',msg('rules.to')),input(n.value,1,msg('presentation.limit')));
  else if(n.op==='in'){
    const list=E('input');list.value=n.value.join(',');list.placeholder=msg('rules.commaSeparated');list.setAttribute('aria-label',msg('rules.set'));
    list.oninput=()=>{n.value=list.value.split(/[,，]/).map(s=>number&&s.trim()?Number(s):s.trim());changed();};row.append(list);
  }else if(n.value!==null){
    if(number&&(plan().parameters.length||typeof n.value==='string')){
      const names=Object.fromEntries(plan().parameters.map(p=>[p.name,p.name]));
      if(typeof n.value==='string'&&!Object.hasOwn(names,n.value))names[n.value]=n.value+msg('rules.unavailable');
      row.append(select({'':msg('rules.fixedValue'),...names},typeof n.value==='string'?n.value:'',v=>{n.value=v||0;redraw();},msg('rules.valueSource')));
    }
    if(!number||typeof n.value==='number'){const field=input(n,'value',msg('rules.comparisonValue'));if(!number)field.maxLength=160;row.append(field);}
  }
  row.append(negate);
  if(remove)row.append(button(msg('presentation.remove'),remove));return row;
}
function redraw(){changed();drawRules();}
function drawParameters(){
  const root=$('parameters'),params=plan().parameters;
  root.replaceChildren();
  for(const entry of params){
    const name=input(entry,'name',msg('rules.parameterName'));
    name.onchange=drawRules;
    root.append(line(title(msg('rules.parameterName'),name),title(msg('rules.number'),input(entry,'value',msg('rules.parameterValue'))),
      button(msg('rules.deleteParameter'),()=>{params.splice(params.indexOf(entry),1);drawParameters();redraw();})));
  }
  $('addParam').disabled=params.length>=16;
}
function updateRule(r){
  if(!r.run){
    r.id=crypto.randomUUID();
    r.run={...schema.options,mode:r.enabled?'auto':'off',trigger:allowed(r.action)[0]};
  }
  return r.run;
}
function addScore(){
  const scores=plan().scores??=[];
  if(scores.length>=12){message(msg('rules.eachSetSupportsUpTo12Scores'),true);return;}
  let i=1;while(scores.some(s=>s.name==='s_'+i))i++;
  const s={name:'s_'+i,label:msg('rules.compositeScore')+i,formula:'effectiveAvg / (1 + riskScore / 100) / (1 + p95 / 1000)'};
  scores.push(s);changed();drawScores();return s;
}
function drawScores(){
  const list=plan().scores??[];$('scores').replaceChildren();
  for(const s of list){
    const box=E('div',null,'rule');
    const name=input(s,'label',msg('rules.scoreName'));name.onchange=drawRules;
    box.append(line(name,E('code',s.name),button(msg('rules.deleteScore'),()=>{list.splice(list.indexOf(s),1);drawScores();redraw();})),
      formula(s,'formula',msg('rules.formula'),Object.keys(numeric()).filter(k=>!k.startsWith('s_'))));
    $('scores').append(box);
  }
}
function move(r,step){
  const list=plan().rules,i=list.indexOf(r);
  if(i+step<0||i+step>=list.length)return;
  list.splice(i,1);list.splice(i+step,0,r);redraw();
}
function drawEditor(box,r,i){
  const rules=plan().rules;
  const action=select(schema.actions[r.action]?schema.actions:{[r.action]:msg('rules.legacyQualityActionDisabled'),...schema.actions},r.action,v=>{
    const cycle=n=>n.items?n.items.some(cycle):n.field==='tag';
    if(v==='tag'&&cycle(r.when)){action.value=r.action;message(msg('rules.removeConditionsReferencingTagsFirstToAvoid'),true);return;}
    const o=updateRule(r);
    r.action=v;r.tag=v==='tag'?ruleTags.newTag:'';
    if(!allowed(v).includes(o.trigger))o.trigger=allowed(v)[0];
    if(v==='rotate'){o.sort||='riskScore';o.limit=Math.min(o.limit||1,30);}
    redraw();
  },msg('rules.action'));
  const head=line(input(r,'name',msg('rules.ruleName')),select({all:msg('rules.bothPools'),...pools},r.scope,v=>r.scope=v,msg('rules.appliesTo')),
    select(ruleModes,modeOf(r),v=>{updateRule(r).mode=v;r.enabled=v!=='off';redraw();},msg('rules.ruleStatus')),action);
  if(r.action==='tag')head.append(input(r,'tag',msg('rules.tagName')));
  box.append(head);
  const o=r.run;
  if(!o)box.append(button(msg('rules.triggerRankingAndLimits'),()=>{updateRule(r);redraw();}));
  else{
    const grid=E('div',null,'parameters');
    const param=(k,label,min,max)=>grid.append(title(label,input(o,k,label,[min,max,1])));
    grid.append(title(msg('rules.trigger'),select(Object.fromEntries(allowed(r.action).map(k=>[k,schema.triggers[k]])),o.trigger,v=>{o.trigger=v;redraw();},msg('rules.trigger'))));
    if(o.trigger==='interval')param('every',msg('rules.intervalHours'),1,8760);
    if(o.trigger==='weekly')grid.append(title(msg('rules.dayOfWeek'),select(weekdays,o.weekday,v=>o.weekday=Number(v),msg('rules.dayOfWeek'))));
    if(['daily','weekly'].includes(o.trigger)){const t=input(o,'time',msg('rules.localTime'));t.type='time';grid.append(title(msg('rules.localTime'),t));}
    param('hours',msg('rules.windowHours0ToInherit'),0,336);
    grid.append(title(msg('rules.sortMetric'),select({...r.action==='rotate'?{}:{'':msg('rules.originalOrder')},...numeric()},o.sort,v=>{o.sort=v;redraw();},msg('rules.sortMetric'))));
    if(o.sort)grid.append(title(msg('export.order'),select({desc:msg('rules.highestFirst'),asc:msg('rules.lowestFirst')},o.direction,v=>o.direction=v,msg('export.order'))));
    grid.append(title(msg('rules.selectionUnit'),select({count:msg('rules.count'),percent:msg('rules.percentage')},o.percent?'percent':'count',v=>{o.percent=v==='percent';redraw();},msg('rules.selectionUnit'))));
    param('take',msg('rules.topResults0ForAll'),0,o.percent?100:5000);
    param('limit',r.action==='rotate'?msg('rules.maxReplacements'):msg('rules.actionLimit0ForAll'),r.action==='rotate'?1:0,r.action==='rotate'?30:5000);
    param('priority',msg('rules.priorityHighestFirst'),0,999);
    if(r.action==='rotate')param('cooldown',msg('rules.cooldownHours'),0,4320);
    box.append(grid,E('small',msg('rules.use01ForRatiosRankingSkips')));
    if(r.action==='rotate')box.append(E('small',msg('rules.filterAndRankBeforeRemovingProtectedItems')));
  }
  box.append(drawCondition(r.when,r,0));
  const controls=line(button(msg('rules.simulateRule'),()=>simulate([i])),button(msg('quality.moveUp'),()=>move(r,-1)),button(msg('quality.moveDown'),()=>move(r,1)),
    button(msg('rules.duplicate'),()=>{
      if(rules.length>=48)return;
      const clone=structuredClone(r);updateRule(clone).mode='preview';clone.id=crypto.randomUUID();clone.enabled=true;
      rules.splice(i+1,0,clone);editing.add(clone);redraw();
    }),button(msg('rules.deleteRule'),()=>{rules.splice(i,1);redraw();}));
  if(o?.trigger==='manual'&&modeOf(r)==='auto')controls.append(button(msg('rules.runManually'),async()=>{
    if(dirty||selected!==book.active)return message(msg('rules.saveAndActivateThisRuleSetFirst'),true);
    if(!confirm(msg('rules.runAtTheNextSafeRoundBoundary')))return;
    try{await api({action:'execute',revision:book.revision,id:r.id,pool:$('pool').value,confirmAuto:true});message(msg('rules.queuedValidForOneHour'));}
    catch(e){message(e.message,true);}
  }));
  box.append(controls);
}
const modeOf=r=>schema.actions[r.action]&&r.enabled?r.run?.mode??'auto':'off';
function drawRules(){
  const root=$('rules'),rules=plan().rules;
  root.replaceChildren();
  const term=$('find').value.trim().toLowerCase();
  rules.forEach((r,i)=>{
    if($('filter').value&&$('filter').value!==modeOf(r)||!(r.name+describe(r)).toLowerCase().includes(term))return;
    const box=E('details',null,'rule'),summary=E('summary'),check=E('input'),state=E('span',ruleModes[modeOf(r)]);
    check.type='checkbox';check.checked=picked.has(r);check.setAttribute('aria-label',msg('rules.select')+r.name);
    check.onchange=()=>check.checked?picked.add(r):picked.delete(r);
    state.dataset.mode=modeOf(r);
    const name=E('b',r.name),desc=E('small',describe(r));
    summary.append(check,state,name,desc);box.append(summary);
    box.open=editing.has(r);
    const show=()=>{if(box.open){editing.add(r);if(box.childElementCount===1)drawEditor(box,r,i);}else editing.delete(r);};
    box.ontoggle=show;show();
    box.addEventListener('input',()=>{name.textContent=r.name;desc.textContent=describe(r);});
    box.addEventListener('change',()=>{desc.textContent=describe(r);});
    root.append(box);
  });
  $('count').textContent=root.childElementCount+' / '+rules.length+msg('workspace.paths808');
  const current=$('plans').querySelector('[aria-pressed=true] small');
  if(current)current.textContent=(baseline.active===selected?msg('rules.active2958'):book.active===selected?msg('rules.switchPending'):'')+(plan().enabled?rules.length+msg('rules.customRules'):msg('rules.disabled'));
  if(!root.childElementCount)root.append(E('p',rules.length?msg('rules.noMatchingRules'):msg('rules.systemRulesManageThePoolsAddA'),'empty'));
  $('add').disabled=$('example').disabled=$('templates').disabled=rules.length>=48;
}
function appendRule(r){
  if(!r)return;
  $('find').value=$('filter').value='';
  plan().rules.push(r);editing.add(r);redraw();
  $('rules').lastElementChild.scrollIntoView({block:'nearest'});
}
function render(){
  $('plans').replaceChildren();
  for(const p of book.plans){
    const b=button(planName(p),()=>{selected=p.id;render();});
    b.append(E('small',(baseline.active===p.id?msg('rules.active2958'):book.active===p.id?msg('rules.switchPending'):'')+(p.enabled?p.rules.length+msg('rules.customRules'):msg('rules.disabled'))));
    b.setAttribute('aria-pressed',String(p.id===selected));$('plans').append(b);
  }
  $('remove').disabled=selected===book.active;
  $('copy').disabled=$('new').disabled=book.plans.length>=12;
  $('name').value=planName(plan());$('enabled').checked=plan().enabled;
  $('compare').replaceChildren(new Option(msg('rules.noComparison'),''),...book.plans.filter(p=>p.id!==selected).map(p=>new Option(planName(p),p.id)));
  $('find').value=$('filter').value='';
  $('raw').open=false;
  drawPools();drawParameters();drawScores();drawRules();summary();invalidate();
}
function create(copy){
  const p=structuredClone(copy?plan():schema.template);
  p.id=crypto.randomUUID();p.name=copy?p.name.slice(0,44)+msg('publish.copy'):msg('rules.newRuleSet');
  book.plans.push(p);selected=p.id;changed();render();$('name').select();
}
function load(data){
  if(data.basic)$('basic').textContent=msg('rules.singleHopRotation')+(data.basic.enabled?msg('rules.on'):msg('presentation.paused'))+msg('rules.intervalAndDefaultConnectionWindow')+(data.basic.period??msg('rules.unspecified'))+msg('rules.manageBaseIntervalsAndCapacityInMonitor');
  book=data.book;schema=localizeSchema(data.schema);baseline=structuredClone(book);selected=book.active;dirty=false;
  $('active').textContent=msg('rules.active')+planName(plan())+' · v'+book.revision;
  $('layout').hidden=false;$('system').replaceChildren();
  for(const [name,info] of schema.system)$('system').append(E('dt',name),E('dd',info));
  $('history').replaceChildren();
  if(!data.history.length)$('history').append(E('small',msg('rules.rollbackBecomesAvailableAfterTheFirstSave')));
  for(const h of data.history){
    const b=button(msg('rules.rollBackToV')+h.revision+' · '+h.name,()=>save('rollback',h.revision));
    b.append(E('small',date(h.at)));$('history').append(b);
  }
  render();
}
async function save(action,to){
  if(busy)return;
  const draft=structuredClone(book);
  if(action==='apply')draft.active=selected;
  const p=draft.plans.find(p=>p.id===draft.active);
  const auto=action!=='reset'&&p.enabled&&(Object.keys(pools).some(k=>p[k].mode==='auto')||p.rules.some(r=>r.enabled&&r.run?.mode==='auto'));
  if(action==='rollback'&&!confirm(msg('rules.rollBackToV')+to+msg('rules.thisVersionMayEnableAutomaticRotationOr')))return;
  if(action==='reset'&&!confirm(msg('rules.restoreDefaultsAndReplaceAllRuleSets')))return;
  if(action!=='rollback'&&auto&&!confirm(msg('rules.enableAutomaticRulesRotationMayChangeMembership')))return;
  if(['save','apply'].includes(action)&&JSON.stringify(p)!==JSON.stringify(baseline.plans.find(v=>v.id===baseline.active))&&
    (p.risk!==schema.template.risk||p.rules.some(r=>r.enabled&&['preferExport','blockExport'].includes(r.action)))&&
    !confirm(msg('rules.scoringAndFilteringAffectFutureExportsAnd')))return;
  busy=true;$('layout').inert=true;
  try{
    load(await api({action:action==='apply'?'save':action,to,revision:book.revision,book:draft,confirmAuto:auto||action==='rollback'||action==='reset'}));
    message(msg('rules.savedCollectorsWillLoadTheRulesNext'));await historyList();
  }catch(e){message(e.message,true);}finally{busy=false;$('layout').inert=false;}
}
async function historyList(){
  const pool=$('pool').value;
  $('review').replaceChildren(new Option(msg('rules.currentMembers'),''));$('simulate').textContent=msg('rules.simulateCurrentSet');invalidate();
  const records=await api(null,'?history='+pool);
  if(pool!==$('pool').value)return;
  for(const r of records)$('review').add(new Option(date(r.at)+' · v'+r.revision+' · '+modes[r.mode]+msg('rules.replaced')+r.applied,r.at));
}
function show(review,replay){
  const summary=$('summary');
  if(!review){summary.textContent=msg('rules.thisPoolHasNoCollectionRoundsYet');return;}
  const selected=new Set(review.selected);
  const ranked=review.settings?.percent!=null;
  const quota=r=>msg('rules.reviewQuota',{capacity:r.capacity,percent:r.settings.percent,slots:r.count});
  summary.textContent=(replay?msg('rules.replay'):msg('rules.simulation'))+date(review.at)+' · '+planName({id:review.planId??(!replay?plan().id:null),name:review.plan})+' · '+msg('rules.reviewCount',{total:review.checks.length,removed:selected.size})+(review.jobs?msg('rules.estimateSimultaneousTriggersForSelectedIndependentRules'):ranked?quota(review):msg('rules.legacyThresholdReview'))+msg('punctuation.stop')+
    (reportLabel(review.error??review.hold??review.note)??'')+
    (ranked?msg('rules.validFailuresCountAsZeroLowestQuality'):'')+
    (replay?msg('rules.originalMetricsDecisionsAndOutcomesAreShown'):msg('rules.replacementsMustPassAFreshCheckAt'))+
    (replay&&!review.comparable?msg('rules.historicalMetricsOrWindowsDifferDownloadQuality'):'')+
    (!replay&&review.next?msg('rules.nextQualityReview')+(review.due?msg('presentation.due'):date(review.next)):'');
  if(review.partial)summary.append(msg('rules.historicalAggregatesCannotReproduceSeparateWindowsAll'));
  function detail(label,text){
    const box=E('details');box.append(E('summary',label),E('p',text));$('normal').append(box);
  }
  if(review.quality){
    const q=review.quality;
    detail(msg('rules.independentDownloadQualityRotation')+modes[q.mode]+msg('rules.proposedRemovals')+q.selected.length+msg('workspace.paths808'),
      quota(q)+msg('punctuation.stop')+(reportLabel(q.error??q.hold)??(q.selected.map(k=>{
        const n=q.checks.find(x=>x.key===k);
        return n.name+msg('punctuation.open')+decimal(n.score)+msg('rules.pts')+n.replacement;
      }).join(msg('punctuation.comma'))||msg('rules.noSuggestions'))));
  }
  if(review.matches?.length)detail(msg('rules.matchesAndExecutionTimes'),review.matches.map(x=>x.name+' '+x.count+msg('workspace.paths808')).join(' · ')+
    review.schedule.map(x=>'　'+x.name+msg('rules.lastEvaluation')+(x.evaluated?date(x.evaluated):msg('rules.noEvaluationYet'))+(x.next?msg('rules.next')+date(x.next):'')).join(''));
  if(review.comparison){
    const c=review.comparison;
    const describe=x=>x.checks.filter(n=>x.selected.includes(n.key)).map(n=>n.name+' → '+(n.replacement??msg('publish.reviewPending'))).join(msg('punctuation.comma'))||msg('workspace.none');
    const effects=x=>x.checks.filter(n=>n.ruleFlags.blockExport||n.ruleFlags.blockSelect).length;
    detail(msg('rules.compare2917')+c.plan+msg('rules.proposedRemovals')+c.selected.length+msg('workspace.paths808'),review.plan+'　'+describe(review)+msg('rules.excludedFromExportOrSelection')+effects(review)+msg('workspace.paths')+
      c.plan+'　'+describe(c)+msg('rules.excludedFromExportOrSelection')+effects(c)+msg('workspace.paths'));
  }
  if(review.normal){
    const box=E('details'),r=review.normal;
    box.append(E('summary',pools[review.pool]+msg('rules.routineRotationEstimate')+r.percent+(r.groups?msg('rules.independentTimersPerExitGroup'):msg('rules.perInterval2912')+r.quota+msg('workspace.paths808'))+' · '+(r.enabled?msg('rules.keepOriginalInterval'):msg('presentation.paused'))),
      E('p',msg('rules.estimatedFromCurrentEvidenceActualRoundsRecheck')+(r.out.join(msg('punctuation.list'))||msg('workspace.none'))+msg('rules.incoming')+(r.into.join(msg('punctuation.list'))||msg('workspace.none'))+msg('punctuation.stop')+(r.early?msg('rules.earlyRemovals')+(r.early.join(msg('punctuation.list'))||msg('workspace.none'))+msg('punctuation.stop'):'')));
    for(const g of r.groups??[])box.append(E('p',g.name+msg('rules.capacity')+g.capacity+msg('rules.perInterval')+g.quota+msg('workspace.pathsRemaining')+g.remaining+msg('workspace.paths808')));
    $('normal').append(box);
  }
  const body=$('decisions').tBodies[0];body.replaceChildren();
  for(const n of review.checks.sort((a,b)=>Number(selected.has(b.key))-Number(selected.has(a.key))||(a.bottomRank??Infinity)-(b.bottomRank??Infinity))){
    const tr=E('tr'),name=E('td',n.name);
    if(n.ruleTags.length)name.append(E('small',n.ruleTags.join(' · ')));
    const pair=(a,b)=>{const cell=E('td',a);cell.append(E('small',b));return cell;};
    const reason=E('td');
    if(selected.has(n.key)){tr.className='chosen';reason.append(E('strong',msg('rules.suggestedRemoval')+(schema.triggers[n.trigger]??reportLabel(n.trigger))));}
    else reason.append(E('span',[schema.triggers[n.trigger]??reportLabel(n.trigger),reportLabel(n.reason)].filter(Boolean).join(' · ')));
    if(n.outcome)reason.append(E('strong',' '+n.outcome));
    if(n.replacement)reason.append(E('small',msg('rules.candidate')+n.replacement));
    if(n.controls)reason.append(E('small',msg('rules.sameEntryIssues')+n.controls.frontBad+'/'+n.controls.front+msg('rules.sameExitIssues')+n.controls.backBad+'/'+n.controls.back));
    if(n.ruleHits.length)reason.append(E('small',n.ruleHits.join(msg('punctuation.comma'))));
    if(n.successes!=null)reason.append(E('small',msg('ordinary_editor.effectiveAverage')+decimal(n.effectiveAvg)+msg('ordinary_editor.averageOnSuccess')+decimal(n.successAvg)+msg('ordinary_editor.successRate')+percent(n.successRate)+msg('rules.failures2901')+n.validFailures+msg('quality.invalid2757')+n.invalid+msg('quality.inherited2756')+n.inherited));
    if(!ranked&&n.score!=null)reason.append(E('small',msg('rules.legacyQualityPriority')+decimal(n.score)));
    if(replay)reason.append(E('small',msg('rules.draftRisk')+decimal(n.draft.riskScore)+(n.draft.score==null?'':msg('rules.downloadQuality')+decimal(n.draft.score))+' · '+(n.draft.ruleHits.join(msg('punctuation.comma'))||msg('rules.noMatches'))));
    if(n.ruleScores)reason.append(E('small',Object.entries(n.ruleScores).map(([k,v])=>(fields()[k]??k)+' '+decimal(v)).join(' · ')));
    const traces=n.draft?.trace??n.trace;
    if(traces?.length){
      const box=E('details');box.append(E('summary',msg('rules.evidenceByItem')),E('small',msg('rules.memberId')+n.key));
      for(const t of traces)box.append(E('p',t.name+' · '+(reportLabel(t.reason)??(t.missingSort?msg('rules.missingSortValue'):t.selected?msg('export.selected2081'):t.hit?msg('rules.matched'):msg('app.noMatch')))+
        (t.rank?msg('rules.rank')+t.rank+msg('rules.places'):'')+'　'+Object.entries(t.fields).map(([k,v])=>(fields()[k]??k)+' '+(v??msg('rules.missing'))).join(msg('punctuation.comma'))));
      reason.append(box);
    }else name.append(E('small',msg('rules.id')+n.key));
    tr.append(name,pair(n.tests,n.validFailures==null?'—':n.validFailures),pair(decimal(n.mean),decimal(n.p20)),
      pair(percent(n.cv),percent(n.downsideCV)),pair(ranked?decimal(n.score):'—',n.bottomRank?msg('rules.fromBottom')+n.bottomRank:'—'),pair(decimal(n.riskScore),n.baseRisk!==n.riskScore?msg('rules.original')+decimal(n.baseRisk):''),reason);
    body.append(tr);
  }
  $('decisions').hidden=!review.checks.length;
}
async function simulate(indices){
  invalidate();const token=generation,at=Number($('review').value)||null;
  $('summary').textContent=msg('rules.loadingLocalRecords');$('simulate').disabled=true;
  try{
    const result=await api({action:'simulate',indices,compare:$('compare').value||undefined,pool:$('pool').value,at,book:{...book,active:selected}});
    if(token===generation){show(result,!!at);$('results').scrollIntoView({block:'start'});}
  }catch(e){if(token===generation)$('summary').textContent=e.message;}
  finally{$('simulate').disabled=false;}
}
$('name').oninput=e=>{plan().name=e.target.value;changed();};
$('enabled').onchange=e=>{plan().enabled=e.target.checked;changed();summary();};
$('copy').onclick=()=>create(true);$('new').onclick=()=>create(false);
$('remove').onclick=()=>{book.plans=book.plans.filter(p=>p.id!==selected);selected=book.active;changed();render();};
$('addParam').onclick=()=>{
  const params=plan().parameters;
  let i=1;while(params.some(p=>p.name==='p_'+i))i++;
  params.push({name:'p_'+i,value:5});drawParameters();redraw();
};
$('add').onclick=()=>appendRule(makeRule());
$('addScore').onclick=()=>{addScore();drawRules();};
$('find').oninput=$('filter').onchange=drawRules;
const templateTitles={
  removePersistentFailures:msg('rules.removePersistentFailures'),
  routineRemoval:msg('rules.routineRemoval'),
  removeByDownloadQuality:msg('rules.removeByDownloadQuality'),
  excellentNodes:msg('rules.excellentNodes'),
  protectExcellentNodes:msg('rules.protectExcellentNodes'),
  announcedIpLimit:msg('rules.announcedIpLimit'),
  highVariationNodes:msg('rules.highVariationNodes'),
  removeLowQuality:msg('rules.removeLowQuality'),
  preferAdmissionsFromSpecificRegions:msg('rules.preferAdmissionsFromSpecificRegions'),
  selectByCompositeScore:msg('rules.selectByCompositeScore'),
  announcedIpFlag:msg('rules.announcedIpFlag'),
  manualTag:msg('rules.manualTag'),
  temporaryProtection:msg('rules.temporaryProtection'),
};
for(const id of Object.keys(templates))$('templates').add(new Option(templateTitles[id],id));
$('templates').onchange=e=>{const name=e.target.value;e.target.value='';if(name)appendRule(templates[name]());};
$('example').onclick=()=>{
  const r=makeRule(msg('rules.persistentLowSpeed'),'tag',[['tests','ge',8],['span','ge',4],['mean','lt',5]],{},ruleTags.lowSpeedWatch);
  if(confirm(msg('rules.showTheLowSpeedWatchTagAutomatically')))r.run.mode='auto';
  appendRule(r);
};
$('subset').onclick=()=>{
  const ids=plan().rules.flatMap((r,i)=>picked.has(r)?[i]:[]);
  if(!ids.length)return message(msg('rules.selectRulesInTheListFirst'),true);
  simulate(ids);
};
$('compare').onchange=invalidate;
const asJson=()=>JSON.stringify({version:schema.version,book},null,2);
$('toJson').onclick=()=>$('json').value=asJson();
$('raw').ontoggle=()=>{if($('raw').open)$('toJson').click();};
$('fromJson').onclick=async()=>{
  try{
    const raw=JSON.parse($('json').value);
    if(raw.version!=null&&![1,2,3].includes(raw.version))throw Error(msg('rules.unsupportedVersion'));
    const draft=raw.book??raw;draft.revision=book.revision;
    const token=generation;
    const data=await api({action:'validate',book:draft});
    if(token!==generation||!confirm(msg('rules.replaceAllUnsavedDraftsSimulateBeforeSaving')))return;
    book=data.book;selected=book.active;changed();render();
  }catch(e){message(msg('rules.loadFailed')+e.message,true);}
};
$('upload').onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  if(f.size>1000000)return message(msg('rules.fileTooLarge'),true);
  $('json').value=await f.text();e.target.value='';$('fromJson').click();
};
$('download').onclick=()=>{
  const a=E('a');a.href=URL.createObjectURL(new Blob([asJson()],{type:'application/json'}));
  a.download='monitor-rules-v'+book.revision+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
$('pool').onchange=()=>historyList().catch(e=>message(e.message,true));
$('review').onchange=()=>{invalidate();$('simulate').textContent=$('review').value?msg('rules.replayAndCompare'):msg('rules.simulateCurrentSet');};
$('simulate').onclick=()=>simulate();
for(const id of ['apply','save','reset'])$(id).onclick=()=>save(id);
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
async function start(){
  try{load(await api());message(msg('rules.rulesAreStoredLocallyExistingRotationIntervals'));await historyList();}
  catch(e){message(e.message,true);}
}
$('cancel').onclick=()=>{if(!dirty||confirm(msg('rules.discardAllUnsavedChanges')))start();};
if(location.search==='?pool=chain'){$('pool').value='chain';$('back').href='/chain';}
start();
