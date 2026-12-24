import {randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {SourceVault} from './source-vault.mjs';
import {ExportManager,exportTarget} from './export-manager.mjs';
import {clients} from './export-clients.mjs';
import {Publication,freshToken} from './publication.mjs';

const defaultName='默认订阅';
const invalid=()=>Error('EXPORT_PROFILE_INVALID');
function cleanName(value){
 if(typeof value!=='string'||/[\x00-\x1f\x7f]/.test(value))throw invalid();
 const name=value.trim().normalize('NFC');
 if(!name||name.length>60)throw invalid();
 return name;
}

// A named subscription is one atomic encrypted record. Both writers must
// merge against the latest record, including while an automatic run commits.
class ProfileRecord{
 constructor(vault,data){
  this.vault=vault;this.data=data;this.queue=Promise.resolve();
 }
 field(key){
  return {read:async()=>this.data[key],write:value=>this.update({[key]:value})};
 }
 update(patch){
  const task=this.queue.then(async()=>{
   if(this.deleted)throw Error('EXPORT_PROFILE_MISSING');
   if(patch===null){
    await fs.unlink(this.vault.file);
    this.deleted=true;
    return;
   }
   const next={...this.data,...patch};
   await this.vault.write(next);
   this.data=next;
  });
  this.queue=task.catch(()=>{});
  return task;
 }
}

export class ExportProfiles{
 constructor(root,{publications,exporters,network,options,clock}){
  Object.assign(this,{root,publications,exporters,network,options,clock});
  this.records=new Map();
  this.queue=Promise.resolve();
  this.unavailable=0;
 }
 async open(id,vault,data,creating){
  if(data.id!==id||typeof data.ordinary!=='boolean'||!data.settings||!data.access?.token||
     !data.target||cleanName(data.name)!==data.name)throw invalid();
  const target=exportTarget(data.target),ordinary=data.ordinary;
  const record=new ProfileRecord(vault,data);
  // Named exports are served directly from the encrypted snapshot. Never
  // overwrite the default YAML files used by existing desktop integrations.
  const exporter=await new ExportManager(this.root,{
   ...this.options(ordinary,target),profileId:id,vault:record.field('settings'),publish:async()=>{}
  }).init();
  exporter.current();
  const publication=await new Publication(this.root,exporter,{network:this.network,vault:record.field('access')}).init();
  if(creating)await record.update({});
  this.records.set(id,record);
  this.exporters[id]=exporter;
  this.publications[id]=publication;
 }
 async init(){
  const files=await fs.readdir(path.join(this.root,'runtime'),{withFileTypes:true}).catch(e=>{
   if(e.code==='ENOENT')return [];
   throw e;
  });
  for(const file of files){
   const id=/^export-profile-([0-9a-f]{24})\.dpapi$/.exec(file.name)?.[1];
   if(!id)continue;
   try{
    if(!file.isFile())throw invalid();
    const vault=new SourceVault(this.root,'export-profile-'+id);
    await this.open(id,vault,await vault.read(),false);
   }catch{
    this.unavailable++;
    console.error('EXPORT_PROFILE_UNAVAILABLE');
   }
  }
  return this;
 }
 index(){
  // Public metadata only. Fetch bearer URLs separately, on demand.
  const items=[];
  for(const p of Object.values(this.publications)){
   const e=p.exporter,last=e.publishedLast,id=e.profileId,record=this.records.get(id)?.data;
   if(!record&&!last&&!e.state.draft&&!e.state.previous)continue;
   const auto=e.automation(),selected=last?.selected??[];
   items.push({id,name:record?.name??defaultName,target:p.target,ordinary:e.ordinary,
    publishedAt:last?.at??null,previousAt:e.state.previous?.at??null,hasDraft:!!e.state.draft,
    count:e.ordinary?selected.length:new Set(selected.map(n=>n.backKey??n.id.split('::')[1])).size,
    enabled:auto.enabled,intervalMinutes:auto.intervalMinutes,result:auto.result,running:auto.running});
  }
  return {clients:Object.fromEntries(Object.entries(clients).map(([id,c])=>[id,{
   name:c.label.split(' · ')[0],chain:!!c.chain,mobile:!!c.mobile
  }])),unavailable:this.unavailable,items:items.sort((a,b)=>b.publishedAt-a.publishedAt)};
 }
 list(key){
  return Object.values(this.publications).filter(p=>p.key===key).map(p=>{
   const e=p.exporter,id=e.profileId,record=this.records.get(id)?.data;
   const auto=e.automation();
   return {id,name:record?.name??defaultName,createdAt:record?.createdAt??0,
    publishedAt:e.publishedLast?.at??null,enabled:auto.enabled,intervalMinutes:auto.intervalMinutes,
    result:auto.result,hasDraft:!!e.state.draft};
  }).sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
 }
 manage(key,id,input){
  const task=this.queue.then(()=>this.change(key,id,input));
  this.queue=task.catch(()=>{});
  return task;
 }
 async change(key,id,{action,name}){
  const source=this.publications[id||key];
  if(!source||source.key!==key)throw Error('EXPORT_PROFILE_MISSING');
  const record=this.records.get(id);
  if(action==='delete'){
   if(!record)throw invalid();
   await record.update(null);
   this.records.delete(id);
   delete this.publications[id];delete this.exporters[id];
   return {id:''};
  }
  const recommendOnPublish=action==='create'&&name===undefined;
  if(recommendOnPublish){
   const base=clients[source.target].label.split(' · ')[0]+(source.exporter.ordinary?' · 普通代理':' · 链式代理');
   const used=new Set(this.list(key).map(p=>p.name.toLowerCase()));
   name=base;
   for(let i=2;used.has(name.toLowerCase());i++)name=base+' '+i;
  }
  name=cleanName(name);
  if(this.list(key).some(p=>p.name.toLowerCase()===name.toLowerCase()&&!(action==='rename'&&p.id===id)))
   throw Error('EXPORT_PROFILE_DUPLICATE');
  if(action==='rename'){
   if(!record)throw invalid();
   await record.update({name});
   return {id};
  }
  if(action!=='create'&&action!=='copy')throw invalid();
  const newId=randomBytes(12).toString('hex'),vault=new SourceVault(this.root,'export-profile-'+newId);
  const settings=action==='copy'?{draft:structuredClone(source.exporter.current()),draftAt:this.clock()}:recommendOnPublish?{recommendOnPublish:true}:{};
  const access={token:freshToken(),createdAt:this.clock()};
  if(this.network.funnel)access.funnelToken=freshToken();
  await this.open(newId,vault,{id:newId,name,createdAt:this.clock(),target:source.target,
   ordinary:source.exporter.ordinary,settings,access},true);
  return {id:newId,editVersion:this.exporters[newId].editVersion()};
 }
}
