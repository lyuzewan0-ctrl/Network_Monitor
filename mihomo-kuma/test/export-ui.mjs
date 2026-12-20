// Isolated UI fixture: synthetic inventory, no schedulers, no network probes.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from '../stability-server.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {ExportManager,TARGETS} from '../export-manager.mjs';
import {fixture,template,now} from './export-fixture.mjs';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'export-ui-')),store=new StabilityStore(':memory:'),{data,evidence}=fixture();
const managers={},revisions={mihomo:1,concord:1};
let at=now;
for(const target of TARGETS){
 const vault={value:{},async read(){return structuredClone(this.value);},async write(v){this.value=structuredClone(v);}};
 managers[target]=await new ExportManager(root,{vault,target,library:()=>data,evidence:()=>evidence,clock:()=>++at,
  templates:()=>managers.mihomo.state.templates}).init();
}
await managers.mihomo.capture('s','完整示例模板',template().doc);
const probe={kernel:'mihomo',defaultKernel:'mihomo',override:null,ordinary:{kernel:'mihomo',at:now},chain:{kernel:'mihomo',at:now}};
let generateAttempts=0;
const client=async(route,input)=>{
 try{
  const target=route.startsWith('/concord/')?'concord':'mihomo',exporter=managers[target];
  route=route.replace(/^\/concord\//,'/');
  if(input?.target&&input.target!==target)throw Error('EXPORT_INVALID_TARGET');
  let result;
  if(route==='/publication-state'||route==='/publication-reset'){
   if(route==='/publication-reset')revisions[target]++;
   const last=exporter.publishedLast;
   result={target,ready:!!last,publishedAt:last?.at??null,revision:last?.configHash.slice(0,16),
    links:{local:'https://example.invalid/'+target+'.yaml?fixture='+revisions[target]},client:{hasCurrent:false,imported:{}}};
  }else if(route==='/export-download')return {status:exporter.publishedLast?200:404,body:exporter.publishedLast?.output??'',type:'application/yaml'};
  else if(route==='/export-state')result={...exporter.status(),probe};
  else if(route==='/export-preview')result=(await exporter.prepare()).public;
  else if(route==='/export-draft')result=await exporter.draft(input);
  else if(route==='/export-template')result=await managers.mihomo.importTemplate(input);
  else if(route==='/export-automation')result=await exporter.configureAutomation(input);
  else if(route==='/export-run'){await exporter.run();result=exporter.status();}
  else if(route==='/export-rollback')result=await exporter.rollback();
  else if(route==='/probe-kernel'){
   probe.override=input.kernel==='default'?null:input.kernel;
   probe.kernel=probe.override??probe.defaultKernel;result=probe;
  }else if(route==='/export'){
   generateAttempts++;
   if(process.argv.includes('--exercise-errors')){
    await new Promise(r=>setTimeout(r,1500));
    if(generateAttempts===1)throw Error('EXPORT_KERNEL_INCOMPATIBLE');
    if(generateAttempts===2)throw Error('EXPORT_PREVIEW_CHANGED');
   }
   return {status:200,body:await exporter.generate(input.token),type:'application/yaml; charset=utf-8'};
  }else result={sources:Object.values(data.sources).map(({id,name,kind,nodes})=>({
   id,name,kind,count:nodes.length,enabled:true,status:'ok',intervalMinutes:60,lastSuccessAt:now,nextAt:now+3600000
  }))};
  return {status:200,body:JSON.stringify(result),type:'application/json'};
 }catch(e){return {status:400,body:JSON.stringify({error:e.message}),type:'application/json'};}
};
// Provide the full grouping view for browser checks without touching real subscriptions.
function chainReader(){
 const members=source=>source.nodes.map(({key,name})=>({key,name}));
 const fronts=members(data.sources.s),backs=members(data.sources.b);
 const targets=backs.flatMap(b=>fronts.slice(0,2).map(f=>({
  key:f.key+'::'+b.key,name:f.name+' → '+b.name,frontKey:f.key,backKey:b.key,configVersion:'v1',
  riskScore:1,currentState:'success',rankingEligible:true,failureRate:0,p95:75,samples:100
 })));
 const groups=backs.map(({key})=>({key,count:2,pinned:false,locked:[]}));
 const ranking={targets,backs,fronts,durationMs:86400000,window:'24h',windowStart:now-86400000,windowEnd:now};
 return {now,ranking,evaluation:ranking,backOptions:backs,exits:[],
  settings:{rotationMs:86400000,preferences:{enabled:true,groups,budget:8,client:'manual',omit:[]}},
  batch:{targets,fronts:fronts.slice(0,2).map(f=>f.key),backs:backs.map(b=>b.key)},
  tree:{groups,fronts,basis:'fixture'}};
}
const server=createServer(store,{subscriptionClient:client,chainReader});await new Promise(r=>server.listen(3016,'127.0.0.1',r));console.log('ISOLATED_EXPORT_UI http://127.0.0.1:3016/chain-export');
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(async()=>{store.close();await fs.rm(root,{recursive:true,force:true});process.exit();}));
