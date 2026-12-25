import {excludedAt} from './manual-exclusions.mjs';
import {DatabaseSync} from 'node:sqlite';
import {check,defaults,validate,signature,DAY,MiB,stats,quality,addresses,forSource,exitSource,cloudflare,sites,ovh} from './quality-model.mjs';

import {presets,recordPolicy} from './quality-policy.mjs';
import {readSettings,downloads,addressStats} from './quality-data.mjs';

export const QUALITY_DB=new URL('./runtime/quality.sqlite',import.meta.url);
export const identity=n=>n.id+'@'+n.configVersion;
const decode=r=>r&&({...r,steps:JSON.parse(r.steps),passed:JSON.parse(r.passed)});

export class QualityStore{
  constructor(file=QUALITY_DB,exclusions=()=>[],sources=[]){
    this.exclusions=exclusions;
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
      const {pool,endpoints,cross,zeroFailures,overrides,...base}=defaults();
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS download_policies(version INTEGER PRIMARY KEY,at INTEGER NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sample_policy(sample INTEGER PRIMARY KEY,version INTEGER NOT NULL,source TEXT);
        CREATE TABLE IF NOT EXISTS source_options(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sample_details(sample INTEGER PRIMARY KEY,endpoint TEXT,observation TEXT,detail TEXT);
        CREATE TABLE IF NOT EXISTS download_cursor(target TEXT PRIMARY KEY,lastURL TEXT,position INTEGER);
        CREATE TABLE IF NOT EXISTS download_options(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT);
        CREATE INDEX IF NOT EXISTS samples_last ON samples(target,at);
        CREATE INDEX IF NOT EXISTS samples_run ON samples(run);
        CREATE TABLE IF NOT EXISTS pool_schedule(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT);`);
      const fresh=db.prepare('INSERT OR IGNORE INTO settings VALUES(1,0,?)').run(JSON.stringify(base));
      const added=db.prepare('INSERT OR IGNORE INTO pool_schedule VALUES(1,?)').run(JSON.stringify(pool));
      if(added.changes&&!fresh.changes){
        const {revision,body}=db.prepare('SELECT revision,body FROM settings').get();
        const prior=JSON.parse(body);
        // Only replace an untouched installation's original 64 MiB default.
        if(revision===0&&prior.dailyMiB===64)prior.dailyMiB=base.dailyMiB;
        validate({endpoints:[],cross:false,zeroFailures,overrides,...prior,pool});
        db.prepare('UPDATE settings SET body=?,revision=revision+1').run(JSON.stringify(prior));
      }
      if(fresh.changes)this.writeOptions({endpoints,cross,zeroFailures,overrides});
      const {config}=this.settings();
      const first=!db.prepare('SELECT 1 FROM download_policies LIMIT 1').get();
      if(first&&!fresh.changes)recordPolicy(db,config,0);
      const addedSources=presets(config,sources);
      // Only the untouched legacy single endpoint gets the new global default.
      const migrate=first&&!fresh.changes&&!config.endpoints.length&&config.url===cloudflare;
      if(migrate)Object.assign(config,sites(cloudflare,ovh));
      if(migrate||addedSources.length){
        config.overrides.push(...addedSources);
        this.writeOptions(validate(config));
        if(!fresh.changes)db.exec('UPDATE settings SET revision=revision+1');
      }
      recordPolicy(db,config,fresh.changes?0:Date.now());
      db.exec('COMMIT');
      // Single scheduler, started only by the process owning the loopback Web port.
      // Keep reservations charged if a previous process lost power in flight.
      db.exec("UPDATE samples SET reason='INTERRUPTED' WHERE reason='PENDING'");
      db.prepare("UPDATE runs SET status='INTERRUPTED',ended=? WHERE status='running'").run(Date.now());
    }catch(e){db.close();throw e;}
  }
  close(){this.db.close();}
  settings(){return readSettings(this.db);}
  writeOptions({endpoints,cross,zeroFailures,overrides}){
    this.db.prepare('INSERT OR REPLACE INTO download_options VALUES(1,?)').run(JSON.stringify({endpoints,cross,zeroFailures}));
    this.db.prepare('INSERT OR REPLACE INTO source_options VALUES(1,?)').run(JSON.stringify(overrides));
  }
  register(sources,now){
    const {config,revision}=this.settings();
    const added=presets(config,sources);
    if(added.length){
      config.overrides.push(...added);
      this.save(config,revision,now);
    }
  }
  save(config,revision,now=Date.now()){
    check(Number.isSafeInteger(revision));
    const {pool,endpoints,cross,zeroFailures,overrides,...base}=validate(config);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=this.db.prepare('UPDATE settings SET body=?,revision=revision+1 WHERE revision=?')
        .run(JSON.stringify(base),revision);
      check(result.changes===1,'CHANGED');
      this.db.prepare('UPDATE pool_schedule SET body=? WHERE id=1').run(JSON.stringify(pool));
      this.writeOptions({endpoints,cross,zeroFailures,overrides});
      recordPolicy(this.db,config,now);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  latest(id){
    return decode(this.db.prepare('SELECT * FROM runs WHERE task=? ORDER BY id DESC LIMIT 1').get(id));
  }
  signature(c,t){
    const {version}=this.db.prepare('SELECT max(version) version FROM download_policies').get();
    return signature(c,t,version);
  }
  begin(t,c,at){
    return this.db.prepare("INSERT INTO runs(task,name,signature,started,status) VALUES(?,?,?,?,'running')")
      .run(t.id,t.name,this.signature(c,t),at).lastInsertRowid;
  }
  end(id,status,input,steps,passed,at){
    this.db.prepare('UPDATE runs SET ended=?,status=?,input=?,steps=?,passed=? WHERE id=?')
      .run(at,status,input,JSON.stringify(steps),JSON.stringify(passed),id);
  }
  used(now){
    return this.db.prepare('SELECT coalesce(sum(charged),0) used FROM samples WHERE at>?').get(now-DAY).used;
  }
  last(n){
    this.latestSample??=this.db.prepare('SELECT max(at) at FROM samples WHERE target=?');
    return this.latestSample.get(n.id).at;
  }
  reserve(run,n,c,now){
    const cap=Math.floor(c.sampleMiB*MiB);
    // Budget, address selection and cursor advance are one durable reservation.
    const source=exitSource(n);
    const policy=forSource(c,source),urls=addresses(policy);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(this.used(now)+cap>Math.floor(c.dailyMiB*MiB)){this.db.exec('ROLLBACK');return null;}
      let url=urls[0];
      if(policy.cross){
        const previous=this.db.prepare('SELECT * FROM download_cursor WHERE target=?').get(n.id);
        const last=previous?urls.indexOf(previous.lastURL):-1;
        const offset=last>=0?last+1:previous?.position??this.db.prepare('SELECT count(*) n FROM download_cursor').get().n;
        url=urls[offset%urls.length];
        this.db.prepare('INSERT OR REPLACE INTO download_cursor VALUES(?,?,?)').run(n.id,url,offset+1);
      }
      const id=this.db.prepare(`INSERT INTO samples(run,target,name,version,at,bytes,charged,host,reason)
        VALUES(?,?,?,?,?,0,?,?,'PENDING')`).run(run,n.id,n.name,n.configVersion,now,cap,new URL(url).hostname).lastInsertRowid;
      this.db.prepare('INSERT INTO sample_policy SELECT ?,max(version),? FROM download_policies').run(id,source??null);
      this.db.prepare('INSERT INTO sample_details VALUES(?,?,?,NULL)').run(id,url,n.observationVersion??null);
      this.db.exec('COMMIT');
      return id;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  endpoint(id){return this.db.prepare('SELECT endpoint FROM sample_details WHERE sample=?').get(id).endpoint;}
  finish(id,{bytes=0,elapsed=0,mbps=null,reason,detail=null}){
    if(detail)this.db.prepare('UPDATE sample_details SET detail=? WHERE sample=?').run(detail,id);
    this.db.prepare('UPDATE samples SET bytes=?,charged=?,elapsed=?,mbps=?,reason=? WHERE id=?')
      .run(bytes,bytes,elapsed,mbps,reason,id);
  }
  status(now){
    return {used:this.used(now),runs:this.db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 30').all().map(decode)};
  }
  visible(rows,node,rules){
    for(const r of rows)if(excludedAt(rules,node,r.at)){r.outcome='invalid';r.basis='manual';}
    return rows;
  }
  history(id,version,days,now,c,node,scores,requested){
    check(typeof id==='string'&&typeof version==='string'&&[1,7,30,90,365].includes(days));
    const data=downloads(this.db,now-days*DAY+1,now);
    const subject=node??{id,configVersion:version,key:id.split(':')[1]};
    const timeline=data.timeline(id,subject);
    const all=data.allPolicies(id,subject);
    const current=timeline.at(-1)?.version??1;
    const selected=requested??current;
    check(timeline.some(p=>p.version===selected),'CHANGED');
    const rows=this.visible(all.filter(r=>r.policy===selected),subject,this.exclusions());
    const counts=Map.groupBy(all,r=>r.policy);
    const versions=timeline.map(p=>({...p,count:counts.get(p.version)?.length??0}));
    const hourly=Array.from({length:24},()=>[]);
    for(const r of rows)hourly[new Date(r.at).getHours()].push(r);
    const score=id.startsWith('chain:')?scores?.chain:scores?.ordinary;
    return {current,selected,versions,rows,summary:stats(rows,c,score),addresses:addressStats(rows,c,score),hourly:hourly.map(a=>stats(a,c,score))};
  }
  ranking(nodes,days,now,c,scores){
    check([1,7,30,90,365].includes(days));
    const data=downloads(this.db,now-days*DAY+1,now);
    const claimed=new Set(),rules=this.exclusions();
    const result=nodes.map(node=>{
      const {id,configVersion,name,kind,region,online,p95,riskScore,samples,excluded}=node;
      const rows=this.visible(data.forNode(id,node),node,rules);
      for(const r of data.allPolicies(id,node))claimed.add(r.id);
      const policy=data.timeline(id,node).at(-1);
      return {id,configVersion,name,kind,region,online,p95,riskScore,samples,excluded,policy:policy?.version,since:policy?.at,
        ...quality(node,stats(rows,c,scores?.[kind]),c)};
    });
    for(const [id,list] of data.groups){
      for(const [configVersion,rows] of Map.groupBy(list.filter(r=>!claimed.has(r.id)),r=>r.version)){
        const subject={id,configVersion,key:id.split(':')[1]};
        const filtered=data.allPolicies(id,subject).filter(r=>!claimed.has(r.id));
        this.visible(filtered,subject,rules);
        const kind=id.split(':')[0];
        for(const [policy,group] of Map.groupBy(filtered,r=>r.policy)){
          result.push({id,configVersion,name:rows.at(-1).name,kind,policy,archived:true,...stats(group,c,scores?.[kind])});
        }
      }
    }
    return result.sort((a,b)=>(b.score??-1)-(a.score??-1));
  }
}
