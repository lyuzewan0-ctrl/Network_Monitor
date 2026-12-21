import https from 'node:https';
import {lookup} from 'node:dns/promises';
import {BlockList,isIP} from 'node:net';
import {parse,checkedURL} from '../shared/subscriptions.mjs';
import {safeName,yaml} from './subscription-model.mjs';
import {configHash} from './source-catalog.mjs';

const invalid=()=>{throw Error('EXPORT_INVALID_TEMPLATE');};
const maxBytes=5*1024*1024;
const record=o=>o&&typeof o==='object'&&!Array.isArray(o);
const forbidden=new BlockList();
for(const entry of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
 '172.16.0.0/12','192.0.0.0/24','192.168.0.0/16','198.18.0.0/15','224.0.0.0/3']){
 const [ip,n]=entry.split('/');forbidden.addSubnet(ip,+n);
}
// Template fetching is opt-in. Pin one public A record and reject all redirects,
// nested includes and proxy fallback. No provider receives subscription data.
export async function fetchTemplate(value){
 const url=checkedURL(value);
 if(url.port||url.hostname.includes(':')||url.hash)invalid();
 const signal=AbortSignal.timeout(15000);
 const {address}=await Promise.race([lookup(url.hostname,{family:4}),new Promise((_,reject)=>
  signal.addEventListener('abort',()=>reject(Error('EXPORT_TEMPLATE_DOWNLOAD')),{once:true}))]);
 if(forbidden.check(address))invalid();
 return new Promise((resolve,reject)=>{
  const fail=()=>reject(Error('EXPORT_TEMPLATE_DOWNLOAD'));
  const req=https.get(url,{agent:false,signal,family:4,lookup:(_h,_o,done)=>done(null,address,4)},res=>{
   if(res.statusCode!==200){res.destroy();return fail();}
   const chunks=[];let size=0;
   res.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){req.destroy();fail();}else chunks.push(chunk);});
   res.once('end',()=>resolve(Buffer.concat(chunks)));res.once('error',fail);
  });
  req.once('error',fail);
 });
}
function sourceName(value){
 try{return new URL(value).hostname;}catch{return '地址无效';}
}
export function parseTemplate(raw){
 if(typeof raw!=='string'||!raw||Buffer.byteLength(raw)>maxBytes)invalid();
 let doc;
 try{doc=parse(Buffer.from(raw));if(Buffer.byteLength(JSON.stringify(doc))>maxBytes*2)invalid();}catch{invalid();}
 if(!record(doc)||doc.proxies!=null&&!Array.isArray(doc.proxies)||!Array.isArray(doc.rules)||
  !Array.isArray(doc['proxy-groups']))throw Error('EXPORT_TEMPLATE_NOT_COMPLETE');
 if(doc.rules.some(r=>typeof r!=='string')||doc['proxy-groups'].some(g=>!record(g)||typeof g.name!=='string'||
  typeof g.type!=='string'||g.proxies!=null&&(!Array.isArray(g.proxies)||g.proxies.some(n=>typeof n!=='string')))||
  doc.proxies?.some(n=>typeof n?.name!=='string')||doc.dns!=null&&!record(doc.dns)||
  Object.values(doc['rule-providers']??{}).some(p=>!record(p)))invalid();
 return doc;
}
export function convertIni(raw){
 const doc={'proxy-groups':[],rules:[],'rule-providers':{}},issues=[],changes=[];
 for(const [i,line] of raw.split(/\r?\n/).entries()){
  const t=line.trim(),issue=msg=>issues.push('第 '+(i+1)+' 行 · '+msg);
  if(!t||/^(;|#|\[custom\]$)/i.test(t))continue;
  const at=t.indexOf('='),key=t.slice(0,at).trim(),value=t.slice(at+1).trim();
  if(key==='ruleset'){
   const comma=value.indexOf(','),policy=value.slice(0,comma).trim(),source=value.slice(comma+1).trim();
   if(comma<1){issue('规则缺少策略或来源');continue;}
   if(/^\[\](FINAL|MATCH)$/.test(source))doc.rules.push('MATCH,'+policy);
   else if(/^\[\](DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|IP-CIDR6?|GEOIP|GEOSITE),[^,]+(,no-resolve)?$/.test(source))
    doc.rules.push(source.slice(2).replace(/,no-resolve$/,'')+','+policy+(source.endsWith(',no-resolve')?',no-resolve':''));
   else if(/^https:\/\/[^,]+$/i.test(source)){
    const name='acl'+(i+1);
    try{checkedURL(source);}catch{issue('规则集地址无效');continue;}
    if(!/\.(list|txt)$/i.test(new URL(source).pathname)){issue('只支持 classical 文本列表，不能按后缀转换');continue;}
    doc['rule-providers'][name]={type:'http',behavior:'classical',format:'text',url:source,interval:86400};
    doc.rules.push('RULE-SET,'+name+','+policy);
    changes.push(name+' 外部文本规则 · '+sourceName(source));
   }else issue('规则、外部格式或参数不支持');
  }else if(key==='custom_proxy_group'){
   const [name,type,...members]=value.split(String.fromCharCode(96));
   if(!name||!['select','url-test','fallback','load-balance'].includes(type)){issue('策略组类型不支持');continue;}
   const g={name,type,proxies:[]};
   if(type!=='select'){
    const timing=members.pop()??'',url=members.pop()??'';
    const match=/^(\d+)(?:,(\d*),(\d*))?$/.exec(timing);
    if(!match||!/^https:\/\//.test(url)||+match[1]<1){issue('健康检查参数不支持');continue;}
    try{checkedURL(url);}catch{issue('检查地址无效');continue;}
    Object.assign(g,{url,interval:+match[1]});
    if(match[2])g.timeout=Number(match[2])*1000;
    if(match[3]){if(type!=='url-test')issue('此组不支持容差');else g.tolerance=Number(match[3]);}
   }
   for(const m of members){
    if(m==='.*')g.proxies.push('__PROXY_NODES__');
    else if(m.startsWith('[]')&&m.length>2)g.proxies.push(m.slice(2));
    else issue('不支持正则、脚本或动态成员（第 '+(members.indexOf(m)+1)+' 项）');
   }
   if(!g.proxies.length)issue('策略组没有可映射的成员');
   doc['proxy-groups'].push(g);
  }else if(['enable_rule_generator','overwrite_original_rules'].includes(key)&&value==='true')
   changes.push('第 '+(i+1)+' 行 · 使用转换后的有序规则');
  else issue('未支持的指令或脚本');
 }
 if(!doc.rules.length||!doc['proxy-groups'].length)issues.push('缺少规则或策略组');
 return {doc,issues,changes};
}
export function rebuildTemplate(template,s){
 const doc=structuredClone(template.doc),groups=doc['proxy-groups']??[];
 const errors=[...template.issues??[]],changes=[...template.changes??[]];
 const names=new Set(groups.map(g=>g.name));
 const relays=new Set(groups.map(g=>g['dialer-proxy-group']).filter(Boolean));
 for(const g of groups){
  const via=g['dialer-proxy-group'];
  if(via!==undefined){
   if(!names.has(via)||via===g.name||relays.has(g.name)||s.routingMode==='ordinary')
    errors.push('无法映射 dialer-proxy-group · '+safeName(g.name)+'，请使用已选双跳或编辑模板');
   else changes.push(safeName(g.name)+' 的中转关系由已入选完整链路替代，不单独开放前置');
   delete g['dialer-proxy-group'];
  }
  if(via||relays.has(g.name)||g.proxies?.some(n=>/^__PROXY_(NODES|PROVIDERS)__$/.test(n))){
   g.proxies=(g.proxies??[]).filter(n=>!['__PROXY_NODES__','__PROXY_PROVIDERS__'].includes(n));
   g['include-all']=true;
   changes.push(safeName(g.name)+' · 展开已选成员，移除 provider 引用');
   for(const key of ['filter','exclude-filter','exclude-type'])if(g[key])changes.push(safeName(g.name)+' · '+key+' 由实际监控选择替代');
  }
 }
 // The pinned Redir-Host V3 uses a historical DNS fragment for the picker.
 // Only translate this exact alias in a V3 graph with one unambiguous selector.
 if(relays.size&&doc.dns&&!names.has('🚀 节点选择')&&groups.filter(g=>g.name==='🚀 手动选择'&&g.type==='select').length===1){
  let replaced=false;
  const map=value=>{
   if(Array.isArray(value))return value.map(map);
   if(record(value))return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,map(v)]));
   if(typeof value==='string'&&value.endsWith('#🚀 节点选择')){
    replaced=true;return value.replace(/#🚀 节点选择$/,'#🚀 手动选择');
   }
   return value;
  };
  doc.dns=map(doc.dns);
  if(replaced)changes.push('V3 DNS 的旧组名 🚀 节点选择 映射至 🚀 手动选择');
 }
 if(doc.rules?.some((r,i)=>i<doc.rules.length-1&&/^MATCH,/.test(r)))errors.push('兜底规则遮蔽后续规则，请调整顺序');
 if(/__PROXY_[A-Z_]+__|dialer-proxy-group/.test(JSON.stringify(doc)))errors.push('仍有无法映射的占位符或拨号组');
 return {...template,doc,errors,changes};
}
export function revision(templates,id,hash){
 const t=Object.hasOwn(templates,id)?templates[id]:null;
 if(!t||!hash||hash===t.hash)return t;
 return t.history?.find(v=>v.hash===hash);
}
export function describeTemplate(t){
 const {id,name,updatedAt,hash,destination,format='clash',issues=[],changes=[],source,doc}=t;
 const providers=Object.entries(doc?.['rule-providers']??{}).map(([key,p])=>
  safeName(key)+' · '+(p?.url?sourceName(p.url):'本地'));
 return {id,name,updatedAt,hash,destination,format,issues,changes,providers,remote:!!source,
  versions:[t,...t.history??[]].map(({hash,updatedAt,doc})=>({hash,updatedAt,rules:doc?.rules?.length??0,groups:doc?.['proxy-groups']?.length??0}))};
}
export function withVersion(templates,item){
 const prior=templates[item.id],history=prior?[prior,...prior.history??[]].filter(v=>v.hash!==item.hash)
  .map(({history,...v})=>v):[];
 return {...templates,[item.id]:{...item,history}};
}
function validNetwork(value,type){
 const [addr,mask,...extra]=value.split('/'),family=isIP(addr);
 return !!family&&(!type||family===(type==='IP-CIDR6'?6:4))&&!extra.length&&/^\d+$/.test(mask)&&+mask<=(family===4?32:128);
}
function validRule(value,behavior){
 if(behavior==='ipcidr')return validNetwork(value);
 if(behavior==='domain')return /^[+*.a-z\d_-]+$/i.test(value);
 const [kind,match,flag,...extra]=value.split(',');
 if(extra.length||!match||flag!==undefined&&flag!=='no-resolve')return false;
 if(['IP-CIDR','IP-CIDR6'].includes(kind))return validNetwork(match,kind);
 return ['DOMAIN','DOMAIN-SUFFIX','DOMAIN-KEYWORD','GEOIP','GEOSITE'].includes(kind)&&!/[\s]/.test(match);
}
export async function cacheRules(t,fetch){
 const doc=structuredClone(t.doc),changes=[];let bytes=0;
 const providers=Object.entries(doc['rule-providers']??{}).filter(([,p])=>p.type==='http');
 if(!providers.length||providers.length>16)invalid();
 for(const [key,p] of providers){
  if(!['classical','domain','ipcidr'].includes(p.behavior)||!['yaml','text'].includes(p.format??'yaml')||p.header||p.proxy)invalid();
  const raw=await fetch(checkedURL(p.url).href);
  if((bytes+=raw.length)>10*1024*1024)invalid();
  const payload=p.format==='text'?raw.toString().split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#')):parse(raw)?.payload;
  if(!Array.isArray(payload)||!payload.length||payload.length>100000||payload.some(v=>typeof v!=='string'||
    /[<>\r\n]|https?:|RULE-SET|SUB-RULE/i.test(v)||!v.trim()||
    !validRule(v,p.behavior)))invalid();
  doc['rule-providers'][key]={type:'inline',behavior:p.behavior,payload};
  changes.push(safeName(key)+' · 缓存 '+payload.length+' 条，来源 '+sourceName(p.url));
 }
 return {doc,changes};
}
// Never return source nodes, controller keys or source URLs in an editor.
export function editableCopy(t){
 const doc=t.doc;
 const copy={'proxy-groups':doc['proxy-groups'],rules:doc.rules};
 const raw=yaml.stringify(copy);
 if(/https?:\/\/|password|secret|token|header/i.test(raw))invalid();
 return raw;
}
export function diffTemplate(a,b){
 return [...new Set([...Object.keys(a?.doc??{}),...Object.keys(b.doc)])].filter(key=>
  configHash(a?.doc?.[key]??null)!==configHash(b.doc[key]??null)).map(safeName);
}
export function conversionCopy(source,destination,client){
 if(client.nodes||client.legacy||source.format==='ini')invalid();
 const doc=structuredClone(source.doc),issues=[...source.issues??[]],changes=[...source.changes??[]];
 const allowed=['proxies','proxy-providers','payload','mode','proxy-groups','rules','rule-providers','sub-rules'];
 for(const [key,value] of Object.entries(doc)){
  if(allowed.includes(key))continue;
  if(key==='dns'&&client.dns.includes('inherit'))continue;
  changes.push(safeName(key)+' · 不继承，由客户端配置');
  delete doc[key];
 }
 for(const g of doc['proxy-groups']??[]){
  if(!client.policies.includes(g.type))issues.push(safeName(g.name)+' · 策略不等价，请编辑副本后重试');
 }
 if(client.validator!=='mihomo'){
  for(const key of Object.keys(doc['rule-providers']??{}))issues.push('不能等价转换规则集 · '+safeName(key));
  for(const [i,r]of (doc.rules??[]).entries())if(!/^(DOMAIN(-SUFFIX|-KEYWORD)?|IP-CIDR6?|MATCH),/.test(r))
   issues.push('第 '+(i+1)+' 条规则无法转换');
  if(doc['sub-rules'])issues.push('不支持子规则');
 }
 changes.push('保留规则顺序与可映射策略组。来源版本 '+source.hash.slice(0,8)+'，目标 '+client.label);
 return {id:'copy-'+configHash([source.id,destination]).slice(0,24),name:source.name+' · '+client.label,format:'converted',
  destination,doc,changes,issues};
}
