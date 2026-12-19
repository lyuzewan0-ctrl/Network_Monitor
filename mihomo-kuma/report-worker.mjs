import {parentPort,workerData} from 'node:worker_threads';
import {StabilityStore} from './stability-store.mjs';
import {snapshot} from './stability-analysis.mjs';
import {Rotation} from './rotation.mjs';
import {chainReport} from './chain-api.mjs';
import {historyReport} from './report-history.mjs';
const store=new StabilityStore(workerData.stability,{readOnly:true});
const rotation=new Rotation(store,{readOnly:true});
parentPort.on('message',({id,kind,options})=>{
  try {
    let value;
    if(kind==='analysis')value=snapshot(store,options);
    else if(kind==='rotation')value=rotation.report(Date.now(),options);
    else if(kind==='chain')value=chainReport({...options,exclusionFile:workerData.stability},workerData.chain);
    else if(kind==='history')value=historyReport(store,options,workerData.chain);
    else throw Error('INVALID_REPORT_KIND');
    parentPort.postMessage({id,value});
  } catch(error){parentPort.postMessage({id,error:error.message});}
});
