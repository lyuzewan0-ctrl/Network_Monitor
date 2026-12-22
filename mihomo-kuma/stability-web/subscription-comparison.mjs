import {compareSubscriptions,subscriptionTrend,regionLabel,needsSpeed} from './presentation.mjs';

const criteria=[
 {key:'failureRate',name:'失败率',unit:'%',initial:1},
 {key:'riskScore',name:'风险分',initial:5},
 {key:'p95',name:'成功延迟 P95',unit:'ms',initial:500},
 {key:'avg',name:'平均下载速度',unit:'Mbps',initial:30,min:true},
 {key:'timeoutRate',name:'超时率',unit:'%',initial:1},
 {key:'longestFailure',name:'最长连续失败',unit:'次',initial:2,integer:true},
 {key:'cv',name:'下载速度波动率',unit:'%',initial:30},
 {key:'effectiveAvg',name:'有效均速',unit:'Mbps',initial:30,min:true},
 {key:'successAvg',name:'成功均速',unit:'Mbps',initial:30,min:true},
 {key:'successRate',name:'测速成功率',unit:'%',initial:90,min:true},
 {key:'count',name:'有效测速次数',unit:'次',initial:2,integer:true,min:true}
];

function criteriaEditor({$,E,readPreferences},apply){
 const key='network-monitor-excellence-v1',saved=readPreferences(key);
 const form=$('excellence-rules'),button=$('edit-excellence'),days=$('criteria-days');
 const controls=criteria.map(c=>{
  const row=E('div'),check=E('input'),input=E('input'),label=E('label');
  check.type='checkbox';input.type='number';input.min=c.key==='count'?1:0;
  if(['failureRate','timeoutRate','successRate'].includes(c.key))input.max=100;
  input.step=c.integer?'1':'any';input.required=true;
  const title=c.name+(c.min?' ≥':' ≤');
  input.setAttribute('aria-label',title+' '+(c.unit??''));
  label.append(check,document.createTextNode(title));
  row.append(label,input,E('span',c.unit??''));
  $('criteria-fields').append(row);
  check.onchange=()=>{input.disabled=!check.checked;$('criteria-error').textContent='';syncDays();};
  return {...c,check,input,title};
 });
 const defaults={values:{failureRate:1},days:7};
 function syncDays(){
  days.disabled=!needsSpeed(Object.fromEntries(controls.filter(c=>c.check.checked).map(c=>[c.key,true])));
 }
 function restore(config){
  for(const {key,check,input,initial} of controls){
   const v=config.values?.[key];
   check.checked=Number.isFinite(v);
   input.disabled=!check.checked;
   input.value=check.checked?v:initial;
  }
  days.value=String(config.days);syncDays();
  $('criteria-error').textContent='';
 }
 function read(){
  const values={};
  for(const c of controls)if(c.check.checked){
   if(!c.input.validity.valid)return null;
   values[c.key]=c.input.valueAsNumber;
  }
  if(!Object.keys(values).length||!days.value)return null;
  return {values,days:Number(days.value)};
 }
 restore(saved);
 let config=read()??defaults;
 function display(){
  const rules={},labels=[];
  for(const c of controls){
   const value=config.values[c.key];
   if(value==null)continue;
   rules[c.key]=c.unit==='%'?value/100:value;
   labels.push(c.title+' '+value+(c.unit??''));
  }
  if(needsSpeed(rules))labels.push('测速窗口 '+config.days+' 天');
  $('criteria-active').textContent=labels.join(' · ');
  return {rules,days:config.days};
 }
 function toggle(open){
  restore(config);form.hidden=!open;
  button.setAttribute('aria-expanded',String(open));
  if(!open)button.focus({preventScroll:true});
 }
 function commit(next){
  config=next;
  try{localStorage.setItem(key,JSON.stringify(config));}
  catch{$('criteria-status').textContent='无法保存在浏览器中，设置仅本次生效。';}
  toggle(false);apply(display());
 }
 button.onclick=()=>toggle(form.hidden);
 $('criteria-cancel').onclick=()=>toggle(false);
 $('criteria-default').onclick=()=>commit(defaults);
 form.onsubmit=event=>{
  event.preventDefault();
  const next=read();
  if(!next){$('criteria-error').textContent='请至少勾选一项有效条件。';return;}
  commit(next);
 };
 return display();
}

const colors=['#126db6','#008575','#9753bb','#c06314','#bf3e64','#576599'];
const grades=['优秀','良好','一般','较差'];
const gradeColors=['#008575','#549fd6','#d69a38','#bd4b51'];
const percent=x=>x==null?'—':(100*x).toFixed(2)+'%';
const metrics={
 reliable:{format:v=>v+' 个',hint:'按优秀节点数比较。监控名额与轮换会影响数量。'},
 failureRate:{format:percent,hint:'失败次数 ÷ 有效样本数，越低越好。'},
 latency:{format:v=>Number(v.toFixed(1))+' ms',hint:'各节点成功延迟 P95 的中位数，越低越好。'},
 risk:{format:v=>v.toFixed(2),hint:'各节点风险分等权平均，连续失败会提高风险分。'}
};
function dot(E,color){
 const d=E('i');d.style.backgroundColor=color;return d;
}

function contribution(root,groups,E){
 const total=groups.reduce((sum,g)=>sum+g.grades[0],0);
 const ring=E('div'),legend=E('div'),stops=[];
 ring.className='supply-ring';
 ring.append(E('strong',groups.some(g=>g.reliable!=null)?total:'—'),E('span','优秀节点'));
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
  const label=value!=null?metric.format(value):!g.active?'未在监':!g.participants?'无可比节点':key==='reliable'?'数据不足':'无成功记录';
  row.append(E('span',g.name),track,E('strong',label));
  const extra=key==='latency'?' · '+g.latencyNodes+' 个有成功记录':'';
  row.append(E('small','参与 '+g.participants+(g.missing?' · 缺数据 '+g.missing:'')+' · 正式榜 '+g.ranked+' · 在监 '+g.active+' · 总量 '+g.count+extra));
  row.title='有效检测 '+g.samples.toLocaleString('zh-CN')+' 次';
  root.append(row);
 }
 root.append(E('small',metric.hint));
}

function distribution(root,groups,geo,E,rules){
 const simple=Object.keys(rules).length===1&&rules.failureRate<.05;
 const totals=new Map();
 for(const g of groups)for(const [code,n] of Object.entries(g.regions))totals.set(code,(totals.get(code)??0)+n);
 const regions=[...totals.keys()].sort((a,b)=>totals.get(b)-totals.get(a));
 const labels=geo?regions.map(regionLabel):simple?grades:['优秀','未达标','数据不足'];
 const palette=geo?regions.map((_,i)=>i<colors.length?colors[i]:'hsl('+i*137.5+' 51% 43%)'):simple?gradeColors:['#008575','#d69a38','#9aa8bb'];
 const max=Math.max(...groups.map(g=>geo?g.reliable:g.participants));
 root.replaceChildren();
 if(!max){root.textContent=geo?'当前没有优秀节点可展示':'当前范围没有可比较的节点';return;}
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
   part.title=label+' '+count+' 个';track.append(part);
   summary.push(label+' '+count);
  });
  row.append(E('span',g.name),track,E('small',!g.participants?'无可比节点':summary.join(' · ')||(g.missing?'数据不足':'暂无优秀节点')));
  root.append(row);
 }
 root.append(E('small',geo?'按普通监控的有效地区归类。':simple?'失败率上限依次为 '+Number((rules.failureRate*100).toFixed(6))+'%、5%、10%，超过 10% 为较差。':'全部条件均满足才计为优秀，缺少任一指标单独统计。'));
}

const dayText=at=>{const d=new Date(at);return (d.getMonth()+1)+'/'+d.getDate();};
function lineChart(root,series,labels,ratio,E){
 const svg=(tag,attrs)=>{
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [name,value] of Object.entries(attrs))node.setAttribute(name,value);
  return node;
 };
 const max=ratio?100:Math.max(2,Math.ceil(Math.max(...series.flatMap(s=>s.values))/2)*2);
 const graph=svg('svg',{viewBox:'0 0 464 162',role:'img','aria-label':ratio?'第 1、3、7 天优秀留存率':'每天的优秀节点数量'});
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
 data.append(E('summary','查看各点明细'),list);
 labels.forEach((l,i)=>list.append(E('p',l+'　'+series.map(s=>s.name+' '+s.tips[i]).join('　'))));
 root.replaceChildren(legend,...(hasData?[graph,data]:[E('p','暂无足够的历史样本。')]));
}

function historicalCharts(root,groups,history,criteria,E,prices,savePrice){
 const series=groups.map(g=>({...g,...subscriptionTrend(history.sources[g.id]??[],history.dates.length,criteria.rules,criteria.days)}));
 const chartBox=E('div');chartBox.className='value-lines';
 const daily=E('section'),retained=E('section'),dailyPlot=E('div'),retentionPlot=E('div');
 daily.append(E('h3','每日优秀节点数'),dailyPlot);
 retained.append(E('h3','首次优秀后仍优秀的比例'),retentionPlot);
 chartBox.append(daily,retained);
 lineChart(dailyPlot,series.map(s=>({...s,values:s.daily.map(d=>d.tested?d.count:null),
  tips:s.daily.map(d=>d.tested?d.count+' 个优秀 / '+d.tested+' 个充分观测':'无充分观测')})),history.dates.map(dayText),false,E);
 lineChart(retentionPlot,series.map(s=>({...s,values:s.retention.map(p=>p.known?100*p.kept/p.known:null),
  tips:s.retention.map(p=>(p.known?(100*p.kept/p.known).toFixed(1)+'%（'+p.kept+'/'+p.known+'）':'—')+' · 到期 '+p.due+' · 缺测 '+(p.due-p.known))})),['1 天','3 天','7 天'],true,E);
 const wrap=E('div'),table=E('table'),head=E('tr'),body=E('tbody');
 wrap.className='value-table';wrap.append(table);table.createTHead().append(head);table.append(body);
 for(const label of ['来源','曾优秀 / 充分观测','新节点优秀发现率','7 天留存','稳定优秀','月费（元）','每个稳定节点 / 月'])head.append(E('th',label));
 const share=(a,b)=>b?(100*a/b).toFixed(1)+'%（'+a+'/'+b+'）':'—';
 for(const g of series){
  const row=E('tr'),fee=E('input'),cost=E('td'),field=E('td'),p=g.retention[2];
  fee.type='number';fee.min='0';fee.step='0.01';fee.placeholder='选填';
  fee.setAttribute('aria-label',g.name+' 月费（元）');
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
  catch{$('price-note').textContent='浏览器禁止保存，本次输入仅在当前页面生效。';}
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
   const index=new Map(data.nodes.filter(n=>n.kind==='ordinary').map(n=>[n.id+'@'+n.configVersion,n]));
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
  if(!sampled.length){root.textContent='当前范围内没有可比较的节点';return;}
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
    values.push(g.name+' '+count+' / '+g.participants+' 个（'+share.toFixed(1)+'%）');
   }
   bin.title='失败率 '+band+'\n'+values.join('\n');
   bin.setAttribute('aria-pressed',String(selectedBand===i));
   bin.setAttribute('aria-label',bin.title);
   bin.append(E('span',band));
   if(selectedBand===i)root.lastElementChild.textContent='失败率 '+band+' · '+values.join('，');
  });
  if(selectedBand===null)root.lastElementChild.textContent='纵轴为各来源内的节点占比。点击区间查看数量，区间含上限、不含下限。';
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
  $('comparison-scope').textContent=(state.selected.size?'已勾选且可见':'勾选下表可限定范围')+' · '+groups.length+' 个普通来源';
  if(!panel.open)return;
  const note=$('comparison-note');
  const loading=failed?'监控统计读取失败，请刷新重试':request?'正在读取监控统计…':speedRequest?'正在读取已有测速…':speedFailed?'测速数据暂不可用，请刷新重试':'';
  $('comparison-time').textContent=groups.length?[loading,report?'统计至 '+date(report.now):''].filter(Boolean).join(' · '):'';
  const charts=panel.querySelector('.comparison-charts');
  charts.hidden=history.hidden=!groups.length;
  if(!groups.length){
   note.textContent='当前范围没有启用的普通来源。可调整筛选或清空勾选，后置表现请查看链式监控。';
   return;
  }
  if(report&&(!withSpeed||speeds||speedFailed)){
   contribution($('comparison-supply'),groups,E);
   performance($('comparison-bars'),groups,$('comparison-metric').value,E);
   if($('comparison-split').value==='histogram')drawDistribution(groups);
   else distribution($('comparison-distribution'),groups,$('comparison-split').value==='regions',E,criteria.rules);
  }else{
   for(const id of ['comparison-supply','comparison-bars','comparison-distribution'])$(id).textContent=loading||'等待读取监控统计';
  }
  const notes=[];
  if(report?.collection?.ok===false)notes.push('最近采集异常，统计可能不完整。');
  if(cohort.value==='sampled')notes.push('含观察中节点，短期样本可能高估优秀数量。');
  else if(cohort.value!=='ranked'&&report)notes.push(report.lastRotationAt?'按 '+date(report.lastRotationAt)+' 最近一次常规轮换划分，之后的补位和重新入监归入新入组。':'未找到已生效的常规轮换，无法区分新老节点。');
  else notes.push('正式榜按样本量和时间覆盖筛选，包含已达标的新入节点。');
  if(withSpeed)notes.push('兼容指纹历史，均速与波动按'+(speedReport?.zero===false?'仅成功':'有效失败计零')+'统计，不会触发测速。');
  notes.push('须满足所有已选条件。0 表示已评估的节点中没有达标者，— 表示数据不足。');
  if(sources.some(s=>s.kind==='back'))notes.push('后置来源见链式监控。');
  note.textContent=notes.join('');
  if(!history.open)return;
  $('trend-status').textContent=archiveError?'历史统计读取失败，请点击刷新。':pending&&!archive?'正在汇总 14 天历史，首次读取可能需要半分钟…':archive?dayText(archive.dates[0])+' – '+dayText(archive.dates.at(-1)):'';
  if(!archive)return;
  const key=JSON.stringify([groups.map(g=>[g.id,g.name,g.color]),criteria,archive]);
  if(key!==signature){
   if(withSpeed&&!archive.speedAvailable)content.replaceChildren(E('p','缺少历史测速记录，无法按所选标准评估。'));
   else if(!archive.metricsVersion&&Object.keys(criteria.rules).some(k=>k!=='failureRate'))content.replaceChildren(E('p','历史缓存尚未包含新指标，待次日重算后可查看。'));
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
