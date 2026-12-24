import {Worker} from 'node:worker_threads';
import {fork} from 'node:child_process';

// Heavy subscription reads must not count against the serving process's RSS
// limit. Keep the same request coalescing and only one reader per queue.
function isolatedReader(url,files){
  const child=fork(url,[],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],
    execArgv:['--max-old-space-size=192'],serialization:'advanced'});
  child.postMessage=({id,kind,options})=>child.send({id,kind,options,files});
  child.terminate=()=>{
    if(child.exitCode!==null||child.signalCode!==null||!child.pid)return;
    return new Promise(resolve=>{child.once('exit',resolve);child.kill();});
  };
  return child;
}

// Coalesce identical reads; never reuse a result after a write or clock expiry.
export class ReportService {
  constructor({files,revision=()=>'',ttl=2000,clock=Date.now,workerURL=new URL('./report-worker.mjs',import.meta.url),isolate=false}={}) {
    Object.assign(this,{files,revision,ttl,clock,workerURL,isolate});
    this.cache=new Map();this.pending=new Map();this.jobs=new Map();this.serial=0;this.epoch=0;this.closed=false;
  }
  invalidate(){this.epoch++;this.cache.clear();}
  stamp(){return this.epoch+':'+this.revision();}
  subscribe(job,signal){
    job.readers++;
    if(signal){
      const release=()=>{
        if(--job.readers===0&&this.pending.get(job.pendingKey)===job){
          this.pending.delete(job.pendingKey);
          Atomics.store(job.cancel,0,1);
        }
      };
      signal.addEventListener('abort',release,{once:true});
      const cleanup=()=>signal.removeEventListener('abort',release);
      job.promise.then(cleanup,cleanup);
    }
    return job.promise;
  }
  get(kind,options={},signal) {
    if(this.closed)return Promise.reject(Error('REPORT_SERVICE_CLOSED'));
    if(signal?.aborted)return Promise.reject(Error('REPORT_CANCELLED'));
    const key=JSON.stringify([kind,options]),stamp=this.stamp(),cached=this.cache.get(key);
    if(cached&&cached.stamp===stamp&&this.clock()-cached.started<this.ttl)return Promise.resolve(cached.value);
    const pendingKey=key+':'+stamp;
    if(this.pending.has(pendingKey))return this.subscribe(this.pending.get(pendingKey),signal);
    if(this.jobs.size>=32)return Promise.reject(Error('REPORT_QUEUE_FULL'));
    const started=this.clock(),id=++this.serial;
    const job={...Promise.withResolvers(),key,pendingKey,stamp,started,readers:0,cancel:new Int32Array(new SharedArrayBuffer(4))};
    this.jobs.set(id,job);
    this.pending.set(pendingKey,job);
    try{this.start().postMessage({id,kind,options,cancel:job.cancel});}catch(error){this.jobs.delete(id);job.reject(error);}
    // A failed worker/start is retryable; no rejected promise remains cached.
    job.promise.finally(()=>{if(this.pending.get(pendingKey)===job)this.pending.delete(pendingKey);}).catch(()=>{});
    return this.subscribe(job,signal);
  }
  start(){
    if(this.worker)return this.worker;
    const worker=this.isolate?isolatedReader(this.workerURL,this.files):
      new Worker(this.workerURL,{workerData:this.files,resourceLimits:{maxOldGenerationSizeMb:192}});
    this.worker=worker;
    worker.on('message',({id,value,error})=>{
      const job=this.jobs.get(id);if(!job)return;this.jobs.delete(id);
      if(this.isolate&&!this.jobs.size){
        this.worker=null;
        worker.disconnect();
      }
      if(Atomics.load(job.cancel,0))return job.reject(Error('REPORT_CANCELLED'));
      if(error)return job.reject(Error(error));
      let unchanged=false;try{unchanged=job.stamp===this.stamp();}catch{}
      if(unchanged&&this.clock()-job.started<this.ttl){
        if(this.cache.size>=16)this.cache.delete(this.cache.keys().next().value);
        this.cache.set(job.key,{value,stamp:job.stamp,started:job.started});
      }
      job.resolve(value);
    });
    const failed=()=>{
      if(this.worker!==worker)return;this.worker=null;this.cache.clear();
      for(const job of this.jobs.values())job.reject(Error('REPORT_WORKER_UNAVAILABLE'));
      this.jobs.clear();this.pending.clear();void worker.terminate();
    };
    worker.on('error',failed);worker.on('exit',failed);
    return worker;
  }
  async close(){this.closed=true;const worker=this.worker;this.worker=null;for(const job of this.jobs.values())job.reject(Error('REPORT_SERVICE_CLOSED'));this.jobs.clear();this.pending.clear();this.cache.clear();if(worker)await worker.terminate();}
}
