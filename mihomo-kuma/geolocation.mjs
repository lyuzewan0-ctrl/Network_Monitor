import {activeRules} from './manual-exclusions.mjs';
import {trustedExit} from './admission.mjs';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { validRegion } from './regions.mjs';
import {digest} from './core.mjs';
import {safeFailure,invalidatesPath} from './geo-errors.mjs';
import {campaignAllows,runningClaims,checkingExit} from './geo-campaign.mjs';
function saveClaims(g,claims){
  g.claim=claims[0]??null;
  g.extraClaims=claims.slice(1);
}
export const WEEK=7*86400000;
export const geoState=store=>({...store.meta('geolocation')??{enabled:true,useLookup:false,overrides:{},results:{},cache:{},jobs:[],claim:null},manualExclusions:activeRules(store)});
export function regionDetails(node,g,now=Date.now()) {
  const result=g.results[node.key]??{},last=result.valid??null;
  const stale=Boolean(last&&(now-last.queriedAt>=WEEK||now-last.verifiedAt>=WEEK||(node.configVersion&&last.configVersion!==node.configVersion)));
  const verified=trustedExit(node,g,now);
  const override=g.overrides[node.key];
  const saved=g.calibrations?.[node.key];
  const calibration=saved&&saved.nodeKey===node.key&&saved.sourceId===(node.sourceId??null)&&
    saved.configVersion===(node.configVersion??node.id)?saved:null;
  const labeled=node.region??'OTHER';
  return {labeledRegion:labeled,effectiveRegion:override??calibration?.region??(g.useLookup&&verified?last.region:labeled),
    regionBasis:override?'manual':calibration?'calibration':g.useLookup&&verified?'lookup':'label',calibration,
    lookup:{...last,verified,stale,mismatch:Boolean(last&&last.region!==labeled),
      fallback:Boolean(g.useLookup&&!override&&!verified),lastAttemptAt:result.lastAttemptAt??null,
      error:result.error??null,failure:result.error?safeFailure({message:result.error,detail:result.failure?.detail,transport:result.failure?.transport},result.failure?.operation):null,
      status:result.error?(last?'failed_history':'failed_empty'):last?(stale?'expired':'verified'):'never',
      hasHistory:Boolean(last),finishedAt:result.finishedAt??null,override:override??null,
      observedIP:result.observedIP??null,queued:g.jobs.includes(node.key)||checkingExit(g,node.key)}};
}
function selectedKeys(store,keys){
  const s=store.meta('rotation'),p=s?.profiles[s.currentProfile],allowed=new Set([...Object.keys(p?.active??{}),...(p?.queue??[])]);
  if(!Array.isArray(keys)||!keys.length||keys.length>5000||keys.some(k=>typeof k!=='string'||!allowed.has(k)))throw new Error('INVALID_GEO_REQUEST');
  return {s,p,keys:[...new Set(keys)]};
}
export class Geolocation {
  constructor(store,database){this.store=store;this.database=database;this.busy=false;}
  // Fill in older country-only results without extending proof lifetime or
  // changing the country used by quota rules. Never promote a failed lookup.
  enrichExisting(){
    const version=this.database?.version;
    if(!version||version===this.version)return;
    this.store.transaction(()=>{
      const g=geoState(this.store);
      if(!g.enabled)return;
      let changed=false;
      for(const result of Object.values(g.results)){
        const v=result.valid;
        if(!v)continue;
        const place=this.database.lookup(v.ip);
        if(place?.region===v.region&&place.source==='DBIP-City-Lite'){
          Object.assign(v,{subdivision:place.subdivision,city:place.city,edition:place.edition});
          changed=true;
        }
      }
      if(changed)this.store.meta('geolocation',g);
      this.version=version;
    });
  }
  previewCalibration(input,now=Date.now()){
    if(!input||Array.isArray(input)||Object.keys(input).some(k=>!['keys','token'].includes(k)))throw new Error('INVALID_GEO_SETTINGS');
    const {s,p,keys}=selectedKeys(this.store,input.keys),g=geoState(this.store),next=structuredClone(g),sources=this.store.meta('sources');
    next.calibrations??={};
    const rows=keys.map(key=>{
      const node=p.nodes[key],result=g.results[key]??{},v=result.valid,d=regionDetails(node,g,now);
      const binding={nodeKey:key,sourceId:node.sourceId??null,configVersion:node.configVersion??node.id??null};
      let reason=null;
      const current=sources?.nodes?.[key];
      if(sources&&node.sourceId&&(!current?.present||!sources.sources[node.sourceId]?.enabled))reason='unverified';
      else if(current&&current.configVersion!==binding.configVersion)reason='config_mismatch';
      else if(!v)reason='no_result';
      else if(!binding.configVersion||v.configVersion!==binding.configVersion)reason='config_mismatch';
      else if(v.nodeKey? v.nodeKey!==key||v.sourceId!==binding.sourceId :
        !node.id||!v.evidence?.length||!v.evidence.every(e=>e.targetId===node.id&&e.sourceId===node.sourceId&&e.configVersion===node.configVersion))reason='identity_mismatch';
      else if(!Number.isFinite(v.queriedAt)||!Number.isFinite(v.verifiedAt)||now<v.queriedAt||now<v.verifiedAt||
        now-v.queriedAt>=WEEK||now-v.verifiedAt>=WEEK)reason='expired';
      else if(!d.lookup.verified||!isIP(v.ip)||!validRegion(v.region)||v.region==='OTHER'||!v.source)reason='unverified';
      else if(d.effectiveRegion===v.region)reason='no_change';
      const calibration=reason?null:{...binding,region:v.region,source:v.source,ip:v.ip,queriedAt:v.queriedAt,verifiedAt:v.verifiedAt,resultDigest:digest(v)};
      if(calibration){next.calibrations[key]=calibration;delete next.overrides[key];}
      return {key,name:node.name,sourceName:node.sourceName??'原始配置',...binding,role:p.active[key]?'monitor':'candidate',
        before:d.effectiveRegion,after:reason?d.effectiveRegion:v.region,verifiedRegion:v?.region??null,
        previousOverride:g.overrides[key]??null,previousCalibration:g.calibrations?.[key]??null,
        reason,action:reason?'skip':'apply',calibration,resultDigest:v?digest(v):null};
    });
    const counts=state=>{const c={};for(const key of Object.keys(p.active)){const r=regionDetails(p.nodes[key],state,now).effectiveRegion;c[r]=(c[r]??0)+1;}return c;};
    const before=counts(g),after=counts(next),regions=[...new Set([...Object.keys(before),...Object.keys(after)])].sort().map(region=>({region,before:before[region]??0,after:after[region]??0,
      limit:s.regionRules[region]?.enabled?s.regionRules[region].limit:null,overLimit:Boolean(s.regionRules[region]?.enabled&&(after[region]??0)>s.regionRules[region].limit)}));
    return {mode:'calibration',profile:s.currentProfile,rows,regions,applied:rows.filter(r=>!r.reason).length,skipped:rows.filter(r=>r.reason).length,
      pendingKeys:rows.filter(r=>r.reason&&r.reason!=='no_change').map(r=>r.key),
      token:digest([s.currentProfile,s.revision,s.pending,rows,regions,g.useLookup,s.regionRules]),
      note:'每个节点使用各自有效的出口核验地区；绑定来源、身份和配置版本。仅更新监控地区归属，不修改日常 Clash 配置。'};
  }
  applyCalibration(input,now=Date.now()){
    return this.store.transaction(()=>{
      if(this.store.meta('rotation')?.pending)throw new Error('ROTATION_APPLYING');
      const preview=this.previewCalibration(input,now);
      if(!input.token||input.token!==preview.token)throw new Error('GEO_PREVIEW_CHANGED');
      const g=geoState(this.store);g.calibrations??={};
      for(const row of preview.rows)if(row.calibration){g.calibrations[row.key]={...row.calibration,appliedAt:now};delete g.overrides[row.key];}
      g.updatedAt=now;this.store.meta('geolocation',g);
      this.store.db.prepare('INSERT INTO rotation_log VALUES (?,?,?,?,?)').run(randomUUID(),now,'geo_calibration','applied',JSON.stringify(preview));
      return {applied:preview.applied,skipped:preview.skipped,rows:preview.rows};
    });
  }
  previewOverride(input,now=Date.now()){
    if(!input||Object.keys(input).some(k=>!['keys','region','token'].includes(k))||(input.region!==null&&!validRegion(input.region)))throw new Error('INVALID_GEO_SETTINGS');
    const {s,p,keys}=selectedKeys(this.store,input.keys),g=geoState(this.store),next=structuredClone(g);
    for(const k of keys){if(next.calibrations)delete next.calibrations[k];if(input.region===null)delete next.overrides[k];else next.overrides[k]=input.region;}
    const rows=keys.map(key=>({key,name:p.nodes[key].name,role:p.active[key]?'monitor':'candidate',
      before:regionDetails(p.nodes[key],g,now).effectiveRegion,after:regionDetails(p.nodes[key],next,now).effectiveRegion,
      sourceId:p.nodes[key].sourceId??null,configVersion:p.nodes[key].configVersion??p.nodes[key].id??null,
      previousCalibration:g.calibrations?.[key]??null,previousOverride:g.overrides[key]??null,override:input.region}));
    const counts=state=>{const r={};for(const key of Object.keys(p.active)){const region=regionDetails(p.nodes[key],state,now).effectiveRegion;r[region]=(r[region]??0)+1;}return r;};
    const before=counts(g),after=counts(next),regions=[...new Set([...Object.keys(before),...Object.keys(after)])].sort().map(region=>({region,before:before[region]??0,after:after[region]??0,
      limit:s.regionRules[region]?.enabled?s.regionRules[region].limit:null,
      overLimit:Boolean(s.regionRules[region]?.enabled&&(after[region]??0)>s.regionRules[region].limit)}));
    return {profile:s.currentProfile,rows,regions,token:digest([s.currentProfile,s.revision,s.pending,rows,regions,g.useLookup,s.regionRules]),
      note:'仅改变地区归属；现有超额仍等待合格自然轮次收敛，固定、观察期和监控池容量规则不变。'};
  }
  configure(input,now=Date.now()){
    if(!input||typeof input!=='object'||Array.isArray(input)||!Object.keys(input).length||
      Object.keys(input).some(k=>!['enabled','useLookup','override','overrides'].includes(k))||('override' in input&&'overrides' in input)||
      ['enabled','useLookup'].some(k=>k in input&&typeof input[k]!=='boolean'))throw new Error('INVALID_GEO_SETTINGS');
    return this.store.transaction(()=>{
      const g=geoState(this.store);
      if(('override' in input||'overrides' in input||'useLookup' in input)&&this.store.meta('rotation')?.pending)throw new Error('ROTATION_APPLYING');
      if('override' in input){const o=input.override;
        if(!o||Object.keys(o).some(k=>!['key','region'].includes(k))||typeof o.key!=='string'||
          (o.region!==null&&!validRegion(o.region)))throw new Error('INVALID_GEO_SETTINGS');
        selectedKeys(this.store,[o.key]);
        if(g.calibrations)delete g.calibrations[o.key];
        if(o.region===null)delete g.overrides[o.key];else g.overrides[o.key]=o.region;
      }
      if('overrides' in input){const o=input.overrides,preview=this.previewOverride(o,now);
        if(!o.token||o.token!==preview.token)throw new Error('GEO_PREVIEW_CHANGED');
        for(const row of preview.rows){if(g.calibrations)delete g.calibrations[row.key];if(o.region===null)delete g.overrides[row.key];else g.overrides[row.key]=o.region;}
      }
      for(const key of ['enabled','useLookup'])if(key in input)g[key]=input[key];
      if(!g.enabled)g.jobs=[];
      g.updatedAt=now;this.store.meta('geolocation',g);
      if(this.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rotation_log'").get())
        this.store.db.prepare('INSERT INTO rotation_log VALUES (?,?,?,?,?)').run(randomUUID(),now,'geo_settings','applied',JSON.stringify(input));
      return {enabled:g.enabled,useLookup:g.useLookup};
    });
  }
  request(keys,now=Date.now()){
    return this.store.transaction(()=>{
      const g=geoState(this.store),s=this.store.meta('rotation'),p=s?.profiles[s.currentProfile];
      if(!g.enabled)throw new Error('GEO_DISABLED');
      const chosen=selectedKeys(this.store,keys).keys;let added=0,duplicate=0,throttled=0;
      for(const key of chosen){if(g.jobs.includes(key)||checkingExit(g,key))duplicate++;
        else if(now-(g.results[key]?.lastAttemptAt??0)<60000||!campaignAllows(g,key,now))throttled++;
        else {g.jobs.push(key);added++;}}
      this.store.meta('geolocation',g);return {queued:g.jobs.length,added,duplicate,throttled};
    });
  }
  // Manual requests and automatic refreshes share one slot per collection round.
  planChecks(now){
    return this.store.transaction(()=>{
      const g=geoState(this.store);
      if(!g.enabled)return [];
      const claims=runningClaims(g);
      if(claims.some(job=>now-job.at<60000))return [];
      for(const job of claims){
        const failure=safeFailure({message:'interrupted'});
        g.results[job.key]={...g.results[job.key],error:'interrupted',failure,finishedAt:now,nextAt:now+3600000};
        const attempt=g.campaign?.attempts[job.key]?.find(a=>a.id===job.id);
        if(attempt)Object.assign(attempt,{status:'failed',error:'interrupted',failure,finishedAt:now});
      }
      saveClaims(g,[]);
      const s=this.store.meta('rotation'),p=s?.profiles[s.currentProfile];
      const allowed=new Set([...Object.keys(p?.active??{}),...(p?.queue??[])]);
      g.jobs=g.jobs.filter(k=>allowed.has(k));
      this.store.meta('geolocation',g);
      if(!p)return [];
      const ready=k=>campaignAllows(g,k,now)&&now-(g.results[k]?.lastAttemptAt??0)>=60000;
      const manual=g.jobs.find(ready);
      const key=manual??Object.keys(p.active).find(k=>{
        const node=p.nodes[k],r=g.results[k];
        if(p.active[k].enteredAt==null||!ready(k))return false;
        if(['token_missing','geo_unavailable'].includes(r?.error)&&this.database?.version&&r.failedEdition!==this.database.version)return true;
        if(r?.error&&r.attemptedVersion===(node.configVersion??node.id))return now>=(r.nextAt??0);
        return !trustedExit(node,g,now);
      });
      if(!key)return [];
      const node=p.nodes[key];
      return [{key,manual:key===manual,profile:s.currentProfile,sourceId:node.sourceId??null,configVersion:node.configVersion??node.id}];
    });
  }
  claimCheck(task,now){
    return this.store.transaction(()=>{
      const g=geoState(this.store),s=this.store.meta('rotation'),p=s?.profiles[s.currentProfile];
      const {key}=task,node=p?.nodes[key];
      if(!g.enabled||!node||s.currentProfile!==task.profile||(node.sourceId??null)!==task.sourceId||
        (node.configVersion??node.id)!==task.configVersion||checkingExit(g,key)||!campaignAllows(g,key,now))return null;
      if(runningClaims(g).length||(!task.manual&&p.active[key]?.enteredAt==null))return null;
      g.jobs=g.jobs.filter(k=>k!==key);
      const claim={...task,at:now,id:randomUUID(),entry:p.active[key]?.enteredAt??null};
      if(g.campaign?.status==='active'){
        (g.campaign.attempts[key]??=[]).push({id:claim.id,at:now,status:'running'});
      }
      g.results[key]={...g.results[key],entry:claim.entry,attemptedVersion:claim.configVersion,lastAttemptAt:now,nextAt:now+WEEK};
      saveClaims(g,[...runningClaims(g),claim]);
      this.store.meta('geolocation',g);
      return claim;
    });
  }
  async tick({now=Date.now,onProgress=()=>{},...deps}){
    if(this.busy)return;
    this.busy=true;
    try{
      this.enrichExisting();
      const [task]=this.planChecks(now());
      if(!task)return;
      const job=this.claimCheck(task,now());
      if(job)await this.runCheck(job,deps,now);
      onProgress();
    }finally{this.busy=false;}
  }
  async runCheck(job,{resolveNode,requestJSON,openSession,token},now){
      let valid=null,error=null,failure=null,observedIP=null,cacheHit=false,session=null,operation='prepare';
      try{
        const optionalToken=async()=>{try{return await token?.();}catch{return null;}};
        const secret=this.database?.version?null:await optionalToken();
        const node=await resolveNode(job);if(!node)throw new Error('node_unavailable');
        const enabled=()=>geoState(this.store).enabled;
        if(!enabled())throw new Error('disabled');
        if(openSession)session=await openSession(node,job);
        const query=session?.requestJSON??requestJSON;operation='exit_ip';
        if(secret&&session?.lookupSelf){
          // The service observes the requesting socket's exit IP and returns
          // its region on that same proved TLS connection. No lookup of an
          // entry address, second connection, redirect or implicit retry.
          const data=await query(node,'https://api.ipinfo.io/lite/me',{Authorization:'Bearer '+secret},enabled);
          if(!isIP(data?.ip)||!validRegion(data.country_code)||data.country_code==='OTHER')throw new Error('invalid_response');
          observedIP=data.ip;valid={ip:data.ip,region:data.country_code,source:'IPinfo Lite',queriedAt:now(),verifiedAt:now()};
        }else{
          const ipResult=await query(node,'https://api.ipify.org?format=json',{},enabled);
          if(!isIP(ipResult?.ip))throw new Error('invalid_response');
          observedIP=ipResult.ip;
          if(!enabled())throw new Error('disabled');
          operation='region';
          const place=this.database?.lookup(observedIP);
          const cached=geoState(this.store).cache[observedIP];
          if(place){
            valid={ip:observedIP,...place,queriedAt:now(),verifiedAt:now()};
          }else if(cached&&now()>=cached.queriedAt&&now()-cached.queriedAt<WEEK){
            valid={...cached,verifiedAt:now()};cacheHit=true;
          }else{
            const fallback=secret??(this.database?.version?await optionalToken():null);
            if(!fallback)throw new Error('geo_unavailable');
            const data=await query(node,'https://api.ipinfo.io/lite/'+encodeURIComponent(observedIP),{Authorization:'Bearer '+fallback},enabled);
            if(data?.ip!==observedIP||!validRegion(data.country_code)||data.country_code==='OTHER')throw new Error('invalid_response');
            valid={ip:observedIP,region:data.country_code,source:'IPinfo Lite',queriedAt:now(),verifiedAt:now()};
          }
        }
      }catch(e){failure=safeFailure(e,operation);error=failure.code;}
      finally{await session?.close().catch(()=>{});}
      if(failure&&session?.diagnostics?.length)failure=safeFailure({message:error,detail:failure.detail,transport:session.diagnostics},operation);
      if(valid)valid={...valid,nodeKey:job.key,sourceId:job.sourceId,configVersion:job.configVersion,
        ...(session?.evidence?{evidence:structuredClone(session.evidence)}:{})};
      this.store.transaction(()=>{
        const g=geoState(this.store),claims=runningClaims(g);
        if(!claims.some(c=>c.id===job.id))return;
        const r=g.results[job.key]??{};
        // Failed attempts never erase a previously valid lookup.
        const finishedAt=now();
        const completed=operation!=='prepare'&&(!failure||['connect','tls','request','response','route'].includes(failure.stage));
        const completedAttempt=completed?{nodeKey:job.key,sourceId:job.sourceId,configVersion:job.configVersion,
          startedAt:job.at,finishedAt,error}:r.completedAttempt;
        g.results[job.key]={...r,error,failure,cacheHit,failedEdition:error?this.database?.version??null:null,...(observedIP?{observedIP}:{}),...(valid?{valid}:{}),
          ...(completedAttempt?{completedAttempt}:{}),...(error?{nextAt:finishedAt+3600000}:{}),finishedAt};
        if(valid&&!cacheHit){const {evidence,...cached}=valid;g.cache[valid.ip]=cached;}
        const attempt=g.campaign?.attempts[job.key]?.find(a=>a.id===job.id);
        if(attempt)Object.assign(attempt,{status:error?'failed':'success',finishedAt:now(),error,failure,
          observedIP,valid:valid?structuredClone(valid):null});
        saveClaims(g,claims.filter(c=>c.id!==job.id));this.store.meta('geolocation',g);
      });
  }
}
