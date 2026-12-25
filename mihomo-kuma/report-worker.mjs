import {ruleReport} from './rule-reports.mjs';
import {parentPort,workerData} from 'node:worker_threads';
import {StabilityStore} from './stability-store.mjs';
import {snapshot} from './stability-analysis.mjs';
import {poolHistory} from './pool-management.mjs';
import {Rotation} from './rotation.mjs';
import {chainReport} from './chain-api.mjs';
import {historyReport} from './report-history.mjs';
import {subscriptionHistory} from './subscription-history.mjs';
const store=new StabilityStore(workerData.stability,{readOnly:true});
store.db.exec('PRAGMA cache_size=-32768');
const rotation=new Rotation(store,{readOnly:true});
parentPort.on('message',({id,kind,options,cancel})=>{
  try {
    // SQLite statements are synchronous. Yield abandoned work between nodes.
    const check=()=>{if(cancel&&Atomics.load(cancel,0))throw Error('REPORT_CANCELLED');};
    check();
    options={...options,check};
    let value;
    if(kind==='rules')value=ruleReport(store,workerData.chain,options);
    else if(kind==='pool-history')value=poolHistory(rotation,options,workerData.chain,workerData.stability);
    else if(kind==='analysis')value=snapshot(store,options);
    else if(kind==='rotation')value=rotation.report(Date.now(),options);
    else if(kind==='chain')value=chainReport({...options,exclusionFile:workerData.stability},workerData.chain);
    else if(kind==='history')value=historyReport(store,options,workerData.chain);
    else if(kind==='subscription-history')value=subscriptionHistory(store,options);
    else throw Error('INVALID_REPORT_KIND');
    parentPort.postMessage({id,value});
  } catch(error){parentPort.postMessage({id,error:error.message});}
});
