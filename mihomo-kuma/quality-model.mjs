import {isIP} from 'node:net';
import {createHash} from 'node:crypto';

export const DAY=86400000, MiB=1048576;
export const defaults=()=>({
  url:'https://speed.cloudflare.com/__down?bytes=4194304',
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
export function validate(c){
  shape(c,Object.keys(defaults()));
  check(typeof c.url==='string'&&c.url.length<=1024&&URL.canParse(c.url),'INVALID_URL');
  const url=new URL(c.url);
  check(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&!url.port&&
    !isIP(url.hostname)&&/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname)&&
    !/\.(local|localhost|internal|lan|home|arpa)$/.test(url.hostname),'INVALID_URL');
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
    check(typeof t.from==='string'&&Array.isArray(t.steps)&&t.steps.length&&t.steps.length<=5);
    const used=new Set();
    for(const s of t.steps){
      check(s&&!used.has(s.type));used.add(s.type);
      switch(s.type){
        case 'online':shape(s,['type']);break;
        case 'latency':shape(s,['type','max']);range(s.max,1,60000);break;
        case 'region':shape(s,['type','codes']);check(Array.isArray(s.codes)&&s.codes.length<=250&&
          s.codes.every(k=>typeof k==='string'&&/^[A-Z]{2,5}$/.test(k)));break;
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
export function signature(config,task){
  const lineage=[];
  for(let t=task;t;t=config.tasks.find(v=>v.id===t.from)){
    lineage.push([t.id,t.scope,t.targets,t.steps]);
    if(t.steps.some(s=>s.type==='speed'))lineage.push([config.url,config.sampleMiB,config.seconds,config.perRun]);
  }
  return createHash('sha256').update(JSON.stringify(lineage)).digest('hex');
}

export function passes(s,n){
  switch(s.type){
    case 'online':return n.online;
    case 'latency':return Number.isFinite(n.p95)&&n.p95<=s.max;
    case 'region':return !s.codes.length||s.codes.includes(n.region);
    case 'speed':return Number.isFinite(n.mbps)&&n.mbps>=s.min;
    case 'stability':return n.samples>=s.samples&&Number.isFinite(n.riskScore)&&n.riskScore<=s.max;
  }
}

export function stats(rows,config){
  const ok=rows.filter(r=>Number.isFinite(r.mbps)&&r.mbps>0);
  const mean=a=>a.length?a.reduce((sum,r)=>sum+r.mbps,0)/a.length:null;
  const avg=mean(ok);
  const cv=ok.length<2?null:Math.sqrt(ok.reduce((sum,r)=>sum+(r.mbps-avg)**2,0)/ok.length)/avg;
  const peak=ok.filter(r=>{const h=new Date(r.at).getHours();return h>=config.peakStart&&h<config.peakEnd;});
  return {count:ok.length,attempts:rows.length,avg,cv,peak:mean(peak),peakCount:peak.length,
    last:ok.at(-1)?.mbps??null,lastAt:ok.at(-1)?.at??null};
}

export function quality(n,summary,c){
  const {avg,cv,count,attempts}=summary;
  const parts={
    risk:n.riskScore==null?null:100/(1+n.riskScore/10),
    delay:n.p95==null?null:100*Math.max(0,1-n.p95/c.delayMs),
    speed:avg==null?null:100*Math.min(1,avg/c.targetMbps)*count/attempts,
    variation:cv==null?null:100/(1+cv)
  };
  let score=0,total=0,covered=0;
  for(const [k,w] of Object.entries(c.weights)){
    total+=w;
    if(parts[k]!=null){covered+=w;score+=parts[k]*w;}
  }
  return {...summary,parts,score:covered?score/total:null,coverage:covered/total};
}
