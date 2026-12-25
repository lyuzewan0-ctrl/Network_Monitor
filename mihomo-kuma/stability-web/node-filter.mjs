import {msg,locale} from './i18n.mjs';
// Browser and server use the same display units. A missing measurement stays
// unknown, even for a negated condition. Only missing download data is optional.
import {wireValues} from './legacy-filter.mjs';
const captions = {
  "speedState": {
    "none": msg('node_filter.noValidData'),
    "failed": msg('node_filter.allTestsFailed'),
    "few": msg('node_filter.tooFewSamples'),
    "success": msg('node_filter.hasSuccessfulTests'),
    "failure": msg('node_filter.includesFailedTests'),
    "invalid": msg('node_filter.includesInvalidChecks'),
    "inherited": msg('node_filter.includesCompatibleHistory')
  },
  "online": {
    "up": msg('node_filter.online'),
    "down": msg('node_filter.offline')
  },
  "ranked": {
    "ranked": msg('node_filter.ranked'),
    "observing": msg('node_filter.underObservation')
  },
  "verified": {
    "verified": msg('node_filter.verified'),
    "unverified": msg('node_filter.unverified')
  },
  "residential": {
    "yes": msg('node_filter.yes'),
    "no": msg('node_filter.no')
  }
};
export function categoryCode(key, value) {
 const values=Object.hasOwn(wireValues,key)&&wireValues[key];
 return values ? Object.keys(values).find(k=>values[k]===value)??value : value;
}
export function categoryName(key,value) {
 const id=categoryCode(key,value);
 return Object.hasOwn(captions,key)&&Object.hasOwn(captions[key],id)?captions[key][id]:value;
}
const number=(label,unit='',direction='max',options={})=>({label,unit,direction,...options});
const speed=(label,unit='Mbps',direction='min')=>number(label,unit,direction,{speed:true});
const category=(label,values,options={})=>({label,category:true,values,...options});
const count={integer:true};
export const metrics={
 failureRate:number(msg('node_filter.failureRate'),'%','max',{max:100}),
 p95:number(msg('node_filter.p95LatencyOnSuccess'),'ms'),
 downloadScore:speed(msg('node_filter.downloadQualityScore'),msg('node_filter.pts')),
 riskScore:number(msg('node_filter.riskScore'),msg('node_filter.pts')),
 timeoutRate:number(msg('node_filter.timeoutRate'),'%','max',{max:100}),
 longestFailure:number(msg('node_filter.longestFailureStreak'),msg('node_filter.checks'),'max',count),
 samples:number(msg('node_filter.validChecks'),msg('node_filter.checks'),'min',count),
 coverage:number(msg('node_filter.observationCoverage'),'%','min',{max:100}),
 avg:speed(msg('node_filter.averageDownloadSpeed')),effectiveAvg:speed(msg('node_filter.effectiveAverage')),successAvg:speed(msg('node_filter.averageOnSuccess')),
 p20:speed(msg('node_filter.p20DownloadSpeed')),downsideCV:speed(msg('node_filter.downsideDeviationCv'),'%','max'),cv:speed(msg('node_filter.downloadSpeedCv'),'%','max'),
 successRate:{...speed(msg('node_filter.speedTestSuccessRate'),'%'),max:100},tests:{...speed(msg('node_filter.validSpeedTests'),msg('node_filter.checks')),...count},
 age:speed(msg('node_filter.timeSinceLastValidSpeedTest'),msg('node_filter.h'),'max'),
 speedState:category(msg('node_filter.speedTestStatus'),['none','failed','few','success','failure','invalid','inherited'],{speed:true}),
 region:category(msg('node_filter.region')),source:category(msg('node_filter.source')),protocol:category(msg('node_filter.protocol')),tags:category(msg('node_filter.tags')),
 online:category(msg('node_filter.connectionStatus'),['up','down']),ranked:category(msg('node_filter.rankingEligibility'),['ranked','observing']),
 verified:category(msg('node_filter.exitVerification'),['verified','unverified']),residential:category(msg('node_filter.residentialIp'),['yes','no'],{ip:true}),
 ipRisk:number(msg('node_filter.ipRiskScore'),msg('node_filter.pts'),'max',{ip:true})
};
export const emptyFilter=()=>({days:7,conditions:[],keepMissing:false});
export const needsDownloads=f=>!!f?.conditions.some(c=>metrics[c.key].speed);
export const speedDays=[1,7,30,90,365];
const record=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const fields=(x,list)=>record(x)&&Object.keys(x).every(k=>list.includes(k));
export function validateFilter(f){
 const bad=()=>{throw Error('EXPORT_INVALID_SETTINGS');};
 if(!fields(f,['days','conditions','keepMissing'])||!speedDays.includes(f.days)||typeof f.keepMissing!=='boolean'||
    !Array.isArray(f.conditions)||f.conditions.length>40)bad();
 for(const c of f.conditions){
  if(!record(c)||typeof c.key!=='string'||!Object.hasOwn(metrics,c.key)||c.exclude!==undefined&&typeof c.exclude!=='boolean')bad();
  const m=metrics[c.key];
  if(m.category){
   if(!fields(c,['key','values','exclude'])||!Array.isArray(c.values)||!c.values.length||c.values.length>200||
    c.values.some(v=>typeof v!=='string'||!v.trim()||v.length>256||m.values&&!m.values.includes(categoryCode(c.key,v))))bad();
  }else{
   if(!fields(c,['key','min','max','exclude'])||c.min===undefined&&c.max===undefined||c.min>c.max)bad();
   for(const n of [c.min,c.max])if(n!==undefined&&(!Number.isFinite(n)||n<0||m.max!=null&&n>m.max||m.integer&&!Number.isSafeInteger(n)))bad();
  }
 }
 return f;
}
const list=v=>(Array.isArray(v)?v:[v]).filter(s=>typeof s==='string'&&s.trim());
const flag=(v,yes,no)=>v==null?null:v?yes:no;
export function facts(n,q=n.download,now=Date.now()){
 const success=q?.count>0,valid=q?.tests>0;
 const state=n.currentState;
 const values={region:n.effectiveRegion??(n.exit?.current?n.exit.region:n.region),source:n.sourceName??n.source,protocol:n.protocol,
  tags:n.ruleTags??[],online:flag(n.online??(state==null?null:state==='success'),'up','down'),
  verified:flag(n.lookup?.verified??n.verified??(n.backKey?!!n.exit?.current:null),'verified','unverified'),
  residential:flag(n.residential,'yes','no'),ranked:flag(n.rankingEligible,'ranked','observing'),ipRisk:n.ipRisk,
  samples:n.samples,coverage:n.coverage?.ratio??n.coverage,riskScore:n.riskScore,p95:n.p95,
  failureRate:n.failureRate,timeoutRate:n.timeoutRate,longestFailure:n.longestFailure,
  speedState:[!valid&&'none',valid&&!success&&'failed',success&&'success',
   success&&(q.zeroFailures===false?q.count:q.tests)<2&&'few',q?.validFailures&&'failure',
   q?.invalid&&'invalid',q?.inherited&&'inherited'].filter(Boolean)};
 if(valid){
  for(const key of ['avg','effectiveAvg','successAvg','p20','cv','downsideCV','successRate','tests','downloadScore'])values[key]=q[key];
  const at=q.lastTestAt??q.lastAt;
  if(Number.isFinite(at)&&at<=now)values.age=(now-at)/3600000;
 }
 for(const key of ['coverage','failureRate','timeoutRate','successRate','cv','downsideCV'])
  if(Number.isFinite(values[key]))values[key]=Number((values[key]*100).toPrecision(14));
 return values;
}
export function evaluate(f,v){
 let missing=false,failed=false;
 for(const c of f.conditions){
  const m=metrics[c.key],value=v[c.key];
  const items=m.category?list(value):null;
  if(m.category?!items.length&&!(c.key==='tags'&&Array.isArray(value)):!Number.isFinite(value)){
   if(m.speed&&f.keepMissing&&!v.tests)continue;
   missing=true;continue;
  }
  const hit=m.category?items.some(s=>c.values.some(t=>categoryCode(c.key,s).trim().toLowerCase()===categoryCode(c.key,t).trim().toLowerCase())):
    (c.min===undefined||value>=c.min)&&(c.max===undefined||value<=c.max);
  if(hit===!!c.exclude)failed=true;
 }
 return missing?null:!failed;
}
export function label(c){
 const m=metrics[c.key];
 const v=m.category?c.values.map(v=>categoryName(c.key,v)).join(', '):[c.min!=null?'≥ '+c.min:'',c.max!=null?'≤ '+c.max:''].filter(Boolean).join(' ')+m.unit;
 return (c.exclude?msg('node_filter.exclude'):'')+m.label+' '+v;
}
export function legacyFilter(values,days=7){
 const conditions=[];
 for(let [key,value] of Object.entries(values??{})){
  if(key==='count')key='tests';
  if(!Object.hasOwn(metrics,key)||!Number.isFinite(value))continue;
  conditions.push({key,[metrics[key].direction]:value});
 }
 return validateFilter({...emptyFilter(),days,conditions});
}
export const presets={
 [msg('node_filter.everydayReliability')]:[{key:'failureRate',max:1},{key:'longestFailure',max:2}],
 [msg('node_filter.fastDownloads')]:[{key:'effectiveAvg',min:30},{key:'successRate',min:90},{key:'tests',min:2}],
 [msg('node_filter.lowLatency')]:[{key:'p95',max:200}]
};
