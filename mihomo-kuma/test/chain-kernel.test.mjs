import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {ChainTransport,alias} from '../chain-transport.mjs';

import {existsSync} from 'node:fs';
import {CONCORD_BINARY} from '../kernel-policy.mjs';
import {startInstance} from '../geo-instance.mjs';

for(const kernel of ['mihomo','concord'])test(kernel+' uses fixed independent listeners and concrete dialers for simultaneous chains',{skip:kernel==='concord'&&!existsSync(CONCORD_BINARY),timeout:20000},async t=>{
  const servers=[],sockets=new Set(),counts={front:[0,0],back:[0,0]},fronts=[],backs=[];
  for(const kind of ['back','front'])for(let i=0;i<2;i++){
    const server=http.createServer((q,r)=>r.end('fixture'));
    server.on('connect',(q,socket,head)=>{
      counts[kind][i]++;sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));
      if(kind==='front'){
        const [host,port]=q.url.split(':');assert.equal(host,'127.0.0.1');
        assert.equal(Number(port),backs[i].config.port);
        const upstream=net.connect({host,port:Number(port)},()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket);});
        sockets.add(upstream);upstream.on('close',()=>sockets.delete(upstream));upstream.on('error',()=>socket.destroy());
      }else{assert.equal(q.url,'api.ipify.org:443');socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');}
    });
    await new Promise(r=>server.listen(0,'127.0.0.1',r));servers.push(server);
    (kind==='front'?fronts:backs).push({key:kind+i,config:{type:'http',server:'127.0.0.1',port:server.address().port}});
  }
  const transport=new ChainTransport({data:{dns:{}},front:k=>fronts.find(p=>p.key===k),back:k=>backs.find(p=>p.key===k)},{start:(config,options)=>startInstance(config,{...options,kernel})});
  t.after(async()=>{await transport.close();for(const socket of sockets)socket.destroy();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));});
  const targets=[{key:'link0',frontKey:'front0',backKey:'back0',configVersion:'v1'},{key:'link1',frontKey:'front1',backKey:'back1',configVersion:'v1'}];
  await transport.ensure(targets);await sleep(150);assert.deepEqual(counts,{front:[0,0],back:[0,0]});
  const denied=await new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:transport.prepared.ports.get('link0'),method:'CONNECT',path:'api.ipify.org:443',agent:false});
    req.once('error',reject);req.once('connect',(res,socket)=>{socket.destroy();resolve(res.statusCode);});req.end();
  });
  assert.equal(denied,407);
  await Promise.all(targets.map(async target=>{
    const socket=await new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:transport.prepared.ports.get(target.key),method:'CONNECT',path:'api.ipify.org:443',agent:false,headers:{'Proxy-Authorization':transport.prepared.authorization}});req.once('error',reject);req.once('connect',(response,socket)=>{assert.equal(response.statusCode,200);resolve(socket);});req.end();});
    sockets.add(socket);socket.on('error',()=>{});socket.write('fixture only');
  }));
  await sleep(150);assert.deepEqual(counts,{front:[1,1],back:[1,1]});
  const connections=(await transport.core.get('/connections')).connections.filter(c=>c.metadata.host==='api.ipify.org');assert.equal(connections.length,2);
  assert.deepEqual(new Set(connections.map(c=>c.chains[0])),new Set(targets.map(alias)));
  // Only Mihomo lists dialers. Both have to hit the exact two fixture hops above.
  const all=(await transport.core.get('/connections')).connections;
  if(kernel==='mihomo')assert.ok(targets.every(t=>all.some(c=>c.chains.includes('f-'+t.frontKey))));
});
