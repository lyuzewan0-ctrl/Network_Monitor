import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer,connect} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {startInstance} from '../geo-instance.mjs';
import {kernelBinary} from '../kernel-policy.mjs';
import {yaml} from '../subscription-model.mjs';
import {pathFixture} from './path-wire-fixture.mjs';
import {chainClient} from './chain-client-fixture.mjs';

const host='127.0.0.1',exec=promisify(execFile);
const external={singbox:process.env.NM_SING_BOX,v2rayn:process.env.NM_XRAY,v2rayng:process.env.NM_XRAY};
async function native(target,output,wire){
 const sing=target==='singbox',binary=external[target];
 const cwd=await mkdtemp(join(tmpdir(),'nm-native-'));
 let child;
 async function close(){
  if(child?.pid&&child.exitCode===null&&child.signalCode===null){
   const done=once(child,'exit');child.kill();await done;
  }
  await rm(cwd,{recursive:true,force:true,maxRetries:3});
 }
 try{
  const listener=createServer().listen(0,host);await once(listener,'listening');
  const {port}=listener.address(),config=JSON.parse(output);
  let select;
  try{
   if(sing){
    const api=createServer().listen(0,host);await once(api,'listening');
    const controller=host+':'+api.address().port,secret=randomUUID();
    await new Promise(r=>api.close(r));
    config.inbounds=[{type:'http',listen:host,listen_port:port}];
    config.experimental={clash_api:{external_controller:controller,secret}};
    select=async(group,name)=>{
     const response=await fetch('http://'+controller+'/proxies/'+encodeURIComponent(group),{
      method:'PUT',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
      body:JSON.stringify({name}),signal:AbortSignal.timeout(3000)
     });
     assert.ok(response.ok);
    };
   }else config.inbounds[0].port=port;
  }finally{await new Promise(r=>listener.close(r));}
  const opts={windowsHide:true,cwd,env:Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/proxy|^xray_|^sing_box/i.test(k))))};
  const version=await exec(binary,['version'],opts);
  assert.ok(version.stdout.includes(sing?'1.12.14':'26.11.9'));
  const check=spawn(binary,sing?['check','-c','stdin']:['run','-test','-c','stdin:'],{...opts,stdio:['pipe','ignore','ignore']});
  check.stdin.on('error',()=>{});check.stdin.end(output);
  assert.equal((await once(check,'exit'))[0],0,'original subscription check');
  child=spawn(binary,sing?['run','-c','stdin']:['run','-c','stdin:'],{...opts,stdio:['pipe','ignore','ignore']});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(config));
  for(let i=0;i<100;i++){
   if(child.exitCode!==null)assert.fail('core start failed');
   const ready=await new Promise(r=>{
    const socket=connect(port,host,()=>{socket.destroy();r(true);});
    socket.once('error',()=>r(false));
   });
   if(ready)return {close,select,request:async()=>{
    if(sing)return wire.request({port});
    const r=await exec('curl',['-q','--noproxy','','--socks5-hostname',host+':'+port,'-sS','-i','--max-time','4',wire.url.replace('/health','/traffic')],opts);
    return r.stdout.match(/x-test-route: (\S+)/i)?.[1]??'failed';
   }};
   await wait(40);
  }
  assert.fail('loopback not ready');
 }catch(e){await close();throw e;}
}
for(const target of ['openclash','clashmi','cmfa','singbox','v2rayn','v2rayng']){
 const embedded=!(target in external);
 test(target+' real core loads exported bytes, front outage, replacement and rollback',
  {skip:!existsSync(embedded?kernelBinary('mihomo'):external[target]??''),timeout:60000},async t=>{
   const wire=await pathFixture(t),[a,b]=wire.fronts;
   const {m,evidence}=await chainClient(target,wire,true);
   await m.draft({settings:{fixedBack:'b1',...embedded?{policy:{type:'fallback',interval:1,timeout:2000,url:wire.url}}:{}}});
   const p=(await m.prepare()).public;
   assert.deepEqual(p.errors,[]);
   const first=await m.generate(p.token,p.token);
   async function exercise(expected,fail){
    const raw=m.publishedLast.output;
    const previousChecks=wire.health.length;
    const core=embedded?await startInstance(yaml.parse(raw),{kernel:'mihomo'}):await native(target,raw,wire);
    const request=embedded?()=>wire.request(core):core.request;
    try{
     // Reaching the health handler precedes the core receiving its
     // response. Wait for every path's result before reading Fallback,
     // matching the policy test. Never retry the actual traffic request.
     if(embedded){
      const group=yaml.parse(raw)['proxy-groups'].find(g=>g.type==='fallback');
      const lookup=name=>core.get('/proxies/'+encodeURIComponent(name));
      let ready=false;
      for(let i=0;i<60;i++){
       const states=await Promise.all(group.proxies.map(lookup));
       if(states.every(item=>item.history.at(-1)?.delay>0)&&(await lookup(group.name)).now===group.proxies[0]){
        ready=true;break;
       }
       await wait(100);
      }
      assert.ok(ready,'new Fallback has no completed health result or selected the wrong path');
      assert.ok(wire.health.slice(previousChecks).includes(expected),'new profile did not probe the expected path');
      assert.deepEqual(wire.unexpected,[]);
     }
     assert.equal(await request(),expected);
     if(fail){
      if(target==='singbox'){
       const group=p.policies[0];
       await core.select(group.name,group.members[1].name);
       assert.equal(await request(),'f2/b1');
       await core.select(group.name,group.members[0].name);
       assert.equal(await request(),'f1/b1');
       t.diagnostic('selector switched f1/b1 → f2/b1 → f1/b1');
      }
      a.disabled=true;
      if(embedded){
       for(let i=0;i<90;i++){
        const status=await core.get('/proxies/'+encodeURIComponent(p.policies[0].name));
        if(a.blocked>0&&status.now===p.policies[0].members[1].name)break;
        await wait(100);
       }
       assert.ok(a.blocked>0);
       assert.equal((await core.get('/proxies/'+encodeURIComponent(p.policies[0].name))).now,p.policies[0].members[1].name);
       assert.equal(await request(),'f2/b1');
      }
      b.disabled=true;
      const attempts=a.blocked+b.blocked;
      const status=await request().catch(()=>null);
      assert.ok(!status||/^HTTP [45]|^failed$/.test(status));
      assert.ok(a.blocked+b.blocked>attempts);
      assert.deepEqual(wire.unexpected,[]);
     }
    }finally{await core.close();}
   }
   await exercise('f1/b1',true);
   b.disabled=false;
   evidence.chain.ranking.targets[0].rankingEligible=false;
   await m.run();
   assert.notEqual(m.publishedLast.output,first);
   await exercise('f2/b1',false);
   a.disabled=false;
   await m.rollback();
   assert.equal(m.publishedLast.output,first);
   await exercise('f1/b1',false);
   assert.deepEqual(wire.unexpected,[]);
   t.diagnostic('f1/b1 → '+(embedded?'fallback f2/b1 → ':'')+'blocked → update f2/b1 → rollback f1/b1, bypass=0');
  });
}
for(const target of ['mihomo','concord','singbox','v2rayn']){
 const yamlCore=target==='mihomo'||target==='concord';
 test(target+' live rule order: CIDR deny before catch-all, then explicit proxy before reject',
  {skip:!existsSync(yamlCore?kernelBinary(target):external[target]??''),timeout:60000},async t=>{
   const wire=await pathFixture(t);
   const {m}=await chainClient(target,wire,true);
   for(const reject of [true,false]){
    const business=reject?{custom:'REJECT',final:'proxy'}:{custom:'proxy',final:'REJECT'};
    await m.draft({settings:{guided:true,scene:'custom',exitMode:'fixed',fixedBack:'b1',business,
     customRules:['IP-CIDR,127.0.0.1/32'],policy:{type:'select'}}});
    const p=(await m.prepare()).public;
    assert.deepEqual(p.errors,[]);
    const body=await m.generate(p.token,p.token);
    const core=yamlCore?await startInstance(yaml.parse(body),{kernel:target}):await native(target,body,wire);
    try{
     const result=await (yamlCore?wire.request(core):core.request()).catch(()=>null);
     if(reject)assert.ok(!result||/^HTTP [45]|^failed$/.test(result));
     else assert.equal(result,'f1/b1');
     assert.deepEqual(wire.unexpected,[]);
    }finally{await core.close();}
   }
  });
}
