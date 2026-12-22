import {inspectChain} from './export-chain.mjs';
import {nativeConfig,validateNative} from './export-native.mjs';
import {nodeConfig,validateNodes} from './export-nodes.mjs';
import {yaml} from './subscription-model.mjs';
import {isDeepStrictEqual} from 'node:util';
import {clientFor} from './export-clients.mjs';
import {adaptExport} from './export-validation.mjs';

// Internal only. Secrets are confined to definitions and never spread into preview.
export function exportPlan(built,selection){
 const {settings:s,selected}=selection,client=clientFor(s.target,s.routingMode==='ordinary',s.format);
 const {config,notes}=adaptExport(built.config,client.validator==='concord'?'concord':'mihomo');
 const paths=selected.map(({id,frontKey,backKey,region})=>({
  id,frontKey,backKey,region,name:built.pathNames[id]
 }));
 return {client,ordinary:s.routingMode==='ordinary',free:s.routingMode==='free',format:s.format,paths,definitions:config.proxies,groups:config['proxy-groups'],
  rules:config.rules,dns:config.dns,dependencies:built.dependencies,config,notes};
}
export function encodePlan(plan,built){
 const {client,config,groups,rules}=plan;
 if(!plan.ordinary&&(client.experimental||built.strictChain)){
  try{plan.topology=inspectChain(plan);}
  catch(e){built.errors.push(e.message);return {};}
 }
 if(client.legacy)return config;
 if(client.nodes)return nodeConfig(plan);
 if(client.validator==='mihomo'){
  for(const key of ['mixed-port','allow-lan','bind-address','external-controller','tun','secret','profile'])delete config[key];
  if(client.dns.length===1)delete config.dns;
  built.notes.push({status:'已调整',field:'本地覆写',detail:client.importMode});
  return config;
 }
 if(['sing-box','surge','shadowrocket','loon-conf','qx-conf','xray'].includes(client.validator))return nativeConfig(plan,built);
 const clean={mode:'rule',proxies:plan.definitions,'proxy-groups':groups,rules};
 if(client.validator==='stash'){
  for(const n of clean.proxies){
   if(n.type==='ssh'){n.user=n.username;delete n.username;}
   if(n.type==='hysteria'){
    n['up-speed']=parseInt(n.up,10);n['down-speed']=parseInt(n.down,10);
    delete n.up;delete n.down;
   }
   if(n.type==='mieru')n.transport='tcp';
   if(n.type==='tuic')n.version=5;
   if(n.type==='hysteria2'){n.auth=n.password;delete n.password;}
   if(n.type==='vless'){
    if(n.servername){n.sni=n.servername;delete n.servername;}
    delete n.alterId;delete n.cipher;
    if(n.encryption==='none')delete n.encryption;
   }
  }
  const tags=new Set(['DIRECT','REJECT',...groups.map(g=>g.name),...plan.definitions.map(n=>n.name)]);
  for(const group of groups){
   if(!group.proxies.length||group.proxies.some(n=>!tags.has(n)))built.errors.push('Stash 存在无法映射的组成员');
   if(plan.topology&&['expected-status','lazy','timeout'].some(k=>group[k]!==undefined))
    built.notes.push({status:'已调整',field:group.name,detail:'Stash 使用客户端默认的超时、延迟检测和响应判定，保留检测地址和间隔。'});
   for(const key of ['expected-status','lazy','timeout'])delete group[key];
   if(!client.policies.includes(group.type))built.errors.push('Stash 不支持此策略');
  }
  if(config.dns||config.hosts||config['sub-rules']||Object.keys(config['rule-providers']??{}).length||
     !rules.at(-1)?.startsWith('MATCH,')||rules.some(r=>{
      const parts=r.split(',');
      if(parts.at(-1)==='no-resolve')parts.pop();
      return !/^(DOMAIN(-SUFFIX|-KEYWORD)?|IP-CIDR6?|MATCH),/.test(r)||
       parts.length!==(parts[0]==='MATCH'?2:3)||!tags.has(parts.at(-1));
     }))
   built.errors.push('Stash 子集不支持这些 DNS、规则集或分流语法，请改用内置场景。');
  return clean;
 }
 throw Error('EXPORT_INVALID_FORMAT');
}
export function verifyFormat(config,output,client){
 if(client.experimental&&client.chain&&client.formats[0]!=='clash'&&!config.topology?.edges?.length)throw Error('EXPORT_INVALID_FORMAT');
 if(!client.formats.includes(config.format??'clash'))throw Error('EXPORT_INVALID_FORMAT');
 if(['sing-box','surge','shadowrocket','loon-conf','qx-conf','xray'].includes(client.validator))return validateNative(config,output);
 if(client.nodes)return validateNodes(config,output,client);
 if(client.validator==='stash'){
  if(!isDeepStrictEqual(yaml.parse(output),config)||!config.proxies.length)throw Error('EXPORT_INVALID_FORMAT');
  return;
 }
 throw Error('EXPORT_INVALID_FORMAT');
}
