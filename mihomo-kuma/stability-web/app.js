const $ = id => document.getElementById(id);
const collectionReasons={UNVERIFIED_MIHOMO_VERSION:'Mihomo 版本尚未验证',CORE_BINARY_INVALID:'监控专用内核缺失或校验失败',CORE_START_FAILED:'独立采集内核启动失败',CORE_START_TIMEOUT:'独立采集内核启动超时',CORE_UNAVAILABLE:'独立采集内核不可用',READ_OR_CORE_INVALID:'来源读取或内核校验失败',COLLECTION_ERRORS:'本轮存在采集异常',NO_RECENT_COMPLETE_ROUND:'等待有效完整轮次',PROFILE_METADATA_UNAVAILABLE:'来源元数据不可用',COLLECTOR_STOPPED:'采集进程已停或失联'};
const names = {success:'成功',timeout:'超时',connection_failure:'连接 / 请求失败',http_status:'HTTP 状态不符',collection_error:'采集异常',
  missing:'缺测 · 状态未知',service_stop:'采集已停 / 失联',paused:'节点暂停',service_start:'等待新检测',config_change:'配置切换',acceptance:'验收（排除）',in_progress:'检测中'};
const pct = n => n == null ? '—' : (n*100).toFixed(2)+'%';
const fmt = t => t ? new Date(t).toLocaleString('zh-CN',{hour12:false}) : '—';
const ms = n => n == null ? '—' : Math.round(n)+' ms';
const elapsed = n => n >= 86400000 ? (n/86400000).toFixed(2)+' 天' : (n/3600000).toFixed(2)+' 小时';
const rankingReasons = {current_version_pending:'当前指纹待满30个近期样本',current_version_degraded:'当前指纹表现异常，复核中',samples:'有效样本不足',history_span:'观测跨度不足',window_coverage:'完整窗口覆盖不足'};
function el(tag,text,cls) { const x=document.createElement(tag); if(text!==undefined)x.textContent=text;if(cls)x.className=cls;return x; }
let paused=false,busy=false,queued=false;
function query() { return new URLSearchParams({window:$('window').value,mode:$('mode').value,region:$('region').value,source:$('source-filter')?.value??'all',strict:$('strict').checked?'1':'0'}); }
const sourceMatches=n=>!$('source-filter')||$('source-filter').value==='all'||n.sourceId===$('source-filter').value;
async function refreshSources(){
 const response=await fetch('/api/sources');if(!response.ok)return;const s=await response.json(),selected=$('source-filter').value;
 const signature=JSON.stringify(s.sources.map(x=>[x.id,x.name]));
 if($('source-filter').dataset.signature!==signature){$('source-filter').replaceChildren(new Option('全部来源','all'));for(const x of s.sources)$('source-filter').append(new Option(x.name,x.id));$('source-filter').value=s.sources.some(x=>x.id===selected)?selected:'all';$('source-filter').dataset.signature=signature;}
 $('source-status').textContent=`最近校验：${fmt(s.checkedAt)} · 已排除链式来源${s.error?' · 元数据读取失败，保留上次库存':''}`;
 simpleTable('source-list',['来源','真实节点数','同步状态','最近成功','参与监控'],s.sources.map(x=>{const b=el('button',x.enabled?'停用来源':'启用来源');b.disabled=x.status==='removed';b.onclick=async()=>{b.disabled=true;try{await control('/api/sources/settings',{id:x.id,enabled:!x.enabled},'source-status');await refresh();}catch{$('source-status').textContent='来源设置未保存，请重试。';}};return [x.name,x.count,x.error?(collectionReasons[x.error]??x.error):({synced:'已同步',stale:'读取失败 · 保留库存',removed:'已移除'})[x.status]??x.status,fmt(x.lastSuccessAt),b];}));
 const a=await fetch('/api/sources/acceptance').then(r=>r.json());if(a)$('source-acceptance').textContent=`冻结新增批次：${a.overall.success}/${a.overall.total} 成功（${pct(a.overall.rate)}）；预定可连接子集 ${a.overall.reachableSuccess}/${a.overall.reachable}（${pct(a.overall.reachableRate)}）。${Object.entries(a.protocols).map(([k,v])=>`${k} ${v.success}/${v.total}`).join('；')}。${a.outdated?`${a.outdated} 个配置已变化，以上仅为原冻结版本历史，当前版本待核验`:a.passed?'已达出口验收阈值':'未达到出口验收阈值'}`;
}
$('source-filter')?.addEventListener('change',refresh);
function cell(row,text,small,cls) {const td=el('td');td.append(el('span',text,cls));if(small)td.append(el('small',small,'muted'));row.append(td);return td;}
function render(report) {
  const regionValue=$('region').value;
  if(JSON.stringify(report.regions)!==$('region').dataset.regions){
    $('region').dataset.regions=JSON.stringify(report.regions);$('region').replaceChildren(new Option('全部地区','all'));
    for(const r of report.regions??[])$('region').append(new Option(r==='OTHER'?'其他 / 未识别地区':r,r));
    $('region').value=[...$('region').options].some(o=>o.value===regionValue)?regionValue:'all';
  }
  const all=[...report.ranked,...report.unstable,...report.insufficient];
  $('total').textContent=report.totalNodes;
  $('samples').textContent=all.reduce((s,n)=>s+n.samples,0).toLocaleString();
  $('unstable').textContent=all.filter(n=>n.strictUnstable).length;
  const active=report.producer?.state==='running' && report.now-report.producer.heartbeat<=70000;
  $('producer').textContent=report.collection?.ok?'采集正常':active?'采集异常':'已停 / 失联';
  $('producer').title=report.collection?.code?(collectionReasons[report.collection.code]??report.collection.code):'最近完整轮次采集正常';
  $('history-start').textContent=(report.collection?.code?(collectionReasons[report.collection.code]??report.collection.code)+' · ':'')+'历史起点 '+fmt(report.historyStart);
  $('updated').textContent='分析于 '+fmt(report.now);
  const incomplete=all.filter(n=>!n.rankingEligible).length,policy=report.rankingPolicy;
  $('coverage-title').textContent=`正式榜 ${report.ranked.length} 个 · 观察榜 ${report.insufficient.length} 个${report.strict?' · 严格规则单列 '+report.unstable.length+' 个':''} · ${incomplete} 个未达到历史门槛`;
  $('coverage-note').textContent=`正式榜要求：有效样本 ≥ ${policy.minSamples}，首末有效样本跨度 ≥ ${elapsed(policy.minObservedMs)}（窗口的 ${pct(policy.minSpanRatio)}），整个窗口的有效样本覆盖 ≥ ${pct(policy.minWindowCoverageRatio)}。不足者进入观察榜；严格规则命中者优先单列，并保留未达标原因。新换入节点从本次入场累计。缺测不算成功或失败；采集完整度不等于可用率。普通轮换同样要求 90% 跨度及完整窗口覆盖，并检查完整观察期和恢复保护；提前轮出采用独立异常规则。仅指纹变化保留观察进度，历史分明确标记跨指纹；当前版本另列样本与失败率，取得30个近期样本且无明显异常后参与推荐。复核使用原有探测轮次。`;
  $('export').href='/export.csv?'+query();
  const groups=$('groups');groups.replaceChildren();
  for(const [key,title] of [['ranked','正式榜 · 推荐排名'],['unstable','严格规则命中 · 不稳定'],['insufficient','观察榜 · 历史或采集不足']]) {
    if(key==='unstable'&&!report.strict)continue;
    const list=report[key],heading=el('h3',title,'group-title');heading.append(el('span',list.length+' 个','count'));groups.append(heading);
    if(!list.length){groups.append(el('div',key==='ranked'?'当前没有满足历史覆盖门槛与筛选条件的节点；可在下方观察榜查看已有结果。':'此组暂无节点。','empty'));continue;}
    const wrap=el('div',undefined,'table-wrap'),table=el('table'),head=el('thead'),hr=el('tr');
    for(const t of ['节点 / 配置','出口IP查询地区','超时率'+(report.mode==='timeout'?' ↓':''),'总失败率'+(report.mode==='failure'?' ↓':''),'两连败 / ≥3 连败','连续失败强度 · 60%','风险分'+(report.mode==='weighted'?' ↓':''),'样本 / 覆盖','失败段 / 最长','当前状态 / 连段','最近检测 / 延迟','成功 P95','窗口时间线'])hr.append(el('th',t));
    head.append(hr);table.append(head);const body=el('tbody');
    for(const [index,n] of list.entries()) {
      const tr=el('tr');cell(tr,(key==='ranked'?`${index+1}. `:'')+n.name,`${n.region} · Kuma #${n.monitor_id??'—'} · 配置 ${n.profile.slice(0,8)}`,'node');
      const geoCell=el('td');geoCell.append(lookupCell(n));tr.append(geoCell);
      cell(tr,pct(n.timeoutRate),`${n.timeouts} 次`,'metric');cell(tr,pct(n.failureRate),`${n.failures} 次`,'metric');
      cell(tr,`${n.twoFailureSegments} / ${n.threePlusFailureSegments} 段`,'恰好 2 次 / 至少 3 次','metric');
      cell(tr,n.consecutiveIntensity?.toFixed(4)??'—',`累计惩罚 ${n.consecutivePenalty}`,'metric');
      cell(tr,n.riskScore?.toFixed(2)??'—','可超过 100 · 非概率','risk');
      const coverage=cell(tr,`${n.samples} / ${n.coverage.expected}`,`全窗口样本覆盖 ${pct(n.coverage.ratio)} · 排除/待确认 ${n.excluded}`,'metric');
      coverage.classList.add('coverage-cell');
      if(n.currentVersion){coverage.append(el('small',`${n.scoreScope==='connection_history_across_fingerprints'?'连接历史（跨指纹）':'当前配置'}；当前版本 ${n.currentVersion.samples} 样本 / 失败 ${pct(n.currentVersion.failureRate)} · ${{pending:'复核中',verified:'已复核',degraded:'表现异常'}[n.currentVersion.state]}`,'muted'));}
      coverage.append(el('small',`观测跨度 ${elapsed(n.coverage.observedMs)} / 要求 ${elapsed(policy.minObservedMs)}`,'muted'));
      coverage.append(el('small',`完整窗口覆盖 ${pct(n.coverage.ratio)} / 要求 ${pct(policy.minWindowCoverageRatio)}`,'muted'));
      coverage.append(el('small',n.rankingEligible?'达到历史门槛':n.rankingReasons.map(r=>rankingReasons[r]??r).join(' · '),n.rankingEligible?'muted':'badge warn'));
      cell(tr,`${n.failureSegments} 段 / ${n.longestFailure} 次`,n.strictUnstable?'严格规则命中':'未命中','metric');
      const status=cell(tr,names[n.currentState]??n.currentState,`当前 ${n.currentFailureStreak} 连败${n.currentState==='missing'?'（最近已知）':''}`,
        'badge '+(['timeout','connection_failure','http_status'].includes(n.currentState)?'bad':n.currentState==='success'?'':'neutral'));
      if(n.insufficient)status.append(el('small','样本不足','muted'));
      cell(tr,n.lastDetection?`${names[n.lastDetection.kind]??n.lastDetection.kind} · ${ms(n.lastDetection.latency)}`:'—',
        fmt(n.lastDetection?.at)+(n.lastDetection?.confirmation==='pending'?' · 待轮次确认':n.lastDetection?.confirmation==='excluded'?' · 已排除':''));
      cell(tr,ms(n.p95),'仅成功样本');const timeline=el('div',undefined,'timeline');
      for(const b of n.timeline){const bin=el('span',undefined,'bin '+(b.failure?'bad':b.success?'ok':b.excluded||b.boundary?'excluded':''));bin.title=`${fmt(b.at)}\n成功 ${b.success} · 失败 ${b.failure} · 排除 ${b.excluded} · 边界 ${b.boundary}`;timeline.append(bin);}
      const td=el('td');td.append(timeline);td.append(el('small',n.continuityUnknown?'存在缺测 / 连续性未知':'记录持续','muted'));tr.append(td);body.append(tr);
    }
    table.append(body);wrap.append(table);groups.append(wrap);
  }
}
async function refresh() {
  if(busy){queued=true;return;}busy=true;
  try{await refreshSources();const [response,rotation]=await Promise.all([fetch('/api/analysis?'+query()),fetch('/api/rotation')]);if(!response.ok||!rotation.ok)throw new Error();render(await response.json());renderRotation(await rotation.json());$('error').hidden=true;}
  catch{$('error').hidden=false;$('error').textContent='分析服务暂不可用，当前显示为上次结果。请检查本地服务状态。';$('geo-message').textContent='节点加载或刷新失败，当前列表可能是上次结果。请重试刷新。';}
  finally{busy=false;updateRefreshState();if(queued){queued=false;refresh();}}
}
function updateRefreshState() {$('refresh-state').textContent=paused?'刷新已暂停':$('realtime').checked?'实时分析 · 每 3 秒':'手动分析';$('pause').textContent=paused?'继续刷新':'暂停刷新';}
for(const id of ['window','mode','region','strict'])$(id).addEventListener('change',refresh);
$('refresh').onclick=refresh;
$('pause').onclick=()=>{paused=!paused;updateRefreshState();if(!paused)refresh();};
$('realtime').onchange=()=>{updateRefreshState();if(!paused&&$('realtime').checked)refresh();};
setInterval(()=>{if(!paused&&$('realtime').checked)refresh();},3000);
let rotationReport=null,rotationDirty=false,rotationSaving=false,logCursor=null,olderLogs=[];
const reasons={history_span:'观测跨度未满周期的 90%',window_coverage:'完整周期有效采集覆盖不足 90%',pinned:'固定监控',observation:'观察期内',samples:'有效样本不足 30',recovery:'恢复后新样本不足 30',collection:'本轮采集异常 / 缺测',collector:'等待正常采集轮次',queue_empty:'候选队列为空',insufficient:'等待观察期与有效样本'};
reasons.persistent_failure='持续有效失败，达到提前轮出门槛';
Object.assign(reasons,{region_full_at_start:'轮前已达地区上限，本轮禁止换入',region_limit:'地区数量上限',region_protected:'地区合格节点不足（固定 / 观察期 / 样本 / 采集保护）',shared_budget:'共用按容量计算的名额，按最久未获机会者优先',candidate_constraints:'符合地区约束的候选不足，等量少换或延期',region_exploration:'地区定期探索',global_eviction:'全局加权排名淘汰',fifo:'FIFO 补入',persistent_exclusion:'持久化排除',inventory_change:'库存变更'});
const geoErrors={token_missing:'后端 Token 未配置',route_unverified:'无法保证目标节点路由，未核实',node_unavailable:'目标节点当前不可用，未核实',invalid_response:'查询响应无效',query_failed:'查询失败（保留历史）',interrupted:'上次查询中断',disabled:'核验已关闭'};
function lookupCell(n,historical=false){
  const l=n.lookup??{},box=el('div'),label=l.region?l.region+(l.verified?'':' · 历史 / 未核实'):'未核实';
  const button=el('button',label,'lookup-button');button.onclick=()=>{
    $('geo-detail-body').replaceChildren(...[
      n.name,`标注地区：${n.labeledRegion??n.region}；约束地区：${n.effectiveRegion??n.region}（${{label:'标注',manual:'手动覆盖',lookup:'有效查询'}[n.regionBasis]??'标注'}）`,
      `配置来源：${n.sourceName??'原始配置'}；当前版本：${n.configVersion??'历史未标记'}；入口地址：${n.entryAddress??'未记录'}`,
      ...(l.evidence??[]).map(p=>`DNS 地址（系统解析参考，不是出口）：${(p.resolvedAddresses??[]).map(x=>x.address).join(', ')||'未记录'}；核验版本：${p.configVersion??'历史未标记'}`),
      `上次出口 IP：${l.ip??'未核实'}；查询地区：${l.region??'未核实'}`,
      `来源：${l.source??'—'}；地区查询时间：${fmt(l.queriedAt)}`,
      `目标出口核验时间：${fmt(l.verifiedAt)}；最近尝试：${fmt(l.lastAttemptAt)}`,
      l.observedIP&&l.observedIP!==l.ip?`最近观察到的新出口 IP：${l.observedIP}（地区尚未核实）`:'',
      [historical?'候选历史结果，不代表当前出口':'',l.stale?'结果已过期':'',l.mismatch?'与标注地区不一致':'',l.fallback?'约束已回退标注地区':'',geoErrors[l.error],l.queued?'等待独立核验任务':''].filter(Boolean).join('；'),
      `最近结果：${{failed_empty:'失败且无历史',failed_history:'失败但保留历史',expired:'历史过期',verified:'成功',never:'从未成功核验'}[l.status]??'未核实'}；完成时间：${fmt(l.finishedAt)}`,
      l.failure?`${l.failure.stage} / ${l.failure.operation??'prepare'}：${l.failure.message}${l.failure.detail?' · '+l.failure.detail:''}`:'',
      ...(l.evidence??[]).map(p=>`路径证据：${p.chains.join(' ← ')}；${p.host}:443/TCP；本地端口 ${p.sourcePort}；TLS ${p.tls.protocol} / ${p.tls.authorized?'证书有效':'未证实'}；${fmt(p.provedAt)}；证书指纹 ${p.tls.fingerprint256}`),
      'API 结果仅作地理归属参考。'
    ].filter(Boolean).map(text=>el('p',text)));$('geo-detail').showModal();
  };box.append(button);
  box.append(el('small',l.region?`${historical?'历史 ':''}${fmt(l.queriedAt)}${l.stale?' · 过期':''}${l.mismatch?' · 不一致':''}`:l.error?`失败且无历史：${l.failure?.message??geoErrors[l.error]??'查询未完成'}`:'无历史查询结果','muted'));
  if(l.error&&l.region)box.append(el('small','最近失败 · 保留历史','geo-failure'));
  if(l.fallback)box.append(el('small','约束回退标注地区','muted'));return box;
}
function simpleTable(target,head,rows){
  const table=el('table'),thead=el('thead'),tr=el('tr');for(const h of head)tr.append(el('th',h));thead.append(tr);table.append(thead);
  const body=el('tbody');for(const values of rows){const row=el('tr');for(const value of values){const td=el('td');td.append(value instanceof Node?value:document.createTextNode(value??'—'));row.append(td);}body.append(row);}table.append(body);$(target).replaceChildren(table);
}
function renderLogs(report){
  const logs=[...new Map([...report.logs,...olderLogs].map(l=>[l.id,l])).values()];
  const kinds={rotation:'定时轮换',early_rotation:'持续失效提前轮出',geo_calibration:'按出口核验地区批量校准',initialize:'初始化名单',configuration:'配置库存变更',settings:'设置更新',geo_settings:'出口地区设置',restart:'采集服务恢复',deferred:'轮换延期',seed_observation_inherited:'承接原有监控观察期',schedule_alignment:'轮换时间对齐'};
  const statuses={applied:'已完成',applying:'执行中 / 等待恢复',superseded:'已由配置变更接续'};
  $('rotation-logs').replaceChildren(...logs.map(l=>{
    const box=el('article',undefined,'rotation-log');box.append(el('strong',`${fmt(l.at)} · ${kinds[l.kind]??l.kind} · ${statuses[l.status]??l.status}`));
    if(l.data.outgoing){box.append(el('p','轮出：'+(l.data.outgoing.map(n=>`${n.name??n.key}（风险 ${n.riskScore?.toFixed(2)??'—'}，${n.samples??0} 样本，检测至 ${fmt(n.lastDetection?.at)}）`).join('；')||'无')));box.append(el('p','轮入：'+(l.data.incoming.map(n=>n.name??n.key).join('；')||'无')));}
    else if(l.kind==='deferred')box.append(el('p',reasons[l.data.reason]??l.data.reason));
    else if(l.kind==='restart')box.append(el('p','恢复后每个待淘汰节点须取得至少 30 次新有效检测；错过的周期不连续补执行。'));
    else if(l.kind==='seed_observation_inherited')box.append(el('p',`${l.data.changes.length} 个原有节点承接真实监控起点；首次调度：${fmt(l.data.previousDue)} → ${fmt(l.data.nextDue)}。评分历史、固定节点和候选顺序保留。`));
    else if(l.kind==='schedule_alignment')box.append(el('p',`下次轮换时间：${fmt(l.data.from)} → ${fmt(l.data.nextDue)}。与名单切换完成时间对齐。`));
    else if(l.kind==='settings')box.append(el('p',[l.data.enabled===undefined?'':l.data.enabled?'开启轮换':'暂停轮换',l.data.period?'周期 '+l.data.period:'',l.data.window?'评价窗口 '+l.data.window:'',l.data.pin?`${l.data.pin.pinned?'固定':'取消固定'} ${report.active.find(n=>n.key===l.data.pin.key)?.name??l.data.pin.key}`:''].filter(Boolean).join(' · ')));
    if(l.data.regionRules)box.append(el('p','地区规则已更新：'+Object.entries(l.data.regionRules).map(([r,v])=>`${r} ${v.enabled?'启用':'停用'} / 上限 ${v.limit} / ${v.mode==='explore'?'定期探索 '+v.slots:'仅限数量'}`).join('；')));
    if(l.kind==='geo_settings')box.append(el('p',[l.data.enabled===undefined?'':l.data.enabled?'启用出口核验':'关闭出口核验',l.data.useLookup===undefined?'':l.data.useLookup?'优先有效查询地区':'默认按标注地区',l.data.override?`${l.data.override.key}：${l.data.override.region??'取消手动覆盖'}`:''].filter(Boolean).join('；')));
    if(l.kind==='geo_calibration')box.append(el('p',`已校准 ${l.data.applied} 个，跳过 ${l.data.skipped} 个；`+l.data.rows.filter(r=>r.action==='apply').map(r=>`${r.name}：${r.before} → ${r.after}`).join('；')));
    if(l.data.outgoing?.some(n=>n.decision))box.append(el('p','原因：'+l.data.outgoing.map(n=>`${n.name??n.key}：${reasons[n.decision]??n.decision}${n.explorationRegion?' '+n.explorationRegion:''}`).join('；')));
    if(l.data.reason&&l.kind!=='deferred')box.append(el('p',reasons[l.data.reason]??l.data.reason));
    for(const d of l.data.deferred??[])box.append(el('p',`${d.region??'轮换'} 延期：${reasons[d.reason]??d.reason}（${d.allocated??0}/${d.requested??0}）`));
    if(l.data.skipped?.length)box.append(el('p','跳过 FIFO 候选：'+l.data.skipped.map(n=>`${n.region} · ${reasons[n.reason]}`).join('；')));
    return box;
  }));
  if(!olderLogs.length)logCursor=report.nextLogCursor;
  $('rotation-more').hidden=!logCursor;
}
function renderRotation(report){
  if(rotationReport&&report.now<rotationReport.now)return;
  rotationReport=report;
  $('rotation-state').textContent=report.pending?'正在应用名单':report.enabled?'已开启':'已暂停';
  $('rotation-toggle').textContent=report.enabled?'暂停轮换':'开启轮换';$('rotation-toggle').disabled=rotationSaving;
  if(!rotationDirty){$('rotation-period').value=report.period;$('rotation-window').value='follow';}
  $('rotation-schedule').textContent=report.enabled?`下次执行：${fmt(report.nextDue)}${report.nextDue&&report.now>=report.nextDue?' · 已到期，待符合条件的轮次结束':''}${report.retryAt?' · 下次检查 '+fmt(report.retryAt):''}`:'轮换已暂停，现有节点继续检测';
  $('rotation-count').textContent=`${report.active.length} / ${report.capacity} · 固定 ${report.active.filter(n=>n.pinned).length} / ${report.maxPinned}`;
  $('rotation-queue-count').textContent=`${report.queue.length} 个`;
  for(const [id,list] of [['rotation-out',report.preview.outgoing],['rotation-in',report.preview.incoming]]) {
    $(id).replaceChildren(...(list.length?list.map(n=>el('li',n.name+(id==='rotation-out'?` · 风险 ${n.riskScore?.toFixed(2)} · ${n.samples} 次 · ${reasons[n.decision]??''}${n.explorationRegion?' '+n.explorationRegion:''}`:' · FIFO 补入'))):[el('li',id==='rotation-in'&&report.queue.length?'等待符合淘汰条件的节点':'暂无符合条件的节点')]));
  }
  $('rotation-explanation').textContent=`${report.preview.reason?(reasons[report.preview.reason]??report.preview.reason)+'。':''}预计名单按当前有效数据计算，实际以到期轮次结束时为准。暂停轮换时不执行。原始记录留存 15 天，轮换日志及轮出摘要长期保存。`;
  $('rotation-explanation').textContent+=(report.preview.deferred??[]).map(d=>` ${d.region??'轮换'}：${reasons[d.reason]}（${d.allocated}/${d.requested}）。`).join('');
  if(report.earlyRotation){
    const {thresholds:t,allowance}=report.earlyRotation;
    $('rotation-explanation').textContent+=` 同版本连续失败 ${t.failures} 轮（至少跨 ${t.duration/60000} 分钟）可提前轮出。最近 3 轮对照成功率须达 80%，持续失效节点最多剔除全池的 20%。固定节点豁免。每 ${t.interval/60000} 分钟最多 1 个，滚动 24 小时最多 ${t.dailyLimit} 个。当前${allowance?'有频率额度':'处于频率限制'}，退出冷却至少 24 小时。`;
  }
  simpleTable('rotation-active',['节点 / Kuma ID','本次入场','普通轮换最早时间','本次窗口样本 / 风险','周期覆盖 / 观测跨度','普通轮换资格','提前轮出证据','固定监控'],report.active.filter(sourceMatches).map(n=>{
    const pin=el('button',n.pinned?'取消固定':'设为固定');pin.disabled=Boolean(report.pending)||rotationSaving;pin.setAttribute('aria-label',(n.pinned?'取消固定 ':'固定 ')+n.name);pin.onclick=()=>saveRotation({pin:{key:n.key,pinned:!n.pinned}});
    const e=n.earlyEvidence,early=n.pinned?'固定豁免':e?`${e.count} 次 / ${Math.floor((e.lastAt-e.firstAt)/60000)} 分钟 · 对照健康 ${e.peerHealthyRounds}/3 轮${n.earlyEligible?' · 已达证据门槛':' · 积累中'}`:'暂无连续有效失败证据';
    return [`${n.name} · ${n.sourceName??'原始配置'} · #${n.monitor_id??'—'}`,fmt(n.enteredAt),fmt(n.observeUntil),`${n.samples} / ${n.riskScore?.toFixed(2)??'—'}`,`${pct(n.coverage.ratio)} / ${elapsed(n.coverage.observedMs)}（均需 ≥90% 周期）`,n.reason?(reasons[n.reason]??n.reason):'可参与淘汰',early,pin];
  }));
  simpleTable('rotation-queue',['队列顺序 / 冷却','节点 / 来源 / 标注 → 约束地区','出口IP查询地区（历史）','保留 Kuma ID','历史风险 / 样本','历史检测时间（非当前状态）'],report.queue.filter(sourceMatches).map(n=>[`${n.position}${n.cooldownUntil>report.now?' · 冷却至 '+fmt(n.cooldownUntil):''}`,`${n.name} · ${n.sourceName??'原始配置'} · ${n.region} → ${n.effectiveRegion}`,lookupCell(n,true),n.monitorId??'尚未监控',n.historical?`${n.historical.riskScore?.toFixed(2)??'—'} / ${n.historical.samples}`:'暂无历史摘要',n.historical?`${fmt(n.historical.firstDetection)} → ${fmt(n.historical.lastDetection?.at)}`:'尚未检测']));
  renderRegions(report);
  renderLogs(report);
}
async function saveRotation(input){
  if(rotationSaving)return;rotationSaving=true;$('rotation-message').textContent='正在保存…';
  try{
    const response=await fetch('/api/rotation/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});
    const result=await response.json();if(!response.ok)throw new Error(result.error);
    if('period' in input)rotationDirty=false;
    $('rotation-message').textContent='设置已保存。仅在正常探测轮次结束后执行到期轮换。';await refresh();
  }catch(e){$('rotation-message').textContent=e.message==='PIN_LIMIT'?'最多固定 5 个节点。':e.message==='ROTATION_APPLYING'?'名单正在应用，请稍后再设置固定节点。':'保存失败，请检查本地采集服务。';}
  finally{rotationSaving=false;$('rotation-toggle').disabled=false;for(const button of $('rotation-active').querySelectorAll('button'))button.disabled=Boolean(rotationReport?.pending);}
}
$('rotation-toggle').onclick=()=>rotationReport&&saveRotation({enabled:!rotationReport.enabled});
$('rotation-period').onchange=()=>{rotationDirty=true;};
$('rotation-settings').onsubmit=e=>{e.preventDefault();saveRotation({period:$('rotation-period').value});};
$('rotation-more').onclick=async()=>{
  if(!logCursor)return;
  try{const response=await fetch('/api/rotation?before='+logCursor);if(!response.ok)throw new Error();const report=await response.json();olderLogs.push(...report.logs);logCursor=report.nextLogCursor;renderLogs(rotationReport);}catch{$('rotation-message').textContent='更早日志读取失败。';}
};
let regionsDirty=false,geoDirty=false,ruleFingerprint='';
function ruleRows(rules){
  simpleTable('region-rules',['地区','启用','数量上限','模式','探索名额'],Object.entries(rules).sort(([a],[b])=>a.localeCompare(b)).map(([region,r])=>{
    const wrap=el('span',region);wrap.dataset.region=region;
    const enabled=el('input');enabled.type='checkbox';enabled.checked=r.enabled;enabled.dataset.field='enabled';enabled.setAttribute('aria-label',region+' 启用');
    const limit=el('input');limit.type='number';limit.min='0';limit.max='120';limit.value=r.limit;limit.required=true;limit.dataset.field='limit';limit.setAttribute('aria-label',region+' 数量上限');
    const mode=el('select');mode.append(new Option('仅限制数量','limit'),new Option('限制数量＋定期探索','explore'));mode.value=r.mode;mode.dataset.field='mode';mode.setAttribute('aria-label',region+' 模式');
    const slots=el('input');slots.type='number';slots.min='1';slots.max='5';slots.value=r.slots;slots.required=true;slots.dataset.field='slots';slots.setAttribute('aria-label',region+' 探索名额');
    for(const input of [enabled,limit,mode,slots])input.onchange=()=>{regionsDirty=true;$('region-message').textContent='有未保存的地区规则';};
    return [wrap,enabled,limit,mode,slots];
  }));
}
function readRules(){const rules={};for(const row of $('region-rules').querySelectorAll('tbody tr')){
  const code=row.querySelector('[data-region]').dataset.region;const get=k=>row.querySelector(`[data-field="${k}"]`);
  rules[code]={enabled:get('enabled').checked,limit:Number(get('limit').value),mode:get('mode').value,slots:Number(get('slots').value)};
}return rules;}
function renderRegions(report){
  const fingerprint=JSON.stringify(report.regionRules);
  if(!regionsDirty&&ruleFingerprint!==fingerprint){ruleRows(report.regionRules);ruleFingerprint=fingerprint;}
  simpleTable('region-summary',['约束地区','当前 / 上限','固定','可淘汰','候选','本轮约束 / 探索顺序'],report.regions.map(r=>[
    r.region,`${r.current} / ${r.limit??'不限'}${r.overLimit?' · 超额待合格轮次收敛':''}`,r.fixed,r.eligible,r.candidates,
    (r.blocked?'轮前达上限：禁止换入':'按剩余额度 FIFO 补入')+(r.lastOpportunity?' · 最近机会序号 '+r.lastOpportunity:' · 尚未分配探索机会')]));
  $('region-exclusions').textContent='持久化排除（保留历史）：'+report.excludedNames.join('；')+'。OTHER 仍可正常参与。';
  if(!geoDirty){$('geo-enabled').checked=report.geolocation.enabled;$('geo-use-lookup').checked=report.geolocation.useLookup;}
  $('geo-status').textContent=`${report.geolocation.enabled?'核验已启用':'核验已关闭'} · ${report.geolocation.tokenConfigured?'本地定位 · IPinfo 备用':'本地定位 · 无需 Token'} · 排队 ${report.geolocation.queued}`;
  renderGeoPicker(report);
}
async function control(url,input,target){
  $(target).textContent='正在保存…';
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});
  const result=await response.json();if(!response.ok)throw new Error(result.error);
  $(target).textContent=url.endsWith('/verify')?'已排入独立核验队列，页面刷新不会再发起查询。':'设置已保存。';return result;
}
function controlError(id,e){$(id).textContent=e.message==='ROTATION_APPLYING'?'名单正在应用，请稍后重试。':e.message==='GEO_DISABLED'?'请先启用核验。':'保存失败：请检查地区代码及数量范围。';}
$('region-add').onclick=()=>{
  const region=$('region-add-code').value.trim().toUpperCase();if(!/^(?:[A-Z]{2}|OTHER)$/.test(region)){$('region-message').textContent='请输入两位地区代码或 OTHER';return;}
  const rules=readRules();rules[region]??={enabled:true,limit:5,mode:'explore',slots:1};ruleRows(rules);regionsDirty=true;$('region-add-code').value='';$('region-message').textContent='有未保存的地区规则';
};
$('region-settings').onsubmit=async e=>{e.preventDefault();try{await control('/api/rotation/settings',{regionRules:readRules()},'region-message');regionsDirty=false;await refresh();}catch(e){controlError('region-message',e);}};
for(const id of ['geo-enabled','geo-use-lookup'])$(id).onchange=()=>{geoDirty=true;};
$('geo-settings').onsubmit=async e=>{e.preventDefault();try{await control('/api/geolocation/settings',{enabled:$('geo-enabled').checked,useLookup:$('geo-use-lookup').checked},'geo-message');geoDirty=false;await refresh();}catch(e){controlError('geo-message',e);}};
