import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {CONCORD_BINARY,KERNEL_BINARY,PROBE_KERNEL} from '../kernel-policy.mjs';
import {setProbeKernel} from '../probe-choice.mjs';
import {UnifiedCatalog} from '../unified-catalog.mjs';
import {ChainTransport,alias} from '../chain-transport.mjs';
import {StabilityStore,classify} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {reconcile} from '../subscription-model.mjs';
import {probe} from '../core.mjs';

// Each HTTP proxy can only tunnel to another fixture in this test. No desktop
// client, production database, saved credentials or external URL is involved.
async function fixture(t,allowed=[]){
  const sockets=new Set();
  const track=s=>{sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));return s;};
  const server=http.createServer((req,res)=>setTimeout(()=>res.writeHead(204).end(),30));
  let connections=0;
  server.on('connection',s=>{connections++;track(s);});
  server.on('connect',(req,socket,head)=>{
    const port=allowed.find(p=>req.url==='127.0.0.1:'+p);
    if(!port)return socket.destroy();
    const remote=track(net.connect(port,'127.0.0.1',()=>{
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if(head.length)remote.write(head);
      socket.pipe(remote).pipe(socket);
    }));
    socket.on('close',()=>remote.destroy());
    remote.on('error',()=>socket.destroy());
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>{for(const s of sockets)s.destroy();return new Promise(resolve=>server.close(resolve));});
  return {port:server.address().port,get count(){return connections;}};
}

test('switching the probe kernel preserves both histories and reuses healthy cores at round boundaries',{
  skip:!existsSync(KERNEL_BINARY)||!existsSync(CONCORD_BINARY),timeout:60000
},async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'nm-probe-switch-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const destination=await fixture(t),backProxy=await fixture(t,[destination.port]);
  const frontProxy=await fixture(t,[destination.port,backProxy.port]);
  const url='http://127.0.0.1:'+destination.port+'/generate_204';
  const proxy=(name,port)=>({name,type:'http',server:'127.0.0.1',port});
  const source={id:'source',name:'Fixture',kind:'front',enabled:true,doc:{proxies:[proxy('Front',frontProxy.port)]}};
  source.nodes=reconcile(source,source.doc).nodes;
  const front=source.nodes[0],back={key:'back',config:proxy('Back',backProxy.port)};
  const target={key:'pair',frontKey:front.key,backKey:back.key,sourceId:'chain',configVersion:'pair-v1'};
  const library={read:async()=>({pool:'existing-pool',revision:1,sources:{source}})};
  const ordinary=new StabilityStore(':memory:'),chain=new ChainStore(':memory:');
  t.after(()=>{ordinary.close();chain.close();});
  ordinary.start();chain.start();
  const catalog=await new UnifiedCatalog({root,library,store:ordinary}).init();
  const transport=new ChainTransport({root,data:{dns:{}},front:()=>front,back:()=>back});
  t.after(async()=>{await catalog.close();await transport.close();});

  const rounds=['mihomo','concord','mihomo'];
  await setProbeKernel(root,rounds[0]);
  let prior=[];
  for(const [index,kernel] of rounds.entries()){
    const live=await catalog.sync();
    await transport.ensure([target]);
    const cores=[catalog.cores.get(source.id).core,transport.core];
    assert.deepEqual(cores.map(c=>c.kernel),[kernel,kernel]);
    assert.equal(live.kernel,kernel);
    for(const old of prior)await assert.rejects(old.get('/version'));
    assert.equal(live.profile,'existing-pool');
    const node=live.nodes[0];
    assert.equal(node.key,front.key);
    assert.equal(node.configVersion,front.configVersion);
    const link={...target,name:alias(target),id:transport.live[alias(target)].id};
    await catalog.sync();
    await transport.ensure([target]);
    assert.equal(catalog.cores.get(source.id).core,cores[0]);
    assert.equal(transport.core,cores[1]);
    // A new preference must not disturb requests assigned to this round.
    if(rounds[index+1])await setProbeKernel(root,rounds[index+1]);
    for(const [db,member,get] of [[ordinary,node,catalog.getFor(node)],[chain,link,transport.core.get]]){
      const fronts=frontProxy.count,backs=backProxy.count;
      const roundId=kernel+'-'+index;
      const id=db.begin(member,live.profile,roundId);
      const result=await probe(get,member,{url});
      assert.equal(classify(result),'success',kernel+' '+member.name+' '+result.code);
      assert.ok(frontProxy.count>fronts);
      assert.equal(backProxy.count>backs,db===chain);
      db.complete(id,result);db.confirm(roundId);
    }
    prior=cores;
  }
  for(const [db,member] of [[ordinary,front],[chain,target]]){
    const rows=db.db.prepare('SELECT round_id FROM records JOIN record_versions USING(id) WHERE admitted=1 AND node_key=? AND config_version=? ORDER BY detected_at').all(member.key,member.configVersion);
    assert.deepEqual(rows.map(r=>r.round_id),rounds.map((kernel,index)=>kernel+'-'+index));
  }
  assert.deepEqual(catalog.state().versions,[]);
  await catalog.close();await transport.close();
  for(const old of prior)await assert.rejects(old.get('/version'));
  const reset=await setProbeKernel(root,'default');
  assert.equal(reset.override,null);
  assert.equal(reset.kernel,PROBE_KERNEL);
});
