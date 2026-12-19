// Completion-based polling with latest-request-wins semantics.
export class ViewRefresh {
  constructor({load,apply,onError=()=>{},onBusy=()=>{},enabled=()=>true,delay=10000,timers=globalThis}) {
    Object.assign(this,{load,apply,onError,onBusy,enabled,delay,timers});this.generation=0;
  }
  pause(){this.timers.clearTimeout(this.timer);this.timer=null;}
  cancel(){this.pause();this.generation++;this.controller?.abort();this.controller=null;}
  async refresh(){
    this.cancel();const generation=this.generation,controller=new AbortController();this.controller=controller;this.onBusy(true);
    try {const result=await this.load(controller.signal);if(generation===this.generation)this.apply(result);}
    catch(error){if(generation===this.generation&&error.name!=='AbortError')this.onError(error);}
    finally {if(generation===this.generation){this.controller=null;this.onBusy(false);if(this.enabled())this.timer=this.timers.setTimeout(()=>this.refresh(),this.delay);}}
  }
}
