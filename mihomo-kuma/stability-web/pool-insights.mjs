import {msg,locale,number} from './i18n.mjs';
import {facts,evaluate,metrics} from './node-filter.mjs';
import {excellentNode,exitReputation} from './presentation.mjs';

export const periods=[['6h',msg('presentation.6Hours')],['24h',msg('presentation.24Hours')],['1week',msg('presentation.1Week')]];
export const quickOptions=[
  ['',msg('pool.quick')],['excellent',msg('rules.excellentNodes')],['poor',msg('pool.poor')],
  ['offline',msg('pool.offlineNow')],['high',msg('pool.high')],['slow',msg('pool.slow')],
  ['limited',msg('pool.limited')],['history',msg('pool.onlyHistory')],['none',msg('pool.emptyData')]
];
export const sortOptions=[
  ['',msg('pool.defaultSort')],['name',msg('workspace.nodeName')],['availability',msg('pool.uptime')],
  ['p95',metrics.p95.label],['avg',metrics.avg.label],['riskScore',metrics.riskScore.label],
  ['currentFailureStreak',msg('presentation.currentFailureStreak')],['longestFailure',metrics.longestFailure.label],
  ['coverage',metrics.coverage.label],['samples',metrics.samples.label],['downloadScore',metrics.downloadScore.label],
  ['successRate',metrics.successRate.label],['tests',metrics.tests.label],['lastAt',msg('pool.lastSeen')]
];
const collator=new Intl.Collator(locale,{numeric:true});
export function compareRows(a,b,key,dir){
  const x=a.values[key],y=b.values[key];
  if(x==null||y==null)return x==null?(y==null?0:1):-1;
  return (key==='name'?collator.compare(x,y):x-y)*dir;
}
export function matches(row,quick,filter,excellent){
  const {current,node:n,values:v,speed:q}=row;
  if(filter.conditions.length&&evaluate(filter,v)!==true)return false;
  switch(quick){
    case 'excellent':
    case 'poor': {
      if(!current||!n.rankingEligible||!n.samples)return false;
      const pass=excellentNode(n,excellent,q);
      return quick==='excellent'?pass===true:pass===false&&v.failureRate>10;
    }
    case 'offline':return current&&v.online==='down';
    case 'high':return v.p95>200;
    case 'slow':return v.tests>=2&&Number.isFinite(v.effectiveAvg)&&v.effectiveAvg<30;
    case 'limited':return current&&!n.rankingEligible;
    case 'history':return !current&&!!(n.samples||q?.tests);
    case 'none':return !n.samples&&!q?.tests;
    default:return true;
  }
}

// Keep dashboard identity and version boundaries. A path is never looked up by
// name, entry alone, or the position it occupies in the unsaved draft.
export function scoreIndex({analysis,rotation,chain,reputation}){
  const scores=new Map(),archives=new Map(),queue=new Map(rotation?.queue.map(n=>[n.key,n]));
  const exits=new Map(chain?.exits.map(e=>[e.key,e]));
  const active=new Map(rotation?.active.map(n=>[n.key,n]));
  for(const n of rotation?.queue??[])if(n.historical)archives.set(n.key,n.historical);
  for(const n of chain?.ranking.targets??[...analysis.ranked,...analysis.insufficient,...analysis.unstable]){
    let row;
    if(chain){
      const e=exits.get(n.key);
      const exit=e?.version===n.configVersion?{...e,current:!e.manualExcluded&&e.verified&&chain.now>=e.at&&chain.now-e.at<chain.settings.exitEveryMs}:null;
      row={...n,exit,asOf:chain.now};
    }else{
      const a=active.get(n.key);
      row={...(a?.configVersion===n.configVersion?a:null),...n,role:'active',asOf:analysis.now};
    }
    const result=exitReputation(row,reputation);
    if(result?.score!=null){row.ipRisk=result.score;row.residential=result.record.residential;}
    scores.set(n.key,row);
  }
  return {scores,archives,queue,at:chain?.now??analysis.now,batchId:chain?.batch.id};
}
export function speedIndex(data){
  const active=new Map(),archived=new Map();
  for(const n of data?.nodes??[]){
    const id=n.id+'@'+n.configVersion;
    if(!n.archived)active.set(id,n);
    else if(!archived.has(id)||archived.get(id).policy<n.policy)archived.set(id,n);
  }
  return {active,archived,now:data?.now};
}
export function insight({scope,id,key,front,current,live,past,speeds}){
  const candidate=current?live?.scores.get(key):past?.get(id);
  const chain=scope==='chain';
  const score=!chain&&front?.configVersion&&candidate?.configVersion!==front.configVersion?null:candidate;
  const n={name:front?.name,sourceName:front?.sourceName,region:chain?undefined:front?.region,
    protocol:chain?undefined:front?.protocol,...score};
  const identity=scope+':'+(score?.key??key)+'@'+(score?.configVersion??front?.configVersion);
  const q=current?speeds?.active.get(identity):speeds?.archived.get(identity)??speeds?.active.get(identity);
  const v=facts(n,q,speeds?.now);
  // Missing checks, collection errors and a stopped service are not outages.
  if(!current||!['timeout','connection_failure','http_status','success'].includes(n.currentState)){
    v.online=null;n.currentFailureStreak=null;n.currentState=null;
  }
  if(!score||!current){v.ranked=null;v.verified=null;}
  v.name=front?.name;v.currentFailureStreak=n.currentFailureStreak;
  v.availability=Number.isFinite(v.failureRate)?100-v.failureRate:null;
  v.lastAt=n.lastDetection?.at??n.lastAt;
  const status=!n.samples&&!q?.tests?'none':!current?'history':!n.rankingEligible?'limited':'current';
  return {node:n,values:v,current,speed:q,status,archive:!chain&&live?.archives.get(key)};
}

const fmt=(v,d=1,suffix='')=>Number.isFinite(v)?number(v,d)+suffix:'—';
const date=at=>at?new Date(at).toLocaleString(locale,{hour12:false}):'—';
const statusText={current:msg('pool.current'),history:msg('pool.past'),limited:msg('pool.limited'),none:msg('pool.emptyData')};
const element=(tag,text,cls)=>{
  const n=document.createElement(tag);n.textContent=text;
  if(cls)n.className=cls;
  return n;
};
const availability=v=>v>99.99&&v<100?'>99.99%':fmt(v,2,'%');
export function summaryButton(row,title,open,waiting=false,unavailable=false){
  const {values:v,status}=row;
  const b=element('button','', 'pool-metrics '+status);
  b.type='button';b.onclick=open;
  b.disabled=waiting||unavailable;
  const offline=v.online==='down';
  const state=waiting?msg('pool.pendingData'):unavailable?msg('pool.unavailable'):
    offline?msg('node_filter.offline')+(status==='limited'?' · '+statusText[status]:''):statusText[status];
  b.classList.toggle('is-offline',offline);
  b.append(element('span',state,'pool-state'));
  if(!b.disabled&&status!=='none'){
    b.append(element('span',availability(v.availability),v.failureRate>10?'caution':''),
      element('span',fmt(v.p95,0,' ms'),v.p95>200?'caution':''),
      element('span',fmt(v.avg,1,' Mbps')+(v.speedState.includes('few')?' *':''),
        v.tests>=2&&Number.isFinite(v.effectiveAvg)&&v.effectiveAvg<30?'caution':''));
  }
  b.title=[msg('pool.stats'),title,msg('pool.uptime')+' '+availability(v.availability),
    'P95 '+fmt(v.p95,1,' ms'),metrics.avg.label+' '+fmt(v.avg,2,' Mbps'),
    v.speedState.includes('few')?msg('pool.speedFew'):''].filter(Boolean).join(' · ');
  b.setAttribute('aria-label',state+' · '+b.title);
  return b;
}
export function performanceDetails(root,row,caption,period,days){
  const {node:n,values:v,speed:q,archive:a}=row;
  const section=title=>{
    const dl=element('dl','');
    root.append(element('h3',title),dl);
    return (key,value)=>dl.append(element('dt',key),element('dd',value));
  };
  const field=section(caption+' · '+statusText[row.status]+' · '+period);
  if(n.asOf)field(msg('workspace.windowEnds'),date(n.asOf));
  if(n.rankingEligible===false)field(msg('node_filter.rankingEligibility'),msg('node_filter.underObservation'));
  if(row.current)field(msg('presentation.lastCheckStatus'),v.online==='up'?msg('node_filter.online'):v.online==='down'?msg('node_filter.offline'):msg('pool.unknown'));
  field(msg('pool.uptime'),availability(v.availability));
  field(metrics.p95.label,fmt(v.p95,1,' ms'));
  field(metrics.riskScore.label,fmt(v.riskScore,2));
  if(row.current)field(msg('presentation.currentFailureStreak'),v.currentFailureStreak??'—');
  field(metrics.longestFailure.label,v.longestFailure??'—');
  field(metrics.samples.label,v.samples??'—');
  if(n.manualExcluded)field(msg('presentation.manuallyExcludedSamples'),n.manualExcluded);
  field(metrics.coverage.label,fmt(v.coverage,2,'%'));
  field(msg('pool.coverageSpan'),fmt(n.coverage?.spanRatio*100,1,'%'));
  if(n.coverage?.wallMs>n.coverage?.activeMs){
    const hours=ms=>fmt(ms/3600000,2,' '+msg('node_filter.h'));
    field(msg('pool.clockWindow'),hours(n.coverage.activeMs));
    field(msg('pool.realSpan'),hours(n.coverage.wallMs));
    field(msg('pool.wallCoverage'),fmt(n.coverage.wallRatio*100,1,'%'));
  }
  field(msg('pool.lastSeen'),date(v.lastAt));
  if(n.enteredAt)field(msg('workspace.currentAdmission'),date(n.enteredAt));
  if(n.observationElapsedMs!=null)field(msg('pool.elapsed'),fmt(n.observationElapsedMs/3600000,2,' '+msg('node_filter.h')));
  if(n.observationDueAt||n.observeUntil)field(msg('pool.due'),date(n.observationDueAt??n.observeUntil));
  if(n.scoreScope==='connection_history_across_fingerprints')field(msg('pool.cross'),msg('workspace.currentVersion')+' · '+n.currentVersion.samples);
  const speed=section(msg('quality.downloadSpeed')+' · '+days+msg('app.days'));
  speed(metrics.avg.label,fmt(v.avg,2,' Mbps'));
  if(q?.attempts){
    speed(metrics.speedState.label,!q.tests?msg('quality.invalidChecksOnly'):!q.count?msg('quality.allSpeedTestsFailed'):
      v.speedState.includes('few')?msg('pool.speedFew'):msg('quality.tested'));
    speed(msg('quality.successfulTestsAttempts'),q.count+' / '+q.attempts);
    speed(metrics.successRate.label,fmt(v.successRate,1,'%'));
    speed(metrics.downloadScore.label,fmt(v.downloadScore,2));
    speed(metrics.p20.label,fmt(v.p20,2,' Mbps'));
    speed(msg('pool.testedAt'),date(q.lastTestAt??q.lastAt));
    root.append(element('small',[q.zeroFailures===false?msg('quality.successesOnly'):msg('quality.validFailuresAsZero'),
      q.inherited?msg('pool.cross'):''].filter(Boolean).join(' · ')));
  }
  if(a){
    const old=section(msg('pool.archive')+' · '+date(a.archivedAt));
    old(metrics.samples.label,a.samples);
    old(metrics.riskScore.label,fmt(a.riskScore,2));
    old(metrics.p95.label,fmt(a.p95,1,' ms'));
    old(msg('pool.lastSeen'),date(a.lastDetection?.at));
  }
}
