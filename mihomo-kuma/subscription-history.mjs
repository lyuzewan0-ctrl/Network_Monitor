import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {downloads} from './quality-data.mjs';
import {currentRules} from './rule-store.mjs';
import {readPolicy,excludedAt} from './manual-exclusions.mjs';
import {analyzeNode,RANKING_POLICY} from './stability-analysis.mjs';
import {DAY,stats} from './quality-model.mjs';

// Use complete local days. The extra retained day covers today's partial day.
function midnights(now){
 const today=new Date(now);
 today.setHours(0,0,0,0);
 return Array.from({length:15},(_,i)=>{
  const d=new Date(today);
  return d.setDate(d.getDate()+i-14);
 });
}

// Never instantiate the scheduling QualityStore here. Its startup performs recovery writes.
function speedReader(store){
 const file=store.db.location();
 if(!file)return null;
 let quality;
 try{
  quality=new DatabaseSync(path.join(path.dirname(file),'quality.sqlite'),{readOnly:true,timeout:2000});
  quality.exec('BEGIN');
  const score=currentRules(store).quality.ordinary,rules=readPolicy(store).items;
  // Freeze peer evidence at the end of each complete day, even across midnight.
  const snapshots=new Map();
  return {close:()=>quality.close(),read(key,sourceId,version,until){
   if(!snapshots.has(until))snapshots.set(until,downloads(quality,until-30*DAY+1,until));
   // Today's compatible version list can contain changes made after this day.
   // Only use the configuration proven by that day's own observations.
   const data=snapshots.get(until),n={sourceId,configVersion:version};
   const rows=data.forNode('ordinary:'+key,n).filter(r=>!excludedAt(rules,{key,sourceId},r.at));
   return Object.fromEntries([1,7,30].map(days=>{
    const {avg,cv,count,tests,successRate,effectiveAvg,successAvg,p20,downsideCV,downloadScore,lastTestAt,
     zeroFailures,validFailures,invalid,inherited}=stats(rows.filter(r=>r.at>until-days*DAY),data.config,score);
    return [days,{avg,cv,count,...(data.full?{tests,successRate,effectiveAvg,successAvg,p20,downsideCV,
     downloadScore,lastTestAt,zeroFailures,validFailures,invalid,inherited}:{})}];
   }));
  }};
 }catch{quality?.close();return null;}
}

export function subscriptionHistory(store,{now=Date.now(),check}={}){
 const dates=midnights(now),start=dates[0],end=dates.at(-1);
 const {db}=store;
 db.exec('BEGIN');
 const speeds=speedReader(store);
 try{
  const exclusions=readPolicy(store).items.filter(r=>!r.revokedAt&&r.startAt<end&&(r.endAt??end)>start);
  const sources=new Map();
  const events=db.prepare('SELECT id,at,node_key,kind FROM events WHERE at>=? AND at<? ORDER BY at,id').all(start,end);
  const globalEvents=events.filter(e=>!e.node_key);
  const byKey=Map.groupBy(events.filter(e=>e.node_key),e=>e.node_key);
  // Read one node at a time. Boundary records (including collection errors)
  // are needed for the same consecutive-failure penalty as the live report.
  const query=db.prepare(`SELECT v.source_id AS source, v.config_version AS version,
    r.id,r.detected_at,r.kind,r.raw_code,r.latency,r.admitted,r.provenance,r.exclusion
    FROM records r CROSS JOIN record_versions v ON v.id=r.id
    WHERE r.node_key=? AND r.detected_at>=? AND r.detected_at<?
    ORDER BY r.detected_at,r.id`);
  for(const node of db.prepare('SELECT key,first_seen FROM nodes').all()){
   check?.();
   const rows=query.all(node.key,start,end);
   if(!rows.length)continue;
   const local=byKey.get(node.key)??[],boundary=[...globalEvents,...local];
   const exits=local.filter(e=>e.kind==='paused').map(e=>e.at);
   const departures=exits.map(at=>dates.findIndex(d=>d>at)-1);
   for(const [source,entries] of Map.groupBy(rows,r=>r.source)){
    const rates=Array(14).fill(null),metrics=Array(14).fill(null);
    for(const [version,samples] of Map.groupBy(entries,r=>r.version)){
     let offset=0;
     for(let day=0;day<14;day++){
      const from=dates[day],to=dates[day+1],duration=to-from,first=offset;
      while(offset<samples.length&&samples[offset].detected_at<to)offset++;
      if(offset-first<RANKING_POLICY.minWindowCoverageRatio*duration/60000)continue;
      const score=analyzeNode({...node,sourceId:source},samples.slice(first,offset),boundary,
       {now:to-1,duration,exclusions});
      if(!score.rankingEligible||exits.some(at=>at>score.firstDetection&&at<=to-1))continue;
      const {failureRate,riskScore,p95,timeoutRate,longestFailure}=score;
      rates[day]=failureRate;
      metrics[day]={asOf:to-1,rankingEligible:true,coverage:score.coverage.ratio,samples:score.samples,riskScore,p95,timeoutRate,longestFailure,speeds:speeds?.read(node.key,source,version,to-1)};
     }
    }
    if(!sources.has(source))sources.set(source,[]);
    // Stable per-node rows within this response, no names, addresses or keys.
    sources.get(source).push({rates,metrics,departures,newNode:node.first_seen>=start&&node.first_seen<end});
   }
  }
  return {dates:dates.slice(0,-1),end,sources:Object.fromEntries(sources),speedAvailable:!!speeds,metricsVersion:4};
 }finally{speeds?.close();db.exec('COMMIT');}
}
