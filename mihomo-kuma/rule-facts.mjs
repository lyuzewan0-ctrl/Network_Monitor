import {monitorWindow} from './monitor-time.mjs';
import {DatabaseSync} from 'node:sqlite';
import {isIP} from 'node:net';
import {analyzeNode,observationReader,evaluationStart} from './stability-analysis.mjs';
import {versionFilter} from './observation-policy.mjs';
import {activeRules} from './manual-exclusions.mjs';
import {measurements,normalizeQuality} from './rule-quality.mjs';

const hour=3600000;
function connections(store,pool,rows,now,windows){
  const clocks=new Map(windows.map(h=>[h,monitorWindow(store,now,h*hour)]));
  const max=clocks.get(Math.max(...windows)).wallMs,db=store.db,ordinary=pool==='ordinary';
  const events=db.prepare('SELECT * FROM events WHERE at>? AND at<=?').all(now-max,now);
  const read=ordinary?observationReader(db):null;
  const chain=!ordinary&&db.prepare(`SELECT r.*,v.config_version FROM records r
    CROSS JOIN record_versions v ON v.id=r.id CROSS JOIN chain_observations c ON c.id=r.id
    WHERE r.node_key=? AND r.detected_at>? AND r.detected_at<=? AND c.purpose='sample'
    AND c.batch_id IN (SELECT value FROM json_each(?)) AND v.config_version IN (SELECT value FROM json_each(?))
    ORDER BY r.detected_at,r.id`);
  const producer=store.meta('producer'),exclusions=activeRules(store);
  const data=new Map(windows.map(h=>[h,[]]));
  for(const row of rows){
    const start=ordinary?evaluationStart(row,now,max):Math.max(now-max,row.observationSince??now);
    const version=versionFilter(row);
    const samples=ordinary?read(row.key,start,now,version):
      chain.all(row.key,start,now,JSON.stringify(row.observationBatches??[row.batchId]),version);
    for(const h of windows){
      const clock=clocks.get(h),since=Math.max(start,clock.start);
      const n=analyzeNode({...row,active:true},samples.filter(x=>x.detected_at>since),events.filter(x=>x.at>since),
        {now,duration:h*hour,producer,exclusions,clock});
      const {riskScore,coverage,p95,currentFailureStreak,currentState,failureRate,consecutiveIntensity,availability,
        avgLatency,latencySD,failureMinutes,onlineMinutes}=n;
      data.get(h).push({riskScore,coverage,p95,currentFailureStreak,currentState,failureRate,consecutiveIntensity,
        availability,avgLatency,latencySD,failureMinutes,onlineMinutes,samples:n.samples,qualified:Number(n.rankingEligible)});
    }
  }
  return data;
}
function partners(rows,list){
  for(const axis of ['front','back']){
    const groups=new Map();
    rows.forEach((r,i)=>{
      const key=r[axis+'Key'],risk=list[i].riskScore??(Object.hasOwn(list[i],'riskScore')?null:r.baseRisk??r.riskScore);
      if(!key)return;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({i,risk});
    });
    for(const group of groups.values()){
      const valid=group.map(n=>n.risk).filter(Number.isFinite),sum=valid.reduce((a,b)=>a+b,0);
      for(const {i,risk} of group){
        const count=valid.length-Number(Number.isFinite(risk));
        list[i][axis+'Risk']=count?(sum-(risk??0))/count:null;
      }
    }
  }
}
// Only user-requested connection windows require additional evidence. One
// indexed read per identity covers all distinct windows, even with many rules.
export function ruleFacts(store,pool,rows,now,rules,opts={}){
  const relevant=rules.rules.filter(r=>(!rules.jobs.includes(r)||opts.jobs?.includes(r.id))&&['all',pool].includes(r.scope)&&(opts.preview||r.run.mode==='auto'));
  const hours=kind=>[...new Set(relevant.filter(r=>r[kind]&&r.run.hours).map(r=>r.run.hours))];
  const windows=hours('connection').filter(h=>!rows.every(r=>r.coverage?.expected===h*60));
  const conn=windows.length&&!opts.entry?connections(store,pool,rows,now,windows):new Map();
  const config=rules.plan[pool],maps=new Map(),cache=new Map();
  const state=opts.state??(relevant.length?store.meta(pool==='ordinary'?'rotation':'chain')?.quality:null);
  normalizeQuality(state);
  let sources,reputation,shared;
  if(relevant.length||rules.plan.scores?.length){
    if(pool==='ordinary')sources=store.meta('sources')?.nodes;
    try{
      if(pool==='chain'&&store.exclusionFile)shared=new DatabaseSync(store.exclusionFile,{readOnly:true,timeout:800});
      reputation=shared?JSON.parse(shared.prepare("SELECT value FROM meta WHERE key='ipReputation'").get()?.value??'null'):store.meta('ipReputation');
    }finally{shared?.close();}
  }
  const base=rows.map(r=>{
    const since=r.enteredAt??r.observationSince,until=r.observeUntil??r.observationDueAt;
    const exitIP=r.lookup?.verified?r.lookup.ip:r.exitIP;
    const source=sources?.[r.key];
    const record=exitIP&&reputation?.enabled&&reputation.entries?.[exitIP];
    const proof=record&&record.at<=now&&record.expires>now&&!record.error?record:null;
    const bit=value=>typeof value==='boolean'?Number(value):null;
    return {protocol:source?.present&&source.configVersion===r.configVersion?source.type:r.protocol,
      operator:proof?.organization,asn:proof?.asn,fraudScore:proof?.score,residential:bit(proof?.residential),broadcast:bit(proof?.broadcast),
      exitIP,ipVersion:exitIP?isIP(exitIP)||null:null,city:r.lookup?.verified?r.lookup.city:r.city,
      fixed:r.pinned==null?null:Number(r.pinned),qualified:r.rankingEligible==null?null:Number(r.rankingEligible),
      observing:until==null?null:Number(until>now),residenceHours:since==null?null:Math.max(0,now-since)/hour,
      cooldownHours:Math.max(0,((state?.cooldown?.[r.key]??0)-now)/hour)};
  });
  let error;
  for(const h of new Set([0,...relevant.map(r=>r.run.hours)])){
    const duration=h||config.window*24;
    const needsSpeed=h?hours('speed').includes(h):rules.usesSpeed&&(relevant.some(r=>r.speed&&!r.run.hours)||rules.plan.scores?.length);
    if(needsSpeed&&!cache.has(duration))cache.set(duration,duration===config.window*24&&opts.data?opts.data:
      measurements(store,pool,rows,{...config,window:duration/24},now,rules.quality[pool],true));
    const data=cache.get(duration);
    error??=data?.error;
    const list=rows.map((r,i)=>({...base[i],...conn.get(h)?.[i],...data?.stats.get(r.key)}));
    if(pool==='chain')partners(rows,list);
    maps.set(h,list);
  }
  const decisions=rules.batch(pool,rows,{...opts,now,facts:(i,h)=>maps.get(h)?.[i]??base[i]});
  return {decisions,error};
}
