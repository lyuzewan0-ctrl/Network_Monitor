import fs from 'node:fs/promises';
import {randomInt} from 'node:crypto';
import {parse,subscriptionUrl,parseSubscription} from '../shared/subscriptions.mjs';
import {download} from '../shared/download.mjs';
import {digest,fail} from './core.mjs';
import {configHash} from './source-catalog.mjs';
import {SourceVault} from './source-vault.mjs';
import {config} from '../network-monitor.config.cjs';

export const FRONT_FILE=config.legacyChain.frontFile;
export const BACK_FILE=config.legacyChain.backFile;
export const FRONT_SOURCE=config.legacyChain.frontSourceId??digest(['chain-front','default']);
export const BACK_SOURCE=config.legacyChain.backSourceId??digest(['chain-back','default']);
const REAL_TYPES=new Set(['ss','ssr','vmess','vless','trojan','socks5','http','snell','hysteria','hysteria2','tuic','wireguard','mieru','anytls','ssh']);
export const label=v=>String(v).replace(/https?:\/\/\S+/gi,'[URL]').replace(/[\x00-\x1f\x7f]/g,'').slice(0,160);
export function draw(items,count,rng=randomInt){
  const pool=[...items];
  for(let i=pool.length-1;i>0;i--){const j=rng(i+1);[pool[i],pool[j]]=[pool[j],pool[i]];}
  return pool.slice(0,count);
}
export function frontCandidates(doc,{sourceId=FRONT_SOURCE,groupName=config.legacyChain.manualGroup}={}){
  const group=doc['proxy-groups']?.find(g=>g.name===groupName);
  if(!Array.isArray(group?.proxies))throw fail('CHAIN_MANUAL_GROUP_MISSING');
  const names=new Map((doc.proxies??[]).map(p=>[p.name,p])),seen=new Set(),rows=[];
  for(const name of new Set(group.proxies)){
    const p=names.get(name);
    if(!p||!REAL_TYPES.has(p.type)||p['dialer-proxy']||/webshare|链式/i.test(name)||typeof p.server!=='string'||!Number.isInteger(Number(p.port)))continue;
    const signature=configHash({...p,name:undefined});if(seen.has(signature))continue;seen.add(signature);
    const key=digest([sourceId,p.name]);
    rows.push({key,sourceId,name:label(p.name),configVersion:configHash([p,doc.dns??{}]),config:structuredClone(p)});
  }
  return rows;
}
export function backCandidates(records,{sourceId=BACK_SOURCE}={}){
  return records.map(p=>{const key=digest([sourceId,p.server,p.port]);return {
    key,sourceId,name:'后置 '+key.slice(0,8),configVersion:configHash(p),config:{type:'socks5',...p,udp:false}};});
}
export const publicCandidate=({key,sourceId,name,configVersion})=>({key,sourceId,name,configVersion});
export class ChainSources{
  constructor(root,{frontFile=FRONT_FILE,backFile=BACK_FILE,frontSourceId=FRONT_SOURCE,backSourceId=BACK_SOURCE,manualGroup=config.legacyChain.manualGroup,fetch=download,vault}={}){
    Object.assign(this,{root,frontFile,backFile,frontSourceId,backSourceId,manualGroup,fetch});this.vault=vault??new SourceVault(root,'chain-sources');
  }
  async init(){
    this.data=await this.vault.read();
    // Existing vaults carry their original identity even after input files move.
    this.frontSourceId=this.data.fronts?.[0]?.sourceId??this.frontSourceId;
    this.backSourceId=this.data.backs?.[0]?.sourceId??this.backSourceId;
    if(!this.data.selected){
      const doc=parse(await fs.readFile(this.frontFile));const fronts=frontCandidates(doc,{sourceId:this.frontSourceId,groupName:this.manualGroup});
      if(fronts.length<45)throw fail('CHAIN_FRONT_CANDIDATES_LT_45');
      const backs=backCandidates(parseSubscription(await this.fetch(subscriptionUrl(await fs.readFile(this.backFile)))),{sourceId:this.backSourceId});
      if(backs.length<9)throw fail('CHAIN_BACK_CANDIDATES_LT_9');
      this.data={version:1,fronts,backs,dns:doc.dns??{},selected:draw(fronts,45).map(p=>p.key),createdAt:Date.now(),refreshedAt:Date.now()};
      // The draw is durably encrypted before any batch is created. Recovery
      // after this write recreates exactly the same initial selection.
      await this.vault.write(this.data);
    }
    return this;
  }
  async refresh(now=Date.now()){
    if(now-this.data.refreshedAt<3600000)return false;
    // Last complete encrypted snapshot survives a subscription/source outage.
    const doc=parse(await fs.readFile(this.frontFile)),fronts=frontCandidates(doc,{sourceId:this.frontSourceId,groupName:this.manualGroup});
    const backs=backCandidates(parseSubscription(await this.fetch(subscriptionUrl(await fs.readFile(this.backFile)))),{sourceId:this.backSourceId});
    if(!fronts.length||!backs.length)throw fail('CHAIN_SOURCE_EMPTY');
    const next={...this.data,fronts,backs,dns:doc.dns??{},refreshedAt:now};
    await this.vault.write(next);this.data=next;return true;
  }
  metadata(){return {fronts:this.data.fronts.map(publicCandidate),backs:this.data.backs.map(publicCandidate),selected:this.data.selected,createdAt:this.data.createdAt};}
  front(key){return this.data.fronts.find(p=>p.key===key);}
  back(key){return this.data.backs.find(p=>p.key===key);}
}
