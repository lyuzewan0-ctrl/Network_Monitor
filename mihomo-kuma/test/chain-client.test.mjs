import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,now} from './export-fixture.mjs';
import {ExportManager} from '../export-manager.mjs';
import {chainClient,chainTargets,monitored} from './chain-client-fixture.mjs';
import {clientFor,clientSettings,filenameFor} from '../export-clients.mjs';
import {verifyFormat} from '../export-plan.mjs';
import {yaml} from '../subscription-model.mjs';

for(const target of chainTargets)test(target+' fixed exit, preview consent, rotation, changed IP, failure and rollback',async()=>{
 const {m,data,evidence,restart,advance}=await chainClient(target);
 const c=clientFor(target,false);
 assert.equal(m.current().exitMode,c.single?'fixed':'pool');
 assert.equal(m.current().scene,'smart');
 assert.equal(!!(await m.prepare()).public.errors.length,!!c.single);
 assert.ok((await m.prepare({...m.current(),exitMode:'fixed'})).public.errors.length);
 assert.throws(()=>clientSettings(target,false,{format:'base64'}));
 await m.draft({settings:{fixedBack:'b1',verifiedOnly:true}});
 const preview=await m.prepare(),p=preview.public;
 assert.deepEqual(p.errors,[]);
 assert.equal(p.counts.pairs,c.single?1:2);
 assert.ok(p.risks.some(text=>text.includes('实验性')));
 assert.doesNotMatch(JSON.stringify(p),/fixture-private/);
 await assert.rejects(m.generate(p.token),/CONFIRM_REQUIRED/);
 await assert.rejects(m.generate(p.token,'other'),/CONFIRM_REQUIRED/);
 assert.equal(m.publishedLast,null);
 const first=await m.generate(p.token,p.token);
 await assert.rejects(m.generate(p.token,p.token),/PREVIEW_CHANGED/);
 assert.doesNotMatch(first,/\bDIRECT\b|freedom/);
 const name=p.policies[0].members[0].name;
 if(c.formats[0]==='clash'){
  const profile=yaml.parse(first);
  const path=profile.proxies.find(n=>n.name===name);
  assert.equal(path['dialer-proxy'],'前置｜前置 f1');
  assert.ok(!profile['proxy-groups'].some(g=>g.proxies.includes(path['dialer-proxy'])));
 }else{
  const corrupt=first.replace(/chain=|underlying-proxy=|dialerProxy|detour|\[Proxy Chain\]/,'missing');
  assert.notEqual(corrupt,first);
  assert.throws(()=>verifyFormat({...preview.config,body:corrupt},corrupt,c));
 }
 if(target==='shadowrocket'){
  assert.match(first,/close-if-proxy-chain-missing = true/);
  assert.match(first,/udp-policy-not-supported-behaviour = REJECT/);
  assert.match(first,/chain=前置｜前置 f1/);
  assert.match(first,/核对两跳 · 节点选择 = select, REJECT, 节点选择/);
  assert.match(first,/FINAL,核对两跳 · 节点选择\n$/);
  const unsafe=first.replace('select, REJECT, 节点选择','select, 节点选择');
  assert.throws(()=>verifyFormat({...preview.config,body:unsafe},unsafe,c));
  assert.equal(filenameFor(target,false),'shadowrocket.conf');
  assert.equal(filenameFor(target,true),'ordinary-shadowrocket.txt');
 }
 const missing=structuredClone(m.publishedLast);
 if(c.formats[0]==='clash')missing.output=missing.output.replace(/dialer-proxy:/,'missing:');
 else delete missing.config.topology;
 assert.throws(()=>m.checkRecord(missing),/INVALID_RECORD/);
 assert.throws(()=>m.checkRecord({...m.publishedLast,accepted:[]}),/INVALID_RECORD/);
 const resumed=await restart();
 assert.equal(resumed.publishedLast.output,first);
 await resumed.configureAutomation({enabled:true,intervalMinutes:1});
 data.sources.s.nodes[0].name='新名称';
 await resumed.run();
 assert.equal(resumed.publishedLast.output,first);
 evidence.chain.ranking.targets[0].riskScore=12;
 await resumed.run();
 const second=resumed.publishedLast.output;
 assert.notEqual(second,first);
 assert.equal(resumed.publishedLast.selected[0].frontKey,'f2');
 for(const proof of evidence.chain.exits)proof.ip='192.0.2.9';
 await assert.rejects(resumed.run(),/EXIT_CHANGED/);
 assert.equal(resumed.publishedLast.output,second);
 evidence.chain.ranking.targets.length=0;
 await assert.rejects(resumed.run(),/BLOCKED/);
 assert.equal(resumed.publishedLast.output,second);
 await resumed.rollback();
 assert.equal(resumed.publishedLast.output,first);
 assert.equal(resumed.automation().enabled,false);
 const stale=await m.prepare();advance(900001);
 await assert.rejects(m.generate(stale.public.token,stale.public.token),/PREVIEW_CHANGED/);
});
test('unsupported feeds, broken paths, unsafe fields and front bypass are refused',async()=>{
 for(const id of ['generic','quantumultx'])assert.throws(()=>clientSettings(id,false));
 for(const target of ['shadowrocket','surge','stash','singbox','loon','v2rayng']){
  const {m,data}=await chainClient(target);
  const recipe={...m.current(),exitMode:'fixed',fixedBack:'b1'};
  for(const p of [data.sources.s.nodes[0],data.sources.b.nodes[0]]){
   p.config.plugin='private-value';
   const result=await m.prepare(recipe);
   assert.ok(result.public.errors.length);
   assert.doesNotMatch(JSON.stringify(result.public),/private-value/);
   delete p.config.plugin;
  }
  if(clientFor(target,false).single)continue;
  assert.ok((await m.prepare({...recipe,scene:'minimal',business:{final:'DIRECT'}})).public.errors.length);
  assert.ok((await m.prepare({...recipe,fixedBack:'b2'})).public.errors.length);
 }
});
test('Shadowrocket native SS to authenticated SOCKS with fallback and reserved value refusal',async()=>{
 const {m,data}=await chainClient('shadowrocket');
 data.sources.s.nodes[0].config={type:'ss',name:'ss',server:'::1',port:9001,cipher:'aes-128-gcm',password:'synthetic'};
 const b=data.sources.b.nodes[0];Object.assign(b.config,{type:'socks5',udp:false});
 await m.draft({settings:{fixedBack:'b1',policy:{type:'fallback'}}});
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 const body=await m.generate(p.token,p.token);
 assert.match(body,/ss, ::1, 9001, method=aes-128-gcm, password=synthetic/);
 assert.match(body,/socks5, 127.0.0.1, 19000, fixture, fixture-private, chain=/);
 assert.match(body,/ = fallback, .+interval=300, timeout=5, url=https:/);
 b.config.password='injected,chain=other';
 assert.ok((await m.prepare()).public.errors.length);
});
const rocketFront=()=>({name:'test',type:'vless',server:'example.org',port:443,
 uuid:'12121212-1212-1212-1212-121212121212',tls:true,udp:true,network:'tcp',flow:'xtls-rprx-vision',
 encryption:'none',cipher:'auto',alterId:0,'client-fingerprint':'chrome','skip-cert-verify':false,servername:'example.net',
 'reality-opts':{'public-key':'a'.repeat(42)+'A','short-id':'1122aabb'}});
const webFront=()=>({name:'test',type:'vmess',server:'example.org',port:443,
 uuid:'12121212-1212-1212-1212-121212121212',udp:true,network:'ws',alterId:0,cipher:'auto',
 'ws-path':'/fixture','ws-headers':{Host:'example.org'},'ws-opts':{path:'/fixture',headers:{Host:'example.org'}}});
test('Shadowrocket preserves Reality and WebSocket options with downstream guards and revalidation',async()=>{
 const {m,data,restart}=await chainClient('shadowrocket');
 const [one,two]=data.sources.s.nodes;
 one.config=rocketFront();two.config=webFront();
 await m.draft({settings:{fixedBack:'b1',policy:{type:'fallback'}}});
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 assert.equal(p.counts.pairs,2);
 assert.match(p.risks.join(' '),/Reality.*WebSocket.*UDP/);
 assert.doesNotMatch(JSON.stringify(p),/aaa{30}|1122aabb|\/fixture|example\.net/);
 await assert.rejects(m.generate(p.token),/CONFIRM_REQUIRED/);
 const text=await m.generate(p.token,p.token);
 assert.match(text,/peer=example\.net, udp=0, client-fingerprint=chrome, xtls=2, publicKey=a{42}A, shortId=1122aabb/);
 assert.match(text,/udp=0, obfs=websocket, obfs-uri=\/fixture, obfs-host=example.org/);
 assert.equal(text.match(/chain=前置/g).length,2);
 assert.match(text,/FINAL,核对两跳 · 节点选择/);
 assert.doesNotMatch(text,/DIRECT|udp=1/);
 assert.equal((await restart()).publishedLast.output,text);
 for(const delta of [{cipher:'aes-128-gcm'},{alterId:1},{flow:''},{'skip-cert-verify':true},{'reality-opts':{}},{encryption:'other'},{'reality-opts':{'public-key':'a'.repeat(43),'short-id':'ab,chain=bad'}}]){
  one.config={...rocketFront(),...delta};
  assert.ok((await m.prepare()).public.errors.length);
  await assert.rejects(m.run(),/BLOCKED/);
  assert.equal(m.publishedLast.output,text);
 }
 one.config=rocketFront();
 for(const delta of [{'ws-headers':{Host:'other.example'}},{'ws-path':'/conflict'},
   {'ws-opts':{path:'/test, chain=x'}},{'ws-opts':{path:'/fixture',headers:{Host:'a\n[Rule]'}}}]){
  two.config={...webFront(),...delta};
  assert.ok((await m.prepare()).public.errors.length);
 }
});
test('Shadowrocket only drops incompatible unpinned combinations after selection, never a complete exit',async()=>{
 const {m,data,evidence,restart}=await chainClient('shadowrocket');
 const [a,b]=data.sources.s.nodes;
 a.config=rocketFront();b.config={...b.config,type:'wireguard'};
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 assert.equal(p.counts.pairs,1);
 assert.equal(p.selected[0].frontKey,'f1');
 assert.equal(p.skipped[0].count,1);
 await assert.rejects(m.generate(p.token),/CONFIRM_REQUIRED/);
 const first=await m.generate(p.token,p.token);
 assert.doesNotMatch(first,/wireguard|DIRECT|前置 f2/);
 const next=await restart();
 a.name='new';await next.run();
 assert.equal(next.publishedLast.selected.length,1);
 for(const pin of [{pinFronts:['f2']},{pinPairs:['f2::b1']},{routingMode:'fixed-paths',fixedPairs:['f2::b1']}]){
  assert.ok((await next.prepare({...next.current(),...pin})).public.errors.length);
 }
 b.config={...rocketFront(),'client-fingerprint':'unsupported'};
 await assert.rejects(next.run(),/BLOCKED/);
 a.config.type='wireguard';
 assert.match((await next.prepare()).public.errors.join(' '),/无可转换的完整路径/);
 await assert.rejects(next.run(),/BLOCKED/);
 assert.equal(next.publishedLast.output,first);
 data.sources.b.nodes.push(fixture().data.sources.b.nodes[1]);
 Object.assign(evidence,monitored(data));a.config=rocketFront();
 evidence.chain.ranking.targets.find(n=>n.frontKey==='f1'&&n.backKey==='b2').rankingEligible=false;
 assert.match((await next.prepare()).public.errors.join(' '),/无可转换的完整路径/);
});
test('ordinary Shadowrocket WebSocket and Vision remain separate from node feeds',async()=>{
 const {data}=fixture();
 data.sources.s.nodes[0].config=rocketFront();data.sources.s.nodes[1].config=webFront();
 const ordinary=data.sources.s.nodes.map((n,i)=>({key:n.key,active:true,configVersion:'v1',effectiveRegion:'JP',
  samples:150,rankingEligible:true,riskScore:i,failureRate:0,p95:20}));
 const m=await new ExportManager('.',{target:'shadowrocket',ordinary:true,profileId:'synthetic',library:()=>data,
  evidence:()=>({ordinary}),clock:()=>now,vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{}}).init();
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 assert.equal(p.skipped.length,0);
 const body=await m.generate(p.token,p.token);
 assert.match(body,/udp=1, client-fingerprint=chrome, xtls=2/);
 assert.match(body,/obfs-uri=\/fixture/);
 assert.doesNotMatch(body,/chain=|核对两跳/);
 await assert.rejects(m.draft({settings:{format:'base64'}}),/FORMAT_LOCKED/);
});
test('Shadowrocket conversion keeps the original template and guards every business rule',async()=>{
 const {m}=await chainClient('shadowrocket');
 const raw='proxy-groups:\n  - {name: App, type: select, proxies: [__PROXY_NODES__]}\nrules: ["DOMAIN,example.test,App", "MATCH,App"]\n';
 const source=await m.importTemplate({name:'example',raw});
 const copy=await m.importTemplate({action:'convert',id:source.id,destination:'shadowrocket'});
 assert.equal(m.templates()[source.id].raw,raw);
 assert.notEqual(source.id,copy.id);
 await m.draft({settings:{scene:'minimal',templateId:copy.id}});
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 const body=await m.generate(p.token,p.token);
 assert.match(body,/核对两跳 · App = select, REJECT, App/);
 assert.match(body,/DOMAIN,example.test,核对两跳 · App\nFINAL,核对两跳 · App/);
});
test('a lost proof cannot silently unpin a verified fixed exit',async()=>{
 const {m,evidence}=await chainClient('shadowrocket');
 await m.draft({settings:{fixedBack:'b1'}});
 const p=(await m.prepare()).public;
 const initial=await m.generate(p.token,p.token);
 evidence.chain.exits=[];
 await assert.rejects(m.run(),/EXIT_CHANGED|PREVIEW_BLOCKED/);
 assert.equal(m.publishedLast.output,initial);
 assert.equal(m.publishedLast.exitPins.b1,'192.0.2.8');
});
test('native names are allocated once before escaping, credentials retain strict validation',async()=>{
 const {m,data}=await chainClient('shadowrocket');
 for(const n of data.sources.s.nodes)n.name='[US] Seattle/1';
 await m.draft({settings:{fixedBack:'b1'}});
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 const body=await m.generate(p.token,p.token);
 assert.equal(new Set([...body.matchAll(/chain=(.+)/g)].map(m=>m[1])).size,2);
 assert.doesNotMatch(body,/\[US\]/);
});
for(const target of chainTargets.filter(id=>!clientFor(id,false).single)){
 test(target+' explicit pairs, multiple exits and free selector boundaries',async()=>{
  const {m,data,evidence,restart}=await chainClient(target);
  data.sources.b.nodes.push(fixture().data.sources.b.nodes[1]);
  Object.assign(evidence,monitored(data));
  const fixedPairs=['f1::b2','f2::b1'];
  for(const routingMode of ['fixed-paths','per-back','free']){
   await m.draft({settings:{scene:'minimal',routingMode,fixedPairs,frontLimit:2,backLimit:2}});
   const p=(await m.prepare()).public;
   if(routingMode==='free'&&['shadowrocket','surge','loon'].includes(target)){
    assert.match(p.errors.join(' '),/前置选择器/);
    continue;
   }
   assert.deepEqual(p.errors,[]);
   assert.equal(p.counts.pairs,routingMode==='fixed-paths'?2:4);
   const text=await m.generate(p.token,p.token);
   assert.equal((await restart()).publishedLast.output,text);
   assert.doesNotMatch(text,/\bDIRECT\b/);
   if(routingMode==='fixed-paths')assert.deepEqual(m.publishedLast.selected.map(n=>n.id).sort(),fixedPairs);
   if(routingMode==='free'){
    if(target==='singbox')assert.notEqual(JSON.parse(text).outbounds[0].tag,'前置选择');
    const restricted=await m.prepare({...m.current(),excludePairs:['f2::b2']});
    const {fronts,backs,pairs}=restricted.public.counts;
    assert.equal(pairs,fronts*backs);
    assert.ok(pairs<4&&!restricted.selection.selected.some(n=>n.id==='f2::b2'));
   }
  }
 });
}
