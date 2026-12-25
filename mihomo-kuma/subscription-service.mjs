import {config,SUBSCRIPTION_HOST} from '../network-monitor.config.cjs';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Publication,PUBLICATION_PORT,createPublicationServer,funnelConfig} from './publication.mjs';
import {ROOT} from './local.mjs';
import {SubscriptionManager} from './subscription-manager.mjs';
import {ExportManager,exportTarget} from './export-manager.mjs';
import {clientFor,contentType,TARGETS} from './export-clients.mjs';
import {ExportProfiles} from './export-profiles.mjs';
import {probeStatus,setProbeKernel} from './probe-choice.mjs';
import {ReportService} from './report-service.mjs';

const safeCode=e=>/^(?:INVALID_SUBSCRIPTION_[A-Z_]+|SUBSCRIPTION_NOT_CONFIGURED|EXPORT_[A-Z_]+|PROBE_(?:KERNEL_INVALID|BINARY_INVALID|CHOICE_UNAVAILABLE))$/.test(e.message)?e.message:'SUBSCRIPTION_OPERATION_FAILED';
export async function createSubscriptionService(root=ROOT,{subscriptions={},evidence,clock=Date.now}={}){
 // A single evidence worker and one source library serve both targets.
 const reports=new ReportService({files:{root},ttl:0,isolate:true,workerURL:new URL('./export-evidence-worker.mjs',import.meta.url)});
 const exporters={},publications={};
 let network={};
 try{network=JSON.parse(await fs.readFile(path.join(root,'publication-network.json'),'utf8'));}
 catch(e){if(e.code!=='ENOENT')throw Error('PUBLICATION_NETWORK_INVALID');}
 try{funnelConfig(network);}catch{
  delete network.funnel;
  console.error('PUBLICATION_FUNNEL_INVALID');
 }
 function templatesOwner(){
  if(!exporters.mihomo)throw Error('EXPORT_TEMPLATES_UNAVAILABLE');
  return exporters.mihomo;
 }
 const manager=await new SubscriptionManager(root,{allowProxyFallback:true,...subscriptions,clock,
  onTemplate:(...args)=>templatesOwner().capture(...args)}).init();
 const options=(ordinary,target)=>({ordinary,target,clock,library:()=>manager.data,
  templates:()=>exporters.mihomo?.state.templates??{},
  evidence:evidence??((window,days)=>reports.get('export',{window,ordinary,days}))});
 const opening=new Map();
 async function openDefault(ordinary,target){
  const key=ordinary?'ordinary-'+target:target;
  try{
   exporters[key]=await new ExportManager(root,options(ordinary,target)).init();
   publications[key]=await new Publication(root,exporters[key],{network}).init();
  }catch{
   // Never replace an unreadable vault or serve another target's token.
   console.error(JSON.stringify({event:'EXPORT_TARGET_UNAVAILABLE',target:key}));
  }
 }
 function ensure(ordinary,target){
  const key=ordinary?'ordinary-'+target:target;
  if(!opening.has(key))opening.set(key,openDefault(ordinary,target));
  return opening.get(key);
 }
 // Avoid creating vaults for clients the operator has never used.
 const existing=await fs.readdir(path.join(root,'runtime')).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
 for(const target of TARGETS){
  if(clientFor(target).legacy){await ensure(false,target);await ensure(true,target);}
  if(!clientFor(target).legacy&&clientFor(target).chain&&(existing.includes('export-'+target+'.dpapi')||existing.includes('publication-'+target+'-token.dpapi')))await ensure(false,target);
  if(!clientFor(target).legacy&&(existing.includes('export-ordinary-'+target+'.dpapi')||existing.includes('publication-ordinary-'+target+'-token.dpapi')))await ensure(true,target);
 }
 const profiles=await new ExportProfiles(root,{publications,exporters,network,options,clock}).init();
 const readonly=createPublicationServer(publications,network);
 const funnel=network.funnel?createPublicationServer(publications,network,true):null;
 const server=http.createServer(async(req,res)=>{
  const send=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  const ordinary=req.url.startsWith('/ordinary/');
  const download=(output,target,format)=>{
   if(!output)return send(404,{error:'EXPORT_NOT_GENERATED'});
   res.writeHead(200,{'Content-Type':contentType(target,ordinary,format),'X-Export-Format':format??'','Cache-Control':'no-store'});res.end(output);
  };
  if(req.headers.host!==SUBSCRIPTION_HOST||req.headers['x-subscription-control']!=='1'||req.headers.origin)return send(403,{error:'LOCAL_CONTROL_ONLY'});
  try{
   const url=new URL(req.url,'http://127.0.0.1');
   const pathname=ordinary?url.pathname.slice('/ordinary'.length):url.pathname;
   const prefix=pathname.startsWith('/concord/'),resource=prefix?pathname.slice('/concord'.length):pathname;
   const named=resource.match(/^\/profiles\/([0-9a-f]{24})(\/[a-z-]+)$/);
   const profileId=named?.[1]??'',route=named?.[2]??resource;
   if((ordinary||named)&&!/^\/(export(?:-[a-z]+)?|publication-(state|reset))$/.test(route))return send(404,{error:'NOT_FOUND'});
   let input={};
   if(req.method==='POST'){
    req.setEncoding('utf8');let body='';
    for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>6*1024*1024)return send(413,{error:'TOO_LARGE'});}
    input=JSON.parse(body);
    if(!input||typeof input!=='object'||Array.isArray(input))return send(400,{error:'INVALID_JSON'});
   }
   const query=url.searchParams.get('target')??undefined;
   const target=exportTarget(prefix?'concord':query??input.target);
   if(!ordinary&&!clientFor(target).chain||url.searchParams.getAll('target').some(v=>v!==target)||query!==undefined&&query!==target||input.target!==undefined&&input.target!==target)throw Error('EXPORT_INVALID_TARGET');
   const key=ordinary?'ordinary-'+target:target;
   if(req.method==='GET'&&pathname==='/export-index')return send(200,profiles.index());
   if(!profileId&&!clientFor(target).legacy)await ensure(ordinary,target);
   const exporter=exporters[profileId||key],publication=publications[profileId||key];
   if(profileId&&publication?.key!==key)return send(404,{error:'EXPORT_PROFILE_MISSING'});
   if(!publication&&!['/status','/settings','/refresh','/probe-kernel'].includes(route))
    return send(503,{error:'EXPORT_TARGET_UNAVAILABLE'});
   const state=async()=>send(200,{...exporter.status(),probe:await probeStatus(root),
    profileId,profiles:profiles.list(key),unavailableProfiles:profiles.unavailable,
    sourceIssues:manager.report().sources.filter(s=>(!ordinary||s.kind==='front')&&s.enabled&&(s.error||s.pendingURL))
     .map(({name,error,lastSuccessAt,pendingURL})=>({name,error:pendingURL?'等待新地址验证':error,lastSuccessAt}))});
   if(req.method==='GET'){
    if(route==='/status')return send(200,{...manager.report(),emptySlotBinding:true,exportAt:exporter?.state.last?.at??null});
    if(route==='/publication-state')return send(200,await publication.status());
    if(route==='/export-download')return download(exporter.publishedLast?.output,target,exporter.publishedLast?.settings.format);
    if(route==='/export-state')return await state();
   }
   if(req.method==='POST'){
    if(route==='/settings'){const result=await manager.configure(input);await manager.writeExport();return send(200,result);}
    if(route==='/refresh')return send(202,await manager.request(input.id));
    if(route==='/export-profiles')return send(200,await profiles.manage(key,profileId,input));
    if(route==='/publication-reset')return send(200,await publication.reset(input.scope));
    if(route==='/probe-kernel')return send(200,await setProbeKernel(root,input.kernel));
    if(route==='/export-draft')return send(200,await exporter.draft(input));
    if(route==='/export-preview'){
     if(input.editVersion!==undefined)exporter.assertVersion(input.editVersion);
     // A new subscription has no previous routes, aliases, pinned exits or draft.
     // Keep the preview out of the existing subscription's confirmation cache.
     const previewer=input.recommended?await new ExportManager(root,{
      ...options(ordinary,target),vault:{read:async()=>({})},publish:async()=>{}
     }).init():exporter;
     const preview=(await previewer.prepare(undefined,null,{remember:!input.recommended,inventory:input.inventory===true})).public;
     for(const source of manager.report().sources){
      if(ordinary&&source.kind!=='front')continue;
      if(source.templateError)preview.warnings.push(source.name+'：最新完整模板尚未保存，当前模板仍为旧快照。');
      if(source.enabled&&source.pendingURL)preview.warnings.push(source.name+'：新地址尚未验证，此前的节点仍来自旧快照。');
      else if(source.enabled&&source.error)preview.warnings.push(source.name+'：来源更新失败，本次使用上一次有效快照。');
     }
     if(input.compact){
      const {token,risks,errors,pinIssues,noEligible}=preview;
      return send(200,{token,risks,errors,pinIssues,noEligible});
     }
     return send(200,preview);
    }
    if(route==='/export-template')return send(200,await templatesOwner().importTemplate(input,ordinary));
    if(route==='/export-publish'){
     if(!input.editVersion)throw Error('EXPORT_PREVIEW_CHANGED');
     await exporter.generate(input.token,input.confirm,input);
     return send(200,{published:true});
    }
    if(route==='/export')return download(await exporter.generate(input.token,input.confirm),target,exporter.publishedLast.settings.format);
    if(route==='/export-automation'){await exporter.configureAutomation(input);return await state();}
    if(route==='/export-run'){await exporter.run();return await state();}
    if(route==='/export-rollback'){await exporter.rollback(input.editVersion);return await state();}
   }
   send(404,{error:'NOT_FOUND'});
  }catch(e){send(400,{error:safeCode(e)});}
 });
 // A timer cannot overlap a refresh. All due sources commit before either
 // target can reselect, even when both schedules expire on the same tick.
 let active;
 function tick(){
  if(!active)active=(async()=>{
   await manager.tick();
   // Keep the original ceiling of four concurrent kernel validations.
   const keys=Object.keys(publications);
   for(let i=0;i<keys.length;i+=4)await Promise.allSettled(keys.slice(i,i+4).map(key=>exporters[key]?.tick()));
  })().finally(()=>{active=null;});
  return active;
 }
 async function close(){
  await Promise.all([server,readonly,funnel].filter(Boolean).map(s=>new Promise(resolve=>s.close(resolve))));
  await Promise.allSettled([active,profiles.queue,...manager.locks.values()]);
  await manager.close();await reports.close();
 }
 function disableFunnel(){
  delete network.funnel;
  for(const publication of Object.values(publications))publication.funnel=null;
 }
 return {manager,exporters,publications,readonly,funnel,funnelPort:network.funnel?.localPort,disableFunnel,server,tick,close};
}
async function main(){
 const service=await createSubscriptionService();
 const listen=(s,port)=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(port,'127.0.0.1',resolve);});
 await listen(service.readonly,PUBLICATION_PORT);
 if(service.funnel){
  try{await listen(service.funnel,service.funnelPort);}
  catch{
   service.disableFunnel();
   console.error('PUBLICATION_FUNNEL_LISTEN_FAILED');
  }
 }
 await listen(service.server,config.ports.subscriptions);
 await service.manager.writeExport();
 const tick=()=>service.tick().catch(()=>console.error('SUBSCRIPTION_TICK_FAILED'));
 void tick();const timer=setInterval(tick,15000);
 console.log(JSON.stringify({event:'subscriptions_started',targets:Object.keys(service.publications),sources:service.manager.report().sources.length}));
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{clearInterval(timer);await service.close();process.exit(0);});
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 main().catch(()=>{console.error('SUBSCRIPTION_START_FAILED');process.exit(1);});
}
