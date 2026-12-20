import fs from 'node:fs/promises';
import path from 'node:path';
import {SourceVault} from './source-vault.mjs';
import {StabilityStore} from './stability-store.mjs';
import {snapshot} from './stability-analysis.mjs';
import {activeRules} from './manual-exclusions.mjs';
import {chainReport} from './chain-api.mjs';
import {parseDocument,safeName,yaml} from './subscription-model.mjs';
import {configHash} from './source-catalog.mjs';
import {digest} from './core.mjs';
import {settings,selectExport,chainFrontIdentity} from './export-selection.mjs';
import {buildExport} from './export-template.mjs';
import {publishExport,exportFile} from './export-files.mjs';
import {formatExport} from './export-format.mjs';
import {adaptExport,validateExport} from './export-validation.mjs';

export const TARGETS=['mihomo','concord'];
export function exportTarget(value='mihomo'){
 if(!TARGETS.includes(value))throw Error('EXPORT_INVALID_TARGET');
 return value;
}
export function exportVault(root,target='mihomo'){
 return new SourceVault(root,exportTarget(target)==='mihomo'?'export-settings':'export-concord');
}
export function readExportEvidence(root,window,asOf){
 const now=asOf??Date.now();
 const file=path.join(root,'runtime','stability.sqlite');
 const store=new StabilityStore(file,{readOnly:true});let report,exclusions;
 try{report=snapshot(store,{window,now});exclusions=activeRules(store);}finally{store.close();}
 // Avoid sending thousands of per-minute timelines over worker IPC.
 const ordinary=['ranked','unstable','insufficient','paused'].flatMap(k=>report[k]??[]).map(
  ({key,active,configVersion,exclusionActive,coverage,riskScore,samples,currentVersion,rankingEligible})=>
   ({key,active,configVersion,exclusionActive,coverage,riskScore,samples,currentVersion,rankingEligible}));
 // A week of history can take seconds to read. Date the independent chain
 // transaction when it starts so a recently completed round isn't in the future.
 const chainNow=asOf??Date.now();
 const chain=chainReport({window,now:chainNow,exclusionFile:file},path.join(root,'runtime','chain.sqlite'));
 const round=chain?.round,age=chainNow-round?.completedAt;
 const healthy=report.collection.ok&&(!chain?.batch?.targets.length||chain.state==='running'&&!chain.sourceError&&
  round?.batchId===chain.batch.id&&round.purpose!=='recheck'&&!round.error&&!round.collectionErrors&&age>=0&&age<=Math.max(90000,round.periodMs*1.5));
 return {ordinary,exclusions,chain,healthy};
}
function publicSettings(s){
 const result=structuredClone(s);delete result.local.secret;
 result.local.secretConfigured=!!s.local.secret;
 return result;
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
const automaticErrors=new Set(['EXPORT_KERNEL_INCOMPATIBLE','EXPORT_PREVIEW_BLOCKED','EXPORT_PREVIEW_CHANGED','EXPORT_PUBLICATION_FAILED','EXPORT_GEO_DATA_MISSING','EXPORT_EVIDENCE_UNAVAILABLE','EXPORT_SOURCE_UNAVAILABLE','EXPORT_EXIT_CHANGED']);
const policyDefault={enabled:false,intervalMinutes:30,verifiedSnapshot:false};
export class ExportManager{
 constructor(root,{target='mihomo',vault=exportVault(root,target),library,evidence=w=>readExportEvidence(root,w),
  validate=(config,options)=>validateExport(config,root,options),publish=publishExport,clock=Date.now,templates}={}){
  Object.assign(this,{root,target:exportTarget(target),vault,library,evidence,validate,publish,clock});
  // Share the existing encrypted template library without copying its secrets
  // into a second settings file. Drafts, validation and commits stay independent.
  this.templates=templates??(()=>this.state.templates);
  this.queue=Promise.resolve();this.previews=new Map();this.running=false;
 }
 async init(){
  this.state=await this.vault.read();this.state.templates??={};
  const last=this.state.last;
  if(last){
   if(!last.config||(last.settings?.target??'mihomo')!==this.target)throw Error('EXPORT_INVALID_RECORD');
   last.output??=yaml.stringify(last.config);last.configHash??=configHash(last.config);
   if(configHash(last.config)!==last.configHash)throw Error('EXPORT_INVALID_RECORD');
   await this.publish(this.root,Buffer.from(last.output),this.target);
  }
  this.publishedLast=last??null;
  this.schedule={lastAt:null,result:null,error:null,...this.state.run};
  return this;
 }
 serial(fn){const next=this.queue.then(fn);this.queue=next.catch(()=>{});return next;}
 normalize(value){
  if(value?.target!==undefined&&value.target!==this.target)throw Error('EXPORT_INVALID_TARGET');
  const defaults=this.target==='concord'?{routingMode:'per-back',policy:{type:'smart'}}:{};
  return settings({...defaults,...value,target:this.target});
 }
 current(){return this.normalize(this.state.draft??this.state.last?.settings);}
 async persist(next){await this.vault.write(next);this.state=next;}
 async capture(id,name,doc,updatedAt=this.clock()){return this.serial(async()=>{
  if(!doc.rules&&!doc['proxy-groups'])return;
  const hash=configHash(doc);
  if(this.state.templates[id]?.hash===hash&&this.state.templates[id].name===safeName(name))return;
  const template={id,name:safeName(name),updatedAt,hash,doc:structuredClone(doc)};
  await this.persist({...this.state,templates:{...this.state.templates,[id]:template}});
 });}
 async importTemplate({name,raw}){
  if(typeof raw!=='string'||typeof name!=='string'||!name.trim())throw Error('EXPORT_INVALID_TEMPLATE');
  const doc=parseDocument(Buffer.from(raw));
  if(!Array.isArray(doc.rules)||!Array.isArray(doc['proxy-groups']))throw Error('EXPORT_TEMPLATE_NOT_COMPLETE');
  const id='import-'+configHash(name).slice(0,24);await this.capture(id,name,doc);return {id};
 }
 automation(){
  const options=this.state.automation??policyDefault;
  return {...options,...this.schedule,running:this.running,nextAt:options.enabled?
   Math.max(options.startAt??0,(this.schedule.lastAt??0)+options.intervalMinutes*60000):null};
 }
 status(){
  const last=this.state.last;
  return {target:this.target,settings:publicSettings(this.current()),hasDraft:!!this.state.draft,lastAt:last?.at??null,
   previousAt:this.state.previous?.at??null,automation:this.automation(),
   lastSettings:last?publicSettings(this.normalize(last.settings)):null,
   templates:Object.values(this.templates()).map(({id,name,updatedAt,hash})=>({id,name,updatedAt,hash}))};
 }
 async prepare(input=this.current(),reviewed=null,{remember=true}={}){
  const s=this.normalize(input),evidence=await this.evidence(s.window),data=this.library();
  const selection=selectExport(data,evidence,reviewed?{...s,mode:'fixed',fixedPairs:reviewed.ids}:s,this.clock());
  // A disappeared, degraded, excluded or expired member cannot veto its
  // replacement. Reuse the same evidence snapshot and all current gates.
  let viable=[];
  if(!reviewed&&s.independent&&s.confirmChanges&&s.routingMode==='per-back'&&this.state.last){
   const fixedPairs=this.state.last.selected.map(n=>n.id);
   viable=selectExport(data,evidence,{...s,mode:'fixed',fixedPairs},this.clock()).selected;
  }
  const template=s.templateId?this.templates()[s.templateId]:null;
  if(reviewed){
   // Recheck exclusions, proofs, versions and quotas without replacing the
   // reviewed membership in response to a new measurement.
   const order=new Map(reviewed.ids.map((key,i)=>[key,i]));
   selection.selected.sort((a,b)=>order.get(a.id)-order.get(b.id));
   if(s.mode==='follow'&&s.scope==='pool'&&selection.selected.some(n=>!n.pairMonitored&&!n.pinned))selection.errors.push('当前链式监控池已轮换，请重新预览');
   selection.settings=s;
  }
  if(s.templateId&&!template)selection.errors.push('所选模板快照已缺失，请重新选择或导入');
  const last=this.state.last,built=buildExport(data,selection,template,last?.aliases);
  const {config,notes}=adaptExport(built.config,this.target),current=selection.selected;
  selection.counts.nodeDefinitions=config.proxies.length;
  const changes=differences(last,config,current);
  const token=configHash({base:last?.configHash,settings:s,config,selected:current.map(n=>({id:n.id,version:n.version,
   exitIP:s.routingMode==='per-back'||s.verifiedOnly?n.exitIP:null}))});
  if(!reviewed&&remember){
   for(const [key,value]of this.previews)if(this.clock()-value.at>=900000)this.previews.delete(key);
   this.previews.delete(token);this.previews.set(token,{at:this.clock(),ids:current.map(n=>n.id)});
   while(this.previews.size>20)this.previews.delete(this.previews.keys().next().value);
  }
  const ranked=new Set((evidence.chain?.ranking?.targets??[]).filter(t=>t.rankingEligible&&!t.exclusionActive&&(!t.currentVersion||t.currentVersion.state==='verified')).map(t=>t.key+'@'+t.configVersion));
  return {config,selection,viable,healthy:evidence.healthy,aliases:built.aliases,public:{...selection,
   monitoredBacks:selection.members.filter(n=>n.kind==='back').map(n=>{
    const rows=evidence.chain?.batch?.targets?.filter(t=>t.backKey===n.key)??[];
    return {key:n.key,count:rows.length,ranked:rows.filter(t=>ranked.has(t.key+'@'+t.configVersion)).length};
   }).filter(n=>n.count),
   priorPaths:(last?.selected??[]).map(({id,backKey,name})=>({id,backKey,name})),
   selected:current.map(n=>({...n,exportName:built.pathNames[n.id]})),naming:built.naming,
   policies:built.policies??[],possiblePairs:built.possiblePairs,settings:publicSettings(s),
   errors:[...selection.errors,...built.errors],notes:[...built.notes,...notes],dependencies:built.dependencies,
   template:built.template,changes,token,lastAt:last?.at??null,hasDraft:!!this.state.draft,templates:this.status().templates}};
 }
 async draft(input){return this.serial(async()=>{
  let s=this.current();
  if(input.action==='restore')s=this.normalize(this.state.last?.settings);
  else if(input.action==='reset')s=this.normalize();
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
   const id=front.key+'::'+back.key;
   if(s.excludeFronts.includes(front.key)||s.excludeBacks.includes(back.key)||s.excludePairs.includes(id))throw Error('EXPORT_INVALID_SETTINGS');
   const k=s.mode==='fixed'?'fixedPairs':'pinPairs';
   s=this.normalize({...s,[k]:[...s[k],id]});
  }
  else {
   const value=input.settings??input;
   s=this.normalize({...s,...value,policy:{...s.policy,...value.policy},local:{...s.local,...value.local}});
  }
  if(input.action==='freeze'){
   const p=await this.prepare({...s,mode:'follow'},null,{remember:false});
   if(p.public.errors.length)throw Error('EXPORT_FREEZE_BLOCKED');
   s.mode='fixed';s.fixedPairs=p.selection.selected.map(n=>n.id);
  }
  await this.persist({...this.state,draft:s,draftAt:this.clock()});return this.status();
 });}
 async validateOutput(config,output){
  try{await this.validate(config,{target:this.target,raw:Buffer.from(output)});}
  catch(e){throw Error(e.message==='EXPORT_GEO_DATA_MISSING'?e.message:'EXPORT_KERNEL_INCOMPATIBLE');}
 }
 async commit(next,changed){
  const old=this.publishedLast;
  try{
   if(changed)await this.publish(this.root,Buffer.from(next.last.output),this.target);
   await this.persist(next);
  }catch{
   if(changed&&old)await this.publish(this.root,Buffer.from(old.output),this.target).catch(()=>{});
   if(changed&&!old&&this.publish===publishExport)await fs.unlink(exportFile(this.root,this.target)).catch(()=>{});
   throw Error('EXPORT_PUBLICATION_FAILED');
  }
  this.publishedLast=next.last;
  this.schedule=next.run;
 }
 async issue(prepared,s,reviewed,automatic){
  if(automatic&&prepared.healthy===false)throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
  if(prepared.public.errors.length)throw Error('EXPORT_PREVIEW_BLOCKED');
  const {config,selection,aliases}=prepared,old=this.state.last;
  if(automatic)this.checkExits(s,selection.selected);
  const hash=configHash(config),changed=!old||hash!==old.configHash;
  const exitPins={};
  if(s.routingMode==='per-back'){
   const prior=automatic?old.exitPins??{}:{};
   for(const n of selection.selected)if(n.exitIP||prior[n.backKey])exitPins[n.backKey]=n.exitIP??prior[n.backKey];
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
  const output=changed?formatExport(config,s,selection.counts):old.output;
  await this.validateOutput(config,output);
  const current=await this.prepare(s,reviewed,{remember:false});
  if(current.public.errors.length||current.public.token!==prepared.public.token)throw Error('EXPORT_PREVIEW_CHANGED');
  if(automatic){
   if(current.healthy===false)throw Error('EXPORT_EVIDENCE_UNAVAILABLE');
   this.checkExits(s,current.selection.selected);
  }
  const at=this.clock(),next={...this.state,run:{lastAt:at,result:changed?'published':'unchanged',error:null}};
  if(old&&changed)next.previous=old;
  next.last={at:changed?at:old.at,settings:s,selected:selection.selected,aliases,exitPins,configHash:hash,config,output};
  if(!automatic){delete next.draft;delete next.draftAt;}
  await this.commit(next,changed);
  return output;
 }
 generate(token){return this.serial(async()=>{
  const reviewed=this.previews.get(token);
  if(!reviewed||this.clock()-reviewed.at>=900000)throw Error('EXPORT_PREVIEW_CHANGED');
  const s=this.current(),prepared=await this.prepare(s,reviewed);
  if(prepared.public.errors.length)throw Error('EXPORT_PREVIEW_BLOCKED');
  if(token!==prepared.public.token)throw Error('EXPORT_PREVIEW_CHANGED');
  const output=await this.issue(prepared,s,reviewed,false);
  this.previews.delete(token);return output;
 });}
 configureAutomation({enabled,intervalMinutes,verifiedSnapshot=false}){return this.serial(async()=>{
  if(typeof enabled!=='boolean'||typeof verifiedSnapshot!=='boolean'||!Number.isInteger(intervalMinutes)||intervalMinutes<1||intervalMinutes>10080)throw Error('EXPORT_INVALID_SETTINGS');
  if(enabled&&!this.state.last)throw Error('EXPORT_NOT_GENERATED');
  const automation={enabled,intervalMinutes,verifiedSnapshot,startAt:this.clock()};
  await this.persist({...this.state,automation,run:this.schedule});
  return this.status();
 });}
 checkSources(s){
  let cached=false;
  for(const source of Object.values(this.library().sources)){
   if(!source.enabled)continue;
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
   if(prior&&row.exitIP&&row.exitIP!==prior)throw Error('EXPORT_EXIT_CHANGED');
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
    const p=await this.prepare(s,null,{remember:false});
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
    await this.issue(p,s,{ids:p.selection.selected.map(n=>n.id)},true);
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
 rollback(){return this.serial(async()=>{
  const previous=this.state.previous;
  if(!previous?.output||!this.state.last)throw Error('EXPORT_NO_PREVIOUS');
  if((previous.settings.target??'mihomo')!==this.target||configHash(previous.config)!==previous.configHash)throw Error('EXPORT_INVALID_RECORD');
  await this.validateOutput(previous.config,previous.output);
  const at=this.clock();
  const next={...this.state,previous:this.state.last,last:{...previous,at},
   automation:{...(this.state.automation??policyDefault),enabled:false},run:{lastAt:at,result:'rolled-back',error:null}};
  await this.commit(next,true);this.previews.clear();
  return this.status();
 });}
}
