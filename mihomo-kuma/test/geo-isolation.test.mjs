import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {setTimeout as sleep} from 'node:timers/promises';
import {startInstance} from '../geo-instance.mjs';
import {fork} from 'node:child_process';
import {KERNEL_BINARY,verifyKernel} from '../kernel-policy.mjs';
test('real isolated Mihomo routes only the requested node, with zero automatic tests or main-controller writes',async t=>{
  let counts=[0,0];const sockets=new Set(),servers=[];
  for(let i=0;i<2;i++){
    const s=http.createServer((q,r)=>{counts[i]++;r.end('unexpected');});
    s.on('connect',(q,socket)=>{counts[i]++;sockets.add(socket);socket.on('error',e=>{if(e.code!=='ECONNRESET')throw e;});socket.on('close',()=>sockets.delete(socket));socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');});
    await new Promise(r=>s.listen(0,'127.0.0.1',r));servers.push(s);
  }
  t.after(async()=>{for(const s of sockets)s.destroy();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));});
  for(let i=0;i<2;i++){
    const config={mode:'rule','log-level':'silent','allow-lan':false,'bind-address':'127.0.0.1',ipv6:false,tun:{enable:false},dns:{enable:false},
      'geo-auto-update':false,profile:{'store-selected':false,'store-fake-ip':false},'proxy-groups':[],
      proxies:servers.map((s,j)=>({name:'target-'+j,type:'http',server:'127.0.0.1',port:s.address().port})),rules:['MATCH,target-'+i]};
    const core=await startInstance(config,{kernel:'mihomo'});
    try{
      const before=[...counts];await sleep(250);assert.deepEqual(counts,before);
      const socket=await new Promise((resolve,reject)=>{
        const req=http.request({host:'127.0.0.1',port:core.port,method:'CONNECT',path:'api.ipify.org:443',headers:{'Proxy-Authorization':core.authorization}});
        req.on('error',reject);req.on('connect',(res,s)=>{assert.equal(res.statusCode,200);resolve(s);});req.end();
      });
      try{socket.write('fixture only');await sleep(120);const connections=(await core.get('/connections')).connections;
        assert.equal(connections.length,1);assert.equal(connections[0].chains[0],'target-'+i);assert.equal(counts[i],before[i]+1);assert.equal(counts[1-i],before[1-i]);
      }finally{socket.destroy();}
    }finally{await core.close();}
  }
});
test('guardian kills its isolated core when parent IPC disconnects, without retaining a background instance',async()=>{
  assert.ok(await verifyKernel(KERNEL_BINARY));
  const child=fork(new URL('../geo-child.mjs',import.meta.url),[],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
  const running=new Promise((resolve,reject)=>{child.on('message',m=>m.pid?resolve(m.pid):reject(Error(m.error)));child.on('error',reject);});
  child.send({binary:KERNEL_BINARY,config:{'log-level':'silent',dns:{enable:false},tun:{enable:false},rules:['MATCH,REJECT']}});
  const pid=await running;assert.ok(pid);child.disconnect();await new Promise(r=>child.once('exit',r));
  assert.throws(()=>process.kill(pid,0));
});
