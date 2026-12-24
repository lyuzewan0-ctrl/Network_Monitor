import {parentPort,workerData} from 'node:worker_threads';
import {readExportEvidence} from './export-manager.mjs';

const send=value=>parentPort?parentPort.postMessage(value):process.send(value);
(parentPort??process).on('message',({id,kind,options,files})=>{
 try {
  if(kind!=='export')throw Error('INVALID_REPORT_KIND');
  send({id,value:readExportEvidence((workerData??files).root,options.window,undefined,options.ordinary,options.days)});
 }catch{
  // Never return database paths or underlying error text to the browser.
  send({id,error:'EXPORT_EVIDENCE_UNAVAILABLE'});
 }
});
