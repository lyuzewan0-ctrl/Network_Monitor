import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {startInstance} from '../geo-instance.mjs';
import {createRoutedJSON} from '../geo-transport.mjs';
import {loadSource} from '../geo-source.mjs';
import {existsSync} from 'node:fs';
import {CONCORD_BINARY} from '../kernel-policy.mjs';
for(const kernel of ['mihomo','concord'])test(kernel+' real TLS queries use exact target and chain, auth after proof; failures leak no credential',{skip:kernel==='concord'&&!existsSync(CONCORD_BINARY)},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'geo-path-test-'));
  t.after(async()=>{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('geo-path-test-'));await fs.rm(dir,{recursive:true,force:true});});
  await promisify(execFile)('C:/Program Files/Git/usr/bin/openssl.exe',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem'),'-days','1','-subj','/CN=api.ipify.org','-addext','subjectAltName=DNS:api.ipify.org,DNS:api.ipinfo.io'],{windowsHide:true});
  const cert=await fs.readFile(path.join(dir,'cert.pem')),key=await fs.readFile(path.join(dir,'key.pem')),originalTLS=tls.connect;
  // Test CA is trusted only in this test call; production always validates the
  // public service certificates. There is no rejectUnauthorized=false path.
  t.mock.method(tls,'connect',options=>originalTLS({...options,ca:cert}));
  let applicationRequests=0,lastAuth=null,status=200,body=null;
  const secure=https.createServer({key,cert},(req,res)=>{applicationRequests++;lastAuth=req.headers.authorization;res.writeHead(status,{'Content-Type':'application/json'});res.end(body??JSON.stringify(req.url.startsWith('/lite/')?{ip:'192.0.2.10',country_code:'JP'}:{ip:'192.0.2.10'}));});
  await new Promise(r=>secure.listen(0,'127.0.0.1',r));
  const allSockets=new Set();function track(s){allSockets.add(s);s.on('error',()=>{});s.on('close',()=>allSockets.delete(s));return s;}
  const upstream=http.createServer();upstream.on('connect',(req,socket)=>{track(socket);const remote=track(net.connect(secure.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');socket.pipe(remote).pipe(socket);}));socket.on('close',()=>remote.destroy());});
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  const dialer=http.createServer();dialer.on('connect',(req,socket)=>{track(socket);assert.equal(req.url,`127.0.0.1:${upstream.address().port}`);
    const remote=track(net.connect(upstream.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');socket.pipe(remote).pipe(socket);}));socket.on('close',()=>remote.destroy());});
  await new Promise(r=>dialer.listen(0,'127.0.0.1',r));
  t.after(async()=>{for(const s of allSockets)s.destroy();secure.closeAllConnections();await Promise.all([secure,upstream,dialer].map(s=>new Promise(r=>s.close(r))));});
  const config={mode:'rule','log-level':'silent','allow-lan':false,'bind-address':'127.0.0.1',tun:{enable:false},dns:{enable:false},'geo-auto-update':false,
    profile:{'store-selected':false,'store-fake-ip':false},proxies:[{name:'dialer',type:'http',server:'127.0.0.1',port:dialer.address().port}],
    'proxy-providers':{fixture:{type:'inline',payload:[{name:'raw',type:'http',server:'127.0.0.1',port:upstream.address().port}],override:{'additional-prefix':'prefix-','additional-suffix':'-suffix','dialer-proxy':'dialer'},'health-check':{enable:false}}},
    'proxy-groups':[{name:'exact',type:'select',use:['fixture'],filter:'^prefix-raw-suffix$',interval:0}],rules:['MATCH,exact']};
  // The unified sampler builds concrete aliases. Native provider renaming is
  // only needed when reproducing the legacy Verge profile on Mihomo.
  if(kernel==='concord'){
    config.proxies.push({name:'prefix-raw-suffix',type:'http',server:'127.0.0.1',port:upstream.address().port,'dialer-proxy':'dialer'});
    delete config['proxy-providers'];delete config['proxy-groups'];
    config.rules=['MATCH,prefix-raw-suffix'];
  }
  const core=await startInstance(config,{kernel});t.after(()=>core.close());
  const nodeLookup=kernel==='concord'?name=>core.get('/proxies/'+name):async name=>(await core.get('/providers/proxies')).providers.fixture.proxies.find(p=>p.name===name);
  const proxy=await nodeLookup('prefix-raw-suffix');
  if(kernel==='mihomo'){assert.equal(proxy['provider-name'],'fixture');assert.equal(proxy['dialer-proxy'],'dialer');}
  const node={name:proxy.name,id:proxy.id},query=createRoutedJSON(core.get,{kernel,authorization:core.authorization,nodeLookup});
  assert.deepEqual(await query(node,'https://api.ipify.org?format=json'),{ip:'192.0.2.10'});assert.equal(lastAuth,undefined);
  assert.deepEqual(await query(node,'https://api.ipinfo.io/lite/192.0.2.10',{Authorization:'Bearer fixture-only'}),{ip:'192.0.2.10',country_code:'JP'});assert.equal(lastAuth,'Bearer fixture-only');
  const beforeInvalidCert=applicationRequests;
  t.mock.method(tls,'connect',options=>originalTLS(options));
  await assert.rejects(query(node,'https://api.ipinfo.io/lite/me',{Authorization:'Bearer never-send-untrusted'}),/tls_failed/);
  assert.equal(applicationRequests,beforeInvalidCert,'untrusted certificate must prevent every application request');
  t.mock.method(tls,'connect',options=>originalTLS({...options,ca:cert}));
  let guardCalls=0;const rejecting=createRoutedJSON(core.get,{kernel,authorization:core.authorization,nodeLookup,guard:async()=>{if(++guardCalls===2)throw Object.assign(Error('tun_interference'),{geoCode:'tun_interference'});}});
  const before=applicationRequests;await assert.rejects(rejecting(node,'https://api.ipinfo.io/lite/192.0.2.10',{Authorization:'Bearer never-send'}),/tun_interference/);assert.equal(applicationRequests,before);
  for(const [s,expected] of [[401,'http_unauthorized'],[429,'http_rate_limited'],[500,'http_error']]){status=s;await assert.rejects(query(node,'https://api.ipify.org?format=json'),new RegExp(expected));}
  status=200;body='not json';await assert.rejects(query(node,'https://api.ipify.org?format=json'),/invalid_response/);
  body='x'.repeat(40000);await assert.rejects(query(node,'https://api.ipify.org?format=json'),/response_too_large/);
});
test('TUN, profile, compiled-file and runtime-identity changes abort source guard without network queries',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'geo-source-test-'));t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('geo-source-test-'));await fs.rm(root,{recursive:true,force:true});});
  const file=path.join(root,'clash-verge.yaml');await fs.writeFile(file,JSON.stringify({dns:{enable:true,nameserver:['https://dns.example.test/dns-query'],'default-nameserver':['1.1.1.1']},proxies:[{name:'target',type:'http',server:'192.0.2.1',port:80}]}));
  let tun=false,profile='p',id='initial';const routes=[];
  const options={profileOf:async()=>profile,connect:async()=>({binding:{app_data_directory:root},get:async r=>{routes.push(r);if(r==='/version')return {meta:true,version:'v1.19.29'};if(r==='/configs')return {tun:{enable:tun}};if(r==='/providers/proxies')return {providers:{}};if(r==='/proxies')return {proxies:{target:{id,type:'Http'}}};throw Error('unexpected');}})};
  tun=true;await assert.rejects(loadSource({name:'target',id},'p',options),/tun_interference/);tun=false;
  const source=await loadSource({name:'target',id},'p',options);tun=true;await assert.rejects(source.guard(),/tun_interference/);tun=false;
  profile='other';await assert.rejects(source.guard(),/config_changed/);profile='p';id='changed';await assert.rejects(source.guard(),/config_changed/);id='initial';
  await fs.appendFile(file,' ');await assert.rejects(source.guard(),/config_changed/);assert.ok(routes.every(r=>!r.includes('delay')));
});
