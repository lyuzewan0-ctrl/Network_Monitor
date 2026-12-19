import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {adaptExport,validateExport} from '../export-validation.mjs';
import {kernelBinary} from '../kernel-policy.mjs';
import {checkWarnings} from '../concord.mjs';
import {buildExport} from '../export-template.mjs';
import {selectExport} from '../export-selection.mjs';
import {formatExport} from '../export-format.mjs';
import {exportConfig,resolveDocument,yaml} from '../subscription-model.mjs';
import {fixture,now,template} from './export-fixture.mjs';

const root=os.tmpdir();
function synthetic(target='mihomo',routingMode='fixed-paths',full=false){
 const {data,evidence}=fixture();
 const selected=selectExport(data,evidence,{scope:'pool',routingMode,target},now);
 const {config,errors}=buildExport(data,selected,full?template():null);
 assert.deepEqual(errors,[]);
 return {config,raw:Buffer.from(formatExport(config,selected.settings,selected.counts))};
}

test('adaptation preserves individual TLS settings without changing source nodes or exposing credentials',()=>{
 const input={'global-client-fingerprint':'chrome',proxies:[
  {tls:true,password:'private-example'},{type:'trojan'},{tls:true,'client-fingerprint':'firefox'},{type:'http'}
 ]};
 const original=structuredClone(input);
 for(const target of ['mihomo','concord']){
  const {config,notes}=adaptExport(input,target);
  assert.equal(config['global-client-fingerprint'],undefined);
  assert.deepEqual(config.proxies.map(p=>p['client-fingerprint']),['chrome','chrome','firefox',undefined]);
  assert.ok(notes.length&&!JSON.stringify(notes).includes('private-example'));
  assert.deepEqual(adaptExport(config,target),{config,notes:[]});
 }
 assert.deepEqual(input,original);
 assert.throws(()=>adaptExport(input,'other'),/INVALID_TARGET/);
});

test('preflight rejects unreviewed content, duplicate YAML keys, malformed bytes and mismatched binaries',async()=>{
 const {config,raw}=synthetic();
 await assert.rejects(validateExport(config,root,{target:'other'}),/INVALID_TARGET/);
 for(const bytes of [Buffer.from(raw.toString().replace('fixture-private','changed')),Buffer.concat([raw,Buffer.from('mode: rule\n')]),Buffer.from([255])]){
  await assert.rejects(validateExport(config,root,{raw:bytes}),/^Error: EXPORT_CONTENT_MISMATCH$/);
 }
 for(const [target,other] of [['mihomo','concord'],['concord','mihomo']]){
  await assert.rejects(validateExport(config,root,{target,binary:kernelBinary(other)}),/CORE_BINARY_INVALID/);
 }
});

test('a dialer must resolve to a real front or a front-only selector, without a cycle or direct bypass',async()=>{
 for(const mutate of [
  (f,b)=>b['dialer-proxy']='missing',
  (f,b)=>b['dialer-proxy']='DIRECT',
  (f,b)=>b['dialer-proxy']=b.name,
  (f,b)=>f['dialer-proxy']=b.name,
  (f,b)=>f.name=b.name,
  (f,b,g)=>g['dialer-proxy']=f.name,
  (f,b,g)=>g.proxies=[],
  (f,b,g)=>g.proxies.push('DIRECT'),
  (f,b,g)=>g['include-all']=true,
  (f,b,g)=>g.type='smart'
 ]){
  const {config}=synthetic('mihomo','free');
  mutate(...config.proxies,config['proxy-groups'][0]);
  await assert.rejects(validateExport(config,root),/INVALID_TOPOLOGY/);
 }
});

test('critical Concord informational warnings and malformed diagnostics fail without disclosing raw output',()=>{
 for(const warning of [{key:'policy-priority'},{path:'proxy-groups.test.policy-priority'},{key:'dialer-proxy'}]){
  const report={warnings:[{...warning,level:'info',code:'not_applied',message:'private-example'}]};
  assert.throws(()=>checkWarnings(JSON.stringify(report)),/^Error: CONCORD_CONFIG_WARNING$/);
 }
 assert.throws(()=>checkWarnings('private-example'),/^Error: CONCORD_CONFIG_WARNING$/);
});

for(const target of ['mihomo','concord']){
 const skip=!existsSync(kernelBinary(target));
 test(target+' checks final UTF-8 YAML, full templates, free selection, isolated feeds and chained subscriptions',{skip},async()=>{
  for(const [mode,full] of [['fixed-paths',false],['free',false],['fixed-paths',true]]){
   const {config,raw}=synthetic(target,mode,full);
   await validateExport(config,root,{target,raw});
  }
  const {data}=fixture();
  const doc=await resolveDocument(Buffer.from(yaml.stringify({proxies:[data.sources.s.nodes[0].config]})));
  for(const source of [doc,exportConfig(data)]){
   const {config}=adaptExport(source,target);
   await validateExport(config,root,{target});
  }
 });
 test(target+' refuses unsupported proxies without propagating sensitive core output',{skip},async()=>{
  const {config}=synthetic(target);
  config.proxies[0].type='invalid-private-example';
  await assert.rejects(validateExport(config,root,{target}),/^Error: EXPORT_KERNEL_INCOMPATIBLE$/);
 });
}

test('real Concord returns success with invalid Smart weights but publication fails closed',
 {skip:!existsSync(kernelBinary('concord'))},async()=>{
  const {config}=synthetic('concord');
  const group=config['proxy-groups'][0];
  Object.assign(group,{type:'smart',interval:120,url:'http://127.0.0.1:1/204','policy-priority':'b1$:1.25'});
  await validateExport(config,root,{target:'concord'});
  group['policy-priority']='b1$:0';
  await assert.rejects(validateExport(config,root,{target:'concord'}),/^Error: EXPORT_KERNEL_INCOMPATIBLE$/);
 });

test('Mihomo preflight neither downloads GEO assets nor modifies corrupt originals, including implicit DNS dependencies',
 {skip:!existsSync(kernelBinary('mihomo'))},async t=>{
  const folder=await fs.mkdtemp(path.join(root,'geo-preflight-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  let requests=0;
  const server=http.createServer((req,res)=>{requests++;res.writeHead(404);res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/private-fixture';
  const asset=path.join(folder,'Country.mmdb');
  await fs.writeFile(asset,'not-an-mmdb');
  for(const extra of [
   {rules:['SRC-IP-ASN,1234,DIRECT','MATCH,REJECT']},
   {rules:['GEOIP,CN,DIRECT','MATCH,REJECT']},
   {dns:{enable:true,nameserver:['127.0.0.1'],fallback:['127.0.0.2']}}
  ]){
   const config={...synthetic().config,...extra,'geox-url':{geoip:url,geosite:url,mmdb:url,asn:url}};
   await assert.rejects(validateExport(config,root,{assetRoots:[folder]}),/^Error: EXPORT_GEO_DATA_MISSING$/);
   assert.equal(requests,0);
   assert.equal(await fs.readFile(asset,'utf8'),'not-an-mmdb');
  }
 });
