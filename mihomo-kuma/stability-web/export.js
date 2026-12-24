import {selectionEditor} from './selection-editor.mjs';
import {newSelection} from './selection-tree.mjs';
import {emptyFilter} from './node-filter.mjs';
import {setupTools} from './export-tools.mjs';
export {start,publish,leave,showResult};
const $=id=>document.getElementById(id),E=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
const fields=['allowNewAdmissions','independent','diverse','confirmChanges','perBackLimit','routingMode','scope','window','frontLimit','backLimit','pairLimit','verifiedOnly','templateId','regionFallback','allowExternal'],labels={rules:'分流规则、规则集与业务策略组',dns:'DNS',hosts:'hosts',sniffer:'嗅探',ipv6:'IPv6',geo:'GEO',connections:'兼容连接设置'};
let draft,members=[],previewData,timer,queue=Promise.resolve(),revision=0,dirty=false,generating=false,previewing=false;
const errors={
 EXPORT_FORMAT_LOCKED:'此订阅已发布。若要在节点和完整配置之间切换，请新建独立订阅。',
 EXPORT_RULESET_EMPTY:'规则集 payload 为空或缺失，不能确认规则完整。原快照保留，请检查来源或使用内置智能分流。',
 EXPORT_RULESET_UNSUPPORTED:'含不支持的规则（如 URL 正则、进程名或嵌套引用）。未省略任何条目，原快照保留。可改用内置智能分流。',
 EXPORT_CONFIRM_REQUIRED:'请重新预览并确认当前警告。',
 EXPORT_INVALID_FORMAT:'客户端不支持此格式、版本或链式代理。请检查所选目标。',
 EXPORT_TEMPLATE_DOWNLOAD:'模板或外部规则下载及校验失败。已保留原有快照。',
 EXPORT_PROFILE_INVALID:'请填写 1 到 60 个字符的订阅名称。默认订阅不能改名或删除。',
 EXPORT_PROFILE_DUPLICATE:'当前导出目标下已有同名订阅，请换一个名称。',
 EXPORT_PROFILE_MISSING:'找不到这份订阅，可能已删除或暂时无法读取。请返回默认订阅。',
 EXPORT_PUBLICATION_FAILED:'发布保存失败，订阅继续提供上次成功版本，请稍后重试。',
 EXPORT_GEO_DATA_MISSING:'本机缺少模板所需的 GEO 数据，未自动下载。请提供兼容数据或调整 GEO 规则后再生成。',
 EXPORT_PREVIEW_BLOCKED:'请核对节点筛选、指定出口和风险确认后重新预览。',
 EXPORT_PREVIEW_CHANGED:'订阅、节点或模板已变化。请刷新页面，核对设置后重试。',
 EXPORT_KERNEL_INCOMPATIBLE:'内核校验未通过。请检查目标内核、模板、外部依赖和 GEO 本地数据。上次成功记录保持不变。',
 EXPORT_FREEZE_BLOCKED:'当前范围存在问题，无法固定名单，请先检查预览。',
 EXPORT_TEMPLATE_NOT_COMPLETE:'请选择包含 rules 与 proxy-groups 的完整订阅配置。',
 EXPORT_EVIDENCE_UNAVAILABLE:'暂时无法读取监控数据，请稍后重新预览。',
 EXPORT_NO_PREVIOUS:'暂无可回滚版本，请刷新状态。',
 EXPORT_INVALID_RECORD:'无法核对历史版本，本次未回滚。请检查备份与发布记录。',
 REPORT_WORKER_UNAVAILABLE:'预览计算暂时不可用，请重试。',
 SUBSCRIPTION_SERVICE_UNAVAILABLE:'订阅服务暂时无法连接，请稍后重试。',
 SUBSCRIPTION_OPERATION_FAILED:'操作失败，请检查设置并刷新状态后重试。',
 ANALYSIS_UNAVAILABLE:'服务暂时不可用或请求超时，请稍后重新预览。',
 EXPORT_INVALID_SETTINGS:'请检查设置。健康检查地址须为无账号密码的 HTTP 或 HTTPS 地址，最高权重应大于最低权重，步长不能超过两者之差。也请检查数量上限、端口及控制密钥。',
 EXPORT_REQUEST_TIMEOUT:'请求超时。请先刷新状态确认本次是否发布成功，再决定是否重试。',
 EXPORT_SOURCE_UNAVAILABLE:'订阅来源暂不可用。请检查订阅管理中的更新状态。',
 EXPORT_TARGET_UNAVAILABLE:'此目标未能恢复。请检查本机发布记录、令牌密文与文件权限，在原后台会话恢复后重启订阅服务。',
 EXPORT_TEMPLATES_UNAVAILABLE:'共享模板库暂不可用。请核对本机导出设置密文和文件权限。',
 EXPORT_EXIT_CHANGED:'已核验的出口 IP 发生变化，已阻止自动替换。请重新预览并核对后置。',
 EXPORT_NOT_GENERATED:'请先为当前目标手动生成并发布一次。',
 PROBE_BINARY_INVALID:'探测内核不存在或文件校验失败，请检查安装路径与版本。',
 PROBE_KERNEL_INVALID:'请选择受支持的探测内核。',
 PROBE_CHOICE_UNAVAILABLE:'无法读取探测设置，请检查文件权限或重新应用设置。'
};
// A target owns this document and its queued saves for its entire lifetime.
const params=new URLSearchParams(location.search);
const target=params.get('target')??'mihomo';
let capability,registry,tools,editVersion;
const extended=!['mihomo','concord'].includes(target);
const ordinary=new URLSearchParams(location.search).get('kind')==='ordinary';
const profileParams=new URLSearchParams(location.search).getAll('profile');
let profileId=profileParams[0]??'';
const creating=params.has('new');
let pending=creating,initial,showingResult=false;
let profileName='';
const editorURL=()=>'/chain-export?target='+target+'&kind='+(ordinary?'ordinary':'chain')+(profileId?'&profile='+profileId:'')+'&edit=1';
let ordinaryUI;
const concord=target==='concord';let clientName=concord?'FlClash':'Clash Verge';
const kernelName=k=>({concord:'Concord',mihomo:'Mihomo'})[k]??'未知';
const time=at=>at?new Date(at).toLocaleString('zh-CN',{hour12:false}):'—';
const defaultFile=ordinary?'network-monitor-ordinary-'+target+'.yaml':concord?'network-monitor-concord.yaml':'network-monitor-chain.yaml';
let filename=profileId&&/^[0-9a-f]{24}$/.test(profileId)?defaultFile.replace('.yaml','-'+profileId+'.yaml'):defaultFile;
const restartHint='请在原后台会话更新并重启 Web 与订阅服务，才能使用双目标发布。';
let supported=false,initialized=false;
// Old servers ignore a target in the body. Never POST a Concord operation
// to the single-client endpoint, including on pagehide after a downgrade.
const routeURL=route=>'/api/subscriptions/'+(ordinary&&route!=='probe-kernel'?'ordinary/':'')+(concord?'concord/':'')+
 (profileId&&route!=='probe-kernel'?'profiles/'+profileId+'/':'')+route+(extended&&route!=='probe-kernel'?'?target='+encodeURIComponent(target):'');
function postOptions(value){
 return {method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(supported?{...value,target}:value)};
}
async function api(route,value){
 if(route!=='export-state'&&(!initialized||concord&&!supported))throw Error(restartHint);
 if(pending&&route==='export-draft'){
  // Never write a new recipe to an existing default profile.
  const created=await (await api('export-profiles',{action:'create'})).json();
  if(!/^[0-9a-f]{24}$/.test(created.id)||!created.editVersion)throw Error(restartHint);
  profileId=created.id;editVersion=created.editVersion;pending=false;
  history.replaceState(null,'',editorURL());
 }
 if(pending&&route==='export-preview')value={...value,recommended:true};
 else if(route==='export-preview')value={...value,editVersion};
 const guarded=['export-draft','export-automation','export-rollback'].includes(route);
 const r=await fetch(routeURL(route),value===undefined?{}:postOptions(guarded?{...value,editVersion}:value));
 if(!r.ok){
  if(extended&&r.status===400&&route==='export-state')throw Error('未知目标或不支持此链式组合，请使用普通代理或已验证的完整配置。');
  if((ordinary||concord)&&r.status===404&&route==='export-state')throw Error(restartHint);
  let code;try{code=(await r.json()).error;}catch{}
  throw Object.assign(Error(errors[code]??'操作未完成。请重新预览后重试。若连接中断，请先刷新页面确认上次生成记录。'),{code});
 }
 if(guarded){
  const state=await r.json();
  editVersion=state.editVersion;
  return {json:async()=>state};
 }
 return r;
}
async function loadState(){
 if(params.getAll('target').length>1||!target||params.getAll('kind').length>1||params.has('kind')&&!['ordinary','chain'].includes(params.get('kind')))throw Error('无效的导出目标');
 if(profileParams.length&&(profileParams.length!==1||!/^[0-9a-f]{24}$/.test(profileId)))throw Error(errors.EXPORT_PROFILE_MISSING);
 const state=await (await api('export-state')).json();
 if(pending){
  if(!state.recommended||!state.recommendedSchedule)throw Error(restartHint);
  Object.assign(state,{settings:state.recommended,lastAt:null,previousAt:null,hasDraft:false,lastSettings:null,automation:state.recommendedSchedule});
 }
 if((state.profileId??'')!==profileId)throw Error(restartHint);
 if(!!state.ordinary!==ordinary)throw Error(restartHint);
 if(state.target!==target&&(extended||concord||supported||state.target!=null))throw Error(restartHint);
 return state;
}
const fail=e=>{
 $('error').textContent=e.message;
 $('actionError').textContent=e.message;
 $('error').scrollIntoView?.({block:'nearest'});
};
function invalidate(){
 // Keep per-exit +/- controls available for multiple changes in one edit.
 if(!$('previewBody').contains?.(document.activeElement))$('previewBody').hidden=true;
 $('pinStatus').textContent='';
 $('actionStatus').textContent='设置已修改，发布时将自动重新检查。';
 $('actionError').textContent='';dirty=true;revision++;
 previewData=null;$('status').textContent='';
}
const policyTypes={
 select:['手动选择','逐个指定组内使用的前置路径。'],
 fallback:['Fallback · 故障切换','按预览顺序选择可用路径。首选前置失效时，自动尝试同组的下一条路径。'],
 'url-test':['URL-Test · 延迟优选','根据实时延迟选择路径。容差可以减少延迟轻微变化时的切换。'],
 'load-balance':['Load-Balance · 负载均衡','按照所选算法在可用前置路径间分配连接。'],
 smart:['Smart · 智能调度','Concord 综合实时表现和长期权重选择路径。同等条件下，较高权重的路径优先。']
};
const policyKeys=['type','url','interval','timeout','tolerance','strategy','minWeight','maxWeight','weightStep'];
function addPolicyOptions(el){
 for(const [type,[label]] of Object.entries(policyTypes))if(capability?capability.policies.includes(type):type!=='smart'||concord)el.add(new Option(label,type));
}
const modes={'per-back':'chooseGrouped',free:'chooseFree','fixed-paths':'choosePairs'};
let snapshot=null,treeUI,inventoryTimer;
const expanded=new Set();
function modeControls(){
 if(ordinary){
  for(const id of ['legacyRecipe','legacyRoute','scopeField','legacyLimits','legacyHelp','verifiedField','pins','snapshotRules',
   'legacyOverrides','groupScopeField','groupDefault','freeFrontField','freeBackField','manualTools'])$(id).hidden=true;
  for(const id of ['modePicker','guide','ordinaryLimitField','ordinarySortField','ordinarySearchField','ordinaryOptions'])$(id).hidden=false;
  $('limitTitle').textContent='恢复设置';
  $('regionFallback').querySelector('option').textContent='节点选择组';
  ordinaryUI.controls();
  for(const id of ['globalGroup','regionGroups'])$(id).closest('label').hidden=!!(capability?.nodes||capability?.single);
  return;
 }
 const available=supported&&typeof draft.guided==='boolean';
 const guided=available&&draft.guided,mode=$('routingMode').value;
 const grouped=guided&&mode==='per-back',free=guided&&mode==='free',pairs=guided&&mode==='fixed-paths';
 $('modePicker').hidden=!available||!!capability?.single;
 $('chooseFree').disabled=$('choosePairs').disabled=(draft.scene==='fixed'||draft.exitMode==='fixed');
 $('chooseFree').hidden=!!capability?.experimental&&!['mihomo','stash','sing-box'].includes(capability.validator);
 for(const [key,id] of Object.entries(modes))$(id).setAttribute('aria-pressed',String((!treeUI||!draft.tree)&&guided&&key===mode));
 $('legacyRecipe').hidden=!available||guided;
 $('legacyRecipe').textContent='正在沿用原有配置（'+({'per-back':'按后置分组',free:'自由搭配','fixed-paths':'固定组合'})[mode]+'）。选择上方方式可改用简化设置，只修改草稿。';
 $('guide').hidden=!guided;
 $('legacyRoute').hidden=available;
 $('scopeField').hidden=guided&&!free;
 $('legacyLimits').hidden=$('legacyHelp').hidden=$('pinHelp').hidden=guided;
 $('legacyPreference').hidden=$('legacyGroupSize').hidden=$('legacyOverrides').hidden=guided;
 $('preferenceTitle').hidden=$('legacyGroupHelp').hidden=guided;
 $('limitTitle').textContent=guided?'核验与恢复':'原有筛选与数量';
 $('pinFrontCard').hidden=$('pinBackCard').hidden=$('memberPicker').hidden=pairs;
 $('pickerTitle').textContent=pairs?'指定前置与后置':'固定前置、后置或指定组合';
 $('manualTools').hidden=!pairs;
 $('groupScopeField').hidden=!grouped||(draft.scene==='fixed'||draft.exitMode==='fixed');
 $('groupDefault').hidden=!grouped||!!capability?.single;
 $('groupWindow').hidden=pairs;
 $('freeFrontField').hidden=$('freeBackField').hidden=!free;
 $('exitEditor').hidden=free;
 $('groupScope').value=draft.groupScope??'all';
 for(const [id,field] of Object.entries({freeFront:'frontLimit',freeBack:'backLimit',groupSize:'perBackLimit',rankWindow:'window'}))$(id).value=$(field).value;
}
function chooseMode(mode){
 if(!draft.tree&&draft.guided&&draft.routingMode===mode)return;
 const s=collect();
 s.tree=null;
 // Explicit combinations are never converted into a list of interchangeable fronts.
 if(mode==='fixed-paths'){
  if(!s.fixedPairs.length)s.fixedPairs=[...s.pinPairs];
  if(!s.fixedPairs.length&&!s.guided&&s.routingMode==='fixed-paths')s.fixedPairs=snapshot?.selected.map(n=>n.id)??[];
 }
 if(mode==='free'&&s.routingMode!=='free')s.scope='pool-first';
 s.guided=true;s.routingMode=mode;s.independent=mode==='per-back';
 s.mode=mode==='fixed-paths'?'fixed':'follow';
 if(s.independent)s.scope='pool';
 const secret=$('secret').value;if(secret)delete s.local.secret;
 fill(s);$('secret').value=secret;renderMembers();changed();
}
function toggleMember(list,id,include){
 draft[list]=draft[list].filter(k=>k!==id);
 if(include)draft[list].push(id);
}
function pathAction(path,action){
 if(action==='include'||action==='remove'){
  toggleMember('fixedPairs',path.id,action==='include');
  if(action==='include')toggleMember('excludePairs',path.id,false);
 }else{
  toggleMember('pinPairs',path.id,action==='pin');
  toggleMember('excludePairs',path.id,action==='exclude');
 }
 changed();renderOverrides();
}
function renderEditor(p,updated=false){
 if(treeUI?.render(p))return;
 if(!$('rankDetails').open)return;
 if(ordinary)return ordinaryUI.render(p,updated);
 const s=draft;
 if(!s.guided||!supported)return;
 const grouped=s.routingMode==='per-back',free=s.routingMode==='free';
 const editor=$('exitEditor'),hint=$('recipeHint'),count=$('recipeCount');
 const names=new Map(members.map(n=>[n.key,n.name]));
 const totals=p?.counts;
 count.textContent=updated&&totals?'预计导出 '+totals.backs+' 个后置 · '+totals.fronts+' 个前置 · '+totals.pairs+' 条组合':'待重新预览';
 if(free){
  const n=Number($('frontLimit').value)*Number($('backLimit').value);
  if(!updated)count.textContent='最多 '+n+' 条组合';
  hint.textContent=n>1000?'最多支持 1000 条组合，请减少前置或后置数量。':'前置 × 后置 = 组合数。仅保留能够完整交叉搭配的名单，其中可能包含未经监控的路径。';
  return;
 }
 if(!p){editor.textContent='正在读取链式监控…';return;}
 const paths=p.monitoredPaths??[],pins=new Set(p.monitorPins??[]);
 const selected=new Set(p.selected.map(n=>n.id));
 const stats=new Map((p.monitoredBacks??[]).map(n=>[n.key,n]));
 const locked=s.scene==='fixed'||s.exitMode==='fixed';
 const chosen=new Set(locked?[s.fixedBack]:s.groupScope==='custom'?s.selectedBacks:s.groupScope==='pinned'?pins:stats.keys());
 const hard=new Set([...s.pinBacks,...s.pinPairs.map(id=>id.split('::')[1])]);
 const included=k=>!s.excludeBacks.includes(k)&&(chosen.has(k)||!locked&&hard.has(k));
 const fixed=new Set(s.fixedPairs);
 const keys=new Set([...stats.keys(),...pins,...(grouped?[...hard,...(s.groupScope==='custom'?s.selectedBacks:[])]:s.fixedPairs.map(id=>id.split('::')[1]))]);
 const rows=[...paths];
 if(!grouped)for(const id of fixed)if(!rows.some(n=>n.id===id)){
  const [frontKey,backKey]=id.split('::');rows.push({frontKey,backKey,id,unmonitored:true});
 }
 hint.textContent=grouped?({all:'预览或自动发布时，按每个在监后置分别选前置。',pinned:'每次读取监控中固定的后置和固定组合所在组。取消固定后，下次更新移除。',custom:'仅优选勾选的后置。'}[s.groupScope]+
  ' 只使用有正式成绩的在监组合。'+(p.monitoredPaths?.some(n=>n.awaitingRotation)&&!$('allowNewAdmissions').checked?' 待轮换的组合暂不优选。':'')+(s.groupScope!=='custom'?' 勾选调整会切换为自定义。':'')+(hard.size?' 手动固定的成员额外保留，可在下方解除。':'')):'展开后置勾选具体组合，名单不会随监控池轮换。';
 if(locked)hint.textContent=capability?.single?'每轮根据正式成绩选一条完整路径。客户端更新前，失效连接将被阻断。':'在上方指定后置。仅在该后置内按正式成绩选前置，切换后置需要重新预览。';
 if(!grouped&&!updated)count.textContent='已指定 '+fixed.size+' 条组合';
 editor.replaceChildren();
 if(!keys.size){editor.append(E('p','暂时没有在监组合。请在链式监控中添加后置。'));return;}
 const header=E('div');header.className='recipe-row recipe-head';
 for(const name of (grouped?['导出','后置节点','在监 / 可选','导出上限','优选依据','切换策略','入选']:['后置节点','在监','已指定']))header.append(E('span',name));
 if(!grouped)header.className+=' exact';
 editor.append(header);
 for(const [index,key] of [...keys].entries()){
  const name=names.get(key)??'已缺失的后置',info=stats.get(key),group=rows.filter(n=>n.backKey===key);
  const line=E('div');line.className='recipe-row'+(grouped?'':' exact');
  const body=E('div');body.className='recipe-paths';body.hidden=!expanded.has(key);
  const title=button(name,()=>{
   body.hidden=!body.hidden;
   if(body.hidden)expanded.delete(key);else expanded.add(key);
   title.setAttribute('aria-expanded',String(!body.hidden));
   if(!body.hidden){
    renderEditor(p,updated);
    $('exitEditor').querySelectorAll?.('.recipe-name')[index]?.focus({preventScroll:true});
   }
  });
  title.className='recipe-name';title.title=name;title.setAttribute('aria-expanded',String(!body.hidden));
  if(grouped){
   const check=E('input');check.type='checkbox';check.checked=included(key);check.disabled=locked||hard.has(key);
   check.setAttribute('aria-label','导出 '+name);
   if(check.disabled)check.title=locked?'仅在上方指定后置':'请先在手动固定与排除中解除固定';
   check.onchange=()=>{
    if(s.groupScope!=='custom'){
     s.selectedBacks=[...keys].filter(k=>included(k)&&!hard.has(k));
     $('groupScope').value=s.groupScope='custom';
    }
    toggleMember('selectedBacks',key,check.checked);
    if(check.checked)toggleMember('excludeBacks',key,false);
    changed();renderOverrides();
   };
   const rule=s.pathRules[key],limit=rule?.limit??Number($('perBackLimit').value);
   const step=E('div');step.className='recipe-step';
   const adjust=delta=>{
    const n=limit+delta;if(n<1||n>100)return;
    s.pathRules[key]={by:rule?.by??'risk',limit:n};changed();
   };
   for(const delta of [-1,1]){
    const btn=button(delta<0?'−':'＋',()=>adjust(delta));
    btn.setAttribute('aria-label',name+(delta<0?' 减少':' 增加')+'导出名额');
    btn.disabled=!!capability?.single||!check.checked||(delta<0?limit<=1:limit>=100);
    if(delta===1)step.append(E('strong',limit));
    step.append(btn);
   }
   const by=E('select');by.add(new Option('稳定优先','risk'));by.add(new Option('低延迟优先','latency'));
   by.value=rule?.by??'risk';by.setAttribute('aria-label',name+' 的排序');
   by.onchange=()=>{s.pathRules[key]={...rule,by:by.value};changed();};
   const policy=E('select');policy.add(new Option('跟随默认',''));addPolicyOptions(policy);
   policy.setAttribute('aria-label',name+' 的切换策略');policy.value=s.policy.overrides[key]??'';
   policy.onchange=()=>{
    if(policy.value)s.policy.overrides[key]=policy.value;else delete s.policy.overrides[key];
    showPolicy();changed();
   };
   by.disabled=policy.disabled=!check.checked;
   line.append(check,title,E('span',(info?.count??0)+' / '+group.filter(n=>(n.qualified??n.eligible)&&(!n.awaitingRotation||$('allowNewAdmissions').checked)).length),step,by,policy,E('b',updated?group.filter(n=>selected.has(n.id)).length:'—'));
   if(rule)body.append(button('恢复默认数量和排序',()=>{delete s.pathRules[key];changed();}));
  }else line.append(title,E('span',info?.count??0),E('b',group.filter(n=>fixed.has(n.id)).length));
  if(!expanded.has(key)){
   editor.append(line,body);
   continue;
  }
  if(!group.length)body.append(E('p','暂无在监路径'));
  else table(body,['前置节点','状态','风险分','P95','失败率','操作'],group.sort((a,b)=>Number(selected.has(b.id))-Number(selected.has(a.id))).map(n=>{
   const waiting=n.awaitingRotation&&grouped&&!$('allowNewAdmissions').checked;
   const state=updated&&selected.has(n.id)?(n.awaitingRotation?'入选 · 新入监':'入选'):n.unmonitored?'未在监':waiting?'待轮换':!(n.qualified??n.eligible)?'观察中':'达标';
   const actions=E('div');actions.className='recipe-actions';
   if(grouped){
    const pinned=s.pinPairs.includes(n.id),excluded=s.excludePairs.includes(n.id);
    const pin=button(pinned?'取消固定':'固定',()=>pathAction(n,pinned?'auto':'pin'));
    pin.disabled=!pinned&&(!included(key)||!(n.qualified??n.eligible));
    actions.append(pin,button(excluded?'取消排除':'排除',()=>pathAction(n,excluded?'auto':'exclude')));
   }else{
    const use=E('input');use.type='checkbox';use.checked=fixed.has(n.id);
    use.setAttribute('aria-label','指定 '+names.get(n.frontKey)+' → '+name);
    use.onchange=()=>pathAction(n,use.checked?'include':'remove');actions.append(use);
   }
   return [names.get(n.frontKey)??'已缺失的前置',state,n.riskScore?.toFixed(2),n.p95==null?'—':n.p95+' ms',n.failureRate==null?'—':(n.failureRate*100).toFixed(1)+'%',actions];
  }));
  editor.append(line,body);
 }
}

function showPolicy(){
 const mode=$('routingMode').value, policy=draft.policy;
 $('admissionOptions').hidden=typeof draft.allowNewAdmissions!=='boolean'||draft.mode==='fixed'||!ordinary&&mode!=='per-back';
 $('admissionHint').textContent=(ordinary?'默认只优选上次常规轮换前已在监的节点。':'各后置单独计算，默认只优选本组上次常规轮换前已在监的组合。')+'首次轮换前按原成绩规则筛选。开启后仍须符合原有条件。';
 $('routingNote').textContent={
  'fixed-paths':'每个“前置 → 出口”保持预览中的具体拨号关系，切换路径需要手动选取。',
  'free':'先选前置，再选出口。切换前置会影响所有出口的新连接。仅当交叉组合全部入选时可用。',
  'per-back':'每个后置单独成组，组内只切换前置。要自动切换，每组至少需要两条路径。后置本身的出口 IP 仍可能变化，可启用“仅有效路径核验组合”缩小范围。'
 }[mode];
 if(ordinary)$('routingNote').textContent=capability?.nodes?'根据监控成绩筛选，客户端负责分流和 DNS。':'节点选择始终列出全部入选节点。关闭优选组可减少客户端健康检查。下载统计采用所选测速窗口。';
 $('policyPanel').hidden=ordinary?!draft.globalGroup&&!draft.regionGroups:mode!=='per-back'||!policy;
 $('policyPanel').hidden=capability?.nodes||$('policyPanel').hidden;
 $('policyChoice').hidden=$('policyPanel').hidden||!!capability?.single;
 $('preferenceControls').hidden=ordinary||typeof draft.independent!=='boolean';
 $('preferenceNotice').hidden=ordinary||!$('preferenceControls').hidden;
 $('pathOptions').hidden=!$('independent').checked;
 if($('policyPanel').hidden)return;
 const type=$('policy-type').value,types=[type,...Object.values(policy.overrides)];
 $('policyHint').textContent=ordinary?policyTypes[type][1].replaceAll('前置路径','节点').replaceAll('前置','节点').replaceAll('路径','节点'):policyTypes[type][1];
 $('overrideTitle').textContent='单独设置后置策略与前置优选 · '+(types.length-1)+' 项';
 const visible={checks:types.some(t=>t!=='select'),tolerance:types.some(t=>t==='url-test'||t==='smart'),balance:types.includes('load-balance')};
 for(const el of document.querySelectorAll('[data-policy]'))el.hidden=!visible[el.dataset.policy];
}
function renderPolicyOverrides(){
 const root=$('policyOverrides');root.replaceChildren();
 if(ordinary||!draft.policy||draft.guided||!$('legacyOverrides').open)return;
 const overrides=draft.policy.overrides;
 const backs=new Map(members.filter(n=>n.kind==='back').map(n=>[n.key,n]));
 for(const key of Object.keys(overrides))if(!backs.has(key))backs.set(key,{name:'已缺失的后置',source:'—',status:'失效'});
 if(!backs.size){root.textContent='暂无后置。请先在订阅管理中更新后置来源。';return;}
 const individual=$('independent').checked;
 table(root,['后置','来源','状态','使用策略',...(individual?['上限','优选依据']:[])],[...backs].map(([key,n])=>{
  const el=E('select');el.add(new Option('跟随默认策略',''));addPolicyOptions(el);
  el.setAttribute('aria-label',n.name+' 的策略');
  el.value=overrides[key]??'';
  el.onchange=()=>{
   if(el.value)overrides[key]=el.value;else delete overrides[key];
   showPolicy();changed();
  };
  if(!individual)return [n.name,n.source,n.status,el];
  const limit=E('input'),by=E('select'),rule=draft.pathRules?.[key];
  limit.type='number';limit.min=1;limit.max=100;limit.placeholder='默认';limit.value=rule?.limit??'';
  limit.setAttribute('aria-label',n.name+' 的前置上限');
  by.add(new Option('稳定优先','risk'));by.add(new Option('低延迟优先','latency'));
  by.value=rule?.by??'risk';by.setAttribute('aria-label',n.name+' 的优选依据');
  limit.onchange=by.onchange=()=>{
   draft.pathRules??={};
   if(!limit.value&&by.value==='risk')delete draft.pathRules[key];
   else draft.pathRules[key]={limit:Number(limit.value||$('perBackLimit').value),by:by.value};
   changed();
  };
  return [n.name,n.source,n.status,el,limit,by];
 }));
}
function collect(){
 const value=structuredClone(draft);
 if(capability)value.format=$('outputFormat').value;
 for(const k of fields){if(ordinary&&k==='confirmChanges'||!Object.hasOwn(draft,k))continue;const el=$(k);value[k]=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value;}
 if(ordinary)value.routingMode='ordinary';
 if(value.policy&&(ordinary||value.routingMode==='per-back')){
  for(const key of policyKeys){
   const el=$('policy-'+key);
   if(!el.closest('label').hidden)value.policy[key]=el.type==='number'?el.valueAsNumber:el.value.trim();
  }
 }
 for(const k of Object.keys(labels))value.inherit[k]=$('inherit-'+k).checked;
 value.local={...value.local,port:Number($('port').value),allowLan:$('allowLan').checked,controller:$('controller').value,tun:$('tun').checked};
 if($('secret').value)value.local.secret=$('secret').value;
 return value;
}
function save(){
 clearTimeout(timer);
 const value=collect(),savedRevision=revision;
 queue=queue.catch(()=>{}).then(()=>api('export-draft',{settings:value})).then(()=>{
  if(savedRevision!==revision)return;
  // Keep override callbacks bound to their original object, retain only valid
  // policy values for fields that later become hidden.
  if(value.policy)for(const key of policyKeys)draft.policy[key]=value.policy[key];
  dirty=false;
  $('error').textContent='';$('actionError').textContent='';
 });
 return queue;
}
function activeOverride(key){
 if(key==='fixedPairs')return draft.mode==='fixed';
 return !(draft.guided&&draft.mode==='fixed'&&key.startsWith('pin'));
}
function summarize(){
 const count=Object.keys(labels).filter(k=>$('inherit-'+k).checked).length;
 const template=!!$('templateId').value;
 $('templateOptions').hidden=!template;
 const total=Object.keys(labels).length;
 const inherited=count===total?'全部继承':'已自定义 '+count+'/'+total;
 $('inheritSummary').textContent=inherited;
 $('limitsSummary').textContent=[$('mode').value==='fixed'?'固定名单':'自动更新',
   '前置 '+$('frontLimit').value+' · 后置 '+$('backLimit').value+' · 组合 '+$('pairLimit').value,
   $('verifiedOnly').checked?'仅限已核验':''].filter(Boolean).join(' · ');
 if(ordinary)$('limitsSummary').textContent='';
 else if(draft.guided)$('limitsSummary').textContent=$('verifiedOnly').checked?'仅限已核验':'';
 const pins=Object.keys(overrideNames).reduce((n,k)=>n+(activeOverride(k)?draft[k].length:0),0);
 $('pinSummary').textContent=pins?pins+' 项':'未设置';
 updateSummaries();
}
function updateSummaries(){
 const s=draft,manual=s.selectionMode==='manual',grouped=s.routingMode==='per-back';
 const windowName={'6h':'6 小时','24h':'24 小时','1week':'一周'}[$('window').value];
 const selection=ordinary?(manual?'指定 '+s.manualNodes.length+' 个节点':s.selectionMode==='global'?'全局优选':'普通监控池 · 按地区优选'):
  s.exitMode==='fixed'?'固定后置':s.groupScope==='custom'?'指定 '+s.selectedBacks.length+' 个后置':s.groupScope==='pinned'?'已固定的后置':s.scope==='pool'?'链式监控池':'按范围选择';
 if(!treeUI||!s.tree)$('nodesSummary').textContent=selection+(manual||s.mode==='fixed'?'':' · '+windowName);
 $('combinations').hidden=!!capability?.single&&!ordinary;
 $('combinationsSummary').textContent=s.tree?'独立优选':grouped?'按后置优选 · 每组 '+$('perBackLimit').value+' 个前置':s.routingMode==='free'?'自由搭配':'指定组合';
 $('templates').hidden=!!capability?.nodes;
 $('templatesSummary').textContent=$('scene').selectedOptions?.[0]?.text??'';
 $('strategy').hidden=$('policyChoice').hidden&&$('policyPanel').hidden;
 $('strategySummary').textContent=policyTypes[$('policy-type').value]?.[0]??'手动选择';
 $('updatesSummary').textContent=$('autoEnabled').checked?'每 '+$('autoInterval').value+' 分钟':'手动更新';
 $('moreSummary').textContent=capability?.nodes?'仅节点 · 配置预览':'DNS · 导出格式 · 配置预览';
 $('rankDetails').hidden=!ordinary&&(!s.guided||s.routingMode==='free');
 if(!ordinary&&(!treeUI||!s.tree))$('rankTitle').textContent='各后置独立设置、排名与组合明细';
}
function changed(){
 clearTimeout(timer);summarize();invalidate();renderEditor(snapshot);
 timer=setTimeout(()=>save().catch(fail),500);
}
function fill(s){
 draft=structuredClone(s);
 if(capability)displayFormat(s.format);
 for(const k of fields){if($(k).type==='checkbox')$(k).checked=s[k];else $(k).value=s[k];}
 $('mode').value=s.mode;
 for(const k of Object.keys(labels))$('inherit-'+k).checked=s.inherit[k];
 for(const k of ['port','controller'])$(k).value=s.local[k];
 for(const k of ['allowLan','tun'])$(k).checked=s.local[k];
 $('secret').value='';$('secret').placeholder=s.local.secretConfigured?'已保存，留空保留':'控制接口启用时必须填写';
 if(s.policy)for(const key of policyKeys)$('policy-'+key).value=s.policy[key];
 modeControls();showPolicy();renderPolicyOverrides();tools?.render();summarize();renderEditor(snapshot);
}
function templates(list){if(tools)return tools.renderLibrary(list);$('templateId').replaceChildren(new Option('简洁模式',''));for(const t of list)$('templateId').add(new Option(t.name+' · '+new Date(t.updatedAt).toLocaleString('zh-CN'),t.id));}
function table(parent,cols,rows){const box=E('div');box.className='table-scroll';const t=E('table'),head=E('tr');for(const c of cols)head.append(E('th',c));const thead=E('thead');thead.append(head);t.append(thead);const body=E('tbody');for(const row of rows){const tr=E('tr');for(const value of row){const td=E('td');td.append(value instanceof Node?value:document.createTextNode(String(value??'—')));tr.append(td);}body.append(tr);}t.append(body);box.append(t);parent.append(box);}
function button(text,fn){const b=E('button',text);b.onclick=()=>Promise.resolve().then(fn).catch(fail);return b;}
function updatePinControls(){
 $('addFront').disabled=previewing||generating||!$('pinFront').value;
 $('addBack').disabled=previewing||generating||!$('pinBack').value;
 $('addPair').disabled=previewing||generating||!$('pairFront').value||!$('pairBack').value;
}
function renderPinControls(){
 for(const [id,kind]of [['pinFront','front'],['pinBack','back'],['pairFront','front'],['pairBack','back']]){
  renderPinOptions(id,kind);
 }
 $('pinModeNote').hidden=draft.guided||draft.mode!=='fixed';updatePinControls();
}
function renderPinOptions(id,kind){
 const select=$(id),old=select.value,all=members.filter(n=>n.kind===kind),role=kind==='front'?'前置':'后置';
 const terms=$(id+'Search').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
 const nodes=all.filter(n=>terms.every(term=>(n.name+' '+n.source).toLocaleLowerCase().includes(term)));
 select.replaceChildren(new Option(nodes.length?'请选择'+role:all.length?'没有匹配节点，请调整关键词':'暂无'+role+'，请检查订阅来源',''));
 for(const n of nodes){const label=n.name+' · '+n.source+(n.available?'':'（'+n.status+'）'),option=new Option(label,n.key);option.title=label;option.disabled=!n.available;select.add(option);}
 select.value=nodes.some(n=>n.key===old&&n.available)?old:'';
 $(id+'Matches').textContent=`匹配 ${nodes.length} / ${all.length} 个${role}`+(old&&!select.value?'；原选择不再匹配，请重新选择':'');
}
function pinMember(kind){
 const front=kind==='front',id=$(front?'pinFront':'pinBack').value,n=members.find(n=>n.key===id&&n.kind===kind&&n.available);if(!n)return;
 const axis=front?'Fronts':'Backs';draft['exclude'+axis]=draft['exclude'+axis].filter(k=>k!==id);
 if(!draft['pin'+axis].includes(id))draft['pin'+axis].push(id);
 changed();renderMembers();$('pinStatus').textContent='已固定'+(front?'前置':'后置')+'：'+n.name+'。'+(draft.mode==='fixed'?'当前名单已冻结；自动搭配请改用“跟随范围自动更新”。':'搭档按当前范围自动选择；请预览确认。');
}
function renderMembers(){if(ordinary||!$('pins').open)return;const search=$('memberSearch').value.toLowerCase(),root=$('members');root.replaceChildren();const rows=members.filter(n=>(n.name+' '+n.source).toLowerCase().includes(search)).map(n=>{
 const axis=n.kind==='front'?'Fronts':'Backs',select=E('select');for(const [v,label]of [['auto','自动'],['pin','固定'],['exclude','排除']])select.add(new Option(label,v));select.value=draft['exclude'+axis].includes(n.key)?'exclude':draft['pin'+axis].includes(n.key)?'pin':'auto';select.setAttribute('aria-label',n.name+' 导出选择');select.onchange=()=>{for(const prefix of ['pin','exclude'])draft[prefix+axis]=draft[prefix+axis].filter(k=>k!==n.key);if(select.value!=='auto')draft[select.value+axis].push(n.key);changed();renderOverrides();};return [n.kind==='front'?'前置':'后置',n.name,n.source,n.status,n.ordinaryMonitored?'普通池前置已监测':n.chainMonitored?'链式池成员':'候选',select];});table(root,['用途','名称','来源','可用状态','监测状态','选择'],rows);
 renderPinControls();renderOverrides();}
const overrideNames={pinFronts:'固定前置',pinBacks:'固定后置',excludeFronts:'排除前置',excludeBacks:'排除后置',pinPairs:'固定组合',excludePairs:'排除组合',fixedPairs:'固定名单'};
function readablePinErrors(messages){
 const prefixes=['固定成员缺失、失效或停用：','固定成员无法在当前额度、排除或核验条件下组成路径：','固定组合成员已缺失：'];
 const missing=new Set(),result=[];
 for(const message of messages){
  const prefix=prefixes.find(p=>typeof message==='string'&&message.startsWith(p));
  if(!prefix){result.push(message);continue;}
  const id=message.slice(prefix.length),pair=prefix===prefixes[2];
  const keys=pair?['pinPairs',...(draft.mode==='fixed'?['fixedPairs']:[])]:['pinFronts','pinBacks'];
  const key=keys.find(k=>draft[k].includes(id));
  if(!key||(!pair&&members.some(n=>n.key===id))){result.push(message);continue;}
  // One missing pin can trigger both availability and allocation errors.
  if(missing.has(id))continue;
  missing.add(id);
  result.push(`“${overrideNames[key]}”第 ${draft[key].indexOf(id)+1} 项缺少订阅成员，无法组成路径。请在“手动固定与排除”中核对，或更新订阅后重新预览。`);
 }
 return result;
}
function renderOverrides(){
 const root=$('overrides');root.replaceChildren();
 const byKey=new Map(members.map(n=>[n.key,n]));
 for(const [key,label] of Object.entries(overrideNames)){
  if(!activeOverride(key)||!draft[key].length)continue;
  const group=E('details');group.append(E('summary',label+' · '+draft[key].length));
  for(const [index,id] of draft[key].entries()){
   const parts=id.split('::'),missing=parts.filter(k=>!byKey.has(k));
   const text=parts.map(k=>byKey.get(k)?.name??'缺失成员').join(' → ');
   const line=E('div',(index+1)+'. '+text+' ');
   line.append(button('移除',()=>{draft[key]=draft[key].filter(k=>k!==id);changed();renderMembers();}));
   if(missing.length){
    const detail=E('details');detail.append(E('summary','查看缺失成员编号'),E('code',missing.join(' / ')));
    line.append(detail);
   }
   group.append(line);
  }
  root.append(group);
 }
}
function list(root,title,values,css){if(!values?.length)return;const d=E('details');d.open=css==='errors';d.append(E('summary',title+' · '+values.length));if(css)d.className=css;const ul=E('ul');for(const value of values)ul.append(E('li',value));d.append(ul);root.append(d);}
function renderPolicies(root,p){
 renderPolicyOverrides();
 if(p.settings.routingMode!=='per-back')return;
 const groups=new Map((p.policies??[]).map(g=>[g.backKey,g]));
 const stats=new Map((p.monitoredBacks??[]).map(g=>[g.key,g]));
 const prior=new Map((p.priorPaths??[]).map(n=>[n.id,n]));
 const paths=new Map(p.selected.map(n=>[n.id,n]));
 const keys=new Set([...groups.keys(),...p.settings.pinBacks,...stats.keys(),...[...prior.values()].map(n=>n.backKey)]);
 const names=new Map(p.members.filter(n=>n.kind==='back').map(n=>[n.key,n.name]));
 const panel=E('div');panel.className='export-tree';
 root.append(E('h3','按后置查看本次预览 · '+groups.size+' 组入选'),E('p','展开查看路径及与上次发布的差异。调整上限后重新预览，Smart 权重仍依据长期风险。'),panel);
 for(const key of keys){
  const g=groups.get(key),name=names.get(key)??g?.name??'已失效后置';
  const info=stats.get(key),row=E('div'),d=E('details'),summary=E('summary',name);
  row.className='exit-row';
  const removed=[...prior.values()].filter(n=>n.backKey===key&&!paths.has(n.id));
  const added=g?.members.filter(m=>!prior.has(m.id)).length??0;
  const count=g?.members.length??0;
  const label=E('span','在监 '+(info?.count??0)+' · 达标 '+(info?.ranked??0)+' · 入选 '+count);
  const delta=E('span','新增 '+added+' / 移除 '+removed.length);
  const controls=E('div');controls.className='exit-step';
  const limit=E('strong');
  const rule=()=>draft.pathRules?.[key]?.limit??Number($('perBackLimit').value);
  const set=n=>{
   if(n<1||n>100)return;
   draft.pathRules??={};draft.pathRules[key]={by:draft.pathRules[key]?.by??'risk',limit:n};
   limit.textContent=String(n);renderPolicyOverrides();changed();delta.textContent='等待重新预览';
  };
  if(p.settings.independent&&p.settings.mode==='follow'&&names.has(key)){
   limit.textContent=String(rule());
   const less=button('−',()=>set(rule()-1)),more=button('＋',()=>set(rule()+1));
   less.setAttribute('aria-label',name+' 减少导出名额');more.setAttribute('aria-label',name+' 增加导出名额');
   controls.append(E('span','上限'),less,limit,more);
  }
  const strategy=E('span',g?(policyTypes[g.type]?.[0]??g.type):'未入选');
  const header=E('div');header.className='exit-header';
  header.append(label,strategy,delta,controls);
  const rows=(g?.members??[]).map((m,i)=>{
   const weight=E('b',m.weight.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:3}));
   weight.className=g.type==='smart'?'weight active':'weight';
   const path=paths.get(m.id);
   return [i+1,m.name,prior.has(m.id)?'保留':'新增',m.score==null?'—':m.score.toFixed(2),path?.p95??'—',weight,m.basis,path?.exitIP??'未核验'];
  });
  d.append(summary);
  if(count===1)d.append(E('p','仅一路，无备用'));
  if(rows.length||removed.length)table(d,['顺序','完整路径','变化','风险分','P95 ms','权重','评分依据','出口 IP'],[...rows,...removed.map(n=>['—',n.name,'预计移除','—','—','—','—','—'])]);
  else d.append(E('p','本次预览没有入选路径，请核对固定名单、核验和额度。'));
  row.append(header,d);panel.append(row);
 }
}
function fold(parent,title){
 const group=E('details');group.append(E('summary',title));parent.append(group);return group;
}
function renderPreview(p){snapshot=p;renderEditor(p,true);const root=$('previewBody');root.replaceChildren();
 if(p.client)root.append(E('p',[p.client.label,p.client.format,p.client.version,p.client.level].join(' · ')));
 tools?.preview(p);
 if(p.compatibility){
  const {before,after,backs,issues}=p.compatibility;
  root.append(E('p','兼容筛选 · '+(ordinary?'节点':'完整路径')+' '+before+' → '+after));
  if(backs.length)table(fold(root,'各后置剩余路径'),['后置代号','筛选前','保留'],backs.map(b=>[b.back,b.before,b.after]));
  if(issues.length)table(fold(root,'跳过与阻断明细 · '+issues.length),['处理','前置代号','协议与位置','后置代号','格式','分类','原因','建议'],
   issues.map(i=>[i.blocked?'阻断':'跳过',i.front,i.protocol+' · '+i.role,i.back,i.format,i.category,i.reason,i.advice]));
 }
 if(tools&&!capability.nodes)root.append(E('p',tools.describe(p)));
 if(!ordinary&&p.settings.tree&&p.policies?.some(g=>g.type!=='select')){
  const count=p.policies.filter(g=>g.type!=='select').reduce((n,g)=>n+g.members.length,0);
  root.append(E('p','自动切换组共 '+count+' 条路径。客户端定期探测会消耗流量，可调整检查间隔或限制每组数量。'));
 }
 if(!ordinary&&p.policies?.length)root.append(E('p','后置 '+p.counts.backs+' 个 · '+p.policies.map(g=>g.name+' '+g.members.length+' 条 / '+policyTypes[g.type][0]).join('，')));
 if(p.routes?.length)table(fold(root,'业务出口与规则顺序'),['顺序','业务','出口','规则数'],p.routes.map((r,i)=>[i+1,r.label,(p.routing?.initialReject&&r.target!=='REJECT'?'初始拒绝 → ':'')+r.target,r.count]));
 list(root,'转换与差异',p.conversion,'warnings');
 list(root,'需要确认',p.risks,'warnings');const metrics=E('div');metrics.className='metrics';for(const [key,name]of ordinary?[['regions','地区'],['nodes','节点']]:[['fronts','前置'],['backs','后置'],['pairs','链式组合'],['nodeDefinitions','实际节点定义']]){const box=E('div',name);box.className='metric';box.append(E('b',p.counts[key]));metrics.append(box);}root.append(metrics);
 const changes=p.changes;
 list(root,'路由与出口调整',changes.routing,'warnings');
 root.append(E('p',p.lastAt?'上次发布 '+time(p.lastAt)+' · '+(changes.configuration?'配置有变化':'配置无变化')+' · 新增 '+changes.added.length+' · 移除 '+changes.removed.length:'首次发布'));
 list(root,'需要调整',readablePinErrors(p.errors),'errors');
 list(root,'提示',p.warnings,'warnings');
 list(root,'外部依赖',p.dependencies,'warnings');
 if(p.dependencies?.length){
  root.append(E('p',$('allowExternal').checked?'已允许客户端下载外部规则集或 GEO 数据。':'使用此模板前，请检查依赖清单并选择是否允许下载。'),
   button('查看继承与外部依赖',()=>{
    $('advanced').open=$('templates').open=$('templateOptions').open=true;
    $('allowExternal').focus();
   }));
 }
 const info=fold(root,'范围与入选依据');
 if(ordinary){
  info.append(E('p','节点选择可直接使用全部 '+p.counts.nodes+' 个入选节点。'+(p.policies.length?'另有 '+p.policies.length+' 个优选组。':'未生成优选组。')));
  if(p.policies.length)table(info,['优选组','策略','成员数'],p.policies.map(g=>[g.name,policyTypes[g.type][0],g.members.length]));
 }else{
 const free=p.settings.routingMode==='free';
 if(p.limits&&!p.settings.guided)info.append(E('p',`本次导出上限为 ${p.limits.fronts} 个前置、${p.limits.backs} 个后置、${p.limits.pairs} 条组合。`));
 for(const cut of p.trimmed??[]){
  const detail=Number.isFinite(cut.score)?`${cut.partners} 个共同搭档，平均风险分 ${cut.score.toFixed(2)}`:`${cut.partners} 个共同搭档中有 ${cut.qualified} 个达到评分条件`;
  info.append(E('p',`本次跳过${cut.axis==='frontKey'?'前置':'后置'}「${cut.name}」：${cut.reason}（${detail}）。`));
 }
 if(p.settings.routingMode!=='per-back')info.append(E('p',free?`链式结构：自由搭配。两个策略组可形成 ${p.possiblePairs} 个交叉组合；当前入选 ${p.counts.pairs} 个。下面的监测、核验和地区状态仅对应具体路径，不代表切换前置后的实时状态。`:'链式结构：固定组合。每个“前置 → 出口”保持具体拨号关系，业务策略组不直接选择前置。'));
 const names=E('details');names.append(E('summary','导出节点名称与拨号关系 · '+p.naming.length));table(names,['用途','导出名称','来源','通过此前置／策略组拨号'],p.naming.map(n=>[n.kind,n.name,n.source,n.dialer]));info.append(names);
 const excluded=E('details');excluded.append(E('summary',p.settings.guided?'排除原因':'数量缺口与排除原因'),E('p',(p.settings.guided?'':`数量缺口：前置 ${p.shortfall.fronts}、后置 ${p.shortfall.backs}、组合 ${p.shortfall.pairs}。`)+`排除组合：失效／停用 ${p.excluded.disabled}，手动排除 ${p.excluded.manual}，规则排除 ${p.excluded.rule??0}，范围外 ${p.excluded.scope}，缺有效核验 ${p.excluded.verification}，缺组合成绩 ${p.excluded.evidence??0}，监控池裁剪 ${p.excluded.poolTrim??0}。`));info.append(excluded);
 if(p.settings.routingMode==='per-back'&&!p.settings.guided)renderPolicies(fold(root,'按后置查看策略与路径'),p);
 else renderPolicyOverrides();
 }
 const summary=E('details');summary.append(E('summary','模板继承摘要'));table(summary,['处理','字段／策略组','说明'],p.notes.map(n=>[n.status,n.field,n.detail]));if(p.template)info.append(summary);
 const tags=p.selected.filter(n=>n.ruleHits?.length);
 const omitted=ordinary?p.members.filter(n=>n.ruleExcluded):[];
 if(tags.length||omitted.length)table(fold(root,'规则与标签 · '+(tags.length+omitted.length)),['名称','决定','命中规则'],
   [...tags,...omitted].map(n=>[n.name,n.ruleExcluded?'排除':'入选',n.ruleHits.join('，')]));
 const diff=fold(root,'配置变化');
 diff.append(E('p',p.lastAt?'相较上次 '+new Date(p.lastAt).toLocaleString('zh-CN')+'：配置'+(p.changes.configuration?'有变化':'无变化'):'首次生成，尚无上次成功记录。'));for(const [k,name]of [['added','新增组合'],['removed','移除组合'],['changed','连接配置变化'],['fields','配置字段变化']])list(diff,ordinary?name.replace('组合','节点'):name,p.changes[k]);
 if(ordinary)table(fold(root,'入选节点 · '+p.selected.length),['地区','导出名称','来源','风险分','P95','下载 Mbps'],p.selected.map(n=>[
  n.region,n.exportName,n.source,n.riskScore?.toFixed(2),n.p95==null?'—':n.p95+' ms',n.mbps?.toFixed(1)]));
 else table(fold(root,'入选节点 · '+p.selected.length),['组合路径','路径核验','出口地区','风险分','入选详情','调整'],p.selected.map(n=>{
  const details=E('details');
  details.append(E('summary',n.pinned?'手动固定':n.fixed?'固定名单':'自动入选'),E('p',n.reason),
   E('p','导出节点名 · '+n.exportName),
   E('p','前置'+(n.frontMonitored?'已监测':'未监测')+' · 组合'+(n.pairMonitored?'已监测':'未监测')),
   E('p','覆盖 '+(100*n.coverage).toFixed(1)+'% · '+(n.scoreBasis??'暂无依据')));
  const actions=E('div');if(draft.guided&&draft.mode==='fixed')actions.append(button('取消指定',()=>pathAction(n,'remove')));else actions.append(button('固定',()=>{if(!draft.pinPairs.includes(n.id))draft.pinPairs.push(n.id);changed();renderOverrides();}),button('排除',()=>{draft.pinPairs=draft.pinPairs.filter(k=>k!==n.id);draft.fixedPairs=draft.fixedPairs.filter(k=>k!==n.id);if(!draft.excludePairs.includes(n.id))draft.excludePairs.push(n.id);changed();renderOverrides();}));return [n.name,n.verification,n.region,n.riskScore==null?'无证据':Number(n.riskScore).toFixed(4),details,actions];
 }));
 $('previewBody').hidden=false;
 updateSummaries();
 $('actionStatus').textContent=p.errors.length?'预览存在需要调整的问题，请查看下方说明。':'预览已就绪。发布时将重新检查名单与配置。';
}
async function preview({saveDraft=true}={}){
 if(previewing)return;
 previewing=true;previewData=null;
 const controls=[...document.querySelectorAll('input,select,button')].map(el=>[el,el.disabled]),started=Date.now();
 for(const [el]of controls)el.disabled=true;
 $('error').textContent='';$('actionError').textContent='';
 let phase=saveDraft?'正在保存草稿':'正在读取监控数据并更新预览';
 const progress=()=>{$('actionStatus').textContent=`${phase}… 已等待 ${Math.floor((Date.now()-started)/1000)} 秒`;};
 progress();const ticker=setInterval(progress,1000);
 try{
  if(saveDraft)await save();
  const rev=revision;phase='正在读取监控数据并更新预览';progress();
  const p=await (await api('export-preview',{inventory:true})).json();
  if(rev!==revision){$('actionStatus').textContent='选择已修改，请重新预览。';return;}
  members=p.members;renderMembers();renderPreview(p);previewData=p;
  $('status').textContent='';
 }catch(e){$('actionStatus').textContent='预览未完成，请按下方提示重试。';throw e;}
 finally{
  clearInterval(ticker);previewing=false;
  for(const [el,disabled]of controls)el.disabled=disabled;
  $('generate').disabled=false;
  updatePinControls();
 }
}
for(const [key,label]of Object.entries(labels)){const l=E('label');l.className='check';const input=E('input');input.type='checkbox';input.id='inherit-'+key;l.append(input,document.createTextNode(label));$('inherit').append(l);}
for(const [mode,id] of Object.entries(modes))$(id).onclick=()=>chooseMode(mode);
$('groupScope').onchange=()=>{
 if($('groupScope').value==='custom'&&draft.groupScope!=='custom'&&!draft.selectedBacks.length)
  draft.selectedBacks=draft.groupScope==='pinned'?[...(snapshot?.monitorPins??[])]:snapshot?.monitoredBacks.map(n=>n.key)??[];
 draft.groupScope=$('groupScope').value;changed();
};
for(const [id,field] of Object.entries({freeFront:'frontLimit',freeBack:'backLimit',groupSize:'perBackLimit',rankWindow:'window'})){
 $(id).oninput=()=>{$(field).value=$(id).value;changed();};
}
$('pickPair').onclick=()=>{$('pins').open=$('manualPicker').open=true;$('pairFrontSearch').focus();};
$('importTemplate').onclick=()=>$('templateFile').click();
$('scope').onchange=()=>{
 if($('scope').value==='manual'&&!draft.guided){
  $('pins').open=true;
  $('members').closest('details').open=true;
 }
};
$('resetInherit').onclick=()=>{
 for(const key of Object.keys(labels))$('inherit-'+key).checked=true;
 changed();
};

$('usePreferences').onclick=async()=>{
 try{
  const response=await fetch('/api/chain?window=6h&view=table');
  if(!response.ok)throw Error('无法读取链式监控偏好');
  const report=await response.json(),p=report.settings?.preferences;
  const keys=[...new Set([...(p?.groups??[]).filter(g=>g.pinned||g.locked?.length).map(g=>g.key),...(p?.items??[]).map(n=>n.key),...(p?.enabled?report.focus?.plan??[]:[]).filter(n=>n.kind==='client').map(n=>n.key)])];
  if(!keys.length)throw Error('请先在链式监控中设置偏好后置，或等待客户端选择稳定。');
  if(draft.mode==='fixed')throw Error('请先将固定名单切换到跟随范围自动更新。');
  const combined=[...new Set([...draft.pinBacks,...keys])];
  if(combined.length>100)throw Error('合并后超过 100 个后置，请缩小偏好或固定范围。');
  draft.pinBacks=combined;
  $('backLimit').value=draft.pinBacks.length;
  $('independent').checked=true;
  showPolicy();renderMembers();renderPolicyOverrides();changed();
  $('pinStatus').textContent='已合并偏好与原固定后置，并将后置上限设为 '+draft.pinBacks.length+'。请检查总额度并预览。';
 }catch(e){fail(e);}
};
$('independent').onchange=()=>{showPolicy();renderPolicyOverrides();};
$('routingMode').addEventListener('input',showPolicy);
for(const key of policyKeys)$('policy-'+key).addEventListener('input',()=>{showPolicy();changed();});
for(const id of [...fields,...Object.keys(labels).map(k=>'inherit-'+k),'port','allowLan','controller','secret','tun'])$(id).addEventListener('input',changed);
$('memberSearch').oninput=renderMembers;
for(const id of ['pinFront','pinBack','pairFront','pairBack'])$(id).onchange=updatePinControls;
for(const [id,kind]of [['pinFront','front'],['pinBack','back'],['pairFront','front'],['pairBack','back']]){
 $(id+'Search').oninput=()=>{renderPinOptions(id,kind);updatePinControls();};
 $(id+'Search').onkeydown=e=>{if(e.key==='ArrowDown'&&!e.isComposing){e.preventDefault();$(id).focus();}};
}
$('addFront').onclick=()=>pinMember('front');$('addBack').onclick=()=>pinMember('back');
$('mode').onchange=async()=>{const mode=$('mode').value;try{await save();const r=await (await api('export-draft',mode==='fixed'?{action:'freeze'}:{settings:{...collect(),mode:'follow'}})).json();fill(r.settings);invalidate();await preview();}catch(e){$('mode').value=draft.mode;fail(e);}};
$('addPair').onclick=()=>{const f=$('pairFront').value,b=$('pairBack').value;if(!f||!b)return;const id=f+'::'+b,key=draft.mode==='fixed'?'fixedPairs':'pinPairs';if(!draft[key].includes(id))draft[key].push(id);draft.excludePairs=draft.excludePairs.filter(k=>k!==id);changed();renderOverrides();$('pinStatus').textContent='已固定组合：'+[f,b].map(k=>members.find(n=>n.key===k)?.name??k).join(' → ')+'。请预览确认。';};
for(const action of ['restore','reset'])$(action).onclick=async()=>{try{clearTimeout(timer);await queue.catch(()=>{});const r=await (await api('export-draft',{action})).json();fill(r.settings);invalidate();await preview();}catch(e){fail(e);}};
$('clearSecret').onclick=()=>{draft.local.secret='';$('controller').value='';$('secret').value='';changed();};
$('preview').onclick=()=>preview().catch(fail);
$('templateFile').onchange=async()=>{try{const file=$('templateFile').files[0];if(!file)return;if(file.size>5*1024*1024)throw Error('模板文件不能超过 5 MiB');const r=await (await api('export-template',{name:file.name,raw:await file.text()})).json();const state=await loadState();templates(state.templates);if(tools)tools.selectTemplate(r.id,r.hash);else{$('templateId').value=r.id;changed();}await preview();}catch(e){fail(e);}finally{$('templateFile').value='';}};
function schedule(){
 return {enabled:$('autoEnabled').checked,intervalMinutes:$('autoInterval').valueAsNumber,verifiedSnapshot:$('verifiedSnapshot').checked};
}
async function publish(){
 if(!initialized||generating||previewing||actionPending||showingResult)return;
 if(tools&&!tools.checkEdit())return;
 const submit=$('generate'),label=submit.textContent;
 generating=true;$('main').inert=true;submit.disabled=true;$('status').textContent='';
 $('error').textContent='';
 try{
  if(!$('autoInterval').checkValidity())throw Error('请在自动更新中填写 1 到 10080 分钟的整数。');
  submit.textContent='正在优选与检查…';
  await save();
  const p=await (await api('export-preview',{compact:true})).json();
  if(p.errors.length){
   const errors=readablePinErrors(p.errors);
   if(!ordinary&&capability?.single&&!draft.fixedBack){
    $('advanced').open=$('nodes').open=true;
    throw Error('此客户端需要固定一个出口。请在节点选择中指定后置后再发布。');
   }
   throw Error(/没有达标节点|没有符合条件的留存节点/.test(errors[0])?errors[0]:errors.slice(0,2).join(' ')+' 请检查节点选择或配置预览。');
  }
  if(p.risks.length&&!confirm(p.risks.join('\n')+'\n确认发布这份配置？')){
   $('status').textContent='已取消发布，草稿已保留。';
   return;
  }
  submit.textContent='正在发布…';
  await api('export-publish',{token:p.token,editVersion,...p.risks.length?{confirm:p.token}:{},
   ...autoDirty||creating||initial.recommendOnPublish?{automation:schedule()}:{}});
  dirty=false;autoDirty=false;showingResult=true;
  location.replace(editorURL()+'&result=1&success=1');
 }catch(e){fail(e);}
 finally{
  generating=false;submit.disabled=showingResult;submit.textContent=label;$('main').inert=false;
 }
}
window.addEventListener('pagehide',()=>{
 if(initialized&&!pending&&dirty&&draft&&!generating)fetch(routeURL('export-draft'),{...postOptions({settings:collect(),editVersion}),keepalive:true}).catch(()=>{});
 $('qrClose').click();
});
async function leave(url){
 if(tools&&!tools.checkEdit())return;
 if(autoDirty&&!confirm('自动更新计划尚未保存，放弃修改并离开？'))return;
 $('main').inert=true;
 try{
  if(dirty)await save();else await queue;
  location.assign(url);
 }catch(e){$('main').inert=false;fail(e);}
}

let publication,importTimer,importDeadline=0;
const publicationFail=e=>{$('publicationError').textContent=e.message;};
async function refreshPublication(){
 const state=await (await api('publication-state')).json();
 if(supported&&(state.target!==target||!!state.ordinary!==ordinary))throw Error(restartHint);
 publication=state;tools?.publication(state);
 $('publicationStatus').textContent=publication.ready?'已发布 · '+time(publication.publishedAt)+' · 版本 '+publication.revision+' · 最近下载 '+time(publication.lastDownloadAt):'尚无成功发布版本，请先预览并生成。';
 $('copyTail').hidden=!publication.links?.tailscale;
 $('copyFunnel').hidden=$('resetFunnel').hidden=$('funnelHelp').hidden=!publication.links?.funnel;
 $('copyFunnel').disabled=!publication.ready||!publication.links?.funnel;
 $('copyLocal').disabled=!publication.ready;$('copyTail').disabled=!publication.ready||!publication.links.tailscale;
 $('importClash').disabled=target!=='mihomo'||!publication.ready;$('publishedDownload').hidden=!publication.ready;
 if(showingResult){
  $('importTarget').querySelector('option[value="tailscale"]').disabled=!publication.links.tailscale;
  const kind=capability?.mobile?(publication.links.tailscale?'tailscale':'funnel'):'local';
  const primary=$('copyPrimary');
  primary.hidden=!publication.ready||!publication.links[kind];
  primary.textContent=kind==='funnel'?'复制公网订阅链接':'复制订阅链接';
  primary.onclick=()=>copyLink(kind);
  $('vergeImport').hidden=target!=='mihomo'||!publication.client?.hasCurrent;
  if(!$('vergeImport').hidden)$('resultLinks').prepend($('vergeImport'));
  if(primary.hidden)$('publishedDownload').className='download-primary';
 }
 return publication;
}
const linkNames={local:'本机',tailscale:'Tailscale 私网',funnel:'公网'};
async function copyLink(kind){
 try{
  await refreshPublication();
  const link=publication.links[kind];
  if(capability?.mobile&&link&&(!link.startsWith('https://')||/^(?:localhost\.?$|127\.|0\.0\.0\.0$|\[::1\]$)/i.test(new URL(link).hostname)))
   return publicationFail(Error('手机需要可访问的跨设备 HTTPS 订阅地址。'));
  if(!publication.ready||!link)return publicationFail(Error('当前订阅地址不可用，请检查发布状态。'));
  await navigator.clipboard.writeText(link);
  $('publicationError').textContent='';
  $('publicationStatus').textContent='已复制'+linkNames[kind]+'订阅链接。';
  $('importStatus').textContent=$('publicationStatus').textContent;
 }catch(e){publicationFail(Error('复制失败，请检查浏览器剪贴板权限；可重试。'));}
}
for(const [id,kind] of [['copyLocal','local'],['copyTail','tailscale'],['copyFunnel','funnel']])$(id).onclick=()=>copyLink(kind);
async function checkImport(){
 await refreshPublication();const kind=$('importTarget').value;
 if(publication.client.imported[kind]){$('importStatus').textContent='导入成功：已在本机 Clash Verge 的远程订阅记录中确认。当前配置未由本站切换。';clearInterval(importTimer);return;}
 if(importDeadline&&Date.now()<importDeadline){$('importStatus').textContent='等待 Clash Verge 导入… 请允许浏览器打开应用，并查看客户端提示。';}
 else{$('importStatus').textContent='未确认导入成功。若未出现客户端，请检查协议关联；若客户端报错，请检查直连设置和 Tailscale。可以重试或复制链接手动导入。';clearInterval(importTimer);}
}
$('checkImport').onclick=()=>checkImport().catch(publicationFail);
$('importClash').onclick=()=>{
 const kind=$('importTarget').value,url=publication?.links[kind];
 if(!publication?.ready||!url){publicationFail(Error('请先生成并发布，并选择已配置的订阅地址。'));return;}
 if(!publication.client.hasCurrent){publicationFail(Error('未确认本机 Clash Verge 已有当前配置。为避免首份导入自动激活，请先在客户端确认当前配置，或复制链接自行导入。'));return;}
 if(publication.client.imported[kind]){$('importStatus').textContent='此地址已经导入，可在 Clash Verge 中更新该订阅，无需重复添加。';return;}
 $('publicationError').textContent='';$('importStatus').textContent='等待打开 Clash Verge；尚未确认导入成功。';
 // v2.5.8 consumes the entire tail after url=, so url MUST be last.
 const link=document.createElement('a');link.href='clash://install-config?name='+encodeURIComponent('Network Monitor '+(profileId?profileName:ordinary?'普通':'链式'))+'&url='+encodeURIComponent(url);link.click();
 importDeadline=Date.now()+60000;clearInterval(importTimer);importTimer=setInterval(()=>checkImport().catch(()=>{$('importStatus').textContent='等待确认：本机状态暂时无法读取，请稍后检查导入结果。';if(Date.now()>importDeadline)clearInterval(importTimer);}),2000);
};
async function resetToken(button,scope){
 const label=scope==='funnel'?'公网':'本机和私网';
 if(!confirm('重置后，当前 '+clientName+' 目标的旧'+label+'链接立即失效。继续？'))return;
 try{
  button.disabled=true;
  await api('publication-reset',{scope});
  if(scope==='private')clearInterval(importTimer);
  await refreshPublication();
  $('importStatus').textContent=label+'令牌已重置，请复制新地址并更新相应设备。';
 }catch(e){publicationFail(e);}finally{button.disabled=false;}
}
$('resetToken').onclick=()=>resetToken($('resetToken'),'private');
$('resetFunnel').onclick=()=>resetToken($('resetFunnel'),'funnel');

let actionPending=false,autoDirty=false,probeDirty=false,polling=false,pollId=0;
function renderProbe(probe){
 if(!probe)return;
 const choice=$('probeKernel');
 choice.disabled=$('probeApply').disabled=false;
 choice.options[0].text='跟随安装配置 · '+kernelName(probe.defaultKernel);
 if(!probeDirty)choice.value=probe.override??'default';
 $('probeSummary').textContent=probe.error?errors[probe.error]??'探测设置不可用。':'探测内核 · '+kernelName(probe.kernel);
 const root=$('probeRounds');root.replaceChildren();
 for(const [key,title] of [['ordinary','普通'],['chain','链式']]){
  const r=probe[key],line=E('div'),badge=E('span',title+' · '+(r?.kernel?kernelName(r.kernel):'暂无记录'));
  badge.className='badge '+(r?.error?'bad':!r?.at||r.stale||r.kernel!==probe.kernel?'wait':'good');
  const status=r?.error?'采集异常':r?.stale?'已过期':r?.kernel!==probe.kernel?'待切换':'';
  if(status)$('probeSummary').textContent+=' · '+title+status;
  line.append(badge,E('span',r?.at?[r.version,time(r.at),status].filter(Boolean).join(' · '):'等待采集'));
  root.append(line);
 }
}
const resultLabels={confirming:'等待再次确认优选名单',published:'已发布',unchanged:'配置未变',failed:'发布失败','rolled-back':'已回滚'};
function renderState(state){
 if(registry?.[target]?.native){
  $('outputFormat').disabled=!!state.lastAt;
  $('outputFormat').title=state.lastAt?'已发布，切换节点与完整配置请新建订阅':'';
 }

 profileName=state.profiles?.find(p=>p.id===profileId)?.name??'默认订阅';
 $('restore').hidden=!state.lastAt;
 const description=clientName+' · '+(ordinary?'普通代理':'链式代理');
 if(!creating)$('editing').textContent=profileName.startsWith(description)?profileName:profileName+' · '+description;

 const a=state.automation;

 if(!supported)return;
 renderProbe(state.probe);
 if(!a)return;
 const issues=state.sourceIssues??[];
 $('sourceHealth').textContent=issues.length?'来源异常 · '+issues.map(s=>s.name+'（'+s.error+'，上次成功 '+time(s.lastSuccessAt)+'）').join('、'):'';
 $('sourceHealth').className=issues.length?'warnings':'';
 if(!autoDirty&&(!creating||state===initial)){
  if(state.recommendOnPublish&&!state.lastAt)Object.assign(a,state.recommendedSchedule);
  $('autoEnabled').checked=a.enabled;
  $('autoInterval').value=a.intervalMinutes;
  $('verifiedSnapshot').checked=!!a.verifiedSnapshot;
 }
 updateSummaries();
 const unavailable=!!a.running;
 for(const id of ['autoApply','autoEnabled','autoInterval','verifiedSnapshot'])$(id).disabled=unavailable;
 $('autoApply').disabled=!state.lastAt||!!a.running;
 $('autoRun').disabled=!state.lastAt||a.running;
 $('rollback').disabled=!state.previousAt||a.running;
 $('rollbackInfo').textContent=state.previousAt?'上一版发布于 '+time(state.previousAt)+'，回滚会暂停自动发布并保留草稿。':'暂无可回滚的版本。';
 $('autoResult').textContent=a.running?'正在执行':resultLabels[a.result]??'尚未执行';
 $('autoResult').className='badge '+(a.running?'wait':a.result==='failed'?'bad':a.result?'good':'');
 $('autoTime').textContent='上次执行 '+time(a.lastAt)+(a.enabled?' · 下次检查 '+time(a.nextAt):' · 自动发布已关闭');
 if(a.verifiedSnapshot)$('autoTime').textContent+=' · 允许沿用已核验快照';
 if(a.error)$('autoTime').textContent+=' · '+(errors[a.error]??'请检查节点和更新记录。')+' 继续提供上次有效版本。';
}
function invalidatePublishedPreview(){
 previewData=null;
 $('actionStatus').textContent='已发布版本变化，请重新预览后生成。';
}
async function refreshState(force=false,ownWrite=false){
 const id=++pollId,state=await loadState();
 if(id!==pollId||previewing||generating||actionPending)return;
 if(ownWrite)editVersion=state.editVersion;
 renderState(state);
 if(previewData&&previewData.lastAt!==state.lastAt)invalidatePublishedPreview();
 if(showingResult&&(force||publication?.publishedAt!==state.lastAt||!publication))await refreshPublication();
}
async function action(route,body,progress,success){
 if(actionPending||previewing||generating)return;
 const probe=route==='probe-kernel',error=$(probe?'probeError':'autoError'),feedback=$(probe?'probeFeedback':'autoFeedback');
 actionPending=true;pollId++;$('main').inert=true;
 feedback.textContent=progress;error.textContent='';
 try{
  if(route==='export-rollback'&&dirty)await save();
  const result=await (await api(route,body)).json();
  if(probe){
   probeDirty=false;renderProbe(result);
  }else{
   if(route==='export-automation'||route==='export-rollback')autoDirty=false;
   editVersion=result.editVersion;
   renderState(result);
   if(route==='export-rollback'||route==='export-run'&&result.automation.result==='published'){
    invalidatePublishedPreview();
    if(route==='export-rollback'){
     if(!result.hasDraft){templates(result.templates);fill(result.settings);renderMembers();}
     $('status').textContent=result.hasDraft?'已回滚，保留当前草稿。可用“恢复上次生成”载入回滚版本。':'已载入回滚版本。';
    }
   }
   if(showingResult&&route!=='export-automation')await refreshPublication().catch(publicationFail);
  }
  if(!probe)window.dispatchEvent?.(new Event('subscriptions-changed'));
  feedback.textContent=route==='export-run'?'本次执行结果 · '+(resultLabels[result.automation.result]??'已提交'):success;
 }catch(e){
  error.textContent=e.message;feedback.textContent='';
  if(!probe){await loadState().then(renderState).catch(()=>{});window.dispatchEvent?.(new Event('subscriptions-changed'));}
 }finally{
  $('main').inert=false;actionPending=false;
 }
}
$('verifiedSnapshot').onchange=$('autoEnabled').onchange=$('autoInterval').oninput=()=>{autoDirty=true;updateSummaries();$('autoFeedback').textContent='计划有修改，保存后生效。';};
$('probeKernel').onchange=()=>{probeDirty=true;$('probeFeedback').textContent='尚未应用探测设置。';};
$('probeApply').onclick=()=>action('probe-kernel',{kernel:$('probeKernel').value},'正在校验内核…','设置已保存，请查看后续采集轮次。');
$('autoApply').onclick=()=>{

 if(!$('autoInterval').reportValidity())return;
 return action('export-automation',{enabled:$('autoEnabled').checked,verifiedSnapshot:$('verifiedSnapshot').checked,intervalMinutes:$('autoInterval').valueAsNumber},'正在保存计划…','计划已保存。');
};
$('autoRun').onclick=()=>action('export-run',{},'正在按已发布设置筛选和校验…');
$('rollback').onclick=()=>{
 if(confirm('确认将 '+clientName+' 固定订阅回滚到上一版并暂停自动发布？当前草稿将保留。'))return action('export-rollback',{},'正在校验上一版…','回滚成功。请在客户端刷新订阅。');
};
$('refreshState').onclick=async()=>{
 try{$('refreshState').disabled=true;$('autoError').textContent='';await refreshState(true);}
 catch(e){$('autoError').textContent=e.message;}
 finally{$('refreshState').disabled=false;}
};
function displayFormat(format){
 const base=registry[target];
 capability=base.native?.formats.includes(format)?base.native:base;
 const c=capability;
 $('outputFormat').value=format;
 if(extended){
  filename='network-monitor-'+(ordinary?'ordinary-':'')+target+(profileId?'-'+profileId:'')+'.'+c.extension;
  $('publishedDownload').download=filename;
 }
 $('compatibility').textContent=c.importMode+' · '+c.level+' · '+c.protocols.join('、')+'。'+c.transports+
   (!ordinary&&c.frontOnly?.length?'。仅可用作前置 '+c.frontOnly.join('、'):'')+(c.nodes?'。仅更新节点，分流与 DNS 由客户端管理。':'')+
   (c.experimental?'。实验性发布，需在本次预览中确认。':c.experimentalTemplates?'。新内置模板为实验性功能，待真机验证，发布前需确认。':'');
}
function setupClient(s){
 registry=s.clients;capability=registry?.[target];
 if(!capability){$('outputControls').hidden=$('scenarioPanel').hidden=$('sceneField').hidden=true;return;}
 const c=capability;
 clientName=c.label.split(' · ')[0];
 if(extended){
  filename='network-monitor-'+(ordinary?'ordinary-':'')+target+(profileId?'-'+profileId:'')+'.'+c.extension;
  $('publishedDownload').download=filename;
 }
 if(c.native)$('outputFormat').add(new Option('完整配置 · .'+c.native.extension+'（推荐）',c.native.formats[0]));
 for(const f of c.formats)$('outputFormat').add(new Option((c.nodes?'仅节点 · ':'完整配置 · ')+f,f));
 $('outputFormat').onchange=()=>{
  const format=$('outputFormat').value;
  if(!tools.checkEdit()){$('outputFormat').value=draft.format;return;}
  const value=collect(),nodes=capability.nodes;
  displayFormat(format);
  value.clientVersion=capability.version;
  if(!!nodes!==!!capability.nodes){
   Object.assign(value,{scene:capability.nodes?'legacy':'smart',templateId:'',templateHash:'',business:{},dnsMode:'default'});
   if(capability.single&&value.selectionMode!=='manual')Object.assign(value,{selectionMode:'global',totalLimit:1,globalGroup:false,regionGroups:false});
  }
  fill(value);tools.formatChanged();changed();
 };
 $('compatibility').textContent=c.importMode+' · '+c.level+(c.nodes?'。仅更新节点，分流与 DNS 由客户端管理。':'')+
  (c.experimental?'。实验性发布，请先验证断链拒绝。':'');
 const rows=$('evidenceRows');
 for(const [id,item] of Object.entries(registry)){
  const e=item.chainEvidence;
  if(!e)continue;
  const row=E('div'),label=E('strong',item.label);
  row.className='evidence-row'+(id===target?' current':'');
  row.append(label);
  if(!e.format)row.append(E('span','暂不支持 · 节点订阅无法保存链路'));
  else{
   const badges=E('div');
   for(const [key,name] of [['format','格式'],['kernel','内核'],['doubleHop','双跳'],['virtual','虚拟机客户端'],['device','真机']]){
    const badge=E('span',name+(e[key]?'已验证':'待验证'));
    badge.className=e[key]?'evidence-ok':'evidence-todo';
    badges.append(badge);
   }
   row.append(badges,E('small',[item.chain,e.kernel,e.virtual||e.partial].filter(Boolean).join(' · ')));
  }
  rows.append(row);
 }
 $('templateField').hidden=true;displayFormat(s.settings.format);
 $('localOptions').hidden=!c.legacy;
}
async function start(){
 $('main').inert=true;
 for(const id of ['vergeImport','vergeHelp','vergeDirect'])$(id).hidden=target!=='mihomo';
 $('flclashHelp').hidden=!concord;
 $('publishedDownload').href=routeURL('export-download');$('publishedDownload').download=filename;
 $('preview').disabled=true;$('generate').disabled=true;
 try{
  const s=await loadState();
  if(params.has('result')&&s.lastSettings)s.settings=s.lastSettings;
  initial=s;editVersion=s.editVersion;
  setupClient(s);
  if(typeof setupTools==='function'&&capability)tools=setupTools({$,E,state:s,ordinary,getDraft:()=>draft,getClient:()=>capability,api,loadState,changed,chooseMode});
  addPolicyOptions($('policy-type'));
  if(ordinary){

   const {ordinaryEditor}=await import('./ordinary-editor.mjs');
   ordinaryUI=ordinaryEditor({$,E,Option,button,table,addPolicyOptions,getDraft:()=>draft,changed,showPolicy});
  }
  supported=s.target===target;
  if(!supported){
   $('probeSettings').hidden=false;$('probeSummary').textContent=restartHint;
   $('automation').hidden=true;

   $('routingMode').querySelector('[value="per-back"]').disabled=true;
  }
  templates(s.templates);fill(s.settings);renderState(s);
  initialized=true;
  $('preview').disabled=$('generate').disabled=false;
  $('categories').hidden=false;


  setupDetails();
 }finally{$('main').inert=false;}
 if(initialized&&supported)setInterval(async()=>{
  if(document.hidden||pending||polling||actionPending||previewing||generating)return;
  polling=true;
  try{await refreshState();}catch(e){$('autoError').textContent='状态刷新失败。'+e.message;}finally{polling=false;}
 },30000);
}


function setupDetails(){
 let loading;
 // Rank and pin controls share one snapshot. No inventory fetch on landing.
 async function inventory(){
  if(snapshot&&snapshot.settings.window===$('window').value&&
    (!draft.tree||snapshot.inventoryDays===draft.filters?.days&&snapshot.settings.format===draft.format))return;
  loading??=(async()=>{
   if(dirty)await save();
   const p=await (await api('export-preview',{inventory:true})).json();
   members=p.members;snapshot=p;tools?.preview(p);
  })().finally(()=>{loading=null;});
  await loading;
 }
 function refreshChoices(){
  clearTimeout(inventoryTimer);
  inventoryTimer=setTimeout(async()=>{
   if(!$('nodes').open||generating||previewing)return;
   try{
    await loading;snapshot=null;
    await inventory();renderEditor(snapshot,true);
   }catch(e){fail(e);}
  },650);
 }
 if(typeof selectionEditor==='function'){
  treeUI=selectionEditor({ordinary,draft:()=>draft,client:()=>capability,changed,refresh:refreshChoices,policyOptions:addPolicyOptions});
  $('useTree').onclick=()=>{
   const s=collect();
   if(!confirm('将草稿改为动态跟随全部合格项？原专业模式的名额和手动名单将被重置。'))return;
   Object.assign(s,{tree:newSelection(),filters:s.filters??emptyFilter(),pinPairs:[],pinFronts:[],pinBacks:[],excludeFronts:[],excludePairs:[],excludeBacks:[],
    mode:'follow',groupScope:'all',selectedBacks:[],pathRules:{},fixedPairs:[]});
   if(ordinary)Object.assign(s,{selectionMode:capability.single?'global':'region',regionRules:{},manualNodes:[]});
   else Object.assign(s,{guided:true,routingMode:'per-back',independent:true,scope:'pool'});
   snapshot=null;fill(s);changed();$('rankDetails').open=true;refreshChoices();
  };
  for(const id of ['allowNewAdmissions','verifiedOnly','groupScope','fixedBack','exitMode','outputFormat','rankWindow']){
   $(id).addEventListener('change',refreshChoices);
  }
  renderEditor(snapshot);
 }
 for(const id of ['nodes','rankDetails','pins','legacyOverrides','businessPanel','review']){
  $(id).ontoggle=async()=>{
   if(!$(id).open||generating)return;
   try{
    if(id==='review'){
     if(!previewData)await preview({saveDraft:dirty});
     return;
    }
    if(id==='nodes'&&!draft.tree&&(ordinary||draft.exitMode!=='fixed'&&!capability.single))return;
    if(id==='businessPanel')tools?.renderBusiness();
    await inventory();
    if(id==='rankDetails'||id==='nodes')renderEditor(snapshot,true);
    if(id==='pins')renderMembers();
    if(id==='legacyOverrides')renderPolicyOverrides();
   }catch(e){fail(e);}
  };
 }
 $('exitMode').addEventListener('change',()=>inventory().catch(fail));
 $('choosePairs').addEventListener('click',()=>{
  $('nodes').open=$('rankDetails').open=true;
  $('rankDetails').scrollIntoView?.({block:'nearest'});
 });
 $('rankWindow').addEventListener('change',()=>{
  if(!treeUI&&$('rankDetails').open)inventory().then(()=>renderEditor(snapshot)).catch(fail);
 });
 $('groupScope').addEventListener('change',()=>{
  if(draft.groupScope==='custom')$('rankDetails').open=true;
 });
 $('defaults').onclick=async()=>{
  if(!tools?.checkEdit()||!confirm('将当前草稿与更新计划恢复为推荐设置？已发布的版本和链接保持不变，重新发布后生效。'))return;
  try{
   const base=initial.recommended;
   const locked=initial.lastAt&&registry[target].native&&registry[target].nodes&&initial.lastSettings.format!==base.format;
   if(locked)throw Error('这份订阅已绑定节点格式。请使用节点选择中的重置推荐范围，或新建完整配置订阅。');
   const value=structuredClone(base);
   value.local.secret='';
   snapshot=null;members=[];
   fill(value);tools.formatChanged();
   $('autoEnabled').checked=true;$('autoInterval').value=initial.recommendedSchedule.intervalMinutes;
   $('verifiedSnapshot').checked=false;autoDirty=true;
   for(const panel of document.querySelectorAll('.category'))panel.open=false;
   changed();
  }catch(e){fail(e);}
 };
}
async function showResult(item){
 showingResult=true;
 const {enabled,intervalMinutes,count}=item;
 const c=clientName+' · '+(ordinary?'普通代理 · '+count+' 个节点':'链式代理 · '+count+' 个出口');
 $('pageTitle').textContent=params.has('success')?'发布成功':'订阅详情';
 $('resultName').textContent=profileName;
 $('resultInfo').textContent=(profileName.startsWith(clientName+' · '+(ordinary?'普通代理':'链式代理'))?c.split(' · ').at(-1):c)+' · '+(enabled?'每 '+intervalMinutes+' 分钟更新':'手动更新');
 $('modify').href=editorURL();
 $('publication').hidden=false;
 $('tutorial').textContent=capability.importMode+'。在客户端添加订阅地址并开启定时刷新。下载的文件含节点凭据，请妥善保管。';
 const links=$('resultLinks');
 links.append($('publishedDownload'),$('qrTail'),$('qrPublic'),$('qrClose'));
 $('publishMore').prepend($('publicationStatus'),$('copyLocal').parentElement,$('funnelHelp'));
 $('publication').insertBefore($('qrCanvas'),$('publishMore'));
 if(params.has('reset'))$('publishMore').open=$('resetPanel').open=true;
 await refreshPublication();
}
