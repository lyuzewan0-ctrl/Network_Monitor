import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';

function cpuTimes(){
  return os.cpus().reduce(([idle,total],{times})=>[idle+times.idle,
    total+Object.values(times).reduce((sum,n)=>sum+n,0)],[0,0]);
}

// Latency of inventory/core readiness is measured outside any node probe.
// Do not speed up after widespread timeouts, controller errors or local pressure.
export function resourcePlan({cpu,free,freeRatio,kernelMs,errors,total,timeouts,failed}){
  const abnormal=total>0?(errors+timeouts)/total:0;
  const pressure=failed||cpu>.9||free<512*1024**2||freeRatio<.06||kernelMs>4000||abnormal>=.35;
  const busy=pressure||cpu>.75||freeRatio<.12||kernelMs>1500||abnormal>=.15;
  return {cpu,freeRatio,kernelMs,abnormal,slots:pressure?6:busy?12:24,restMs:pressure?5000:busy?1500:0};
}

// One local WAL shared by the independent PM2 processes. One row per
// physical entry; the owner token and expiry handle process termination.
export class ProbeCoordinator{
  constructor(pool,file=new URL('./runtime/probe-schedule.sqlite',import.meta.url)){
    this.pool=pool;
    this.cpu=cpuTimes();
    this.db=new DatabaseSync(file,{timeout:2500});
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS loads(pool TEXT PRIMARY KEY,slots INTEGER,until INTEGER);
      CREATE TABLE IF NOT EXISTS jobs(entry TEXT PRIMARY KEY,owner TEXT,weight INTEGER,until INTEGER);`);
    this.take=this.db.prepare(`INSERT OR IGNORE INTO jobs
      SELECT ?,?,?,? WHERE (SELECT coalesce(sum(weight),0) FROM jobs)+?
        <=(SELECT coalesce(min(slots),24) FROM loads WHERE until>?)`);
    this.release=this.db.prepare('DELETE FROM jobs WHERE entry=? AND owner=?');
    this.expire=this.db.prepare('DELETE FROM jobs WHERE until<=?');
  }
  plan(plan,last,kernelMs){
    const [idle,total]=cpuTimes(),[i,t]=this.cpu;this.cpu=[idle,total];
    const free=os.freemem();
    const load=resourcePlan({cpu:total>t?1-(idle-i)/(total-t):0,free,freeRatio:free/os.totalmem(),
      kernelMs,errors:last?.collectionErrors??last?.errors??0,total:last?.targets??last?.total??0,
      timeouts:last?.timeouts??0,failed:!!last?.error});
    this.db.prepare('INSERT OR REPLACE INTO loads VALUES(?,?,?)').run(this.pool,load.slots,Date.now()+120000);
    plan.load=load;
    if(plan.adaptive&&load.restMs)plan.limit=Math.min(plan.limit,load.slots/2);
  }
  async acquire(key,signal,weight=1){
    const owner=randomUUID(),start=Date.now();
    for(;;){
      signal?.throwIfAborted();
      const now=Date.now();
      this.expire.run(now);
      if(this.take.run(key,owner,weight,now+60000,weight,now).changes){
        const pulse=setInterval(()=>this.db.prepare('UPDATE jobs SET until=? WHERE entry=? AND owner=?')
          .run(Date.now()+60000,key,owner),20000);
        pulse.unref();
        return ()=>{clearInterval(pulse);this.release.run(key,owner);};
      }
      if(now-start>=35000)throw Error('SCHEDULER_BUSY');
      await wait(60+Math.floor(Math.random()*90),undefined,{signal});
    }
  }
  async run(key,job){
    const release=await this.acquire(key);
    try{return await job();}finally{release();}
  }
  close(){this.db.close();}
}
