import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {kernelBinary} from '../kernel-policy.mjs';
import {startInstance} from '../geo-instance.mjs';
import {yaml} from '../subscription-model.mjs';
import {pathFixture} from './path-wire-fixture.mjs';
import {chainClient,monitored} from './chain-client-fixture.mjs';
import {clientFor,TARGETS} from '../export-clients.mjs';

const host='127.0.0.1';
// A dedicated Mieru inbound relays only to the port-tracking HTTP witness.
// Extract each reviewed Shadowrocket row independently. This checks the
// endpoint and credentials on the wire, not Apple's configuration parser.
for(const target of ['shadowrocket',...TARGETS.filter(id=>['mihomo','concord'].includes(clientFor(id,false).validator))]){
 const kernel=target==='concord'?'concord':'mihomo';
 test(target+' TCP Mieru credentials, HTTP landing, front and back outages (kernel only)',{
  skip:!existsSync(kernelBinary('mihomo'))||!existsSync(kernelBinary(kernel)),timeout:50000
 },async t=>{
  const wire=await pathFixture(t);
  const {m,data,evidence}=await chainClient(target,wire);
  const count=target==='shadowrocket'?2:1;
  for(let i=0;i<count;i++){
   const socket=net.createServer().listen(0,host);
   await once(socket,'listening');
   const {port}=socket.address();
   await new Promise(r=>socket.close(r));
   const username='u'+i,password='p'+i,transport='TCP';
   const listener={name:'receiver',type:'mieru',listen:host,port,transport,users:{[username]:password}};
   const receiver=await startInstance({listeners:[listener],proxies:[wire.fronts[i].config],rules:['MATCH,f'+(i+1)]},{kernel:'mihomo'});
   t.after(()=>receiver.close());
   data.sources.s.nodes[i].config={name:'entry',type:'mieru',server:host,port,transport,username,password};
  }
  data.sources.s.nodes.length=count;
  Object.assign(evidence,monitored(data));
  await m.draft({settings:{guided:true,routingMode:'per-back',exitMode:'fixed',fixedBack:'b1',scene:'proxyAll',policy:{type:'select'}}});
  const p=(await m.prepare()).public;
  assert.deepEqual(p.errors,[]);
  const output=await m.generate(p.token,p.token);
  for(let i=0;i<count;i++){
   let config;
   if(target==='shadowrocket'){
    const lines=output.split('[Proxy]\n')[1].split('\n\n')[0].split('\n');
    const [type,server,port,link]=lines.find(l=>l.startsWith(p.selected[i].exportName+' = ')).split(' = ')[1].split(', ');
    const name=link.slice('chain='.length);
    const [protocol,addr,num,username,auth,transport]=lines.find(l=>l.startsWith(name+' = ')).split(' = ')[1].split(', ');
    config={proxies:[{name,type:protocol,server:addr,port:+num,username,password:auth.slice(9),transport:transport.slice(10)},
      {name:'exit',type,server,port:+port,'dialer-proxy':name}],rules:['MATCH,exit']};
   }else config=yaml.parse(output);
   const core=await startInstance(config,{kernel});
   try{
    const ok=()=>wire.request(core);
    assert.equal(await ok(),'f'+(i+1)+'/b1');
    for(const hop of [wire.back,wire.fronts[i]]){
     hop.disabled=true;
     const result=await ok().catch(()=>null);
     assert.ok(result===null||/^HTTP [45]/.test(result));
     assert.ok(hop.blocked>0);
     hop.disabled=false;
    }
    assert.deepEqual(wire.unexpected,[]);
   }finally{await core.close();}
  }
 });
}
