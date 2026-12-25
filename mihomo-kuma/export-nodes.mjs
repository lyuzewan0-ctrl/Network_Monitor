import {isIP} from 'node:net';
import {domainToASCII} from 'node:url';


const b64=s=>Buffer.from(s,'utf8').toString('base64');
const escape=encodeURIComponent;
const reject=(reason,code,category)=>{throw Object.assign(Error(reason),{code,category});};
const text=v=>typeof v==='string'&&v.length>0&&v.isWellFormed()&&!/[\x00-\x1f\x7f\u2028\u2029]/.test(v);
const auth=v=>text(v)?v:reject('缺少或无效认证');
const ciphers=['aes-128-gcm','aes-256-gcm','chacha20-ietf-poly1305'];
export function endpoint(p){
 const h=p.server;
 if(!text(h)||!Number.isInteger(p.port)||p.port<1||p.port>65535)reject('端点无效');
 if(isIP(h)===6)return '['+h+']:'+p.port;
 if(!/^[a-z0-9._-]+$/i.test(h)||!domainToASCII(h))reject('主机格式不支持',undefined,'exporter');
 return h+':'+p.port;
}
function keys(obj,allowed){
 if(!obj||typeof obj!=='object'||Array.isArray(obj))reject('连接参数结构无效');
 const unknown=Object.keys(obj).filter(k=>!allowed.includes(k));
 if(!unknown.length)return;
 const labels={plugin:'插件',udp:'UDP',tls:'TLS','port-range':'端口范围',ports:'端口跳跃',smux:'复用',
  'client-fingerprint':'TLS 指纹','grpc-opts':'gRPC','reality-opts':'Reality',multiplexing:'复用',obfs:'混淆',
  'handshake-mode':'握手模式','traffic-pattern':'流量模式',alpn:'ALPN'};
 const key=unknown.find(k=>Object.hasOwn(labels,k));
 reject(key?'当前格式尚未实现此字段 '+labels[key]:'含不支持的连接参数',undefined,'exporter');
}
export function safeField(value){
 if(!text(value)||value.trim()!==value||/[,;#=\[\]"'\\]/.test(value))reject('字段含配置保留字符');
 return value;
}
// Validate common VMess/VLESS aliases before encoding per-client fields.
// Reject ambiguous legacy aliases, unsupported TLS combinations and INI
// separators rather than quietly losing a path, SNI or a Reality parameter.
const fingerprints=['chrome','firefox','safari','ios','android','edge'];
export function rocketOptions(p,chain=false,ini=true){
 const extra=[],vless=p.type==='vless',ws=p['ws-opts'],reality=p['reality-opts'];
 if(p.udp!==undefined){
  if(typeof p.udp!=='boolean')reject('布尔参数无效');
  extra.push('udp='+(!chain&&p.udp?1:0));
 }
 // Some Clash exporters include inert VMess defaults alongside VLESS.
 // Only accept the explicit, non-encrypting VLESS form with that alias.
 if(vless&&p.cipher!==undefined&&(p.cipher!=='auto'||p.encryption!=='none'||p.alterId!==0))
  reject('VLESS 兼容字段冲突');
 if(vless&&(p.encryption!==undefined&&p.encryption!=='none'||p.alterId!==undefined&&p.alterId!==0))
  reject('VLESS 参数不支持');
 const fp=p['client-fingerprint'];
 if(fp!==undefined){
  if(!p.tls||!fingerprints.includes(fp))reject('TLS 指纹不支持','FINGERPRINT_UNSUPPORTED');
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
  if(ini&&(!text(path)||!/^\/[a-zA-Z0-9_./%~-]*$/.test(path)||host!==undefined&&(!text(host)||!/^[a-zA-Z0-9._-]+$/.test(host))))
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

export function checkNode(p,c){
 if(!c.protocols.includes(p?.type))reject('当前格式尚未实现此协议','PROTOCOL_UNSUPPORTED','exporter');
 endpoint(p);
 if(!text(p.name))reject('名称无效');
 const base=['type','name','server','port'],tls=['sni','servername','skip-cert-verify','alpn'];
 const stream=['network','ws-opts'];
 const fields={
  hysteria:['auth-str','up','down','protocol',...tls],
  ssr:['password','cipher','protocol','protocol-param','obfs','obfs-param'],
  wireguard:['ip','ipv6','private-key','public-key','preshared-key','mtu'],
  anytls:['password',...tls],tuic:['uuid','password',...tls],snell:['psk','version'],ssh:['username','password','host-key'],
  mieru:['username','password','transport',...(c.validator==='uri'?[]:['udp']),...(c.validator==='stash'?['multiplexing','handshake-mode']:[])],ss:['cipher','password'],http:['username','password','tls',...tls],socks5:['username','password'],
  vmess:['uuid','alterId','cipher','tls',...tls,...stream],vless:['uuid','tls',...tls,...stream],
  trojan:['password',...tls,...stream],hysteria2:['password',...tls]
 };
 const v=c.validator,loon=['loon','loon-conf'].includes(v),qx=['qx','qx-conf'].includes(v);
 const modern=['sing-box','xray','stash','surge','shadowrocket'].includes(v)||loon||qx;
 const id=['vmess','vless'].includes(p.type);
 const compatible=id&&modern?['ws-headers','ws-path',...p.type==='vless'?['alterId','cipher','encryption']:[]]:[];
 const vision=['sing-box','xray','stash','surge'].includes(v)||loon;
 if(vision&&p.type==='vless')compatible.push('flow','reality-opts');
 if((['sing-box','xray'].includes(v)||loon)&&id)compatible.push('client-fingerprint');
 if(v==='sing-box'&&['vmess','vless','trojan','ss','tuic','hysteria','hysteria2'].includes(p.type))compatible.push('udp');
 if(id&&v==='surge'&&p.udp===true)compatible.push('udp'); // automatic relay for both protocols
 if(id&&loon&&p['client-fingerprint']!==undefined&&p['client-fingerprint']!=='chrome')reject('当前格式尚未实现此 TLS 指纹',undefined,'exporter');
 if(id&&loon||qx&&['vmess','vless','anytls','hysteria2'].includes(p.type)||v==='shadowrocket'&&['hysteria2','tuic'].includes(p.type))compatible.push('udp');
 if((id||p.type==='trojan')&&(loon||['sing-box','xray','stash'].includes(v))||v==='surge'&&p.type==='vless')compatible.push('grpc-opts');
 const rocket=c.validator==='shadowrocket'&&['vmess','vless'].includes(p.type);
 const extras=rocket?['udp','ws-headers','ws-path','client-fingerprint',...p.type==='vless'?['alterId','cipher','encryption','flow','reality-opts']:[]]:[];
 keys(p,[...base,...fields[p.type],...compatible,...extras,...(c.validator==='stash'?['udp']:[])]);
 if(p.type==='mieru'){
  if(p.transport!=='TCP')reject('Mieru 需要明确的 TCP transport');
  auth(p.username);auth(p.password);
  if(loon&&[p.username,p.password].some(t=>Buffer.byteLength(t)>64))reject('Mieru 认证超过 Loon 长度限制',undefined,'client');
  if(p.multiplexing!==undefined&&!/^MULTIPLEXING_(DEFAULT|OFF|LOW|MIDDLE|HIGH)$/.test(p.multiplexing))reject('Mieru 复用参数无效');
  if(p['handshake-mode']!==undefined&&!/^HANDSHAKE_(DEFAULT|STANDARD|NO_WAIT)$/.test(p['handshake-mode']))reject('Mieru 握手模式无效');
  if(c.validator==='shadowrocket'){
   safeField(p.username);safeField(p.password);
   if(isIP(p.server)===6)reject('Mieru IPv6 写法待验证',undefined,'version');
  }
 }
 if(p.type==='hysteria'){
  auth(p['auth-str']);
  if(p.protocol!=='udp'||!['up','down'].every(k=>text(p[k])&&/^[1-9]\d{0,4} Mbps$/.test(p[k])))reject('Hysteria 需要 UDP 和明确的上下行 Mbps');
 }
 if(p.type==='wireguard'){
  const valid=k=>text(k)&&/^[A-Za-z0-9+/]{43}=$/.test(k)&&Buffer.from(k,'base64').toString('base64')===k;
  if(isIP(p.ip)!==4||p.ipv6!==undefined&&isIP(p.ipv6)!==6||!valid(p['private-key'])||!valid(p['public-key'])||
    p['preshared-key']!==undefined&&!valid(p['preshared-key'])||p.mtu!==undefined&&(!Number.isInteger(p.mtu)||p.mtu<1280||p.mtu>9000))
   reject('WireGuard 地址或密钥参数无效');
 }
 if(p.type==='ssr'){
  auth(p.password);
  if(!['aes-128-cfb','aes-256-cfb','chacha20-ietf'].includes(p.cipher)||!['origin','auth_aes128_md5','auth_aes128_sha1','auth_sha1_v4'].includes(p.protocol)||
    !['plain','http_simple','http_post','tls1.2_ticket_auth'].includes(p.obfs))reject('SSR 加密或混淆组合待验证',undefined,'version');
  for(const k of ['obfs-param','protocol-param'])if(p[k]!==undefined)safeField(p[k]);
 }
 if(p.type==='ssh'){
  auth(p.username);
  if(v==='surge'&&p['host-key']?.length!==1)reject('当前格式尚未实现多个 SSH 主机公钥',undefined,'exporter');
  if(!Array.isArray(p['host-key'])||!p['host-key'].length||p['host-key'].some(k=>!text(k)||!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(k)||
    !Buffer.from(k.slice(12),'base64').subarray(0,19).equals(Buffer.from('0000000b7373682d6564323535313900000020','hex'))))reject('SSH 需要有效的固定主机公钥');
 }
 if(p.type==='snell'){
  auth(p.psk);
  if(!(loon?[4,5]:v==='stash'?[4,5]:[1,2,3,4,5]).includes(p.version))reject('Snell 版本缺失或不支持',undefined,'version');
 }
 if(id&&modern){
  if(p.network!=='grpc')rocketOptions(p,false,!['xray','sing-box','stash'].includes(v));
  else if(p.flow!==undefined||p['reality-opts']||p['ws-path']!==undefined||p['ws-headers']||p['client-fingerprint']||p.type==='vless'&&(p.cipher!==undefined||p.alterId!==undefined||p.encryption!==undefined))reject('gRPC 参数冲突');
  if(p['reality-opts']&&p.alpn)reject('Reality 与 ALPN 组合待验证',undefined,'version');
  if(p['reality-opts']&&['sing-box','xray'].includes(v)&&!p['client-fingerprint'])reject('Reality 需要显式 TLS 指纹');
 }
 if(p.type==='vmess'&&p.alterId&&(['xray','surge'].includes(v)||qx||loon&&p.network==='grpc'))reject('VMess 仅支持 AEAD',undefined,'client');
 if(p.type==='vmess'&&v==='surge'&&!['aes-128-gcm','chacha20-poly1305'].includes(p.cipher))reject('Surge 需要明确的 VMess 加密方式');
 if(p.type==='vmess'&&qx&&!['none','aes-128-gcm','chacha20-poly1305'].includes(p.cipher))reject('Quantumult X 需要明确的 VMess 加密方式');
 for(const k of ['tls','udp','skip-cert-verify'])if(p[k]!==undefined&&typeof p[k]!=='boolean')reject('布尔参数无效');
 if(p['skip-cert-verify'])reject('不转换跳过证书验证的节点');
 if(p.sni!==undefined&&p.servername!==undefined&&p.sni!==p.servername)reject('SNI 冲突');
 const sni=p.sni??p.servername;
 if(sni!==undefined&&(!text(sni)||!/^[a-z0-9.-]+$/i.test(sni)))reject('SNI 无效');
 if(p.alpn!==undefined&&(!Array.isArray(p.alpn)||!p.alpn.length||p.alpn.some(v=>!['h2','http/1.1','h3'].includes(v))))reject('ALPN 不支持');
 if((p.alpn||sni)&&!p.tls&&!['trojan','hysteria','hysteria2','anytls','tuic'].includes(p.type))reject('TLS 参数冲突');
 if(p.network==='grpc'){
  if(v==='surge'&&!p.tls)reject('Surge gRPC 仅支持 TLS 子集',undefined,'client');
  if(!compatible.includes('grpc-opts'))reject('当前格式尚未实现 gRPC',undefined,'exporter');
  keys(p['grpc-opts'],['grpc-service-name']);
  const service=p['grpc-opts']['grpc-service-name'];
  if(!text(service)||!/^[A-Za-z0-9_.-]+$/.test(service))reject('gRPC 服务名无效');
 }else if(p['grpc-opts']!==undefined||p.network!==undefined&&!['tcp','ws'].includes(p.network))reject('传输层不支持');
 if(p['ws-opts']!==undefined&&p.network!=='ws')reject('WS 参数冲突');
 if(p.network==='ws'){
  const ws=p['ws-opts']??{};
  keys(ws,['path','headers']);keys(ws.headers??{},['Host']);
  if(ws.path!==undefined&&(!text(ws.path)||!ws.path.startsWith('/'))||ws.headers&&!text(ws.headers.Host))reject('WS 参数无效');
 }
 if(['trojan','hysteria2','ss','anytls','tuic','ssh'].includes(p.type))auth(p.password);
 if(p.type==='ss'&&!ciphers.includes(p.cipher))reject('SS 加密方式不支持');
 if(['vless','vmess','tuic'].includes(p.type)&&(!text(p.uuid)||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(p.uuid)))reject('UUID 格式无效');
 if(p.type==='vmess'&&(p.alterId===null||p.cipher===null||!Number.isInteger(p.alterId??0)||(p.alterId??0)<0||
    !['auto','aes-128-gcm','chacha20-poly1305','none'].includes(p.cipher??'auto')))reject('VMess 参数不支持');
 if(['http','socks5'].includes(p.type)&&(p.username!==undefined||p.password!==undefined)){auth(p.username);auth(p.password);}
}
export function uri(p,rocket=false){
 const server=endpoint(p),tag='#'+escape(p.name),ws=p['ws-opts']??{},host=ws.headers?.Host??'';
 const net=p.network??'tcp',sni=p.sni??p.servername,alpn=p.alpn?.join(',');
 if(p.type==='mieru'){
  const host=server.slice(0,server.lastIndexOf(':'));
  const params=new URLSearchParams({profile:p.name,port:String(p.port),protocol:p.transport});
  return 'mierus://'+escape(p.username)+':'+escape(p.password)+'@'+host+'?'+params.toString().replaceAll('+','%20')+(rocket?tag:'');
 }
 if(rocket&&p.type==='socks5'){
  if(!p.username||/[:@]/.test(p.username+p.password))reject('此 SOCKS5 链接需要无分隔符的认证');
  return 'socks://'+b64(p.username+':'+p.password+'@'+server)+'?method=auto'+tag;
 }
 if(['anytls','tuic'].includes(p.type)||rocket&&p.type==='hysteria2'){
  if(rocket&&alpn&&(p.type!=='tuic'||p.alpn.length!==1))reject('当前格式尚未实现此 ALPN 组合',undefined,'exporter');
  const q=new URLSearchParams({insecure:'0'});
  if(sni)q.set(rocket&&p.type==='hysteria2'?'peer':'sni',sni);
  if(alpn)q.set('alpn',alpn);
  let user=escape(p.password)+'@';
  if(p.type==='tuic'){
   if(rocket){q.set('uuid',p.uuid);q.set('password',p.password);user='';}
   else user=p.uuid+':'+user;
  }
  return p.type+'://'+user+server+'?'+q.toString().replaceAll('+','%20')+tag;
 }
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
export function loonFields(p){
 const server=isIP(p.server)===6?'['+p.server+']':p.server;
 const kind=({trojan:'Trojan',ssr:'ShadowsocksR',snell:'Snell',vmess:'VMess',vless:'VLESS',anytls:'AnyTLS',hysteria2:'Hysteria2'})[p.type]??(p.tls&&p.type==='http'?'https':p.type);
 const fields=[kind,server,p.port];
 const quote=s=>'"'+safeField(s)+'"';
 if(p.type==='ssr'){
  fields.push(p.cipher,quote(p.password));
  for(const k of ['protocol','protocol-param','obfs','obfs-param'])if(p[k]!==undefined)fields.push(k+'='+safeField(p[k]));
 }else if(p.type==='mieru'){
  fields.push(quote(p.username),quote(p.password),'udp='+!!p.udp);
  if(p.udp)fields.push('block-quic=false');
 }else if(p.type==='snell')fields.push(quote(p.psk),'version='+p.version);
 else if(p.type==='trojan'){
  fields.push(quote(p.password),'transport='+(p.network??'tcp'));
  if(p.network==='ws'){
   const ws=p['ws-opts'];
   fields.push('path='+(ws?.path??'/'));
   if(ws?.headers)fields.push('host='+ws.headers.Host);
  }
 }else if(p.uuid){
  if(p.type==='vmess')fields.push(p.cipher==='chacha20-poly1305'?'chacha20-ietf-poly1305':p.cipher??'auto');
  fields.push(quote(p.uuid),'transport='+(p.network??'tcp'));
  if(p.type==='vmess')fields.push('alterId='+(p.alterId??0));
  if(p.network==='ws'){
   const ws=p['ws-opts'];
   fields.push('path='+(ws?.path??'/'));
   if(ws?.headers)fields.push('host='+ws.headers.Host);
  }
  fields.push('over-tls='+!!p.tls);
  if(p.flow)fields.push('flow='+p.flow,'public-key='+quote(p['reality-opts']['public-key']),'short-id='+p['reality-opts']['short-id']);
  if(p.udp!==undefined)fields.push('udp='+p.udp);
 }else{
  if(p.username)fields.push(safeField(p.username));
  if(p.password)fields.push(quote(p.password));
 }
 if(p.sni||p.servername)fields.push('sni='+(p.sni??p.servername));
 if(p.network==='grpc')fields.push('grpc-service-name='+quote(p['grpc-opts']['grpc-service-name']));
 if(p['client-fingerprint'])fields.push('tls-profile='+p['client-fingerprint']);
 if((p.tls||['anytls','hysteria2','trojan'].includes(p.type))&&!p.flow)fields.push('skip-cert-verify=false');
 return fields;
}
export function resource(p,format){
 const sni=p.sni??p.servername;
 if(format==='loon'){
  if(p.type!=='ss')return safeField(p.name)+' = '+loonFields(p).join(',');
  const fields=['Shadowsocks',p.server,p.port,p.cipher,'"'+safeField(p.password)+'"'];
  return safeField(p.name)+' = '+fields.join(',');
 }
 if(format==='qx'){
  const fields=[(p.type==='ss'?'shadowsocks':p.type)+'='+endpoint(p)];
  if(p.uuid){
   fields.push('method='+(p.type==='vmess'?p.cipher:'none'),'password='+p.uuid);
   if(p.type==='vmess')fields.push('aead=true');
   if(p.network==='ws'){
    const ws=p['ws-opts'];
    fields.push('obfs='+(p.tls?'wss':'ws'),'obfs-uri='+(ws?.path??'/'));
    if(ws?.headers)fields.push('obfs-host='+ws.headers.Host);
   }else if(p.tls)fields.push('obfs=over-tls');
   if(p.tls)fields.push('tls-verification=true');
  }else if(p.cipher)fields.push('method='+p.cipher);
  if(p.username)fields.push('username='+safeField(p.username));
  if(p.password)fields.push('password='+safeField(p.password));
  if(!p.uuid&&(p.type==='trojan'||p.type==='anytls'||p.tls))fields.push('over-tls=true','tls-verification=true');
  if(p.type==='hysteria2')fields.push('tls-verification=true');
  if(p.udp!==undefined||p.type==='mieru')fields.push('udp-relay='+!!p.udp);
  if(p.type==='mieru'&&p.udp)fields.push('udp-over-tcp=true');
  if(sni)fields.push('tls-host='+sni);
  fields.push('tag='+safeField(p.name));
  return fields.join(', ');
 }
 return uri(p);
}
export function nodeConfig(plan){
 const lines=plan.definitions.map(p=>plan.client.rocketFeed?uri(p,true):resource(p,plan.format)),body=lines.join('\n');
 return {format:plan.format,body:plan.format==='base64'?b64(body):body+'\n'};
}
// Decode the two text resource dialects independently of the writers.
// Complete profiles use these same checks for their local server sections.
export function verifyQxRow(line){
 const [address,...fields]=line.split(', ');
 const type=address.split('=')[0];
 if(!['anytls','mieru','hysteria2','vmess','vless'].includes(type))return;
 const invalid=()=>reject('EXPORT_INVALID_RECORD');
 const options=new Map();
 for(const item of fields){
  const pos=item.indexOf('='),key=item.slice(0,pos);
  if(pos<=0||pos===item.length-1||options.has(key))invalid();
  options.set(key,item.slice(pos+1));
 }
 if(!options.has('tag')||!options.has('password'))invalid();
 if(type==='mieru'&&(!options.has('username')||!['true','false'].includes(options.get('udp-relay'))||
    options.get('udp-relay')==='true'&&options.get('udp-over-tcp')!=='true'))invalid();
 if(type==='anytls'&&options.get('over-tls')!=='true')invalid();
 if((['anytls','hysteria2'].includes(type)||['over-tls','wss'].includes(options.get('obfs')))&&options.get('tls-verification')!=='true')invalid();
 if(type==='vmess'&&options.get('aead')!=='true'||type==='vless'&&options.get('method')!=='none')invalid();
}
export function verifyLoonRow(parts){
 const [kind,host,port,...fields]=parts;
 const quoted=s=>typeof s==='string'&&/^"[^"]+"$/.test(s);
 if(fields.includes('transport=grpc')&&!fields.some(f=>/^grpc-service-name="[A-Za-z0-9_.-]+"$/.test(f)))reject('EXPORT_INVALID_RECORD');
 if(!host||!/^\d+$/.test(port)||+port<1||+port>65535||
  kind==='mieru'&&(!quoted(fields[0])||!quoted(fields[1])||!/^udp=(true|false)$/.test(fields[2]))||
  ['AnyTLS','Hysteria2','Snell','VLESS'].includes(kind)&&!quoted(fields[0])||
  ['ShadowsocksR','VMess'].includes(kind)&&!quoted(fields[1])||
  ['AnyTLS','Hysteria2'].includes(kind)&&!fields.includes('skip-cert-verify=false'))reject('EXPORT_INVALID_RECORD');
}
export function validateNodes(config,output,client){
 if(config.body!==output)reject('EXPORT_INVALID_RECORD');
 const raw=config.format==='base64'?Buffer.from(output,'base64').toString():output.trimEnd();
 if(!raw||config.format==='base64'&&b64(raw)!==output)reject('EXPORT_INVALID_RECORD');
 for(const line of raw.split('\n')){
  if(config.format==='loon'){
   verifyLoonRow(line.slice(line.indexOf(' = ')+3).split(','));
   if(/^.+ = (http|socks5),[^,]+,\d+$/.test(line))continue;
   if(!/^.+ = (Shadowsocks|ShadowsocksR|Trojan|VMess|VLESS|Snell|http|https|socks5|mieru|AnyTLS|Hysteria2),[^,]+,\d+,/.test(line))reject('EXPORT_INVALID_RECORD');
   continue;
  }
  if(config.format==='qx'){
   verifyQxRow(line);
   if(!/^(shadowsocks|trojan|http|socks5|mieru|anytls|vmess|vless|hysteria2)=[^,]+:\d+, .*tag=[^,]+$/.test(line))reject('EXPORT_INVALID_RECORD');
   continue;
  }
  if(line.startsWith('mierus://')){
   const u=new URL(line),q=u.searchParams;
   if(!client?.protocols.includes('mieru')||!u.username||!u.password||!u.hostname||u.port||
     (client.rocketFeed?!u.hash||decodeURIComponent(u.hash.slice(1))!==q.get('profile'):!!u.hash)||u.pathname||q.size!==3||!q.get('profile')||
     q.get('protocol')!=='TCP'||!/^\d+$/.test(q.get('port'))||+q.get('port')<1||+q.get('port')>65535)reject('EXPORT_INVALID_RECORD');
   continue;
  }
  if(line.startsWith('socks://')){
   const m=line.match(/^socks:\/\/([\w+/]+=*)\?method=auto#.+$/);
   if(!client?.rocketFeed||!m||!/^.+:.+@.+:\d+$/.test(Buffer.from(m[1],'base64').toString()))reject('EXPORT_INVALID_RECORD');
   continue;
  }
  if(/^(anytls|tuic):/.test(line)){
   const u=new URL(line),q=u.searchParams,t=u.protocol.slice(0,-1);
   if(!client?.protocols.includes(t)||!u.hash||!u.port||!u.hostname||q.get('insecure')!=='0'||
     (t==='tuic'&&client.rocketFeed?(!q.get('uuid')||!q.get('password')||u.username):(!u.username||t==='tuic'&&!u.password)))reject('EXPORT_INVALID_RECORD');
   continue;
  }
  if(!/^(ss|vmess|vless|trojan|http|https|socks5|hysteria2):\/\/\S+$/.test(line))reject('EXPORT_INVALID_RECORD');
  if(line.startsWith('vmess://')){
   const v=JSON.parse(Buffer.from(line.slice(8),'base64'));
   if(!v.add||!v.id||!v.ps)reject('EXPORT_INVALID_RECORD');
  }else if(!new URL(line).hostname||!new URL(line).hash)reject('EXPORT_INVALID_RECORD');
 }
}
