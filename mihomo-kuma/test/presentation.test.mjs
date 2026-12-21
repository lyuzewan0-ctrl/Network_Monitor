import test from 'node:test';
import assert from 'node:assert/strict';
import {quotaRows,protectionRows,exchangeRows,textValue,preparationText,preparationProgress,chainExchangeRows,chainMemberPlan,ordinaryRegion,ordinaryExitIP,finalRegion,finalRegionStatus,backRegionSummary,backRegionPathState} from '../stability-web/presentation.mjs';
import {readFileSync} from 'node:fs';
import {tableColumns,medianSpeed,treeExitSummary} from '../stability-web/presentation.mjs';

test('speed defaults, opt-in IP columns and equal-path medians',()=>{
 const keys=['name','ip','exitIP','speed','speedCV','medianSpeed','peak'];
 for(const [view,scope,ip] of [['ordinary','active','ip'],['chain','combinations','exitIP']]){
   const visible=tableColumns(keys,view,scope);
   assert.deepEqual(visible,['name','speed','speedCV']);
   assert.deepEqual(tableColumns(keys,view,scope,'weighted',{qualityScore:true,qualityCoverage:true}),visible);
   assert.ok(tableColumns(keys,view,scope,'weighted',{[ip]:true}).includes(ip));
 }
 for(const scope of ['fronts','backs'])assert.deepEqual(tableColumns(keys,'chain',scope),['name','medianSpeed']);
 const median=values=>medianSpeed(values.map(speed=>({speed})));
 assert.equal(median([null,undefined]),null);
 assert.equal(median([10,100,null,4]),10);
 assert.equal(median([10,100,undefined,4,20]),15);
});

test('tree geography keeps partial coverage quiet and warns only for current conflicting exits',()=>{
 const us={current:true,ip:'192.0.2.1',regionStatus:'verified',region:'US',subdivision:'华盛顿州',city:'西雅图'};
 const other={...us,regionStatus:'cached',ip:'192.0.2.2',region:'JP',city:'东京'};
 const summarize=(...paths)=>treeExitSummary(paths,new Set(['city']));
 assert.deepEqual(summarize(null,{...us,current:false},{...us,manualExcluded:true}),{label:'待核验',verified:0,warning:false});
 assert.deepEqual(summarize(us,{...us,regionStatus:'cached'},null,{...other,current:false},{...other,manualExcluded:true}),
  {label:'美国 · 西雅图',verified:2,warning:false});
 assert.deepEqual(summarize(us,{...us,ip:'192.0.2.2'}),{label:'美国 · 西雅图 · 多出口 IP',verified:2,warning:true});
 assert.equal(summarize(us,{...other,regionStatus:'expired'}).label,'美国 · 西雅图 · 多出口 IP');
 assert.equal(summarize({...other,regionStatus:'pending'}).label,'待核验');
 assert.deepEqual(summarize(us,other),{label:'多地区 · 日本 / 美国',verified:2,warning:true});
 assert.equal(summarize(us,{...us,city:'塔科马',ip:other.ip}).label,'美国 · 多出口 IP');
});
test('tree display choices never expose IPs, and remain separate from flat table settings',()=>{
 const keys=['city','subdivision','ipRisk'];
 const choices=tableColumns(keys,'chain','tree');
 assert.deepEqual(choices,['city','ipRisk']);
 const custom=tableColumns(keys,'chain','tree','weighted',{city:false,subdivision:true,ipRisk:false});
 assert.deepEqual(custom,['subdivision']);
 const exit={current:true,regionStatus:'verified',region:'US',city:'西雅图',subdivision:'华盛顿州',ip:'192.0.2.1'};
 assert.equal(treeExitSummary([exit],new Set(custom)).label,'美国 · 华盛顿州');
 assert.equal(treeExitSummary([exit],new Set()).label,'美国');
 assert.equal(treeExitSummary([{...exit,subdivision:exit.city}],new Set(keys)).label,'美国 · 西雅图');
});

test('monitor tables keep technical columns optional, including for existing profiles',()=>{
 const metrics=['effectiveRegion','basis','preparation','manualExcluded'];
 const keys=['name','rank','admission','currentState','riskScore','timeoutRate','failureRate','position',...metrics];
 for(const scope of ['active','all','queue','ranked','observing','unstable']){
  const visible=tableColumns(keys,'ordinary',scope,'weighted');
  assert.ok(metrics.every(k=>!visible.includes(k)));
  assert.equal(visible[0],'name');
 }
 assert.ok(tableColumns(keys,'ordinary','active','timeout').includes('timeoutRate'));
 const old=['position','timeoutRate','verifiedAt','enteredAt','admission','currentState','rank'];
 const migrated=tableColumns(keys,'ordinary','active','weighted',{},old);
 assert.ok(!migrated.includes('rank')&&migrated.includes('currentState')&&!migrated.includes('preparation'));
 assert.ok(tableColumns(keys,'ordinary','active','weighted',{reset:true},old).includes('rank'));
});
test('chain defaults retain adjusted risk and rotation while column choices stay reversible',()=>{
 const technical=['riskScore','adjustedExcluded','commonRounds','failureRate'];
 const keys=['name','plan','adjustedRisk','rank','exitRegion','windowStart','windowEnd',...technical];
 const original=[...keys];
 for(const scope of ['fronts','backs']){
  const columns=tableColumns(keys,'chain',scope,'weighted',{},['windowStart','windowEnd']);
  assert.deepEqual(columns.slice(0,4),['name','adjustedRisk','rank','plan']);
  assert.ok(technical.every(k=>!columns.includes(k)));
  const custom=tableColumns(keys,'chain',scope,'weighted',{riskScore:true,plan:false,name:false});
  assert.ok(custom.includes('riskScore')&&custom.includes('name')&&!custom.includes('plan'));
 }
 assert.ok(tableColumns(keys,'chain','combinations').includes('riskScore'));
 assert.deepEqual(keys,original);
 assert.deepEqual(tableColumns(['name','at','batchId'],'history','events'),['name','at']);
 assert.deepEqual(tableColumns(['name','urlMasked','status','error'],'subscriptions','all'),['name','status']);
});
test('region quota distinguishes unlimited, exhausted and over-limit without changing manual values',()=>{
 const regions=[{region:'HK',limit:10,current:12,fixed:1,blocked:true},{region:'US',limit:null,current:6,fixed:0},{region:'JP',limit:5,current:3,fixed:0}],copy=structuredClone(regions);
 const rows=quotaRows(regions);assert.equal(rows[0].剩余,0);assert.equal(rows[0].超额,2);assert.equal(rows[1].剩余,'不限');assert.equal(rows[2].剩余,2);assert.deepEqual(regions,copy);
});
test('protection shows actual observation deadline and conditional protections without invented expiry',()=>{
 const rows=protectionRows({period:'24h',active:[{name:'a',reason:'observation',enteredAt:1700000000000,observeUntil:1700000001000},{name:'b',reason:'pinned'},{name:'c',reason:'recovery',freshSamples:12}]});
 assert.equal(rows[0].到期或解除条件,textValue('at',1700086400000));assert.match(rows[1].到期或解除条件,/手动/);assert.match(rows[2].到期或解除条件,/12\/30/);
});
test('exchange preview joins node proof and labels conditional time, preserving FIFO and raw timestamps',()=>{
 const r={enabled:true,nextDue:1700000000000,active:[],queue:[{key:'a',name:'候选甲',admissionVerified:true,lookup:{verifiedAt:1699999990000}}],preview:{incoming:[{key:'a',decision:'fifo'}]}};
 const row=exchangeRows(r,'incoming')[0];assert.equal(row.节点,'候选甲');assert.match(row.普通节点核验,/匹配/);assert.match(row.预计时间,/自然轮次/);assert.match(row.原因,/FIFO/);
 r.enabled=false;assert.equal(exchangeRows(r,'incoming')[0].预计时间,'轮换已暂停');assert.equal(textValue('ratio',.9),'90.0%');assert.equal(textValue('periodMs',60000),'1.0 分钟');
});

test('pending and failed exits do not imply an admission hold',()=>{
 const r={enabled:true,nextDue:1700000000000,active:[],queue:[{key:'a',name:'甲',admissionVerified:false,admissionChecked:true,lookup:{error:'query_failed'}},{key:'b',name:'乙',admissionVerified:false}],preview:{incoming:[{key:'a'},{key:'b'}]}};
 const rows=exchangeRows(r,'incoming');assert.equal(rows.length,2);assert.match(rows[0].普通节点核验,/核验失败.*不影响监控/);assert.match(rows[1].普通节点核验,/尚无有效核验结果/);
});

test('everyday toolbar contains only source and region filters, no verification or manual controls',()=>{
 const html=readFileSync(new URL('../stability-web/workspace.html',import.meta.url),'utf8');
 assert.match(html,/id="source"/);assert.match(html,/id="region"/);
 for(const id of ['verification','calibrate','manual-region','manual','clear-override'])assert.ok(!html.includes('id="'+id+'"'));
});

test('automatic preparation distinguishes scheduled, running, cache and timed retry in expected entry rows',()=>{
 assert.equal(preparationText({preparation:'scheduled'}),'手动核验已排队');
 assert.equal(preparationText({preparation:'running'}),'正在核验');
 assert.equal(preparationText({preparation:'cached'}),'复用有效缓存');
 const n={key:'a',preparation:'retry_wait',preparationRetryAt:1700000000000};
 assert.equal(preparationText(n),'等待重试时间 · '+textValue('at',n.preparationRetryAt));
 const r={enabled:true,active:[],queue:[],preview:{incoming:[n]}};
 assert.equal(exchangeRows(r,'incoming')[0].自动核验,preparationText(n));
});

test('exit progress counts only active nodes and distinguishes a disabled lookup',()=>{
 const active=[{admissionVerified:true},{lookup:{error:'timeout'}},{}];
 assert.equal(preparationProgress({active,geolocation:{enabled:true},preview:{incoming:[{admissionVerified:true}]}}),'在监出口核验 1/3 有效 · 待重试 1 · 每轮最多 1 个');
 assert.equal(preparationProgress({active,geolocation:{enabled:false}}),'出口核验已关闭');
 assert.equal(preparationText({preparation:'after_entry'}),'入池后后台核验');
});

test('chain preview presents side, tentative membership, proof scope and conditional times',()=>{
 const p={fronts:{incoming:[{key:'f',name:'前置甲',tentative:true,decision:'FIFO',verification:'等待链式前置复核',notBefore:1700000000000,waitingReason:'等待观察',retryAt:1700000001000}],outgoing:[],retained:[],candidates:[]}};
 assert.equal(chainMemberPlan(p,'fronts','f').planLabel,'预计轮入（暂定）');assert.equal(chainMemberPlan(p,'fronts','absent'),null);
 const row=chainExchangeRows(p,'fronts','incoming')[0];assert.equal(row.节点,'前置甲');assert.equal(row.核验状态,'等待链式前置复核');assert.match(row.预计时间,/条件满足后的自然轮次/);assert.equal(row.复核重试不早于,textValue('at',1700000001000));
});

test('ordinary expected entry displays verified geography separately from manual quota region and labels invalid history',()=>{
 const n={key:'a',name:'候选甲',admissionVerified:true,effectiveRegion:'JP',regionBasis:'manual',lookup:{region:'HK',ip:'192.0.2.1',verifiedAt:1700000000000}};
 const r={enabled:true,active:[],queue:[n],preview:{incoming:[{key:'a'}]}};
 let row=exchangeRows(r,'incoming')[0];assert.equal(row.核验出口地区,'香港（HK）');assert.equal(row.名额归属地区,'日本（JP）');assert.equal(row.归属依据,'手动指定');assert.equal(row.出口IP,'192.0.2.1');
 n.admissionVerified=false;n.lookup.error='config_changed';row=exchangeRows(r,'incoming')[0];assert.match(row.核验出口地区,/历史结果，当前无效/);assert.match(ordinaryExitIP(n),/历史结果/);assert.match(row.最近失败,/配置/);
 assert.equal(ordinaryRegion({lookup:{}}),'待核验');assert.equal(ordinaryRegion({lookup:{error:'tls_failed'}}),'核验失败，地区未知');
});

test('chain geography separates valid, cached, waiting and failed status from the path proof',()=>{
 const exit={current:true,region:'US',regionStatus:'cached'};
 assert.equal(finalRegion(exit),'美国（US）');assert.match(finalRegionStatus(exit),/缓存/);
 exit.region=null;exit.regionStatus='failed';assert.equal(finalRegion(exit),'待核验');assert.equal(finalRegionStatus(exit),'地区查询失败');
 exit.current=false;assert.equal(finalRegionStatus(exit),'等待有效组合路径核验');assert.equal(finalRegion(undefined),'待核验');
});

test('back geography counts each path even when exits share a cached IP, and reports incomplete coverage',()=>{
 const paths=['verified','cached','cached'].map(regionStatus=>({exit:{current:true,verified:true,region:'US',regionStatus,ip:'192.0.2.1'}}));
 const before=structuredClone(paths);
 assert.deepEqual(backRegionSummary(paths),{label:'美国（US）',verified:3,total:3,regions:['US'],pending:[]});
 assert.deepEqual(paths,before);
 paths.push({exit:null},{exit:{current:true,verified:true,regionStatus:'pending'}});
 assert.equal(backRegionSummary(paths).label,'美国（US） · 3/5 已核验');
 assert.deepEqual(backRegionSummary(paths).pending,['待核验']);
});

test('back geography exposes all conflicting valid regions without choosing a majority or historical result',()=>{
 const paths=['US','US','JP'].map(region=>({exit:{current:true,verified:true,regionStatus:'verified',region}}));
 paths.push({exit:{current:false,verified:true,regionStatus:'verified',region:'HK'}});
 const result=backRegionSummary(paths);
 assert.equal(result.label,'多地区 · JP / US · 3/4 已核验');
 assert.deepEqual(result.regions,['JP','US']);
 assert.equal(result.verified,3);
});

test('back geography distinguishes waiting, failed and expired evidence and never falls back to node labels',()=>{
 const cases=[
  [null,'待核验'],
  [{current:false,verified:true,region:'US'},'已过期（路径）'],
  [{current:false,verified:false,region:'US'},'路径核验失败'],
  [{current:true,regionStatus:'failed',region:'US'},'地区查询失败'],
  [{current:true,regionStatus:'expired',region:'US'},'已过期（地区）'],
  [{current:true,regionStatus:'pending',region:'US'},'待核验'],
  [{current:true,regionStatus:'verified',region:'unknown'},'待核验']
 ];
 for(const [exit,label] of cases){
  assert.equal(backRegionPathState(exit),label);
  const result=backRegionSummary([{name:'日本 JP',region:'JP',exit}]);
  assert.equal(result.label,label);assert.equal(result.verified,0);assert.deepEqual(result.regions,[]);
 }
 assert.equal(backRegionSummary(cases.map(([exit])=>({exit}))).label,'待核验 / 已过期（路径） / 路径核验失败 / 地区查询失败 / 已过期（地区）');
 assert.equal(backRegionSummary([]).label,'待核验');
});

test('subdivision and city are optional, deduplicated and never inferred from another path',()=>{
 const exit={current:true,verified:true,regionStatus:'verified',region:'US',subdivision:'Washington',city:'Seattle'};
 assert.equal(finalRegion(exit),'美国（US） · Washington · Seattle');
 assert.equal(ordinaryRegion({lookup:exit,admissionVerified:true}),finalRegion(exit));
 assert.equal(finalRegion({...exit,subdivision:'Seattle'}),'美国（US） · Seattle');
 const paths=[{exit},{exit:{...exit,city:'Tacoma'}},{exit:{...exit,current:false,city:'Spokane'}}];
 const summary=backRegionSummary(paths);
 assert.match(summary.label,/Seattle.*Tacoma/);assert.doesNotMatch(summary.label,/Spokane/);
 assert.deepEqual(summary.regions,['US']);
});
