import {isIP} from 'node:net';
import {loadToken} from './geo-transport.mjs';
import {safeFailure} from './geo-errors.mjs';
export const REGION_TTL=7*86400000,REGION_RETRY=3600000;
const validCountry=r=>typeof r==='string'&&/^[A-Z]{2}$/.test(r);
export function chainRegionValid(target,exit,now){
 const g=exit?.regionLookup;
 return Boolean(target.backKey&&exit?.verified&&exit.key===target.key&&exit.version===target.configVersion&&g&&!g.error&&g.nodeKey===target.key&&g.configVersion===target.configVersion&&g.ip===exit.ip&&validCountry(g.region)&&Number.isFinite(g.queriedAt)&&now>=g.queriedAt&&now-g.queriedAt<REGION_TTL);
}
export function chainRegionReport(target,exit,now,freshMs){
 const g=exit?.regionLookup,pathValid=exit?.verified&&exit.at<=now&&now-exit.at<freshMs;
 const bound=g?.nodeKey===target.key&&g?.configVersion===target.configVersion&&g?.ip===exit?.ip;
 const valid=pathValid&&chainRegionValid(target,exit,now);
 const regionStatus=!target.backKey?'not_applicable':!pathValid?'waiting_path':!g||!bound?'pending':g.error?'failed':!valid?'expired':g.cacheHit?'cached':'verified';
 return {region:valid?g.region:null,subdivision:valid?g.subdivision??null:null,city:valid?g.city??null:null,regionStatus,regionQueriedAt:bound?g.queriedAt:null,regionRetryAt:bound&&g.error?g.retryAt:null,
  regionError:bound?g.error??null:null,regionHistory:!valid&&g?.region?{ip:g.ip,region:g.region,queriedAt:g.queriedAt}:null};
}
// Geography is cached by observed IP only. Every combination must still have
// its own versioned path proof; no ordinary-node geography enters this cache.
export class ChainRegions{
 constructor(store,{clock=Date.now,token=loadToken,database}={}){Object.assign(this,{store,clock,token,database});this.pending=new Map();this.secret=null;}
 needsLookup(target,exit){
  if(!target.backKey||!exit?.verified||!isIP(exit.ip))return false;
  const g=exit.regionLookup;
  if(chainRegionValid(target,exit,this.clock())){
   return Boolean(this.database?.version&&g.localVersion!==this.database.version&&this.database.lookup(exit.ip));
  }
  if(g?.error&&this.database?.lookup(exit.ip))return true;
  return !g||g.nodeKey!==target.key||g.configVersion!==target.configVersion||g.ip!==exit.ip||this.clock()>=(g.retryAt??0);
 }
 async secretValue(){
  if(!this.secret||this.clock()>=this.secret.until)this.secret={until:this.clock()+60000,value:Promise.resolve().then(()=>this.token()).catch(()=>null)};
  return this.secret.value;
 }
 async lookup(target,exit,request){
  if(!target.backKey||!exit?.verified||exit.key!==target.key||exit.version!==target.configVersion||!isIP(exit.ip))throw Error('CHAIN_REGION_REQUIRES_ADMITTED_PATH');
  const ip=exit.ip,now=this.clock(),cache=this.store.meta('chainRegionCache')??{},cached=cache[ip];let data,networkRequests=0,cacheHit=false;
  const place=this.database?.lookup(ip);
  if(cached&&(!place||cached.localVersion===this.database.version)&&now>=cached.queriedAt&&now-cached.queriedAt<REGION_TTL&&!cached.error&&validCountry(cached.region)){data=cached;cacheHit=true;}
  else if(!place&&cached?.error&&now<cached.retryAt){data=cached;cacheHit=true;}
  else{
   let promise=this.pending.get(ip);
   if(!promise){
    promise=(async()=>{
     let result;
     if(place)result={ip,...place,localVersion:this.database.version,queriedAt:now,error:null};
     else try{
      const secret=await this.secretValue();if(!secret)throw Error('geo_unavailable');
      networkRequests++;
      const value=await request(target,ip,secret);
      if(value?.ip!==ip||!validCountry(value.country_code))throw Error('invalid_response');
      result={ip,region:value.country_code,queriedAt:this.clock(),source:'IPinfo Lite',error:null};
     }catch(error){const failure=safeFailure(error,'region');result={ip,error:failure.code,failure,queriedAt:this.clock(),retryAt:this.clock()+REGION_RETRY};}
     this.store.transaction(()=>{
      const latest=this.store.meta('chainRegionCache')??{};
      for(const [key,v]of Object.entries(latest))if(this.clock()-v.queriedAt>=REGION_TTL)delete latest[key];
      latest[ip]=result;this.store.meta('chainRegionCache',latest);
     });return result;
    })();this.pending.set(ip,promise);
    promise.finally(()=>{if(this.pending.get(ip)===promise)this.pending.delete(ip);}).catch(()=>{});
   }else cacheHit=true;
   data=await promise;
  }
  return {networkRequests,lookup:{...data,nodeKey:target.key,configVersion:target.configVersion,checkedAt:this.clock(),cacheHit}};
 }
}
