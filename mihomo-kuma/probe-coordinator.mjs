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
  const pressure=failed||cpu>.9||free<512*1024**2||freeRatio<.06||kernelMs>6000||abnormal>=.35;
  const busy=pressure||cpu>.75||freeRatio<.12||kernelMs>3000||abnormal>=.20;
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
      CREATE TABLE IF NOT EXISTS jobs(entry TEXT PRIMARY KEY,owner TEXT,weight INTEGER,until INTEGER);
      CREATE TABLE IF NOT EXISTS waiting(ticket INTEGER PRIMARY KEY,entry TEXT,owner TEXT UNIQUE,weight INTEGER,until INTEGER);`);
    this.enqueue=this.db.prepare('INSERT INTO waiting(entry,owner,weight,until) VALUES(?,?,?,?)');
    this.refresh=this.db.prepare('UPDATE waiting SET until=? WHERE owner=?');
    this.remove=this.db.prepare('DELETE FROM waiting WHERE owner=?');
    // Reserve space for older eligible tickets, including weighted speed tests.
    // A busy front never blocks independent paths. The single write statement
    // observes the latest grants, even across different collector processes.
    this.take=this.db.prepare(`WITH eligible AS (
        SELECT entry,min(ticket) AS ticket FROM waiting WHERE until>?
          AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.entry=waiting.entry) GROUP BY entry
      ), ranked AS (
        SELECT w.*,sum(weight) OVER (ORDER BY w.ticket) AS needed
          FROM waiting w JOIN eligible e ON w.ticket=e.ticket
      )
      INSERT OR IGNORE INTO jobs
      SELECT entry,owner,weight,? FROM ranked WHERE owner=? AND
        needed+(SELECT coalesce(sum(weight),0) FROM jobs)
        <=(SELECT coalesce(min(slots),24) FROM loads WHERE until>?)`);
    this.release=this.db.prepare('DELETE FROM jobs WHERE entry=? AND owner=?');
    this.expire=this.db.prepare('DELETE FROM jobs WHERE until<=?');
    this.expireWaiting=this.db.prepare('DELETE FROM waiting WHERE until<=?');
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
    signal?.throwIfAborted();
    this.expireWaiting.run(start);
    let refreshed=start;
    this.enqueue.run(key,owner,weight,start+10000);
    try{
      for(;;){
        signal?.throwIfAborted();
        const now=Date.now();
        if(now-refreshed>=3000){
          if(!this.refresh.run(now+10000,owner).changes)this.enqueue.run(key,owner,weight,now+10000);
          refreshed=now;
        }
        this.expire.run(now);
        if(this.take.run(now,now+60000,owner,now).changes){
          const pulse=setInterval(()=>this.db.prepare('UPDATE jobs SET until=? WHERE entry=? AND owner=?')
            .run(Date.now()+60000,key,owner),20000);
          pulse.unref();
          return ()=>{clearInterval(pulse);this.release.run(key,owner);};
        }
        if(now-start>=65000)throw Object.assign(Error('SCHEDULER_BUSY'),{safeCode:'SCHEDULER_BUSY'});
        await wait(50+Math.floor(Math.random()*50),undefined,{signal});
      }
    }finally{this.remove.run(owner);}
  }
  async run(key,job){
    const release=await this.acquire(key);
    try{return await job();}finally{release();}
  }
  close(){this.db.close();}
}
