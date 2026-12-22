// Offline, synthetic parser probes only. No requests to the proxy endpoints.
import {validateExport} from '../mihomo-kuma/export-validation.mjs';
import {TYPES} from '../mihomo-kuma/subscription-model.mjs';
import {clientFor,TARGETS} from '../mihomo-kuma/export-clients.mjs';
import {resolve} from 'node:path';
const password='synthetic-password',uuid='12345678-1234-1234-1234-123456789abc';
const fixtures={
 http:{},socks5:{},ss:{cipher:'aes-128-gcm',password},
 ssr:{cipher:'aes-256-cfb',password,protocol:'auth_aes128_md5',obfs:'tls1.2_ticket_auth','obfs-param':'test.invalid'},
 vmess:{uuid,cipher:'auto',alterId:0},vless:{uuid},trojan:{password},snell:{psk:password,version:4},
 anytls:{password},mieru:{username:'local',password,transport:'TCP'},
 ssh:{username:'local',password,'host-key':['ssh-ed25519 '+Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020','hex'),Buffer.alloc(32,4)]).toString('base64')]},
 hysteria:{protocol:'udp','auth-str':password,up:'12 Mbps',down:'50 Mbps'},hysteria2:{password},tuic:{uuid,password,alpn:['h3']},
 wireguard:{ip:'10.0.0.2','private-key':Buffer.alloc(32,1).toString('base64'),'public-key':Buffer.alloc(32,2).toString('base64')}
};
for(const id of TARGETS){
 const base=clientFor(id),chain=clientFor(id,false);
 const list=c=>c.formats.join('/')+' '+c.protocols.join(',');
 console.log(id,list(base),base.native?list(base.native):'',chain.chain?list(chain)+' front-only '+(chain.frontOnly??[]).join(','):'no chain');
}
for(const target of ['mihomo','concord']){
 for(const type of TYPES){
  if(!fixtures[type])throw Error('Missing fixture for '+type);
  const node={name:'local',server:'127.0.0.1',port:2443,type,...fixtures[type]};
  const results=[];
  for(const role of ['ordinary','front','back']){
   const peer={type:'http',name:'peer',server:'127.0.0.1',port:2444};
   const proxies=role==='ordinary'?[node]:role==='front'?[node,{...peer,'dialer-proxy':'local'}]:[peer,{...node,'dialer-proxy':'peer'}];
   try{
    await validateExport({proxies,rules:['MATCH,'+proxies.at(-1).name]},resolve(import.meta.dirname,'../mihomo-kuma'),{target,assetRoots:[]});
    results.push('ok');
   }catch(err){
    if(err.message!=='EXPORT_KERNEL_INCOMPATIBLE')throw err;
    results.push('rejected');
   }
  }
  console.log(target,type,...results);
 }
}
