import {existsSync} from 'node:fs';
import {ChainStore,CHAIN_DB} from './chain-store.mjs';
// History navigation needs stored audit records, not current score calculations.
export function historyReport(store,{before=Infinity,limit=50}={},chainFile=CHAIN_DB) {
  const logs=store.db.prepare('SELECT rowid cursor,* FROM rotation_log WHERE rowid<? ORDER BY rowid DESC LIMIT ?')
    .all(Number.isFinite(before)?before:Number.MAX_SAFE_INTEGER,limit).map(row=>({...row,data:JSON.parse(row.data)}));
  const rotation={logs,nextLogCursor:logs.length===limit?logs.at(-1).cursor:null};
  let chain={batches:[],logs:[],frozen:null};
  if(existsSync(chainFile)){
    const c=new ChainStore(chainFile,{readOnly:true});
    try {c.db.exec('BEGIN');chain={
      batches:c.db.prepare('SELECT id,phase,started_at,ended_at FROM chain_batches ORDER BY started_at DESC,rowid DESC LIMIT 60').all(),
      logs:c.db.prepare('SELECT at,kind,body FROM chain_log ORDER BY at DESC,rowid DESC LIMIT 40').all().map(r=>({at:r.at,kind:r.kind,...JSON.parse(r.body)})),
      frozen:c.meta('chain')?.frozen??null
    };}finally{c.db.exec('COMMIT');c.close();}
  }
  return {rotation,chain};
}
