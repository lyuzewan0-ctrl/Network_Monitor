import test from 'node:test';
import assert from 'node:assert/strict';
import {ExportManager} from '../export-manager.mjs';
import {clientFor,clientSettings,filenameFor} from '../export-clients.mjs';
import {fixture,now} from './export-fixture.mjs';

export async function isolated(target,ordinary=true,state={}){
 const {data,evidence}=fixture();
 // These fixtures exercise the existing node resources, including old
 // drafts whose clientVersion and format were absent.
 if(ordinary&&clientFor(target).nodes&&!state.last&&!state.draft)state={...state,draft:{}};
 evidence.ordinary=data.sources.s.nodes.map((n,i)=>({key:n.key,active:true,configVersion:'v1',effectiveRegion:i<2?'JP':'US',
  samples:150,rankingEligible:true,riskScore:i,failureRate:0,p95:20}));
 evidence.chain.ranking.targets[0].rankingEligible=true;
 const vault={read:async()=>structuredClone(state),write:async value=>{state=structuredClone(value);}};
 const m=await new ExportManager('.',{target,ordinary,vault,library:()=>data,evidence:()=>evidence,
  publish:async()=>{},validate:async()=>{},clock:()=>now}).init();
 return {m,data,evidence,vault};
}
test('strict client, version and format boundaries; old defaults remain unchanged',async()=>{
 for(const id of ['unknown','constructor','__proto__','',null])assert.throws(()=>clientFor(id),/INVALID_TARGET/);
 assert.throws(()=>clientSettings('mihomo',true,{format:'uri'}),/FORMAT/);
 assert.throws(()=>clientSettings('mihomo',true,{clientVersion:'new'}),/FORMAT/);
 assert.equal(filenameFor('mihomo',false),'chain.yaml');
 for(const target of ['mihomo','concord'])for(const ordinary of [false,true]){
  const {m}=await isolated(target,ordinary);
  const p=await m.prepare();
  assert.equal(p.public.client.id,target);
  assert.equal(p.public.client.format,'clash');
  assert.equal(p.public.settings.policy.type,target==='concord'?'smart':'fallback');
  assert.ok(!JSON.stringify(p.public).includes('fixture-private'));
  await assert.rejects(m.draft({settings:{target:'other'}}),/INVALID_TARGET/);
 }
});
import {parseTemplate,convertIni,fetchTemplate} from '../template-library.mjs';
import {resolveDocument} from '../subscription-model.mjs';
const rawTemplate=(mode='fake-ip',proxies='proxies: null')=>[
 proxies,'dns: {enable: true, enhanced-mode: '+mode+', nameserver: [system]}',
 'proxy-groups:','  - {name: 中转, type: select, proxies: [__PROXY_PROVIDERS__]}',
 '  - {name: 业务, type: select, proxies: [__PROXY_NODES__], dialer-proxy-group: 中转}',
 'rules: ["MATCH,业务"]'].join('\n');
test('pure templates have their own parser and V3 groups never expose fronts',async()=>{
 const {m}=await isolated('mihomo',false);
 for(const mode of ['redir-host','fake-ip'])for(const field of ['proxies: null','proxies: []','']){
  const raw=rawTemplate(mode,field);
  assert.ok(parseTemplate(raw));
  await assert.rejects(resolveDocument(Buffer.from(raw)));
  const {id}=await m.importTemplate({name:'example',raw});
  const p=await m.prepare({...m.current(),templateId:id,dnsMode:'inherit'});
  assert.deepEqual(p.public.errors,[]);
  assert.doesNotMatch(JSON.stringify(p.config),/__PROXY_|dialer-proxy-group/);
  assert.equal(p.config.dns['enhanced-mode'],mode);
  const front=p.config.proxies.find(n=>!n['dialer-proxy']);
  assert.ok(p.config['proxy-groups'].every(g=>!g.proxies.includes(front.name)));
 }
});
test('daily order, custom DNS, explicit exit and broken selection fail closed',async()=>{
 const {m}=await isolated('concord');
 const p=await m.prepare({...m.current(),scene:'daily',dnsMode:'custom',resolvers:['::1']});
 assert.equal(p.config.rules.at(-1),'MATCH,节点选择');
 assert.ok(p.config.rules.findIndex(r=>r.includes('gemini.'))<p.config.rules.findIndex(r=>r.includes(',google.com,')));
 assert.deepEqual(p.config.dns.nameserver,['::1']);
 assert.doesNotMatch(p.config.rules.join(' '),/doubleclick/);
 const chain=(await isolated('mihomo',false)).m;
 const s={...chain.current(),scene:'fixed'};
 assert.ok((await chain.prepare(s)).public.errors.length);
 const good=await chain.prepare({...s,fixedBack:'b1'});
 assert.deepEqual(good.public.errors,[]);
 assert.doesNotMatch(JSON.stringify(good.config),/DIRECT/);
 assert.ok((await chain.prepare({...s,fixedBack:'b2'})).public.errors.length);
 assert.ok((await chain.prepare({...s,fixedBack:'b1',business:{ai:'DIRECT'}})).public.errors.length);
});
test('V2 source and independent copy, ordered rules, unsupported statements reported',async()=>{
 const {m}=await isolated('mihomo');
 const raw='[custom]\nruleset=AI,[]DOMAIN,a.test\nruleset=DIRECT,[]FINAL\ncustom_proxy_group=AI|select|.*|[]DIRECT'.replaceAll('|',String.fromCharCode(96));
 const copy=await m.importTemplate({name:'x',raw});
 assert.equal(m.templates()[copy.originalId].raw,raw);
 const p=await m.prepare({...m.current(),templateId:copy.id});
 assert.deepEqual(p.config.rules,['DOMAIN,a.test,AI','MATCH,DIRECT']);
 assert.deepEqual(p.public.errors,[]);
 assert.equal(convertIni(raw+'\nscript=secret\nx=other').issues.length,2);
});
test('confirmed template versions survive refresh, missing revisions stop automatic jobs',async()=>{
 const {m}=await isolated('mihomo',false);
 const first=await m.importTemplate({name:'A',raw:rawTemplate()});
 await m.draft({settings:{templateId:first.id}});
 const p=await m.prepare();await m.generate(p.public.token,p.public.token);
 const last=m.publishedLast;
 const second=await m.importTemplate({name:'A',raw:rawTemplate('redir-host')});
 assert.deepEqual(second.fields,['dns']);
 assert.equal(second.versions.length,2);
 await m.run();assert.equal(m.publishedLast,last);
 await m.importTemplate({action:'rollback',id:first.id,hash:first.hash});
 assert.equal(m.templates()[first.id].hash,first.hash);
 delete m.templates()[first.id];
 await assert.rejects(m.run(),/BLOCKED/);
 assert.equal(m.publishedLast,last);
});
test('private origins rejected, caching validated and atomic on fetch failure',async()=>{
 for(const url of ['http://example.test','https://127.0.0.1','https://[::1]','https://u:p@example.test'])await assert.rejects(fetchTemplate(url));
 const {m}=await isolated('mihomo');
 const raw='proxy-groups: []\nrules: ["RULE-SET,example,DIRECT","MATCH,GLOBAL"]\nrule-providers: {example: {type: http, behavior: classical, format: text, url: "https://example.test/token?private=1"}}';
 const first=await m.importTemplate({name:'A',raw});
 const request={action:'cache',id:first.id,allowExternal:true};
 m.templateFetch=async()=>Buffer.from('DOMAIN,a.test');
 const cached=await m.importTemplate(request);
 assert.ok(!JSON.stringify(m.status()).includes('private='));
 m.templateFetch=async()=>Buffer.from('<html>error');
 await assert.rejects(m.importTemplate(request));
 assert.equal(m.templates()[cached.id].hash,cached.hash);
});


import {uri} from '../export-nodes.mjs';
const sample={type:'ss',name:'测试 & +',server:'2001:db8::1',port:443,cipher:'aes-128-gcm',password:'p@ss:字'};
const ssUri='ss://YWVzLTEyOC1nY206cEBzczrlrZc@[2001:db8::1]:443#%E6%B5%8B%E8%AF%95%20%26%20%2B';
test('SIP002 URI UTF8 and credential boundaries, WS TLS, IPv6, repeated names',async()=>{
 assert.equal(uri(sample),ssUri);
 const node={...sample,network:'ws','ws-opts':{path:'/a?b=#',headers:{Host:'x.test'}},sni:'s.test',type:'trojan'};
 const u=new URL(uri(node));assert.equal(u.searchParams.get('security'),'tls');
 assert.equal(u.searchParams.get('sni'),'s.test');assert.equal(u.searchParams.get('path'),'/a?b=#');
 assert.equal(decodeURIComponent(u.username),sample.password);
 for(const target of ['generic','shadowrocket']){
  const {m,data}=await isolated(target);
  const rows=data.sources.s.nodes;
  rows.forEach(n=>{n.config=sample;n.name=sample.name;});
  const p=await m.prepare();
  assert.deepEqual(p.public.errors,[]);
  const lines=Buffer.from(await m.generate(p.public.token),'base64').toString().split('\n');
  assert.equal(new Set(lines).size,4);
  assert.ok(lines.every(v=>v.startsWith(ssUri.split('#')[0])));
  if(target==='generic'){
   await m.draft({settings:{format:'uri'}});
   const plain=await m.generate((await m.prepare()).public.token);
   assert.equal(plain,lines.join('\n')+'\n');
   await m.rollback();assert.equal(m.publishedLast.output,p.config.body);
  }
 }
});
test('unsupported fields never silently dropped, confirm only this preview, pinned blocks',async()=>{
 const {m,data}=await isolated('shadowrocket');
 data.sources.s.nodes[0].config=sample;
 const p=await m.prepare();
 assert.equal(p.public.skipped[0].count,3);
 assert.equal(p.public.counts.nodes,1);
 await assert.rejects(m.generate(p.public.token),/CONFIRM/);
 await m.generate(p.public.token,p.public.token);
 data.sources.s.nodes[0].config={...sample,plugin:'secret-info'};
 await assert.rejects(m.run(),/BLOCKED/);
 assert.equal(m.publishedLast.output,p.config.body);
 const failed=await m.prepare({...m.current(),pinFronts:['f1']});
 assert.ok(failed.public.errors.length);
 assert.doesNotMatch(JSON.stringify(failed.public),/secret-info/);
 await assert.rejects(m.draft({settings:{templateId:'bad'}}));
 assert.throws(()=>clientSettings('shadowrocket',false,{format:'base64'}),/FORMAT/);
});
test('Stash uses a local-settings-free YAML subset',async()=>{
 const {m}=await isolated('stash');
 const p=await m.prepare();
 assert.deepEqual(p.public.errors,[]);
 assert.deepEqual(Object.keys(p.config),['mode','proxies','proxy-groups','rules']);
 await assert.rejects(m.generate(p.public.token),/CONFIRM_REQUIRED/);
 assert.match(await m.generate(p.public.token,p.public.token),/MATCH,节点选择/);
});


import {existsSync} from 'node:fs';
import {validateExport} from '../export-validation.mjs';
import {kernelBinary} from '../kernel-policy.mjs';
for(const target of ['openclash','clashmi','cmfa'])test(target+' omits local settings and validates with pinned Mihomo',
 {skip:!existsSync(kernelBinary('mihomo'))},async()=>{
 const {m}=await isolated(target);
 m.validate=(config,opts)=>validateExport(config,import.meta.dirname,{...opts,assetRoots:[]});
 const p=await m.prepare();
 assert.deepEqual(p.public.errors,[]);
 const raw=await m.generate(p.public.token);
 assert.doesNotMatch(raw,/mixed-port|allow-lan|external-controller|tun:|secret:|dns:/);
 assert.throws(()=>clientSettings(target,false,{format:'uri'}));
 if(target==='openclash')await assert.rejects(m.draft({settings:{dnsMode:'fake-ip'}}));
});


import {spawnSync} from 'node:child_process';
test('Surge native sections, ordered final and blocked unsupported strategies',async()=>{
 const {m}=await isolated('surge');
 const p=await m.prepare();
 assert.deepEqual(p.public.errors,[]);
 await assert.rejects(m.generate(p.public.token),/CONFIRM_REQUIRED/);
 const text=await m.generate(p.public.token,p.public.token);
 assert.match(text,/\[Proxy\]\n前置 f1 = http, 127.0.0.1, 19000, fixture, fixture-private/);
 assert.ok(text.endsWith('FINAL,节点选择\n'));
 await assert.rejects(m.draft({settings:{policy:{type:'smart'}}}));
});
test('sing-box selectors, WS TLS and route actions',async()=>{
 const {m,data}=await isolated('singbox');
 data.sources.s.nodes[0].config={name:'one',server:'2001:db8::1',port:443,type:'vless',uuid:'12121212-1212-1212-1212-121212121212',
  tls:true,servername:'test.invalid',network:'ws','ws-opts':{path:'/example',headers:{Host:'test.invalid'}}};
 await m.draft({settings:{business:{ads:'REJECT'}}});
 const p=await m.prepare();assert.deepEqual(p.public.errors,[]);
 const text=await m.generate(p.public.token),doc=JSON.parse(text);
 assert.equal(doc.route.final,'节点选择');
 assert.equal(doc.outbounds.find(n=>n.type==='vless').tls.server_name,'test.invalid');
 assert.ok(doc.route.rules.some(n=>n.action==='reject'));
 if(process.env.NM_SING_BOX){
  const r=spawnSync(process.env.NM_SING_BOX,['check','-c','stdin'],{input:text,encoding:'utf8',windowsHide:true});
  assert.equal(r.status,0,r.stderr);
 }
});


for(const [target,line] of [
 ['loon','测试 & + = Shadowsocks,2001:db8::1,443,aes-128-gcm,"p@ss:字"'],
 ['quantumultx','shadowsocks=[2001:db8::1]:443, method=aes-128-gcm, password=p@ss:字, tag=测试 & +'],
 ['v2rayn',ssUri],['v2rayng',ssUri]
])test(target+' fixed node resource and malformed-field rejection',async()=>{
 const {m,data}=await isolated(target);
 const [first]=data.sources.s.nodes;first.config=sample;first.name=sample.name;
 await m.draft({settings:{selectionMode:'manual',manualNodes:['f1']}});
 const p=await m.prepare();
 assert.deepEqual(p.public.errors,[]);
 const body=await m.generate(p.public.token);
 assert.equal(target.startsWith('v2')?Buffer.from(body,'base64').toString():body.trimEnd(),line);
 first.config={...sample,'skip-cert-verify':true};
 assert.ok((await m.prepare()).public.errors.length);
});


test('upgrade preserves original bytes, settings, drafts, plans and legacy desktop contract without writes',async()=>{
 for(const target of ['mihomo','concord'])for(const ordinary of [false,true]){
  const {m}=await isolated(target,ordinary);
  await m.generate((await m.prepare()).public.token);
  const settings=structuredClone(m.current());
  for(const key of ['format','clientVersion','business','scene','dnsMode','resolvers','templateHash','fixedBack'])delete settings[key];
  const old={last:{...m.publishedLast,settings},previous:{...m.publishedLast,settings},
   draft:{...settings,window:'6h'},automation:{enabled:true,intervalMinutes:27},templates:{}};
  const before=JSON.stringify(old),published=[];
  const restored=await new ExportManager('.',{target,ordinary,library:m.library,evidence:m.evidence,clock:()=>now,
   vault:{read:async()=>structuredClone(old),write:async()=>assert.fail('mutated original encrypted record')},
   publish:async(_root,raw)=>published.push(raw.toString())}).init();
  assert.equal(JSON.stringify(restored.state),before);
  assert.deepEqual(published,[old.last.output]);
  assert.equal(restored.status().settings.scene,'legacy');
  assert.equal(restored.status().settings.window,'6h');
  assert.equal(restored.automation().intervalMinutes,27);
  if(!ordinary)assert.ok(restored.status().publishedPaths.length);
  await assert.rejects(restored.draft({editVersion:'stale',settings:{window:'24h'}}),/PREVIEW_CHANGED/);
  await assert.rejects(restored.rollback('stale'),/PREVIEW_CHANGED/);
 }
});
test('explicit cross-format copy is independent, lists omissions and requires scoped confirmation',async()=>{
 const {m}=await isolated('singbox');
 const raw='dns: {enable: true, nameserver: [system]}\nproxy-groups: [{name: Work, type: select, proxies: [__PROXY_NODES__]}]\nrules: ["DOMAIN,one.test,Work","MATCH,Work"]';
 const original=await m.importTemplate({name:'work',raw});
 const copy=await m.importTemplate({action:'convert',id:original.id,destination:'singbox'});
 assert.notEqual(copy.id,original.id);
 assert.equal(m.templates()[original.id].raw,raw);
 assert.ok(copy.changes.some(v=>v.includes('dns')));
 await m.draft({settings:{templateId:copy.id,templateHash:copy.hash}});
 const p=await m.prepare();
 assert.deepEqual(p.public.errors,[]);
 await assert.rejects(m.generate(p.public.token,'different'),/CONFIRM/);
 const doc=JSON.parse(await m.generate(p.public.token,p.public.token));
 assert.equal(doc.route.rules[0].outbound,'Work');
 assert.equal(doc.route.final,'Work');
});
test('V3 Redir-Host explicit alias repair is visible and unrelated DNS references are blocked',async()=>{
 const {m}=await isolated('mihomo',false);
 for(const group of ['🚀 节点选择','未知组']){
  const raw=rawTemplate('redir-host').replace('proxy-groups:', 'proxy-groups:\n  - {name: "🚀 手动选择", type: select, proxies: [__PROXY_NODES__]}')
    .replace('[system]','["https://dns.test/query#'+group+'"]');
  const {id}=await m.importTemplate({name:'V3',raw});
  const p=await m.prepare({...m.current(),templateId:id,dnsMode:'inherit'});
  if(group==='未知组')assert.ok(p.public.errors.some(v=>v.includes('DNS')));
  else{assert.deepEqual(p.public.errors,[]);assert.ok(p.public.conversion.some(v=>v.includes('映射')));}
 }
});
test('transport fixtures keep VMess / VLESS values, reject unknown TLS options',async()=>{
 const {m,data}=await isolated('v2rayng');
 const common={name:'Node',uuid:'00112233-4455-6677-8899-aabbccddeeff',network:'ws',tls:true,
  server:'test.invalid',port:443,servername:'sni.test','ws-opts':{path:'/ws?a=1&b=2',headers:{Host:'host.test'}}};
 const [a,b]=data.sources.s.nodes;
 a.config={...common,type:'vless'};b.config={...common,type:'vmess',cipher:'auto',alterId:0};
 await m.draft({settings:{format:'uri',manualNodes:[a.key,b.key],selectionMode:'manual'}});
 const p=await m.prepare();
 const [x,y]=(await m.generate(p.public.token)).trim().split('\n');
 assert.equal(new URL(x).searchParams.get('host'),'host.test');
 assert.equal(new URL(x).searchParams.get('security'),'tls');
 const json=JSON.parse(Buffer.from(y.slice(8),'base64'));
 assert.equal(json.path,common['ws-opts'].path);
 assert.equal(json.sni,common.servername);
 a.config['reality-opts']={'public-key':'EXAMPLE'};
 assert.ok((await m.prepare()).public.errors.length);
});


for(const target of ['mihomo','concord'])test(target+' full offline preset and both enhanced DNS modes with pinned kernel',
 {skip:!existsSync(kernelBinary(target))},async()=>{
 const {m}=await isolated(target);
 m.validate=(config,opts)=>validateExport(config,import.meta.dirname,{...opts,assetRoots:[]});
 for(const dnsMode of ['fake-ip','redir-host']){
  await m.draft({settings:{scene:'full',dnsMode}});
  const p=await m.prepare();
  assert.deepEqual(p.public.dependencies,[]);
  assert.deepEqual(p.public.errors,[]);
  assert.equal(p.config.dns['enhanced-mode'],dnsMode);
  await m.generate(p.public.token,p.public.token);
 }
});


test('pre-versioning automatic recipes refuse a changed business group even if rule text is unchanged',async()=>{
 const {m}=await isolated('mihomo');
 const doc={'proxy-groups':[{name:'Work',type:'select',proxies:['DIRECT']}],rules:['MATCH,Work']};
 await m.capture('x','old',doc);await m.draft({settings:{templateId:'x'}});
 await m.generate((await m.prepare()).public.token);
 const old=m.publishedLast;
 delete old.settings.templateHash;
 doc['proxy-groups'][0].proxies=['REJECT'];
 await m.capture('x','old',doc);
 await assert.rejects(m.run(),/PREVIEW_BLOCKED/);
 assert.equal(m.publishedLast.output,old.output);
});
test('unsupported format, missing pin and stale risk consent do not replace published bytes',async()=>{
 const {m,data}=await isolated('generic');
 await m.generate((await m.prepare()).public.token);
 const bytes=m.publishedLast.output;
 data.sources.s.nodes[0].config.type='ssh';
 await assert.rejects(m.run(),/BLOCKED/);
 const a=await m.prepare(),b=await m.prepare();
 assert.notEqual(a.public.token,b.public.token);
 await assert.rejects(m.generate(b.public.token,a.public.token),/CONFIRM/);
 await assert.rejects(m.draft({settings:{format:'clash'}}),/INVALID_FORMAT/);
 await m.draft({settings:{pinFronts:['f1']}});
 await assert.rejects(m.generate((await m.prepare()).public.token),/BLOCKED/);
 assert.equal(m.publishedLast.output,bytes);
});
