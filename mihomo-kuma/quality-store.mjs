import {DatabaseSync} from 'node:sqlite';
import {check,defaults,validate,signature,DAY,MiB,stats,quality} from './quality-model.mjs';

export const QUALITY_DB=new URL('./runtime/quality.sqlite',import.meta.url);
export const identity=n=>n.id+'@'+n.configVersion;
const decode=r=>r&&({...r,steps:JSON.parse(r.steps),passed:JSON.parse(r.passed)});

export class QualityStore{
  constructor(file=QUALITY_DB){
    const db=this.db=new DatabaseSync(file,{timeout:2000});
    try{
      const version=db.prepare('PRAGMA user_version').get().user_version;
      check(version<=1,'NEWER_SCHEMA');
      if(!version)db.exec(`PRAGMA journal_mode=WAL;
        BEGIN IMMEDIATE;
        CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER,body TEXT);
        CREATE TABLE runs(id INTEGER PRIMARY KEY, task TEXT, name TEXT, signature TEXT,
          started INTEGER, ended INTEGER, status TEXT, input INTEGER DEFAULT 0, steps TEXT DEFAULT '[]', passed TEXT DEFAULT '[]');
        CREATE INDEX task_runs ON runs(task,id);
        CREATE TABLE samples(id INTEGER PRIMARY KEY, run INTEGER, target TEXT, name TEXT, version TEXT,
          at INTEGER, bytes INTEGER, charged INTEGER, elapsed REAL, mbps REAL, reason TEXT, host TEXT);
        CREATE INDEX samples_time ON samples(at);
        CREATE INDEX samples_target ON samples(target,version,at);
        PRAGMA user_version=1; COMMIT;`);
      // Keep settings.body readable by the previous dashboard. The pool has
      // its own row, committed together with the shared settings revision.
      const {pool,...base}=defaults();
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS pool_schedule(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT);`);
      const fresh=db.prepare('INSERT OR IGNORE INTO settings VALUES(1,0,?)').run(JSON.stringify(base));
      const added=db.prepare('INSERT OR IGNORE INTO pool_schedule VALUES(1,?)').run(JSON.stringify(pool));
      if(added.changes&&!fresh.changes){
        const {revision,body}=db.prepare('SELECT revision,body FROM settings').get();
        const prior=JSON.parse(body);
        // Only replace an untouched installation's original 64 MiB default.
        if(revision===0&&prior.dailyMiB===64)prior.dailyMiB=base.dailyMiB;
        validate({...prior,pool});
        db.prepare('UPDATE settings SET body=?,revision=revision+1').run(JSON.stringify(prior));
      }
      db.exec('COMMIT');
      // Single scheduler, started only by the process owning the loopback Web port.
      // Keep reservations charged if a previous process lost power in flight.
      db.exec("UPDATE samples SET reason='INTERRUPTED' WHERE reason='PENDING'");
      db.prepare("UPDATE runs SET status='INTERRUPTED',ended=? WHERE status='running'").run(Date.now());
    }catch(e){db.close();throw e;}
  }
  close(){this.db.close();}
  settings(){
    const {revision,body,pool}=this.db.prepare(
      'SELECT revision,s.body,p.body AS pool FROM settings s JOIN pool_schedule p USING(id)').get();
    return {revision,config:validate({...JSON.parse(body),pool:JSON.parse(pool)})};
  }
  save(config,revision){
    check(Number.isSafeInteger(revision));
    const {pool,...base}=validate(config);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=this.db.prepare('UPDATE settings SET body=?,revision=revision+1 WHERE revision=?')
        .run(JSON.stringify(base),revision);
      check(result.changes===1,'CHANGED');
      this.db.prepare('UPDATE pool_schedule SET body=? WHERE id=1').run(JSON.stringify(pool));
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  latest(id){
    return decode(this.db.prepare('SELECT * FROM runs WHERE task=? ORDER BY id DESC LIMIT 1').get(id));
  }
  begin(t,c,at){
    return this.db.prepare("INSERT INTO runs(task,name,signature,started,status) VALUES(?,?,?,?,'running')")
      .run(t.id,t.name,signature(c,t),at).lastInsertRowid;
  }
  end(id,status,input,steps,passed,at){
    this.db.prepare('UPDATE runs SET ended=?,status=?,input=?,steps=?,passed=? WHERE id=?')
      .run(at,status,input,JSON.stringify(steps),JSON.stringify(passed),id);
  }
  used(now){
    return this.db.prepare('SELECT coalesce(sum(charged),0) used FROM samples WHERE at>?').get(now-DAY).used;
  }
  last(n){
    return this.db.prepare('SELECT max(at) at FROM samples WHERE target=? AND version=?').get(n.id,n.configVersion).at;
  }
  reserve(run,n,c,now){
    const cap=Math.floor(c.sampleMiB*MiB);
    // Atomic even when several download workers become ready together.
    const r=this.db.prepare(`INSERT INTO samples(run,target,name,version,at,bytes,charged,host,reason)
      SELECT ?,?,?,?,?,0,?,?,'PENDING'
      WHERE (SELECT coalesce(sum(charged),0) FROM samples WHERE at>?) + ? <= ?`)
      .run(run,n.id,n.name,n.configVersion,now,cap,new URL(c.url).hostname,now-DAY,cap,Math.floor(c.dailyMiB*MiB));
    return r.changes?r.lastInsertRowid:null;
  }
  finish(id,{bytes=0,elapsed=0,mbps=null,reason}){
    this.db.prepare('UPDATE samples SET bytes=?,charged=?,elapsed=?,mbps=?,reason=? WHERE id=?')
      .run(bytes,bytes,elapsed,mbps,reason,id);
  }
  status(now){
    return {used:this.used(now),runs:this.db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 30').all().map(decode)};
  }
  history(id,version,days,now,c){
    check(typeof id==='string'&&typeof version==='string'&&[1,7,30,90,365].includes(days));
    const rows=this.db.prepare('SELECT at,bytes,elapsed,mbps,reason,host FROM samples WHERE target=? AND version=? AND at>? ORDER BY at')
      .all(id,version,now-days*DAY);
    const hourly=Array.from({length:24},()=>[]);
    for(const r of rows)hourly[new Date(r.at).getHours()].push(r);
    return {rows,summary:stats(rows,c),hourly:hourly.map(a=>stats(a,c))};
  }
  ranking(nodes,days,now,c){
    check([1,7,30,90,365].includes(days));
    const byTarget=new Map(nodes.map(n=>[identity(n),{node:n,rows:[]}]));
    for(const row of this.db.prepare('SELECT target,name,version,at,mbps FROM samples WHERE at>? ORDER BY at').iterate(now-days*DAY)){
      const node={id:row.target,name:row.name,configVersion:row.version,kind:row.target.split(':')[0],archived:true};
      const key=identity(node);
      if(!byTarget.has(key))byTarget.set(key,{node,rows:[]});
      byTarget.get(key).rows.push(row);
    }
    return [...byTarget.values()].map(({node,rows})=>{
      const {id,configVersion,name,kind,region,online,p95,riskScore,samples,archived,excluded}=node;
      const summary=stats(rows,c);
      return {id,configVersion,name,kind,region,online,p95,riskScore,samples,archived,excluded,
        ...(archived?summary:quality(node,summary,c))};
    }).sort((a,b)=>(b.score??-1)-(a.score??-1));
  }
}
