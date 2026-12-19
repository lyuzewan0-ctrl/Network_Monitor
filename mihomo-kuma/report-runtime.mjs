import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {DB_FILE} from './stability-store.mjs';
import {ChainStore,CHAIN_DB} from './chain-store.mjs';
import {ReportService} from './report-service.mjs';
const filename=file=>file instanceof URL?fileURLToPath(file):file;
export function createReportService(store,{stabilityFile=DB_FILE,chainFile=CHAIN_DB,ttl=2000}={}) {
  let chain;
  const revision=()=>{
    if(!chain&&existsSync(chainFile))chain=new ChainStore(chainFile,{readOnly:true,exclusionFile:stabilityFile});
    return JSON.stringify([store.db.prepare('PRAGMA data_version').get(),chain?.db.prepare('PRAGMA data_version').get()]);
  };
  const service=new ReportService({files:{stability:filename(stabilityFile),chain:filename(chainFile)},revision,ttl});
  const close=service.close.bind(service);
  service.close=async()=>{await close();chain?.close();chain=null;};
  return service;
}
