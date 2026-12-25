import {StabilityStore} from './stability-store.mjs';
import {exclusionRequest} from './exclusion-api.mjs';

// Only the expensive, read-only suggestion scan is accepted on this IPC channel.
process.on('message',({id,kind,files,options})=>{
  let store;
  try{
    if(kind!=='events')throw Error('INVALID_REPORT_KIND');
    store=new StabilityStore(files.stability,{readOnly:true});
    const value=exclusionRequest(store,{action:'events'},{chainFile:files.chain,now:options.now});
    process.send({id,value});
  }catch{
    process.send({id,error:'EXCLUSION_SCAN_UNAVAILABLE'});
  }finally{store?.close();}
});
