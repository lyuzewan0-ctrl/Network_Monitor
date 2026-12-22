import {isIP} from 'node:net';
import {domainToASCII} from 'node:url';
import {clientFor} from './export-clients.mjs';

const b64=s=>Buffer.from(s,'utf8').toString('base64');
const escape=encodeURIComponent;
const reject=reason=>{throw Error(reason);};
const text=v=>typeof v==='string'&&v.length>0&&!/[\x00-\x1f\x7f]/.test(v);
const auth=v=>text(v)?v:reject('缺少或无效认证');
const ciphers=['aes-128-gcm','aes-256-gcm','chacha20-ietf-poly1305'];
export function endpoint(p){
 const h=p.server;
 if(!text(h)||!Number.isInteger(p.port)||p.port<1||p.port>65535)reject('端点无效');
 if(isIP(h)===6)return '['+h+']:'+p.port;
 if(!/^[a-z0-9._-]+$/i.test(h)||!domainToASCII(h))reject('主机格式不支持');
 return h+':'+p.port;
}
function keys(obj,allowed){
 if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!allowed.includes(k)))reject('含不支持的连接参数');
}
export function safeField(value){
 if(!text(value)||value.trim()!==value||/[,;#=\[\]"'\\]/.test(value))reject('字段含配置保留字符');
 return value;
}
// Only full Shadowrocket profiles can express these transport attributes.
// Reject ambiguous legacy aliases, unsupported TLS combinations and INI
// separators rather than quietly losing a path, SNI or a Reality parameter.
const fingerprints=['chrome','firefox','safari','ios','android','edge'];
export function rocketOptions(p,chain=false){
 const extra=[],vless=p.type==='vless',ws=p['ws-opts'],reality=p['reality-opts'];
 if(p.udp!==undefined){
  if(typeof p.udp!=='boolean')reject('布尔参数无效');
  if(p.udp)extra.push('udp='+(chain?0:1));
 }
 // Some Clash exporters include inert VMess defaults alongside VLESS.
 // Only accept the explicit, non-encrypting VLESS form with that alias.
 if(vless&&p.cipher!==undefined&&(p.cipher!=='auto'||p.encryption!=='none'||p.alterId!==0))
  reject('VLESS 兼容字段冲突');
 if(vless&&(p.encryption!==undefined&&p.encryption!=='none'||p.alterId!==undefined&&p.alterId!==0))
  reject('VLESS 参数不支持');
 const fp=p['client-fingerprint'];
 if(fp!==undefined){
  if(!p.tls||!fingerprints.includes(fp))reject('TLS 指纹不支持');
  extra.push('client-fingerprint='+fp);
 }
 if(reality!==undefined||p.flow!==undefined){
  if(!vless||!p.tls||!(p.sni||p.servername)||p.flow!=='xtls-rprx-vision'||(p.network??'tcp')!=='tcp')
   reject('Reality 需要标准 VLESS Vision');
  keys(reality,['public-key','short-id']);
  const key=reality['public-key'],id=reality['short-id'];
  if(!text(key)||!/^[-_A-Za-z0-9]{43}$/.test(key)||!text(id)||!/^(?:[0-9a-f]{2}){1,8}$/i.test(id))
   reject('Reality 参数无效');
  extra.push('xtls=2','publicKey='+key,'shortId='+id);
 }
 if(p.network==='ws'){
  if(!['vmess','vless'].includes(p.type))reject('传输层不支持');
  const path=ws?.path??'/',host=ws?.headers?.Host;
  if(!text(path)||!/^\/[a-zA-Z0-9_./%~-]*$/.test(path)||host!==undefined&&(!text(host)||!/^[a-zA-Z0-9._-]+$/.test(host)))
   reject('WS 路径或主机无法安全写入');
  if(p['ws-headers']!==undefined){
   keys(p['ws-headers'],['Host']);
   if(!host||p['ws-headers'].Host!==host)reject('WS 主机参数冲突');
  }
  if(p['ws-path']!==undefined&&p['ws-path']!==path)reject('WS 路径参数冲突');
  extra.push('obfs=websocket','obfs-uri='+path);
  if(host)extra.push('obfs-host='+host);
 }else if(p['ws-headers']!==undefined||p['ws-path']!==undefined)reject('WS 参数无效');
 return extra;
}

// Apply to already ranked combinations only. Never refill from outside the
// review, remove a user-pinned path or drop an entire egress group.
export function rocketSelection(selection,data,s){
 if(s.target!=='shadowrocket'||s.mode!=='follow'||s.routingMode!=='per-back'||!s.guided)return [];
 const client=clientFor(s.target,false);
 const fronts=new Map(Object.values(data.sources).filter(n=>n.kind==='front').flatMap(src=>(src.nodes??[]).map(n=>[n.key,n.config])));
 const skipped=new Map(),required=new Set(selection.selected.map(n=>n.backKey));
 const rows=selection.selected.filter(n=>{
  const p=fronts.get(n.frontKey),fp=p?.['client-fingerprint'];
  const reason=!p||p['dialer-proxy']?null:!client.protocols.includes(p.type)?'前置协议不支持':
   p.type==='vless'&&fp!==undefined&&!fingerprints.includes(fp)?'前置 TLS 指纹不支持':null;
  if(!reason||s.pinFronts.includes(n.frontKey)||s.pinPairs.includes(n.id))return true;
  skipped.set(reason,(skipped.get(reason)??0)+1);return false;
 });
 if(!skipped.size)return [];
 const backs=new Set(rows.map(n=>n.backKey));
 if(backs.size!==required.size)selection.errors.push('部分后置已无可转换的完整路径，请调整选线。禁止替换后置或直接拨号。');
 selection.selected=rows;
 Object.assign(selection.counts,{fronts:new Set(rows.map(n=>n.frontKey)).size,backs:backs.size,pairs:rows.length});
 if([...backs].some(k=>rows.filter(r=>r.backKey===k).length===1))selection.warnings.push('兼容筛选后有后置仅余一条路径，断开时该组不可用。');
 return [...skipped].map(([reason,count])=>({reason,count}));
}
export function checkNode(p,c){
 if(!c.protocols.includes(p.type))reject('协议不支持');
 endpoint(p);
 if(!text(p.name))reject('名称无效');
 const base=['type','name','server','port'],tls=['sni','servername','skip-cert-verify','alpn'];
 const stream=['network','ws-opts'];
 const fields={
  ss:['cipher','password'],http:['username','password','tls',...tls],socks5:['username','password'],
  vmess:['uuid','alterId','cipher','tls',...tls,...stream],vless:['uuid','tls',...tls,...stream],
  trojan:['password',...tls,...stream],hysteria2:['password',...tls]
 };
 const rocket=c.validator==='shadowrocket'&&['vmess','vless'].includes(p.type);
 const extras=rocket?['udp','ws-headers','ws-path','client-fingerprint',...p.type==='vless'?['alterId','cipher','encryption','flow','reality-opts']:[]]:[];
 keys(p,[...base,...fields[p.type],...extras,...(c.validator==='stash'?['udp']:[])]);
 if(rocket)rocketOptions(p);
 for(const k of ['tls','udp','skip-cert-verify'])if(p[k]!==undefined&&typeof p[k]!=='boolean')reject('布尔参数无效');
 if(p['skip-cert-verify'])reject('不转换跳过证书验证的节点');
 if(p.sni&&p.servername&&p.sni!==p.servername)reject('SNI 冲突');
 const sni=p.sni??p.servername;
 if(sni!==undefined&&(!text(sni)||!/^[a-z0-9.-]+$/i.test(sni)))reject('SNI 无效');
 if(p.alpn!==undefined&&(!Array.isArray(p.alpn)||!p.alpn.length||p.alpn.some(v=>!['h2','http/1.1','h3'].includes(v))))reject('ALPN 不支持');
 if((p.alpn||sni)&&!p.tls&&!['trojan','hysteria2'].includes(p.type))reject('TLS 参数冲突');
 if(p.network!==undefined&&!['tcp','ws'].includes(p.network)||p['ws-opts']&&p.network!=='ws')reject('传输层不支持');
 if(p.network==='ws'){
  const ws=p['ws-opts']??{};
  keys(ws,['path','headers']);keys(ws.headers??{},['Host']);
  if(ws.path!==undefined&&(!text(ws.path)||!ws.path.startsWith('/'))||ws.headers&&!text(ws.headers.Host))reject('WS 参数无效');
 }
 if(['trojan','hysteria2','ss'].includes(p.type))auth(p.password);
 if(p.type==='ss'&&!ciphers.includes(p.cipher))reject('SS 加密方式不支持');
 if(['vless','vmess'].includes(p.type)&&!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(p.uuid))reject('UUID 格式无效');
 if(p.type==='vmess'&&(!Number.isInteger(p.alterId??0)||(p.alterId??0)<0||
    !['auto','aes-128-gcm','chacha20-poly1305','none'].includes(p.cipher??'auto')))reject('VMess 参数不支持');
 if(['http','socks5'].includes(p.type)&&(p.username!==undefined||p.password!==undefined)){auth(p.username);auth(p.password);}
}
export function uri(p){
 const server=endpoint(p),tag='#'+escape(p.name),ws=p['ws-opts']??{},host=ws.headers?.Host??'';
 const net=p.network??'tcp',sni=p.sni??p.servername,alpn=p.alpn?.join(',');
 if(p.type==='ss')return 'ss://'+Buffer.from(p.cipher+':'+p.password).toString('base64url')+'@'+server+tag;
 if(p.type==='vmess')return 'vmess://'+b64(JSON.stringify({v:'2',ps:p.name,add:p.server,port:String(p.port),id:p.uuid,
  aid:String(p.alterId??0),scy:p.cipher??'auto',net,type:'none',host,path:ws.path??'',tls:p.tls?'tls':'',sni:sni??'',alpn:alpn??''}));
 if(['http','socks5'].includes(p.type)){
  if(sni||alpn)reject('此 URI 无法表示自定义 TLS 参数');
  return (p.tls?'https':p.type)+'://'+(p.username?escape(p.username)+':'+escape(p.password)+'@':'')+server+tag;
 }
 const query=new URLSearchParams();
 if(p.type!=='hysteria2'){
  query.set('type',net);query.set('security',p.type==='trojan'||p.tls?'tls':'none');
  if(p.type==='vless')query.set('encryption','none');
  if(net==='ws'){query.set('path',ws.path??'/');if(host)query.set('host',host);}
 }
 if(sni)query.set('sni',sni);
 if(alpn)query.set('alpn',alpn);
 return p.type+'://'+escape(p.uuid??p.password)+'@'+server+(query.size?'?'+query.toString().replaceAll('+','%20'):'')+tag;
}
export function selectCompatible(selection,data){
 const s=selection.settings,c=clientFor(s.target,true,s.format);
 if(c.legacy||c.validator==='mihomo')return [];
 const nodes=new Map(Object.values(data.sources).filter(n=>n.kind==='front').flatMap(n=>n.nodes??[]).map(n=>[n.key,n.config]));
 const skipped=new Map();
 selection.selected=selection.selected.filter(row=>{
  try{
   const p=nodes.get(row.id);
   checkNode(p,c);
   if(c.validator==='uri')uri(p);
   if(c.validator==='xray'&&p.type==='vmess'&&p.alterId)reject('VMess 仅支持 AEAD');
   if(['surge','loon','qx','shadowrocket','loon-conf','qx-conf'].includes(c.validator)){
    if(p.network==='ws'&&c.validator!=='shadowrocket'||p.alpn)reject('此客户端不支持当前传输参数');
    for(const field of [p.password,p.username,...['loon','qx','surge'].includes(c.validator)?[row.name]:[]])if(field!==undefined)safeField(field);
   }
   return true;
  }catch(e){
   const reason=/^[\u4e00-\u9fff A-Za-z]+$/.test(e.message)?e.message:'参数无法转换';
   skipped.set(reason,(skipped.get(reason)??0)+1);
   if(row.pinned||s.pinFronts.includes(row.id)||s.manualNodes.includes(row.id))selection.errors.push('固定或指定节点无法转换，请检查协议和参数。');
   return false;
  }
 });
 selection.counts.nodes=selection.selected.length;
 selection.counts.regions=new Set(selection.selected.map(n=>n.region)).size;
 if(!selection.selected.length)selection.errors.push('没有可用的兼容节点。');
 return [...skipped].map(([reason,count])=>({reason,count}));
}
export function resource(p,format){
 const sni=p.sni??p.servername;
 if(format==='loon'){
  const fields=[p.type==='ss'?'Shadowsocks':'Trojan',p.server,p.port];
  if(p.type==='ss')fields.push(p.cipher);
  fields.push('"'+safeField(p.password)+'"');
  if(p.type==='trojan')fields.push('transport=tcp','skip-cert-verify=false');
  if(sni)fields.push('sni='+sni);
  return safeField(p.name)+' = '+fields.join(',');
 }
 if(format==='qx'){
  const fields=[(p.type==='ss'?'shadowsocks':p.type)+'='+endpoint(p)];
  if(p.cipher)fields.push('method='+p.cipher);
  if(p.username)fields.push('username='+safeField(p.username));
  if(p.password)fields.push('password='+safeField(p.password));
  if(p.type==='trojan'||p.tls)fields.push('over-tls=true','tls-verification=true');
  if(sni)fields.push('tls-host='+sni);
  fields.push('tag='+safeField(p.name));
  return fields.join(', ');
 }
 return uri(p);
}
export function nodeConfig(plan){
 const lines=plan.definitions.map(p=>resource(p,plan.format)),body=lines.join('\n');
 return {format:plan.format,body:plan.format==='base64'?b64(body):body+'\n'};
}
export function validateNodes(config,output){
 if(config.body!==output)reject('EXPORT_INVALID_RECORD');
 const raw=config.format==='base64'?Buffer.from(output,'base64').toString():output.trimEnd();
 if(!raw||config.format==='base64'&&b64(raw)!==output)reject('EXPORT_INVALID_RECORD');
 for(const line of raw.split('\n')){
  if(config.format==='loon'){
   if(!/^.+ = (Shadowsocks|Trojan),[^,]+,\d+,/.test(line))reject('EXPORT_INVALID_RECORD');
   continue;
  }
  if(config.format==='qx'){
   if(!/^(shadowsocks|trojan|http|socks5)=[^,]+:\d+, .*tag=[^,]+$/.test(line))reject('EXPORT_INVALID_RECORD');
   continue;
  }
  if(!/^(ss|vmess|vless|trojan|http|https|socks5|hysteria2):\/\/\S+$/.test(line))reject('EXPORT_INVALID_RECORD');
  if(line.startsWith('vmess://')){
   const v=JSON.parse(Buffer.from(line.slice(8),'base64'));
   if(!v.add||!v.id||!v.ps)reject('EXPORT_INVALID_RECORD');
  }else if(!new URL(line).hostname||!new URL(line).hash)reject('EXPORT_INVALID_RECORD');
 }
}
