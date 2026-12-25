import {checkedURL} from '../shared/subscriptions.mjs';
import {ordinaryCompare} from './ordinary-export.mjs';
import {region} from './core.mjs';
import {configHash} from './source-catalog.mjs';
import {policyNames,readableNames,exitTags,legacyNames} from './export-names.mjs';
import {buildPolicyGroup,supportedType} from './path-policy.mjs';
const builtin=new Set(['DIRECT','REJECT','REJECT-DROP','PASS','COMPATIBLE','GLOBAL']);
const sections={rules:['rules','rule-providers','sub-rules','proxy-groups'],dns:['dns'],hosts:['hosts'],sniffer:['sniffer'],ipv6:['ipv6'],geo:['geodata-mode','geodata-loader','geo-auto-update','geo-update-interval','geox-url','geosite-matcher'],connections:['unified-delay','tcp-concurrent','find-process-mode','global-client-fingerprint','keep-alive-interval','keep-alive-idle','disable-keep-alive','global-ua']};
const localKeys=['port','socks-port','mixed-port','redir-port','tproxy-port','allow-lan','bind-address','authentication','skip-auth-prefixes','lan-allowed-ips','lan-disallowed-ips','external-controller','external-controller-tls','external-controller-unix','external-controller-pipe','external-ui','external-ui-url','external-ui-name','external-doh-server','secret','tls','tun','listeners'];
// Split only top-level commas, preserving logical rule expressions and order.
export function ruleParts(value){let level=0,start=0,out=[];for(let i=0;i<value.length;i++){if(value[i]==='(')level++;if(value[i]===')')level--;if(value[i]===','&&level===0){out.push(value.slice(start,i));start=i+1;}}out.push(value.slice(start));return out;}
export function buildExport(data,selection,template,previousAliases={},legacy=false){
 const s=selection.settings,errors=[],notes=[],dependencies=[],doc=template?.doc??{},out={mode:'rule','log-level':'warning'},groups=structuredClone(s.inherit.rules?doc['proxy-groups']??[]:[]);
 const known=new Set(['proxies','proxy-providers','payload','mode','log-level','profile',...localKeys,...Object.values(sections).flat()]);
 const note=(status,field,detail,code)=>notes.push({status,field,detail,...code&&{code}});
 if(template)for(const k of Object.keys(doc))if(!known.has(k))note('未采用',k,'未知或不兼容字段；需人工检查，未复制其值');
 for(const [section,keys]of Object.entries(sections))for(const key of keys)if(doc[key]!==undefined&&key!=='proxy-groups'){
  if(s.inherit[section]){out[key]=structuredClone(doc[key]);note('已继承',key,'保留来源内容及顺序');}else note('未采用',key,'继承选项已关闭','INHERITANCE_DISABLED');
 }
 function audit(object,allowed,prefix){if(!object||typeof object!=='object'||Array.isArray(object))return;for(const key of Object.keys(object))if(!allowed.includes(key)){delete object[key];note('未采用',prefix+'.'+key,'未知或不兼容字段');}}
 audit(out.dns,['enable','cache-algorithm','prefer-h3','listen','ipv6','enhanced-mode','fake-ip-range','fake-ip-range6','fake-ip-filter','fake-ip-filter-mode','use-hosts','use-system-hosts','respect-rules','default-nameserver','nameserver','fallback','nameserver-policy','proxy-server-nameserver','proxy-server-nameserver-policy','direct-nameserver','direct-nameserver-follow-policy','fallback-filter'],'dns');
 audit(out.dns?.['fallback-filter'],['geoip','geoip-code','geosite','ipcidr','domain'],'dns.fallback-filter');
 audit(out.sniffer,['enable','force-dns-mapping','parse-pure-ip','override-destination','sniff','force-domain','skip-domain','skip-src-address','skip-dst-address'],'sniffer');
 audit(out.sniffer?.sniff,['HTTP','TLS','QUIC'],'sniffer.sniff');
 for(const [key,value]of Object.entries(out.sniffer?.sniff??{}))audit(value,['ports','override-destination'],'sniffer.sniff.'+key);
 audit(out['geox-url'],['geoip','geosite','mmdb','asn'],'geox-url');
 if(doc['proxy-groups'])note(s.inherit.rules?'已调整':'未采用','proxy-groups',s.inherit.rules?'保留业务策略组，重建节点引用与地区匹配':'规则继承已关闭，使用简洁策略组');
 for(const k of localKeys)if(doc[k]!==undefined)note('未采用',k,'使用本次本机设置，来源监听器与密钥不复制');
 if(doc.profile)note('未采用','profile','来源运行状态与选择缓存不复制');
 const ordinary=s.routingMode==='ordinary';
 const extendedChain=!ordinary&&!['mihomo','concord'].includes(s.target);
 // Keep imported rule references to 节点选择 pointing to the actual node picker.
 const selector=ordinary?groups.findIndex(g=>g.name==='节点选择'):-1;
 if(selector>=0){
  groups.splice(selector,1);
  if(groups.some(g=>g.name==='节点选择'))errors.push('模板中有多个同名的节点选择组');
  note('已调整','节点选择','用本次入选名单重建模板中的同名策略组，保留引用它的规则。');
 }
 const nodes=Object.values(data.sources).filter(src=>!ordinary||src.kind==='front').flatMap(src=>(src.nodes??[]).map(n=>({...n,sourceName:src.name}))),byKey=new Map(nodes.map(n=>[n.key,n]));
 const occupied=new Set([...builtin,...groups.map(g=>g.name)]);
 function unique(base){let name=base,index=2;while(occupied.has(name))name=base+'（'+index+++'）';occupied.add(name);return name;}
 const free=s.routingMode==='free',perBack=s.routingMode==='per-back',standalone=perBack&&!legacy&&!groups.length;
 const master=unique(ordinary||standalone?'节点选择':free?'出口选择':'链式出口'),frontGroup=free?unique('前置选择'):null;
 let needsMaster=!perBack||standalone||legacy;
 const fallback=()=>{needsMaster=true;return master;};
 // The scores only affect membership and the order inside each policy.
 // A score change must never reorder exits or rewrite unrelated definitions.
 const rows=perBack?[...selection.selected].sort((a,b)=>a.id.localeCompare(b.id)):selection.selected;
 const frontKeys=ordinary?[]:[...new Set(rows.map(p=>p.frontKey))],backKeys=ordinary?[]:[...new Set(rows.map(p=>p.backKey))];
 if(perBack){frontKeys.sort();backKeys.sort();}
 const combinations=frontKeys.length*backKeys.length;
 if(free&&combinations!==selection.selected.length)errors.push(`自由搭配会允许 ${combinations} 个交叉组合，但当前仅入选 ${selection.selected.length} 个。为保留数量上限、固定／排除、范围和核验筛选，请改用固定组合模式，或调整选择使交叉组合全部入选。`);
 const inventory=perBack?Object.values(data.sources).filter(src=>src.kind==='back').flatMap(src=>src.nodes??[]):[];
 const tags=exitTags(inventory);
 const entries=ordinary?rows.map(n=>({id:'pair:'+n.id,base:n.name,source:n.source})):frontKeys.map(key=>{const f=byKey.get(key);return {id:'front:'+key,base:free?f.name:'前置｜'+f.name,source:f.sourceName};});
 if(free)for(const key of backKeys){const b=byKey.get(key);entries.push({id:'back:'+key,base:b.name,source:b.sourceName});}
 else if(!ordinary)for(const p of rows){const f=byKey.get(p.frontKey),b=byKey.get(p.backKey);entries.push({id:'pair:'+p.id,tag:tags.get(b.key),base:perBack&&!legacy?f.name+' · '+tags.get(b.key):f.name+' → '+b.name,source:f.sourceName+' → '+b.sourceName});}
 if(perBack)for(const key of backKeys)entries.push({id:'exit:'+key,base:(legacy?'出口｜':'')+byKey.get(key).name});
 // Escape display labels before allocating aliases so groups, rules and
 // preview all use the same unique name. Credentials are never rewritten.
 if(['shadowrocket','loon-conf','qx-conf'].includes(s.format)||!ordinary&&s.format==='surge'){
  const label=str=>str.replace(/[,;#=\[\]"'\\/\u2028\u2029]/gu,'·');
  for(const e of entries)for(const key of ['base','tag','source'])if(e[key])e[key]=label(e[key]);
 }
 const stable=perBack||ordinary&&(s.policy.type==='smart'||Object.values(s.policy.overrides).includes('smart'));
 const names=stable&&legacy?legacyNames(entries,occupied,previousAliases):stable?policyNames(entries,occupied,previousAliases,inventory):readableNames(entries,occupied);
 const fNames=new Map(),pairNames=new Map(),proxies=[],naming=[],exitGroups=[],policies=[];
 if(ordinary){
  for(const row of rows){
   const name=names.get('pair:'+row.id);
   pairNames.set(row.id,name);
   proxies.push({...structuredClone(byKey.get(row.id).config),name});
   naming.push({kind:'普通节点',name,source:row.source,dialer:'—'});
  }
  const addGroup=(label,key,list)=>{
   const {group,preview}=buildPolicyGroup(unique(label),key,list,pairNames,s,legacy);
   exitGroups.push(group);policies.push(preview);
  };
  if(s.format!=='xray'&&rows.length&&s.globalGroup)addGroup('全局优选','all',[...rows].sort(ordinaryCompare(s.by)));
  if(s.format!=='xray'&&s.regionGroups){
   const labels=new Intl.DisplayNames('zh-CN',{type:'region'});
   for(const code of new Set(rows.map(n=>n.region))){
    addGroup((code==='OTHER'?'其他地区':labels.of(code))+'优选',code,rows.filter(n=>n.region===code));
   }
  }
 }else for(const key of frontKeys){
  const f=byKey.get(key),name=names.get('front:'+key);
  if(perBack&&f.config['dialer-proxy'])errors.push('前置不能依赖其他拨号节点：'+name);
  fNames.set(key,name);
  proxies.push({...structuredClone(f.config),name});
  naming.push({kind:'前置',name,source:f.sourceName,dialer:'—'});
 }
 const emitted=new Set();
 if(!ordinary)for(const p of rows){
  const f=byKey.get(p.frontKey),b=byKey.get(p.backKey),name=names.get((free?'back:'+p.backKey:'pair:'+p.id)),dialer=free?frontGroup:fNames.get(p.frontKey);
  pairNames.set(p.id,name);
  if(emitted.has(name))continue;
  emitted.add(name);
  if(extendedChain&&b.config['dialer-proxy'])errors.push('后置已带有其他拨号依赖，请先核对来源。');
  proxies.push({...structuredClone(b.config),name,'dialer-proxy':dialer});
  naming.push({kind:free?'出口':'固定组合',name,source:free?b.sourceName:f.sourceName+' → '+b.sourceName,dialer});
 }
 const exitRegions=new Map();
 if(free||perBack)for(const key of backKeys){
  const paths=rows.filter(p=>p.backKey===key),regions=new Set(paths.map(p=>p.region));
  exitRegions.set(key,(perBack||paths.length===frontKeys.length)&&regions.size===1&&!regions.has('未知')?paths[0].region:'未知');
  if(perBack){
   const {group,preview}=buildPolicyGroup(names.get('exit:'+key),key,paths,pairNames,s,legacy);
   exitGroups.push(group);policies.push(preview);
  }
 }
 const paths=perBack?exitGroups.map(g=>g.name):[...new Set(pairNames.values())],sourceNodes=new Set([...(doc.proxies??doc.payload??[]).map(n=>n.name),...Object.values(doc['proxy-providers']??{}).flatMap(p=>(p.payload??[]).map(n=>n.name)),...Object.values(data.sources).filter(src=>src.id===template?.id).flatMap(src=>(src.nodes??[]).map(n=>n.name))]);
 note('已调整','节点名称',stable?'沿用监控名称，重名时添加短标识。链式组合在前置名后标注后置简称。':'保留原名；重名时添加来源，再使用短编号区分。内部身份不作为显示名称');
 if(ordinary)note('已调整','节点选择','全部入选节点可直接选择，优选组复用同一份节点定义。');
 else note('已调整','链式结构',perBack?'按后置分组，每个成员都是经独立前置拨号的完整路径。组内切换保持相同后置，实际 IP 由提供商决定。':free?'自由搭配：先选前置，再选出口；切换前置会改变路径。下方监测、核验和地区证据仅属于具体组合，不代表切换后的实时状态':'固定组合：每个“前置 → 出口”保持具体拨号关系；前置定义不加入业务策略组');
 const groupNames=new Set(groups.map(g=>g.name));if(groupNames.size!==groups.length||groups.some(g=>typeof g.name!=='string'||builtin.has(g.name)))errors.push('模板策略组名称重复或与内置出站冲突');
 const target=(name,where)=>{if(ordinary&&name===master)return master;if(name==='GLOBAL'){note('已调整',where,ordinary?'GLOBAL 使用节点选择组':'GLOBAL 收敛至链式出口总组，避免直接使用前置');return fallback();}if(builtin.has(name)||groupNames.has(name))return name;if(sourceNodes.has(name))return fallback();errors.push(where+' 含失效策略引用：'+String(name).replace(/https?:\/\/\S+/g,'[地址]'));return 'REJECT';};
 for(const g of groups){
  const country=region(g.name),isRegion=country!=='OTHER',filtered=perBack?
   policies.filter(group=>exitRegions.get(group.backKey)===country).map(group=>group.name):
   [...new Set(rows.filter(p=>(free?exitRegions.get(p.backKey):p.region)===country).map(p=>pairNames.get(p.id)))];
  const expansion=g.use?.length||g['include-all']||g['include-all-proxies']||g['include-all-providers'];
  if(isRegion){g.proxies=filtered.length?filtered:[s.regionFallback==='chain'?fallback():'REJECT'];note('已调整',g.name,filtered.length?'按出口地区 '+country+' 匹配 '+filtered.length+' 条':'最终出口地区 '+country+' 无有效匹配；回退到'+(s.regionFallback==='chain'?master:'拒绝连接'),filtered.length?'REGION_MATCH':'REGION_FALLBACK');}
  else {g.proxies=[...new Set([...(g.proxies??[]).flatMap(n=>sourceNodes.has(n)?paths:[target(n,'策略组 '+g.name)]),...(expansion?paths:[])])];if(!g.proxies.length){g.proxies=[fallback()];note('已调整',g.name,'空组回退到'+master);}}
  if(isRegion&&(free||perBack))note('已调整',g.name+'.地区依据','仅当该出口经所有入选前置的有效最终地区一致时归入地区组；证据不足或不一致时采用地区缺口回退');
  for(const key of ['use','include-all','include-all-proxies','include-all-providers','filter','exclude-filter','exclude-type'])if(g[key]!==undefined){delete g[key];note('已调整',g.name+'.'+key,'已按所选具体链路展开，防止重新引入全部节点');}
  if(g['dialer-proxy']){delete g['dialer-proxy'];note('未采用',g.name+'.dialer-proxy','拨号关系由具体链式节点定义');}
  if(g['selected']){delete g.selected;note('未采用',g.name+'.selected','重新选择具体链路');}
  if(!supportedType(s.target,g.type,ordinary))errors.push('不兼容的策略组类型：'+g.name);
  if(g.type!=='select')note('已继承',g.name+'.type','保留来源业务策略类型；使用导出文件时按原参数健康检查，本次生成不发起探测');
  const compatible=new Set(['name','type','proxies','url','interval','timeout','tolerance','lazy','max-failed-times','strategy','expected-status','disable-udp','hidden','icon']);
  for(const k of Object.keys(g))if(!compatible.has(k)){delete g[k];note('未采用',g.name+'.'+k,'未知或不兼容策略组字段');}
 }
 const providerNames=new Set(Object.keys(out['rule-providers']??{})),subNames=new Set(Object.keys(out['sub-rules']??{})),subEdges=new Map();
 function rules(list,where){if(!Array.isArray(list)){errors.push(where+' 必须为规则列表');return [];}
  return list.map(rule=>{if(typeof rule!=='string'){errors.push(where+' 含非文本规则');return 'MATCH,REJECT';}const p=ruleParts(rule);
   if(p[0]==='SUB-RULE'){if(!subNames.has(p.at(-1)))errors.push('缺失子规则：'+p.at(-1));if(where!=='rules'){const edges=subEdges.get(where)??[];edges.push(p.at(-1));subEdges.set(where,edges);}return rule;}
   for(const m of rule.matchAll(/(?:^|\()RULE-SET,([^,)]+)/g))if(!providerNames.has(m[1]))errors.push('缺失规则集：'+m[1]);
   if(/GEOIP|GEOSITE/.test(rule))dependencies.push('GEO 数据文件（使用时需要匹配版本的本地数据或下载）');
   if(/IP-ASN,/.test(rule))dependencies.push('ASN 数据文件（使用时需要匹配版本的本地数据）');
   const i=p.at(-1)==='no-resolve'?p.length-2:p.length-1;if(i<1){errors.push('规则缺少策略目标');return rule;}p[i]=target(p[i],where);return p.join(',');});}
 if(out.rules)out.rules=rules(out.rules,'rules');else out.rules=['MATCH,'+fallback()];
 for(const [name,value]of Object.entries(out['sub-rules']??{}))out['sub-rules'][name]=rules(value,name);
 for(const [name,p]of Object.entries(out['rule-providers']??{})){
  audit(p,['type','behavior','format','interval','url','path','proxy','size-limit','header','payload'],'rule-providers.'+name);
  if(p.proxy)p.proxy=target(p.proxy,'规则集 '+name);
  if(p.type==='http'){dependencies.push('远程规则集：'+name+'（保留订阅地址，导出使用时下载）');try{checkedURL(p.url);}catch{errors.push('规则集 '+name+' 必须使用无账号密码的 HTTPS 地址');}p.path='./rules/'+configHash(name).slice(0,16)+'.'+(p.format==='mrs'?'mrs':p.format==='text'?'txt':'yaml');}
  else if(p.type!=='inline')errors.push('规则集 '+name+' 依赖本机文件或不支持的类型，请改为 inline 或 HTTPS');
 }
 if(out.dns){
  if(out.dns['fallback-filter']?.geoip||out.dns['fallback-filter']?.geosite?.length)dependencies.push('DNS fallback-filter GEO 数据文件');
  if(out.dns.listen){out.dns.listen='';note('已调整','dns.listen','禁用来源 DNS 监听端口');}
  const rewrite=value=>{if(Array.isArray(value))return value.map(rewrite);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>{if(k.startsWith('rule-set:'))for(const n of k.slice(9).split(','))if(!providerNames.has(n))errors.push('DNS 缺失规则集：'+n);if(k.startsWith('geosite:'))dependencies.push('DNS GEOSITE 数据文件');return [k,rewrite(v)];}));
   if(typeof value==='string'&&value.includes('#')){const [base,...rest]=value.split('#');return base+'#'+rest.join('#').split('&').map(part=>{if(part.includes('=')||['h3','disable-ipv4','disable-ipv6','RULES'].includes(part))return part;if(part===master)return fallback();return target(part,'DNS');}).join('&');}return value;};
  out.dns=rewrite(out.dns);
  if(out.dns['respect-rules']&&!out.dns['proxy-server-nameserver']?.length)errors.push('DNS respect-rules 需要 proxy-server-nameserver，避免代理解析循环');
 }
 const graph=new Map(groups.map(g=>[g.name,g.proxies.filter(n=>groupNames.has(n))]));
 function cycle(edges,label){const done=new Set(),active=new Set();function walk(n){if(active.has(n)){errors.push(label+'存在循环引用：'+n);return;}if(done.has(n))return;active.add(n);for(const k of edges.get(n)??[])walk(k);active.delete(n);done.add(n);}for(const n of edges.keys())walk(n);}
 cycle(graph,'策略组');cycle(subEdges,'子规则');
 const picker={name:master,type:'select',proxies:ordinary?[...exitGroups.map(g=>g.name),...paths,...s.format==='xray'?[]:['DIRECT']]:paths.length?[...paths]:['REJECT']};
 const extra=[];
 if(standalone&&paths.length>1&&['mihomo','concord'].includes(s.target)){
  const {url,interval,timeout,tolerance}=s.policy;
  const auto=unique('自动选择');
  // Keep a fixed exit as the initial choice. Cross-exit testing is opt-in.
  picker.proxies.push(auto);
  extra.push({name:auto,type:'url-test',proxies:paths,url,interval,timeout,tolerance,lazy:true});
 }
 out.proxies=proxies;out['proxy-providers']={};
 out['proxy-groups']=[...(free?[{name:frontGroup,type:'select',proxies:[...fNames.values()]}]:[]),
  ...(needsMaster?[picker,...exitGroups,...extra,...groups]:[...groups,...exitGroups])];
 note('已调整','proxies / proxy-providers','按所选节点重建；provider 展开为具体定义，移除远程节点依赖及自动健康检查');
 out['mixed-port']=s.local.port;out['allow-lan']=s.local.allowLan;out['bind-address']=s.local.allowLan?'*':'127.0.0.1';out['external-controller']=s.local.controller;out.secret=s.local.secret;out.tun={enable:s.local.tun};out.profile={'store-selected':perBack||ordinary,'store-fake-ip':false};
 if(s.local.tun)note('已调整','tun','独立启用 TUN；使用该文件时可能需要管理员权限与系统路由授权');
 if(out['geox-url']||out['geo-auto-update'])dependencies.push('GEO 数据下载／自动更新');
 const deps=[...new Set(dependencies)];if(deps.length&&!s.allowExternal)errors.push('模板含外部依赖；请检查依赖清单并启用“保留外部依赖”，或调整模板／继承选项');
 return {master,config:out,notes,naming,policies,aliases:stable||extendedChain?Object.fromEntries(names):{},pathNames:Object.fromEntries(pairNames),possiblePairs:free?combinations:selection.selected.length,dependencies:deps,errors:[...new Set(errors)],template:template?{id:template.id,name:template.name,updatedAt:template.updatedAt,hash:template.hash}:null};
}
