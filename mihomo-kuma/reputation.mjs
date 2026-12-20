import {isIPv4} from 'node:net';
import {existsSync} from 'node:fs';
import {ChainStore,CHAIN_DB} from './chain-store.mjs';
import {ROOT} from './local.mjs';
import {readProbeInterface,confirmProbeInterface} from './probe-interface.mjs';
import {readProbeKernel} from './probe-choice.mjs';
import {libraryVault} from './subscription-manager.mjs';
import {guard,onlineCheck,preparePath} from './quality-probe.mjs';
import {startInstance} from './geo-instance.mjs';
import {createRoutedJSON,IPPURE_URL} from './geo-transport.mjs';
import {geoState} from './geolocation.mjs';
import {trustedExit} from './admission.mjs';
import {ChainCampaign} from './chain-campaign.mjs';

const HOUR=3600000,DAY=24*HOUR,INTERVAL=30000,BUDGET=240;
const KEY='ipReputation';

// Use indexed latest observations, never rescore the monitoring windows.
export function candidates(store,now,chainFile=CHAIN_DB){
  const rows=[];
  const g=geoState(store),sources=store.meta('sources')?.nodes??{},online=onlineCheck(store,now);
  if(g.enabled)for(const {key} of store.db.prepare('SELECT key FROM nodes WHERE active=1').all()){
    const {sourceId,configVersion}=sources[key]??{};
    const n={key,sourceId,configVersion,kind:'ordinary'};
    if(!configVersion||!trustedExit(n,g,now)||!online(n))continue;
    const ip=g.results[key].valid.ip;
    if(isIPv4(ip))rows.push({...n,ip});
  }
  if(!chainFile||!existsSync(chainFile))return rows;
  const chain=new ChainStore(chainFile,{readOnly:true});
  try{
    const campaign=new ChainCampaign(chain,{clock:()=>now}),s=campaign.state();
    if(!s?.batchId)return rows;
    const targets=campaign.batch(s.batchId)?.targets.filter(t=>t.backKey)??[];
    const up=onlineCheck(chain,now);
    const exits=campaign.withPolicySnapshot(c=>c.latestExits({targets,state:s}));
    for(const t of targets){
      const e=exits.find(e=>e.key===t.key&&e.version===t.configVersion);
      if(e?.verified&&!e.manualExcluded&&isIPv4(e.ip)&&now>=e.at&&now-e.at<s.settings.exitEveryMs&&up(t))
        rows.push({...campaign.policyNode(t,s),batchId:s.batchId,kind:'chain',ip:e.ip});
    }
  }finally{chain.close();}
  return rows;
}

function validatePath(n,since){
  guard(n,since,(ordinary,chain,now)=>{
    if(!chain){
      const g=geoState(ordinary);
      if(g.enabled&&trustedExit(n,g,now)&&g.results[n.key].valid.ip===n.ip)return;
    }else{
      const campaign=new ChainCampaign(chain),s=campaign.state();
      const t=campaign.batch(s.batchId)?.targets.find(t=>t.key===n.key&&t.configVersion===n.configVersion);
      const e=t&&campaign.latestExits({targets:[t],state:s})[0];
      if(e?.verified&&!e.manualExcluded&&e.ip===n.ip&&now>=e.at&&now-e.at<s.settings.exitEveryMs)return;
    }
    throw Error('EXIT_CHANGED');
  });
}

// The IPPure API describes its caller. Never fall back to the host's network.
export async function queryReputation(n,enabled){
  const since=Date.now();
  const check=()=>{
    if(!enabled())throw Error('DISABLED');
    validatePath(n,since);
  };
  check();
  const route=await readProbeInterface(),kernel=await readProbeKernel(ROOT);
  const path=await preparePath(n,await libraryVault(ROOT).read());
  check();
  const core=await startInstance(path.config,{kernel,interfaceName:route.name});
  try{
    const result=await routedReputation(core,path,check,enabled);
    await confirmProbeInterface(route);
    check();
    return result;
  }finally{await core.close();}
}

export async function routedReputation(core,path,check,enabled){
  const live=(await core.get('/proxies')).proxies;
  const id=live[path.name]?.id;
  if(!id)throw Error('NO_OUTBOUND');
  const get=(url,options)=>url==='/configs'?Promise.resolve({'mixed-port':path.port??core.port}):core.get(url,options);
  const request=createRoutedJSON(get,{kernel:core.kernel,guard:check,reputationOnly:true,authorization:path.authorization??core.authorization});
  return request({name:path.name,id},IPPURE_URL,{},enabled);
}

function parseResult(data,ip,at){
  if(data?.ip!==ip||!Number.isFinite(data.fraudScore)||data.fraudScore<0||data.fraudScore>100)return null;
  const bool=v=>typeof v==='boolean'?v:null;
  return {score:data.fraudScore,at,expires:at+DAY,
    asn:Number.isSafeInteger(data.asn)&&data.asn>0&&data.asn<=4294967295?data.asn:null,
    organization:typeof data.asOrganization==='string'?data.asOrganization.slice(0,120):null,
    residential:bool(data.isResidential),broadcast:bool(data.isBroadcast)};
}
function retryTime(header,now){
  const until=/^\d+$/.test(header)?now+Number(header)*1000:Date.parse(header);
  return Number.isSafeInteger(until)&&until>now?Math.max(now+INTERVAL,until):now+HOUR;
}

// One owner (the Web listener), one in-flight request across both pools.
// Store only the latest normalized result per IP and a rolling request budget.
export class ReputationService{
  constructor(store,{clock=Date.now,query=queryReputation,load=now=>candidates(store,now)}={}){
    Object.assign(this,{store,clock,query,load});
    this.data=store.meta(KEY)??{enabled:false,entries:{},attempts:[],next:0};
    this.generation=0;
  }
  save(){this.store.meta(KEY,this.data);}
  status(){
    const {enabled,entries,blocked,next,attempts}=this.data,now=this.clock();
    const recent=attempts.filter(at=>at>now-DAY);
    return {enabled,blocked:!!blocked,entries:enabled?entries:{},budget:BUDGET,used:recent.length,
      next:Math.max(next,recent.length>=BUDGET?recent[0]+DAY:0)};
  }
  configure(enabled){
    const next={...this.data,enabled};
    if(enabled)next.blocked=false;
    else next.entries={};
    this.store.meta(KEY,next);
    this.generation++;
    Object.assign(this.data,next);
    this.idleUntil=0;
    this.save();
    return this.status();
  }
  start(){
    const run=()=>this.tick().catch(()=>console.error('REPUTATION_UNAVAILABLE'));
    this.timer=setInterval(run,10000);
    this.timer.unref();
    void run();
  }
  async close(){
    clearInterval(this.timer);
    this.closed=true;
    await this.running;
  }
  async tick(){
    const now=this.clock();
    if(this.running||this.closed||!this.data.enabled||now<this.idleUntil||now<this.status().next)return;
    const generation=this.generation;
    const enabled=()=>!this.closed&&this.data.enabled&&generation===this.generation;
    this.running=this.run(enabled);
    try{await this.running;}finally{this.running=null;}
  }
  async run(enabled){
    const rows=await this.load(this.clock());
    if(!enabled())return;
    const now=this.clock(),d=this.data;
    const target=rows.find(({ip})=>{
      const e=d.entries[ip];
      return !(e?.expires>now||e?.retryAt>now);
    });
    if(!target){this.idleUntil=now+300000;return;}
    const {ip}=target;
    d.attempts=d.attempts.filter(t=>t>now-DAY);
    d.attempts.push(now);
    d.next=now+INTERVAL;
    for(const [key,e] of Object.entries(d.entries))if((e.at??e.failedAt)<now-7*DAY)delete d.entries[key];
    this.save();
    let result,error;
    try{result=await this.query(target,enabled);}catch(e){error=e;}
    const at=this.clock();
    d.next=at+INTERVAL;
    // Honor provider controls even if the setting changed while awaiting a response.
    if(error?.geoCode==='http_unauthorized'){
      d.enabled=false;d.blocked=true;d.entries={};
    }else if(error?.geoCode==='http_rate_limited'){
      d.next=retryTime(error.retryAfter,at);
    }else if(enabled()){
      const value=parseResult(result,ip,at);
      d.entries[ip]=value??{...d.entries[ip],failedAt:at,retryAt:at+HOUR,
        error:error?'unavailable':result?.ip!==ip?'mismatch':'invalid'};
    }
    this.save();
  }
}

export async function reputationRequest(service,req,send){
  const reply=(code,body)=>send(code,JSON.stringify(body),{'Content-Type':'application/json; charset=utf-8'});
  if(!service)return reply(503,{error:'REPUTATION_UNAVAILABLE'});
  if(req.method==='GET')return reply(200,service.status());
  if(req.method!=='POST')return reply(405,{error:'METHOD_NOT_ALLOWED'});
  if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')
    return reply(403,{error:'SAME_ORIGIN_JSON_REQUIRED'});
  let body='';
  for await(const chunk of req){body+=chunk;if(body.length>512)return reply(413,{error:'TOO_LARGE'});}
  let input;
  try{input=JSON.parse(body);}catch{}
  if(typeof input?.enabled!=='boolean'||(input.enabled&&input.authorized!==true))
    return reply(400,{error:'INVALID_REPUTATION_SETTINGS'});
  return reply(200,service.configure(input.enabled));
}
