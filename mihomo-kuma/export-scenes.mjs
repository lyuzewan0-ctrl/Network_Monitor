import {isIP} from 'node:net';
import {clientFor,isFixed} from './export-clients.mjs';

// Ordered, intentionally small offline examples. No GEO or CDN dependency.
export const presets={
 smart:['智能分流（推荐）','广告拦截，AI、开发、视频与常用服务可分别指定出口'],
 ai:['AI 专用分流','单独匹配 AI 服务，优先于 Google 等宽泛域名'],
 streaming:['海外流媒体分流','分别设置 Netflix、YouTube、Disney+ 和音乐服务'],
 proxyAll:['全局代理','所有请求均交给默认代理，不设局域网例外'],
 light:['极简','只拒绝目录广告，其他请求使用默认代理'],
 custom:['自定义','以 GitHub 分组为起点，按需添加域名和网段，设置兜底策略']
};
export const scenes={...Object.fromEntries(Object.entries(presets).map(([id,[name]])=>[id,name])),minimal:'极简',daily:'日常分流',full:'全功能',fixed:'固定出口',global:'全局代理'};
export const catalog=[
 ['lan','局域网','DIRECT',['DOMAIN-SUFFIX,local','DOMAIN-SUFFIX,lan','DOMAIN,localhost',
  ...['127.0.0.0/8','10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','169.254.0.0/16'].map(ip=>'IP-CIDR,'+ip),
  'IP-CIDR6,::1/128','IP-CIDR6,fc00::/7','IP-CIDR6,fe80::/10']],
 ...[
  ['ads','广告','REJECT','doubleclick.net googlesyndication.com'],
  ['ai','AI','proxy','chatgpt.com openai.com anthropic.com claude.ai gemini.google.com'],
  ['youtube','YouTube','proxy','youtube.com youtu.be googlevideo.com ytimg.com'],
  ['github','GitHub','proxy','github.com githubusercontent.com githubassets.com'],
  ['google','Google','proxy','google.com googleapis.com gstatic.com'],
  ['telegram','Telegram','proxy','telegram.org t.me'],
  ['apple','Apple','proxy','apple.com icloud.com'],
  ['microsoft','Microsoft','proxy','microsoft.com live.com office.com'],
  ['netflix','Netflix','proxy','netflix.com nflxvideo.net'],
  ['games','游戏','proxy','steampowered.com steamcommunity.com epicgames.com'],
  ['domestic','国内服务','DIRECT','baidu.com qq.com taobao.com jd.com bilibili.com cn']
 ].map(([id,label,via,domains])=>[id,label,via,domains.split(' ').map(d=>'DOMAIN-SUFFIX,'+d)]),
 ...[
  ['disney','Disney+','disneyplus.com disney-plus.net dssott.com bamgrid.com'],
  ['music','Spotify','spotify.com scdn.co spotifycdn.com'],
  ['aiMore','AI 工具','oaistatic.com oaiusercontent.com ai.google.dev aistudio.google.com perplexity.ai groq.com mistral.ai copilot.microsoft.com'],
  ['video','海外视频','hulu.com hbo.com max.com primevideo.com amazonvideo.com nflximg.net nflxso.net nflxext.com']
 ].map(([id,label,domains])=>[id,label,'proxy',domains.split(' ').map(d=>'DOMAIN-SUFFIX,'+d)]),
 ['final','兜底','proxy',['MATCH']]
].map(([id,label,via,rules])=>({id,label,via,rules}));
// Preserve the exact catalog and order of historical full/daily recipes.
const extra=['aiMore','disney','music','video'];
catalog.splice(2,0,...catalog.splice(catalog.findIndex(x=>x.id==='aiMore'),1));
export function defaultsFor(scene){
 if(Object.hasOwn(presets,scene)){
  const included={smart:catalog.filter(x=>!['lan','domestic'].includes(x.id)).map(x=>x.id),
   ai:['ai','aiMore'],streaming:['youtube','netflix','disney','music','video'],light:['ads'],proxyAll:[],custom:['github']}[scene];
  return Object.fromEntries(catalog.map(({id,via})=>[id,id==='final'?'proxy':included.includes(id)?via:'off']));
 }
 return Object.fromEntries(catalog.map(({id,via})=>[id,id==='final'||scene==='full'&&id!=='ads'&&!extra.includes(id)||
  scene==='daily'&&['lan','ai','youtube','google','github','telegram','domestic'].includes(id)||
  scene==='global'&&id==='lan'?via:'off']));
}
function validCustom(rule){
 const [kind,value,...extra]=rule.split(',');
 if(extra.length||!value)return false;
 if(['DOMAIN','DOMAIN-SUFFIX'].includes(kind))return /^(?:[a-z0-9_-]+\.)*[a-z0-9_-]+$/i.test(value);
 const [ip,mask,...rest]=value.split('/'),v=kind==='IP-CIDR'?4:kind==='IP-CIDR6'?6:0;
 return !!v&&isIP(ip)===v&&!rest.length&&/^\d+$/.test(mask)&&+mask<=(v===4?32:128);
}
export function scenario(s){
 const {scene='legacy',business={},fixedBack='',dnsMode=s.templateId?'inherit':'default',resolvers=[],
  templateHash='',exitMode=scene==='fixed'?'fixed':'pool',customRules=[]}=s;
 const invalid=()=>{throw Error('EXPORT_INVALID_SETTINGS');};
 if(!['fixed','pool'].includes(exitMode)||!Array.isArray(customRules)||customRules.length>250||
    customRules.some(r=>typeof r!=='string'||r.length>300||!validCustom(r)))invalid();
 if(scene!=='legacy'&&!Object.hasOwn(scenes,scene)||!clientFor(s.target).dns.includes(dnsMode)||
    !Array.isArray(resolvers)||resolvers.length>8||resolvers.some(v=>typeof v!=='string'||!isIP(v))||
    typeof templateHash!=='string'||templateHash.length>128||typeof fixedBack!=='string'||fixedBack.length>200||
    !business||typeof business!=='object'||Array.isArray(business))invalid();
 for(const [key,value] of Object.entries(business)){
  if(key!=='custom'&&!catalog.some(x=>x.id===key)||typeof value!=='string'||!['off','proxy','DIRECT','REJECT'].includes(value)&&
     !/^exit:[^\x00-\x1f,]{1,200}$/.test(value)||key==='final'&&value==='off')invalid();
 }
 return {scene,business,fixedBack,dnsMode,resolvers,templateHash,
  ...s.exitMode!==undefined?{exitMode}:{},...s.customRules!==undefined?{customRules}:{}};
}
export function applyScene(built,s,selected){
 const {config:c,errors,notes}=built,groups=c['proxy-groups'];
 const {scene,dnsMode}=s,summary=[];
 const picker=groups.find(g=>g.name===built.master);
 if(isFixed(s)){
  if(s.routingMode!=='per-back'||!s.fixedBack||!selected.length||selected.some(r=>r.backKey!==s.fixedBack))
   errors.push('请使用按后置优选，明确指定一个有效后置，检查其他固定项。');
  if((!s.templateId&&picker?.proxies.length!==1)||built.policies.length!==1||!built.policies.some(p=>p.backKey===s.fixedBack))errors.push('固定出口缺少唯一有效的路径组');
 }
 if(scene!=='legacy'&&!s.templateId){
  const choices={...defaultsFor(scene),...s.business};
  c.rules=[];
  const source=scene==='custom'?[{id:'custom',label:'自定义规则',rules:s.customRules??[]},...catalog]:catalog;
  if(scene==='custom'&&s.customRules?.length&&!choices.custom)choices.custom='proxy';
  for(const {id,label,rules} of source){
   const via=choices[id];
   if(!via||via==='off'||!rules.length)continue;
   const target=via==='proxy'?built.master:via.startsWith('exit:')?built.policies.find(p=>p.backKey===via.slice(5))?.name:via;
   if(!target||target.includes(',')||isFixed(s)&&!['proxy','REJECT','exit:'+s.fixedBack].includes(via)){
    errors.push(label+' 的出口无效或违反固定后置限制');continue;
   }
   let name=target;
   if(!['lan','final'].includes(id)&&target!=='REJECT'){
    name='分流 · '+label;
    if([...groups,...c.proxies].some(n=>n.name===name)){errors.push(label+' 策略组重名');continue;}
    // Let a device override the default for each built-in business without
    // ever offering a raw front. Explicit business choices stay pinned.
    const choices=via==='proxy'&&!s.business[id]&&['smart','ai','streaming'].includes(scene)&&s.format!=='xray'?
     built.policies.map(p=>p.name):[];
    groups.push({name,type:'select',proxies:[target,...choices]});
   }
   for(const rule of rules)c.rules.push(rule+','+name+(rule.startsWith('IP-CIDR')?',no-resolve':''));
   summary.push({id,label,target,group:name,count:rules.length});
  }
  if(!c.rules.at(-1)?.startsWith('MATCH,'))errors.push('缺少兜底规则');
  if(['daily','full'].includes(scene))notes.push({status:'提示',field:'离线分流',detail:'仅覆盖目录中的域名与网段，未命中走兜底，未加载完整 GEO。'});
 }
 if(dnsMode==='default')delete c.dns;
 else if(dnsMode!=='inherit'){
  if(dnsMode==='custom'&&!s.resolvers.length)errors.push('请填写 DNS 服务器 IP');
  c.dns={enable:true,nameserver:s.resolvers.length?s.resolvers:['system'],
   ...dnsMode!=='custom'?{'enhanced-mode':dnsMode}:{}};
 }
 return summary;
}
