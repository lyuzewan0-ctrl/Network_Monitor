import {createHash} from 'node:crypto';
import {checkHttp} from './http-check.mjs';
import {proxyFor} from './system-proxy.mjs';
import {canNotify} from './monitor-notifications.mjs';

export function normalizeConfig(raw={}) {
  const targets=raw.targets??[{id:1,name:'Google',url:'https://www.google.com',intervalMs:60000,retryIntervalMs:60000,timeoutMs:48000,maxRetries:0,maxRedirects:10,acceptedStatus:['200-299']}];
  if(!Array.isArray(targets)||!targets.length)throw Error('INVALID_TARGETS');
  const ids=new Set();
  const normalized=targets.map(t=>{
    const target={intervalMs:60000,retryIntervalMs:60000,timeoutMs:48000,maxRetries:0,maxRedirects:10,acceptedStatus:['200-299'],...t};
    if(!Number.isSafeInteger(t.id)||t.id<1||ids.has(t.id)||typeof t.name!=='string'||!t.name.trim())throw Error('INVALID_TARGET');
    ids.add(t.id);const url=new URL(t.url);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('INVALID_TARGET_URL');
    for(const k of ['intervalMs','retryIntervalMs','timeoutMs'])if(!Number.isSafeInteger(target[k])||target[k]<10||target[k]>86400000)throw Error('INVALID_INTERVAL');
    for(const k of ['maxRetries','maxRedirects'])if(!Number.isInteger(target[k])||target[k]<0||target[k]>20)throw Error('INVALID_RETRIES');
    if(!Array.isArray(target.acceptedStatus)||!target.acceptedStatus.length||target.acceptedStatus.some(x=>{
      if(!/^[1-5]\d{2}(-[1-5]\d{2})?$/.test(String(x)))return true;const [a,b=a]=String(x).split('-').map(Number);return a>b;
    }))throw Error('INVALID_STATUS_RANGE');
    return target;
  });
  const pollIntervalMs=raw.pollIntervalMs??5000;
  if(!Number.isInteger(pollIntervalMs)||pollIntervalMs<100||pollIntervalMs>60000)throw Error('INVALID_POLL_INTERVAL');
  return {targets:normalized,pollIntervalMs,protocol:raw.protocol??'http',notifications:raw.notifications??{enabled:false}};
}

const identity=target=>createHash('sha256').update(JSON.stringify(target)).digest('hex');
export class ConnectivityMonitor {
  constructor({config,store,readProxy,probe=checkHttp,notify=()=>{},now=Date.now}){Object.assign(this,{config,store,readProxy,probe,notify,now});this.busy=false;}
  async tick({signal}={}){
    if(this.busy)return;this.busy=true;
    try{
      let proxyState,proxyError;
      try{proxyState=await this.readProxy();}catch{proxyError='SYSTEM_PROXY_UNAVAILABLE';}
      for(const target of this.config.targets){
        if(signal?.aborted)break;
        const fingerprint=identity(target),saved=this.store.get(target.id);
        const previous=saved?.fingerprint===fingerprint?saved:null;
        // A system route change takes effect at the next scheduled sample, never an extra probe.
        if(previous?.nextAt>this.now()&&previous.checkedAt<=this.now())continue;
        let proxy,code=proxyError;
        if(!code)try{proxy=proxyFor(proxyState,target.url,this.config.protocol);}catch(e){code=e.message;}
        const result=code?{up:null,code}:await this.probe(target,{proxy,signal});
        if(signal?.aborted||result.code==='CANCELLED')break;
        const checkedAt=this.now(),failures=result.up===false?(previous?.failures??0)+1:0;
        const stable=result.up===null?previous?.stable??null:result.up?'up':failures>target.maxRetries?'down':previous?.stable??null;
        const state={id:target.id,name:target.name,fingerprint,checkedAt,nextAt:checkedAt+(result.up===false&&failures<=target.maxRetries?target.retryIntervalMs:target.intervalMs),
          stable,failures,status:result.up===null?'unknown':result.up?'up':failures>target.maxRetries?'down':'pending',
          route:code?'unknown':proxy?'proxy':'direct',...result};
        this.store.record(target.id,state,{...result,route:state.route,status:state.status});
        // Persist before dispatch; no duplicate alert on a service restart. Initial state is a baseline.
        if(previous?.stable&&stable&&previous.stable!==stable&&canNotify(this.config.notifications,target.id)){
          try{await this.notify({monitorID:target.id,title:stable==='up'?'监控站点恢复':'监控站点宕机',
            message:`${target.name} ${stable==='up'?'已恢复正常。':'连接失败。'}`,priority:stable==='up'?3:4,id:`monitor-${target.id}-${checkedAt}-${stable}`});}catch{/* notification failure never changes detection evidence */}
        }
      }
    }finally{this.busy=false;}
  }
  status(){return {at:this.now(),targets:this.config.targets.map(t=>{const s=this.store.get(t.id);return s?{...s,fingerprint:undefined,stale:this.now()-s.checkedAt>t.intervalMs+t.timeoutMs+this.config.pollIntervalMs}: {id:t.id,name:t.name,status:'waiting'};})};}
}
