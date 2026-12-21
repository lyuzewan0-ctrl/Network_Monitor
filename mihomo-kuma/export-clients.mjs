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
export function clientFor(id){
 if(typeof id!=='string'||!Object.hasOwn(clients,id))throw Error('EXPORT_INVALID_TARGET');
 return clients[id];
}
export function exportTarget(value='mihomo'){
 clientFor(value);
 return value;
}
export function clientSettings(target,ordinary,value={}){
 const c=clientFor(target),format=value.format??c.formats[0];
 if(!ordinary&&!c.chain||!c.formats.includes(format)||value.clientVersion!==undefined&&value.clientVersion!==c.version)
  throw Error('EXPORT_INVALID_FORMAT');
 if(c.nodes&&(value.templateId||value.scene&&value.scene!=='legacy')||!c.legacy&&
   (value.local?.controller||value.local?.secret||value.local?.allowLan||value.local?.tun))throw Error('EXPORT_INVALID_SETTINGS');
 return {format,clientVersion:c.version};
}
export function filenameFor(target,ordinary,profile=''){
 const name=ordinary?'ordinary-'+target:target==='mihomo'?'chain':target;
 return name+(profile?'-'+profile:'')+'.'+clientFor(target).extension;
}
export const contentType=target=>clientFor(target).mime+'; charset=utf-8';
