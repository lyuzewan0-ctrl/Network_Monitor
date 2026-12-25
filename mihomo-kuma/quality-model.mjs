import {formula} from './rule-formula.mjs';
import {isIP} from 'node:net';
import {createHash} from 'node:crypto';

export const DAY=86400000, MiB=1048576;
export const cloudflare='https://speed.cloudflare.com/__down?bytes=4194304';
export const ovh='https://proof.ovh.net/files/10Mb.dat';
export function sites(...urls){
  return {url:urls[0],endpoints:urls.map(url=>({url,enabled:true})),cross:urls.length>1};
}
export const defaults=()=>({
  ...sites(cloudflare,ovh),overrides:[],zeroFailures:true,
  seconds:6, sampleMiB:4, dailyMiB:1152, concurrency:1, perRun:4,
  pool:{enabled:true,minutes:15,perRun:3},
  weights:{risk:45,delay:20,speed:25,variation:10},
  targetMbps:30, delayMs:500, peakStart:19, peakEnd:23,
  tasks:[{id:'standard',name:'分层优选',enabled:false,minutes:360,scope:'all',targets:[],from:'',
    steps:[{type:'online'},{type:'latency',max:500},{type:'region',codes:[]},
      {type:'speed',min:1},{type:'stability',max:10,samples:30}]}]
});

export function check(ok,code='INVALID_SETTINGS'){
  if(!ok)throw Object.assign(Error(code),{qualityCode:code});
}
function range(v,min,max,integer=true){
  check((integer?Number.isInteger(v):Number.isFinite(v))&&v>=min&&v<=max);
}
function shape(obj,fields){
  check(obj&&typeof obj==='object'&&!Array.isArray(obj)&&
    Object.keys(obj).every(k=>fields.includes(k))&&fields.every(k=>Object.hasOwn(obj,k)));
}
export function addresses(c){
  return c.cross?c.endpoints.filter(e=>e.enabled).map(e=>new URL(e.url).href):[new URL(c.url).href];
}
function validateURL(value){
  check(typeof value==='string'&&value.length<=1024&&URL.canParse(value),'INVALID_URL');
  const url=new URL(value);
  check(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&!url.port&&
    !isIP(url.hostname)&&/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname)&&
    !/\.(local|localhost|internal|lan|home|arpa)$/.test(url.hostname),'INVALID_URL');
  return url.href;
}
function validateSites(c){
  const single=validateURL(c.url);
  check(typeof c.cross==='boolean'&&Array.isArray(c.endpoints)&&c.endpoints.length<=32);
  const seen=new Set(),active=[];
  for(const e of c.endpoints){
    shape(e,['url','enabled']);
    const url=validateURL(e.url);
    check(typeof e.enabled==='boolean'&&!seen.has(url),'INVALID_ENDPOINTS');
    seen.add(url);
    if(e.enabled)active.push(url);
  }
  check((!seen.size||active.includes(single))&&(!c.cross||active.length>=2),'INVALID_ENDPOINTS');
}
export function exitSource(n){
  return n.kind==='chain'||n.backKey||String(n.id).startsWith('chain:')?
    n.backSourceId??n.sourceIds?.[2]:n.sourceId;
}
export function forSource(config,id){
  const local=config.overrides?.find(o=>o.id===id);
  return !local||local.inherit?config:{...config,url:local.url,cross:local.cross,endpoints:local.endpoints};
}
export function validate(c){
  shape(c,Object.keys(defaults()));
  validateSites(c);
  check(typeof c.zeroFailures==='boolean'&&Array.isArray(c.overrides)&&c.overrides.length<=256);
  const sources=new Set();
  for(const o of c.overrides){
    shape(o,['id','inherit','url','cross','endpoints']);
    check(typeof o.id==='string'&&/^[\w-]{1,128}$/.test(o.id)&&!sources.has(o.id)&&typeof o.inherit==='boolean');
    sources.add(o.id);
    validateSites(o);
    check(o.endpoints.length>0,'INVALID_ENDPOINTS');
  }
  range(c.seconds,1,30);range(c.sampleMiB,0.25,128,false);range(c.dailyMiB,0.25,4096,false);
  check(c.dailyMiB>=c.sampleMiB,'INVALID_BUDGET');
  range(c.concurrency,1,4);range(c.perRun,1,40);
  shape(c.pool,['enabled','minutes','perRun']);
  check(typeof c.pool.enabled==='boolean');
  range(c.pool.minutes,15,43200);range(c.pool.perRun,1,40);
  range(c.targetMbps,0.01,100000,false);range(c.delayMs,1,60000);
  range(c.peakStart,0,23);range(c.peakEnd,1,24);check(c.peakEnd>c.peakStart);
  shape(c.weights,Object.keys(defaults().weights));
  for(const w of Object.values(c.weights))range(w,0,100);
  check(Object.values(c.weights).some(Boolean),'INVALID_WEIGHTS');
  check(Array.isArray(c.tasks)&&c.tasks.length<=32);
  const ids=new Set();
  for(const t of c.tasks){
    shape(t,Object.keys(defaults().tasks[0]));
    check(typeof t.id==='string'&&/^[\w-]{1,64}$/.test(t.id)&&!ids.has(t.id));ids.add(t.id);
    check(typeof t.enabled==='boolean'&&typeof t.name==='string'&&t.name.trim()&&t.name.length<=60);
    range(t.minutes,15,43200);
    check(['ordinary','chain','all'].includes(t.scope)&&Array.isArray(t.targets)&&t.targets.length<=500&&
      t.targets.every(k=>typeof k==='string'&&/^(ordinary|chain):[\w-]{1,128}$/.test(k)));
    check(typeof t.from==='string'&&Array.isArray(t.steps)&&t.steps.length&&t.steps.length<=6);
    const used=new Set();
    for(const s of t.steps){
      check(s&&!used.has(s.type));used.add(s.type);
      switch(s.type){
        case 'online':shape(s,['type']);break;
        case 'latency':shape(s,['type','max']);range(s.max,1,60000);break;
        case 'region':shape(s,['type','codes']);check(Array.isArray(s.codes)&&s.codes.length<=250&&
          s.codes.every(k=>typeof k==='string'&&/^[A-Z]{2,5}$/.test(k)));break;
        case 'history':
          shape(s,['type','days','tests','effectiveAvg','successAvg','successRate','cv']);
          check([1,7,30,90,365].includes(s.days));range(s.tests,1,100000);
          for(const k of ['effectiveAvg','successAvg','successRate','cv'])if(s[k]!=null)range(s[k],0,k==='successRate'?100:100000,false);
          break;
        case 'speed':shape(s,['type','min']);range(s.min,0,100000,false);break;
        case 'stability':shape(s,['type','max','samples']);range(s.max,0,1e7,false);range(s.samples,1,100000);break;
        default:check(false);
      }
    }
  }
  for(const t of c.tasks){
    const seen=new Set([t.id]);
    for(let id=t.from;id;id=c.tasks.find(v=>v.id===id).from){
      check(ids.has(id)&&!seen.has(id),'INVALID_DEPENDENCY');seen.add(id);
    }
  }
  return c;
}

// Upstream outputs are bound to their entire pipeline and concrete node versions.
export function signature(config,task,policyVersion=0){
  const lineage=[];
  let usesSpeed=false;
  for(let t=task;t;t=config.tasks.find(v=>v.id===t.from)){
    lineage.push([t.id,t.scope,t.targets,t.steps]);
    if(t.steps.some(s=>s.type==='history'||s.type==='speed'))usesSpeed=true;
    if(t.steps.some(s=>s.type==='history'))lineage.push([config.zeroFailures,addresses(config)]);
    if(t.steps.some(s=>s.type==='speed'))lineage.push([config.cross?addresses(config):config.url,config.sampleMiB,config.seconds,config.perRun]);
  }
  if(usesSpeed){
    lineage.push([policyVersion,config.seconds,config.sampleMiB,config.overrides.filter(o=>!o.inherit)
      .map(o=>[o.id,addresses(o)]).sort(([a],[b])=>a.localeCompare(b))]);
  }
  return createHash('sha256').update(JSON.stringify(lineage)).digest('hex');
}

export function passes(s,n){
  switch(s.type){
    case 'online':return n.online;
    case 'latency':return Number.isFinite(n.p95)&&n.p95<=s.max;
    case 'region':return !s.codes.length||s.codes.includes(n.region);
    case 'history':{
      const m=n.download;
      return m?.tests>=s.tests&&['effectiveAvg','successAvg','successRate','cv'].every(k=>
        s[k]==null||Number.isFinite(m[k])&&(k==='cv'?m.cv*100<=s.cv:m[k]*(k==='successRate'?100:1)>=s[k]));
    }
    case 'speed':return Number.isFinite(n.mbps)&&n.mbps>=s.min;
    case 'stability':return n.samples>=s.samples&&Number.isFinite(n.riskScore)&&n.riskScore<=s.max;
  }
}

// A run is the common control group. Never probe an extra URL for attribution.
const failures=new Set(['CONNECT','TLS','TIMEOUT','NETWORK']);
function success(r){
  return Number.isFinite(r.mbps)&&r.mbps>0&&r.mbps<=1e9&&
    (!Object.hasOwn(r,'reason')||(['LIMIT','DURATION','EOF'].includes(r.reason)&&r.bytes>0&&r.elapsed>0));
}
export function classify(rows){
  const groups=Map.groupBy(rows,r=>r.run??r);
  for(const group of groups.values()){
    const peers=group.filter(r=>success(r)||failures.has(r.reason)||/^HTTP_|^(CONTENT|EMPTY|CERTIFICATE)$/.test(r.reason));
    const outage=a=>new Set(a.map(r=>r.target)).size>=2&&!a.some(success);
    const shared=outage(peers);
    for(const r of group){
      r.outcome='invalid';
      r.basis='excluded';
      if(success(r)){r.outcome='success';r.basis='download';continue;}
      if(!failures.has(r.reason)||r.mbps!=null)continue;
      const site=peers.filter(v=>(v.endpoint??v.host)===(r.endpoint??r.host));
      if(shared||outage(site)){r.basis='shared';continue;}
      const control=site.some(v=>v.target!==r.target&&success(v));
      if(!control&&(r.reason==='NETWORK'||r.reason==='TLS'&&!r.endpoint)){r.basis='uncertain';continue;}
      r.outcome='failure';r.basis=control?'control':'isolated';
    }
  }
  return rows;
}

export const downloadFormula='(0.6 * mean + 0.4 * p20) / (1 + downsideCV)';

const defaultScore=formula(downloadFormula,['mean','p20','downsideCV']);

// Quality always includes valid failures, even for a success-only dashboard.
export function stats(rows,config,score=defaultScore){
  if(rows.some(r=>!r.outcome))rows=classify(rows.map(r=>({...r})));
  const zeroFailures=config.zeroFailures!==false;
  const ok=rows.filter(r=>r.outcome==='success'),valid=rows.filter(r=>r.outcome!=='invalid');
  const selected=zeroFailures?valid:ok;
  const value=r=>r.outcome==='success'?r.mbps:0;
  const mean=a=>a.length?a.reduce((sum,r)=>sum+value(r),0)/a.length:null;
  const avg=mean(selected),tests=valid.length,count=ok.length;
  const variation=(a,m)=>a.length<2||!m?null:Math.sqrt(a.reduce((sum,r)=>sum+(value(r)-m)**2,0)/a.length)/m;
  const cv=variation(selected,avg),effectiveAvg=mean(valid);
  const effectiveCV=zeroFailures?cv:variation(valid,effectiveAvg);
  // Nearest rank, consistent with P95.
  const p20=tests?valid.map(value).sort((a,b)=>a-b)[Math.ceil(tests*.2)-1]:null;
  const downsideCV=effectiveAvg>0?Math.sqrt(valid.reduce((sum,r)=>
    sum+Math.max(0,effectiveAvg-value(r))**2,0)/tests)/effectiveAvg:null;
  const peak=selected.filter(r=>{const h=new Date(r.at).getHours();return h>=config.peakStart&&h<config.peakEnd;});
  const result={count,tests,attempts:rows.length,validFailures:tests-count,invalid:rows.length-tests,
    p20,downsideCV,effectiveCV,effectiveAvg,successAvg:mean(ok),successRate:tests?count/tests:null,zeroFailures,
    inherited:rows.filter(r=>r.inherited).length,avg,cv,peak:mean(peak),peakCount:peak.length,
    lastTestAt:valid.at(-1)?.at??null,last:ok.at(-1)?.mbps??null,lastAt:ok.at(-1)?.at??null};
  result.downloadScore=!tests?null:!count?0:score({...result,mean:effectiveAvg,cv:effectiveCV,successes:count});
  return result;
}

export function quality(n,summary,c){
  const {avg,cv}=summary;
  const parts={
    risk:n.riskScore==null?null:100/(1+n.riskScore/10),
    delay:n.p95==null?null:100*Math.max(0,1-n.p95/c.delayMs),
    speed:avg==null?null:100*Math.min(1,avg/c.targetMbps),
    variation:cv==null?null:100/(1+cv)
  };
  let score=0,total=0,covered=0;
  for(const [k,w] of Object.entries(c.weights)){
    total+=w;
    if(parts[k]!=null){covered+=w;score+=parts[k]*w;}
  }
  return {...summary,parts,score:covered?score/total:null,coverage:covered/total};
}
