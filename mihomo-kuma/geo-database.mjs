import fs from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import {isIP} from 'node:net';
import {createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {Reader} from 'mmdb-lib';
import {proxyAgent} from '../shared/download.mjs';
import {acquireServiceLock} from '../platform/lock.mjs';

const MiB=1024*1024, MAX_DB=256*MiB, HOUR=3600000;
const month=date=>date.toISOString().slice(0,7);
const label=names=>{
  const value=names?.['zh-CN']||names?.en;
  return typeof value==='string'?value.trim().slice(0,100)||null:null;
};

export function locate(reader,ip){
  if(!reader||!isIP(ip))return null;
  try{
    const entry=reader.get(ip),region=entry?.country?.iso_code;
    if(typeof region!=='string'||!/^[A-Z]{2}$/.test(region))return null;
    return {region,subdivision:label(entry.subdivisions?.[0]?.names),city:label(entry.city?.names),
      source:reader.metadata.databaseType,edition:month(reader.metadata.buildEpoch)};
  }catch{return null;}
}

async function* bounded(stream,limit){
  let size=0;
  for await(const chunk of stream){
    size+=chunk.length;
    if(size>limit)throw Error('GEO_DOWNLOAD_SIZE');
    yield chunk;
  }
}

export async function unpack(response,file){
  await pipeline(response,source=>bounded(source,128*MiB),createGunzip(),
    source=>bounded(source,MAX_DB),createWriteStream(file,{flags:'wx'}));
}

async function download(kind,edition,file,signal){
  const url=new URL('https://download.db-ip.com/free/dbip-'+kind+'-lite-'+edition+'.mmdb.gz');
  const agent=await proxyAgent(url);
  try{
    const response=await new Promise((resolve,reject)=>{
      https.get(url,{agent,signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])},resolve).on('error',reject);
    });
    if(response.statusCode!==200){response.destroy();throw Error('GEO_DOWNLOAD_HTTP');}
    await unpack(response,file);
  }finally{agent?.destroy();}
}

async function readDatabase(file){
  const stat=await fs.stat(file);
  if(!stat.isFile()||stat.size>MAX_DB)throw Error('GEO_DATABASE_SIZE');
  const reader=new Reader(await fs.readFile(file));
  const {databaseType,buildEpoch,searchTreeSize}=reader.metadata;
  if(!/^DBIP-(City|Country)-Lite$/i.test(databaseType)||!(searchTreeSize>0&&searchTreeSize<stat.size)||
    !locate(reader,'8.8.8.8'))throw Error('GEO_DATABASE_INVALID');
  return {reader,kind:databaseType.split('-')[1].toLowerCase(),edition:month(buildEpoch),mtime:stat.mtimeMs};
}

// Both collectors use the same file. Only the lock holder downloads, and a
// verified replacement becomes visible to other processes in one rename.
export class GeoDatabase{
  constructor(root,{fetchFile=download,read=readDatabase,clock=Date.now,log=()=>{}}={}){
    Object.assign(this,{root,fetchFile,read,clock,log});
    this.file=path.join(root,'runtime','geo','dbip-lite.mmdb');
    this.abort=new AbortController();
    this.retryAt=0;
  }
  lookup(ip){return locate(this.current?.reader,ip);}
  get version(){return this.current?this.current.kind+'-'+this.current.edition:null;}
  start(enabled=()=>true){
    const check=()=>{
      try{if(enabled())this.refresh();}
      catch{this.log({event:'geo_settings_unavailable'});}
    };
    check();
    this.timer=setInterval(check,60000);
    this.timer.unref();
    return this;
  }
  async close(){
    clearInterval(this.timer);
    this.abort.abort();
    await this.pending;
  }
  refresh(){
    return this.pending??=this.update().catch(()=>{
      this.retryAt=this.clock()+HOUR;
      this.log({event:'geo_update_failed',retained:this.version});
    }).finally(()=>{this.pending=null;});
  }
  async load(){
    const stat=await fs.stat(this.file).catch(()=>null);
    if(stat&&stat.mtimeMs!==this.current?.mtime){
      try{
        this.current=await this.read(this.file);
        this.log({event:'geo_database_ready',version:this.version});
      }catch{/* Keep the previous reader until repair. */}
    }
  }
  async update(){
    const now=this.clock();
    await this.load();
    const edition=month(new Date(now));
    const fresh=()=>this.current?.kind==='city'&&this.current.edition>=edition;
    if(fresh()||now<this.retryAt)return;
    const lock=await acquireServiceLock('nm-geo',this.root).catch(()=>null);
    if(!lock)return;
    const temp=this.file+'.tmp';
    try{
      await fs.mkdir(path.dirname(this.file),{recursive:true});
      await this.load();
      if(fresh())return;
      const previous=new Date(now);
      previous.setUTCDate(1);
      previous.setUTCMonth(previous.getUTCMonth()-1);
      // New monthly files can appear after the first UTC day has begun.
      const attempts=[['city',edition]];
      if(!this.current){
        if(new Date(now).getUTCDate()<=3)attempts.push(['city',month(previous)]);
        attempts.push(['country',edition]);
      }
      for(const [kind,date] of attempts){
        if(this.abort.signal.aborted)return;
        try{
          await fs.rm(temp,{force:true});
          await this.fetchFile(kind,date,temp,this.abort.signal);
          const next=await this.read(temp);
          if(next.kind!==kind||next.edition!==date)throw Error('GEO_DATABASE_EDITION');
          await fs.rename(temp,this.file);
          this.current=next;
          this.log({event:'geo_database_ready',version:this.version});
          if(!fresh())this.retryAt=now+6*HOUR;
          return;
        }catch{await fs.rm(temp,{force:true});}
      }
      if(!this.abort.signal.aborted)throw Error('GEO_UPDATE_FAILED');
    }finally{lock.close();}
  }
}
