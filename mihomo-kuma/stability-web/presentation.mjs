// Shared, read-only presentation helpers; no scheduling or scoring decisions.
// Use the ordinary table report's existing eligibility and exclusion policy.
// Snapshot size and currently monitored membership change at different times.
import {evaluate,facts,needsDownloads} from './node-filter.mjs';
export const needsSpeed=rules=>rules.conditions?needsDownloads(rules):['downloadScore','p20','downsideCV','avg','cv','count','tests','successRate','effectiveAvg','successAvg'].some(key=>rules[key]!=null);

// null means that at least one required measurement is missing. An unknown
// result must not become either an excellent node or a failed observation.
export function excellentNode(node,rules,speed){
 if(rules.conditions)return evaluate(rules,facts(node,speed,node.asOf));
 const values={...node,downloadScore:speed?.downloadScore,p20:speed?.p20,downsideCV:speed?.downsideCV,tests:speed?.tests,avg:speed?.avg,cv:speed?.cv,count:speed?.tests||speed?.count||null,successRate:speed?.successRate,effectiveAvg:speed?.effectiveAvg,successAvg:speed?.successAvg};
 const entries=Object.entries(rules);
 if(!entries.length||entries.some(([key])=>!Number.isFinite(values[key])))return null;
 return entries.every(([key,limit])=>['downloadScore','p20','tests','avg','count','effectiveAvg','successAvg','successRate'].includes(key)?values[key]>=limit:values[key]<=limit);
}
export function compareSubscriptions(sources,report,cohort='ranked',rules={failureRate:.01},speeds){
 if(typeof rules==='number')rules={failureRate:rules};
 const groups=new Map(sources.filter(s=>s.enabled&&s.kind==='front').map(s=>[s.id,{
  id:s.id,name:s.name,count:s.count,active:0,participants:0,samples:0,failures:0,
  histogram:[0,0,0,0,0],grades:[0,0,0,0],regions:{},latencies:[],risks:[],ranked:0,missing:0
 }]));
 for(const n of [...(report?.ranked??[]),...(report?.insufficient??[]),...(report?.unstable??[])]){
  const group=groups.get(n.sourceId);
  if(!group)continue;
  group.active++;
  if(!(n.samples>0)||!Number.isFinite(n.failures))continue;
  if(n.rankingEligible)group.ranked++;
  if(cohort!=='sampled'&&!n.rankingEligible)continue;
  if(cohort==='retained'||cohort==='incoming'){
   if(!Number.isFinite(report.lastRotationAt)||!Number.isFinite(n.enteredAt))continue;
   if((n.enteredAt<report.lastRotationAt)!==(cohort==='retained'))continue;
  }
  group.participants++;
  group.samples+=n.samples;
  group.failures+=n.failures;
  const rate=n.failures/n.samples;
  group.histogram[rate===0?0:rate<=.01?1:rate<=.05?2:rate<=.1?3:4]++;
  const speed=n.configVersion?speeds?.get('ordinary:'+n.key+'@'+n.configVersion):null;
  const result=excellentNode({...n,asOf:report.now,failureRate:rate},rules,speed);
  if(result===null)group.missing++;
  else group.grades[result?0:rate<=.05?1:rate<=.1?2:3]++;
  if(result){
   const region=/^[A-Z]{2}$/.test(n.effectiveRegion)?n.effectiveRegion:'OTHER';
   group.regions[region]=(group.regions[region]??0)+1;
  }
  if(Number.isFinite(n.p95))group.latencies.push(n.p95);
  if(Number.isFinite(n.riskScore))group.risks.push(n.riskScore);
 }
 return Array.from(groups.values(),({latencies,risks,...group})=>{
  latencies.sort((a,b)=>a-b);
  const mid=Math.floor(latencies.length/2);
  return {...group,
   failureRate:group.samples?group.failures/group.samples:null,
   risk:risks.length?risks.reduce((a,b)=>a+b,0)/risks.length:null,
   latency:latencies.length?(latencies[mid]+latencies[Math.floor((latencies.length-1)/2)])/2:null,
   latencyNodes:latencies.length,
   reliable:group.participants>group.missing?group.grades[0]:null
  };
 });
}

// One observation per node per complete day. An unknown day is never a zero.
export function subscriptionTrend(nodes,days,rules,speedDays=7){
 if(typeof rules==='number')rules={failureRate:rules};
 const daily=Array.from({length:days},()=>({tested:0,count:0}));
 const retention=[1,3,7].map(days=>({days,due:0,known:0,kept:0}));
 let tested=0,discovered=0,newTested=0,newExcellent=0,stable=0,weekTested=0;
 for(const {rates,metrics,departures,newNode} of nodes){
  const results=rates.map((failureRate,i)=>{
   if(!Number.isFinite(failureRate))return null;
   const day=metrics?.[i];
   return excellentNode({...day,failureRate},rules,day?.speeds?.[speedDays]);
  });
  if(!results.some(result=>result!==null))continue;
  tested++;
  if(newNode)newTested++;
  results.forEach((result,i)=>{
   if(result===null)return;
   daily[i].tested++;
   if(result)daily[i].count++;
  });
  const week=results.slice(-7);
  if(week.filter(result=>result!==null).length>=5)weekTested++;
  if(week.filter(Boolean).length>=5&&!departures.some(d=>d>=days-7))stable++;
  const first=results.indexOf(true);
  if(first<0)continue;
  discovered++;
  if(newNode)newExcellent++;
  for(const point of retention){
   const target=first+point.days;
   if(target>=days)continue;
   point.due++;
   const left=departures.some(d=>d>=first&&d<=target);
   if(!left&&results[target]===null)continue;
   point.known++;
   if(!left&&results[target])point.kept++;
  }
 }
 return {daily,retention,tested,discovered,newTested,newExcellent,stable,weekTested};
}

export const fieldNames={manualExcluded:'手动排除样本',manualExclusions:'手动排除时段',exclusionActive:'持续排除中',excludedDurationMs:'排除时长（毫秒）',name:'名称',key:'节点身份',id:'记录身份',at:'时间',kind:'事件类型',status:'状态',state:'状态',reason:'原因',message:'说明',code:'结果说明',error:'异常',phase:'阶段',data:'事件依据',detail:'详细说明',operation:'操作',node:'核验节点',source:'查询来源',sourceName:'来源名称',sourceId:'来源身份',nodeKey:'节点身份',profile:'配置身份',version:'版本',configVersion:'配置版本',currentVersion:'当前版本复核',scoreVersion:'评分版本',scoreScope:'评分范围',rankingPolicy:'评分门槛',rankingEligible:'正式榜资格',evaluationEligible:'评价资格',rankingReasons:'资格说明',riskScore:'风险分',failureRate:'失败率',timeoutRate:'超时率',samples:'有效样本',failures:'失败次数',timeouts:'超时次数',p95:'成功 P95（毫秒）',longestFailure:'最长连败',currentFailureStreak:'当前连败',consecutivePenalty:'连续失败惩罚',coverage:'有效覆盖',ratio:'覆盖率',spanRatio:'时间跨度覆盖',collectionRatio:'采集完整率',expected:'应有样本',observationExpected:'观察期应有样本',historyInsufficient:'历史覆盖不足',observedMs:'已观察时长',missingMs:'缺测时长',excluded:'排除记录',firstDetection:'首个检测时间',lastDetection:'最近检测',currentState:'最近检测状态',freshSamples:'恢复后有效样本',eligible:'可评价数量',count:'数量',total:'总数',valid:'有效记录',errors:'异常数',collectionErrors:'采集异常数',successes:'成功数',success:'成功数',failure:'失败情况',ok:'采集正常',round:'自然轮次',roundId:'轮次身份',purpose:'任务用途',targets:'观察对象',completed:'已完成',peakConcurrency:'峰值并发',periodMs:'目标轮次间隔',actualIntervalMs:'实际轮次间隔',durationMs:'持续时长',elapsedMs:'已观察时长',overrunMs:'超时时长',stageMs:'阶段观察期',rotationMs:'常态观察期',cooldownMs:'冷却时长',recheckFreshMs:'前置复核有效期',exitEveryMs:'组合路径核验周期',exitChecks:'路径核验数',exitErrors:'路径核验异常数',startedAt:'开始时间',completedAt:'完成时间',endedAt:'结束时间',started_at:'开始时间',ended_at:'结束时间',detected_at:'检测时间',enteredAt:'入场时间',observeUntil:'观察至少至',queriedAt:'查询时间',verifiedAt:'核验时间',provedAt:'路径证明时间',lastAttemptAt:'最近尝试时间',finishedAt:'完成时间',lastAt:'最近证据时间',since:'证据起点',windowStart:'评价窗口开始',windowEnd:'评价窗口结束',scoreStart:'计分起点',scoredAt:'评价时间',evaluatedAt:'旧矩阵评价时间',committedAt:'切换时间',archivedAt:'归档时间',nextDue:'轮换最早时间',nextCheckAt:'下次检查时间',appliedAt:'应用时间',cooldownUntil:'冷却到期',heartbeat:'采集心跳',lastSuccessAt:'最近成功',nextAt:'下次执行',snapshotAt:'快照时间',ip:'实际出口 IP',region:'地区',labeledRegion:'标注地区',effectiveRegion:'约束地区',regionBasis:'地区依据',verified:'路径核验通过',stale:'证据过期',mismatch:'版本不匹配',fallback:'使用备用地区依据',queued:'已排队',override:'手动地区',calibration:'历史核验校准',lookup:'普通节点出口核验',evidence:'核验依据',exit:'组合路径核验',exits:'组合路径核验记录',tls:'TLS 验证',authorized:'证书校验通过',protocol:'TLS 协议',coreVersion:'内核版本',chains:'实际出站路径',expectedFront:'预期前置',expectedOutbound:'预期最终出站',host:'核验目标',destinationPort:'目标端口',network:'连接协议',entryAddress:'节点入口地址',entryPort:'节点入口端口',resolvedAddresses:'入口解析参考',address:'地址',family:'地址类型',dnsEvidence:'解析证据说明',requestPath:'请求路径',transport:'传输方式',connectionId:'核验连接身份',isolatedId:'独立节点身份',targetId:'目标身份',sourceIP:'本地来源 IP',sourcePort:'本地端口',fingerprint256:'证书指纹',sourceDigest:'来源指纹',admitted:'计入评分',provenance:'记录来源',exclusion:'排除原因',latency:'延迟（毫秒）',confirmation:'确认状态',fronts:'前置',backs:'后置',outFront:'轮出前置',outBack:'轮出后置',inBack:'轮入后置',fromBatch:'原批次',batchId:'批次身份',oldBatch:'原批次',batch:'批次数量',partners:'搭档数',coveredPartners:'覆盖达标搭档',verifiedPaths:'已核验组合数',exitIPs:'核验出口 IP',worstPartnerRisk:'最差搭档风险',selectable:'可入选',selectionReason:'选择依据',selected:'拟入选后置',candidates:'候选',policy:'选择规则',backSelection:'后置选择依据',evaluation:'同批次评价',outgoing:'预计轮出',incoming:'预计轮入',decision:'选择原因',explorationRegion:'探索地区',regions:'地区名额',current:'占用',limit:'上限',fixed:'固定监控',overLimit:'存在超额',blocked:'本轮受限',requested:'请求名额',allocated:'分配名额',deferred:'暂缓原因',skipped:'跳过原因',pendingVerification:'待核验候选数',available:'采集可用于规划',needed:'需补前置数',checked:'已复核数',passed:'复核通过数',pending:'阶段切换复核',producer:'采集服务',settings:'调度设置',sourceError:'来源异常',sourceErrors:'来源异常',changed:'参数变更',removed:'移除',added:'新增',renamed:'改名',pathsRestored:'保留路径数',position:'队列位置',skipReason:'暂缓原因',observationSince:'观察起点',observationElapsedMs:'累计观察时长',firstAt:'首次证据',peerHealthyRounds:'同轮健康证据数',healthyRounds:'健康轮次',earlyEvidence:'提前轮出证据',earlyEligible:'可提前轮出',stage:'核验环节',minSamples:'最低样本数',minSpanRatio:'最低跨度覆盖',minWindowCoverageRatio:'最低窗口覆盖',minObservedMs:'最短观察时长',retentionDays:'原始历史保留天数',historyPolicy:'历史保留策略',complete:'完整矩阵达标',retained:'保留成员',checks:'复核结果',up:'检测成功'};
export const valueNames={quality_rotation:'下载质量轮换',download_quality:'下载质量',rule_protected:'自定义规则保护',excluded_decision_window:'评价窗口包含已排除时段',exclusion_undo:'排除时段撤回轮换',reverted:'已撤回',manual_exclusion:'手动排除期间，等待恢复',MANUAL_EXCLUSION:'手动排除时段',success:'成功',timeout:'超时',connection_failure:'连接失败',http_status:'状态码不符',collection_error:'采集异常',in_progress:'采集中',production:'自然生产检测',acceptance:'验收记录（不计分）',verified:'已核验',never:'尚未核验',pending_verification:'待核验',stale:'已过期',failed:'失败',running:'运行中',stopped:'已停止',applied:'已应用',pending:'待应用',deferred:'已暂缓',rotation:'正常轮换',early_rotation:'持续失败提前轮换',initialize:'首次入场',settings:'设置变更',recovery:'等待恢复后30条有效样本',observation:'完整观察期保护',pinned:'手动固定保护',samples:'有效样本不足',collection:'等待新鲜有效采集',collector:'采集未就绪',queue_empty:'候选队列为空',insufficient:'成员仍受保护或证据不足',candidate_constraints:'符合地区限制和保护条件的候选不足',region_full_at_start:'轮次开始时地区已满',region_limit:'地区上限限制',region_protected:'地区成员仍受保护',shared_budget:'本轮共享名额不足',global_eviction:'综合风险靠后',region_exploration:'地区探索名额',fifo:'按候选 FIFO 顺序',manual:'手动指定',calibration:'历史核验校准',lookup:'有效查询地区',label:'名称标注地区',current_config:'当前配置',connection_history:'兼容连接历史',sample:'组合自然采样',recheck:'链式预算内前置复核',front_screen:'前置初筛历史',back_screen:'后置观察',steady:'常态矩阵',promote:'观察完成后晋级',repair:'成员缺失后补位',rotate:'双向轮换',promotion:'矩阵阶段晋级',evaluated:'矩阵评价完成',batch_started:'批次开始',recheck_started:'前置预算复核开始',rotation_skipped:'轮换暂缓',config_boundary:'配置边界',fingerprint_update:'指纹更新（保留观察）',fronts_frozen:'冻结前置历史',current_member:'当前链式成员',cooldown:'冷却中',ordinary_unqualified:'普通池证据暂不合格',recheck_failed:'前置复核未通过',HTTP_204_VERIFIED:'204 状态及新鲜证据通过',API_HTTP_504:'检测超时',API_UNAVAILABLE:'采集接口不可用',EXIT_CHECK_UNAVAILABLE:'出口核验暂不可用',interrupted:'采集被中断',unconfirmed:'记录尚未确认',strict_changed:'配置发生变化','system-resolution-reference-only':'系统解析仅作参考，不代替实际路径核验',insufficient_samples:'样本不足',insufficient_span:'观察跨度不足',insufficient_window_coverage:'完整窗口覆盖不足',current_version_pending:'当前版本证据不足',current_version_degraded:'当前版本表现异常',missing:'缺测',paused:'已暂停',service_stop:'采集已停止'};
Object.assign(valueNames,{history_span:'有效观察跨度不足',window_coverage:'完整窗口有效覆盖不足',connection_history_across_fingerprints:'跨指纹兼容连接历史',degraded:'当前版本表现异常',pending:'等待证据',COLLECTION_HEALTHY:'最近自然轮次采集正常',confirmed:'已确认',front_pool_changed:'普通前置成员变化',retained_history:'延续原有历史'});
export const time=v=>v?new Date(v).toLocaleString('zh-CN',{hour12:false}):'—';
export const textValue=(key,value)=>{
  if(value==null)return '—';if(typeof value==='boolean')return value?'是':'否';
  if(typeof value==='number'&&(/(?:At|Until|Since)$/.test(key)||['at','since','heartbeat','detected_at','started_at','ended_at','windowStart','windowEnd','scoreStart','firstDetection','nextDue'].includes(key)))return time(value);
  if(typeof value==='number'&&/Ms$/.test(key))return value>=3600000?`${(value/3600000).toFixed(1)} 小时`:value>=60000?`${(value/60000).toFixed(1)} 分钟`:`${(value/1000).toFixed(1)} 秒`;
  if(typeof value==='number'&&(/Rate$|Ratio$/.test(key)||['ratio','spanRatio','coverage'].includes(key)))return (value*100).toFixed(1)+'%';
  return valueNames[value]??(typeof value==='number'&&!Number.isInteger(value)?value.toFixed(2):String(value));
};
Object.assign(fieldNames,{adaptiveConcurrency:'自适应并发',concurrency:'探测并发',nextLimit:'计划并发',peak:'实际并发峰值',slowRounds:'连续慢轮次',fastRounds:'连续快轮次',adaptive:'自适应',generation:'设置版本'});
fieldNames.probeInterface='探测出口网卡';
Object.assign(valueNames, {
  PROBE_INTERFACE_CHANGED:'探测出口网卡已切换，本轮未计分',
  PROBE_INTERFACE_UNAVAILABLE:'探测路径未确认，请检查物理网卡和默认路由',
  PROBE_INTERFACE_AMBIGUOUS:'多个物理出口优先级相同，请指定探测网卡',
  PROBE_INTERFACE_UNVERIFIED:'探测内核未确认出口网卡，本轮未计分',
});
export function quotaRows(regions){return regions.map(n=>({地区:n.region,上限:n.limit??'不限',占用:n.current,剩余:n.limit==null?'不限':Math.max(0,n.limit-n.current),超额:n.limit==null?0:Math.max(0,n.current-n.limit),固定:n.fixed,本轮约束:n.blocked?'本轮不再轮入':'按名额规划'}));}
export function protectionRows(r){const duration={'6h':21600000,'24h':86400000,'1week':604800000}[r.period]??0;return r.active.filter(n=>n.reason).map(n=>({节点:n.name,保护原因:textValue('reason',n.reason),到期或解除条件:n.reason==='pinned'?'手动取消固定':n.reason==='observation'?time(Math.max(n.observeUntil??0,(n.enteredAt??0)+duration)):n.reason==='recovery'?`恢复后有效样本 ${n.freshSamples??0}/30；达标后解除`:'证据达标后解除，无固定到期时间'}));}
export function exchangeRows(r,side){return (r.preview[side]??[]).map(n=>{const node=[...r.active,...r.queue].find(v=>v.key===n.key)??n;return {节点:n.name??node.name,核验出口地区:ordinaryRegion(node),出口IP:ordinaryExitIP(node),名额归属地区:regionLabel(r.preview.kind==='vacancy'?node.labeledRegion:node.effectiveRegion),归属依据:r.preview.kind==='vacancy'?'名称标注地区':textValue('regionBasis',node.regionBasis),原因:textValue('decision',n.decision??(side==='incoming'?'fifo':'global_eviction')),...(n.forecast?{等待条件:n.waitingReason}:{}),...(n.preparation?{自动核验:preparationText(n)}:{}),普通节点核验:admissionText(node),核验时间:time(node.lookup?.verifiedAt),...(node.lookup?.error?{最近失败:textValue('error',node.lookup.error)}:{}),预计时间:r.preview.kind==='vacancy'?'下个采集轮次':r.enabled?`${time(r.nextDue)} 起，条件满足后的自然轮次`:'轮换已暂停'};});}

Object.assign(valueNames,{"geo_unavailable":"本地地区库尚未就绪或未收录此 IP","token_missing":"后端 Token 未配置或无法解密","node_unavailable":"当前配置中已无此节点","config_unverified":"编译配置与运行库存无法对应","config_changed":"核验期间配置或节点身份发生变化","provider_unverified":"订阅本地缓存缺失、过期或存在不支持的覆盖","chain_unsupported":"链式依赖循环、缺失或动态策略无法确定","protocol_unsupported":"协议或附加功能尚未完成独立通道验证","dns_unsupported":"DNS 策略无法在独立实例中安全复现","tun_interference":"主 TUN 已开启，无法保证独立出站路径","core_binary":"监控专用内核缺失或校验失败","core_version":"Mihomo 版本尚未验证","instance_start":"独立实例启动或配置校验失败","instance_timeout":"独立实例启动超时","route_unverified":"实际连接链无法证明目标节点为最终出口","proxy_connect":"目标代理连接建立失败","tls_failed":"查询连接 TLS 握手或证书校验失败","request_timeout":"查询连接超时","http_unauthorized":"查询服务拒绝凭据（HTTP 401/403）","http_rate_limited":"查询服务限流（HTTP 429）","http_error":"查询服务返回非成功状态","response_too_large":"查询响应超过允许大小","invalid_response":"查询响应格式或 IP / 地区无效","query_failed":"查询未完成","interrupted":"上次核验中断，保留历史并延后自动重试","disabled":"核验已关闭"});

Object.assign(fieldNames,{before:'变更前',after:'变更后',regionRules:'地区规则',enabled:'启用',period:'轮换周期',window:'评价窗口',mode:'名额模式',slots:'探索名额',useLookup:'优先使用有效查询地区',pin:'固定监控设置',pinned:'固定监控',rows:'节点明细',note:'说明',action:'处理方式',earlyRotation:'提前轮换',thresholds:'提前轮出门槛',minimum:'最低要求',allowance:'剩余名额',minFailures:'最少失败数',dailyLimit:'每日限额',nextDue:'轮换最早时间',lastRoundAt:'最近自然轮次',lastAppliedAt:'最近轮换完成',recoveryAfter:'恢复证据起点',overdue:'已到期',resetSchedule:'重置轮换计划',inherited:'继承观察',freshSamplesRequired:'恢复后所需样本',retained:'保留成员'});
Object.assign(valueNames,{healthy:'正常',unavailable:'暂不可用',geo_calibration:'核验地区校准',geo_settings:'核验设置变更',limit:'仅限制数量',explore:'限量并探索',no_change:'地区未变化',no_result:'没有有效核验结果',config_mismatch:'配置版本不匹配',identity_mismatch:'节点身份不匹配',expired:'核验已过期',unverified:'尚未可信核验',skip:'跳过',apply:'应用','6h':'6 小时','24h':'24 小时','1week':'1 周',COLLECTOR_STOPPED:'采集服务已停止',NO_RECENT_COMPLETE_ROUND:'暂无新鲜完整自然轮次',NO_ELIGIBLE_NODES:'暂无可采集节点',COLLECTION_ERRORS:'存在采集异常'});

Object.assign(valueNames,{restart:'采集服务重启',continuity_repair:'恢复观察连续性',front_screen_complete:'前置初筛完成',initial_draw:'首次抽取',config_change:'配置发生变化',inventory:'节点库更新',admission_cancelled:'轮入已撤销',fill:'空位补入',source_change:'来源变化',region_settings:'地区规则变更',queue_source_mix:'候选来源交错合并'});
Object.assign(valueNames,{candidate_mix:'候选来源公平合并',configuration:'监控配置更新'});

Object.assign(valueNames,{verification_pending:'历史记录 · 旧版等待核验'});

Object.assign(valueNames,{fifo_forecast:'按 FIFO 与当前地区名额暂定'});

export function admissionText(n){
 if(n.admissionVerified)return '身份、版本及有效期匹配';
 if(n.lookup?.error)return '出口核验失败，按计划重试，不影响监控';
 return n.admissionChecked?'已尝试核验':'尚无有效核验结果';
}

export function preparationText(n){return ({cached:'复用有效缓存',running:'正在核验',scheduled:'手动核验已排队',after_entry:'入池后后台核验',disabled:'核验已关闭',paused:'轮换已暂停',retry_wait:'等待重试时间'}[n.preparation]??'—')+(n.preparationRetryAt?' · '+time(n.preparationRetryAt):'');}

export function preparationProgress(r){
 if(!r.geolocation?.enabled)return '出口核验已关闭';
 const rows=r.active??[],verified=rows.filter(n=>n.admissionVerified).length;
 const retry=rows.filter(n=>!n.admissionVerified&&n.lookup?.error).length;
 return '在监出口核验 '+verified+'/'+rows.length+' 有效 · 待重试 '+retry+' · 每轮最多 1 个';

}
export function chainExchangeRows(preview,axis,side){
 return (preview?.[axis]?.[side]??[]).map(n=>({节点:n.name,名单状态:n.tentative?'暂定，随证据复评':'边界已选定',原因:n.decision,
  核验状态:n.verification,核验时间:time(n.verifiedAt),等待条件:n.waitingReason,
  预计时间:`${time(n.notBefore)} 起，条件满足后的自然轮次`,...(n.retryAt?{复核重试不早于:time(n.retryAt)}:{})}));
}
export function chainMemberPlan(preview,axis,key){
 const p=preview?.[axis];if(!p)return null;
 for(const [side,label] of [['incoming','预计轮入'],['outgoing','预计轮出'],['retained','预计保留'],['candidates','待抽取候选']]){
  const n=p[side].find(n=>n.key===key);if(n)return {...n,planLabel:label+(n.tentative?'（暂定）':'')};
 }
 return null;
}

const regionNames=new Intl.DisplayNames(['zh-CN'],{type:'region'});
const regionName=code=>({HK:'香港',MO:'澳门',TW:'台湾'})[code]??regionNames.of(code);
export function regionLabel(code){
 if(!code)return '—';if(code==='OTHER')return '未识别（OTHER）';
 if(!/^[A-Z]{2}$/.test(code))return '—';
 return `${regionName(code)}（${code}）`;
}
export function placeLabel(place){
 const names=[...new Set([place.subdivision,place.city].filter(Boolean))];
 return [regionLabel(place.region),...names].join(' · ');
}
export function ordinaryRegion(n){
 const l=n.lookup??{};return l.region?placeLabel(l)+(n.admissionVerified?'':' · 历史结果，当前无效'):l.error?'核验失败，地区未知':'待核验';
}
export function ordinaryExitIP(n){return n.lookup?.ip?n.lookup.ip+(n.admissionVerified?'':' · 历史结果，当前无效'):'—';}
export function finalRegion(exit){return exit?.current&&exit.region?placeLabel(exit):'待核验';}
export function finalRegionStatus(exit){
 if(!exit?.current)return '等待有效组合路径核验';
 return ({verified:'地区已核验',cached:'复用有效 IP 地区缓存',pending:'待自然轮次补齐地区',failed:'地区查询失败',expired:'地区缓存过期，待更新',not_applicable:'前置直测，不查询最终地区',waiting_path:'等待有效组合路径核验'})[exit.regionStatus]??'待自然轮次补齐地区';
}
// Paths must be the current batch's targets, joined to their exact version's exit.
export function backRegionPathState(exit){
 if(!exit)return '待核验';
 if(!exit.current)return exit.verified?'已过期（路径）':'路径核验失败';
 if(exit.regionStatus==='failed')return '地区查询失败';
 if(exit.regionStatus==='expired')return '已过期（地区）';
 if(['verified','cached'].includes(exit.regionStatus)&&/^[A-Z]{2}$/.test(exit.region??''))return '有效';
 return '待核验';
}
// Summarize the whole current group, even when filters hide some paths.
// A current IP can disagree before the region lookup has completed.
export function treeExitSummary(exits,display){
 const current=exits.filter(e=>e?.current&&!e.manualExcluded);
 const ips=new Set(current.map(e=>e.ip).filter(Boolean));
 const valid=current.filter(e=>backRegionPathState(e)==='有效');
 const regions=[...new Set(valid.map(e=>e.region))].sort();
 const multiple=regions.length>1;
 let label=multiple?'多地区 · '+regions.map(regionName).join(' / '):'待核验';
 if(regions.length===1){
  const parts=[regionName(regions[0])];
  for(const key of ['subdivision','city']){
   if(!display.has(key))continue;
   const places=new Set(valid.map(e=>e[key]).filter(Boolean));
   if(places.size===1)parts.push(...places);
  }
  label=[...new Set(parts)].join(' · ');
 }
 if(!multiple&&ips.size>1)label+=' · 多出口 IP';
 return {label,warning:multiple||ips.size>1,verified:current.length};
}
export function backRegionSummary(paths){
 const valid=paths.filter(p=>backRegionPathState(p.exit)==='有效');
 const regions=[...new Set(valid.map(p=>p.exit.region))].sort();
 const pending=[...new Set(paths.filter(p=>backRegionPathState(p.exit)!=='有效').map(p=>backRegionPathState(p.exit)))];
 const places=[...new Set(valid.map(p=>placeLabel(p.exit)))].sort();
 const label=regions.length>1?'多地区 · '+regions.join(' / '):places.length?places.join(' / '):pending.join(' / ')||'待核验';
 return {label:label+(valid.length&&valid.length<paths.length?` · ${valid.length}/${paths.length} 已核验`:''),verified:valid.length,total:paths.length,regions,pending};
}
Object.assign(fieldNames,{subdivision:'州 / 省',city:'城市',edition:'地区库版本',localVersion:'本地数据库',regionLookup:'最终出口地区查询',regionStatus:'地区核验状态',regionQueriedAt:'地区查询时间',regionRetryAt:'地区重试时间',regionError:'地区查询异常',regionHistory:'历史地区（当前无效）',regionChecks:'地区处理数',regionQueries:'地区查询请求数',regionCacheHits:'地区缓存复用数',regionErrors:'地区查询失败数',cacheHit:'复用地区缓存',checkedAt:'绑定路径时间',retryAt:'重试不早于'});
Object.assign(valueNames,{cached:'复用有效缓存',not_applicable:'不适用',waiting_path:'等待路径核验'});
Object.assign(fieldNames,{adjustedRisk:'搭档校正风险',adjustedExcluded:'受搭档影响次数',adjustedPartners:'校正后有样本的搭档',commonRounds:'自身共性异常轮次',commonFailures:'自身共性失败次数',sustained:'持续共性异常',partnerPolicy:'搭档校正规则',quorum:'异常搭档比例门槛',controlRate:'其他路径成功比例门槛',minPeers:'最少搭档数',minRounds:'最低轮次',minRoundShare:'最低异常轮次占比',minFailureShare:'最低共性失败占比',rotation:'轮换方案'});
// Column choices only affect the table. CSV always uses the complete schema.
// Equal weight per concrete path, regardless of its number of samples.
export function medianSpeed(paths){
 const values=paths.map(p=>p.speed).filter(Number.isFinite).sort((a,b)=>a-b);
 const mid=Math.floor(values.length/2);
 return !values.length?null:values.length%2?values[mid]:(values[mid-1]+values[mid])/2;
}
export function exitReputation(row,status,now=Date.now()){
 if(!status?.enabled||row.exclusionActive)return null;
 const e=row.exit,l=row.lookup;
 const ip=e?.current&&!e.manualExcluded&&e.version===row.configVersion?e.ip:
   row.role==='active'&&row.admissionVerified&&l?.verified&&l.configVersion===row.configVersion?l.ip:null;
 if(!ip)return {label:'待核验出口'};
 if(ip.includes(':'))return {label:'IPv6 暂无评分'};
 const record=status.entries[ip];
 if(!record)return {label:'待查询'};
 const fresh=record.at<=now&&now<record.expires;
 return {record,score:fresh?record.score:null,label:fresh?String(record.score):
   record.error==='mismatch'?'出口不一致':record.error==='invalid'?'数据无效':record.error?'查询失败':'已过期'};
}

export function defaultColumns(view,scope,mode='weighted'){
 if(view==='ordinary'){
  if(scope==='queue')return ['name','position','admission','source','exitRegion','verification'];
  const rate=mode==='timeout'?'timeoutRate':'failureRate';
  return ['name',scope==='all'?'admission':'currentState',...(mode==='weighted'?['riskScore',rate]:[rate,'riskScore']),'p95','speed','downloadScore','speedCV','rank','exitRegion'];
 }
 if(view==='chain')return ({
  tree:['city','ipRisk'],
  fronts:['name','adjustedRisk','rank','plan','p95','medianSpeed','verifiedPaths','samples'],
  backs:['name','adjustedRisk','rank','plan','exitRegion','p95','medianSpeed','verifiedPaths','samples'],
  combinations:['name','currentState','riskScore','failureRate','p95','speed','downloadScore','speedCV','rank','exitRegion','exitStatus','samples'],
  plan:['name','axis','plan','decision','notBefore'],
  fifo:['name','position','status','plan']
 })[scope];
 if(view==='subscriptions')return ['name','kind','enabled','count','status','lastSuccessAt'];
 if(view==='history'&&scope==='batches')return ['name','phase','ended_at'];
 if(view==='history'&&scope==='events')return ['name','at','reason'];
}

export function tableColumns(keys,view,scope,mode,choices={},legacy){
 const defaults=defaultColumns(view,scope,mode)??keys;
 // Old settings stored the full list of hidden columns. Carry forward only
 // deliberate differences from the previous defaults, per view.
 const oldHidden=view==='ordinary'?(scope==='queue'
  ?['rank','riskScore','failureRate','timeoutRate','samples','coverage','currentState','p95','enteredAt']
  :['position','timeoutRate','verifiedAt','enteredAt','admission','source','currentState'])
  :view==='chain'?['windowStart','windowEnd']:[];
 const visible=key=>{
  if(key==='name')return true;
  if(typeof choices[key]==='boolean')return choices[key];
  if(!choices.reset&&Array.isArray(legacy)&&oldHidden.includes(key)!==legacy.includes(key))return !legacy.includes(key);
  return defaults.includes(key);
 };
 const order=[...new Set([...defaults,...keys])].filter(key=>keys.includes(key)&&visible(key));
 if(keys.includes('ipRisk')&&choices.ipRisk!==false&&!order.includes('ipRisk'))
   order.splice(order.indexOf('riskScore')+1,0,'ipRisk');
 return order;
}

export function chainWindowText(report){
 const r=report.ranking??report.evaluation;
 if(!r)return '';
 const label=({'6h':'6 小时','24h':'24 小时','1week':'一周'})[r.window]??`${r.durationMs/3600000} 小时`;
 return `最近${label} · ${time(r.windowStart)} 至 ${time(r.windowEnd)} · 仅统计当前搭档的连续兼容组合记录；轮换评价仍按 ${report.evaluation.durationMs/3600000} 小时观察期；出口与路径显示最新核验，不代表整个窗口`;
}
export function matrixProgressText(report){
 const b=report.batch,p=report.matrixPlan;
 if(!b)return '';
 if(b.focus||report.settings?.preferences?.enabled)return (report.settings?.preferences?.groups?'独立探索 · ':'权重分配 · ')+b.targets.length+' / '+(report.settings.preferences?.budget??'—')+' 条组合 · 按后置组内风险轮换';
 const current=`当前 ${b.fronts.length}×${b.backs.length}（${b.targets.length} 个组合），目标 ${p?.fronts??9}×5`;
 if(p?.expanding)return `${current}；还缺 ${Math.max(0,(p?.fronts??9)-b.fronts.length)} 个前置、${Math.max(0,5-b.backs.length)} 个后置；已有组合继续采样，前置逐个复核入场`;
 if(report.capacityPlan?.excess)return `${current}；待缩减 ${report.capacityPlan.excess} 个前置，完整观察及覆盖达标后在自然轮次边界生效`;
 if(p?.effective)return `${current}；已补齐，全部组合观察及覆盖达标后才常态轮换`;
 return `${current}；后置筛选按现存共同矩阵观察、覆盖及路径核验达标后完成，不先补回旧5×9`;
}
Object.assign(valueNames,{grow:'逐步补齐目标矩阵',sample_and_recheck:'组合采样及前置复核',expansion_admission:'扩容前置入场',expansion_complete:'目标矩阵补齐完成'});
Object.assign(fieldNames,{evidenceMatrix:'筛选依据矩阵',combinations:'组合数',inFront:'新增前置',currentFronts:'当前前置数',currentBacks:'当前后置数',currentCombinations:'当前组合数',expanding:'正在逐步扩容',missingFronts:'距目标缺少前置数'});

Object.assign(valueNames,{capacity:'监控池容量调整',manual_capacity:'手动缩容',capacity_change:'容量调整，延续已有观察'});

// Browser-only preferences shared by all Network Monitor pages.
export function initializeAppearance() {
  const key = 'network-monitor-density';
  const root = document.documentElement;
  const normalize = value => value === 'compact' ? 'compact' : 'comfortable';
  let density = 'comfortable';
  try { density = normalize(localStorage.getItem(key)); } catch {}
  root.dataset.density = density;

  function bind() {
    const picker = document.getElementById('ui-density');
    if (!picker) return;
    const menu=document.getElementById('app-menu');
    if(menu){
      document.addEventListener('click',event=>{if(!menu.contains(event.target))menu.open=false;});
      menu.addEventListener('keydown',event=>{
        if(event.key==='Escape'){menu.open=false;menu.querySelector('summary').focus();event.stopPropagation();}
      });
    }
    picker.value = density;
    picker.addEventListener('change', () => {
      density = normalize(picker.value);
      root.dataset.density = density;
      try { localStorage.setItem(key, density); } catch {}
    });
    window.addEventListener('storage', event => {
      if (event.key !== key && event.key !== null) return;
      density = normalize(event.newValue);
      root.dataset.density = density;
      picker.value = density;
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, {once: true});
  else bind();
}

Object.assign(fieldNames,{normal:'常规轮换',normalPercent:'常规轮出比例（%）',quota:'本轮名额',used:'已用名额',remaining:'剩余名额',percent:'轮出比例（%）',quality:'下载质量轮换',downloadScore:'下载质量分',score:'评分',p20:'P20 Mbps',downsideCV:'下行波动率',
  cv:'波动 CV',mean:'均速 Mbps',tests:'有效测速',bottomRank:'末位排名',formula:'评分公式',capacity:'池容量',validFailures:'有效测速失败'});
