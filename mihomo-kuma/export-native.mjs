import {safeField} from './export-nodes.mjs';
import {isIP} from 'node:net';

const fail=()=>{throw Error('EXPORT_INVALID_FORMAT');};
const fields={DOMAIN:'domain','DOMAIN-SUFFIX':'domain_suffix','DOMAIN-KEYWORD':'domain_keyword','IP-CIDR':'ip_cidr','IP-CIDR6':'ip_cidr'};

function surgeNode(n){
 const parts=[n.type==='http'&&n.tls?'https':n.type,n.server,n.port];
 if(n.type==='ss')parts.push('encrypt-method='+n.cipher);
 if(n.type==='ss'||n.type==='trojan')parts.push('password='+safeField(n.password));
 else if(n.username)parts.push(safeField(n.username),safeField(n.password));
 if(n.sni||n.servername)parts.push('sni='+(n.sni??n.servername));
 return safeField(n.name)+' = '+parts.join(', ');
}
function outbound(n){
 const item={type:({ss:'shadowsocks',socks5:'socks'})[n.type]??n.type,tag:n.name,server:n.server,server_port:n.port};
 if(n.type==='socks5')item.version='5';
 if(n.type==='ss')item.method=n.cipher;
 if(n.type==='vmess')Object.assign(item,{security:n.cipher??'auto',alter_id:n.alterId??0});
 for(const key of ['password','username','uuid'])if(n[key]!==undefined)item[key]=n[key];
 if(n.tls||n.type==='trojan'){
  item.tls={enabled:true};
  if(n.sni||n.servername)item.tls.server_name=n.sni??n.servername;
  if(n.alpn)item.tls.alpn=n.alpn;
 }
 if(n.network==='ws'){
  const ws=n['ws-opts']??{};
  item.transport={type:'ws',path:ws.path??'/',...ws.headers?{headers:ws.headers}:{}};
 }
 return item;
}

export function nativeConfig(plan,built){
 const {groups,definitions,config,rules,format}=plan,surge=format==='surge';
 const issues=built.errors,converted=[];
 const tags=new Set(['DIRECT','REJECT',...groups.map(g=>g.name),...definitions.map(p=>p.name)]);
 if(config.dns||config['sub-rules']||Object.keys(config['rule-providers']??{}).length)
  issues.push('不能等价转换 DNS、子规则或规则集，请先关闭继承或改用离线场景。');
 for(const g of groups){
  if(g.type!=='select')issues.push('只支持手选组，请明确调整策略 · '+g.name);
  if(!g.proxies.length||g.proxies.some(n=>!tags.has(n)||!surge&&n==='REJECT'))issues.push('策略组成员无法映射 · '+g.name);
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
 if(surge){
  try{
   const lines=['[General]','dns-server = system','','[Proxy]',...definitions.map(surgeNode),'','[Proxy Group]',
    ...groups.map(g=>safeField(g.name)+' = select, '+g.proxies.map(safeField).join(', ')),
    '','[Rule]',...converted.map(x=>x.rule.replace(/^MATCH,/,'FINAL,'))];
   return {format,body:lines.join('\n')+'\n'};
  }catch{issues.push('Surge 名称或参数包含保留字符，请修改后重试。');return {format,body:''};}
 }
 const route={rules:[]};
 for(const {value,type,final,target} of converted){
  if(final&&target!=='REJECT'){route.final=target;continue;}
  const match=final?{}:{[fields[type]]:[value]};
  route.rules.push({...match,...target==='REJECT'?{action:'reject'}:{action:'route',outbound:target}});
 }
 const outbounds=[...groups.map(g=>({type:'selector',tag:g.name,outbounds:g.proxies})),
  ...definitions.map(outbound),{type:'direct',tag:'DIRECT'}];
 return {format,body:JSON.stringify({outbounds,route},null,2)+'\n'};
}
export function validateNative(config,output){
 if(output!==config.body||!output)fail();
 if(config.format==='surge'){
  if(!/^\[General\]\n[\s\S]*\n\[Proxy\]\n.+\n[\s\S]*\[Proxy Group\]\n.+\n[\s\S]*\[Rule\]\n[\s\S]*FINAL,[^,\n]+\n$/.test(output))fail();
  return;
 }
 const {outbounds,route}=JSON.parse(output);
 const tags=new Set(outbounds.map(n=>n.tag));
 if(tags.size!==outbounds.length||!route.rules||route.final&&!tags.has(route.final)||
    route.rules.some(r=>r.action!=='reject'&&!tags.has(r.outbound))||
    outbounds.some(n=>n.type==='selector'&&(!n.outbounds.length||n.outbounds.some(t=>!tags.has(t)))))fail();
}
