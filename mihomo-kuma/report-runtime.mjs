import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {DB_FILE} from './stability-store.mjs';
import {ChainStore,CHAIN_DB} from './chain-store.mjs';
import {ReportService} from './report-service.mjs';
import {readPolicy} from './manual-exclusions.mjs';
const filename=file=>file instanceof URL?fileURLToPath(file):file;
export function createReportService(store,{stabilityFile=DB_FILE,chainFile=CHAIN_DB,ttl=2000}={}) {
  let chain;
  const revision=()=>{
    if(!chain&&existsSync(chainFile))chain=new ChainStore(chainFile,{readOnly:true,exclusionFile:stabilityFile});
    return JSON.stringify([store.db.prepare('PRAGMA data_version').get(),chain?.db.prepare('PRAGMA data_version').get()]);
  };
  const service=new ReportService({files:{stability:filename(stabilityFile),chain:filename(chainFile)},revision,ttl});
  // One cold read per local day. Don't queue a long scan in front of live
  // reports. Release the second SQLite cache and thread once the scan finishes.
  let daily,worker,change=0;
  const invalidate=service.invalidate.bind(service);
  service.invalidate=()=>{change++;invalidate();};
  service.subscriptionHistory=async()=>{
    if(service.closed)throw Error('REPORT_SERVICE_CLOSED');
    const now=Date.now(),today=new Date(now).setHours(0,0,0,0);
    const key=[change,today,now-today<300000,readPolicy(store).revision].join('/');
    if(daily?.key===key)return daily.result;
    if(worker){await daily.result.catch(()=>{});return service.subscriptionHistory();}
    const job=worker=new ReportService({files:service.files});
    const result=job.get('subscription-history',{now}).finally(async()=>{
      await job.close();
      worker=null;
    });
    daily={key,result};
    try{return await result;}catch(e){if(daily?.result===result)daily=null;throw e;}
  };
  // Keep the 48-hour incident scan outside the dashboard's memory limit.
  // Cache by policy revision just like eventReport, never across a policy edit.
  const incidents=new ReportService({files:service.files,isolate:true,ttl:60000,
    revision:()=>String(readPolicy(store).revision),workerURL:new URL('./exclusion-worker.mjs',import.meta.url)});
  service.exclusionEvents=()=>incidents.get('events');
  const close=service.close.bind(service);
  service.close=async()=>{await Promise.all([close(),worker?.close(),incidents.close()]);chain?.close();chain=null;};
  return service;
}
