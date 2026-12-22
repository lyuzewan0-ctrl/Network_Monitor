// Sent unchanged in export-state. Probe choice never participates in this table.
const clashTypes='ss ssr vmess vless trojan socks5 http snell hysteria hysteria2 tuic wireguard mieru anytls ssh'.split(' ');
const clash={
 formats:['clash'], extension:'yaml',mime:'application/yaml',protocols:clashTypes,
 transports:'保留来源节点参数，逐份内核检查',policies:['select','fallback','url-test','load-balance'],
 dns:['default','fake-ip','redir-host','inherit','custom'],rules:'Clash',chain:'dialer-proxy',
 level:'内核校验 · 隔离双跳测试，客户端待验',importMode:'远程配置 URL'
};
const nodeFeed={
 nodes:true,formats:['base64','uri'],extension:'txt',mime:'text/plain',level:'格式校验 · 真机待验',version:'URI v1',
 protocols:['ss','vmess','vless','trojan'],transports:'TCP，VMess/VLESS/Trojan 可用 WS，严格 TLS',
 policies:['select'],dns:['default'],chain:null,rules:null,importMode:'节点订阅 URL',validator:'uri'
};
const mobile={...clash,chain:null,version:'Clash YAML 子集',level:'格式校验 · 真机待验',
 protocols:['ss','vmess','trojan','http','socks5'],transports:'TCP，TLS，WebSocket',policies:['select','fallback','url-test'],
 dns:['default'],validator:'stash',rules:'离线域名和 CIDR',importMode:'远程 YAML 配置'};
const embedded={...clash,validator:'mihomo',chain:null,version:'Mihomo 1.19.31 基准',
 level:'Mihomo 校验 · 设备与内置内核版本待验',importMode:'远程配置 URL，保留客户端的端口和 TUN'};
export const clients={
 mihomo:{...clash,label:'Clash Verge Rev · Mihomo',version:'1.19.31',validator:'mihomo',legacy:true},
 concord:{...clash,label:'FlClash · Concord',version:'0.1.0+3',validator:'concord',legacy:true,policies:[...clash.policies,'smart']},
 loon:{...nodeFeed,label:'Loon',mobile:true,formats:['loon'],version:'Loon 单节点语法',protocols:['ss','trojan'],
  validator:'loon',transports:'TCP，Trojan TLS',importMode:'节点订阅资源 URL'},
 quantumultx:{...nodeFeed,label:'Quantumult X',mobile:true,formats:['qx'],version:'sample.conf 节点语法',protocols:['ss','http','socks5','trojan'],
  validator:'qx',transports:'TCP、TLS',importMode:'服务器资源 URL（server_remote）'},
 v2rayn:{...nodeFeed,label:'v2rayN'},
 v2rayng:{...nodeFeed,label:'v2rayNG',mobile:true},
 surge:{...mobile,label:'Surge',version:'Surge 5 语法子集',formats:['surge'],extension:'conf',mime:'text/plain',
  validator:'surge',protocols:['ss','http','socks5','trojan'],policies:['select'],transports:'TCP、TLS，严格 INI 转义',importMode:'托管配置 URL'},
 singbox:{...mobile,label:'sing-box',version:'1.12.14',formats:['sing-box'],extension:'json',mime:'application/json',
  validator:'sing-box',protocols:['ss','http','socks5','trojan','vless','vmess'],policies:['select'],transports:'TCP、TLS、WS',
  level:'1.12.14 样例经 check，发布时结构校验 · 真机待验',importMode:'远程 JSON 配置，客户端管理入站'},
 openclash:{...embedded,label:'OpenClash',dns:['default'],importMode:'路由器订阅 URL，DNS 和端口由路由器覆写'},
 clashmi:{...embedded,label:'Clash Mi',mobile:true},
 cmfa:{...embedded,label:'Clash Meta for Android',mobile:true},
 shadowrocket:{...nodeFeed,label:'Shadowrocket',mobile:true,formats:['base64'],importMode:'首页 Subscribe，仅节点，不是原生 .conf 或兼容 YAML'},
 stash:{...mobile,label:'Stash',mobile:true},
 generic:{...nodeFeed,label:'通用节点订阅',protocols:[...nodeFeed.protocols,'http','socks5','hysteria2']},
};
export const TARGETS=Object.keys(clients);
// A feed and a full configuration may use different syntax, MIME and protocols
// even for the same application. Never infer the mode from a file extension.
const textProfile={nodes:false,mime:'text/plain',extension:'conf',dns:['default'],rules:'有序域名、CIDR 和 FINAL',
 transports:'TCP，严格 TLS',protocols:['ss','http','socks5','trojan'],policies:['select']};
const xray={...textProfile,extensions:[],frontOnly:[],formats:['xray'],validator:'xray',version:'Xray 26.11.9',extension:'json',mime:'application/json',
 chain:'sockopt.dialerProxy',rules:'单条完整路径，TCP，拒绝 UDP',protocols:['ss','http','socks5','trojan','vmess','vless'],
 transports:'TCP、TLS、WS、gRPC、Reality Vision 子集',single:true};
const variants={
 shadowrocket:{...textProfile,formats:['shadowrocket'],validator:'shadowrocket',version:'Shadowrocket 原生配置',
  protocols:[...textProfile.protocols,'vmess','vless'],transports:'TCP、VMess/VLESS WebSocket、VLESS Reality Vision 子集，链式拒绝 UDP 转发',chain:'chain',policies:['select','fallback'],
  importMode:'配置 → 添加远程 .conf，使用配置模式，更新时重新载入整份配置。「核对两跳」组初始拒绝，核实「代理通过」及断链拒绝后再切换'},
 stash:{chain:'dialer-proxy',version:'Stash 主配置',importMode:'远程 YAML 配置，使用规则模式'},
 surge:{chain:'underlying-proxy',importMode:'安装完整配置，使用规则模式。更新请从原地址重载'},
 loon:{...textProfile,chain:'Proxy Chain',formats:['loon-conf'],validator:'loon-conf',extension:'lcf',
  version:'Loon 完整配置',importMode:'导入完整 .lcf 配置，核对代理链顺序'},
 singbox:{chain:'detour',importMode:'远程 JSON 配置，入站由客户端提供'},
 v2rayn:{...xray,importMode:'下载 JSON 后添加 Xray 自定义配置，本地 SOCKS 10808，更新需重新导入'},
 v2rayng:{...xray,importMode:'自定义 JSON 配置或完整配置订阅，本地 SOCKS 10808，先核对 App 导入结果'},
 openclash:{chain:'dialer-proxy'},clashmi:{chain:'dialer-proxy'},cmfa:{chain:'dialer-proxy'}
};
// Additions are opt-in at publication, even on existing subscriptions. QUIC
// landings require a proven UDP-capable dialer, so only offer the first hop.
function extend(c,types,description){
 c.extensions=types.split(' ');
 c.protocols=[...c.protocols,...c.extensions];
 c.transports+='；实验性 '+description;
 c.frontOnly=c.protocols.filter(t=>['hysteria','hysteria2','tuic','wireguard'].includes(t));
}
extend(variants.shadowrocket,'mieru hysteria2 tuic','Mieru TCP、HY2、TUIC v5（普通或前置）');
variants.shadowrocket.frontOnly.push('mieru');
extend(clients.generic,'mieru anytls tuic','mierus 简单链接、AnyTLS、TUIC v5');
extend(clients.shadowrocket,'mieru anytls hysteria2 tuic socks5','mierus 简单链接、AnyTLS、HY2、TUIC v5、认证 SOCKS5');
clients.shadowrocket.rocketFeed=true;
for(const id of ['v2rayn','v2rayng'])extend(clients[id],'hysteria2','HY2 单端口');
extend(clients.stash,'mieru anytls vless hysteria2 tuic snell ssh ssr hysteria wireguard','SSR、Hysteria、WireGuard、Mieru TCP、AnyTLS、VLESS、HY2、TUIC v5、Snell、固定主机密钥 SSH');
extend(clients.singbox,'anytls hysteria2 tuic ssh hysteria','Hysteria、AnyTLS、HY2、TUIC v5、固定主机密钥 SSH、gRPC、Reality Vision，链式拒绝业务 UDP');
extend(clients.surge,'anytls vmess vless snell hysteria2 tuic ssh','AnyTLS、VMess AEAD、VLESS 含 gRPC（iOS 6 / Mac 6.12 起）、Snell、HY2、TUIC v5、固定公钥 SSH');
const loonExtra='mieru anytls vmess vless hysteria2 snell ssr';
extend(clients.loon,'http socks5 '+loonExtra,'HTTP(S)、SOCKS5、SSR、Mieru TCP、AnyTLS、VMess、VLESS、HY2、Snell、gRPC（仅普通）');
extend(variants.loon,loonExtra,'gRPC（仅普通）、SSR、Mieru TCP、AnyTLS、VMess、VLESS、HY2、Snell');
const qx={...textProfile,validator:'qx-conf',formats:['qx-conf'],version:'Quantumult X sample.conf',importMode:'配置文件 → 下载完整配置，规则模式。server_remote 只更新服务器'};
for(const c of [clients.quantumultx,qx])extend(c,'mieru anytls vmess vless hysteria2','Mieru TCP、AnyTLS、VMess AEAD、VLESS、HY2');
// Evidence belongs to one tested target. Sharing a renderer or validator
// does not automatically grant new applications the same verification.
const mihomo='Mihomo 1.19.31',xrayBuild='Xray 26.11.9';
const tested={
 mihomo:{kernel:mihomo},concord:{kernel:'Concord 0.1.0+3'},
 openclash:{kernel:mihomo,virtual:'OpenWrt 24.10.5 · OpenClash 0.48.002 订阅脚本与指定内核'},
 cmfa:{kernel:mihomo,virtual:'Android 13 · CMFA 2.11.38'},
 clashmi:{kernel:mihomo,partial:'Linux 1.0.34.2003 仅实测导入，应用内拨号待验'},
 singbox:{kernel:'sing-box 1.12.14',virtual:'Ubuntu 24.04 · 命令行，测试补入站'},
 v2rayn:{kernel:xrayBuild,virtual:'Ubuntu 24.04 · v2rayN 7.25.6 手动导入，内置 Xray 26.10.10'},
 v2rayng:{kernel:xrayBuild,virtual:'Android 13 · v2rayNG 2.3.15 订阅'}
};
const chainClients={};
for(const [id,base] of Object.entries(clients)){
 const variant=variants[id];
 if(variant)base.chain=variant.chain;
 const merged={...base,...variant};
 const {kernel=null,virtual=false,partial=''}=tested[id]??{};
 const evidence={format:!!merged.chain,kernel,doubleHop:!!kernel,virtual,partial,device:false};
 const level=!merged.chain?'暂不支持链式':[kernel?'双跳已验证 · '+kernel:'格式已验证',virtual||partial,'待真机验证'].filter(Boolean).join(' · ');
 base.chainEvidence=evidence;
 base.chainLevel=level;
 chainClients[id]={...merged,chainEvidence:evidence,chainLevel:level,level,experimental:!!variant};
}
// Keep the previously published ordinary recipes valid. New presets on
// format-only Apple clients require the same review as new adapters.
for(const id of ['stash','surge'])clients[id].experimentalTemplates=true;
// Missing format fields always resolve to the old feed, including on
// unattended upgrades. Only an explicit full format activates these adapters.
for(const [id,mode] of Object.entries({
 shadowrocket:{...variants.shadowrocket,policies:['select'],importMode:'配置 → 添加远程 .conf，使用配置分流。首页 Subscribe 只更新节点'},
 loon:{...variants.loon,importMode:'配置 → 导入完整 .lcf，使用规则模式'},
 quantumultx:qx,
 v2rayn:variants.v2rayn,v2rayng:variants.v2rayng
})){
 const {chain,...native}=mode;
 clients[id].native={...native,label:clients[id].label,mobile:clients[id].mobile,experimental:true,
  level:'实验性 · 原生完整配置，待真机验证',rules:native.single?'一条普通出站，按域名和 IP 分流，拒绝 UDP':native.rules};
}
export const registryFor=ordinary=>ordinary?clients:chainClients;
export function clientFor(id,ordinary=true,format){
 if(typeof id!=='string'||!Object.hasOwn(clients,id))throw Error('EXPORT_INVALID_TARGET');
 const c=registryFor(ordinary)[id];
 return ordinary&&c.native?.formats.includes(format)?c.native:c;
}
export function exportTarget(value='mihomo'){
 clientFor(value);
 return value;
}
export function clientSettings(target,ordinary,value={}){
 const c=clientFor(target,ordinary,value.format),format=value.format??c.formats[0];
 if(!ordinary&&!c.chain||!c.formats.includes(format)||value.clientVersion!==undefined&&value.clientVersion!==c.version)
  throw Error('EXPORT_INVALID_FORMAT');
 if(c.nodes&&(value.templateId||value.scene&&value.scene!=='legacy')||!c.legacy&&
   (value.local?.controller||value.local?.secret||value.local?.allowLan||value.local?.tun))throw Error('EXPORT_INVALID_SETTINGS');
 if(c.single&&(value.templateId||!ordinary&&(!isFixed(value)||value.routingMode&&value.routingMode!=='per-back')||
    Object.values(value.business??{}).some(v=>String(v).startsWith('exit:'))))throw Error('EXPORT_INVALID_SETTINGS');
 return {format,clientVersion:c.version};
}
export const isFixed=s=>s.scene==='fixed'||s.exitMode==='fixed';
export function filenameFor(target,ordinary,profile='',format){
 const name=ordinary?'ordinary-'+target:target==='mihomo'?'chain':target;
 return name+(profile?'-'+profile:'')+'.'+clientFor(target,ordinary,format).extension;
}
export const contentType=(target,ordinary=true,format)=>clientFor(target,ordinary,format).mime+'; charset=utf-8';
