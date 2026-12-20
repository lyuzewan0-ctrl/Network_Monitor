import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {startInstance} from '../geo-instance.mjs';
import {CONCORD_BINARY} from '../kernel-policy.mjs';
import {digest} from '../core.mjs';
import {preparePath,download} from '../quality-probe.mjs';
import {routedReputation} from '../reputation.mjs';

async function listen(t,server){
  const sockets=new Set();
  server.on('connection',s=>{sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{for(const s of sockets)s.destroy();server.close();});
  return server.address().port;
}
async function proxy(t,port,seen){
  const server=http.createServer();
  server.on('connect',(req,socket)=>{
    seen.push(req.url);
    const remote=net.connect(port,'127.0.0.1',()=>{
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.pipe(remote).pipe(socket);
    });
    remote.on('error',()=>socket.destroy());socket.on('close',()=>remote.destroy());
  });
  return {type:'http',server:'127.0.0.1',port:await listen(t,server)};
}
for(const kernel of ['mihomo','concord'])test(kernel+' HTTPS download verifies exact paths, TLS, budget and deadlines',
  {skip:kernel==='concord'&&!existsSync(CONCORD_BINARY)},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'nm-speed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const keyfile=path.join(dir,'key.pem'),certfile=path.join(dir,'cert.pem');
  await promisify(execFile)('C:/Program Files/Git/usr/bin/openssl.exe',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',keyfile,
    '-out',certfile,'-days','1','-subj','/CN=speed.example.org','-addext','subjectAltName=DNS:speed.example.org,DNS:my.ippure.com'],{windowsHide:true});
  const cert=await readFile(certfile),key=await readFile(keyfile);
  const original=tls.connect;
  t.mock.method(tls,'connect',opts=>original({...opts,ca:cert}));
  const hits=[],frontHits=[],backHits=[];
  let status=200;
  const port=await listen(t,https.createServer({key,cert},(req,res)=>{
    hits.push(req.url);
    if(req.url==='/v1/info'){
      assert.equal(req.headers.host,'my.ippure.com');
      assert.equal(req.headers.authorization,undefined);
      res.writeHead(status,{'Retry-After':'90'});
      return res.end(JSON.stringify({ip:'192.0.2.1',fraudScore:0}));
    }
    assert.equal(req.headers.range,'bytes=0-262143');
    if(req.url==='/redirect'){res.writeHead(302,{Location:'/'});res.end();}
    else if(req.url==='/slow')res.write(Buffer.alloc(1024));
    else if(req.url==='/empty')res.end();
    else res.end(Buffer.alloc(600000));
  }));
  const back=await proxy(t,port,backHits),front=await proxy(t,back.port,frontHits);
  const data={sources:[
    {enabled:true,kind:'front',doc:{},nodes:[{key:'x',config:back,configVersion:'a',chainConfig:front,chainKey:'f'}]},
    {enabled:true,kind:'back',nodes:[{key:'y',config:back,configVersion:'b'}]}
  ]};
  await assert.rejects(preparePath({kind:'ordinary',key:'x',configVersion:'changed'},data),/TARGET_CHANGED/);
  for(const n of [{kind:'ordinary',key:'x',configVersion:'a'},
    {kind:'chain',key:'z',frontKey:'f',backKey:'y',configVersion:digest(['a','b'])}]){
    const route=await preparePath(n,data);
    const core=await startInstance(route.config,{kernel});
    try{
      const run=(suffix='',signal=new AbortController().signal,selected=route)=>download(core,selected,
        {url:'https://speed.example.org/'+suffix,seconds:1,sampleMiB:0.25},signal);
      const before=frontHits.length;
      const result=await run();
      assert.equal(result.reason,'LIMIT');assert.equal(result.bytes,262144);assert.ok(result.mbps>0);
      assert.equal(backHits.at(-1),'speed.example.org:443');
      assert.equal(frontHits.length-before,n.kind==='ordinary'?0:1);
      if(n.kind==='chain')assert.equal(frontHits.at(-1),'127.0.0.1:'+back.port);
      const previous=hits.length;
      assert.equal((await run('',undefined,{...route,name:'different'})).reason,'ROUTE');
      assert.equal(hits.length,previous);
      assert.equal((await run('redirect')).reason,'HTTP_302');assert.equal(hits.length,previous+1);
      assert.equal((await run('empty')).reason,'EMPTY');
      assert.equal((await run('slow')).reason,'DURATION');
      assert.equal((await run('slow',AbortSignal.timeout(100))).reason,'CANCELLED');
      const query=()=>routedReputation(core,route,()=>{},()=>true);
      status=200;
      assert.equal((await query()).fraudScore,0);
      assert.equal(backHits.at(-1),'my.ippure.com:443');
      status=429;
      await assert.rejects(query(),e=>e.geoCode==='http_rate_limited'&&e.retryAfter==='90');
      status=403;
      await assert.rejects(query(),{geoCode:'http_unauthorized'});
    }finally{await core.close();}
  }
});
