// Xray uses the first outbound for unmatched traffic. Put the complete
// route there too. No freedom outbound or alternate exit is installed.
function proxy(n,tag){
 const protocol=({ss:'shadowsocks',socks5:'socks'})[n.type]??n.type;
 const server={address:n.server,port:n.port},streamSettings={network:'tcp'};
 const settings={};
 if(n.uuid){
  const user={id:n.uuid,...protocol==='vmess'?{security:n.cipher??'auto'}:{encryption:'none'}};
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
 if(n.network==='ws'){
  const ws=n['ws-opts']??{};
  streamSettings.network='ws';
  streamSettings.wsSettings={path:ws.path??'/',host:ws.headers?.Host};
 }
 if(n['dialer-proxy'])streamSettings.sockopt={dialerProxy:'entry'};
 return {protocol,tag,settings,streamSettings};
}
export function xrayConfig({definitions,format,topology}){
 const [[exit,front]]=topology.edges;
 const find=name=>definitions.find(n=>n.name===name);
 const doc={remarks:exit,log:{loglevel:'warning'},
  inbounds:[{tag:'socks',listen:'127.0.0.1',port:10808,protocol:'socks',settings:{udp:false}}],
  outbounds:[proxy(find(exit),'exit'),proxy(find(front),'entry'),{protocol:'blackhole',tag:'deny'}],
  routing:{rules:[{type:'field',network:'udp',outboundTag:'deny'},{type:'field',network:'tcp',outboundTag:'exit'}]}};
 return {format,body:JSON.stringify(doc,null,2)+'\n',topology};
}
export function validateXray(doc){
 const [exit,entry,deny]=doc.outbounds;
 const [udp,tcp]=doc.routing.rules;
 if(doc.outbounds.length!==3||exit.tag!=='exit'||entry.tag!=='entry'||deny.tag!=='deny'||deny.protocol!=='blackhole'||
    ![exit,entry].every(n=>['shadowsocks','http','socks','trojan','vmess','vless'].includes(n.protocol))||
    exit.streamSettings.sockopt?.dialerProxy!=='entry'||entry.streamSettings.sockopt||
    doc.routing.rules.length!==2||tcp.network!=='tcp'||tcp.outboundTag!=='exit'||udp.network!=='udp'||udp.outboundTag!=='deny')
  throw Error('EXPORT_INVALID_FORMAT');
}
