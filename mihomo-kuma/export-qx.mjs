import {resource,safeField,verifyQxRow} from './export-nodes.mjs';

const kinds={DOMAIN:'host','DOMAIN-SUFFIX':'host-suffix','DOMAIN-KEYWORD':'host-keyword',
 'IP-CIDR':'ip-cidr','IP-CIDR6':'ip6-cidr',MATCH:'final'};
const fail=()=>{throw Error('EXPORT_INVALID_FORMAT');};
const policy=name=>['REJECT','DIRECT'].includes(name)?name.toLowerCase():safeField(name);

export function qxConfig({definitions,groups,format},rules,issues){
 try{
  const names=new Set(['direct','reject','proxy','reject-drop','reject-tinygif']);
  for(const {name} of [...definitions,...groups]){
   const key=safeField(name).normalize('NFKC').toLowerCase();
   if(names.has(key)||/[\u2028\u2029]/.test(key))fail();
   names.add(key);
  }
  const lines=['[general]','fallback_udp_policy = reject','','[policy]',
   ...groups.map(g=>'static = '+[g.name,...g.proxies.map(policy)].join(', ')),
   '','[server_local]',...definitions.map(n=>resource(n,'qx')),'','[filter_local]',
   ...rules.map(({type,value,final,target})=>[kinds[type],...final?[]:[value],policy(target)].join(', '))];
  return {format,body:lines.join('\n')+'\n'};
 }catch{
  issues.push('Quantumult X 存在保留名称或无法转义的字段。');
  return {format,body:''};
 }
}
export function validateQx(output){
 const [general,groups,nodes,rules,...extra]=output.trim().split(/\n\n\[(?:policy|server_local|filter_local)\]\n/);
 if(extra.length||!rules||general!=='[general]\nfallback_udp_policy = reject'||
    !output.includes('[policy]\n'+groups+'\n\n[server_local]\n'+nodes+'\n\n[filter_local]'))fail();
 const names=new Set(['direct','reject']);
 for(const node of nodes.split('\n')){
  verifyQxRow(node);
  const name=node.match(/^(?:http|socks5|trojan|shadowsocks|mieru|anytls|vmess|vless|hysteria2)=.+, tag=([^,]+)$/)?.[1];
  if(!name||names.has(name))fail();
  names.add(name);
 }
 const refs=[];
 for(const group of groups.split('\n')){
  if(!group.startsWith('static = '))fail();
  const [key,...members]=group.slice(9).split(', ');
  if(!key||names.has(key)||!members.length)fail();
  names.add(key);refs.push(...members);
 }
 const list=rules.split('\n');
 for(const [i,line] of list.entries()){
  const parts=line.split(', '),final=parts[0]==='final';
  if(!Object.values(kinds).includes(parts[0])||final!==(i===list.length-1)||parts.length!==(final?2:3))fail();
  refs.push(parts.at(-1));
 }
 if(refs.some(k=>!names.has(k)))fail();
}
