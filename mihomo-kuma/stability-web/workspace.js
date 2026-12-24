import {poolFilters,poolTags,initQuality,syncQuality,qualityColumns,qualityCell,qualityControls,qualityMatch,qualityDetails,qualitySettings,resetFilters} from './quality.js';
import {ViewRefresh,loadOrdinary,WindowPreview} from './view-refresh.mjs';
import {initializeAppearance,tableColumns,exitReputation} from './presentation.mjs';
import {createComparison} from './subscription-comparison.mjs';
initializeAppearance();
'use strict';
import {fieldNames,valueNames,textValue,quotaRows,protectionRows,exchangeRows,admissionText,preparationText,preparationProgress,chainExchangeRows,chainMemberPlan,regionLabel,ordinaryRegion,ordinaryExitIP,finalRegion,finalRegionStatus,backRegionSummary,backRegionPathState,chainWindowText,matrixProgressText} from './presentation.mjs';
const $=id=>document.getElementById(id),E=(tag,text)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;return e;};
const date=v=>v?new Date(v).toLocaleString('zh-CN',{hour12:false}):'—',num=v=>v==null?'—':Number(v).toFixed(2),pct=v=>v==null?'—':num(v*100)+'%';
const adjusted=v=>v==null?'—':Number(v).toFixed(4);
const labels={ordinary:'普通监控',chain:'链式监控',subscriptions:'订阅管理',history:'历史记录'};
const statusNames={success:'成功',timeout:'超时',connection_failure:'连接失败',http_status:'状态不符',collection_error:'采集异常',missing:'缺测',paused:'已暂停',service_stop:'采集已停',current_member:'当前链式成员',cooldown:'冷却中',ordinary_unqualified:'普通池成绩 / 当前版本暂不合格',recheck_failed:'入选复核暂未通过',front_screen:'前置初筛历史',back_screen:'后置观察',steady:'常态矩阵'};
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
help.ontoggle=()=>{help.querySelector('summary').textContent=help.open?'收起说明':'查看说明';};
for(const menu of [$('columns'),$('tools'),$('quality-filter'),help]){
 document.addEventListener('click',event=>{if(!menu.contains(event.target)||event.target.closest('#tools button'))menu.open=false;});
 menu.addEventListener('keydown',event=>{if(event.key==='Escape'&&menu.open){event.stopPropagation();menu.open=false;menu.querySelector('summary').focus();}});
}
async function request(url,input,signal){const r=await fetch(url,input===undefined?{signal}:{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});if(!r.ok){const v=await r.json().catch(()=>({}));throw Error(v.error??'服务暂不可用');}return r;}
const json=async(url,input,signal)=>(await request(url,input,signal)).json();
function fail(e){$('error').hidden=false;$('error').textContent=e.message==='GEO_PREVIEW_CHANGED'?'名单或核验结果已变化，请重新预览。':e.message;}
function options(id,values){const prior=$(id).value;$(id).replaceChildren(...values.map(([value,label])=>new Option(label,value)));if(values.some(v=>v[0]===prior))$(id).value=prior;}
let diagnosticRequest;
function closePanel(){diagnosticRequest?.abort();$('detail').hidden=true;}
function panel(title){diagnosticRequest?.abort();$('detail-title').textContent=title;$('detail-body').replaceChildren();$('detail').hidden=false;$('detail').scrollTop=0;return $('detail-body');}
function fields(root,data){const dl=E('dl');for(const [k,v]of Object.entries(data)){dl.append(E('dt',k),E('dd',v??'—'));}root.append(dl);}
function compactTable(root,rows){
 if(!rows?.length){root.append(E('p','暂无记录'));return;}
 const wrap=E('div'),table=E('table'),head=E('thead'),body=E('tbody'),keys=[...new Set(rows.flatMap(Object.keys))];wrap.className='compact-table';
 const tr=E('tr');keys.forEach(k=>tr.append(E('th',k)));head.append(tr);
 for(const row of rows){const tr=E('tr');for(const k of keys){const td=E('td'),value=row[k];td.append(value instanceof Node?value:document.createTextNode(value??'—'));tr.append(td);}
  body.append(tr);}
 table.append(head,body);wrap.append(table);root.append(wrap);
}
function dataView(root,data){
 if(data==null){root.append(E('p','暂无记录'));return;}
 if(typeof data!=='object'){root.append(E('p',textValue('',data)));return;}
 if(Array.isArray(data)){
  if(!data.length){root.append(E('p','暂无记录'));return;}
  if(data.every(v=>v==null||typeof v!=='object')){root.append(E('p',data.map(v=>textValue('',v)).join(' / ')));return;}
  const keys=[...new Set(data.flatMap(n=>n&&typeof n==='object'?Object.keys(n):[]))].filter(k=>fieldNames[k]);
  const preferred=['name','at','detected_at','kind','status','reason','riskScore','samples','ip','region','verified','node','provedAt','host','coreVersion','startedAt','endedAt','coverage','decision'];
  const columns=keys.filter(k=>data.some(n=>n?.[k]!=null&&typeof n[k]!=='object')).sort((a,b)=>(preferred.includes(a)?preferred.indexOf(a):99)-(preferred.includes(b)?preferred.indexOf(b):99)).slice(0,5);
  compactTable(root,data.map((n,i)=>{const row=Object.fromEntries(columns.map(k=>[fieldNames[k],['status','state','kind','verified'].includes(k)?badge(textValue(k,n?.[k])):textValue(k,n?.[k])]));const d=E('details');d.append(E('summary','依据 '+(i+1)));d.addEventListener('toggle',()=>{if(d.open&&!d.dataset.loaded){d.dataset.loaded='1';dataView(d,n);} });row.详细依据=d;return row;}));return;
 }
 const label=k=>k==='current'&&typeof data[k]==='boolean'?'当前有效':fieldNames[k]??(/^(?:[A-Z]{2}|OTHER)$/.test(k)?k+' 地区':null);const entries=Object.entries(data).filter(([k])=>label(k)),plain=entries.filter(([,v])=>v==null||typeof v!=='object');
 fields(root,Object.fromEntries(plain.map(([k,v])=>[label(k),textValue(k,v)])));
 for(const [k,v]of entries.filter(([,v])=>v!=null&&typeof v==='object')){const d=E('details');d.append(E('summary',label(k)+(Array.isArray(v)?`（${v.length} 条）`:'')));d.addEventListener('toggle',()=>{if(d.open&&!d.dataset.loaded){d.dataset.loaded='1';dataView(d,v);}});root.append(d);}
}
function showData(root,title,data){root.append(E('h3',title));dataView(root,data);}
function diagnosticRaw(root,data){const d=E('details');d.className='raw-diagnostic';d.append(E('summary','原始 JSON（仅诊断）'));d.addEventListener('toggle',()=>{if(d.open&&!d.dataset.loaded){d.dataset.loaded='1';d.append(action('复制原始 JSON',async()=>{await navigator.clipboard.writeText(JSON.stringify(data,null,2));$('message').textContent='诊断 JSON 已复制';}),E('pre',JSON.stringify(data,null,2)));}});root.append(d);}
function qualityForecast(root,pool){
 const box=section(root,'下载质量 · 预计轮换');
 box.addEventListener('toggle',async()=>{
  if(!box.open)return;
  const body=E('div','正在读取当前名单…');
  box.querySelector('div')?.remove();box.append(body);
  try{
   const q=await json('/api/rules?forecast='+pool);
   if(!q){body.textContent='尚无监控名单';return;}
   const mode={auto:'自动轮换',preview:'仅模拟',off:'已关闭'}[q.mode];
   body.textContent=mode+' · 每 '+q.settings.interval+' 天评价近 '+q.settings.window+' 天，至少 '+q.settings.samples+' 次有效测速。'+
    '容量 '+q.capacity+' × '+q.settings.percent+'%，本轮 '+q.count+' 个名额。'+
    (q.next?'下次评价 '+(q.due?'已到期':date(q.next))+'。':'')+(q.error??q.hold??q.note??'');
   if(q.mode==='off')return;
   if(!q.rows.length){body.append(E('p','暂无可执行的替换建议。'));return;}
   compactTable(body,q.rows.map(n=>({预计轮出:n.name,下载质量分:num(n.score),有效测速:n.tests,
    'P20 Mbps':num(n.p20),下行波动率:pct(n.downsideCV),预计轮入:n.replacement})));
   body.append(E('p','仅按当前名单估算，执行时重新核验。'));
  }catch{body.textContent='暂时无法读取下载质量预计名单。';}
 });
 return box;
}
function planning(root,r){
 qualityForecast(root,'ordinary');
 root.append(E('h3','入池与出口核验'),E('p',preparationProgress(r)),E('p','首次导入和补位按 FIFO 与标注地区名额一次补齐，入池即开始监测和计时。启用核验后每轮在后台最多查询 1 个节点，复用有效缓存。失败约一小时后重试，地区超额在正常轮换时逐步纠正。'));
 compactTable(section(root,'地区名额'),quotaRows(r.regions));
 compactTable(section(root,'保护条件'),protectionRows(r));
 root.append(E('h3','预计轮出'));compactTable(root,exchangeRows(r,'outgoing'));
 root.append(E('h3',r.preview.kind==='vacancy'?'预计补位（下个采集轮次）':r.preview.incomingTentative?'预计轮入（暂定名单）':'预计轮入'));if(r.preview.forecastNote)root.append(E('p',r.preview.forecastNote));compactTable(root,exchangeRows(r,'incoming'));
 if(r.preview.incomingTentative&&!r.preview.incoming.length)root.append(E('p','当前候选受地区名额或冷却限制，暂时没有可列入的预计轮入。'));
 root.append(E('p','当前规划：'+textValue('reason',r.preview.reason??'条件满足，等待自然轮次')+'。预计时间不是执行承诺，提交前会复查地区名额和排除设置。'));
 const waiting=r.active.filter(n=>!n.admissionVerified);
 if(r.geolocation.enabled)compactTable(section(root,'在监节点待核验（'+waiting.length+'）'),waiting.map(n=>({节点:n.name,标注地区:regionLabel(n.labeledRegion),核验状态:n.lookup?.queued?'已排队或核验中':n.lookup?.error?'等待重试':'等待后台核验',最近尝试:date(n.lookup?.lastAttemptAt),最近失败:n.lookup?.error?textValue('error',n.lookup.error):'—'})));
 evidence(root,'地区探索暂缓依据',r.preview.deferred);evidence(root,'候选跳过依据',(r.preview.incomingTentative?r.preview.forecastSkipped??[]:r.preview.skipped??[]).map(n=>({...n,name:r.queue.find(q=>q.key===n.key)?.name??n.key})));
}
function chainPlanning(root,r){
 qualityForecast(root,'chain');
 const p=r.preview;if(!p)return;
 root.append(E('h3','前置与后置预计轮换'),E('p',matrixProgressText(r)),E('p',p.waitingReason+'；预计时间是条件下限，不是执行承诺。最终出口地区在组合实际轮入后查询；前置入场复核不代表最终出口地区。'));
 for(const [axis,label] of [['fronts','前置'],['backs','后置']]){
  root.append(E('h3',label+'计划说明'),E('p',p[axis].note));
  for(const [side,title] of [['incoming','预计轮入'],['outgoing','预计轮出'],['retained','预计保留']]){
   const rows=chainExchangeRows(p,axis,side);
   if(rows.length)compactTable(section(root,label+' · '+title+'（'+rows.length+'）'),rows);
  }
  if(p[axis].candidates.length){const d=E('details');d.append(E('summary',`${label}待抽取候选（${p[axis].candidates.length}）`));compactTable(d,chainExchangeRows(p,axis,'candidates'));root.append(d);}
 }
}
function badge(text){const e=E('span',text);e.className='badge '+(/失败|异常|超时|已停|缺测|状态不符/.test(text)?'bad':/待|观察|冷却|不足|不合格|过期|排除中|轮出/.test(text)?'wait':/已核验|合格|成功|可.*复核|可选/.test(text)?'good':'');return e;}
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
 $('settings').textContent='监控设置';$('window').disabled=false;$('chain-rank-label').hidden=true;$('chain-window-note').hidden=true;$('more-history').hidden=true;
 $('title').textContent=labels[state.view];const ordinary=state.view==='ordinary',chain=state.view==='chain',history=state.view==='history';
 $('focus-settings').hidden=!chain;$('back-filter').hidden=true;
 $('risk-help').hidden=!ordinary&&!chain;
 $('search').placeholder=history?'事件、批次':state.view==='subscriptions'?'来源名称':'节点、出口 IP、地区';
 $('ordinary-command').hidden=!ordinary;$('window-label').hidden=!ordinary&&!chain;$('score-label').hidden=!ordinary;$('settings').hidden=!ordinary&&!chain;
 $('batch-label').hidden=!history;$('diagnostics').hidden=false;
 if(ordinary)options('scope',[['active','当前监控'],['queue','候选队列'],['all','监控与候选'],['ranked','正式榜'],['observing','观察榜'],['unstable','连续失败 ≥ 2 次']]);
 if(chain)options('scope',[['tree','按后置分组'],['combinations','全部组合'],['fronts','前置汇总'],['backs','后置汇总'],['plan','预计轮换'],['fifo','前置候选队列']]);
 if(chain){
  const group=E('optgroup');group.label='轮换管理';
  group.append(...Array.from($('scope').options).slice(4));$('scope').append(group);
 }
 if(history)options('scope',[['rotation','普通轮换历史'],['batches','链式历史批次'],['frozen','冻结前置历史'],['events','链式轮换记录'],['runs','测速任务执行记录'],['archive','测速历史 · 已轮出和旧版本']]);
 if(state.view==='subscriptions'){options('scope',[['all','全部来源'],['enabled','启用'],['disabled','停用']]);}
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
   verified:n.admissionVerified??Boolean(n.lookup?.verified),source:n.sourceName??'原始配置',ip:n.lookup?.ip??'—',
   admission:n.role==='active'?'监控中':incoming.has(n.key)?(r.preview.kind==='vacancy'?'预计补位':r.preview.incomingTentative?'预计轮入（暂定）':'预计轮入'):'候选排队中',
   basis:{manual:'手动指定',calibration:'历史核验校准',lookup:'有效查询',label:'名称标注'}[n.regionBasis]??'名称标注'}));
  state.rows=state.rows.filter(n=>scope==='all'||scope==='active'&&n.role==='active'||scope==='queue'&&n.role==='queue'||scope==='ranked'&&n.role==='active'&&n.rankingEligible||scope==='observing'&&n.role==='active'&&!n.rankingEligible||scope==='unstable'&&n.role==='active'&&n.strictUnstable);
  options('source',[['all','全部来源'],...[...new Map([...r.active,...r.queue].map(n=>[n.sourceId??'',n.sourceName??'原始配置']))]]);
  options('region',[['all','全部地区'],...[...new Set([...r.active,...r.queue].map(n=>n.effectiveRegion))].sort().map(v=>[v,v])]);
  state.columns=[c('name','节点名称'),c('admission','监控 / 入场状态',r=>r.admission,badge),c('source','来源'),c('position','排队顺序'),c('preparation','自动核验',n=>n.preparation?preparationText(n):r.geolocation.enabled?'入池后后台核验':'核验已关闭',badge),c('ip','核验出口 IP',ordinaryExitIP),c('exitRegion','核验出口地区',ordinaryRegion),c('effectiveRegion','名额归属地区',r=>regionLabel(r.effectiveRegion)),c('basis','地区依据'),c('verification','核验状态',r=>r.lookup?.error?'最近失败 · '+(r.verified?'有效历史':'待核验'):r.verified?'已核验':r.lookup?.queued?'待核验 · 排队中':'待核验',badge),c('rank','评分资格标签',r=>r.role==='queue'?'历史见详情':r.rankingEligible?'正式榜':'观察榜',badge),c('riskScore','风险分',r=>r.role==='queue'?null:r.riskScore,num),c('failureRate','失败率','failureRate',pct),c('timeoutRate','超时率','timeoutRate',pct),c('manualExcluded','手动排除样本'),c('exclusionActive','持续排除',r=>r.exclusionActive?'排除中':'—'),c('samples','有效样本'),c('coverage','窗口覆盖',r=>r.coverage?.ratio,pct),c('currentState','最近检测',r=>r.role==='queue'?'—':statusNames[r.currentState]??'未采集',badge),c('p95','成功 P95 ms','p95',num),c('verifiedAt','核验时间',r=>r.lookup?.verifiedAt,date),c('enteredAt','本次入场','enteredAt',date)];
  const order=scope==='queue'?['name','admission','position','preparation','ip','exitRegion','effectiveRegion','basis','verification']:['name','rank','riskScore','failureRate','p95','samples','coverage','ip','exitRegion','verification','effectiveRegion','basis'];state.columns.sort((a,b)=>(order.indexOf(a.key)<0?99:order.indexOf(a.key))-(order.indexOf(b.key)<0?99:order.indexOf(b.key)));
  $('summary').textContent=`监控 ${r.active.length}/${r.capacity} · 候选 ${r.queue.length} · ${r.enabled?'下次轮换 '+date(r.nextDue):'轮换已暂停'}`;
  if(a.collection?.ok===false)notice('采集异常，请查看采集诊断');
  $('note').textContent=preparationProgress(r)+' · 空位按标注地区和 FIFO 一次补齐 · 地区上限 '+(Object.entries(r.regionRules).filter(([,v])=>v.enabled).map(([k,v])=>k+' '+v.limit).join(' / ')||'未设置');
 }else if(state.view==='chain'&&ch?.batch){
  if(scope==='tree'&&!treeUI){$('scope').value='combinations';return build();}
  showBackChoices(ch,scope);
  const targets=ch.batch.targets,ev=ch.ranking??ch.evaluation;
  $('chain-rank-label').hidden=!['tree','combinations','fronts','backs'].includes(scope);$('window').disabled=['plan','fifo'].includes(scope);
  if(scope==='plan'){
   state.rows=['fronts','backs'].flatMap(axis=>['incoming','outgoing','retained','candidates'].flatMap(side=>(ch.preview?.[axis]?.[side]??[]).map(n=>({...n,axis:axis==='fronts'?'前置':'后置',plan:chainMemberPlan(ch.preview,axis,n.key)}))));
   state.columns=[c('name','节点'),c('axis','类型'),c('plan','轮换预期',n=>n.plan.planLabel,badge),c('decision','原因'),c('verification','核验状态'),c('notBefore','预计不早于','notBefore',date),c('waitingReason','等待条件'),c('verifiedAt','核验时间','verifiedAt',date),c('retryAt','复核重试不早于','retryAt',date)];
  }else if(scope==='fifo'){
   state.rows=(ch.frontQueue??[]).map(n=>({...n,plan:chainMemberPlan(ch.preview,'fronts',n.key),status:statusNames[n.skipReason]??'等待按顺序复核'}));
   state.columns=[c('name','前置节点'),c('position','排队顺序'),c('plan','轮换预期',n=>n.plan?.planLabel??'后续候选',badge),c('status','选择状态','status',badge),c('verification','入场复核',n=>n.plan?.verification),c('enteredAt','本次普通池入场','enteredAt',date)];
  }else if(scope==='combinations'||scope==='tree'){
   state.rows=ev.targets.filter(n=>scope==='tree'||!$('back-choice').value||n.backKey===$('back-choice').value).map(n=>{const t=targets.find(t=>t.key===n.key),exit=exitFor(t);return {...n,exit,version:t.configVersion,exitStatus:exit?.current?'路径已核验':exit?.verified?'核验已过期':exit?'路径核验失败':'路径待核验'};});
   state.columns=[c('name','组合路径'),c('rank','评分资格',r=>r.rankingEligible?'正式榜':'观察榜',badge),c('riskScore','风险分','riskScore',num),c('failureRate','失败率','failureRate',pct),c('manualExcluded','手动排除样本'),c('exclusionActive','持续排除',r=>r.exclusionActive?'排除中':'—'),c('samples','有效样本'),c('coverage','覆盖',r=>r.coverage?.ratio,pct),c('exitIP','最终出口 IP',r=>r.exit?.ip),c('exitRegion','最终出口地区',r=>finalRegion(r.exit)),c('regionStatus','地区核验状态',r=>finalRegionStatus(r.exit),badge),c('regionQueriedAt','地区查询时间',r=>r.exit?.regionQueriedAt,date),c('exitStatus','路径核验状态','exitStatus',badge),c('exitAt','路径核验时间',r=>r.exit?.at,date),c('p95','成功 P95 ms','p95',num)];
  }else{
   const axis=scope==='fronts'?'frontKey':'backKey';state.rows=ev[scope].map(n=>{
    const paths=targets.filter(t=>t[axis]===n.key).map(t=>({name:t.name,exit:exitFor(t)}));
    return {...n,plan:chainMemberPlan(ch.preview,scope,n.key),verifiedPaths:paths.filter(p=>p.exit?.current).length,...(scope==='backs'?{regionPaths:paths,regionSummary:backRegionSummary(paths)}:{})};
   });
   state.columns=[c('name',scope==='fronts'?'前置节点':'后置节点'),c('rank','评分资格',r=>r.rankingEligible?'正式榜':'观察榜',badge),c('plan','轮换预期',n=>n.plan?.planLabel??'继续观察',badge),c('adjustedRisk','搭档校正风险','adjustedRisk',adjusted),c('riskScore','等权搭档风险','riskScore',num),c('adjustedExcluded','受搭档影响次数'),c('commonRounds','自身共性异常轮次'),c('failureRate','搭档平均失败率','failureRate',pct),c('verifiedPaths','已核验组合数',r=>`${r.verifiedPaths} / ${r.partners}`),c('covered','达标搭档',r=>`${r.coveredPartners} / ${r.partners}`),c('samples','样本数'),c('coverage','最小窗口覆盖','coverage',pct),c('p95','组合成功 P95 ms','p95',num)];
   if(scope==='backs')state.columns.splice(1,0,c('exitRegion','核验出口地区',r=>r.regionSummary.label));
  }
  if(['tree','combinations','fronts','backs'].includes(scope)){
   const filter=$('chain-rank').value,all=state.rows;state.rows=all.filter(n=>filter==='all'||(filter==='ranked'?n.rankingEligible:!n.rankingEligible));
   for(const n of state.rows){n.windowStart=ev.windowStart;n.windowEnd=ev.windowEnd;}
   state.columns.push(c('windowStart','统计开始','windowStart',date),c('windowEnd','统计结束','windowEnd',date));
   $('chain-window-note').textContent=chainWindowText(ch)+` · 正式榜 ${all.filter(n=>n.rankingEligible).length} / 观察榜 ${all.filter(n=>!n.rankingEligible).length}`;
   if(['fronts','backs'].includes(scope)&&ev.partnerPolicy)$('chain-window-note').textContent+=' · 同榜默认按校正风险升序。校正仅扣除同轮有健康对照的搭档共性失败，原始等权风险和覆盖保持不变。';
   if(scope==='backs')$('chain-window-note').textContent+=' · 出口地区汇总当前组合的最新有效核验，不代表整个统计窗口始终使用同一地区；已核验组合数仅统计路径核验。';
  }else $('chain-window-note').textContent='轮换计划遵守当前批次观察期，浏览窗口不改变成员、核验或轮换时间。';
  $('chain-window-note').hidden=false;
  $('summary').textContent=[ch.batch.fronts.length+' 个前置',ch.batch.backs.length+' 个后置',targets.length+' 条组合',ch.reason??statusNames[ch.phase]].filter(Boolean).join(' · ');
  if(ch.state==='stopped')notice('链式采集已停止');
  else if(ch.round?.error||ch.sourceError)notice('采集或来源异常，请查看采集诊断');
  else if(scope==='plan')notice(ch.preview?.waitingReason);
  else if(['fronts','backs'].includes(scope)&&ch.preview?.kind==='steady'&&!ch.evaluation.decisionExclusionHold){
   const plan=ch.evaluation.rotation;
   if(plan&&(!plan.outFront||!plan.outBack))notice('预计'+(plan.outFront?'仅轮换前置':'仅轮换后置')+'，期满复评');
  }
  $('note').textContent=scope==='plan'?[ch.preview?.fronts.note,ch.preview?.backs.note].join(' '):matrixProgressText(ch)+'；预计轮入 / 轮出见“预计轮换”视图及轮换设置';
 }else if(state.view==='subscriptions'&&state.subscriptions){
  state.rows=state.subscriptions.sources.filter(n=>scope==='all'||scope==='enabled'&&n.enabled||scope==='disabled'&&!n.enabled).map(n=>({...n,key:n.id}));
  state.columns=[c('name','订阅来源'),c('kind','用途',r=>r.kind==='front'?'普通 / 前置':'后置'),c('enabled','启用',r=>r.enabled?'启用':'停用'),c('count','节点数'),c('status','更新状态','status',badge),c('error','最近错误'),c('intervalMinutes','周期（分钟）'),c('lastSuccessAt','最近成功','lastSuccessAt',date),c('nextAt','下次更新','nextAt',date),c('urlMasked','订阅链接')];
  const failed=state.rows.filter(n=>n.enabled&&n.error).length;
  if(failed)notice(`${failed} 个来源更新异常，点击名称查看原因`);
  $('summary').textContent=state.rows.length+' 个来源 · '+state.rows.filter(n=>n.enabled).length+' 个已启用';
  $('note').textContent='点击来源名称查看设置。刷新只读取状态，点击「立即更新」可重新获取该来源。勾选表格可限定对比范围。正式榜要求有效样本和观察跨度达到窗口门槛，入榜不代表表现良好。';
 }else if(state.view==='history'&&r&&ch){
  $('batch-label').hidden=!['batches','events','frozen'].includes(scope);
  if(scope==='rotation'){state.rows=[...new Map([...r.logs,...state.older].map(n=>[n.id,n])).values()].map(n=>({...n,key:n.id,name:valueNames[n.kind]??n.kind}));state.columns=[c('name','事件'),c('at','时间','at',date),c('status','状态',r=>textValue('status',r.status),badge),c('outgoing','轮出',r=>r.data.outgoing?.map(n=>n.name??n.key).join(' / ')),c('incoming','轮入',r=>r.data.incoming?.map(n=>n.name??n.key).join(' / ')),c('reason','原因',r=>textValue('reason',r.data.reason))];}
  if(scope==='batches'){state.rows=ch.batches.map(n=>({...n,key:n.id,name:date(n.started_at),phase:statusNames[n.phase]??n.phase}));state.columns=[c('name','开始时间','started_at',date),c('phase','阶段'),c('ended_at','结束时间','ended_at',n=>n?date(n):'进行中'),c('batchId','批次身份','id')];}
  if(scope==='frozen'){state.rows=(ch.frozen?.rows??[]).map(n=>({...n,name:n.name,at:ch.frozen.at}));state.columns=[c('name','冻结前置（仅历史）'),c('riskScore','原批次风险分','riskScore',num),c('samples','原批次样本'),c('at','冻结时间','at',date)];}
  if(scope==='events'){state.rows=ch.logs.map((n,i)=>({...n,key:n.at+'-'+i,name:valueNames[n.kind]??n.kind}));state.columns=[c('name','链式事件'),c('at','时间','at',date),c('reason','原因',r=>textValue('reason',r.reason)),c('batchId','批次')];}
  options('batch',[['','当前批次'],...ch.batches.map(b=>[b.id,date(b.started_at)+' · '+(statusNames[b.phase]??b.phase)])]);
  $('summary').textContent='';$('note').textContent='点击记录查看详情。冻结前置榜仅供查阅，不参与当前排序。';$('more-history').hidden=scope!=='rotation'||!state.cursor;
 }
 qualityColumns(state,scope,c);
 if(state.reputation?.enabled&&(state.view==='ordinary'&&scope!=='queue'||state.view==='chain'&&['combinations','tree'].includes(scope))){
  for(const row of state.rows){
   const result=exitReputation(row,state.reputation);
   row.ipRisk=result?.score??null;
   row.residential=result?.score!=null?result.record.residential:null;
  }
  state.columns.push(c('ipRisk','IP 风控分'));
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
 add('chain-rank','','all');add('back-choice','后置');
 const applied=poolTags(tags,action);add('results','通过名单');
 const count=applied.count+entries.length;
 const reset=()=>{for(const clear of entries)clear();if(applied.count)applied.clear();state.sort=null;build();};
 $('reset-quality').onclick=reset;
 $('reset-quality').hidden=!count;
 $('quality-filter').querySelector('summary').textContent=count?'筛选 ('+count+')':'筛选';
 if(count>1)tags.append(action('清除全部',reset));
}
function render(){
 poolFilters(state);
 const terms=$('search').value.toLowerCase().split(/\s+/).filter(Boolean),ordinary=state.view==='ordinary';
 state.filtered=state.rows.filter(r=>qualityMatch(r)&&terms.every(t=>[r.name,...(r.ruleTags??[]),r.source,r.ip,r.effectiveRegion,r.lookup?.region,r.lookup?.subdivision,r.lookup?.city,r.exit?.ip,r.exit?.region,r.exit?.subdivision,r.exit?.city,r.regionSummary?.label,r.phase,r.batchId,r.id,r.reason].join(' ').toLowerCase().includes(t))&&(!ordinary||($('scope').value!=='queue'||($('source').value==='all'||r.sourceId===$('source').value)&&($('region').value==='all'||r.effectiveRegion===$('region').value))&&(state.verification==='all'||state.verification==='verified'&&r.verified||state.verification==='pending'&&!r.verified||state.verification==='failed'&&r.lookup?.error)));
 const sort=state.sort??(ordinary?{key:$('scope').value==='queue'?'position':$('score').value==='weighted'?'riskScore':$('score').value==='failure'?'failureRate':'timeoutRate',dir:1}:null);
 const sc=state.columns.find(c=>c.key===sort?.key);if(sc)state.filtered.sort((a,b)=>{const av=sc.value(a),bv=sc.value(b);return av==null?(bv==null?0:1):bv==null?-1:(typeof av==='number'&&typeof bv==='number'?av-bv:String(av).localeCompare(String(bv),'zh-CN'))*sort.dir;});
 const useTree=state.view==='chain'&&$('scope').value==='tree'&&!!state.chain?.tree&&!!treeUI;
 $('help-title').textContent=labels[state.view]+' · '+($('scope').selectedOptions?.[0]?.textContent??'当前视图');
 $('tree-help').hidden=!useTree;
 manageTree=null;
 $('tree-board').hidden=!useTree;$('table-wrap').hidden=useTree;$('columns').hidden=false;
 if(useTree){
  $('clear-selection').hidden=true;
  qualityControls('chain','tree');filterSummary();
  const filtering=terms.length>0||$('chain-rank').value!=='all'||state.filtered.length!==state.rows.length;
  $('selection').textContent=filtering?'筛选后 '+state.filtered.length+' 条组合 · 组内统计含全部路径':'共 '+state.filtered.length+' 条组合';
  const options=[c('subdivision','后置地区 · 州 / 省'),c('city','后置地区 · 城市')];
  if(state.reputation?.enabled)options.push(c('ipRisk','后置 IP 风控分'));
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
 all.id='select-all';all.setAttribute('aria-label','全选筛选结果');all.title='全选筛选结果';
 all.indeterminate=visible>0&&visible<state.filtered.length;all.disabled=!state.filtered.length;
 all.onchange=()=>{
  for(const r of state.filtered)if(all.checked)state.selected.add(r.key);else state.selected.delete(r.key);
  render();$('select-all').focus({preventScroll:true});
 };
 selectCell.append(all);tr.append(selectCell);
 for(const col of columns){const th=E('th',col.title+(['speed','medianSpeed'].includes(col.key)?' · '+$('days').selectedOptions[0].textContent:'')+(sort?.key===col.key?(sort.dir===1?' ↑':' ↓'):''));th.tabIndex=0;th.setAttribute('aria-sort',sort?.key===col.key?(sort.dir===1?'ascending':'descending'):'none');const act=()=>{state.sort={key:col.key,dir:state.sort?.key===col.key?-state.sort.dir:['speed','medianSpeed','downloadScore','peak','lastSpeed','lastAt'].includes(col.key)?-1:1};render();};th.onclick=act;th.onkeydown=e=>{if(e.key==='Enter')act();};tr.append(th);}
 if(state.view==='subscriptions')tr.append(E('th','操作'));
 $('grid').tHead.replaceChildren(tr);
 const body=document.createDocumentFragment();for(const row of state.filtered){const tr=E('tr'),box=E('input');box.type='checkbox';box.checked=state.selected.has(row.key);box.setAttribute('aria-label','选择 '+row.name);box.onchange=()=>{box.checked?state.selected.add(row.key):state.selected.delete(row.key);render();};if(box.checked)tr.className='selected';const td=E('td');td.append(box);tr.append(td);
  for(const col of columns){const td=E('td');if(col.key==='name'){const b=E('button',row.name);b.className='name-button';b.title=row.name;b.onclick=()=>details(row);td.append(b);for(const tag of row.ruleTags??[])td.append(badge(tag));if(ordinary&&row.role==='active'&&(inlineRank||!row.rankingEligible))td.append(badge(row.rankingEligible?'正式榜':'观察中'));if(row.exclusionActive){const tag=badge('排除中');tag.classList.add('excluded');td.append(tag);}}else{const value=col.format(col.value(row));td.append(value instanceof Node?value:document.createTextNode(value));}qualityCell(td,col.key,row);tr.append(td);}
  if(state.view==='subscriptions'){
   const actions=E('td');
   const update=action('立即更新',async()=>{
    update.disabled=true;
    try{
     await write('/api/subscriptions/refresh',{id:row.id});
     if(state.view==='subscriptions')$('message').textContent='已请求更新「'+row.name+'」，请查看更新状态。';
    }
    finally{update.disabled=false;}
   });
   update.setAttribute('aria-label','立即更新 '+row.name);
   actions.append(update,action('设置',()=>details(row)));tr.append(actions);
  }
  body.append(tr);
 }if(!state.filtered.length){const tr=E('tr'),td=E('td','没有符合条件的记录。');td.colSpan=columns.length+(state.view==='subscriptions'?2:1);tr.append(td);body.append(tr);}
 $('grid').tBodies[0].replaceChildren(body);
 $('selection').textContent=`共 ${state.filtered.length} 条`+(state.selected.size?` · 已选 ${state.selected.size}`:'')+(state.selected.size>visible?`（筛选外 ${state.selected.size-visible}）`:'');
 $('clear-selection').hidden=!state.selected.size;
 qualityControls(state.view,$('scope').value);filterSummary();
 for(const b of document.querySelectorAll('[data-selection-action]'))b.disabled=!state.selected.size;
 const filterNames={pending:'待核验',verified:'已核验',failed:'最近失败'};
 if(ordinary&&state.verification!=='all')$('selection').textContent+=' · 诊断核验筛选：'+filterNames[state.verification];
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
   智能标签:n.ruleTags.join(' · ')||'无',系统风险分:num(n.baseRisk),规则风险分:num(n.riskScore),命中规则:n.ruleHits.join('，')||'自定义公式'});
 if(n.ruleScores)fields(section(root,'自定义评分'),Object.fromEntries(Object.entries(n.ruleScores).map(([key,v])=>[key,num(v)])));
 if(n.ruleDataError)root.append(E('p',n.ruleDataError));
 if(state.view==='history'&&(n.steps||n.archived)){qualityDetails(root,n);return;}
 if(state.view==='subscriptions'){subscriptionPanel(root,n);return;}
 if(state.view==='history'){fields(root,{时间:date(n.at??n.started_at),...(n.status||n.phase?{状态:textValue('status',n.status??n.phase)}:{}),...(n.reason?{原因:textValue('reason',n.reason)}:{})});evidence(root,'历史记录与依据',n);return;}
 const ordinary=state.view==='ordinary';
 if(state.view==='chain'&&$('scope').value==='backs'){
  const paths=state.chain.ranking.targets.filter(t=>t.backKey===n.key);
  const saved=state.chain.settings.preferences?.items.some(i=>i.key===n.key);
  root.append(state.chain.settings.preferences?.groups?action('前往分组表格调整固定状态',()=>{closePanel();$('scope').value='tree';build();}):action(saved?'★ 调整后置偏好':'☆ 加入偏好后置',()=>preferencePanel(n.key)),
   action('只看此后置的组合',()=>{closePanel();$('scope').value='combinations';$('back-choice').value=n.key;state.selected.clear();state.sort=null;build();}));
  compactTable(root,paths.map(t=>({组合:t.name,风险分:num(t.riskScore),'P95 ms':t.p95,样本:t.samples,状态:t.rankingEligible?'正式榜':'观察中',核验:exitFor(t)?.current?'有效':'待核验'})));
 }
 const summary={};
 if(n.adjustedPartners!=null||n.adjustedRisk!=null)summary.搭档校正风险=adjusted(n.adjustedRisk);
 else if(n.riskScore!=null)summary.风险分=num(n.riskScore);
 if(n.rankingEligible!=null)summary.评分资格=n.rankingEligible?'正式榜':'观察榜';
 if(n.samples!=null)summary.有效样本=n.samples;
 if(n.failureRate!=null&&n.adjustedPartners==null)summary.失败率=pct(n.failureRate);
 if(n.p95!=null)summary.成功延迟P95=num(n.p95)+' ms';
 if(n.exclusionActive)summary.手动排除='排除中';
 if(ordinary){
  summary.状态=n.admission;
  if(n.role==='active')summary.最近检测=statusNames[n.currentState]??'未采集';
  summary.来源=n.sourceName;
  summary.核验出口地区=ordinaryRegion(n);summary.核验出口IP=ordinaryExitIP(n);
 }else if(n.status||n.exitStatus)summary.状态=n.status??n.exitStatus;
 if(n.plan){
  summary.轮换预期=n.plan.planLabel;summary.选择原因=n.plan.decision;
  if(n.plan.notBefore)summary.预计不早于=date(n.plan.notBefore);
  if(n.plan.waitingReason)summary.等待条件=n.plan.waitingReason;
 }
 if(n.exitStatus){
  summary.最终出口地区=finalRegion(n.exit);
  summary.最终出口IP=n.exit?.ip?n.exit.ip+(n.exit.current?'':' · 历史结果，当前无效'):'—';
 }
 fields(root,summary);
 if(state.reputation?.enabled&&(n.role==='active'||n.backKey&&n.exitStatus)){
  const result=exitReputation(n,state.reputation),v=result?.record;
  root.append(E('h3','出口 IP 信誉 · IPPure'));
  fields(root,{'IP 风控分（越低越好）':result?.label??'不可用',
   ...(v?.at?{...(result.score==null?{上次分数:v.score+'（已过期）'}:{}),
     网络类型:v.residential==null?'未知':v.residential?'住宅':'非住宅',
     地址属性:v.broadcast==null?'未知':v.broadcast?'广播':'原生',
     ASN:v.asn?'AS'+v.asn:'未知',运营组织:v.organization||'未知',查询时间:date(v.at),有效期至:date(v.expires)}:{}),
   ...(v?.retryAt?{最早重试:date(v.retryAt)}:{})});
 }
 qualityDetails(root,n);
 if(ordinary&&n.role==='active'){
  const b=action(n.pinned?'取消固定监控':'固定监控',()=>write('/api/rotation/settings',{pin:{key:n.key,pinned:!n.pinned}}));root.append(b);
 }
 if(n.plan)fields(section(root,'入场核验'),{入场复核:n.plan.verification,核验时间:date(n.plan.verifiedAt),复核重试不早于:date(n.plan.retryAt),最终出口地区安排:'组合轮入后，通过实际链式路径核验。'});
 if(!ordinary&&n.windowStart!=null){
  const period=section(root,'评分窗口与资格');
  fields(period,{统计开始:date(n.windowStart),统计结束:date(n.windowEnd),资格说明:n.rankingEligible?'所选窗口覆盖与证据达标':n.rankingReasons?.map(r=>textValue('reason',r)).join(' / ')||`搭档覆盖达标 ${n.coveredPartners??0}/${n.partners??0}`});
  period.append(E('p',chainWindowText(state.chain)));
 }
 if(n.adjustedPartners!=null){
  const p=state.chain.ranking?.partnerPolicy??state.chain.evaluation.partnerPolicy;
  const scoring=section(root,'搭档校正明细');
  fields(scoring,{搭档平均失败率:pct(n.failureRate),等权搭档风险:num(n.riskScore),受搭档影响次数:n.adjustedExcluded,校正后有样本的搭档:n.adjustedPartners+'/'+n.partners,自身共性异常轮次:n.commonRounds,自身共性失败次数:n.commonFailures});
  scoring.append(E('p',`同轮至少 ${pct(p.quorum)} 的搭档连接该节点失败，且这些搭档连接其余节点的成功比例各达 ${pct(p.controlRate)}，记为该节点的共性异常。受影响的搭档扣除对应失败，按剩余样本比例加权。`));
  scoring.append(E('p',state.chain.batch.focus?'每个后置在组内按具体路径评分轮换。多条路径同时出现持续故障时暂缓换人。':`常态轮换按当前批次复评。共性异常至少 ${p.minRounds} 轮、占至少 ${pct(p.minRoundShare)} 的轮次且解释至少 ${pct(p.minFailureShare)} 的失败，仅一侧满足条件且该侧风险最高的节点达标时，才单侧轮换。`));
 }
 if(n.regionSummary){
  const regions=section(root,'后置出口地区');
  regions.append(E('p','汇总当前组合的最新有效核验；不代表整个统计窗口始终使用同一地区。各组合分别匹配自身配置版本，历史或无效结果不计入汇总。'));
  fields(regions,{核验出口地区:n.regionSummary.label,地区有效组合:`${n.regionSummary.verified} / ${n.regionSummary.total}`,待补齐状态:n.regionSummary.pending.join(' / ')||'无'});
  compactTable(regions,n.regionPaths.map(p=>{const e=p.exit,valid=backRegionPathState(e)==='有效';return {组合路径:p.name,核验出口地区:valid?finalRegion(e):'—',地区核验状态:valid?finalRegionStatus(e):backRegionPathState(e),出口IP:e?.ip?e.ip+(e.current?'':' · 历史结果，当前无效'):'—',地区查询时间:date(e?.regionQueriedAt),路径核验时间:date(e?.at)};}));
 }
 if(state.view==='ordinary'){
  const l=n.lookup??{},geo=section(root,'地区与核验明细');fields(geo,{标注地区:regionLabel(n.labeledRegion),名额归属地区:regionLabel(n.effectiveRegion),地区依据:n.basis,手动指定:l.override??'无',校准:n.calibration?`${n.calibration.region} · ${date(n.calibration.verifiedAt)}`:'无',核验状态:admissionText(n),查询时间:date(l.queriedAt),核验时间:date(l.verifiedAt),自动核验:n.preparation?preparationText(n):'入池后按设置后台核验',国家数据来源:l.source??'—',地区库月份:l.edition??'—',最近尝试:date(l.lastAttemptAt),最近失败:l.failure?.message??(l.error?textValue('error',l.error):'无'),配置版本:n.configVersion});
  geo.append(E('p','入池后后台核验，失败不影响采样和评分。有效出口证据绑定身份、来源、配置版本，有效期为7天。'));fields(geo,{核验有效至:l.queriedAt&&l.verifiedAt?date(Math.min(l.queriedAt,l.verifiedAt)+7*86400000):'无有效证据'});evidence(geo,'普通节点核验路径依据',l.evidence??[]);evidence(root,'本次窗口与版本复核',{key:n.key,enteredAt:n.enteredAt,observeUntil:n.observeUntil,manualExcluded:n.manualExcluded,rankingReasons:n.rankingReasons,currentVersion:n.currentVersion,coverage:n.coverage,earlyEvidence:n.earlyEvidence});evidence(root,'最近轮出历史',n.historical??'当前节点无轮出摘要');
  void json('/api/node-history?key='+encodeURIComponent(n.key)).then(h=>{if($('detail-title').textContent!==n.name)return;evidence(root,'自然检测历史（最近100条）',h.samples);evidence(root,'历次轮出摘要',h.rotations);}).catch(()=>{});
 }else{const proof=section(root,'组合路径核验');proof.append(E('p','组合实际轮入后才核验最终出口地区。路径证明绑定具体前置 → 后置及版本，沿用6小时有效期；相同出口 IP 的地区缓存可复用7天。地区查询失败单独重试，不计作节点连接失败。'));if(n.exit)fields(proof,{最终出口IP:n.exit.ip,最终出口地区:finalRegion(n.exit),地区数据来源:n.exit.regionLookup?.source??'—',地区库月份:n.exit.regionLookup?.edition??'—',地区核验状态:finalRegionStatus(n.exit),地区查询时间:date(n.exit.regionQueriedAt),地区查询异常:n.exit.regionError?textValue('error',n.exit.regionError):'无',地区重试不早于:date(n.exit.regionRetryAt),路径核验:n.exitStatus,核验时间:date(n.exit.at),核验有效至:date(n.exit.at+state.chain.settings.exitEveryMs),当前版本:n.version});if(n.verifiedPaths!=null)proof.append(E('p',`已核验组合 ${n.verifiedPaths}/${n.partners}；以下证据分别属于具体路径。`));evidence(proof,'组合路径核验依据',n.exit??state.chain.batch.targets.filter(t=>t.frontKey===n.key||t.backKey===n.key).map(t=>({name:t.name,exit:exitFor(t)})));evidence(root,'完整观察与评分记录',n);}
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
 return report?.now?({'6h':'6 小时','24h':'24 小时','1week':'1 周'}[period]??'')+' · '+date(report.now):'上次数据';
}
const refreshLoop=new ViewRefresh({
 enabled:()=>!state.paused&&!document.hidden,
 onBusy:busy=>{
  state.busy=busy;$('refresh').disabled=busy;$('grid').setAttribute('aria-busy',String(busy));
  if(busy)$('updated').textContent=state.rows.length?'正在更新，暂显示 '+displayedTime():'正在读取';
  else{
   const ready=state.view==='ordinary'?Boolean(state.rotation&&state.analysis):state.view==='chain'?Boolean(state.chain):state.view==='subscriptions'?Boolean(state.subscriptions):Boolean(state.rotation&&state.chain);
   $('settings').disabled=!ready;$('diagnostics').disabled=!ready;
  }
 },
 onError:e=>{fail(e);$('updated').textContent='更新失败'+(state.rows.length?'，保留 '+displayedTime():'');},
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
  snapshots.set(snapshotKey(result.view,result.window),result);$('error').hidden=true;build();$('updated').textContent='读取于 '+date(result.at);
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
async function write(url,input){try{const r=await json(url,input);snapshots.clear();$('message').textContent='操作已保存；在现有调度边界生效。';await refresh();return r;}catch(e){fail(e);throw e;}}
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
 $('focus-settings').textContent=r.tree&&scope==='tree'?'分组管理':r.tree?'高级分配设置':pref?.enabled?'★ 偏好后置':'☆ 偏好后置';
 const plan=r.focus?.plan??[],names=backLabels(r);
 const keys=[...new Set([...plan.map(n=>n.key),...r.batch.backs])];
 picker.replaceChildren(new Option('全部后置',''));
 for(const k of keys){
  const quota=plan.find(n=>n.key===k),count=r.batch.targets.filter(t=>t.backKey===k).length;
  const label=(quota&&quota.kind!=='explore'?'★ ':'')+(names.get(k)??k);
  picker.add(new Option(label+' · '+count+(quota?' / '+quota.count:''),k));
 }
 if(keys.includes(key))picker.value=key;
}
$('back-choice').onchange=()=>{state.selected.clear();state.sort=null;build();};
$('focus-settings').onclick=()=>manageTree?manageTree():preferencePanel();
function preferencePanel(addKey){
 const r=state.chain;
 if(!r?.batch)return;
 const root=panel('高级分配设置');
 const p=r.settings.preferences??{enabled:false,budget:r.matrixPlan.combinations,explore:0,client:'manual',items:[]};
 if(!r.backOptions){root.append(E('p','请在原后台会话重启 Web 与链式采集服务后刷新。'));return;}
 if(p.groups){
  root.append(E('p','当前采用独立探索。切换到均衡或权重分配会清除各组名额、固定组合和组合排除。'));
  const ack=field(root,'确认切换分配方式并清除上述规则',checkbox(false));
  ack.id='switch-allocation';
 }
 const choices=r.backOptions,plan=r.focus?.plan??[];
 const names=backLabels(r);
 const selected=new Map(p.items.map(n=>[n.key,{...n}]));
 if(addKey&&!selected.has(addKey))selected.set(addKey,{key:addKey,min:2,weight:3});
 const form=E('form');form.className='preference-form';form.onsubmit=e=>e.preventDefault();root.append(form);
 const mode=field(form,'监控模式',E('select'));
 mode.add(new Option('独立探索（默认）','independent'));mode.add(new Option('均衡探索','balanced'));mode.add(new Option('权重分配','focus'));
 mode.value=p.groups?'independent':p.enabled||addKey?'focus':'balanced';
 const client=field(form,'同时跟随',E('select'));
 for(const [key,label] of [['manual','仅手动指定'],['verge','Clash Verge'],['flclash','FlClash']])client.add(new Option(label,key));
 client.value=p.client;
 const follow=field(form,'跟随策略组',E('select'));
 function refreshFollow(){
  const current=client.value===p.client;
  follow.replaceChildren(new Option('自动识别',''));
  if(current)for(const name of new Set([p.followGroup,...(r.focus?.options??[])]))if(name)follow.add(new Option(name,name));
  follow.value=current?p.followGroup??'':'';
 }
 client.onchange=refreshFollow;refreshFollow();
 const budget=field(form,'每轮组合预算（2–120）',input(p.budget,'number'));
 const explore=field(form,'留给其他后置探索',input(p.explore,'number'));
 budget.min=2;budget.max=120;explore.min=0;explore.max=119;
 const hint=E('p'),summary=E('p'),list=E('div'),search=input('','search');list.className='preference-list';
 search.placeholder='搜索后置节点';search.setAttribute('aria-label','搜索后置节点');
 const status={observing:'选择未满 15 分钟',active:'正在跟随',offline:'客户端不可用，保留上次偏好',unmatched:'未匹配到唯一出口组，保留上次偏好'};
 if(r.focus?.status)fields(root,{跟随状态:status[r.focus.status],上次稳定选择:names.get(r.focus.lastActive),读取时间:date(r.focus.at)});
 const weights=E('div');
 root.append(hint,weights);
 weights.append(E('h3','常用后置'),E('p','勾选要保留的后置。每个后置先分配最低名额，剩余名额按权重分配。合格前置不足时保留空位。'),search,list,summary);
 const rows=[...new Set([...selected.keys(),...choices.map(n=>n.key)])];
 function refreshTotals(){
  const min=[...selected.values()].reduce((n,item)=>n+item.min,0);
  summary.textContent='已选 '+selected.size+' 个 · 最低 '+min+' 条 · 探索 '+explore.value+' 条 · 剩余 '+(Number(budget.value)-min-Number(explore.value))+' 条';
  weights.hidden=mode.value!=='focus';
  for(const el of [budget,explore,client])el.parentElement.hidden=weights.hidden;
  follow.parentElement.hidden=weights.hidden||client.value==='manual';
  if(p.groups)$('switch-allocation').parentElement.hidden=mode.value==='independent';
  hint.textContent=mode.value==='independent'?(p.groups?'在按后置分组表格中调整名额、固定和客户端跟随。':'切换后沿用当前在监组和名额。各后置自行优选前置，保护期结束且证据充分后才参与淘汰。'):mode.value==='balanced'?'均衡模式沿用原矩阵容量。已选偏好可保留备用。':
   client.value==='manual'?'只轮换同一后置的前置搭档。固定节点无法保证出口 IP 不变。':
   '只读本机策略组选择。首次启用后可在下一轮手动指定策略组。连续选中 15 分钟后按近 7 天时长分配，手动最低名额优先。'+(client.value==='flclash'?'需先配置本机 FlClash 控制接口，详见使用说明。':'需已有 Verge 管道绑定。');
 }
 function draw(){
  list.replaceChildren();
  compactTable(list,rows.filter(k=>(names.get(k)??'已失效').toLowerCase().includes(search.value.trim().toLowerCase())).map(k=>{
   const item=selected.get(k)??{key:k,min:2,weight:3},check=checkbox(selected.has(k));
   const caption=E('label');caption.append(check,document.createTextNode(names.get(k)??'已失效 · '+k.slice(-6)));
   const weight=E('select'),min=input(item.min,'number');
   for(let i=1;i<=5;i++)weight.add(new Option(String(i),String(i)));
   weight.value=String(item.weight);min.min=1;min.max=120;
   weight.setAttribute('aria-label',caption.textContent+' 权重');min.setAttribute('aria-label',caption.textContent+' 最低名额');
   weight.disabled=min.disabled=!check.checked;
   check.onchange=()=>{if(check.checked){selected.set(k,item);mode.value='focus';}else selected.delete(k);weight.disabled=min.disabled=!check.checked;refreshTotals();};
   weight.onchange=()=>{item.weight=Number(weight.value);};min.oninput=()=>{item.min=Number(min.value);refreshTotals();};
   const q=plan.find(n=>n.key===k);
   return {后置:caption,权重:weight,最低名额:min,'在监 / 目标':r.batch.targets.filter(t=>t.backKey===k).length+' / '+(q?.count??'—')};
  }));
 }
 search.oninput=draw;form.oninput=refreshTotals;draw();refreshTotals();
 const feedback=E('p');feedback.setAttribute('role','status');
 const save=action('保存监控偏好',async()=>{
  if(mode.value==='independent'&&p.groups){feedback.textContent='当前已启用独立探索。';return;}
  if(p.groups&&!$('switch-allocation').checked){feedback.textContent='请先确认切换分配方式。';return;}
  const value={basis:r.tree?.basis,enabled:mode.value==='focus',budget:Number(budget.value),explore:Number(explore.value),client:client.value,followGroup:follow.value,items:[...selected.values()]};
  if(value.enabled&&!value.items.length&&value.client==='manual'){feedback.textContent='请至少选择一个后置或选择要跟随的客户端。';return;}
  save.disabled=true;
  try{
   if(mode.value==='independent'){
    const {startingPlan}=await import('./tree-plan.mjs');
    const next=startingPlan(r);
    await write('/api/chain/settings',{preferences:next.groups.length?next:{mode:'independent',basis:r.tree.basis}});
   }else await write('/api/chain/settings',{preferences:value});
   feedback.textContent='已保存。下一自然轮次应用，导出目标不会自动改变。';
  }catch(e){feedback.textContent=e.message==='INVALID_CHAIN_SETTINGS'?'请核对组合预算、最低名额和探索名额。总和不能超过预算。':e.message;}
  finally{save.disabled=false;}
 });
 save.className='primary';
 const link=E('a','前往发布订阅');link.href='/chain-export';
 root.append(save,document.createTextNode('　'),link,feedback);
}
function capacitySettings(root,chain,r){
 const plan=r.capacityPlan,target=chain?r.matrixPlan.fronts:r.capacity;
 root.append(E('h3','监控池容量'));
 const current=chain?r.batch.fronts.length:r.active.length;
 root.append(E('p',chain?`当前 ${current}×5，目标 ${target}×5`:`当前 ${current} 个，目标 ${target} 个`));
 if(plan?.excess)root.append(E('p',`待缩减 ${plan.excess} 个${chain?'前置':'节点'}；观察最早完成：${date(plan.notBefore)}。${plan.note}`));
 if(plan?.excess)root.append(E('p',plan.waitingReason));
 const count=field(root,chain?'前置数量（2–'+(r.maxFronts??9)+'，后置固定 5）':'监控节点上限（5–'+(r.maxCapacity??45)+'）',input(target,'number'));
 count.id=chain?'chain-capacity':'ordinary-capacity';count.min=chain?2:5;count.max=chain?(r.maxFronts??9):(r.maxCapacity??45);count.step=1;
 const preview=E('div');root.append(action('预览容量调整',async()=>{
   const value=Number(count.value);
   if(!Number.isInteger(value)||value<Number(count.min)||value>Number(count.max))throw Error('请输入范围内的整数');
   const body=chain?{frontCount:value}:{capacity:value},base=chain?'/api/chain':'/api/rotation';
   const p=await json(base+'/capacity-preview',body);preview.replaceChildren();
   preview.append(E('p',chain?`目标 ${p.target}×5＝${p.combinations} 个组合`:`目标 ${p.target} 个节点`),E('p',p.note));
   if(p.excess)preview.append(E('p',p.waitingReason));
   if(p.excess){preview.append(E('p',`观察最早完成：${date(p.notBefore)}；还须满足有效覆盖及采集条件。`));
     preview.append(E('h4','预计移出（执行时复评）'));
     for(const n of p.outgoing)preview.append(E('p',`${n.name} · 风险分 ${num(n.riskScore)}`));
     if(p.waiting)preview.append(E('p',`另有 ${p.waiting} 个名额等待节点观察及覆盖达标，暂不确定名单。`));
   }
   if(p.blocked||p.pending){preview.append(E('p','当前正在切换或补位，请完成后再调整容量。'));return;}
   preview.append(action('保存此容量目标',async()=>{await write(base+'/settings',body);settings();}));
 }),preview);
}
function chainConcurrencySettings(root,r){
 const c=r.concurrency,last=r.round;
 if(!c)return;
 root.append(E('h3','链式探测并发'));
 const adaptive=field(root,'启用链式自适应并发',checkbox(r.settings.adaptiveConcurrency??false));
 adaptive.id='chain-adaptive-concurrency';
 root.append(E('p','按在监组合分档，45 条以内用 6 并发，46–60 条用 8，61–120 条用 12。同一前置同时只探测一条线路。'),
  E('p','开启后在 6、8、12、16 间调整。连续 2 轮达到 45 秒升一档，连续 5 轮不超过 25 秒降一档。关闭后下一轮恢复分档并发。'),
  E('p','当前计划并发 '+c.limit+(last?' · 上轮实际峰值 '+last.peakConcurrency+' · 耗时 '+(last.durationMs/1000).toFixed(1)+' 秒 · 有效 '+last.valid+'/'+last.targets:'')),
  E('p','每轮最多核验 '+c.exitBatch+' 条组合出口，前置入场复核另计。上轮待后续核验 '+(last?.exitDeferred??0)+' 条。'),
  action('保存链式并发设置',async()=>{await write('/api/chain/settings',{adaptiveConcurrency:adaptive.checked});settings();}),
  E('h3','监控轮换'));
}
function concurrencySettings(root,r){
 const c=r.concurrency;
 if(!c)return;
 const {last,thresholds:t}=c;
 root.append(E('h3','普通节点探测并发'));
 const adaptive=field(root,'启用自适应并发',checkbox(r.adaptiveConcurrency));
 adaptive.id='ordinary-adaptive-concurrency';
 root.append(E('p','默认固定 8 并发，多来源共用。开启后在 8、12、16 三档间调整，关闭后下一轮恢复 8。'),
  E('p','连续 '+t.slowRounds+' 轮采集达到 '+t.slowMs/1000+' 秒升一档，连续 '+t.fastRounds+' 轮不超过 '+t.fastMs/1000+' 秒降一档。出口核验独立限流。'),
  E('p',(last?'上轮耗时 '+(last.durationMs/1000).toFixed(1)+' 秒，实际峰值 '+last.peak+' / '+last.limit+' · ':'')+'计划并发 '+c.nextLimit),
  action('保存并发设置',async()=>{await write('/api/rotation/settings',{adaptiveConcurrency:adaptive.checked});settings();}));
}
function probeSettings(root){
 const box=section(root,'探测内核与最近采集');
 const status=E('p'),rounds=E('div'),picker=E('select');
 picker.append(new Option('跟随安装配置','default'),new Option('Concord','concord'),new Option('Mihomo','mihomo'));
 box.append(E('p','普通和链式监控共用此设置，下一轮生效。'));
 field(box,'探测内核',picker);
 const apply=action('应用探测设置',()=>load(true));
 box.append(apply,status,rounds);
 let pending=false,loaded=false;
 async function load(save){
  if(pending)return;
  pending=true;apply.disabled=picker.disabled=true;
  status.textContent=save?'正在保存…':'正在读取…';
  try{
   const probe=save?await json('/api/subscriptions/probe-kernel',{kernel:picker.value,target:'mihomo'}):
    (await json('/api/subscriptions/export-state')).probe;
   if(!probe||probe.error)throw Error();
   picker.value=probe.override??'default';
   status.textContent=(save?'已保存 · ':'')+'当前内核 '+probe.kernel;
   rounds.replaceChildren();
   for(const [key,title] of [['ordinary','普通'],['chain','链式']]){
    const r=probe[key];
    rounds.append(E('p',[title,r?.kernel,r?.version,r?.at?date(r.at):'等待采集',r?.error?'采集异常':r?.stale?'已过期':r?.kernel!==probe.kernel?'待切换':''].filter(Boolean).join(' · ')));
   }
   loaded=true;
  }catch{status.textContent='探测设置不可用，请检查订阅服务与内核后重试。';}
  finally{pending=false;apply.disabled=picker.disabled=!loaded;}
 }
 box.ontoggle=()=>{if(box.open&&!loaded)void load(false);};
}
function reputationSettings(root){
 const s=state.reputation;
 const box=section(root,'出口 IP 信誉 · '+(!s?'服务不可用':s.blocked?'已被拒绝，已停用':s.enabled?'已开启':'已关闭'));
 if(!s){box.append(E('p','暂时无法读取设置，请刷新后重试。'));return;}
 box.append(E('p','普通与链式监控共用。开启后，Web 服务会通过已核验的在线线路访问 IPPure，服务方可见出口 IPv4。按去重后的在线出口数动态安排查询，预留 20% 时间提前刷新。评分有效期为 24 小时，关闭后清除缓存。'),
  E('p','IP 风控分越低越好，仅供参考，不影响线路评分、轮换或导出优选。普通节点需开启出口核验。'));
 const link=E('a','IPPure 使用条款');
 link.href='https://ippure.com/terms-privacy';link.target='_blank';link.rel='noopener noreferrer';box.append(link);
 if(s.blocked)box.append(E('p','IPPure 拒绝了访问。请确认权限后再重新开启。'));
 if(s.enabled&&s.ipCount)box.append(E('p','可查询出口 '+s.ipCount+' 个 · 计划每 '+Number((s.intervalMs/60000).toFixed(1))+' 分钟查询一个 IP'+(s.ipCount>s.budget?' · 出口数超过每日上限，无法在 24 小时内全部覆盖。':'')));
 if(s.enabled)box.append(E('p','近 24 小时尝试 '+s.used+' / '+s.budget+' 次'+(s.next>Date.now()?' · 最早下次查询 '+date(s.next):'')));
 const toggle=field(box,'我已获准自动查询并在本机缓存结果，启用 IP 信誉检测',checkbox(s.enabled));
 const save=action('保存 IP 信誉设置',async()=>{
  save.disabled=true;
  try{
   const enabled=toggle.checked;
   await write('/api/reputation',{enabled,authorized:enabled});
   if(box.isConnected){settings();$('message').textContent=enabled?'已开启 IP 信誉检测。':'已关闭 IP 信誉检测并清除缓存。';}
  }finally{save.disabled=false;}
 });
 box.append(save);
}
function settings(){

 const root=panel($('settings').textContent);
 const rules=section(root,'高级规则 · 下载质量轮换');
 const link=E('a','打开规则方案、模拟与回放');
 link.href=state.view==='chain'?'/rules?pool=chain':'/rules';
 rules.append(E('p','下载质量分越高越好。默认自动轮换，按全池末位轮出，独立计时。'),link);
 qualityForecast(rules,state.view);
 qualitySettings(root);
 reputationSettings(root);
 probeSettings(root);
 if(state.view==='chain'&&!state.chain?.batch){root.append(E('p','链式监控尚未启动。'));return;}
 const r=state.view==='chain'?state.chain:state.rotation;
 const hint=state.view==='chain'?r.batch.targets.length+' 条组合':r.active.length+'/'+r.capacity+' 个 · '+(r.enabled?({'6h':'6 小时','24h':'24 小时','1week':'1 周'}[r.period]??r.period):'已暂停');
 const rotationGroup=section(root,'轮换与容量 · '+hint);
 if(r.ruleNotice)rotationGroup.append(E('p',r.ruleNotice+'。此处只修改基础设置，保留独立规则。'));
 rotationSettings(rotationGroup);
 if(state.view==='ordinary')regionSettings(section(root,'地区与出口核验 · '+(r.geolocation.enabled?'已开启':'已关闭')),state.rotation);
}
function rotationSettings(root){
 if(state.view==='chain'){const r=state.chain;
  const q=r.focus?.normal;
  if(q?.groups){
   root.append(E('p',`常规轮换按每个后置组容量的 ${q.percent}% 四舍五入，至少 1 条。组内按风险排名，各组独立计时。保留后置，替补前置逐条复核。`));
   compactTable(section(root,'各后置组常规轮换名额'),q.groups.map(g=>({
    后置:g.name,组容量:g.capacity,每周期名额:g.quota,已用:g.used,剩余:g.remaining,
    下次周期:g.next>r.now?date(g.next):'等待满足轮换条件'
   })));
  }
  root.append(action('高级分配设置',()=>preferencePanel()));
  if(!r.settings.preferences?.enabled&&!r.batch.focus)capacitySettings(root,true,r);
  chainConcurrencySettings(section(root,'高级并发设置'),r);
  if(r.settings.preferences?.groups){
   const protectionBox=section(root,'后置轮换与保护');
   const interval=field(protectionBox,'后置轮换间隔（天）',input(r.settings.backRotationDays??7,'number'));
   const protection=field(protectionBox,'新后置有效保护期（天）',input(r.settings.backProtectionDays??7,'number'));
   for(const n of [interval,protection]){n.min=1;n.max=90;n.required=true;}
   protectionBox.append(E('p','每次最多换一个成熟后置。停采、整体中断和排除时段不计入保护期。固定、锁定组合及跟随中的后置不会自动轮出。'),
    action('保存后置周期',async()=>{
     if(interval.reportValidity()&&protection.reportValidity())await write('/api/chain/settings',{backRotationDays:interval.valueAsNumber,backProtectionDays:protection.valueAsNumber});
    }),E('p','探索深度不足时，分组可提前参加复评，仍受观察期和本组名额限制。'));
  }
  if(r.settings.preferences?.enabled||r.batch.focus)root.append(E('p',matrixProgressText(r)));
  else fields(root,{常规轮换:'前置和后置各按 3% 四舍五入，至少 1 个。按整行整列轮换，共性异常时可仅换一侧。',当前矩阵:`${r.batch.fronts.length} 前置 × ${r.batch.backs.length} 后置`,目标矩阵:`${r.matrixPlan.fronts} 前置 × 5 后置（${r.matrixPlan.combinations} 组合）`,切换条件:r.matrixPlan?.condition,观察最早完成:date(r.matrixPlan?.after)});chainPlanning(section(root,'查看预计轮换名单'),r);if(r.backSelection)evidence(root,'后置选择依据',r.backSelection);root.append(E('p','新周期只对下一批次生效，当前观察承诺保留。'));const h=field(root,r.settings.preferences?.groups?'前置正常轮换周期（小时）':'周期（小时）',input(r.settings.rotationMs/3600000,'number'));h.min=1;h.max=168;root.append(action('保存下一批次周期',()=>write('/api/chain/settings',{rotationHours:Number(h.value)})));return;}
 const r=state.rotation;capacitySettings(root,false,r);root.append(E('p','固定节点、完整观察期及超额逐步收敛规则保持。设置不会主动进行测速。'));
 concurrencySettings(section(root,'高级并发设置'),r);
 root.append(E('h3','普通节点轮换'),E('p',`常规按容量轮出风险末位 ${r.normalPercent}%，每轮最多 ${r.batch} 个，与同轮的持续故障提前轮出共用名额。`));
 const f=E('form'),enabled=field(f,'启用轮换',checkbox(r.enabled)),period=E('select');period.append(...[['6h','6 小时'],['24h','24 小时'],['1week','1 周']].map(([v,l])=>new Option(l,v)));period.value=r.period;field(f,'轮换周期 / 评价窗口',period);f.append(action('保存轮换设置',()=>write('/api/rotation/settings',{enabled:enabled.checked,period:period.value})));root.append(f);
}
function regionSettings(root,r){
 const rules=structuredClone(r.regionRules),grid=E('div');grid.className='rules';const refs={};function drawRules(){grid.replaceChildren(...['地区','启用','上限','模式','探索'].map(t=>E('b',t)));for(const [code,v]of Object.entries(rules)){const on=checkbox(v.enabled),limit=input(v.limit,'number'),mode=E('select'),slots=input(v.slots,'number');limit.min=0;limit.max=r.maxCapacity??45;slots.min=1;slots.max=5;mode.append(new Option('仅限制数量','limit'),new Option('限量 + 探索','explore'));mode.value=v.mode;refs[code]={on,limit,mode,slots};grid.append(E('span',code),on,limit,mode,slots);}}drawRules();root.append(E('h3','地区上限（保留当前手动设置）'),grid);const add=field(root,'添加地区',input(''));root.append(action('添加规则',()=>{const code=add.value.trim().toUpperCase();if(!/^(?:[A-Z]{2}|OTHER)$/.test(code))throw Error('请输入两位地区代码或 OTHER');for(const [k,v]of Object.entries(refs))rules[k]={enabled:v.on.checked,limit:Number(v.limit.value),mode:v.mode.value,slots:Number(v.slots.value)};rules[code]??={enabled:true,limit:5,mode:'limit',slots:1};drawRules();}),action('保存地区规则',()=>write('/api/rotation/settings',{regionRules:Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,{enabled:v.on.checked,limit:Number(v.limit.value),mode:v.mode.value,slots:Number(v.slots.value)}]))})));
 const geo=E('form'),ge=field(geo,'启用出口核验',checkbox(r.geolocation.enabled)),gl=field(geo,'约束优先使用有效查询地区',checkbox(r.geolocation.useLookup));geo.append(E('p',r.geolocation.tokenConfigured?'已配置 IPinfo Lite，可在本地无法定位时补查国家或地区。':'IPinfo Lite 为可选备用服务。'),E('p','通过目标节点向 ipify 查询出口 IP，再用本地 DB-IP 数据库定位，无需注册。州省和城市仅供参考，名额按国家或地区代码计算。'),action('保存核验设置',()=>write('/api/geolocation/settings',{enabled:ge.checked,useLookup:gl.checked})));root.append(geo);planning(section(root,'查看轮换名单与地区名额'),r);
}
async function previewRegion(mode,regionValue=''){try{const keys=[...state.selected],calibration=mode==='calibration',payload={keys,...(calibration?{}:{region:mode==='clear'?null:regionValue.trim().toUpperCase()})};const v=await json(calibration?'/api/geolocation/calibration/preview':'/api/geolocation/preview',payload),root=panel(calibration?'核验地区校准预览':'手动地区操作预览');root.append(E('p',v.note));fields(root,{可应用:v.applied??v.rows.length,跳过:v.skipped??0});showData(root,'地区数量变化',v.regions);const list=E('div');for(const n of v.rows)list.append(E('p',`${n.name}：${n.before} → ${n.after}${n.reason?' · 跳过：'+textValue('reason',n.reason):''}`));root.append(list,action('应用此预览',async()=>{await write(calibration?'/api/geolocation/calibration/apply':'/api/geolocation/settings',calibration?{...payload,token:v.token}:{overrides:{...payload,token:v.token}});$('detail').hidden=true;}));if(v.pendingKeys?.length)root.append(E('p','待核验候选保留队列位置；预计名单在每轮采集结束后自动核验。手动重试位于采集诊断。'));}catch(e){fail(e);}}
function subscriptionPanel(root,n){fields(root,{用途:n.kind==='front'?'普通 / 前置':'后置',状态:n.status,节点数:n.count,最近成功:date(n.lastSuccessAt),下次更新:date(n.nextAt),...(n.error?{最近错误:textValue('error',n.error)}:{}),链接:n.urlMasked});const f=E('form'),url=field(f,'新订阅链接（留空保留）',input('','password')),on=field(f,'启用来源',checkbox(n.enabled)),interval=field(f,'更新周期（分钟）',input(n.intervalMinutes,'number'));url.autocomplete='new-password';interval.min=1;interval.max=10080;f.append(action('保存订阅设置',async()=>{const value={id:n.id,enabled:on.checked,intervalMinutes:Number(interval.value)};if(url.value.trim())value.url=url.value.trim();await write('/api/subscriptions/settings',value);url.value='';}),action('立即更新此订阅',()=>write('/api/subscriptions/refresh',{id:n.id})));root.append(f);evidence(root,'最近变更',n.stats);}
async function downloadConfig(){try{const r=await request('/api/subscriptions/export',{});download(await r.blob(),'network-monitor-chain.yaml');}catch(e){fail(e);}}
function download(blob,name){const url=URL.createObjectURL(blob),a=E('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function exportCSV(){const rows=state.filtered.filter(r=>!state.selected.size||state.selected.has(r.key)),quote=v=>'"'+String(v??'').replaceAll('"','""').replace(/^[=+@-]/,"'$&")+'"';const cols=state.columns;download(new Blob(['\ufeff'+[cols.map(c=>quote(c.title)).join(','),...rows.map(r=>cols.map(c=>{const v=c.format(c.value(r));return quote(v instanceof Node?v.textContent:v);}).join(','))].join('\r\n')],{type:'text/csv;charset=utf-8'}),'network-monitor-'+state.view+'.csv');}
initQuality({
 json,panel,close:closePanel,fail,settings,badge,render,
 status:k=>statusNames[k]??'未采集',view:()=>state.view,paused:()=>state.paused,
 rebuild:()=>{if(state.analysis||state.chain)build();},
 history:()=>{if(state.view!=='history')navigate('history');else closePanel();$('search').value='';$('scope').value='runs';state.sort=null;if(state.chain)build();},
 showResults:(kind,runId)=>{
   navigate(kind);$('results').value=runId;$('scope').value=kind==='chain'?'combinations':'active';
   $('source').value=$('region').value=$('chain-rank').value='all';
   $('search').value='';state.sort=null;
   if(state.analysis||state.chain)build();
 }
});
setup();$('close-detail').onclick=closePanel;document.addEventListener('keydown',e=>{if(e.key!=='Escape'||document.querySelector('dialog[open]'))return;if(help.open)closeHelp();else closePanel();});$('refresh').onclick=()=>{void refresh();void loadComparison(true);void syncQuality(true);};$('pause').onclick=()=>{state.paused=!state.paused;$('pause').textContent=state.paused?'继续刷新':'暂停刷新';$('tools').querySelector('summary').textContent=state.paused?'已暂停 · 更多':'更多';if(state.paused){stopPreview();refreshLoop.pause();}else void refresh();};$('search').oninput=render;
$('chain-rank').onchange=()=>{state.sort=null;build();};$('scope').onchange=()=>{state.sort=null;closePanel();build();};for(const id of ['source','region'])$(id).onchange=render;
$('window').onchange=switchWindow;
$('window').onpointerenter=$('window').onfocus=prepareWindows;
$('score').onchange=()=>{state.sort=null;render();};
$('clear-selection').onclick=()=>{state.selected.clear();render();};$('export').onclick=exportCSV;$('settings').onclick=settings;
async function retrySelected(){try{const r=await write('/api/geolocation/verify',{keys:[...state.selected]});$('message').textContent=`新增 ${r.added} · 已排队 ${r.duplicate} · 节流 ${r.throttled} · 共 ${r.queued}。手动重试每轮最多处理 1 个。`;}catch{}};

$('diagnostics').onclick=async()=>{
 stopPreview();
 const view=state.view,window=$('window').value,mode=$('score').value;
 const root=panel('采集诊断与调度');
 if(view==='subscriptions'){showData(root,'来源更新状态',state.subscriptions.sources);diagnosticRaw(root,state.subscriptions);return;}
 diagnosticRequest=new AbortController();
 const {signal}=diagnosticRequest,read=url=>json(url,undefined,signal),data={};
 root.append(E('p','正在读取完整诊断记录…'));
 try{
  if(view==='ordinary'){
   [data.rotation,data.analysis]=await Promise.all([read('/api/rotation'),read('/api/analysis?'+new URLSearchParams({window,mode}))]);
  }else if(view==='history'){
   [data.rotation,data.chain]=await Promise.all([read('/api/rotation'),read('/api/chain')]);
  }else data.chain=await read('/api/chain?'+new URLSearchParams({window}));
 }catch(e){if(!signal.aborted){root.replaceChildren(E('p','诊断记录读取失败'));fail(e);}return;}
 if(signal.aborted)return;
 root.replaceChildren();
 if(view==='ordinary'||view==='history'){
 const r=data.rotation,collection=data.analysis?.collection;
 fields(root,{采集状态:collection?.ok?'正常':textValue('code',collection?.code??'NO_RECENT_COMPLETE_ROUND'),探测出口网卡:collection?.round?.probeInterface??'待确认',下次轮换:date(r.nextDue),普通节点核验队列:r.geolocation.queued});
 if(state.view==='ordinary'){
  root.append(E('h3','普通节点核验与地区诊断'));const controls=E('div');controls.className='diagnostic-controls';root.append(controls);
  const filter=E('select');filter.id='verification';filter.append(...[['all','全部'],['pending','待核验'],['verified','已核验'],['failed','最近失败']].map(([v,l])=>new Option(l,v)));filter.value=state.verification;filter.onchange=()=>{state.verification=filter.value;render();};field(controls,'核验筛选（主表）',filter);
  const manual=field(controls,'手动地区',input(''));manual.id='manual-region';manual.maxLength=5;manual.placeholder='JP / OTHER';
  for(const [id,label,fn] of [['calibrate','按核验地区校准',()=>previewRegion('calibration')],['manual','预览手动指定',()=>previewRegion('manual',manual.value)],['clear-override','取消手动 / 校准',()=>previewRegion('clear')],['retry-verification','手动重试所选普通节点核验',retrySelected]]){const b=action(label,fn);b.id=id;b.dataset.selectionAction='1';b.disabled=!state.selected.size;controls.append(b);}
  root.append(E('p','空位按 FIFO 和标注地区名额一次补齐，入池后自动核验。手动重试优先，与后台核验合计每轮最多 1 个节点。失败约一小时后重试，不影响监控。组合路径由链式池另行自然核验。'));
 }
 showData(root,'采集详情',collection);planning(root,r);diagnosticRaw(root,data);
 }else {const round=data.chain.round;
 fields(root,{探测出口网卡:round?.probeInterface??'待确认',...(round?.error?{采集异常:textValue('error',round.error)}:{})});
 const {chain}=data;
 showData(root,'链式轮次 / 覆盖 / 预算',{round,producer:chain.producer,coverage:chain.evaluation?.coverage,settings:chain.settings,pending:chain.pending,sourceError:chain.sourceError});if(chain.backSelection)showData(root,'后置选择依据',chain.backSelection);diagnosticRaw(root,chain);}};
$('batch').onchange=async()=>{if(!$('batch').value)return;try{const generation=refreshLoop.generation,r=await json('/api/chain?batch='+encodeURIComponent($('batch').value));if(generation!==refreshLoop.generation)return;const root=panel('历史批次 · '+date(r.batch.startedAt));fields(root,{阶段:statusNames[r.batch.phase],开始:date(r.batch.startedAt),结束:date(r.batch.endedAt),组合数:r.batch.targets.length,观察时长小时:r.batch.durationMs/3600000});showData(root,'原始批次评价',r.evaluation);root.append(action('导出此批次 CSV',async()=>download(await (await request('/chain.csv?batch='+r.batch.id)).blob(),'chain-batch.csv')));}catch(e){fail(e);}};
$('more-history').onclick=async()=>{try{const generation=refreshLoop.generation,report=await json('/api/history?before='+state.cursor);if(generation!==refreshLoop.generation)return;const r=report.rotation;state.older.push(...r.logs);state.cursor=r.nextLogCursor;build();}catch(e){fail(e);}};
void refresh();
