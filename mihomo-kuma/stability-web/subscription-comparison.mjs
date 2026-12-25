import {msg,locale} from './i18n.mjs';
import {compareSubscriptions,subscriptionTrend,regionLabel,needsSpeed} from './presentation.mjs';

import {filterEditor,savedFilter,storeFilter} from './filter-editor.mjs';
import {legacyFilter,label} from './node-filter.mjs';

function criteriaEditor({$},apply){
 const form=$('excellence-rules'),button=$('edit-excellence');
 let current=savedFilter('excellent');
 const display=rules=>{
  const parts=rules.conditions.map(label);
  if(needsSpeed(rules))parts.push(msg('subscription_comparison.speedWindow')+rules.days+msg('app.days'));
  $('criteria-active').textContent=parts.join(' · ');
  return {rules,days:rules.days};
 };
 const editor=filterEditor($('criteria-fields'),{scope:'excellent',value:current,daysControl:$('criteria-days'),
  supports:key=>!['source','region','protocol','tags','online','verified','residential','ipRisk'].includes(key),
  onChange:f=>{
   $('criteria-error').textContent=f.conditions.length?'':msg('subscription_comparison.addAtLeastOneCondition');
   if(f.conditions.length)apply(display(f));
  }});
 function toggle(open){
  editor.replace(current);form.hidden=!open;
  button.setAttribute('aria-expanded',String(open));
  $('criteria-error').textContent='';
  if(!open){button.focus({preventScroll:true});apply(display(current));}
 }
 function commit(next){
  if(!next.conditions.length){$('criteria-error').textContent=msg('subscription_comparison.addAtLeastOneCondition');return;}
  current=next;
  $('criteria-status').textContent=storeFilter('excellent',current)?'':msg('subscription_comparison.storageBlockedCriteriaApplyToThisSession');
  toggle(false);
 }
 button.onclick=()=>toggle(form.hidden);
 $('criteria-cancel').onclick=()=>toggle(false);
 $('criteria-default').onclick=()=>commit(legacyFilter({failureRate:1}));
 form.onsubmit=event=>{event.preventDefault();commit(editor.get());};
 return display(current);
}

const colors=['#126db6','#008575','#9753bb','#c06314','#bf3e64','#576599'];
const grades=[msg('subscription_comparison.excellent3199'),msg('subscription_comparison.good'),msg('subscription_comparison.fair'),msg('subscription_comparison.poor')];
const gradeColors=['#008575','#549fd6','#d69a38','#bd4b51'];
const percent=x=>x==null?'—':(100*x).toFixed(2)+'%';
const metrics={
 reliable:{format:v=>v+msg('app.nodes1395'),hint:msg('subscription_comparison.comparesExcellentNodeCountsPoolQuotasAnd')},
 failureRate:{format:percent,hint:msg('subscription_comparison.failuresDividedByValidSamplesLowerIs')},
 latency:{format:v=>Number(v.toFixed(1))+' ms',hint:msg('subscription_comparison.medianOfEachNodeSP95Latency')},
 risk:{format:v=>v.toFixed(2),hint:msg('subscription_comparison.equalWeightAverageOfNodeRiskScores')}
};
function dot(E,color){
 const d=E('i');d.style.backgroundColor=color;return d;
}

function contribution(root,groups,E){
 const total=groups.reduce((sum,g)=>sum+g.grades[0],0);
 const ring=E('div'),legend=E('div'),stops=[];
 ring.className='supply-ring';
 ring.append(E('strong',groups.some(g=>g.reliable!=null)?total:'—'),E('span',msg('rules.excellentNodes')));
 let offset=0;
 for(const g of groups){
  const share=total?g.grades[0]/total*100:0;
  if(share)stops.push(g.color+' '+offset+'% '+(offset+share)+'%');
  offset+=share;
  const item=E('div');
  item.append(dot(E,g.color),E('span',g.name),E('b',g.reliable??'—'),E('small',total&&g.reliable!=null?share.toFixed(1)+'%':'—'));
  legend.append(item);
 }
 if(total)ring.style.backgroundImage='conic-gradient('+stops.join(',')+')';
 root.replaceChildren(ring,legend);
}

function performance(root,groups,key,E){
 const metric=metrics[key],max=Math.max(...groups.map(g=>g[key]??0));
 root.replaceChildren();
 for(const g of groups){
  const row=E('div'),track=E('div'),bar=E('div'),value=g[key];
  track.className='comparison-track';
  bar.style.backgroundColor=g.color;
  bar.style.width=(max?100*value/max:0)+'%';
  track.append(bar);
  const label=value!=null?metric.format(value):!g.active?msg('export.outsidePool'):!g.participants?msg('subscription_comparison.noComparableNodes'):key==='reliable'?msg('subscription_comparison.insufficientData'):msg('subscription_comparison.noSuccessfulChecks');
  row.append(E('span',g.name),track,E('strong',label));
  const extra=key==='latency'?' · '+g.latencyNodes+msg('subscription_comparison.withSuccesses'):'';
  row.append(E('small',msg('subscription_comparison.participating3205')+g.participants+(g.missing?msg('subscription_comparison.missingData')+g.missing:'')+msg('subscription_comparison.ranked')+g.ranked+msg('subscription_comparison.active')+g.active+msg('subscription_comparison.total')+g.count+extra));
  row.title=msg('subscription_comparison.validChecks')+g.samples.toLocaleString(locale)+msg('workspace.attempts');
  root.append(row);
 }
 root.append(E('small',metric.hint));
}

function distribution(root,groups,geo,E,rules){
 const only=rules.conditions?.length===1&&rules.conditions[0];
 const simple=only?.key==='failureRate'&&!only.exclude&&only.min==null&&only.max<5;
 const totals=new Map();
 for(const g of groups)for(const [code,n] of Object.entries(g.regions))totals.set(code,(totals.get(code)??0)+n);
 const regions=[...totals.keys()].sort((a,b)=>totals.get(b)-totals.get(a));
 const labels=geo?regions.map(regionLabel):simple?grades:[msg('subscription_comparison.excellent3199'),msg('subscription_comparison.belowTarget'),msg('subscription_comparison.insufficientData')];
 const palette=geo?regions.map((_,i)=>i<colors.length?colors[i]:'hsl('+i*137.5+' 51% 43%)'):simple?gradeColors:['#008575','#d69a38','#9aa8bb'];
 const max=Math.max(...groups.map(g=>geo?g.reliable:g.participants));
 root.replaceChildren();
 if(!max){root.textContent=geo?msg('subscription_comparison.noExcellentNodesToDisplay'):msg('subscription_comparison.noComparableNodesInThisSelection');return;}
 if(!geo){
  const legend=E('div');legend.className='value-legend';
  labels.forEach((l,i)=>legend.append(dot(E,palette[i]),E('span',l)));
  root.append(legend);
 }
 for(const g of groups){
  const track=E('div'),row=E('div'),summary=[];
  track.className='comparison-track stack';
  const counts=simple?g.grades:[g.grades[0],g.participants-g.grades[0]-g.missing,g.missing];
  labels.forEach((label,i)=>{
   const count=geo?g.regions[regions[i]]:counts[i];
   if(!count)return;
   const part=E('div');part.style.backgroundColor=palette[i];part.style.width=count/max*100+'%';
   part.title=label+' '+count+msg('app.nodes1395');track.append(part);
   summary.push(label+' '+count);
  });
  row.append(E('span',g.name),track,E('small',!g.participants?msg('subscription_comparison.noComparableNodes'):summary.join(' · ')||(g.missing?msg('subscription_comparison.insufficientData'):msg('subscription_comparison.noExcellentNodesYet'))));
  root.append(row);
 }
 root.append(E('small',geo?msg('subscription_comparison.groupedByEffectiveSingleHopRegion'):simple?msg('subscription_comparison.failureRateCeilings')+only.max+msg('subscription_comparison.5And10Above10IsPoor'):msg('subscription_comparison.excellentNodesMeetAllConditionsNodesMissing')));
}

const dayText=at=>{const d=new Date(at);return (d.getMonth()+1)+'/'+d.getDate();};
function lineChart(root,series,labels,ratio,E){
 const svg=(tag,attrs)=>{
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [name,value] of Object.entries(attrs))node.setAttribute(name,value);
  return node;
 };
 const max=ratio?100:Math.max(2,Math.ceil(Math.max(...series.flatMap(s=>s.values))/2)*2);
 const graph=svg('svg',{viewBox:'0 0 464 162',role:'img','aria-label':ratio?msg('subscription_comparison.excellenceRetentionOnDays13And'):msg('subscription_comparison.excellentNodesPerDay')});
 const x=i=>42+(ratio?[0,1/3,1][i]:i/(labels.length-1))*398,y=v=>126-112*v/max;
 function textAt(x,y,text,anchor='middle'){
  const t=svg('text',{x,y,'text-anchor':anchor,fill:'#616b79','font-size':12});t.textContent=text;graph.append(t);
 }
 for(const value of [0,max/2,max]){
  graph.append(svg('line',{x1:42,x2:440,y1:y(value),y2:y(value),stroke:'#dce2e9'}));
  textAt(36,y(value)+4,value+(ratio?'%':''),'end');
 }
 labels.forEach((l,i)=>{if(ratio||i%3===0&&i!==12||i===labels.length-1)textAt(x(i),149,l);});
 let hasData=false;
 const legend=E('div');legend.className='value-legend';
 for(const {name,color,values,tips} of series){
  const line=svg('path',{fill:'none',stroke:color,'stroke-width':2.2});
  graph.append(line);
  let path='',move=true;
  values.forEach((v,i)=>{
   if(v==null){move=true;return;}
   hasData=true;
   path+=(move?'M':'L')+x(i)+' '+y(v)+' ';move=false;
   const point=svg('circle',{cx:x(i),cy:y(v),r:3.7,fill:color,stroke:'white'});
   const title=svg('title',{});title.textContent=name+' · '+labels[i]+' · '+tips[i];
   point.append(title);graph.append(point);
  });
  line.setAttribute('d',path);
  legend.append(dot(E,color),E('span',name));
 }
 const data=E('details'),list=E('div');
 data.append(E('summary',msg('subscription_comparison.viewDataPoints')),list);
 labels.forEach((l,i)=>list.append(E('p',l+'　'+series.map(s=>s.name+' '+s.tips[i]).join('　'))));
 root.replaceChildren(legend,...(hasData?[graph,data]:[E('p',msg('subscription_comparison.insufficientHistoricalSamples'))]));
}

function historicalCharts(root,groups,history,criteria,E,prices,savePrice){
 const series=groups.map(g=>({...g,...subscriptionTrend(history.sources[g.id]??[],history.dates.length,criteria.rules,criteria.days)}));
 const chartBox=E('div');chartBox.className='value-lines';
 const daily=E('section'),retained=E('section'),dailyPlot=E('div'),retentionPlot=E('div');
 daily.append(E('h3',msg('subscription_comparison.dailyExcellentNodes')),dailyPlot);
 retained.append(E('h3',msg('subscription_comparison.shareStillExcellentAfterFirstQualifying')),retentionPlot);
 chartBox.append(daily,retained);
 lineChart(dailyPlot,series.map(s=>({...s,values:s.daily.map(d=>d.tested?d.count:null),
  tips:s.daily.map(d=>d.tested?d.count+msg('subscription_comparison.excellent')+d.tested+msg('subscription_comparison.sufficientlyObserved'):msg('subscription_comparison.insufficientObservation'))})),history.dates.map(dayText),false,E);
 lineChart(retentionPlot,series.map(s=>({...s,values:s.retention.map(p=>p.known?100*p.kept/p.known:null),
  tips:s.retention.map(p=>(p.known?(100*p.kept/p.known).toFixed(1)+'%（'+p.kept+'/'+p.known+msg('punctuation.close'):'—')+msg('subscription_comparison.due')+p.due+msg('subscription_comparison.missing')+(p.due-p.known))})),[msg('subscription_comparison.1Day'),msg('subscription_comparison.3Days'),msg('workspace.7Days')],true,E);
 const wrap=E('div'),table=E('table'),head=E('tr'),body=E('tbody');
 wrap.className='value-table';wrap.append(table);table.createTHead().append(head);table.append(body);
 for(const label of [msg('node_filter.source'),msg('subscription_comparison.everExcellentSufficientlyObserved'),msg('subscription_comparison.newNodeDiscoveryRate'),msg('subscription_comparison.7DayRetention'),msg('subscription_comparison.consistentlyExcellent'),msg('subscription_comparison.monthlyFeeCny3172'),msg('subscription_comparison.monthlyCostPerConsistentNode')])head.append(E('th',label));
 const share=(a,b)=>b?(100*a/b).toFixed(1)+'%（'+a+'/'+b+msg('punctuation.close'):'—';
 for(const g of series){
  const row=E('tr'),fee=E('input'),cost=E('td'),field=E('td'),p=g.retention[2];
  fee.type='number';fee.min='0';fee.step='0.01';fee.placeholder=msg('subscription_comparison.optional');
  fee.setAttribute('aria-label',g.name+msg('subscription_comparison.monthlyFeeCny'));
  fee.value=prices[g.id]??'';
  const update=()=>{cost.textContent=g.stable&&fee.value!==''&&fee.validity.valid?'¥'+(fee.valueAsNumber/g.stable).toFixed(2):'—';};
  fee.oninput=()=>{update();if(fee.validity.valid)savePrice(g.id,fee.value);};
  update();field.append(fee);
  row.append(E('td',g.name),E('td',g.tested?g.discovered+' / '+g.tested:'—'),E('td',share(g.newExcellent,g.newTested)),E('td',share(p.kept,p.known)),E('td',g.weekTested?g.stable:'—'),field,cost);
  body.append(row);
 }
 root.replaceChildren(chartBox,wrap);
}

export function createComparison({$,E,state,json,date,readPreferences}){
 const panel=$('subscription-comparison'),period=$('comparison-window'),cohort=$('comparison-cohort');
 const history=$('subscription-trends'),content=$('trend-content');
 let speedReport,speedRequest,speedFailed=false;
 let criteria=criteriaEditor({$,E,readPreferences},next=>{
  criteria=next;
  speedRequest?.abort();speedRequest=null;speedFailed=false;
  void loadSpeed();
  render();
 });
 const priceKey='network-monitor-monthly-prices',prices=readPreferences(priceKey);
 let current,request,failed=false,archive,pending,archiveError=false,signature,checkedAt=0;
 const relevant=()=>state.view==='subscriptions'&&state.subscriptions?.sources.some(s=>s.enabled&&s.kind==='front')&&panel.open;
 function savePrice(id,value){
  if(value==='')delete prices[id];else prices[id]=Number(value);
  try{localStorage.setItem(priceKey,JSON.stringify(prices));}
  catch{$('price-note').textContent=msg('subscription_comparison.browserStorageBlockedInputsApplyToThis');}
 }
 function stop(){
  request?.abort();request=null;
  pending?.abort();pending=null;
  speedRequest?.abort();speedRequest=null;
 }
 async function loadSpeed(force=false){
  if(!relevant()||!needsSpeed(criteria.rules))return;
  const days=criteria.days;
  if(!force&&(speedRequest||speedReport?.days===days&&Date.now()-speedReport.at<60000))return;
  speedRequest?.abort();
  const controller=speedRequest=new AbortController();
  speedFailed=false;render();
  try{
   const data=await json('/api/quality?days='+days,undefined,controller.signal);
   if(controller.signal.aborted)return;
   const index=new Map(data.nodes.filter(n=>n.kind==='ordinary'&&!n.archived).map(n=>[n.id+'@'+n.configVersion,n]));
   if(speedReport&&speedReport.revision!==data.revision){archive=null;checkedAt=0;if(history.open)void loadHistory(true);}
   speedReport={days,index,at:Date.now(),revision:data.revision,zero:data.config?.zeroFailures};
  }catch{if(!controller.signal.aborted){speedReport=null;speedFailed=true;}}
  finally{if(speedRequest===controller){speedRequest=null;render();}}
 }
 async function loadHistory(force=false){
  if(!relevant()||!history.open||pending)return;
  if(!force&&Date.now()-checkedAt<60000&&archive?.end===new Date().setHours(0,0,0,0))return;
  const controller=pending=new AbortController();
  archiveError=false;render();
  try{
   const data=await json('/api/subscription-history',undefined,controller.signal);
   if(controller.signal.aborted)return;
   archive=data;checkedAt=Date.now();
  }catch{if(!controller.signal.aborted)archiveError=true;}
  finally{if(controller===pending){pending=null;render();}}
 }
 async function load(force=false){
  if(!relevant())return;
  void loadSpeed(force);
  if(!archiveError||force)void loadHistory(force);
  if(!force&&(request||current?.window===period.value&&Date.now()-current.now<60000))return;
  request?.abort();
  const controller=request=new AbortController();
  failed=false;render();
  try{
   const result=await json('/api/analysis?'+new URLSearchParams({window:period.value,view:'table'}),undefined,controller.signal);
   if(!controller.signal.aborted)current=result;
  }catch{if(!controller.signal.aborted)failed=true;}
  finally{if(request===controller){request=null;render();}}
 }
 const failureBands=['0%', '0–1%', '1–5%', '5–10%', '>10%'];
 let selectedBand=null;
 function drawDistribution(groups){
  const root=$('comparison-distribution'),sampled=groups.filter(g=>g.participants);
  if(!sampled.length){root.textContent=msg('subscription_comparison.noComparableNodesInScope');return;}
  // Keep the buttons mounted across refreshes so keyboard focus stays in place.
  let plot=root.querySelector('.failure-plot');
  if(!plot){
   plot=E('div');
   plot.className='failure-plot';
   for(const mark of [100,50,0])plot.append(E('small',mark+'%'));
   failureBands.forEach((band,i)=>{
    const bin=E('button');
    bin.type='button';
    bin.onclick=()=>{selectedBand=selectedBand===i?null:i;render();};
    plot.append(bin);
   });
   root.replaceChildren(plot,E('small'));
  }
  const bins=plot.querySelectorAll('button');
  failureBands.forEach((band,i)=>{
   const bin=bins[i],values=[];
   bin.replaceChildren();
   for(const g of sampled){
    const count=g.histogram[i],share=count/g.participants*100;
    const bar=E('i');
    bar.style.height=share+'%';
    bar.style.backgroundColor=g.color;
    bin.append(bar);
    values.push(g.name+' '+count+' / '+g.participants+msg('subscription_comparison.nodes')+share.toFixed(1)+'%）');
   }
   bin.title=msg('subscription_comparison.failureRate')+band+'\n'+values.join('\n');
   bin.setAttribute('aria-pressed',String(selectedBand===i));
   bin.setAttribute('aria-label',bin.title);
   bin.append(E('span',band));
   if(selectedBand===i)root.lastElementChild.textContent=msg('subscription_comparison.failureRate')+band+' · '+values.join(msg('punctuation.comma'));
  });
  if(selectedBand===null)root.lastElementChild.textContent=msg('subscription_comparison.theVerticalAxisShowsEachSourceS');
 }

 function render(){
  if(state.view!=='subscriptions'||!state.subscriptions)return;
  panel.hidden=false;
  const sources=state.filtered.filter(s=>!state.selected.size||state.selected.has(s.id));
  const report=current?.window===period.value?current:null;
  const withSpeed=needsSpeed(criteria.rules);
  const speeds=withSpeed&&speedReport?.days===criteria.days?speedReport.index:null;
  const groups=compareSubscriptions(sources,report,cohort.value,criteria.rules,speeds);
  const fronts=state.subscriptions.sources.filter(s=>s.kind==='front');
  for(const g of groups)g.color=colors[fronts.findIndex(s=>s.id===g.id)%colors.length];
  $('comparison-scope').textContent=(state.selected.size?msg('subscription_comparison.selectedAndVisible'):msg('subscription_comparison.selectRowsBelowToNarrowTheScope'))+' · '+groups.length+msg('subscription_comparison.singleHopSources');
  if(!panel.open)return;
  $('criteria-status').textContent=groups.reduce((a,g)=>a+(g.reliable??0),0)+msg('subscription_comparison.excellent')+groups.reduce((a,g)=>a+g.participants,0)+msg('subscription_comparison.participating');
  const note=$('comparison-note');
  const loading=failed?msg('subscription_comparison.couldNotReadMonitoringStatisticsRefreshTo'):request?msg('subscription_comparison.loadingMonitoringStatistics'):speedRequest?msg('subscription_comparison.loadingExistingSpeedTests'):speedFailed?msg('subscription_comparison.speedDataUnavailableRefreshToRetry'):'';
  $('comparison-time').textContent=groups.length?[loading,report?msg('subscription_comparison.through')+date(report.now):''].filter(Boolean).join(' · '):'';
  const charts=panel.querySelector('.comparison-charts');
  charts.hidden=history.hidden=!groups.length;
  if(!groups.length){
   note.textContent=msg('subscription_comparison.noActiveSingleHopSourcesInScope');
   return;
  }
  if(report&&(!withSpeed||speeds)){
   contribution($('comparison-supply'),groups,E);
   performance($('comparison-bars'),groups,$('comparison-metric').value,E);
   if($('comparison-split').value==='histogram')drawDistribution(groups);
   else distribution($('comparison-distribution'),groups,$('comparison-split').value==='regions',E,criteria.rules);
  }else{
   for(const id of ['comparison-supply','comparison-bars','comparison-distribution'])$(id).textContent=loading||msg('subscription_comparison.waitingForMonitoringStatistics');
  }
  const notes=[];
  if(report?.collection?.ok===false)notes.push(msg('subscription_comparison.recentCollectionErrorsMayLeaveStatisticsIncomplete'));
  if(cohort.value==='sampled')notes.push(msg('subscription_comparison.includesNodesUnderObservationShortSamplesCan'));
  else if(cohort.value!=='ranked'&&report)notes.push(report.lastRotationAt?msg('subscription_comparison.basedOn')+date(report.lastRotationAt)+msg('subscription_comparison.theLatestRoutineRotationLaterBackfillsAnd'):msg('subscription_comparison.noRoutineRotationFoundToDistinguishNew'));
  else notes.push(msg('subscription_comparison.rankedNodesMeetSampleAndCoverageThresholds'));
  if(withSpeed)notes.push(msg('subscription_comparison.includesCompatibleFingerprintsSpeedAndVariationUse')+(speedReport?.zero===false?msg('quality.successesOnly'):msg('quality.validFailuresAsZero'))+msg('subscription_comparison.noNewTestsAreRun'));
  notes.push(msg('subscription_comparison.everySelectedConditionMustHoldZeroMeans'));
  if(sources.some(s=>s.kind==='back'))notes.push(msg('subscription_comparison.seeChainMonitoringForExitSources'));
  note.textContent=notes.join('');
  if(!history.open)return;
  $('trend-status').textContent=archiveError?msg('subscription_comparison.couldNotReadHistoricalStatisticsRefreshTo'):pending&&!archive?msg('subscription_comparison.summarizing14DaysTheFirstLoadMay'):archive?dayText(archive.dates[0])+' – '+dayText(archive.dates.at(-1)):'';
  if(!archive)return;
  const key=JSON.stringify([groups.map(g=>[g.id,g.name,g.color]),criteria,archive]);
  if(key!==signature){
   if(withSpeed&&!archive.speedAvailable)content.replaceChildren(E('p',msg('subscription_comparison.missingSpeedHistoryPreventsEvaluationWithThese')));
   else if(archive.metricsVersion!==4&&criteria.rules.conditions.some(c=>c.key!=='failureRate'))content.replaceChildren(E('p',msg('subscription_comparison.cachedHistoryLacksNewMetricsCheckAgain')));
   else historicalCharts(content,groups,archive,criteria,E,prices,savePrice);
   signature=key;
  }
 }
 period.onchange=()=>load(true);
 $('comparison-metric').onchange=$('comparison-split').onchange=cohort.onchange=render;
 panel.ontoggle=()=>{if(panel.open){render();void load();}else stop();};
 history.ontoggle=()=>{
  if(history.open){render();void loadHistory();}
  else{pending?.abort();pending=null;}
 };
 return {render,stop,load};
}
