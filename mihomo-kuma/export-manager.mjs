import {downloadEvidence} from './export-filter.mjs';
import {emptyFilter,needsDownloads} from './stability-web/node-filter.mjs';
import {newSelection,predicate} from './stability-web/selection-tree.mjs';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {SourceVault} from './source-vault.mjs';
import {StabilityStore} from './stability-store.mjs';
import {snapshot} from './stability-analysis.mjs';
import {activeRules} from './manual-exclusions.mjs';
import {chainReport} from './chain-api.mjs';
import {safeName,yaml} from './subscription-model.mjs';
import {currentRules} from './rule-store.mjs';
import {configHash} from './source-catalog.mjs';
import {digest} from './core.mjs';
import {settings,selectExport,chainFrontIdentity,monitoredPins} from './export-selection.mjs';
import {ordinarySettings,readSpeeds,selectOrdinary} from './ordinary-export.mjs';
import {pathEvidence,pathSuffix} from './path-policy.mjs';
import {buildExport} from './export-template.mjs';
import {publishExport,exportFile} from './export-files.mjs';
import {formatExport} from './export-format.mjs';
import {validateExport} from './export-validation.mjs';

import {clientFor,clients,registryFor,clientSettings,exportTarget,isFixed} from './export-clients.mjs';
import {applyScene,catalog,scenes,presets,scenario,defaultsFor} from './export-scenes.mjs';
import {conversionCopy,rebuildTemplate,parseTemplate,fetchTemplate,revision,describeTemplate,withVersion,convertIni,cacheRules,editableCopy,diffTemplate} from './template-library.mjs';
import {selectCompatible} from './export-compatibility.mjs';
import {inspectChain} from './export-chain.mjs';
import {exportPlan,encodePlan,verifyFormat} from './export-plan.mjs';
// Desktop preflight and legacy UI fixtures iterate only the two chain targets.
export const TARGETS=Object.keys(clients).filter(id=>clients[id].legacy);
export {exportTarget};
export function exportVault(root,target='mihomo',ordinary=false){
 if(ordinary)return new SourceVault(root,'export-ordinary-'+exportTarget(target));
 return new SourceVault(root,exportTarget(target)==='mihomo'?'export-settings':'export-'+target);
}
function collectionIssue(collection){
 if(collection.ok)return null;
 if(collection.sourceErrors?.length)return '普通池来源异常，请检查订阅来源后重试。';
 if(collection.code==='PROBE_INTERFACE_UNAVAILABLE')return '检测网卡不可用，请检查网络连接，等待下一轮检测。';
 if(collection.code==='COLLECTOR_STOPPED')return '普通池采集已停止，请检查监控服务。';
 return '普通池最近一轮检测不完整，请等待下一轮后重试。';
}
export function chainIssue(chain,now,tree=false){
 if(!chain?.batch?.targets.length)return null;
 if(chain.state!=='running')return '链式采集已停止，请检查监控服务。';
 if(chain.sourceError)return '链式来源异常，请检查订阅来源后重试。';
 const r=chain.round,age=now-r?.completedAt;
 if(!r||!Number.isFinite(age)||age<0||!(age<=Math.max(90000,r.periodMs*1.5))||r.session!==chain.producer?.session)
  return '链式检测数据已过期，请等待采集恢复后重试。';
 if(r.error||r.collectionErrors)return '链式池最近一轮检测不完整，请等待下一轮后重试。';
 if(r.purpose==='recheck'||r.batchId!==chain.batch.id&&!(tree&&chain.batch.targets.some(t=>t.retainedSample)))
  return '链式池正在轮换，请等待新一轮检测后重新预览。';
 return null;
}
export function readExportEvidence(root,window,asOf,onlyOrdinary=false,days){
 const now=asOf??Date.now();
 const file=path.join(root,'runtime','stability.sqlite');
 const store=new StabilityStore(file,{readOnly:true});let report,exclusions,policy,reputation,poolHolds;
 try{poolHolds=store.meta('rotation')?.pool?.holds;policy=currentRules(store);reputation=store.meta('ipReputation');report=snapshot(store,{window,now,table:true});exclusions=activeRules(store);}finally{store.close();}
 // Avoid sending thousands of per-minute timelines over worker IPC.
 const ordinary=['ranked','unstable','insufficient','paused'].flatMap(k=>report[k]??[]).map(
  n=>{
   const {key,sourceId,active,enteredAt,configVersion,exclusionActive,coverage,riskScore,samples,currentVersion,rankingEligible,
    effectiveRegion,p95,failureRate}=n;
   return {currentState:n.currentState,observeUntil:n.observeUntil,sourceName:n.sourceName,lookup:n.lookup,timeoutRate:n.timeoutRate,longestFailure:n.longestFailure,key,sourceId,active,enteredAt,configVersion,observationVersions:n.observationVersions,observationVersion:n.observationVersion,exclusionActive,coverage,riskScore,samples,currentVersion,rankingEligible,
    ruleOrder:n.ruleOrder,ruleFlags:n.ruleFlags,ruleTags:n.ruleTags,ruleHits:n.ruleHits,ruleDataError:n.ruleDataError,
    effectiveRegion,p95,failureRate};
  });
 const unreliable=rows=>policy.filtersExport&&policy.usesSpeed&&rows.some(n=>n.ruleDataError);
 if(onlyOrdinary&&unreliable(ordinary))throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
 const ruleContext=policy.custom?{rulePlan:policy.plan,ruleRevision:policy.revision}:{};
 const fileQuality=path.join(root,'runtime','quality.sqlite');
 if(onlyOrdinary){
  const lastRotationAt=report.lastRotationAt;
  if(days!==undefined)downloadEvidence(fileQuality,ordinary,'ordinary',days,now,exclusions,policy.quality.ordinary);
  else try{readSpeeds(path.join(root,'runtime','quality.sqlite'),ordinary,window,now,exclusions);}
  catch{return {...ruleContext,poolHolds,ordinary,exclusions,lastRotationAt,healthy:report.collection.ok,speedError:true};}
  return {...ruleContext,poolHolds,ordinary,exclusions,reputation,lastRotationAt,healthy:report.collection.ok,issue:collectionIssue(report.collection)};
 }
 // A week of history can take seconds to read. Date the independent chain
 // transaction when it starts so a recently completed round isn't in the future.
 const chainNow=asOf??Date.now();
 const chain=chainReport({window,exportOnly:true,exportAdmissions:true,now:chainNow,exclusionFile:file},path.join(root,'runtime','chain.sqlite'));
 const {collection}=report,ordinaryIssue=collectionIssue(collection);
 // Tree selection only admits measured chain paths. A partial or aborted
 // ordinary round supplies no scores to it. Keep source, interface, freshness
 // and liveness checks, and retain both pool checks for legacy recipes.
 const ordinarySampleFailure=chain?.batch?.targets.length>0&&!collection.sourceErrors.length&&(
  collection.code==='COLLECTION_ERRORS'||
  collection.code==='INTERNAL_ERROR'&&collection.round?.error==='INTERNAL_ERROR');
 const issue=chainIssue(chain,chainNow,true)??(ordinarySampleFailure?null:ordinaryIssue);
 const healthy=!ordinaryIssue&&!chainIssue(chain,chainNow);
 if(unreliable(chain?.ranking?.targets??[]))throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
 if(policy.revision!==chain?.ruleRevision&&chain?.batch)throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
 downloadEvidence(fileQuality,chain?.ranking?.targets??[],'chain',days,chainNow,exclusions,policy.quality.chain);
 return {...ruleContext,ordinary,exclusions,reputation,chain,healthy,treeHealthy:!issue,issue};
}
// Old encrypted publications have only the original acknowledgement text.
function hasProtocolConsent(record){
 if(!Array.isArray(record.accepted))return false;
 if(record.consent===undefined)return record.accepted.some(s=>typeof s==='string'&&s.startsWith('实验性协议 · '));
 return Array.isArray(record.consent)&&record.consent.length>0&&record.consent.every(entry=>
   entry?.code==='EXPERIMENTAL_PROTOCOL'&&Number.isSafeInteger(entry.index)&&entry.index>=0&&
   typeof entry.role==='string'&&entry.role.length>0&&record.accepted[entry.index]===protocolWarning(entry.role,record.settings.format));
}
function protocolWarning(role,format){
 return '实验性协议 · '+role+' · '+format+'，请核对客户端版本、认证、传输及刷新，尚未验证设备。';
}
function publicSettings(s){
 const result=structuredClone(s);delete result.local.secret;
 result.local.secretConfigured=!!s.local.secret;
 return result;
}
// A collection round can reorder a fallback group or refresh Smart weights
// while a native validator is running. Only these fields may trigger a single
// full revalidation. Keep credentials, membership, exits and rules in the guard.
function rankingGuard(input){
 const groups=input.config['proxy-groups'];
 if(!Array.isArray(groups))return null;
 const stable=groups.map(g=>{
  if(!['smart','fallback'].includes(g.type)||!Array.isArray(g.proxies))return g;
  const group={...g,proxies:[...g.proxies].sort()};
  if(g.type==='smart')delete group['policy-priority'];
  return group;
 });
 return configHash({...input,config:{...input.config,'proxy-groups':stable}});
}
function differences(last,config,current){
 const previous=last?.selected??[],before=new Map(previous.map(p=>[p.id,p.version])),ids=new Set(current.map(p=>p.id));
 const fields=last?[...new Set([...Object.keys(last.config),...Object.keys(config)])]
  .filter(k=>configHash(last.config[k]??null)!==configHash(config[k]??null))
  .map(k=>k+'：'+(last.config[k]===undefined?'新增':config[k]===undefined?'移除':'已调整（不展示凭据值）')):[];
 return {
  added:current.filter(n=>!before.has(n.id)).map(n=>n.name),
  removed:previous.filter(n=>!ids.has(n.id)).map(n=>n.name),
  changed:current.filter(n=>before.has(n.id)&&before.get(n.id)!==n.version).map(n=>n.name),
  configuration:!!last&&last.configHash!==configHash(config),fields
 };
}
function legacyRoutes(config){
 // Compare business choices without treating rotation of concrete nodes as a rule edit.
 const groups=config['proxy-groups']??[],known=new Set(groups.map(g=>g.name));
 return groups.flatMap(g=>{
  const via=g.proxies.filter(n=>known.has(n)||['DIRECT','REJECT','REJECT-DROP','PASS','GLOBAL'].includes(n));
  return via.length?[{name:g.name,type:g.type,via}]:[];
 });
}
const automaticErrors=new Set(['EXPORT_KERNEL_INCOMPATIBLE','EXPORT_PREVIEW_BLOCKED','EXPORT_PREVIEW_CHANGED','EXPORT_PUBLICATION_FAILED','EXPORT_GEO_DATA_MISSING','EXPORT_EVIDENCE_UNAVAILABLE','EXPORT_SOURCE_UNAVAILABLE','EXPORT_EXIT_CHANGED']);
const needsConsent=(c,s)=>c.experimental||c.experimentalTemplates&&Object.hasOwn(presets,s.scene);
const experimentalWarning=c=>!c.chain||c.experimentalTemplates?'实验性完整配置 · '+c.label+' · '+c.version+'，待真机验证。请先核对客户端导入、分流和刷新行为。确认后开放本实例下载和订阅。':'实验性链式配置 · '+c.label+' · '+c.version+'。客户端可能忽略链路字段，须先在隔离环境核对两跳和全部失效行为。确认后开启本实例的配置下载和订阅。'+
 (c.validator==='shadowrocket'?'「核对两跳」组首项为 REJECT，每次导入或刷新后先核对「代理通过」，勿直接启用。':'');
const checkedSchedule=({enabled,intervalMinutes,verifiedSnapshot=false},startAt)=>{
 if(typeof enabled!=='boolean'||typeof verifiedSnapshot!=='boolean'||!Number.isInteger(intervalMinutes)||intervalMinutes<1||intervalMinutes>10080)throw Error('EXPORT_INVALID_SETTINGS');
 return {enabled,intervalMinutes,verifiedSnapshot,startAt};
};
export const recommendedSchedule={enabled:true,intervalMinutes:60,verifiedSnapshot:false};
const policyDefault={enabled:false,intervalMinutes:30,verifiedSnapshot:false};
export class ExportManager{
 constructor(root,{target='mihomo',ordinary=false,vault=exportVault(root,target,ordinary),library,evidence=(w,days)=>readExportEvidence(root,w,undefined,ordinary,days),
  validate=(config,options)=>validateExport(config,root,options),publish=publishExport,clock=Date.now,templates,templateFetch=fetchTemplate,profileId=''}={}){
  Object.assign(this,{root,target:exportTarget(target),vault,library,evidence,validate,publish,clock,templateFetch,profileId});
  // Share the existing encrypted template library without copying its secrets
  // into a second settings file. Drafts, validation and commits stay independent.
  if(!clientFor(target).legacy&&publish===publishExport)this.publish=async()=>{};
  this.ordinary=ordinary;this.publicationKey=ordinary?'ordinary-'+target:target;
  this.templates=templates??(()=>this.state.templates);
  this.queue=Promise.resolve();this.previews=new Map();this.running=false;
 }
 async init(){
  this.state=await this.vault.read();this.state.templates??={};
  const last=this.state.last;
  if(last){
   clientSettings(this.target,this.ordinary,last.settings);
   if(!last.config||(last.settings?.routingMode==='ordinary')!==this.ordinary||(last.settings?.target??'mihomo')!==this.target)throw Error('EXPORT_INVALID_RECORD');
   last.output??=yaml.stringify(last.config);last.configHash??=configHash(last.config);
   if(configHash(last.config)!==last.configHash)throw Error('EXPORT_INVALID_RECORD');
   const c=clientFor(this.target,this.ordinary,last.settings.format);
   this.checkRecord(last);
   if(!c.legacy&&c.validator!=='mihomo')verifyFormat(last.config,last.output,c);
   await this.publish(this.root,Buffer.from(last.output),this.publicationKey);
  }
  this.publishedLast=last??null;
  this.schedule={lastAt:null,result:null,error:null,...this.state.run};
  return this;
 }
 serial(fn){const next=this.queue.then(fn);this.queue=next.catch(()=>{});return next;}
 normalize(value){
  if(value?.target!==undefined&&value.target!==this.target)throw Error('EXPORT_INVALID_TARGET');
  const client=clientFor(this.target,this.ordinary,value?.format);
  if(!client.legacy)value={policy:{type:'select'},...this.ordinary?{scene:client.nodes?'legacy':'daily'}:
   {scene:'fixed',guided:true,routingMode:'per-back',...client.single?{perBackLimit:1}:{}},...value};
  const output={...clientSettings(this.target,this.ordinary,value),...scenario({...value,target:this.target})};
  if(this.ordinary)return {...ordinarySettings(this.target,value),...output};
  const defaults=this.target==='concord'?{routingMode:'per-back',policy:{type:'smart'}}:{};
  const normalized=settings({...defaults,...value,...output,target:this.target});
  if(normalized.tree&&(!normalized.guided||normalized.routingMode!=='per-back'))delete normalized.tree;
  return normalized;
 }
 fresh(){
  const base=clientFor(this.target,this.ordinary),c=base.native??base;
  const type=['smart','fallback'].find(t=>c.policies.includes(t))??c.policies[0];
  return this.normalize({guided:true,routingMode:'per-back',format:c.formats[0],scene:c.nodes?'legacy':'smart',
   tree:newSelection(),filters:emptyFilter(),policy:{type},window:'24h',allowNewAdmissions:false,dnsMode:'default',perBackLimit:c.single?1:5,
   exitMode:!this.ordinary&&c.single?'fixed':'pool',
   customRules:[],...this.ordinary&&c.single?{selectionMode:'global',totalLimit:1,globalGroup:false,regionGroups:false}:{}});
 }
 current(){
  const saved=this.state.draft??this.state.last?.settings;
  if(saved)return this.normalize(saved);
  return this.fresh();
 }
 async persist(next){await this.vault.write(next);this.state=next;}
 async capture(id,name,doc,updatedAt=this.clock()){return this.serial(async()=>{
  if(!doc.rules&&!doc['proxy-groups'])return;
  const hash=configHash(doc);
  if(this.state.templates[id]?.hash===hash&&this.state.templates[id].name===safeName(name))return;
  const template={id,name:safeName(name),updatedAt,hash,doc:structuredClone(doc)};
  const templates=withVersion(this.state.templates,template);
  if(Buffer.byteLength(JSON.stringify(templates))>64*1024*1024)throw Error('EXPORT_TEMPLATE_LIMIT');
  await this.persist({...this.state,templates});
 });}
 async importTemplate({action='import',id,name,raw,url,hash,format,destination,outputFormat,allowExternal=false},ordinary=this.ordinary){
  const templates=this.state.templates,prior=revision(templates,id,hash);
  const fail=()=>{throw Error('EXPORT_INVALID_TEMPLATE');};
  if(action!=='import'&&!prior)fail();
  if(action==='convert'){
   const client=clientFor(destination,ordinary,outputFormat);
   if(client.single)fail();
   return this.saveTemplate(conversionCopy(prior,destination,client));
  }
  if(action==='edit')return {raw:editableCopy(prior)};
  if(action==='diff')return {fields:diffTemplate(templates[id],prior)};
  if(action==='rollback')return this.serial(async()=>{
   const item={...prior,updatedAt:this.clock()};
   await this.persist({...this.state,templates:withVersion(this.state.templates,item)});
   return describeTemplate(item);
  });
  if(action==='refresh'){url=prior.source;name=prior.name;format=prior.format;if(!url)fail();}
  if(action==='cache'){
   if(!allowExternal)fail();
   try{
    const cached=await cacheRules(prior,this.templateFetch);
    return this.saveTemplate({id:'cache-'+configHash(id).slice(0,24),name:prior.name+' · 离线',format:'converted',
     ...cached,issues:prior.issues});
    }catch(e){throw Error(['EXPORT_RULESET_EMPTY','EXPORT_RULESET_UNSUPPORTED'].includes(e.message)?e.message:'EXPORT_TEMPLATE_DOWNLOAD');}
  }
  if(!['import','refresh'].includes(action)||typeof name!=='string'||!name.trim()||name.length>160)fail();
  if(url){
   try{raw=(await this.templateFetch(url)).toString('utf8');}
   catch{throw Error('EXPORT_TEMPLATE_DOWNLOAD');}
  }
  if(typeof raw!=='string'||!raw.length||Buffer.byteLength(raw)>5242880)fail();
  const key='import-'+configHash(name).slice(0,24);
  if(format==='ini'||/^\s*\[custom\]/mi.test(raw)){
   const converted=convertIni(raw);
   if(action==='refresh'&&converted.issues.length)throw Error('EXPORT_TEMPLATE_DOWNLOAD');
   const original=await this.saveTemplate({id:key,name,raw,format:'ini',doc:{},source:url});
   const result=await this.saveTemplate({id:'converted-'+key,name:name+' · 转换',format:'converted',...converted});
   return {...result,originalId:original.id};
  }
  const doc=parseTemplate(raw);
  return this.saveTemplate({id:key,name,raw,doc,source:url,format:'clash'});
 }
 saveTemplate(input){return this.serial(async()=>{
  const old=this.state.templates[input.id];
  const item={...input,name:safeName(input.name),updatedAt:this.clock(),hash:configHash([input.doc,input.raw,input.issues,input.changes])};
  const templates=withVersion(this.state.templates,item);
  if(Buffer.byteLength(JSON.stringify(templates))>64*1024*1024)throw Error('EXPORT_TEMPLATE_LIMIT');
  await this.persist({...this.state,templates});
  return {...describeTemplate(templates[item.id]),fields:diffTemplate(old,item)};
 });}
 automation(){
  const options=this.state.automation??policyDefault;
  return {...options,...this.schedule,running:this.running,nextAt:options.enabled?
   Math.max(options.startAt??0,(this.schedule.lastAt??0)+options.intervalMinutes*60000):null};
 }
 editVersion(){
  return configHash([this.publicationKey,this.profileId,this.current(),this.state.draftAt,
   this.state.last?.at,this.state.last?.configHash,this.state.previous?.at,this.state.automation]);
 }
 assertVersion(expected){
  if(expected!==undefined&&expected!==this.editVersion())throw Error('EXPORT_PREVIEW_CHANGED');
 }
 status(){
  const last=this.state.last;
  return {recommendOnPublish:!!this.state.recommendOnPublish,recommended:publicSettings(this.fresh()),recommendedSchedule,clients:registryFor(this.ordinary),scenes,presets,catalog,defaults:Object.fromEntries(Object.keys(scenes).map(key=>[key,defaultsFor(key)])),target:this.target,ordinary:this.ordinary,settings:publicSettings(this.current()),hasDraft:!!this.state.draft,lastAt:last?.at??null,
   previousAt:this.state.previous?.at??null,automation:this.automation(),editVersion:this.editVersion(),
   publishedPaths:(last?.selected??[]).flatMap(({id,version})=>{
    const name=last.aliases?.['pair:'+id];
    return typeof name==='string'?[{id,version,name}]:[];
   }),
   lastSettings:last?publicSettings(this.normalize(last.settings)):null,
   templates:Object.values(this.templates()).map(describeTemplate)};
 }
 async prepare(input=this.current(),reviewed=null,{remember=true,automatic=false,inventory:details=false}={}){
  const s=this.normalize(input);
  const speedSort=this.ordinary&&[s.by,...Object.values(s.regionRules).map(r=>r.by)].some(by=>by&&!['risk','latency'].includes(by));
  const days=s.filters?(details||needsDownloads(s.filters)||speedSort?s.filters.days:0):undefined;
  const evidence=await this.evidence(s.window,days),data=this.library();
  const recipe=isFixed(s)&&!this.ordinary&&s.routingMode==='per-back'?
   {...s,guided:true,groupScope:'custom',selectedBacks:s.fixedBack?[s.fixedBack]:[]}:s;
  const selection=this.ordinary?selectOrdinary(data,evidence,s,this.clock()):selectExport(data,evidence,recipe,this.clock(),reviewed?.ids);
  const healthy=s.tree?evidence.treeHealthy??evidence.healthy:evidence.healthy;
  if(s.tree&&healthy===false)selection.errors.push(evidence.issue??'监控数据已过期，请待采集恢复后重试。');
  if(evidence.speedError&&needsDownloads(s.filters))throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
  if(this.ordinary&&evidence.speedError)selection.warnings.push('测速记录暂不可用，缺少测速的节点按稳定性排序。');
  // A disappeared, degraded, excluded or expired member cannot veto its
  // replacement. Reuse the same evidence snapshot and all current gates.
  let viable=[];
  if(!reviewed&&s.independent&&s.confirmChanges&&s.routingMode==='per-back'&&this.state.last){
   const fixedPairs=this.state.last.selected.map(n=>n.id);
   if(s.tree){
    const scope=predicate(s.tree);
    const eligible=new Set(selection.choices.filter(r=>r.eligible&&scope.has(r)).map(r=>r.id));
    viable=this.state.last.selected.filter(n=>eligible.has(n.id));
   }else viable=selectExport(data,evidence,s,this.clock(),fixedPairs).selected;
  }
  if(this.ordinary&&!reviewed&&s.confirmChanges&&s.mode==='follow'&&this.state.last){
   const eligible=new Set(selection.members.filter(n=>n.eligible&&!s.excludeFronts.includes(n.id)).map(n=>n.id));
   viable=this.state.last.selected.filter(n=>eligible.has(n.id));
  }
  if(reviewed&&!this.ordinary){
   const order=new Map(reviewed.ids.map((key,i)=>[key,i]));
   selection.selected.sort((a,b)=>order.get(a.id)-order.get(b.id));
  }
  const reviewIds=selection.selected.map(n=>n.id);
  // Keep the existing compatibility audit and risk confirmation for paths
  // removed before quotas. Malformed or fixed paths still block publication.
  if(selection.incompatible?.length)selection.selected.push(...selection.incompatible);
  delete selection.incompatible;
  const skipped=selectCompatible(selection,data,s,this.ordinary);
  const bound=s.templateId?revision(this.templates(),s.templateId,s.templateHash):null;
  const template=bound&&bound.format!=='ini'?rebuildTemplate(bound,s):null;
  if(template?.destination&&template.destination!==this.target)selection.errors.push('该转换副本属于其他客户端，请使用原模板重新转换。');
  if(template?.errors.length)selection.errors.push(...template.errors);
  if(reviewed&&!this.ordinary){
   // Recheck exclusions, proofs, versions and quotas without replacing the
   // reviewed membership in response to a new measurement.
   if(s.mode==='follow'&&s.scope==='pool'&&selection.selected.some(n=>!n.pairMonitored&&!n.pinned))selection.errors.push('当前链式监控池已轮换，请重新预览');
   selection.settings=s;
  }
  if(s.dnsMode!=='inherit'&&template)selection.settings={...selection.settings,inherit:{...s.inherit,dns:false}};
  if(s.templateId&&!template)selection.errors.push('所选模板快照已缺失，请重新选择或导入');
  const last=this.state.last;
  const oldNames=Object.entries(last?.aliases??{}).some(([id,name])=>name.endsWith(pathSuffix(id)));
  // Manual publication must validate the exact group order and weights shown
  // in the preview. Replay only ranking inputs, after live filters and quotas.
  // Keep the current evidence on the selected records and in the token checks.
  const render=reviewed?.ranking?{...selection,selected:selection.selected.map(row=>{
   const rank=reviewed.ranking.get(row.id);
   return rank&&rank.policySource===row.policySource?{...row,...rank}:row;
  })}:selection;
  const built=buildExport(data,render,template,last?.aliases,automatic&&oldNames);
  if(!automatic&&oldNames&&this.state.automation?.enabled)
   selection.warnings.push('自动发布沿用旧名称。手动发布后将改用简洁名称，客户端可能需要重新选择一次出口。');
  const routes=applyScene(built,s,selection.selected);
  if(s.routingMode==='per-back'&&s.groupScope==='custom'&&s.guided&&!isFixed(s)&&Object.hasOwn(presets,s.scene)){
   if(s.selectedBacks.some(key=>!selection.selected.some(n=>n.backKey===key)))selection.errors.push('指定后置没有合格路径，已阻止发布。');
  }
  const plan=exportPlan(built,selection),{notes,client}=plan,current=selection.selected;
  built.strictChain=!this.ordinary&&(isFixed(s)||Object.hasOwn(presets,s.scene));
  const config=encodePlan(plan,built);
  if(template&&s.inherit.rules){
   const groups=new Map(plan.groups.map(g=>[g.name,g]));
   for(const rule of plan.rules.slice(0,500)){
    const parts=rule.split(','),via=parts.at(-1)==='no-resolve'?parts.at(-2):parts.at(-1);
    const group=groups.get(via);
    const label=safeName(parts[0]),target=safeName(via)+(group?' → '+group.proxies.slice(0,3).map(safeName).join(' / ')+(group.proxies.length>3?'…':''):'');
    const previous=routes.at(-1);
    if(previous?.label===label&&previous.target===target)previous.count++;
    else routes.push({label,target,count:1});
   }
   if(plan.rules.length>500)selection.warnings.push('业务出口摘要仅展示前 500 条规则，生成时保留完整顺序。');
  }
  const risks=skipped.map(({reason,count})=>'跳过 '+count+(this.ordinary?' 个节点':' 条完整组合，不补入其他路径')+' · '+reason);
  // Each new protocol and role needs its own review. A legacy blanket
  // confirmation must not enroll a subscription into an expanded dialect.
  const extensions=plan.definitions.filter(n=>client.extensions?.includes(n.type)||
    client.validator==='sing-box'&&n.udp!==undefined&&['vmess','vless','trojan','ss'].includes(n.type)||
    ['loon','loon-conf'].includes(client.validator)&&n.type==='trojan'&&['ws','grpc'].includes(n.network)||
    ['xray','sing-box','stash'].includes(client.validator)&&(n.network==='grpc'||n.flow||n['client-fingerprint']||n['ws-headers']||n['ws-path']||n.type==='vless'&&(n.alterId!==undefined||n.encryption!==undefined)));
  const roles=[...new Set(extensions.map(n=>n.type+' '+(this.ordinary?'普通':n['dialer-proxy']?'后置':'前置')))].sort();
  const consent=[];
  for(const role of roles){
   consent.push({code:'EXPERIMENTAL_PROTOCOL',role,index:risks.length});
   risks.push(protocolWarning(role,s.format));
  }
  // Include both ends. Even a credential change on a non-extended landing
  // changes the approved path. The digest stays in the encrypted record.
  const extensionHash=extensions.length?configHash(plan.definitions.map(({name,...node})=>node)):null;
  if(!this.ordinary&&s.target==='cmfa'&&plan.definitions.some(n=>n.type==='mieru'))
   risks.push('CMFA 2.11.38 的 Mieru 前置在模拟器更新后曾无法连接，即使健康探测成功也须检查实际流量。请在隔离设备复验，勿用于日常流量。');
  if(client.validator==='shadowrocket'){
   if(plan.definitions.some(n=>n['reality-opts']))risks.push('实验性 Reality Vision。请核对客户端是否完整识别公钥、短 ID、指纹和 Vision。');
   if(plan.definitions.some(n=>n.network==='ws'))risks.push('实验性 WebSocket。请核对客户端中的路径、Host 和 TLS。');
   if(!this.ordinary&&plan.definitions.some(n=>n.udp))risks.push('链式配置仅用于 TCP。已关闭相关节点的 UDP 转发，不支持时拒绝连接。');
  }
  if(needsConsent(client,s))risks.push(experimentalWarning(client));
  if(template?.changes.length)risks.push('模板转换会重建绑定关系，请核对业务出口。');
  if(template&&!client.legacy&&client.validator!=='mihomo')risks.push('转换仅保留可映射的节点、策略组和分流规则，DNS 和本地设置交由客户端。');
  if(template?.format==='converted')risks.push('请确认转换副本的有序规则和策略组。');
  if(client.nodes){built.policies=[];built.notes=[];}
  selection.counts.nodeDefinitions=plan.definitions.length;
  if(isFixed(s)&&current.some(n=>!n.verified))risks.push('固定后置含未核验路径，无法确认当前出口 IP。');
  if(template?.raw&&built.notes.some(n=>n.code==='INHERITANCE_DISABLED'&&n.field==='rules'))risks.push('关闭规则继承会改变流量去向，请核对兜底规则。');
  if(template&&built.notes.some(n=>n.code==='REGION_FALLBACK')&&template.raw)risks.push('地区没有匹配成员，请核对改用的出口或拒绝策略。');
  if(template?.raw&&built.dependencies.length)risks.push('模板将使用外部依赖，请核对来源和用途。');
  if(!automatic&&last&&isFixed(s)&&current.some(n=>last.exitPins?.[n.backKey]&&last.exitPins[n.backKey]!==n.exitIP))
   risks.push('已记录的固定出口 IP 已变化或缺少有效核验，请先核实后置和出口。');
  const changes=differences(last,config,current);
  const freshRoute=Object.hasOwn(presets,s.scene);
  const final=plan.rules.at(-1)?.split(',').at(-1);
  const first=plan.groups.find(g=>g.name===final)?.proxies?.[0];
  const initialReject=!this.ordinary&&client.validator==='shadowrocket';
  const routing=client.nodes?null:{master:built.master,final,first,initialReject};
  if(!automatic&&last&&!client.nodes){
   const previous=this.normalize(last.settings);
   const fields={scene:'内置模板',business:'业务分流',customRules:'自定义规则',templateId:'模板来源',templateHash:'绑定版本',
    dnsMode:'DNS',exitMode:'固定方式',fixedBack:'固定后置',routingMode:'链式结构',selectedBacks:'指定后置',groupScope:'后置范围',policy:'切换策略'};
   const edits=Object.keys(fields).filter(k=>configHash(previous[k]??null)!==configHash(s[k]??null));
   if(edits.length){
    const describe=(k,recipe)=>{
     if(k==='scene')return scenes[recipe.scene]??'原有简洁模式';
     if(k==='exitMode')return isFixed(recipe)?'固定后置':'按范围优选';
     if(k==='policy')return recipe.policy.type;
     if(k==='templateHash')return recipe.templateHash?.slice(0,8)||'未指定版本';
     if(k==='fixedBack')return selection.members.find(n=>n.key===recipe.fixedBack)?.name??(recipe.fixedBack?'原后置不可用':'未指定');
     if(k==='business')return Object.entries(recipe.business).map(([id,v])=>{
      const label=catalog.find(i=>i.id===id)?.label??'自定义';
      const via=v.startsWith('exit:')?built.policies.find(p=>p.backKey===v.slice(5))?.name??'指定组不可用':
       ({off:'继续匹配',proxy:'默认代理',DIRECT:'直连',REJECT:'拒绝'})[v];
      return label+' → '+via;
     }).join(' / ')||'使用模板默认';
    };
    changes.routing=edits.map(k=>{
     const before=describe(k,previous),after=describe(k,s);
     return fields[k]+(before!==after?'（'+before+' → '+after+'）':'');
    });
    risks.push('请确认变更 · '+changes.routing.join('、')+'。核对生效策略、后置和兜底。');
   }
  }
  if(!automatic&&freshRoute&&!this.ordinary&&current.some(n=>last?.exitPins?.[n.backKey]&&last.exitPins[n.backKey]!==n.exitIP))
   risks.push('已记录的出口 IP 变化或证据缺失，请重新核对。');
  if(!automatic&&freshRoute&&Object.values(s.business).includes('DIRECT'))risks.push('已选择显式直连。请核对业务优先级和兜底。');
  const nonce=reviewed?.nonce??(!automatic&&remember&&risks.length?randomUUID():null);
  const review={nonce,ruleRevision:evidence.ruleRevision,profileId:this.profileId,base:last?.configHash,template:template?.hash,reviewIds,skipped,risks,settings:s,scopeKeys:selection.scopeKeys,config,selected:current.map(n=>({id:n.id,version:n.version,
   exitIP:s.routingMode==='per-back'||s.verifiedOnly?n.exitIP:null}))};
  const token=configHash(review);
  const guard=automatic&&s.routingMode==='per-back'?rankingGuard(review):null;
  if(!reviewed&&remember){
   for(const [key,value]of this.previews)if(this.clock()-value.at>=900000)this.previews.delete(key);
   const ranking=s.routingMode==='per-back'?new Map(current.map(({id,policyScore,policySource,p95})=>
    [id,{policyScore,policySource,p95}])):null;
   this.previews.delete(token);this.previews.set(token,{at:this.clock(),nonce,ids:reviewIds,ranking});
   while(this.previews.size>20)this.previews.delete(this.previews.keys().next().value);
  }
  // The editor also needs paths outside the current selection. Limit the
  // response to public identifiers and measurements from this same snapshot.
  const inventory=kind=>this.ordinary?[]:Object.values(data.sources??{}).filter(n=>n.kind===kind).flatMap(n=>n.nodes??[]);
  const frontKeys=new Map(inventory('front').map(f=>[f.chainKey??f.key,f]));
  const backs=new Map(inventory('back').map(b=>[b.key,b]));
  const available=new Set(selection.members.filter(n=>n.available).map(n=>n.key));
  const ranks=new Map((evidence.chain?.ranking?.targets??[]).map(t=>[t.key,t]));
  const monitoredPaths=(evidence.chain?.batch?.targets??[]).flatMap(t=>{
   const front=frontKeys.get(t.frontKey),back=backs.get(t.backKey);
   if(!front||!back)return [];
   const frontKey=front.key,f=chainFrontIdentity(front),version=digest([f.version,back.configVersion]);
   const current=t.configVersion===version&&t.key===digest(['chain-link-v1',f.source,f.key,back.sourceId,back.key]);
   const stats=ranks.get(t.key),r=current&&stats?.configVersion===version?stats:null;
   const qualified=available.has(frontKey)&&available.has(back.key)&&pathEvidence(r,version,current,s.policy).policySource==='chain';
   const awaitingRotation=!!t.awaitingRotation;
   const eligible=(!s.tree||t.retainedSample!==false)&&!r?.ruleFlags?.blockExport&&qualified&&(!awaitingRotation||s.allowNewAdmissions||s.routingMode!=='per-back');
   return [{id:frontKey+'::'+t.backKey,frontKey,backKey:t.backKey,eligible,qualified,awaitingRotation,
    riskScore:r?.riskScore??null,p95:r?.p95??null,failureRate:r?.failureRate??null}];
  });
  return {guard,extensionHash,consent,config,selection,reviewIds,viable,healthy,aliases:built.aliases,public:{...selection,
   risks,skipped,routes,routing,conversion:template?.changes??[],scene:s.scene,dnsMode:plan.dns?s.dnsMode:'default',
   client:{id:s.target,label:client.label,version:client.version,level:client.level,format:s.format},
   inventoryDays:days,ipEnabled:!!evidence.reputation?.enabled,monitoredPaths,monitorPins:monitoredPins(evidence.chain??{}),
   monitoredBacks:selection.members.filter(n=>n.kind==='back').map(n=>{
    const rows=monitoredPaths.filter(t=>t.backKey===n.key);
    return {key:n.key,count:rows.length,ranked:rows.filter(t=>t.eligible).length};
   }).filter(n=>n.count),
   priorPaths:(last?.selected??[]).map(({id,backKey,name})=>({id,backKey,name})),
   selected:current.map(n=>({...n,exportName:built.pathNames[n.id]})),naming:built.naming,
   policies:built.policies??[],possiblePairs:built.possiblePairs,settings:publicSettings(s),
   errors:[...selection.errors,...built.errors],notes:[...built.notes,...notes],dependencies:built.dependencies,
   template:built.template,changes,token,lastAt:last?.at??null,hasDraft:!!this.state.draft,templates:this.status().templates}};
 }
 async draft(input){return this.serial(async()=>{
  this.assertVersion(input.editVersion);
  let s=this.current();
  if(this.ordinary&&['pin-monitored','freeze'].includes(input.action))throw Error('EXPORT_INVALID_SETTINGS');
  if(input.action==='restore')s=this.normalize(this.state.last?.settings);
  else if(input.action==='reset'){
   const last=this.state.last?.settings;
   const base=clientFor(this.target,this.ordinary,last?.format);
   s=last&&base.nodes?this.normalize({format:last.format}):this.fresh();
  }
  else if(input.action==='pin-monitored'){
   if(input.target!==this.target)throw Error('EXPORT_INVALID_TARGET');
   const {chain}=await this.evidence('6h');
   const nodes=Object.values(this.library().sources).filter(n=>n.enabled);
   const front=nodes.filter(n=>n.kind==='front').flatMap(n=>n.nodes).find(n=>(n.chainKey??n.key)===input.frontKey);
   const back=nodes.filter(n=>n.kind==='back').flatMap(n=>n.nodes).find(n=>n.key===input.backKey);
   if([front,back].some(n=>!n||n.present===false||n.migrationOnly))throw Error('EXPORT_INVALID_SETTINGS');
   const f=chainFrontIdentity(front);
   const key=digest(['chain-link-v1',f.source,f.key,back.sourceId,back.key]);
   const version=digest([f.version,back.configVersion]);
   if(input.version!==version||!chain?.batch?.targets?.some(t=>t.key===key&&t.configVersion===version)||
      chain.ranking?.targets?.some(t=>t.key===key&&t.exclusionActive))throw Error('EXPORT_INVALID_SETTINGS');
   if(isFixed(s)&&back.key!==s.fixedBack)throw Error('EXPORT_INVALID_SETTINGS');
   const id=front.key+'::'+back.key;
   if(s.excludeFronts.includes(front.key)||s.excludeBacks.includes(back.key)||s.excludePairs.includes(id))throw Error('EXPORT_INVALID_SETTINGS');
   const k=s.mode==='fixed'?'fixedPairs':'pinPairs';
   s=this.normalize({...s,[k]:[...s[k],id]});
  }
  else {
   const value={...(input.settings??input)};
   if(this.ordinary&&!this.profileId&&!this.state.last&&!this.state.draft&&!value.format&&!value.scene&&clientFor(this.target).nodes)s=this.normalize();
   if(value.format&&value.format!==s.format){
    if(this.state.last&&!!clientFor(this.target,this.ordinary,value.format).nodes!==!!clientFor(this.target,this.ordinary,this.state.last.settings.format).nodes)
     throw Error('EXPORT_FORMAT_LOCKED');
    s.clientVersion=clientFor(this.target,this.ordinary,value.format).version;
   }
   if(!this.ordinary&&(isFixed(s)||value.fixedBack)&&value.exitMode===undefined)s.exitMode='fixed';
   if(value.templateId!==undefined&&value.templateId!==s.templateId){
    s.templateHash='';s.dnsMode=value.templateId&&clientFor(this.target,this.ordinary).dns.includes('inherit')?'inherit':'default';
   }
   // Older clients submit partial settings without a layout discriminator.
   if(!this.ordinary&&clientFor(this.target).legacy&&!this.state.draft&&!this.state.last?.settings&&value.guided!==true)s=this.normalize();
   // Partial settings sent by older editors have no tree semantics.
   if(value.tree&&value.perBackLimit!==undefined&&value.perBackLimit!==s.perBackLimit&&value.tree.quantity?.mode==='all')
    value.tree={...value.tree,quantity:{mode:'top',n:value.perBackLimit}};
   if(!Object.hasOwn(value,'tree')&&['selectionMode','regionRules','regionLimit','totalLimit','perBackLimit','pathRules','routingMode','groupScope','manualNodes'].some(k=>Object.hasOwn(value,k))){
    delete s.tree;
    if(!value.filters&&!this.state.last&&!this.state.draft)delete s.filters;
   }
   s=this.normalize({...s,...value,policy:{...s.policy,...value.policy},local:{...s.local,...value.local}});
  }
  if(input.action==='freeze'){
   const p=await this.prepare({...s,mode:'follow'},null,{remember:false});
   if(p.public.errors.length)throw Error('EXPORT_FREEZE_BLOCKED');
   delete s.tree;s.mode='fixed';s.fixedPairs=p.selection.selected.map(n=>n.id);
   if(s.guided)s=this.normalize({...s,routingMode:'fixed-paths'});
  }
  await this.persist({...this.state,draft:s,draftAt:this.clock()});
  this.previews.clear();
  return this.status();
 });}
 checkRecord(record){
  const c=clientFor(this.target,this.ordinary,record.settings.format);
  if(record.extensionHash&&!hasProtocolConsent(record))throw Error('EXPORT_INVALID_RECORD');
  if(!needsConsent(c,record.settings))return;
  clientSettings(this.target,this.ordinary,record.settings);
  if(!record.accepted?.includes(experimentalWarning(c))||record.settings.format!==(record.config.format??'clash')||
     !record.selected?.length||isFixed(record.settings)&&(!record.settings.fixedBack||
      record.selected.some(n=>n.backKey!==record.settings.fixedBack)))throw Error('EXPORT_INVALID_RECORD');
  if(this.ordinary){
   if(record.config.topology)throw Error('EXPORT_INVALID_RECORD');
   return;
  }
  const {config,settings,selected,aliases}=record,free=settings.routingMode==='free';
  try{
   const paths=selected.map(n=>({...n,name:aliases[free?'back:'+n.backKey:'pair:'+n.id]}));
   let graph=config.topology;
   if(settings.format==='clash'){
    if(configHash(yaml.parse(record.output))!==record.configHash)throw Error();
    graph=inspectChain({readback:true,client:c,config,definitions:config.proxies,groups:config['proxy-groups'],rules:config.rules,paths,free});
   }
   const via=new Map(graph.edges);
   if(via.size!==new Set(paths.map(n=>n.name)).size||paths.some(n=>!n.name||!via.get(n.name)||
      via.get(n.name)!==(free?graph.viaGroup:aliases['front:'+n.frontKey])))throw Error();
  }catch{throw Error('EXPORT_INVALID_RECORD');}
 }
 async validateOutput(config,output){
  try{
   const c=clientFor(this.target,this.ordinary,config.format);
   if(!['mihomo','concord'].includes(c.validator))return verifyFormat(config,output,c);
   await this.validate(config,{target:clientFor(this.target,this.ordinary).validator,raw:Buffer.from(output)});}
  catch(e){throw Error(e.message==='EXPORT_GEO_DATA_MISSING'?e.message:'EXPORT_KERNEL_INCOMPATIBLE');}
 }
 async commit(next,changed){
  const old=this.publishedLast;
  try{
   if(changed)await this.publish(this.root,Buffer.from(next.last.output),this.publicationKey);
   await this.persist(next);
  }catch{
   if(changed&&old)await this.publish(this.root,Buffer.from(old.output),this.publicationKey).catch(()=>{});
   if(changed&&!old&&this.publish===publishExport)await fs.unlink(exportFile(this.root,this.publicationKey)).catch(()=>{});
   throw Error('EXPORT_PUBLICATION_FAILED');
  }
  this.publishedLast=next.last;
  this.schedule=next.run;
 }
 async issue(prepared,s,reviewed,automatic,schedule,retried=false){
  if(this.state.last&&!!clientFor(this.target,this.ordinary,s.format).nodes!==!!clientFor(this.target,this.ordinary,this.state.last.settings.format).nodes)
   throw Error('EXPORT_FORMAT_LOCKED');
  if(automatic&&prepared.healthy===false)throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
  if(prepared.public.errors.length)throw Error('EXPORT_PREVIEW_BLOCKED');
  const {config,selection,aliases}=prepared,old=this.state.last;
  if(automatic){
   this.checkExits(s,selection.selected);
   if((old.extensionHash??null)!==prepared.extensionHash)throw Error('EXPORT_PREVIEW_BLOCKED');
   if(prepared.public.risks.some(r=>!old.accepted?.includes(r)))throw Error('EXPORT_PREVIEW_BLOCKED');
  }
  const hash=configHash(config),changed=!old||hash!==old.configHash;
  const exitPins=automatic&&Object.hasOwn(presets,s.scene)&&s.routingMode==='per-back'?{...old.exitPins}:{};
  if(s.routingMode==='per-back'){
   const prior=automatic?old.exitPins??{}:{};
   for(const n of selection.selected)if(n.exitIP||prior[n.backKey])exitPins[n.backKey]=n.exitIP??prior[n.backKey];
  }
  if(automatic&&s.templateId&&changed&&s.templateHash){
   const fallbacks=prepared.public.notes.filter(n=>n.code==='REGION_FALLBACK').map(n=>n.field);
   if(fallbacks.some(name=>!old.regionFallbacks?.includes(name)))throw Error('EXPORT_PREVIEW_BLOCKED');
  }
  if(automatic&&s.templateId&&!s.templateHash&&changed){
   // An older recipe has no revision stamp. Only accept the same rule/DNS intent.
   if(configHash(legacyRoutes(old.config))!==configHash(legacyRoutes(config)))throw Error('EXPORT_PREVIEW_BLOCKED');
   for(const field of ['rules','dns','sub-rules','rule-providers','hosts'])
    if(configHash(old.config[field]??null)!==configHash(config[field]??null))throw Error('EXPORT_PREVIEW_BLOCKED');
  }
  // Do not regenerate comments, rotate rollback history or even bring up a
  // validator when the automatic check finds the same effective document.
  if(automatic&&!changed){
   // The first verified address may arrive after publication. Remember that
   // evidence across restarts even when the served bytes do not change.
   if(Object.keys(exitPins).some(k=>!old.exitPins?.[k])){
    await this.commit({...this.state,last:{...old,exitPins},
     run:{lastAt:this.clock(),result:'unchanged',error:null}},false);
    return old.output;
   }
   this.schedule={lastAt:this.clock(),result:'unchanged',error:null};
   return old.output;
  }
  const output=changed?(config.body??formatExport(config,s,selection.counts)):old.output;
  await this.validateOutput(config,output);
  const current=await this.prepare(s,reviewed,{remember:false,automatic});
  if(current.public.errors.length)throw Error('EXPORT_PREVIEW_CHANGED');
  if(current.public.token!==prepared.public.token){
   if(automatic&&!retried&&prepared.guard&&current.guard===prepared.guard)
    return this.issue(current,s,reviewed,true,schedule,true);
   throw Error('EXPORT_PREVIEW_CHANGED');
  }
  if(automatic){
   if(current.healthy===false)throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
   this.checkExits(s,current.selection.selected);
  }
  const at=this.clock(),next={...this.state,run:{lastAt:at,result:changed?'published':'unchanged',error:null}};
  if(schedule)next.automation=schedule;
  if(old&&changed)next.previous=old;
  const confirmed=s.templateId?{...s,templateHash:prepared.public.template.hash}:s;
  const regionFallbacks=prepared.public.notes.filter(n=>n.code==='REGION_FALLBACK').map(n=>n.field);
  next.last={extensionHash:prepared.extensionHash,consent:prepared.consent,at:changed?at:old.at,settings:confirmed,regionFallbacks,accepted:prepared.public.risks,selected:selection.selected,aliases,exitPins,configHash:hash,config,output};
  this.checkRecord(next.last);
  if(!automatic){delete next.recommendOnPublish;delete next.draft;delete next.draftAt;}
  await this.commit(next,changed);
  return output;
 }
 generate(token,confirm,{editVersion,automation}={}){return this.serial(async()=>{
  this.assertVersion(editVersion);
  const schedule=automation===undefined?undefined:checkedSchedule(automation,this.clock());
  const reviewed=this.previews.get(token);
  if(!reviewed||this.clock()-reviewed.at>=900000)throw Error('EXPORT_PREVIEW_CHANGED');
  const s=this.current(),prepared=await this.prepare(s,reviewed);
  if(prepared.public.errors.length)throw Error('EXPORT_PREVIEW_BLOCKED');
  if(token!==prepared.public.token)throw Error('EXPORT_PREVIEW_CHANGED');
  if(prepared.public.risks.length&&confirm!==token)throw Error('EXPORT_CONFIRM_REQUIRED');
  const output=await this.issue(prepared,s,reviewed,false,schedule);
  this.previews.delete(token);return output;
 });}
 configureAutomation({enabled,intervalMinutes,verifiedSnapshot=false,editVersion}){return this.serial(async()=>{
  this.assertVersion(editVersion);
  const automation=checkedSchedule({enabled,intervalMinutes,verifiedSnapshot},this.clock());
  if(enabled&&!this.state.last)throw Error('EXPORT_NOT_GENERATED');
  await this.persist({...this.state,automation,run:this.schedule});
  return this.status();
 });}
 checkSources(s){
  let cached=false;
  for(const source of Object.values(this.library().sources)){
   if(!source.enabled||(this.ordinary&&source.kind!=='front'))continue;
   if(source.pendingURL||source.refreshing||source.id===s.templateId&&source.templateError)throw Error('EXPORT_SOURCE_UNAVAILABLE');
   if(!source.error)continue;
   if(!this.state.automation?.verifiedSnapshot||!s.verifiedOnly||s.routingMode!=='per-back'||
      source.kind!=='back'||!source.lastSuccessAt||!/^DOWNLOAD_/.test(source.error))throw Error('EXPORT_SOURCE_UNAVAILABLE');
   cached=true;
  }
  return cached;
 }
 checkExits(s,rows){
  const cached=this.checkSources(s);
  if(s.routingMode!=='per-back')return;
  const before=new Map(Object.entries(this.state.last.exitPins??{}));
  for(const n of this.state.last.selected)if(n.exitIP)before.set(n.backKey,n.exitIP);
  // Never automatically replace an observed exit address with another. A
  // stale upstream may only refresh verified paths for the same set of exits.
  for(const row of rows){
   const prior=before.get(row.backKey);
   if(prior&&(row.exitIP&&row.exitIP!==prior||(isFixed(s)||Object.hasOwn(presets,s.scene))&&!row.exitIP))throw Error('EXPORT_EXIT_CHANGED');
   if(cached&&(!row.verified||!prior||row.exitIP!==prior))throw Error('EXPORT_SOURCE_UNAVAILABLE');
  }
  if(cached&&new Set(rows.map(n=>n.backKey)).size!==before.size)throw Error('EXPORT_SOURCE_UNAVAILABLE');
 }
 run({dueOnly=false}={}){
  if(this.pending)return this.pending;
  const task=this.serial(async()=>{
   const auto=this.automation();
   if(dueOnly&&(!auto.enabled||auto.nextAt>this.clock()))return;
   if(!this.state.last)throw Error('EXPORT_NOT_GENERATED');
   this.running=true;
   try{
    const s=this.normalize(this.state.last.settings);this.checkSources(s);
    const p=await this.prepare(s,null,{remember:false,automatic:true});
    if(p.public.risks.some(r=>!this.state.last.accepted?.includes(r)))throw Error('EXPORT_PREVIEW_BLOCKED');
    const ids=new Set(p.selection.selected.map(n=>n.id));
    if(p.healthy!==false&&!p.public.errors.length&&s.mode==='follow'&&p.viable.some(n=>!ids.has(n.id))){
      this.checkExits(s,p.selection.selected);
      const candidate=configHash(p.selection.selected.map(n=>[n.id,n.version]).sort());
      if(this.confirmation?.candidate!==candidate||this.confirmation.base!==this.state.last.configHash||
         this.clock()-this.confirmation.at<60000){
        if(this.confirmation?.candidate!==candidate||this.confirmation.base!==this.state.last.configHash)
          this.confirmation={candidate,base:this.state.last.configHash,at:this.clock()};
        this.schedule={lastAt:this.clock(),result:'confirming',error:null};return;
      }
    }
    this.confirmation=null;
    await this.issue(p,s,{ids:p.reviewIds},true);
   }catch(e){
    this.confirmation=null;
    const error=automaticErrors.has(e.message)?e.message:'EXPORT_EVIDENCE_UNAVAILABLE';
    this.schedule={lastAt:this.clock(),result:'failed',error};
    throw Error(error);
   }finally{this.running=false;}
  });
  this.pending=task.finally(()=>{this.pending=null;});
  return this.pending;
 }
 tick(){
  const {enabled,nextAt}=this.automation();
  if(enabled&&this.clock()>=nextAt)return this.run({dueOnly:true});
 }
 rollback(editVersion){return this.serial(async()=>{
  this.assertVersion(editVersion);
  const previous=this.state.previous;
  if(!previous?.output||!this.state.last)throw Error('EXPORT_NO_PREVIOUS');
  if((previous.settings.routingMode==='ordinary')!==this.ordinary||(previous.settings.target??'mihomo')!==this.target||configHash(previous.config)!==previous.configHash)throw Error('EXPORT_INVALID_RECORD');
  this.checkRecord(previous);
  await this.validateOutput(previous.config,previous.output);
  const at=this.clock();
  const next={...this.state,previous:this.state.last,last:{...previous,at},
   automation:{...(this.state.automation??policyDefault),enabled:false},run:{lastAt:at,result:'rolled-back',error:null}};
  await this.commit(next,true);this.previews.clear();
  return this.status();
 });}
}
