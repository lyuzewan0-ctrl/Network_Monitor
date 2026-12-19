import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {verifiedCore,verifyKernel,CONCORD_BINARY,KERNEL_BINARY,kernelBinary} from '../kernel-policy.mjs';
import {checkWarnings,concordConfig,checkConcordInventory,concordResponse,prepareConcord} from '../concord.mjs';
import {startInstance} from '../geo-instance.mjs';
import {pickGroups,compareGroup,summarize} from '../kernel-compare.mjs';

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

test('paired sampling rotates eligible groups, excludes collection errors, records only aggregate evidence and closes both cores',async()=>{
  const groups=[{kind:'ordinary',names:['one','two'],config:{proxies:[{name:'one'}]}},{kind:'chain',names:[]}];
  assert.deepEqual(pickGroups(groups,1).map(g=>g.name),['two']);
  const group=pickGroups(groups,0)[0];
  let closed=0;
  const start=async(_,{kernel})=>({version:'fixture',get:async route=>route==='/proxies'?{proxies:{one:{id:kernel}}}:{name:'one',id:kernel},close:async()=>{closed++;}});
  const measure=async()=>[{privateMiB:8,cpuMs:25},{privateMiB:4,cpuMs:20}];
  const sample=async(_,n)=>n.id==='mihomo'?{phase:'evidence',code:'HTTP_204_VERIFIED',ping:120}:{phase:'delay',code:'API_HTTP_504'};
  const row=await compareGroup(group,{}, {start,measure,sample,confirm:async()=>{}});
  assert.equal(closed,2);
  assert.ok(!JSON.stringify(row).includes('one'));
  const bad={...row,concord:{outcome:'collection_error'}};
  const report=summarize([{rows:[row,bad]}]).ordinary;
  assert.equal(report.validPairs,1);assert.equal(report.disagreements,1);
  assert.equal(report.concord.collectionErrors,1);assert.equal(report.concord.meanPrivateMiB,4);
  await assert.rejects(compareGroup(group,{}, {start,measure,sample,confirm:async()=>{throw Error('route');}}),/route/);
  assert.equal(closed,4);
  await assert.rejects(compareGroup(group,{}, {start:async(c,o)=>{if(o.kernel==='concord')throw Error('missing');return start(c,o);}}),/missing/);
  assert.equal(closed,5);
});
