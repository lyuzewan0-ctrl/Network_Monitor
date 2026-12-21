import {isIP} from 'node:net';
import {clientFor} from './export-clients.mjs';

// Ordered, intentionally small offline examples. No GEO or CDN dependency.
export const scenes={minimal:'极简',daily:'日常分流',full:'全功能',fixed:'固定出口',global:'全局代理'};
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
 ['final','兜底','proxy',['MATCH']]
].map(([id,label,via,rules])=>({id,label,via,rules}));
export function defaultsFor(scene){
 return Object.fromEntries(catalog.map(({id,via})=>[id,id==='final'||scene==='full'&&id!=='ads'||
  scene==='daily'&&['lan','ai','youtube','google','github','telegram','domestic'].includes(id)||
  scene==='global'&&id==='lan'?via:'off']));
}
export function scenario(s){
 const {scene='legacy',business={},fixedBack='',dnsMode=s.templateId?'inherit':'default',resolvers=[],
  templateHash=''}=s;
 const invalid=()=>{throw Error('EXPORT_INVALID_SETTINGS');};
 if(scene!=='legacy'&&!Object.hasOwn(scenes,scene)||!clientFor(s.target).dns.includes(dnsMode)||
    !Array.isArray(resolvers)||resolvers.length>8||resolvers.some(v=>typeof v!=='string'||!isIP(v))||
    typeof templateHash!=='string'||templateHash.length>128||typeof fixedBack!=='string'||fixedBack.length>200||
    !business||typeof business!=='object'||Array.isArray(business))invalid();
 for(const [key,value] of Object.entries(business)){
  if(!catalog.some(x=>x.id===key)||typeof value!=='string'||!['off','proxy','DIRECT','REJECT'].includes(value)&&
     !/^exit:[^\x00-\x1f,]{1,200}$/.test(value)||key==='final'&&value==='off')invalid();
 }
 return {scene,business,fixedBack,dnsMode,resolvers,templateHash};
}
export function applyScene(built,s,selected){
 const {config:c,errors,notes}=built,groups=c['proxy-groups'];
 const {scene,dnsMode}=s,summary=[];
 const picker=groups.find(g=>g.name===built.master);
 if(scene==='fixed'){
  if(s.templateId||s.routingMode!=='per-back'||!s.fixedBack||!selected.length||selected.some(r=>r.backKey!==s.fixedBack))
   errors.push('请使用按后置优选，明确指定一个有效后置，检查其他固定项。固定出口不能叠加自定义模板。');
  if(!picker||picker.proxies.length!==1||!built.policies.some(p=>p.backKey===s.fixedBack))errors.push('固定出口缺少唯一有效的路径组');
 }
 if(scene!=='legacy'&&!s.templateId){
  const choices={...defaultsFor(scene),...s.business};
  c.rules=[];
  for(const {id,label,rules} of catalog){
   const via=choices[id];
   if(via==='off')continue;
   const target=via==='proxy'?built.master:via.startsWith('exit:')?built.policies.find(p=>p.backKey===via.slice(5))?.name:via;
   if(!target||target.includes(',')||scene==='fixed'&&!['proxy','REJECT','exit:'+s.fixedBack].includes(via)){
    errors.push(label+' 的出口无效或违反固定后置限制');continue;
   }
   let name=target;
   if(!['lan','final'].includes(id)&&target!=='REJECT'){
    name='分流 · '+label;
    if([...groups,...c.proxies].some(n=>n.name===name)){errors.push(label+' 策略组重名');continue;}
    groups.push({name,type:'select',proxies:[target]});
   }
   for(const rule of rules)c.rules.push(rule+','+name+(rule.startsWith('IP-CIDR')?',no-resolve':''));
   summary.push({label,target,count:rules.length});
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
