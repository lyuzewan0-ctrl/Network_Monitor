import {parentPort,workerData} from 'node:worker_threads';
import {readExportEvidence} from './export-manager.mjs';

parentPort.on('message',({id,kind,options})=>{
 try {
  if(kind!=='export')throw Error('INVALID_REPORT_KIND');
  parentPort.postMessage({id,value:readExportEvidence(workerData.root,options.window,undefined,options.ordinary,options.days)});
 }catch{
  // Never return database paths or underlying error text to the browser.
  parentPort.postMessage({id,error:'EXPORT_EVIDENCE_UNAVAILABLE'});
 }
});
