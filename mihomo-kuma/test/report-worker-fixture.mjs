import {parentPort} from 'node:worker_threads';
let calls=0;
parentPort.on('message',({id,kind,options})=>{
  calls++;
  if(kind==='crash')process.exit(1);
  if(options.delay)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,options.delay);
  if(kind==='retry'&&calls===1)return parentPort.postMessage({id,error:'TEMPORARY'});
  parentPort.postMessage({id,value:{calls,kind}});
});
