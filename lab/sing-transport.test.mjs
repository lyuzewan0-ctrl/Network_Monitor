import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {chainClient} from '../mihomo-kuma/test/chain-client-fixture.mjs';
import {pathFixture} from '../mihomo-kuma/test/path-wire-fixture.mjs';

const binary=process.env.NM_SING_BOX,host='127.0.0.1';
const password='fixture-only',uuid='12222222-3333-4444-5555-123456789abc';
async function port(){
 const socket=createServer().listen(0,host);await once(socket,'listening');
 const {port}=socket.address();await new Promise(r=>socket.close(r));return port;
}
async function run(t,cwd,doc,xray=false){
 const child=spawn(xray?process.env.NM_XRAY:binary,['run','-c',xray?'stdin:':'stdin'],{cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
 let diagnostics='';
 child.stdout?.on('data',d=>diagnostics+=d);
 child.stderr.on('data',d=>diagnostics+=d);
 child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(doc));
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   const done=once(child,'exit');child.kill();await done;
  }
 });
 for(let i=0;i<100;i++){
  if(child.exitCode!==null)assert.fail(diagnostics.slice(-500));
  if(xray?/Xray .* started/.test(diagnostics):diagnostics.includes('sing-box started'))return;
  await wait(50);
 }
 assert.fail('startup timeout');
}
for(const target of ['singbox','v2rayn','v2rayng'])for(const protocol of ['anytls','hysteria','hysteria2','tuic','trojan','vmess','vless','ss','socks5','vless-grpc','vmess-grpc','trojan-grpc','vless-ws']){
 const [type,network]=protocol.split('-');
 const xray=target!=='singbox';
 if(xray&&['anytls','hysteria','hysteria2','tuic'].includes(type))continue;
 test(target+' '+protocol+' → HTTP, both outages', {timeout:40000},async context=>{
  const stack=[],t={after:f=>stack.push(f)};
  context.after(async()=>{for(const fn of stack.reverse())await fn();});
  assert.match(execFileSync(binary,['version'],{encoding:'utf8',windowsHide:true}),/1\.12\.14/);
  const dir=await mkdtemp(join(tmpdir(),'protocol-local-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const wire=await pathFixture(t);
  const {m,data}=await chainClient(target,wire);
  const serverPort=await port();
  const sni='test.invalid',secure=!['ss','socks5'].includes(type);
  const certificate_path=join(dir,'cert.pem'),key_path=join(dir,'key.pem');
  if(secure)execFileSync('C:/Program Files/Git/usr/bin/openssl.exe',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key_path,'-out',certificate_path,'-days','1','-subj','/CN='+sni,'-addext','subjectAltName=DNS:'+sni],{windowsHide:true,stdio:'ignore'});
  const fields={vmess:{uuid,tls:true,cipher:'aes-128-gcm'},vless:{uuid,tls:true},tuic:{uuid,password},
   ss:{cipher:'aes-128-gcm',password},socks5:{username:'test',password},hysteria:{'auth-str':password,protocol:'udp',up:'12 Mbps',down:'50 Mbps'}};
  const users={tuic:{uuid,password},vmess:{uuid},vless:{uuid},socks5:{username:'test',password},hysteria:{auth_str:password}};
  const inbound={type:({ss:'shadowsocks',socks5:'socks'})[type]??type,listen:host,listen_port:serverPort,
   ...type==='ss'?{method:'aes-128-gcm',password}:{users:[users[type]??{password}]},
   ...secure?{tls:{enabled:true,certificate_path,key_path}}:{},...type==='hysteria'?{up_mbps:50,down_mbps:12}:{}};
  if(network)inbound.transport=network==='grpc'?{type:'grpc',service_name:'fixture'}:{type:'ws',path:'/fixture'};
  await run(t,dir,{inbounds:[inbound],outbounds:[{type:'http',server:host,server_port:wire.fronts[0].config.port}]});
  data.sources.s.nodes[0].config={name:'entry',type,server:host,port:serverPort,...secure?{sni}:{},...fields[type]??{password}};
  if(network)Object.assign(data.sources.s.nodes[0].config,{network,...network==='grpc'?{'grpc-opts':{'grpc-service-name':'fixture'}}:{'ws-opts':{path:'/fixture'}}});
  await m.draft({settings:{fixedBack:'b1',perBackLimit:1,scene:'proxyAll'}});
  const p=(await m.prepare()).public;
  assert.deepEqual(p.errors,[]);
  const config=JSON.parse(await m.generate(p.token,p.token));
  const client={port:await port()};
  if(xray){
   const entry=config.outbounds.find(n=>n.tag==='entry');
   assert.equal(entry.protocol,inbound.type);
   if(secure){
    const tls=entry.streamSettings.tlsSettings;
    assert.equal(tls.serverName,sni);assert.equal(tls.allowInsecure,undefined);
    tls.certificates=[{usage:'verify',certificateFile:certificate_path}];
   }
   config.inbounds=[{protocol:'http',listen:host,port:client.port}];
  }else{
   const entry=config.outbounds.find(n=>n.tag===config.outbounds.find(n=>n.detour).detour);
   assert.equal(entry.type,inbound.type);
   if(secure){
    assert.equal(entry.tls.server_name,sni);assert.equal(entry.tls.insecure,undefined);
    // Trust only the synthetic certificate for this local test process.
    entry.tls.certificate_path=certificate_path;
   }
   config.inbounds=[{type:'http',listen:host,listen_port:client.port}];
  }
  await run(t,dir,config,xray);
  assert.equal(await wire.request(client),'f1/b1');
  for(const hop of [wire.back,wire.fronts[0]]){
   hop.disabled=true;
   const result=await wire.request(client).catch(()=>null);
   assert.ok(!result||/^HTTP [45]/.test(result));
   assert.ok(hop.blocked>0);
   hop.disabled=false;
  }
  assert.deepEqual(wire.unexpected,[]);
 });
}

test('sing-box SSH host pin, password, HTTP landing, outages and wrong pin',{timeout:30000},async context=>{
 const {Server,utils}=await import('../diagnostics/research/ssh-test/node_modules/ssh2/lib/index.js').then(m=>m.default);
 const {connect}=await import('node:net');
 const stack=[],t={after:f=>stack.push(f)};
 context.after(async()=>{for(const fn of stack.reverse())await fn();});
 const wire=await pathFixture(t);
 const dir=await mkdtemp(join(tmpdir(),'protocol-ssh-'));
 t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
 const key=utils.generateKeyPairSync('ed25519');
 const publicKey=k=>k.public.split(' ').slice(0,2).join(' ');
 let auth=0,channels=0;
 const server=new Server({hostKeys:[key.private]},client=>{
  client.on('error',()=>{}).on('authentication',ctx=>{
   if(ctx.method!=='password'||ctx.username!=='fixture'||ctx.password!==password)return ctx.reject(['password']);
   auth++;
   ctx.accept();
  }).on('tcpip',(accept,reject,{destIP,destPort})=>{
   if(destIP!==host||destPort!==wire.back.config.port){wire.unexpected.push('unexpected SSH target');reject();return;}
   channels++;
   const channel=accept(),witness=connect(wire.fronts[0].config.port,host);
   witness.on('error',()=>channel.destroy());
   channel.on('error',()=>witness.destroy());
   witness.on('connect',()=>witness.write('CONNECT '+host+':'+destPort+' HTTP/1.1\r\nHost: '+host+':'+destPort+'\r\n\r\n'));
   witness.once('data',data=>{
    if(!data.toString().startsWith('HTTP/1.1 200')){channel.end();witness.destroy();return;}
    witness.pipe(channel).pipe(witness);
   });
   channel.on('close',()=>witness.destroy());
  });
 });
 server.listen(0,host);await once(server,'listening');
 t.after(()=>new Promise(r=>server.close(r)));
 for(const correct of [true,false]){
  const {m,data}=await chainClient('singbox',wire);
  data.sources.s.nodes[0].config={type:'ssh',name:'local',server:host,port:server.address().port,username:'fixture',password,
   'host-key':[publicKey(correct?key:utils.generateKeyPairSync('ed25519'))]};
  await m.draft({settings:{fixedBack:'b1',perBackLimit:1,scene:'proxyAll'}});
  const p=(await m.prepare()).public;
  assert.deepEqual(p.errors,[]);
  const config=JSON.parse(await m.generate(p.token,p.token));
  const client={port:await port()};
  config.inbounds=[{type:'http',listen:host,listen_port:client.port}];
  await run(t,dir,config);
  const request=()=>wire.request(client).catch(()=>null);
  if(!correct){
   const previous=[auth,channels];
   const reply=await request();
   assert.ok(!reply||/^HTTP [45]/.test(reply));
   assert.deepEqual([auth,channels],previous);
  }else{
   assert.equal(await request(),'f1/b1');
   assert.ok(auth>0&&channels>0);
   for(const hop of [wire.fronts[0],wire.back]){
    hop.disabled=true;
    const result=await request();
    assert.ok(!result||/^HTTP [45]/.test(result));
    assert.ok(hop.blocked>0);
    hop.disabled=false;
   }
  }
  assert.deepEqual(wire.unexpected,[]);
 }
});
