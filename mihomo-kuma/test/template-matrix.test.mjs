import test from 'node:test';
import assert from 'node:assert/strict';
import {ExportManager} from '../export-manager.mjs';
import {clients,clientFor} from '../export-clients.mjs';
import {fixture,now} from './export-fixture.mjs';
import {monitored} from './chain-client-fixture.mjs';
import {presets} from '../export-scenes.mjs';
import {verifyFormat} from '../export-plan.mjs';
import {yaml} from '../subscription-model.mjs';
import {conversionCopy} from '../template-library.mjs';
import {spawnSync} from 'node:child_process';
import {validateExport} from '../export-validation.mjs';

// Opt in explicitly on the prepared Windows lab. A missing binary must fail
// this run instead of being counted as a verified output.
async function checkCore(c,config,body){
 if(['concord','mihomo'].includes(c.validator)){
  return validateExport(config,import.meta.dirname,{target:c.validator,raw:Buffer.from(body),assetRoots:[]});
 }
 const xray=c.validator==='xray';
 if(!xray&&c.validator!=='sing-box')return;
 const binary=xray?process.env.NM_XRAY:process.env.NM_SING_BOX;
 const args=xray?['run','-test','-c','stdin:']:['check','-c','stdin'];
 assert.equal(spawnSync(binary,args,{windowsHide:true,input:body,timeout:15000}).status,0,c.validator);
}

async function instance(target,ordinary){
 const {data}=fixture(),evidence=monitored(data);
 evidence.ordinary=data.sources.s.nodes.map((n,i)=>({key:n.key,active:true,configVersion:'v1',effectiveRegion:i<2?'JP':'US',
  samples:150,rankingEligible:true,riskScore:i,failureRate:0,p95:20}));
 let state={};
 const vault={read:async()=>structuredClone(state),write:async next=>{state=structuredClone(next);}};
 const start=()=>new ExportManager('.',{target,ordinary,vault,profileId:'matrix',library:()=>data,
  evidence:()=>evidence,clock:()=>now,publish:async()=>{},validate:async()=>{}}).init();
 return {m:await start(),start,data,evidence};
}
// Read emitted native rule order, not the pre-render summary.
function routes(body,format){
 if(format==='clash')return yaml.parse(body).rules;
 if(format==='sing-box'){
  const {route}=JSON.parse(body);
  return route.rules.filter(r=>!r.network).map(r=>[r.domain_suffix?.[0]??r.domain?.[0],r.outbound??'REJECT'].join(',')).concat('MATCH,'+route.final);
 }
 if(format==='xray')return JSON.parse(body).routing.rules.slice(1).map(r=>
  [r.domain?.[0]?.split(':')[1]??r.ip?.[0]??'MATCH',r.outboundTag==='deny'?'REJECT':r.outboundTag].join(','));
 return body.split(format==='qx-conf'?'[filter_local]\n':'[Rule]\n')[1].trim().replaceAll(', ',',').split('\n');
}
function match(list,host){
 for(const line of list){
  const fields=line.split(','),target=fields.pop();
  const suffix=fields.at(-1);
  if(/^(MATCH|FINAL|final)$/.test(suffix)||host===suffix||host.endsWith('.'+suffix))return target;
 }
}
for(const [target,base] of Object.entries(clients))for(const ordinary of [true,false]){
 if(!ordinary&&!base.chain||target==='generic')continue;
 test(target+(ordinary?' ordinary':' chain')+' native templates, ordering, publish, restore and rollback',async()=>{
  const {m,start}=await instance(target,ordinary);
  const s=m.current(),c=clientFor(target,ordinary,s.format);
  assert.equal(s.scene,'smart');
  assert.equal(s.exitMode,!ordinary&&c.single?'fixed':'pool');
  if(!ordinary&&c.single){
   assert.ok((await m.prepare()).public.errors.length);
   await m.draft({settings:{fixedBack:'b1'}});
  }
  const documents=new Set();
  let previous;
  for(const scene of Object.keys(presets)){
   const custom=scene==='custom';
   await m.draft({settings:{scene,customRules:custom?['DOMAIN-SUFFIX,google.com','IP-CIDR,192.0.2.0/24']:[],
    business:custom?{custom:'REJECT',google:'proxy'}:{}}});
   const {public:p,config}=await m.prepare();
   assert.deepEqual(p.errors,[],scene);
   if(!ordinary)assert.equal(p.counts.backs,c.single?1:3);
   if(c.experimental||c.experimentalTemplates||previous)await assert.rejects(m.generate(p.token),/CONFIRM_REQUIRED/);
   const body=await m.generate(p.token,p.token);
   if(!['mihomo','concord'].includes(c.validator))verifyFormat(config,body,c);
   if(process.env.NM_TEMPLATE_KERNELS==='1')await checkCore(c,config,body);
   const list=routes(body,s.format);
   const final=match(list,'unlisted.invalid');
   assert.ok(final);
   assert.match(list.at(-1),/^(MATCH|FINAL|final),/);
   assert.equal(match(list,'ad.doubleclick.net').toUpperCase()==='REJECT',['smart','light'].includes(scene));
   if(custom)assert.equal(match(list,'gemini.google.com').toUpperCase(),'REJECT');
   if(!c.single){
    if(['smart','ai'].includes(scene))assert.match(match(list,'gemini.google.com'),/AI/);
    if(['smart','streaming'].includes(scene))assert.match(match(list,'netflix.com'),/Netflix/);
   }
   if(!ordinary)assert.doesNotMatch(body,/\bDIRECT\b|freedom|"type": "direct"/);
   documents.add(body);
   if(previous&&scene==='custom'){
    const after=await start();
    assert.equal(after.publishedLast.output,body);
    await after.rollback();
    assert.equal(after.publishedLast.output,previous);
   }
   previous=body;
  }
  assert.equal(documents.size,Object.keys(presets).length);
 });
}
for(const target of ['stash','surge'])test(target+' keeps previously confirmed ordinary recipes on their original schedule',async()=>{
 const {m,start}=await instance(target,true);
 await m.draft({settings:{scene:'daily'}});
 const p=await m.prepare();
 assert.deepEqual(p.public.risks,[]);
 const bytes=await m.generate(p.public.token);
 await m.configureAutomation({enabled:true,intervalMinutes:30});
 const restored=await start();
 await restored.run();
 assert.equal(restored.publishedLast.output,bytes);
 assert.equal(restored.automation().enabled,true);
 assert.equal(restored.current().scene,'daily');
 await restored.draft({settings:{scene:'smart'}});
 const next=await restored.prepare();
 assert.ok(next.public.risks.some(r=>r.includes('实验性完整配置')));
 await assert.rejects(restored.generate(next.public.token),/CONFIRM_REQUIRED/);
 assert.equal(restored.publishedLast.output,bytes);
});
test('changing scenes never releases a fixed back or tolerates missing business exits',async()=>{
 const {m,evidence}=await instance('shadowrocket',false);
 await m.draft({settings:{exitMode:'fixed',fixedBack:'b2'}});
 await m.draft({settings:{scene:'streaming'}});
 const {public:p}=await m.prepare();
 assert.deepEqual(p.errors,[]);
 assert.ok(p.selected.every(n=>n.backKey==='b2'));
 const first=await m.generate(p.token,p.token);
 evidence.chain.ranking.targets=evidence.chain.ranking.targets.filter(n=>n.backKey!=='b2');
 await assert.rejects(m.run(),/BLOCKED/);
 assert.equal(m.publishedLast.output,first);
 await m.draft({settings:{exitMode:'pool',business:{netflix:'exit:b2'}}});
 assert.ok((await m.prepare()).public.errors.length);
});
test('native conversion expands cached rule providers in place or rejects non-equivalent entries',()=>{
 const src={id:'demo',hash:'fixture',name:'demo',doc:{'proxy-groups':[],rules:['DOMAIN,test.invalid,REJECT',
  'RULE-SET,domain,REJECT','RULE-SET,network,REJECT,no-resolve','MATCH,GLOBAL'],'rule-providers':{
   domain:{type:'inline',behavior:'domain',payload:['+.ads.invalid','exact.invalid']},
   network:{type:'inline',behavior:'ipcidr',payload:['192.0.2.0/24','::1/128']}}}};
 const copy=()=>conversionCopy(src,'shadowrocket',clientFor('shadowrocket',false));
 assert.deepEqual(copy().doc.rules,['DOMAIN,test.invalid,REJECT','DOMAIN-SUFFIX,ads.invalid,REJECT','DOMAIN,exact.invalid,REJECT',
  'IP-CIDR,192.0.2.0/24,REJECT,no-resolve','IP-CIDR6,::1/128,REJECT,no-resolve','MATCH,GLOBAL']);
 assert.deepEqual(copy().issues,[]);
 src.doc['rule-providers'].domain.payload.push('*.unsupported.invalid');
 assert.match(copy().issues.join(' '),/通配符/);
 assert.ok(src.doc.rules[1].startsWith('RULE-SET'));
});
