import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {verifiedCore,verifyKernel,CONCORD_BINARY,KERNEL_BINARY,kernelBinary} from '../kernel-policy.mjs';
import {checkWarnings,concordConfig,checkConcordInventory,concordResponse,prepareConcord} from '../concord.mjs';
import {startInstance} from '../geo-instance.mjs';
import {checkGroup,main} from '../kernel-compare.mjs';

test('Concord needs its own verified binary and version, never accepted as a client or a Mihomo replacement',async()=>{
  const v={version:'v0.1.0',meta:true};
  assert.equal(verifiedCore(v),false);
  assert.equal(verifiedCore(v,'concord'),true);
  assert.equal(verifiedCore({...v,meta:false},'concord'),false);
  assert.equal(verifiedCore({version:'v1.19.31',meta:true},'concord'),false);
  assert.throws(()=>kernelBinary('unknown'));
  await assert.rejects(startInstance({},{kernel:'concord',binary:KERNEL_BINARY}),/core_binary/);
  if(existsSync(CONCORD_BINARY))assert.ok(await verifyKernel(CONCORD_BINARY,'concord'));
});

test('warnings, skipped nodes and missing upstream fail closed without forwarding the original text',()=>{
  checkWarnings('{"warnings":[{"level":"info"}]}');
  assert.throws(()=>checkWarnings('{"warnings":[{"level":"warning","message":"private"}]}'),/^Error: CONCORD_CONFIG_WARNING$/);
  assert.throws(()=>checkWarnings('{}'));
  const config={proxies:[{name:'p','dialer-proxy':'f'}]};
  assert.throws(()=>checkConcordInventory(config,{proxies:{}}),/INVENTORY/);
  assert.throws(()=>checkConcordInventory(config,{proxies:{p:{id:'1',name:'p'}}}),/INVENTORY/);
  const c=concordConfig({'global-client-fingerprint':'chrome',proxies:[{tls:true},{tls:true,'client-fingerprint':'firefox'}]});
  assert.deepEqual(c.proxies.map(p=>p['client-fingerprint']),['chrome','firefox']);
});

test('Concord empty IDs are scoped to instance and topology and identical across all inventory endpoints',()=>{
  const proxy={name:'n',type:'Http',id:''};
  const id=concordResponse('/proxies/n',{...proxy},'a').id;
  assert.ok(id);
  assert.equal(concordResponse('/proxies',{proxies:{n:{...proxy}}},'a').proxies.n.id,id);
  assert.equal(concordResponse('/providers/proxies',{providers:{p:{proxies:[{...proxy}]}}},'a').providers.p.proxies[0].id,id);
  assert.notEqual(concordResponse('/proxies/n',{...proxy},'b').id,id);
  assert.notEqual(concordResponse('/proxies/n',{...proxy,type:'Socks5'},'a').id,id);
});

test('Concord startup file disappears after release and after a failed preflight',{skip:!existsSync(CONCORD_BINARY)},async t=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'nm-profile-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const release=await prepareConcord(CONCORD_BINARY,home,{rules:['MATCH,REJECT']},process.env);
  await release();
  assert.deepEqual(await readdir(home),[]);
  await assert.rejects(prepareConcord(CONCORD_BINARY,home,{proxies:[{type:'invalid-x',name:'missing'}]},process.env));
  assert.deepEqual(await readdir(home),[]);
});

test('inventory check rejects the old sampling commands before opening the vault',async()=>{
  for(const args of [[],['--once'],['--hours','72'],['--check','--once']]){
    await assert.rejects(main(args),/USE_CHECK_ONLY/);
  }
});

test('inventory check uses one core at a time, makes no delay requests and closes even on mismatch',async()=>{
  const group={kind:'ordinary',config:{proxies:[{name:'private'}]}};
  const calls=[];
  let missing=false;
  const start=async(_,{kernel})=>{
    calls.push('start '+kernel);
    return {version:'fixture',get:async route=>{
      assert.equal(route,'/proxies');
      return {proxies:missing?{}:{private:{id:kernel}}};
    },close:async()=>calls.push('close '+kernel)};
  };
  const measure=async cores=>{assert.equal(cores.length,1);return [{privateMiB:5}];};
  const result=await checkGroup(group,{}, {start,measure});
  assert.deepEqual(calls,['start mihomo','close mihomo','start concord','close concord']);
  assert.equal(result.concord.count,1);
  assert.equal(result.mihomo.privateMiB,5);
  assert.ok(!JSON.stringify(result).includes('"private"'));
  missing=true;
  await assert.rejects(checkGroup(group,{},{start,measure}),/INVENTORY_MISMATCH/);
  assert.equal(calls.at(-1),'close mihomo');
});
