import {powerEvents} from '../platform/windows/power.mjs';
import {recordPause} from './monitor-time.mjs';
import {readProbeInterface} from './probe-interface.mjs';
import {fail} from './core.mjs';

const gap=45000;
export function transitions(events,from,to){
  const pauses=[];
  let sleeping,shutdown;
  for(const {at,kind} of events.slice().sort((a,b)=>a.at-b.at)){
    if(!(at>=from&&at<=to))continue;
    if(kind==='shutdown')shutdown=at;
    if(kind==='sleep')sleeping=at;
    if(kind==='wake'&&sleeping!=null){
      pauses.push([sleeping,at]);
      sleeping=null;
    }
    if(kind==='boot'){
      // Include the login delay. Don't forgive an unrelated service outage
      // preceding a known shutdown.
      return [...pauses,[shutdown??sleeping??from,to]];
    }
  }
  return pauses;
}

// The heartbeat only triggers a check. A gap alone never grants coverage.
export class MonitorRecovery{
  constructor(store,now=Date.now(),read=powerEvents){
    this.store=store;
    this.read=read;
    this.last=store.meta('producer')?.heartbeat??now;
    this.priority=true;
    this.tick(now);
  }
  tick(now=Date.now()){
    if(now-this.last>gap)this.pending??=this.last;
    this.last=now;
  }
  async sync(now=Date.now()){
    this.tick(now);
    if(this.pending==null)return;
    const from=this.pending;
    this.pending=null;
    this.priority=true;
    const events=await this.read(Math.max(from,now-45*86400000)).catch(()=>[]);
    const periods=transitions(events,from,now);
    for(const [a,b] of periods)recordPause(this.store,a,b);
    if(!periods.length)this.store.event('collection_error',now);
  }
  check(){
    this.tick();
    // Reject the entire in-flight round before any exits or samples commit.
    if(this.pending!=null)throw fail('COLLECTION_INTERRUPTED');
  }
  async route(){
    this.check();
    return readProbeInterface(undefined,undefined,connected=>this.network(connected));
  }
  network(connected,now=Date.now()){
    const from=this.offline;
    if(from!=null&&now-from<=150000)recordPause(this.store,from,now);
    if(!connected)this.priority=true;
    this.offline=connected?null:now;
  }
  // A bounded read of the last production checks is only a scheduling hint.
  // It cannot change membership, qualification or the per-round budget.
  preferred(targets,now=Date.now()){
    if(!this.priority||!targets.length)return new Set();
    const query=this.store.db.prepare(`SELECT kind,latency FROM records
      WHERE node_key=? AND detected_at>? AND detected_at<=? AND admitted=1
      AND provenance='production' AND kind IN ('success','timeout','http_status','connection_failure')
      ORDER BY detected_at DESC,id DESC LIMIT 30`);
    const scores=[];
    for(const {key} of targets){
      const rows=query.all(key,now-7*86400000,now);
      if(rows[0]?.kind!=='success')continue;
      const good=rows.filter(r=>r.kind==='success');
      scores.push({key,rate:good.length/(rows.length+1),ms:good.reduce((n,r)=>n+(r.latency??0),0)/good.length});
    }
    this.priority=false;
    return new Set(scores.sort((a,b)=>b.rate-a.rate||a.ms-b.ms).slice(0,5).map(row=>row.key));
  }
}
