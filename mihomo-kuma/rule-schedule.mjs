import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {existsSync} from 'node:fs';
const hour=3600000;
export function nextTick(run,after){
  if(run.trigger==='interval')return after+run.every*hour;
  if(!['daily','weekly'].includes(run.trigger))return null;
  const d=new Date(after),weekly=run.trigger==='weekly';
  if(weekly)d.setDate(d.getDate()+(run.weekday-d.getDay()+7)%7);
  const [h,m]=run.time.split(':').map(Number);
  d.setHours(h,m,0,0);
  if(+d<=after)d.setDate(d.getDate()+(weekly?7:1));
  return +d;
}
function lastEvent(store,pool,kind,now){
  let db;
  try{
    if(kind==='manual'){
      if(store.exclusionFile)db=new DatabaseSync(store.exclusionFile,{readOnly:true,timeout:800});
      return JSON.parse((db??store.db).prepare("SELECT value FROM meta WHERE key='ruleRequests'").get()?.value??'{}')[pool];
    }
    const file=store.db.location(),q=file&&path.join(path.dirname(file),'quality.sqlite');
    if(!store.qualityDb&&(!q||!existsSync(q)))return;
    const source=store.qualityDb??(db=new DatabaseSync(q,{readOnly:true,timeout:800}));
    return source.prepare(`SELECT s.at FROM samples s LEFT JOIN runs r ON r.id=s.run
      WHERE s.target GLOB ? AND s.at<=? AND (s.run IS NULL OR r.status!='running') ORDER BY s.at DESC LIMIT 1`).get(pool+':*',now)?.at;
  }catch{return null;}finally{db?.close();}
}
// Evaluated at existing collection boundaries only. A missed interval yields
// at most one evaluation. The clock advances even if there is no replacement.
export function pendingJobs(store,pool,rules,state={},now){
  const pending=[],events=new Map();
  for(const r of rules.jobs){
    if(!['all',pool].includes(r.scope))continue;
    const {trigger,mode}=r.run,key=rules.plan.id+':'+r.id;
    const tick=state.ticks?.[key],at=tick?.at;
    const reset=!tick||at>now||tick.mode!==mode;
    const next=nextTick(r.run,reset?now:at);
    let event;
    if(trigger==='speed'||trigger==='manual'){
      if(!events.has(trigger))events.set(trigger,lastEvent(store,pool,trigger,now));
      event=events.get(trigger);
    }
    let ready=trigger==='manual'?event?.id===r.id&&event.revision===rules.revision&&event.at<=now&&now-event.at<hour&&event.at>(tick?.request??0):
      trigger==='speed'?!reset&&event!=null&&event>(tick.speed??at):
      trigger==='monitor'?reset||now-at>=Math.max(1000,tick.pause??0):!reset&&now>=next;
    if(reset||ready)pending.push({key,id:r.id,mode,ready,trigger,action:r.action,
      stamp:{at:now,mode,evaluated:ready?now:tick?.evaluated,speed:trigger==='speed'?event:null,request:trigger==='manual'&&ready?event.at:tick?.request,next:nextTick(r.run,now)}});
  }
  return pending;
}
export function tickJobs(state,pending,review){
  if(!pending?.length)return;
  const ticks=state.ticks??={};
  for(const job of pending){
    const noExchange=job.action==='rotate'&&!review?.selected?.length;
    ticks[job.key]={...job.stamp,pause:noExchange?60000:0};
  }
  const entries=Object.entries(ticks);
  if(entries.length>576)state.ticks=Object.fromEntries(entries.sort((a,b)=>b[1].at-a[1].at).slice(0,576));
}
export function jobRun(pending){
  const ready=pending.filter(p=>p.ready);
  if(!ready.length)return;
  const auto=ready.some(p=>p.mode==='auto');
  return {ids:ready.filter(p=>!auto||p.mode==='auto').map(p=>p.id),preview:!auto};
}
