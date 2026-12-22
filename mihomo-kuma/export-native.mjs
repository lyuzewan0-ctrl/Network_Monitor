import {iniConfig,validateIni} from './export-ini.mjs';
import {xrayConfig,validateXray} from './export-xray.mjs';
import {qxConfig,validateQx} from './export-qx.mjs';
import {isIP} from 'node:net';

const fail=()=>{throw Error('EXPORT_INVALID_FORMAT');};
const fields={DOMAIN:'domain','DOMAIN-SUFFIX':'domain_suffix','DOMAIN-KEYWORD':'domain_keyword','IP-CIDR':'ip_cidr','IP-CIDR6':'ip_cidr'};

function outbound(n){
 const item={type:({ss:'shadowsocks',socks5:'socks'})[n.type]??n.type,tag:n.name,server:n.server,server_port:n.port};
 if(n['dialer-proxy'])item.detour=n['dialer-proxy'];
 if(n.udp!==undefined&&['vmess','vless','trojan','ss','tuic','hysteria','hysteria2'].includes(n.type))
  item.network=n.udp?['tcp','udp']:'tcp';
 if(n.type==='socks5')item.version='5';
 if(n.type==='ss')item.method=n.cipher;
 if(n.type==='vmess')Object.assign(item,{security:n.cipher??'auto',alter_id:n.alterId??0});
 for(const key of ['password','username','uuid'])if(n[key]!==undefined&&!(key==='username'&&n.type==='ssh'))item[key]=n[key];
 if(n.type==='hysteria')Object.assign(item,{auth_str:n['auth-str'],up_mbps:parseInt(n.up,10),down_mbps:parseInt(n.down,10)});
 if(n.type==='ssh')Object.assign(item,{user:n.username,host_key:n['host-key']});
 if(n.flow)item.flow=n.flow;
 if(n.tls||['trojan','tuic','hysteria','hysteria2','anytls'].includes(n.type)){
  item.tls={enabled:true};
  if(n.sni||n.servername)item.tls.server_name=n.sni??n.servername;
  if(n.alpn)item.tls.alpn=n.alpn;
  if(n['client-fingerprint'])item.tls.utls={enabled:true,fingerprint:n['client-fingerprint']};
  if(n.flow)item.tls.reality={enabled:true,public_key:n['reality-opts']['public-key'],short_id:n['reality-opts']['short-id']};
 }
 if(n.network==='grpc')item.transport={type:'grpc',service_name:n['grpc-opts']['grpc-service-name']};
 if(n.network==='ws'){
  const ws=n['ws-opts']??{};
  item.transport={type:'ws',path:ws.path??'/',...ws.headers?{headers:ws.headers}:{}};
 }
 return item;
}

export function nativeConfig(plan,built){
 const {groups,definitions,config,rules,format,topology}=plan;

 const ini=format!=='sing-box';
 const issues=built.errors,converted=[];
 const tags=new Set(['DIRECT','REJECT',...groups.map(g=>g.name),...definitions.map(p=>p.name)]);
 if(config.dns||config['sub-rules']||Object.keys(config['rule-providers']??{}).length)
  issues.push('不能等价转换 DNS、子规则或规则集，请先关闭继承或改用离线场景。');
 for(const g of groups){
  if(!plan.client.policies.includes(g.type))issues.push('只支持手选组，请明确调整策略 · '+g.name);
  if(!g.proxies.length||g.proxies.some(n=>!tags.has(n)||!ini&&n==='REJECT'))issues.push('策略组成员无法映射 · '+g.name);
 }
 for(const [index,rule]of rules.entries()){
  const parts=rule.split(','),noResolve=parts.at(-1)==='no-resolve';
  if(noResolve)parts.pop();
  const [type,value]=parts,target=parts.at(-1),final=type==='MATCH';
  const ip=type.startsWith('IP-CIDR');
  const [addr,mask]=value?.split('/')??[];
  if(!tags.has(target)||parts.length!==(final?2:3)||final&&index!==rules.length-1||
    !final&&(!Object.hasOwn(fields,type)||!value||/[\s;#=\[\]]/.test(value))||noResolve&&!ip||
    ip&&(!/^\d+$/.test(mask)||isIP(addr)!==(type==='IP-CIDR'?4:6)||+mask>(type==='IP-CIDR'?32:128)||value.split('/').length!==2)){
    issues.push('第 '+(index+1)+' 条规则不在可等价转换的范围内');continue;
  }
  converted.push({type,value,final,target,rule});
 }
 if(!converted.at(-1)?.final)issues.push('请在最后一条规则明确指定兜底出口。');
 if(format==='qx-conf')return qxConfig(plan,converted,issues);
 if(format==='xray')return xrayConfig(plan,converted,issues);
 if(ini){
  try{return iniConfig(plan,converted);}
  catch{issues.push('名称、连接参数或策略无法安全写入原生配置。检查保留字符和整秒超时。');return {format,body:''};}
 }
 const route={rules:topology?[{network:'udp',action:'reject'}]:[]};
 for(const {value,type,final,target} of converted){
  if(final&&target!=='REJECT'){route.final=target;continue;}
  const match=final?{}:{[fields[type]]:[value]};
  route.rules.push({...match,...target==='REJECT'?{action:'reject'}:{action:'route',outbound:target}});
 }
 // An omitted final falls back to the first outbound. Never put the raw
 // entry selector first, including when the final action is reject.
 const ordered=topology?.viaGroup?groups.filter(g=>g.name!==topology.viaGroup).concat(groups.filter(g=>g.name===topology.viaGroup)):groups;
 const outbounds=[...ordered.map(g=>({type:'selector',tag:g.name,outbounds:g.proxies})),
  ...definitions.map(outbound),...topology?[]:[{type:'direct',tag:'DIRECT'}]];
 return {format,...topology?{topology}:{},body:JSON.stringify({outbounds,route},null,2)+'\n'};
}
export function validateNative(config,output){
 if(output!==config.body||!output)fail();
 if(config.format==='qx-conf')return validateQx(output);
 if(config.format==='xray')return validateXray(JSON.parse(output),!!config.topology);
 if(config.format!=='sing-box')return validateIni(config,output);
 const {outbounds,route}=JSON.parse(output);
 for(const n of outbounds){
  if(['anytls','hysteria','hysteria2','tuic'].includes(n.type)&&(!n.tls?.enabled||n.tls.insecure||
    !(n.type==='hysteria'?n.auth_str:n.password)||n.type==='tuic'&&!n.uuid))fail();
  if(n.type==='ssh'&&(!n.user||!n.password||!n.host_key?.length))fail();
  if(n.transport?.type==='grpc'&&!n.transport.service_name)fail();
  if(n.flow&&(!n.tls?.reality?.enabled||!n.tls.reality.public_key||!n.tls.reality.short_id||!n.tls.utls?.fingerprint))fail();
 }
 const tags=new Set(outbounds.map(n=>n.tag));
 if(config.topology){
  const {edges,viaGroup}=config.topology;
  const paths=new Set(edges.map(([name])=>name));
  const valid=name=>paths.has(name)||name!==viaGroup&&outbounds.some(n=>n.type==='selector'&&n.tag===name);
  if(!paths.size||!valid(outbounds[0]?.tag)||!route.final&&route.rules.at(-1)?.action!=='reject'||
    route.rules[0]?.network!=='udp'||route.rules[0]?.action!=='reject'||outbounds.some(n=>n.type==='direct')||
    edges.some(([exit,via])=>!tags.has(via)||via===exit||paths.has(via)||outbounds.find(n=>n.tag===exit)?.detour!==via)||
    outbounds.some(n=>n.type==='selector'&&n.tag!==viaGroup&&n.outbounds.some(t=>!valid(t)))||
    route.final&&!valid(route.final)||route.rules.some(r=>r.action!=='reject'&&!valid(r.outbound)))fail();
 }
 if(tags.size!==outbounds.length||!route.rules||route.final&&!tags.has(route.final)||
    route.rules.some(r=>r.action!=='reject'&&!tags.has(r.outbound))||
    outbounds.some(n=>n.type==='selector'&&(!n.outbounds.length||n.outbounds.some(t=>!tags.has(t)))))fail();
}
