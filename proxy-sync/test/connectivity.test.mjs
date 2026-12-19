import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {ConnectivityMonitor,normalizeConfig} from '../monitor.mjs';
import {MonitorStore} from '../monitor-store.mjs';
import {proxyFor} from '../system-proxy.mjs';
import {readSystemProxy} from '../../platform/windows/network.mjs';
import {checkHttp} from '../http-check.mjs';
import {connectivityReport} from '../../mihomo-kuma/connectivity-api.mjs';

const target={id:1,name:'Fixture',url:'http://127.0.0.1',intervalMs:1000,retryIntervalMs:100,timeoutMs:100,maxRetries:1,maxRedirects:2,acceptedStatus:['200-299']};
const settings={enabled:true,monitorStatus:true,monitorIds:[1],serviceEvents:false};
test('registry reads have a deadline; malformed settings fail closed',async()=>{
  const state=await readSystemProxy(async(_cmd,_args,options)=>{assert.equal(options.windowsHide,true);assert.equal(options.timeout,10000);return {stdout:JSON.stringify({enabled:false,server:'',pac:false})};});
  assert.equal(proxyFor(state,target.url),null);
  await assert.rejects(readSystemProxy(async()=>({stdout:'{}'})),/INVALID/);
});
test('protocol-specific proxies, IPv6, disabled proxy and PAC cannot silently use the wrong path',()=>{
  const state={enabled:true,pac:false,server:'http=127.0.0.1:8001;https=[::1]:8002'};
  assert.equal(proxyFor(state,'http://example.test'),'http://127.0.0.1:8001/');
  assert.equal(proxyFor(state,'https://example.test'),'http://[::1]:8002/');
  assert.equal(proxyFor({...state,enabled:false},target.url),null);
  assert.throws(()=>proxyFor({...state,pac:true},target.url),/PAC/);
  assert.throws(()=>proxyFor({...state,server:'socks=localhost:1080'},target.url),/UNCONFIGURED/);
  assert.throws(()=>proxyFor({...state,server:'http://user:pass@localhost:8080'},target.url),/INVALID/);
});
test('scheduled samples follow current proxy, retry before notifying, deduplicate and preserve notification policy',async t=>{
  const store=new MonitorStore(':memory:');t.after(()=>store.close());let now=10000,state={enabled:true,server:'127.0.0.1:8080',pac:false},up=true;
  const routes=[],messages=[],config=normalizeConfig({targets:[target],notifications:settings});
  const monitor=new ConnectivityMonitor({config,store,now:()=>now,readProxy:async()=>state,
    probe:async(_t,options)=>{routes.push(options.proxy);return {up,code:up?'HTTP_OK':'HTTP_NETWORK'};},notify:m=>messages.push(m)});
  await monitor.tick();assert.equal(messages.length,0);assert.equal(routes.length,1);
  state={...state,enabled:false};await monitor.tick();assert.equal(routes.length,1);
  now+=1000;up=false;await monitor.tick();assert.equal(store.get(1).status,'pending');assert.equal(messages.length,0);
  assert.equal(routes.at(-1),null);now+=100;await monitor.tick();assert.equal(store.get(1).stable,'down');assert.equal(messages.length,1);
  now+=1000;await monitor.tick();assert.equal(messages.length,1);
  now+=1000;up=true;await monitor.tick();assert.equal(messages.length,2);
  now+=1000;state.pac=true;await monitor.tick();assert.equal(store.get(1).status,'unknown');assert.equal(messages.length,2);
  assert.equal(store.db.prepare('SELECT count(*) n FROM checks').get().n,6);
});
test('persistent status survives restart; changed target resets baseline; silent monitors stay silent',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'connectivity-test-'));let store;
  t.after(()=>{store?.close();assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('connectivity-test-'));rmSync(dir,{recursive:true,force:true});});
  const file=path.join(dir,'checks.sqlite');store=new MonitorStore(file);let now=10000,up=true;const messages=[];
  const deps={now:()=>now,readProxy:async()=>({enabled:false,pac:false,server:''}),probe:async()=>({up,code:'fixture'}),notify:m=>messages.push(m)};
  const config=normalizeConfig({targets:[{...target,maxRetries:0}],notifications:settings});
  await new ConnectivityMonitor({...deps,config,store}).tick();store.close();store=new MonitorStore(file);
  now+=1000;up=false;await new ConnectivityMonitor({...deps,config,store}).tick();assert.equal(messages.length,1);
  now+=1000;await new ConnectivityMonitor({...deps,config,store}).tick();assert.equal(messages.length,1);
  now+=1000;config.targets[0].url='http://other.example.test';up=true;await new ConnectivityMonitor({...deps,config,store}).tick();assert.equal(messages.length,1);
  now+=1000;config.notifications={...settings,monitorIds:[]};up=false;await new ConnectivityMonitor({...deps,config,store}).tick();assert.equal(messages.length,1);
});
test('no overlapping tick, unreadable settings are unknown, cancellation writes no false failure',async t=>{
  const store=new MonitorStore(':memory:');t.after(()=>store.close());let release,calls=0;
  const config=normalizeConfig({targets:[target]});const monitor=new ConnectivityMonitor({config,store,readProxy:async()=>({enabled:false,pac:false,server:''}),probe:()=>{calls++;return new Promise(r=>{release=r;});}});
  const first=monitor.tick();await new Promise(r=>setImmediate(r));await monitor.tick();assert.equal(calls,1);release({up:true});await first;
  const broken=new ConnectivityMonitor({config,store,now:()=>Date.now()+10000,readProxy:async()=>{throw Error('sensitive');}});await broken.tick();assert.equal(store.get(1).up,null);assert.equal(store.get(1).code,'SYSTEM_PROXY_UNAVAILABLE');
  const abort=new AbortController();abort.abort();await broken.tick({signal:abort.signal});assert.equal(store.db.prepare('SELECT count(*) n FROM checks').get().n,2);
});
test('real HTTP direct/proxy routing, statuses, redirects and stalled responses',async t=>{
  const connections=new Set(),track=server=>server.on('connection',s=>{connections.add(s);s.on('close',()=>connections.delete(s));});
  let proxyCalls=0;
  const origin=http.createServer((req,res)=>{if(req.url==='/hang')return;if(req.url==='/redirect'){res.writeHead(302,{Location:'/ok'});res.end();return;}res.writeHead(req.url==='/bad'?503:204);res.end();});
  const proxy=http.createServer((req,res)=>{proxyCalls++;const u=new URL(req.url);const out=http.get(u,r=>{res.writeHead(r.statusCode);r.pipe(res);});out.on('error',()=>{res.writeHead(502);res.end();});});
  track(origin);track(proxy);t.after(()=>{for(const s of connections)s.destroy();origin.close();proxy.close();});
  await new Promise(r=>origin.listen(0,'127.0.0.1',r));await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+origin.address().port,proxyUrl='http://127.0.0.1:'+proxy.address().port;
  assert.equal((await checkHttp({...target,url:url+'/ok'})).up,true);assert.equal(proxyCalls,0);
  assert.equal((await checkHttp({...target,url:url+'/ok'},{proxy:proxyUrl})).up,true);assert.equal(proxyCalls,1);
  assert.equal((await checkHttp({...target,url:url+'/bad'})).code,'HTTP_STATUS');
  assert.equal((await checkHttp({...target,url:url+'/redirect'})).up,true);
  assert.equal((await checkHttp({...target,url:url+'/hang'})).code,'HTTP_TIMEOUT');
  const dead=net.createServer();await new Promise(r=>dead.listen(0,'127.0.0.1',r));const port=dead.address().port;await new Promise(r=>dead.close(r));
  assert.equal((await checkHttp({...target,url:url+'/ok'},{proxy:'http://127.0.0.1:'+port})).code,'HTTP_NETWORK');
});
test('read-only status/history reports stale data, never starts a detector, rejects invalid IDs',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'connectivity-report-'));const store=new MonitorStore(path.join(dir,'connectivity.sqlite'));
  t.after(()=>{store.close();assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('connectivity-report-'));rmSync(dir,{recursive:true,force:true});});
  store.record(1,{checkedAt:1000},{up:true,status:'up'});writeFileSync(path.join(dir,'status.json'),JSON.stringify({at:1000,targets:[{id:1,nextAt:2000}]}));
  const report=await connectivityReport(new URL('http://localhost/api/connectivity?id=1'),{root:dir,now:100000});
  assert.equal(report.stale,true);assert.equal(report.targets[0].stale,true);assert.equal(report.history.length,1);
  await assert.rejects(connectivityReport(new URL('http://localhost/api/connectivity?id=bad'),{root:dir}),/INVALID_FILTER/);
});

test('HTTPS uses a CONNECT tunnel and still rejects an untrusted certificate',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'connectivity-tls-')),sockets=new Set();
  let origin,proxy;
  const track=s=>{sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));return s;};
  t.after(()=>{for(const s of sockets)s.destroy();origin?.close();proxy?.close();assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('connectivity-tls-'));rmSync(dir,{recursive:true,force:true});});
  await promisify(execFile)('C:/Program Files/Git/usr/bin/openssl.exe',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem'),'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],{windowsHide:true});
  const key=readFileSync(path.join(dir,'key.pem')),cert=readFileSync(path.join(dir,'cert.pem'));let tunnels=0,requests=0;
  origin=https.createServer({key,cert},(_req,res)=>{requests++;res.writeHead(204);res.end();});origin.on('connection',track);
  await new Promise(r=>origin.listen(0,'127.0.0.1',r));
  proxy=http.createServer();proxy.on('connection',track);proxy.on('connect',(req,client,head)=>{
    tunnels++;assert.equal(req.url,'127.0.0.1:'+origin.address().port);
    const upstream=track(net.connect(origin.address().port,'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);client.pipe(upstream);upstream.pipe(client);}));
    client.on('close',()=>upstream.destroy());upstream.on('close',()=>client.destroy());
  });
  await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
  const options={proxy:'http://127.0.0.1:'+proxy.address().port},fixture={...target,timeoutMs:3000,url:'https://127.0.0.1:'+origin.address().port};
  assert.equal((await checkHttp(fixture,options)).up,false);assert.equal(requests,0);
  const connect=tls.connect;t.mock.method(tls,'connect',opts=>connect({...opts,ca:cert}));
  assert.equal((await checkHttp(fixture,options)).up,true);assert.equal(tunnels,2);assert.equal(requests,1);
});
