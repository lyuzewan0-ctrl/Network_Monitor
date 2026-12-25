import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {connections} from './local.mjs';
import {followGroup,resolveChoice} from './chain-follow.mjs';
import {MAX_CHAIN_TARGETS} from './pool-capacity.mjs';

const HOUR=3600000;
export function preferences(value,backs,old){
  const bad=()=>{throw Error('INVALID_CHAIN_SETTINGS');};
  const integer=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
  if(!value||typeof value!=='object'||Array.isArray(value))bad();
  const {enabled,client='manual',budget=45,explore=0,items=[]}=value;
  if(typeof enabled!=='boolean'||!['manual','verge','flclash'].includes(client)||
    !integer(budget,1,MAX_CHAIN_TARGETS)||!integer(explore,0,budget-1)||
    !Array.isArray(items)||items.length>MAX_CHAIN_TARGETS||enabled&&client==='manual'&&!items.length)bad();
  const available=new Set([...backs,...(old?.items??[])].map(n=>n.key)),seen=new Set();
  const clean=items.map(item=>{
    const {key,weight,min}=item??{};
    if(!available.has(key)||seen.has(key)||!integer(weight,1,5)||!integer(min,1,budget))bad();
    seen.add(key);
    return {key,weight,min};
  });
  if(clean.reduce((n,i)=>n+i.min,explore)>budget)bad();
  return {enabled,client,followGroup:followGroup(value.followGroup,client),budget,explore,items:clean};
}

export function selectedBack(proxies,backs,group,match){
  return resolveChoice(proxies,backs,group,match).key;
}

async function flclash(path){
  // Only local, explicitly configured controllers. No redirects, proxy or
  // credentials in dashboard requests, saved settings, diagnostics or logs.
  const {port,secret}=JSON.parse((await readFile(new URL('./runtime/flclash-controller.json',import.meta.url),'utf8')).replace(/^\uFEFF/,''));
  if(!Number.isInteger(port)||port<1||port>65535||typeof secret!=='string'||!secret)throw Error('CLIENT_CONFIG');
  return new Promise((resolve,reject)=>{
    const req=http.get({host:'127.0.0.1',port,path,agent:false,headers:{Authorization:'Bearer '+secret}},res=>{
      const parts=[];let size=0;
      res.on('error',reject);
      res.on('data',chunk=>{size+=chunk.length;if(size>16*1024*1024)req.destroy(Error('CLIENT_SIZE'));else parts.push(chunk);});
      res.on('end',()=>{
        try{if(res.statusCode!==200)throw Error('CLIENT_STATUS');resolve(JSON.parse(Buffer.concat(parts)));}
        catch(e){reject(e);}
      });
    });
    const timer=setTimeout(()=>req.destroy(Error('CLIENT_TIMEOUT')),2500);
    req.on('close',()=>clearTimeout(timer));req.on('error',reject);
  });
}

export async function readClientChoice(state,backs){
  const pref=state.settings.preferences;
  if(!pref?.enabled||pref.client==='manual')return;
  try{
    const get=pref.client==='verge'?(await connections()).get:flclash;
    const [data,rules]=await Promise.all([get('/proxies',2500),pref.followGroup?null:get('/rules',2500).catch(()=>null)]);
    const match=rules?.rules?.find(r=>/^match$/i.test(r.type))?.proxy;
    const choice=resolveChoice(data.proxies,backs,pref.followGroup,match);
    return {client:pref.client,requested:pref.followGroup,...choice,status:choice.key?'observing':'unmatched'};
  }catch{return {client:pref.client,requested:pref.followGroup,status:'offline'};}
}

// Accumulate only consecutive observations. Hour buckets bound persistent
// history without counting sleep, outages or brief switches as usage.
export function trackChoice(previous,choice,now){
  const {client,key,status}=choice;
  const old=previous?.client===client&&(previous.requested??'')===(choice.requested??'')?previous:{};
  const continuous=key&&old.key===key&&now>=old.at&&now-old.at<=150000;
  const since=continuous?old.since:now;
  const hour=Math.floor(now/HOUR);
  const buckets=(old.buckets??[]).filter(b=>b.hour>hour-168);
  const active=key&&now-since>=900000;
  if(active){
    let row=buckets.find(b=>b.hour===hour&&b.key===key);
    if(!row){row={hour,key,ms:0};buckets.push(row);}
    row.ms+=now-(old.status==='active'?old.at:since);
  }
  const totals=new Map();
  for(const b of buckets)totals.set(b.key,(totals.get(b.key)??0)+b.ms);
  const ranked=[...totals].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  const recent=ranked.slice(0,5).map(([k,ms])=>({key:k,weight:Math.ceil(5*ms/ranked[0][1]),min:1}));
  return {client,key,since,at:now,requested:choice.requested,group:choice.group,options:choice.options??old.options,status:active?'active':status,buckets,
    recent:active?recent:old.recent??[],lastActive:active?key:old.lastActive};
}

export function quotas(pref,available,follow,exploring=[]){
  const pool=new Set(available),items=pref.items.filter(n=>pool.has(n.key)).map(n=>({...n,kind:'manual'}));
  let free=pref.budget-pref.explore-items.reduce((s,n)=>s+n.min,0);
  if(pref.client!=='manual'&&follow?.client===pref.client){
    for(const n of follow.recent){
      if(!pool.has(n.key))continue;
      const match=items.find(i=>i.key===n.key);
      if(match)match.weight+=n.weight;
      else if(free>0){items.push({...n,kind:'client'});free--;}
    }
  }
  if(!items.length)return [];
  const other=[...new Set([...exploring,...available])].filter(k=>pool.has(k)&&!items.some(n=>n.key===k)).slice(0,Math.min(pref.explore,3));
  if(!other.length)free+=pref.explore;
  for(const item of items)item.count=item.min;
  // Skip complete weighted cycles. The loop below handles ties in the
  // original order, even with a very large legacy allocation.
  if(free>0){
    const budget=free+items.reduce((sum,i)=>sum+i.count,0);
    const at=level=>items.reduce((sum,i)=>sum+Math.max(i.min,level*i.weight),0);
    let low=0,high=budget;
    while(low<high){
      const mid=low+Math.ceil((high-low)/2);
      if(at(mid)<=budget)low=mid;
      else high=mid-1;
    }
    for(const item of items)item.count=Math.max(item.min,low*item.weight);
    free=budget-at(low);
  }
  while(free-->0){
    const next=items.reduce((a,b)=>(a.count+1)*b.weight<=(b.count+1)*a.weight?a:b);
    next.count++;
  }
  return items.concat(other.map((key,i)=>({key,kind:'explore',count:Math.floor(pref.explore/other.length)+Number(i<pref.explore%other.length)})));
}
