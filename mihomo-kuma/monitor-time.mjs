// Pauses belong to the collector, never to individual probes. All persisted
// timestamps remain UTC epoch milliseconds. Queries need no schema migration.
const day=86400000;
export const historyLimit=duration=>duration<=6*3600000?3*day:duration<=day?14*day:Math.max(duration,45*day);

export function elapsed(pauses,from,to){
  let ms=to-from;
  for(const [a,b] of pauses){
    if(a>=to)break;
    ms-=Math.max(0,Math.min(to,b)-Math.max(from,a));
  }
  return Math.max(0,ms);
}

export function monitorWindow(store,end,duration){
  const floor=end-historyLimit(duration);
  const pauses=(store.meta('monitorPauses')??[]).filter(([a,b])=>a<end&&b>floor).map(([a,b])=>[a,Math.min(end,b)]);
  let start=end-duration;
  for(let i=pauses.length-1;i>=0;i--){
    const [a,b]=pauses[i];
    if(b<=start)break;
    start=Math.max(floor,start-(Math.min(end,b)-a));
  }
  const activeMs=elapsed(pauses,start,end);
  return {start,end,pauses,activeMs,wallMs:end-start,limited:activeMs<duration};
}

// Advance only outstanding regular schedules. A due cycle stays due. Cooldowns,
// publication, verification, bandwidth budgets and calendar rules use wall time.
export function recordPause(store,from,to){
  if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from)return;
  store.transaction(()=>{
    const pauses=(store.meta('monitorPauses')??[]).filter(([,b])=>b>to-45*day);
    const last=pauses.at(-1),start=Math.max(from,last?.[1]??from);
    if(start>=to)return;
    if(last&&start===last[1])last[1]=to;
    else pauses.push([start,to]);
    store.meta('monitorPauses',pauses);
    store.event('monitor_resume',to);
    const rotation=store.meta('rotation');
    if(rotation?.nextDue>start){
      rotation.nextDue+=to-start;
      store.meta('rotation',rotation);
    }
    const chain=store.meta('chain');
    if(chain?.focus){
      const {next,exploreAt}=chain.focus;
      for(const [key,due] of Object.entries(next??{}))if(due>start)next[key]+=to-start;
      if(exploreAt!=null&&exploreAt<to)chain.focus.exploreAt+=to-Math.max(start,exploreAt);
      const exploration=chain.exploration;
      if(exploration?.lastSwap!=null&&exploration.lastSwap<to)
        exploration.pausedMs=(exploration.pausedMs??0)+to-Math.max(start,exploration.lastSwap);
      delete chain.focus.early;
      store.meta('chain',chain);
    }
  });
}

export function observationDue(clock,entered,due){
  if(entered==null||due==null)return due;
  for(const [a,b] of clock.pauses){
    if(a>=due)break;
    due+=Math.max(0,Math.min(b,clock.end)-Math.max(a,entered));
  }
  return due;
}
