import {StabilityStore,DB_FILE} from './stability-store.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
export const CHAIN_DB=new URL('./runtime/chain.sqlite',import.meta.url);
export class ChainStore extends StabilityStore{
  constructor(file=CHAIN_DB,options={}){
    super(file,options);this.exclusionFile=options.exclusionFile??(file!==':memory:'&&path.resolve(file instanceof URL?fileURLToPath(file):file)===fileURLToPath(CHAIN_DB)?DB_FILE:null);if(options.readOnly)return;
    this.db.exec(`CREATE TABLE IF NOT EXISTS chain_batches(id TEXT PRIMARY KEY,phase TEXT NOT NULL,started_at INTEGER NOT NULL,ended_at INTEGER,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chain_observations(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,purpose TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS chain_observations_batch ON chain_observations(batch_id,id);
      CREATE TABLE IF NOT EXISTS chain_rounds(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,started_at INTEGER NOT NULL,completed_at INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chain_exits(id TEXT PRIMARY KEY,node_key TEXT NOT NULL,version TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS chain_exits_node ON chain_exits(node_key,version,at);
      CREATE TABLE IF NOT EXISTS chain_log(id TEXT PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);`);
  }
  // Campaign evidence and frozen rankings must survive the original board's
  // 15-day retention policy. The two stores are physically separate.
  readExclusionPolicy(){if(!this.exclusionFile)return this.meta('manualExclusions');const s=new StabilityStore(this.exclusionFile,{readOnly:true});try{return s.meta('manualExclusions')??{revision:0,items:[]};}finally{s.close();}}
  prune(){}
}
