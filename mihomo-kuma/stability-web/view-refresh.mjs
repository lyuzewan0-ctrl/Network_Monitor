// Completion-based polling with latest-request-wins semantics.
export class ViewRefresh {
  constructor({load,apply,onError=()=>{},onBusy=()=>{},enabled=()=>true,delay=10000,timers=globalThis}) {
    Object.assign(this,{load,apply,onError,onBusy,enabled,delay,timers});this.generation=0;
  }
  pause(){this.timers.clearTimeout(this.timer);this.timer=null;}
  cancel(){this.pause();this.generation++;this.controller?.abort();this.controller=null;}
  async refresh(reason){
    this.cancel();const generation=this.generation,controller=new AbortController();this.controller=controller;this.onBusy(true);
    try {const result=await this.load(controller.signal,reason);if(generation===this.generation)this.apply(result);}
    catch(error){if(generation===this.generation&&error.name!=='AbortError')this.onError(error);}
    finally {if(generation===this.generation){this.controller=null;this.onBusy(false);if(this.enabled())this.timer=this.timers.setTimeout(()=>this.refresh(),this.delay);}}
  }
}

// The rotation plan uses its configured period, independent of the browsing
// window. Never carry a previous plan across a change of membership or version.
export async function loadOrdinary(read,window,rotation,now=Date.now()){
  const scores=read('/api/analysis?'+new URLSearchParams({window,view:'table'}));
  const plan=()=>read('/api/rotation?view=table');
  if(!rotation||!(now>=rotation.now&&now-rotation.now<10000)){
    const [analysis,fresh]=await Promise.all([scores,plan()]);
    return {analysis,rotation:fresh};
  }
  const analysis=await scores;
  const versions=new Map([...analysis.ranked,...analysis.insufficient,...analysis.unstable].map(n=>[n.key,n.configVersion]));
  const same=versions.size===rotation.active.length&&rotation.active.every(n=>versions.has(n.key)&&versions.get(n.key)===n.configVersion);
  return {analysis,rotation:same?rotation:await plan()};
}

// One speculative read at a time. A matching selection takes ownership of
// the in-flight request. A different selection immediately frees the worker.
export class WindowPreview {
  constructor(load){this.load=load;}
  stop(){
    this.pending?.controller.abort();
    this.pending=null;
  }
  async start(key,save){
    this.stop();
    const controller=new AbortController();
    const job={key,controller,promise:this.load(key,controller.signal)};
    this.pending=job;
    try{
      const result=await job.promise;
      if(this.pending===job)save(result);
    }catch{/* A foreground read will report any error. */}
    finally{if(this.pending===job)this.pending=null;}
  }
  take(key,signal){
    const job=this.pending;
    if(job?.key!==key){this.stop();return;}
    this.pending=null;
    signal.addEventListener('abort',()=>job.controller.abort(),{once:true});
    return job.promise;
  }
}
