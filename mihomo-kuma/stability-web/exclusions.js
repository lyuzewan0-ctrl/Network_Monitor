import {initializeAppearance} from './presentation.mjs';
initializeAppearance();
const $=id=>document.getElementById(id),el=(tag,text)=>{const n=document.createElement(tag);n.textContent=text??'';return n;};
let policy,preview,busy=false,confirming=false;
const withdrawalText=r=>{if(!r.undoRequestedAt)return '旧记录，未请求撤回';return ['ordinary','chain'].map(pool=>{const v=policy.withdrawals?.[pool]?.[r.id];return (pool==='ordinary'?'普通池：':'链式池：')+(v?(v.state==='complete'?'已完成':'执行中')+'，撤回 '+v.decisions.length+' 次'+(v.unavailable.length?'，'+v.unavailable.length+' 项无法恢复（'+v.unavailable.map(x=>(policy.nodes.find(n=>n.key===x.key)?.name??x.key??'历史配置')+'：'+(x.reason==='profile_changed'?'配置已切换':'节点已删除或来源已停用')).join('、')+'）':''):'等待采集轮次结束');}).join('；');};
const date=t=>t==null?'持续至手动结束':new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const local=t=>new Date(t+8*3600000).toISOString().slice(0,19);
const parse=value=>value?Date.parse(value+'+08:00'):NaN;
const errors={INVALID_EXCLUSION:'请检查范围、起止时间及原因；结束时间必须晚于开始时间，且不能填写未来时间。',EXCLUSION_CHANGED:'排除规则已被其他操作修改，请刷新后重新预览。'};
async function request(input){const r=await fetch('/api/exclusions',input?{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)}:{}),data=await r.json();if(!r.ok)throw Error(errors[data.error]??'操作未完成，请刷新后重试。');return data;}
async function run(fn){if(busy)return;busy=true;$('error').hidden=true;document.querySelectorAll('button').forEach(b=>b.disabled=true);try{await fn();}catch(e){$('error').textContent=e.message;$('error').hidden=false;}finally{busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=b.dataset.keepDisabled==='1');}}
function clearPreview(){preview=null;$('preview').hidden=true;}
function choices(){clearPreview();const scope=$('scope').value;$('targets-label').firstChild.textContent=scope==='node'?'选择节点 / 组合（可多选）':'选择来源（可多选）';$('targets-label').hidden=scope==='global';$('targets').required=scope!=='global';$('targets').replaceChildren(...(scope==='source'?policy.sources.map(s=>new Option(s.name,s.id)):policy.nodes.map(n=>new Option(`${n.pool==='ordinary'?'普通':n.pool==='chain'?'链式组合':'链式成员'} · ${n.name}`,n.key))));}
function table(root,headers,rows){const t=el('table'),head=el('thead'),tr=el('tr'),body=el('tbody');headers.forEach(h=>tr.append(el('th',h)));head.append(tr);rows.forEach(values=>{const row=el('tr');values.forEach(v=>{const td=el('td');v instanceof Node?td.append(v):td.textContent=String(v??'—');row.append(td);});body.append(row);});t.append(head,body);root.replaceChildren(t);}
function targetName(r){if(r.scope==='global')return '全部普通及链式监控';return r.targets.map(k=>r.scope==='source'?policy.sources.find(s=>s.id===k)?.name??k:policy.nodes.find(n=>n.key===k)?.name??k).join('、');}
async function load(){policy=await request();
let names=[];try{const response=await fetch('/api/subscriptions');if(response.ok)names=(await response.json()).sources??[];}catch{}
policy.sources=policy.sources.map((source,i)=>({...source,name:names.find(s=>s.id===source.id)?.name??(source.name===source.id?'历史链式来源 '+(i+1):source.name)}));const active=r=>!r.revokedAt&&r.endAt===null;
const ongoing=policy.items.filter(active),past=policy.items.filter(r=>!active(r));
$('empty').hidden=!!ongoing.length;$('rules').hidden=!ongoing.length;
$('past').hidden=!past.length;
$('past').querySelector('summary').textContent='历史排除记录 · '+past.length;
for(const [id,items] of [['rules',ongoing],['past-rules',past]])table($(id),['范围','开始（北京时间）','结束（北京时间）','原因','状态','轮换撤回','创建时间','操作'],items.reverse().map(r=>{const actions=el('div');if(!r.revokedAt){if(r.endAt===null){const b=el('button','结束排除');b.onclick=()=>run(async()=>{await request({action:'end',id:r.id,revision:policy.revision});clearPreview();await load();$('message').textContent='已结束排除；此后新样本参与评价。';});actions.append(b);}const b=el('button','撤销排除');b.onclick=()=>{if(b.dataset.confirm!=='1'){confirming=true;b.dataset.confirm='1';b.textContent='确认撤销（恢复样本评价）';$("message").textContent='撤销后，这段时间仍在保留期内的原始样本将重新用于排名和轮换。已撤回的轮换不会重新执行。请再次点击确认撤销，或刷新取消。';return;}run(async()=>{await request({action:'revoke',id:r.id,revision:policy.revision});confirming=false;clearPreview();await load();$('message').textContent='已撤销排除，原始样本恢复参与评价。';});};actions.append(b);}return [targetName(r),date(r.startAt),date(r.endAt),r.reason,r.revokedAt?'已撤销 · '+date(r.revokedAt):r.endAt===null?'持续排除中':'已结束，历史时段仍排除',withdrawalText(r),date(r.createdAt),actions];}));}
$('scope').onchange=choices;$('form').oninput=clearPreview;$('ongoing').onchange=()=>{$('end').disabled=$('ongoing').checked;$('end').required=!$('ongoing').checked;clearPreview();};
$('form').onsubmit=e=>{e.preventDefault();run(async()=>{const rule={scope:$('scope').value,targets:$('scope').value==='global'?[]:[...$('targets').selectedOptions].map(o=>o.value),startAt:parse($('start').value),endAt:$('ongoing').checked?null:parse($('end').value),reason:$('reason').value};preview=await request({action:'preview',rule});const t=preview.totals,w=preview.withdrawal;$('withdrawal-preview').textContent=`将自动撤回普通池 ${w.ordinary.length} 次、链式池 ${w.chain.length} 次轮入轮出（不限来源，包含依赖这些变更的后续轮换）。保存后由采集服务在轮次边界执行，无需逐项确认。`; $('preview-summary').textContent=`${targetName(preview.rule)} · ${date(rule.startAt)} 至 ${date(rule.endAt)} · 涉及 ${t.nodes} 个监测对象、${t.samples} 条记录（有效成功 ${t.successes} / 有效失败 ${t.failures}），新增排除 ${t.newlyExcluded} 个有效样本。持续事件还会排除后续样本。`;
table($('preview-table'),['对象','监控池','记录数','有效成功','有效失败','新增排除'],preview.affected.map(n=>[n.name,n.pool==='ordinary'?'普通':'链式',n.samples,n.successes,n.failures,n.newlyExcluded]));$('preview').hidden=false;});};
$('save').onclick=()=>run(async()=>{if(!preview)return;await request({action:'create',rule:preview.rule,revision:preview.revision});clearPreview();$('new-exclusion').open=false;$('past').open=true;await load();$('message').textContent='排除时段已保存，相关轮入轮出已提交自动撤回。下方记录会显示执行结果。';});
$('refresh').onclick=()=>run(async()=>{confirming=false;clearPreview();await load();});
$('start').value=local(Date.now()-3600000);$('end').value=local(Date.now());
run(async()=>{await load();choices();await scanEvents();});
setInterval(()=>{if(!busy&&!preview&&!confirming)run(async()=>{await load();});},15000);



async function scanEvents(){
 const result=await request({action:'events'});$('events-note').textContent=result.note+' 最近识别：'+date(result.now)+(result.events.length?'':' · 未发现符合条件的事件。');
 $('events-table').hidden=!result.events.length;
 table($('events-table'),['类型 / 来源','建议开始','建议结束','证据','操作'],result.events.map(event=>{
  const label=event.type==='back_source_failure'?'后置链路集体异常':event.type==='shared_failure'?'多来源共同异常':event.type==='source_paused'?'来源停采':'来源集体失败';
  const sources=event.targets.map(k=>policy.sources.find(s=>s.id===k)?.name??event.sourceNames[0]).join('、');
  const b=el('button',event.alreadyExcluded?'已被排除规则覆盖':'填入排除表单');b.disabled=event.alreadyExcluded;b.dataset.keepDisabled=event.alreadyExcluded?'1':'0';
  b.onclick=()=>{$('new-exclusion').open=true;clearPreview();$('scope').value=event.scope;choices();for(const o of $('targets').options)o.selected=event.targets.includes(o.value);$('start').value=local(event.startAt);$('ongoing').checked=event.endAt===null;$('end').disabled=event.endAt===null;$('end').required=event.endAt!==null;$('end').value=local(event.endAt??Date.now());$('reason').value='疑似异常待确认：'+event.reason;$('message').textContent='已填入建议时段，请核实原因与时间后预览保存。';$('form').scrollIntoView({behavior:'smooth',block:'start'});};
  return [label+(sources?' · '+sources:''),date(event.startAt),event.endAt===null?'恢复尚未确认':date(event.endAt)+(event.recovered?'（已观察到恢复）':'（恢复未确认）'),event.reason+'；最多 '+event.peakFailedNodes+' / '+event.observedNodes+' 个受测节点集中失败；'+event.failedSamples+' 个失败样本；边界精度约5分钟',b];
 }));
}
$('scan-events').onclick=()=>run(scanEvents);
