import {Worker} from 'node:worker_threads';

// Coalesce identical reads; never reuse a result after a write or clock expiry.
export class ReportService {
  constructor({files,revision=()=>'',ttl=2000,clock=Date.now,workerURL=new URL('./report-worker.mjs',import.meta.url)}={}) {
    Object.assign(this,{files,revision,ttl,clock,workerURL});
    this.cache=new Map();this.pending=new Map();this.jobs=new Map();this.serial=0;this.epoch=0;this.closed=false;
  }
  invalidate(){this.epoch++;this.cache.clear();}
  stamp(){return this.epoch+':'+this.revision();}
  get(kind,options={}) {
    if(this.closed)return Promise.reject(Error('REPORT_SERVICE_CLOSED'));
    const key=JSON.stringify([kind,options]),stamp=this.stamp(),cached=this.cache.get(key);
    if(cached&&cached.stamp===stamp&&this.clock()-cached.started<this.ttl)return Promise.resolve(cached.value);
    const pendingKey=key+':'+stamp;
    if(this.pending.has(pendingKey))return this.pending.get(pendingKey);
    if(this.jobs.size>=32)return Promise.reject(Error('REPORT_QUEUE_FULL'));
    const started=this.clock(),id=++this.serial;
    const promise=new Promise((resolve,reject)=>{
      this.jobs.set(id,{resolve,reject,key,pendingKey,stamp,started});
      try{this.start().postMessage({id,kind,options});}catch(error){this.jobs.delete(id);reject(error);}
    });
    this.pending.set(pendingKey,promise);
    // A failed worker/start is retryable; no rejected promise remains cached.
    promise.finally(()=>{if(this.pending.get(pendingKey)===promise)this.pending.delete(pendingKey);}).catch(()=>{});
    return promise;
  }
  start(){
    if(this.worker)return this.worker;
    const worker=new Worker(this.workerURL,{workerData:this.files,resourceLimits:{maxOldGenerationSizeMb:192}});
    this.worker=worker;
    worker.on('message',({id,value,error})=>{
      const job=this.jobs.get(id);if(!job)return;this.jobs.delete(id);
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
