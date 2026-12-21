import {nativeConfig,validateNative} from './export-native.mjs';
import {nodeConfig,validateNodes} from './export-nodes.mjs';
import {yaml} from './subscription-model.mjs';
import {isDeepStrictEqual} from 'node:util';
import {clientFor} from './export-clients.mjs';
import {adaptExport} from './export-validation.mjs';

// Internal only. Secrets are confined to definitions and never spread into preview.
export function exportPlan(built,selection){
 const {settings:s,selected}=selection,client=clientFor(s.target);
 const {config,notes}=adaptExport(built.config,client.validator==='concord'?'concord':'mihomo');
 const paths=selected.map(({id,frontKey,backKey,region})=>({
  id,frontKey,backKey,region,name:built.pathNames[id]
 }));
 return {client,format:s.format,paths,definitions:config.proxies,groups:config['proxy-groups'],
  rules:config.rules,dns:config.dns,dependencies:built.dependencies,config,notes};
}
export function encodePlan(plan,built){
 const {client,config,groups,rules}=plan;
 if(client.legacy)return config;
 if(client.nodes)return nodeConfig(plan);
 if(client.validator==='mihomo'){
  for(const key of ['mixed-port','allow-lan','bind-address','external-controller','tun','secret','profile'])delete config[key];
  if(client.dns.length===1)delete config.dns;
  built.notes.push({status:'已调整',field:'本地覆写',detail:client.importMode});
  return config;
 }
 if(['sing-box','surge'].includes(client.validator))return nativeConfig(plan,built);
 const clean={mode:'rule',proxies:plan.definitions,'proxy-groups':groups,rules};
 if(client.validator==='stash'){
  const tags=new Set(['DIRECT','REJECT',...groups.map(g=>g.name),...plan.definitions.map(n=>n.name)]);
  for(const group of groups){
   if(!group.proxies.length||group.proxies.some(n=>!tags.has(n)))built.errors.push('Stash 存在无法映射的组成员');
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
 if(!client.formats.includes(config.format??'clash'))throw Error('EXPORT_INVALID_FORMAT');
 if(['sing-box','surge'].includes(client.validator))return validateNative(config,output);
 if(client.nodes)return validateNodes(config,output);
 if(client.validator==='stash'){
  if(!isDeepStrictEqual(yaml.parse(output),config)||!config.proxies.length)throw Error('EXPORT_INVALID_FORMAT');
  return;
 }
 throw Error('EXPORT_INVALID_FORMAT');
}
