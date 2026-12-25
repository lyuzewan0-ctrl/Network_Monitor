// Offline deployment preflight. No source downloads, writes to production,
// profile switches or sampling. Only aggregate metrics leave this process.
import {ROOT} from './local.mjs';
import {libraryVault} from './subscription-manager.mjs';
import {ExportManager,exportVault,readExportEvidence,TARGETS} from './export-manager.mjs';
import {formatExport} from './export-format.mjs';
import {validateExport} from './export-validation.mjs';
import {verifyKernel,kernelBinary} from './kernel-policy.mjs';
import {configHash} from './source-catalog.mjs';
import {probeStatus} from './probe-choice.mjs';

async function check(){
 const data=await libraryVault(ROOT).read();
 if(!data.sources)throw Error('NO_LIBRARY');
 const evidence=readExportEvidence(ROOT,'24h'),now=Date.now();
 const exports={},probe=await probeStatus(ROOT);
 const report={probe:probe.kernel,healthy:evidence.healthy,ordinary:evidence.ordinary.length,
  sources:Object.values(data.sources).filter(s=>s.enabled&&s.nodes?.length).length,
  upstreamErrors:Object.values(data.sources).filter(s=>s.enabled&&(s.error||s.pendingURL)).length,
  monitored:evidence.chain.batch?.targets.length??0,exports};
 const legacy=await exportVault(ROOT).read();
 for(const target of TARGETS){
  const result=exports[target]={};
  try{
   result.binaryVerified=await verifyKernel(kernelBinary(target),target);
   const state=target==='mihomo'?legacy:await exportVault(ROOT,target).read();
   // Forbid both file and vault publication in this diagnostic.
   const manager=await new ExportManager(ROOT,{target,library:()=>data,clock:()=>now,
    templates:()=>legacy.templates??{},evidence:()=>evidence,
    vault:{read:async()=>state},publish:async()=>{}}).init();
   result.hasPublished=!!manager.publishedLast;
   result.hasDraft=manager.status().hasDraft;
   if(result.hasPublished){
    result.snapshotConsistent=configHash(state.last.config)===state.last.configHash;
    const saved=await manager.prepare(state.last.settings,null,{remember:false});
    result.savedSettingsErrors=saved.public.errors.length;
    result.missingPinnedMembers=saved.public.pinIssues.filter(issue=>issue?.code==='PIN_UNAVAILABLE').length;
   }
   const p=await manager.prepare({routingMode:'per-back',target,policy:{type:target==='mihomo'?'fallback':'smart'}});
   const paths=p.public.policies.flatMap(g=>g.members);
   Object.assign(result,{exitGroups:p.public.policies.length,paths:paths.length,
    withScore:paths.filter(m=>m.score!==null).length,verified:p.public.selected.filter(n=>n.verified).length,
    weightLevels:new Set(paths.map(m=>m.weight)).size,previewErrors:p.public.errors.length});
   if(p.public.errors.length)throw Error('EXPORT_PREVIEW_BLOCKED');
   const raw=formatExport(p.config,p.selection.settings,p.selection.counts);
   await validateExport(p.config,ROOT,{target,raw});
   result.valid=true;
  }catch(e){
   result.valid=false;result.error=/^EXPORT_[A-Z_]+$/.test(e.message)?e.message:'CHECK_FAILED';
   process.exitCode=1;
  }
 }
 console.log(JSON.stringify(report));
}
check().catch(()=>{console.error('DUAL_EXPORT_PREFLIGHT_UNAVAILABLE');process.exitCode=1;});
