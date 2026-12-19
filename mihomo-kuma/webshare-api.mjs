import {isIPv4} from 'node:net';
import {webshareListURL,downloadIndependent} from '../shared/download.mjs';
import {SourceVault} from './source-vault.mjs';

export const usesWebshareAPI=s=>s.kind==='back'&&s.url===webshareListURL;
export const webshareVault=root=>new SourceVault(root,'webshare-api');

export async function readWebshareKey(root,id){
 const saved=await webshareVault(root).read().catch(()=>null);
 if(!saved?.key||saved.sourceId!==id)throw Error('SUBSCRIPTION_WEBSHARE_AUTH');
 return saved.key;
}

// Rebuild each page locally. Neither the credential nor the request is ever
// forwarded to a URL supplied in a response. Only publish complete snapshots.
export async function webshareRecords(key,download=(url,key)=>downloadIndependent(url,0,false,key)){
 const fail=()=>{throw Error('SUBSCRIPTION_WEBSHARE_RESPONSE');};
 let count,bytes=0;
 const seen=new Set(),records=[];
 for(let page=1;page<=100;page++){
  const raw=await download(new URL(webshareListURL+'&page='+page+'&page_size=100'),key);
  bytes+=raw.length;
  if(bytes>5*1024*1024)throw Error('SUBSCRIPTION_WEBSHARE_SIZE');
  let d;
  try{d=JSON.parse(raw.toString());}catch{fail();}
  if(!Number.isSafeInteger(d?.count)||d.count<1||d.count>10000||
    (page>1&&d.count!==count)||!Array.isArray(d.results)||!d.results.length||
    d.results.length>100||!(d.next===null||typeof d.next==='string'&&d.next))fail();
  count=d.count;
  for(const row of d.results){
   const {proxy_address:server,port,username,password,valid}=row??{};
   if(typeof server!=='string'||!isIPv4(server)||!Number.isInteger(port)||port<1||port>65535||
     typeof username!=='string'||!username||/[:\s\x00-\x1f\x7f]/.test(username)||
     typeof password!=='string'||!password||/[\x00-\x1f\x7f]/.test(password)||
     typeof valid!=='boolean'||seen.has(server))fail();
   seen.add(server);
   if(valid)records.push({server,port,username,password});
  }
  if(seen.size>count||!!d.next!==(seen.size<count))fail();
  if(!d.next){
   if(!records.length)throw Error('SUBSCRIPTION_NO_DIRECT_NODES');
   return records;
  }
 }
 fail();
}
