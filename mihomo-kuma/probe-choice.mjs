import fs from 'node:fs/promises';
import path from 'node:path';
import {atomicWrite} from '../shared/files.mjs';
import {fail,PERIOD} from './core.mjs';
import {PROBE_KERNEL,kernelBinary,verifyKernel} from './kernel-policy.mjs';
import {ChainStore} from './chain-store.mjs';

const choiceFile=root=>path.join(root,'runtime','probe-kernel.json');
const valid=kernel=>kernel==='mihomo'||kernel==='concord';

// Each collector reads this once per round. Absence means use the installation
// default. Unreadable or corrupt state must never silently switch engines.
async function readOverride(root){
  try{
    const value=JSON.parse(await fs.readFile(choiceFile(root),'utf8'));
    if(!valid(value?.kernel))throw fail('PROBE_KERNEL_INVALID');
    return value.kernel;
  }catch(e){
    if(e.code==='ENOENT')return null;
    throw fail('PROBE_CHOICE_UNAVAILABLE');
  }
}
export async function readProbeKernel(root){return await readOverride(root)??PROBE_KERNEL;}

function publicRound(round){
  const at=typeof round?.completedAt==='string'?Date.parse(round.completedAt):round?.completedAt;
  const age=Date.now()-at;
  const version=round?.coreVersion??round?.version;
  const error=round?.error??(round?.targets===0?'NO_ELIGIBLE_NODES':round?.collectionErrors?'COLLECTION_ERRORS':null);
  return {
    kernel:valid(round?.kernel)?round.kernel:null,
    version:typeof version==='string'&&/^v[\d.]+(?:,v[\d.]+)*$/.test(version)?[...new Set(version.split(','))].join(','):null,
    at:Number.isFinite(at)?at:null,
    stale:!Number.isFinite(at)||age<0||age>PERIOD*1.5,
    error:typeof error==='string'&&/^[A-Z0-9_]{1,64}$/.test(error)?error:null
  };
}

export async function probeStatus(root){
  const result={kernel:null,defaultKernel:PROBE_KERNEL,override:null,error:null};
  try{
    result.override=await readOverride(root);
    result.kernel=result.override??PROBE_KERNEL;
  }catch{result.error='PROBE_CHOICE_UNAVAILABLE';}
  let ordinary,chain;
  const dir=path.join(root,'runtime');
  try{ordinary=JSON.parse(await fs.readFile(path.join(dir,'status.json'),'utf8'));}catch{}
  try{
    const store=new ChainStore(path.join(dir,'chain.sqlite'),{readOnly:true});
    try{chain=store.meta('chainRound');}finally{store.close();}
  }catch{}
  return {...result,ordinary:publicRound(ordinary),chain:publicRound(chain)};
}

// Serialize operator changes so slower binary checks cannot overwrite a later
// request. startInstance separately verifies the binary every time it launches.
let writes=Promise.resolve();
export function setProbeKernel(root,choice){
  const task=writes.then(async()=>{
    const kernel=choice==='default'?PROBE_KERNEL:choice;
    if(!valid(kernel))throw fail('PROBE_KERNEL_INVALID');
    if(!await verifyKernel(kernelBinary(kernel),kernel).catch(()=>false))throw fail('PROBE_BINARY_INVALID');
    const file=choiceFile(root);
    try{
      if(choice==='default')await fs.rm(file,{force:true});
      else if(await readOverride(root).catch(()=>null)!==choice){
        await fs.mkdir(path.dirname(file),{recursive:true});
        await atomicWrite(file,Buffer.from(JSON.stringify({kernel})+'\n'));
      }
    }catch{throw fail('PROBE_CHOICE_UNAVAILABLE');}
    return probeStatus(root);
  });
  writes=task.catch(()=>{});
  return task;
}
