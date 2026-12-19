import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import path from 'node:path';

export class MonitorStore {
  constructor(file){
    if(file!==':memory:')mkdirSync(path.dirname(file),{recursive:true});
    this.db=new DatabaseSync(file,{timeout:5000});
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS checks(id INTEGER PRIMARY KEY,monitor_id INTEGER NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS checks_monitor_time ON checks(monitor_id,at);
      CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY,body TEXT NOT NULL);`);
  }
  get(id){const row=this.db.prepare('SELECT body FROM state WHERE id=?').get(id);return row?JSON.parse(row.body):null;}
  record(id,state,result){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO checks(monitor_id,at,body) VALUES(?,?,?)').run(id,state.checkedAt,JSON.stringify(result));
      this.db.prepare('INSERT INTO state VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(id,JSON.stringify(state));
      this.db.prepare('DELETE FROM checks WHERE at<?').run(state.checkedAt-15*86400000);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  close(){this.db.close();}
}
