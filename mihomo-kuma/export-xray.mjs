// Xray uses the first outbound for unmatched traffic. Put the complete
// route there too. No freedom outbound or alternate exit is installed.
function proxy(n,tag){
 const protocol=({ss:'shadowsocks',socks5:'socks'})[n.type]??n.type;
 const server={address:n.server,port:n.port},streamSettings={network:'tcp'};
 const settings={};
 if(n.uuid){
  const user={id:n.uuid,...protocol==='vmess'?{security:n.cipher??'auto'}:{encryption:'none'}};
  if(n.flow)user.flow=n.flow;
  settings.vnext=[{...server,users:[user]}];
 }else{
  if(n.username)server.users=[{user:n.username,pass:n.password}];
  else if(n.password)server.password=n.password;
  if(n.cipher)server.method=n.cipher;
  settings.servers=[server];
 }
 if(n.tls||protocol==='trojan'){
  streamSettings.security='tls';
  streamSettings.tlsSettings={serverName:n.sni??n.servername??n.server,alpn:n.alpn};
 }
 if(n.flow){
  delete streamSettings.tlsSettings;
  streamSettings.security='reality';
  streamSettings.realitySettings={serverName:n.sni??n.servername,fingerprint:n['client-fingerprint'],
   publicKey:n['reality-opts']['public-key'],shortId:n['reality-opts']['short-id']};
 }else if(n['client-fingerprint'])streamSettings.tlsSettings.fingerprint=n['client-fingerprint'];
 if(n.network==='grpc'){
  streamSettings.network='grpc';
  streamSettings.grpcSettings={serviceName:n['grpc-opts']['grpc-service-name']};
 }
 if(n.network==='ws'){
  const ws=n['ws-opts']??{};
  streamSettings.network='ws';
  streamSettings.wsSettings={path:ws.path??'/',host:ws.headers?.Host};
 }
 if(n['dialer-proxy'])streamSettings.sockopt={dialerProxy:'entry'};
 return {protocol,tag,settings,streamSettings};
}
export function xrayConfig({definitions,format,topology,groups},converted,issues){
 if(!topology&&definitions.length!==1){
  issues.push('Xray 普通完整配置仅能使用一个节点，请按全局优选一条或指定一个节点。');
  return {format,body:''};
 }
 const [exit,front]=topology?.edges[0]??[definitions[0].name];
 const find=name=>definitions.find(n=>n.name===name);
 const rules=[{type:'field',network:'udp',outboundTag:'deny'}];
 const outbounds=[proxy(find(exit),'exit'),...front?[proxy(find(front),'entry')]:[],{protocol:'blackhole',tag:'deny'}];
 // This adapter has one usable path. Do not silently flatten arbitrary
 // imported selectors. Built-in business groups refer to the sole picker.
 const targets=new Map(groups.map(g=>[g.name,g.proxies]));
 for(const {value,type,final,target} of converted){
  let name=target;
  const seen=new Set();
  while(targets.has(name)&&!seen.has(name)){
   seen.add(name);
   const choices=targets.get(name);
   if(choices.length!==1)break;
   name=choices[0];
  }
  const outboundTag=name==='REJECT'?'deny':name==='DIRECT'&&!front?'direct':name===exit?'exit':null;
  if(!outboundTag){issues.push('Xray 规则必须指向唯一选定的出站或拒绝。');continue;}
  if(outboundTag==='direct'&&!outbounds.some(n=>n.tag==='direct'))outbounds.push({protocol:'freedom',tag:'direct'});
  const match=final?{network:'tcp'}:type.startsWith('IP-')?{ip:[value]}:
   {domain:[({DOMAIN:'full:','DOMAIN-SUFFIX':'domain:','DOMAIN-KEYWORD':'keyword:'})[type]+value]};
  rules.push({type:'field',...match,outboundTag});
 }
 const doc={remarks:exit,log:{loglevel:'warning'},
  inbounds:[{tag:'socks',listen:'127.0.0.1',port:10808,protocol:'socks',settings:{udp:false}}],
  outbounds,routing:{rules}};
 return {format,body:JSON.stringify(doc,null,2)+'\n',...topology?{topology}:{}};
}
export function validateXray(doc,chain=true){
 const [exit,entry]=doc.outbounds;
 for(const n of doc.outbounds){
  const stream=n.streamSettings,real=stream?.realitySettings;
  if(stream?.network==='grpc'&&!stream.grpcSettings?.serviceName||
   stream?.security==='reality'&&(!real?.publicKey||!real.shortId||!real.serverName||!real.fingerprint||
    n.settings.vnext?.[0]?.users?.[0]?.flow!=='xtls-rprx-vision'))throw Error('EXPORT_INVALID_FORMAT');
 }
 const rules=doc.routing.rules;
 const tags=new Map(doc.outbounds.map(n=>[n.tag,n.protocol]));
 const supported=n=>['shadowsocks','http','socks','trojan','vmess','vless'].includes(n.protocol);
 if(tags.size!==doc.outbounds.length||exit.tag!=='exit'||!supported(exit)||tags.get('deny')!=='blackhole'||
    (chain?tags.size!==3||entry.tag!=='entry'||!supported(entry)||exit.streamSettings.sockopt?.dialerProxy!=='entry'||entry.streamSettings.sockopt:
     exit.streamSettings.sockopt||tags.size!==2&&!(tags.size===3&&tags.get('direct')==='freedom'))||
    rules.length<2||rules.at(-1).network!=='tcp'||rules[0].network!=='udp'||rules[0].outboundTag!=='deny'||
    rules.some(r=>!tags.has(r.outboundTag)||r.outboundTag==='entry'||r.type!=='field')||
    rules.slice(1,-1).some(r=>!r.ip?.length&&!r.domain?.length))
  throw Error('EXPORT_INVALID_FORMAT');
}
