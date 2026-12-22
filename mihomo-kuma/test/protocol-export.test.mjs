import test from 'node:test';
import assert from 'node:assert/strict';
import {chainClient,monitored} from './chain-client-fixture.mjs';
import {fixture,now} from './export-fixture.mjs';
import {ExportManager} from '../export-manager.mjs';
import {clientFor,TARGETS} from '../export-clients.mjs';
import {verifyFormat} from '../export-plan.mjs';
import {resolveDocument,yaml} from '../subscription-model.mjs';

const mieru=i=>({name:'测试'+i,type:'mieru',server:'127.0.0.1',transport:'TCP',port:2000+i,username:'u'+i,password:'p'+i});
async function ordinary(target,config,format){
 const {data}=fixture();
 const node=data.sources.s.nodes[0];
 data.sources.s.nodes=[node];
 node.config=config;
 const ordinary=[{key:node.key,active:true,configVersion:'v1',effectiveRegion:'JP',samples:150,rankingEligible:true,riskScore:1}];
 const m=await new ExportManager('.',{target,ordinary:true,library:()=>data,evidence:()=>({ordinary}),clock:()=>now,
  vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{}}).init();
 if(format)await m.draft({settings:{format,scene:"legacy"}});
 return m;
}
test('Shadowrocket retains reviewed 3rd and 8th TCP Mieru paths in order with the same landing',async()=>{
 const {m,data,evidence,restart}=await chainClient('shadowrocket');
 const fronts=data.sources.s.nodes;
 for(let i=3;i<=10;i++)fronts.push({...structuredClone(fronts[0]),name:'前置 f'+i,key:'f'+i});
 for(const i of [2,7])fronts[i].config=(await resolveDocument(Buffer.from(yaml.stringify({proxies:[mieru(i)]})))).proxies[0];
 Object.assign(evidence,monitored(data));
 await m.draft({settings:{exitMode:'fixed',fixedBack:'b1',perBackLimit:10}});
 const r=await m.prepare(),p=r.public;
 assert.deepEqual(p.errors,[]);
 assert.deepEqual(p.selected.map(n=>n.id),fronts.map(n=>n.key+'::b1'));
 assert.equal(p.counts.pairs,10);
 assert.match(p.risks.join(' '),/mieru 前置/);
 await assert.rejects(m.generate(p.token),/CONFIRM_REQUIRED/);
 const body=await m.generate(p.token,p.token);
 const rows=body.split('[Proxy]\n')[1].split('\n\n')[0].split('\n');
 assert.equal(rows.filter(line=>line.includes('chain=')).length,10);
 for(const i of [2,7]){
  const landing=rows.find(line=>line.startsWith(p.selected[i].exportName+' = '));
  const [via]=landing.match(/(?<=chain=).+$/);
  assert.equal(via,'前置｜前置 f'+(i+1));
  assert.deepEqual(rows.find(line=>line.startsWith(via+' = ')).split(' = ')[1].split(/,\s*/),
   ['mieru','127.0.0.1',String(2000+i),'u'+i,'password=p'+i,'transport=TCP','udp=false']);
  assert.match(landing,/http, 127.0.0.1, 19000/);
 }
 assert.doesNotMatch(body,/DIRECT/);
 assert.match(body,/核对两跳 · 节点选择 = select, REJECT, 节点选择/);
 for(const changed of ['transport=UDP','udp=true','username=u2','password=']){
  const bad=body.replace(({ 'transport=UDP':'transport=TCP','udp=true':'udp=false','username=u2':'u2','password=':'password=p2'})[changed],changed);
  assert.throws(()=>verifyFormat({...r.config,body:bad},bad,clientFor('shadowrocket',false)));
 }
 const restored=await restart();
 await restored.run();
 fronts[2].config.password='changed';
 await assert.rejects(restored.run(),/BLOCKED/);
 assert.equal(restored.publishedLast.output,body);
 for(const delta of [{transport:'UDP'},{transport:undefined},{password:''},{username:'x,chain=evil'},{'port-range':'2002-2004'}, {udp:'false'},{tls:true}]){
  fronts[2].config={...mieru(2),...delta};
  assert.ok((await restored.prepare()).public.errors.length);
 }
});
test('Shadowrocket native Mieru separates business UDP from transport, explicit UDP blocked for Subscribe and landing',async()=>{
 const node={...mieru(1),username:'测试用户',udp:true};
 const m=await ordinary('shadowrocket',node);
 const {public:p}=await m.prepare();
 assert.deepEqual(p.errors,[]);
 assert.match(await m.generate(p.token,p.token),/测试用户, password=p1, transport=TCP, udp=true/);
 const feed=await ordinary('shadowrocket',node,'base64');
 assert.ok((await feed.prepare()).public.errors.length);
 const chain=await chainClient('shadowrocket');
 chain.data.sources.b.nodes[0].config=node;
 assert.ok((await chain.m.prepare()).public.errors.length);
});

import {spawnSync} from 'node:child_process';
import {checkConversion} from '../export-compatibility.mjs';
const uuid='12121212-1212-1212-1212-121212121212',password='P+ass测试',sni='test.invalid';
const key='ssh-ed25519 '+Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020','hex'),Buffer.alloc(32,4)]).toString('base64');
const samples={
 hysteria:{'auth-str':password,sni,up:'12 Mbps',down:'50 Mbps',protocol:'udp'},
 wireguard:{ip:'10.0.0.2','private-key':Buffer.alloc(32,1).toString('base64'),'public-key':Buffer.alloc(32,2).toString('base64')},
 ssr:{cipher:'aes-256-cfb',password,protocol:'auth_aes128_md5',obfs:'tls1.2_ticket_auth','obfs-param':'test.invalid'},
 http:{username:'a',password,tls:true,sni},socks5:{username:'a',password},
 snell:{psk:password,version:4},ssh:{username:'user',password,'host-key':[key]},
 vmess:{uuid,cipher:'aes-128-gcm',alterId:0,tls:true,servername:sni},vless:{uuid,tls:true,servername:sni},
 tuic:{uuid,password,sni,alpn:['h3']},hysteria2:{password,sni},anytls:{password,sni},
 mieru:{username:'user',password,transport:'TCP'}
};
const sample=type=>({name:'样例',type,server:'127.0.0.1',port:2443,...samples[type]});
function checkBinary(c,body){
 if(!process.env.NM_TEMPLATE_KERNELS||!['xray','sing-box'].includes(c.validator))return;
 const xray=c.validator==='xray';
 const check=spawnSync(xray?process.env.NM_XRAY:process.env.NM_SING_BOX,xray?['run','-test','-c','stdin:']:['check','-c','stdin'],{input:body,windowsHide:true,timeout:15000});
 assert.equal(check.status,0,check.stderr?.toString());
}
function fields(body,c,type){
 const p=sample(type);
 if(c.validator==='uri'){
  if(type==='socks5'){
   assert.equal(Buffer.from(body.split('://')[1].split('?')[0],'base64').toString(),'a:'+password+'@127.0.0.1:2443');
   return;
  }
  const link=new URL(body.trim());
  assert.equal(link.hostname,p.server);
  if(type==='mieru'){
   assert.equal(link.protocol,'mierus:');
   assert.equal(decodeURIComponent(link.password),password);
   assert.equal(link.searchParams.get('port'),'2443');
   assert.equal(link.searchParams.get('protocol'),'TCP');
  }else{
   assert.equal(link.protocol,type+':');
   if(type==='tuic'){
    assert.equal(c.rocketFeed?link.searchParams.get('uuid'):link.username,uuid);
    assert.equal(c.rocketFeed?link.searchParams.get('password'):decodeURIComponent(link.password),password);
   }else assert.equal(decodeURIComponent(link.username),password);
   assert.equal(link.searchParams.get(c.rocketFeed&&type==='hysteria2'?'peer':'sni'),sni);
  }
  return;
 }
 if(c.validator==='stash'){
  const n=yaml.parse(body).proxies.find(n=>n.type===type);
  assert.equal(n.port,p.port);
  if(type==='mieru')assert.equal(n.transport,'tcp');
  if(type==='tuic')assert.equal(n.version,5);
  if(p.psk)assert.equal(n.psk,p.psk);
  if(p.uuid)assert.equal(n.uuid,p.uuid);
  if(p.password)assert.equal(type==='hysteria2'?n.auth:n.password,password);
  if(type==='hysteria')assert.equal(n['auth-str'],password);
  if(type==='wireguard')assert.equal(n['public-key'],p['public-key']);
  if(type==='ssr')assert.equal(n.obfs,p.obfs);
  if(p.sni||p.servername)assert.equal(n.sni,sni);
  if(type==='ssh')assert.deepEqual(n['host-key'],[key]);
  return;
 }
 if(c.validator==='sing-box'){
  const row=JSON.parse(body).outbounds.find(n=>n.type===type);
  assert.equal(type==='hysteria'?row.auth_str:row.password,password);
  if(type==='ssh')assert.deepEqual(row.host_key,[key]);
  else assert.deepEqual(row.tls,{enabled:true,server_name:sni,...p.alpn?{alpn:p.alpn}:{}});
  if(p.uuid)assert.equal(row.uuid,p.uuid);
  return;
 }
 const line=body.split('\n').find(l=>l.includes('2443'));
 assert.ok(line.includes('127.0.0.1'));
 if(type==='ssr')assert.match(line,/ShadowsocksR.*protocol=auth_aes128_md5.*obfs=tls1.2_ticket_auth/);
 else assert.ok(line.toLowerCase().includes(p.tls&&type==='http'?'https':type));
 if(p.sni||p.servername)assert.ok(line.includes(sni));
 if(p.password||p.psk)assert.ok(line.includes(password));
 if(p.uuid)assert.ok(line.includes(uuid));
 if(type==='ssh')assert.ok(line.includes('server-fingerprint="'+key+'"'));
 if(type==='snell')assert.match(line,/version=4/);
 if(c.validator.startsWith('qx')&&type!=='mieru')assert.match(line,/tls-verification=true/);
 if(type==='mieru'&&c.validator.startsWith('loon'))assert.match(line,/"user",\s*"P\+ass测试",\s*udp=false/);
 if(type==='mieru'&&c.validator.startsWith('qx'))assert.match(line,/username=user, password=P\+ass测试, udp-relay=false/);
 if(type==='tuic')assert.match(line,/alpn=h3/);
 if(type==='hysteria2'&&c.validator==='shadowrocket')assert.match(line,/auth=P\+ass测试/);
}
for(const target of TARGETS){
 const base=clientFor(target);
 for(const c of [base,base.native].filter(Boolean))for(const type of c.extensions??[]){
  if(!c.protocols.includes(type))continue;
  for(const format of c.formats)test([target,format,type,'ordinary'].join(' '),async()=>{
   const node=sample(type),m=await ordinary(target,node,c.nodes?format:null);
   const {public:p}=await m.prepare();
   assert.deepEqual(p.errors,[]);
   assert.doesNotMatch(JSON.stringify(p),/P\+ass|ssh-ed25519/);
   await assert.rejects(m.generate(p.token),/CONFIRM_REQUIRED/);
   const body=await m.generate(p.token,p.token);
   fields(format==='base64'?Buffer.from(body,'base64').toString():body,c,type);
   checkBinary(c,body);
   assert.throws(()=>checkConversion({...node,plugin:'unmapped'},c));
   const invalid={...node};delete invalid[type==='hysteria'?'auth-str':type==='wireguard'?'private-key':node.uuid?'uuid':node.psk?'psk':'password'];
   assert.throws(()=>checkConversion(invalid,c));
  });
 }
 const c=clientFor(target,false);
 if(!c.chain)continue;
 for(const type of c.extensions??[])if(c.protocols.includes(type)){
  test([target,type,'front and landing'].join(' '),async()=>{
   const {m,data,restart}=await chainClient(target);
   const a=data.sources.s.nodes[0],b=data.sources.b.nodes[0];
   const saved=a.config;
   a.config=sample(type);
   const r=await m.prepare(),p=r.public;
   assert.deepEqual(p.errors,[]);
   const body=await m.generate(p.token,p.token);
   fields(body,c,type);
   checkBinary(c,body);
   assert.equal((await restart()).publishedLast.output,body);
   a.config=saved;b.config=sample(type);
   const q=(await m.prepare()).public;
   if(c.frontOnly.includes(type)){
    assert.ok(q.errors.length);
    await assert.rejects(m.generate(q.token,q.token),/BLOCKED/);
   }else{
    assert.deepEqual(q.errors,[]);
    const landing=await m.generate(q.token,q.token);
    fields(landing,c,type);checkBinary(c,landing);
    assert.equal((await restart()).publishedLast.output,landing);
    await m.rollback();
    assert.equal(m.publishedLast.output,body);
   }
  });
 }
}

for(const target of ['singbox','v2rayn','v2rayng','stash','loon','surge','quantumultx']){
 test(target+' transport details and explicit conflicts',async()=>{
  const c=clientFor(target).native??clientFor(target);
  const json=['xray','sing-box'].includes(c.validator),grpc=json||['stash','loon','surge'].includes(target);
  const ws={network:'ws','ws-opts':{path:'/test',headers:{Host:'cdn.invalid'}}};
  const reality={flow:'xtls-rprx-vision','reality-opts':{'public-key':'A'.repeat(42)+'E','short-id':'0123'},...json?{'client-fingerprint':'chrome'}:{}};
  for(const delta of [ws,...grpc?[{network:'grpc','grpc-opts':{'grpc-service-name':'service'}}]:[],...target==='quantumultx'?[]:[reality]]){
   const n={...sample('vless'),...delta};
   const m=await ordinary(target,n);
   const p=(await m.prepare()).public;
   assert.deepEqual(p.errors,[]);
   const body=await m.generate(p.token,p.token);
   checkBinary(c,body);
   assert.match(body,/test\.invalid/);
   if(delta===ws)assert.match(body,/cdn\.invalid/);
   else if(delta===reality){
    assert.match(body,/xtls-rprx-vision/);assert.match(body,/A{42}E/);assert.match(body,/0123/);
    if(json)assert.match(body,/chrome/);
   }else assert.match(body,/service/);
   for(const conflict of [{sni:'conflict.invalid'},{'skip-cert-verify':true},{'ws-path':'/wrong'},{'grpc-opts':{bad:'hidden'}}])
    assert.throws(()=>checkConversion({...n,...conflict},c));
  }
 });
}
test('redacted counts, blocked and skipped rows, previous consent and no refill',async()=>{
 const {m,data}=await chainClient('shadowrocket');
 const [a,b]=data.sources.s.nodes;
 b.config={...mieru(2),type:'wireguard'};
 b.name='https://example.invalid/token?key=private';
 const p=(await m.prepare()).public;
 assert.equal(p.counts.nodeDefinitions,2);
 const {before,after,backs,issues}=p.compatibility;
 assert.equal(before,2);assert.equal(after,1);assert.equal(backs[0].after,1);
 assert.equal(issues[0].protocol,'wireguard');assert.equal(issues[0].blocked,false);
 assert.doesNotMatch(JSON.stringify(p.compatibility),/private|token|127\.0|p2|example/);
 const initial=await m.generate(p.token,p.token);
 b.config=mieru(2);
 await assert.rejects(m.run(),/BLOCKED/);
 assert.equal(m.publishedLast.output,initial);
 const q=(await m.prepare()).public;
 b.config.password='modified';
 await assert.rejects(m.generate(q.token,q.token),/PREVIEW_CHANGED/);
 a.config={...mieru(1),password:'bad,field'};
 const blocked=(await m.prepare()).public.compatibility;
 assert.ok(blocked.issues[0].blocked);
 assert.doesNotMatch(JSON.stringify(blocked),/bad,field|modified/);
});
test('plain Mieru URLs preserve reserved authentication and IPv6 without a fake host port',async()=>{
 const n={...mieru(1),server:'2001:db8::1',username:'雪:a@b',password:'p+ /?#%:@'};
 const m=await ordinary('generic',n,'uri'),p=(await m.prepare()).public;
 const line=await m.generate(p.token,p.token),u=new URL(line.trim());
 assert.equal(decodeURIComponent(u.password),n.password);
 assert.equal(decodeURIComponent(u.username),n.username);
 assert.equal(u.hostname,'[2001:db8::1]');assert.equal(u.port,'');
 for(const bad of [line.replace('protocol=TCP','protocol=UDP'),line.replace('port=2001','port=0'),line.replace('profile=','unknown=')])
  assert.throws(()=>verifyFormat({format:'uri',body:bad},bad,clientFor('generic')));
 assert.throws(()=>checkConversion({...n,udp:true},clientFor('generic')));
});
test('Surge single pinned SSH key and VLESS TLS gRPC, automatic UDP relay only',async()=>{
 const c=clientFor('surge');
 for(const keys of [[],[key,key],['ssh-ed25519 '+ 'A'.repeat(68)]])
  assert.throws(()=>checkConversion({...sample('ssh'),'host-key':keys},c));
 const node={...sample('vless'),network:'grpc','grpc-opts':{'grpc-service-name':'testService'},udp:true};
 const {m,data}=await chainClient('surge');
 data.sources.s.nodes[0].config=node;
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 const body=await m.generate(p.token,p.token);
 assert.match(body,/tls=true, grpc=true, grpc-service-name=testService/);
 for(const delta of [{tls:false,servername:undefined},{udp:false},{type:'vmess'}])
  assert.throws(()=>checkConversion({...node,...delta},c,false,true));
});
test('Loon ordinary gRPC, WS and Chrome profile are separate from proxy chain constraints',async()=>{
 for(const format of ['loon','loon-conf'])for(const type of ['vmess','vless','trojan']){
  const fields=type==='trojan'?{name:'test',server:'127.0.0.1',port:12345,type,password,sni}:sample(type);
  const node={...fields,network:'grpc','grpc-opts':{'grpc-service-name':'svc'}};
  const m=await ordinary('loon',node,format);
  const p=(await m.prepare()).public;
  assert.deepEqual(p.errors,[]);
  const body=await m.generate(p.token,p.token);
  assert.match(body,/transport=grpc.*grpc-service-name="svc"/);
  assert.throws(()=>checkConversion(node,clientFor('loon',false),false,true));
  const ws={...fields,network:'ws','ws-opts':{path:'/web',headers:{Host:'test.invalid'}},...type==='trojan'?{}:{'client-fingerprint':'chrome'}};
  const next=await ordinary('loon',ws,format),q=(await next.prepare()).public;
  assert.deepEqual(q.errors,[]);
  const text=await next.generate(q.token,q.token);
  assert.match(text,/path=\/web.*host=test.invalid/);
  if(type!=='trojan')assert.match(text,/tls-profile=chrome/);
  for(const delta of [{'client-fingerprint':'ios'},{'ws-opts':{path:'/x,host=other'}}])
   assert.throws(()=>checkConversion({...ws,...delta},clientFor('loon',true,format)));
 }
});
test('sing-box distinguishes UDP omitted, off and enabled, with a separate chain rejection rule',async()=>{
 const client=clientFor('singbox');
 for(const type of ['ss','trojan','vmess','vless','hysteria','hysteria2','tuic']){
  const n=type==='ss'||type==='trojan'?{name:'test',server:'127.0.0.1',port:2443,type,password,...type==='ss'?{cipher:'aes-128-gcm'}:{sni}}:sample(type);
  assert.throws(()=>checkConversion({...n,udp:'false'},client));
  for(const udp of [undefined,false,true]){
   const m=await ordinary('singbox',udp===undefined?n:{...n,udp});
   const p=(await m.prepare()).public;
   assert.deepEqual(p.errors,[]);
   const output=await m.generate(p.token,p.token);
   checkBinary(client,output);
   assert.deepEqual(JSON.parse(output).outbounds.find(o=>o.server).network,udp===undefined?undefined:udp?['tcp','udp']:'tcp');
  }
 }
 const {m,data}=await chainClient('singbox');
 data.sources.s.nodes[0].config={...sample('vless'),udp:true};
 const p=(await m.prepare()).public;
 assert.deepEqual(p.errors,[]);
 const output=await m.generate(p.token,p.token);
 checkBinary(client,output);
 assert.deepEqual(JSON.parse(output).route.rules[0],{network:'udp',action:'reject'});
});
