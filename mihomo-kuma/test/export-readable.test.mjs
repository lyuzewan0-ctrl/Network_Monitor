import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {digest} from '../core.mjs';
import {settings,selectExport} from '../export-selection.mjs';
import {buildExport} from '../export-template.mjs';
import {ExportManager} from '../export-manager.mjs';
import {formatExport} from '../export-format.mjs';
import {yaml} from '../subscription-model.mjs';
import {validateMihomo} from '../../shared/validate-mihomo.mjs';
import {KERNEL_BINARY} from '../kernel-policy.mjs';
import {fixture,template,now} from './export-fixture.mjs';
const memory=()=>({value:{},async read(){return structuredClone(this.value);},async write(v){this.value=structuredClone(v);}});
function checkReferences(config){
 const proxies=new Set(config.proxies.map(n=>n.name)),groups=new Set(config['proxy-groups'].map(g=>g.name)),allowed=new Set([...proxies,...groups,'DIRECT','REJECT']);
 assert.equal(proxies.size,config.proxies.length);assert.equal(new Set([...proxies,...groups]).size,proxies.size+groups.size);
 for(const g of config['proxy-groups']){assert.ok(g.proxies.length);for(const p of g.proxies)assert.ok(allowed.has(p),p);}
 for(const n of config.proxies)if(n['dialer-proxy'])assert.ok(allowed.has(n['dialer-proxy']));
}
test('default names preserve Unicode originals and exact concrete dialers; business groups never directly select fronts',()=>{
 const {data,evidence}=fixture();data.sources.s.nodes[0].name='🇭🇰 香港 A';data.sources.b.nodes[0].name='🇺🇸 美国 B';
 const selection=selectExport(data,evidence,{scope:'pool'},now),b=buildExport(data,selection,template());assert.deepEqual(b.errors,[]);
 assert.deepEqual(b.config.proxies.map(n=>n.name),['前置｜🇭🇰 香港 A','🇭🇰 香港 A → 🇺🇸 美国 B']);
 assert.equal(b.config.proxies[1]['dialer-proxy'],'前置｜🇭🇰 香港 A');
 assert.ok(b.config['proxy-groups'].every(g=>!g.proxies.includes(b.config.proxies[0].name)));checkReferences(b.config);
 assert.ok(!b.config.proxies.some(n=>/^NM-[FL]-/.test(n.name)));
});
test('duplicate names use sources then short numbers, with stable aliases across reorder and reserved/template collisions',()=>{
 const {data,evidence}=fixture();for(const n of data.sources.s.nodes)n.name='相同名称';data.sources.b.nodes[0].name='相同名称';
 data.sources.other={id:'other',name:'第二来源',kind:'front',enabled:true,nodes:[{...structuredClone(data.sources.s.nodes[0]),key:'other',sourceId:'other'}]};
 const selection=selectExport(data,evidence,{},now),t=template();t.doc['proxy-groups'].push({name:'前置｜相同名称',type:'select',proxies:['DIRECT']});
 const a=buildExport(data,selection,t),b=buildExport(data,{...selection,selected:[...selection.selected].reverse()},t);
 assert.deepEqual(a.errors,[]);assert.deepEqual(a.pathNames,b.pathNames);assert.ok(a.config.proxies.some(n=>n.name.includes('【第二来源】')));assert.ok(a.config.proxies.some(n=>n.name.includes('（2）')));checkReferences(a.config);
 data.sources.s.nodes[0].name='DIRECT';const free=buildExport(data,selectExport(data,evidence,{routingMode:'free'},now),null);checkReferences(free.config);assert.ok(free.config.proxies.every(n=>n.name!=='DIRECT'));
});
test('free mode defines separate front/exit groups, original names, exact cartesian count and no direct-front business references',()=>{
 const {data,evidence}=fixture(),s=selectExport(data,evidence,{routingMode:'free'},now),b=buildExport(data,s,template());
 assert.deepEqual(b.errors,[]);assert.equal(b.possiblePairs,12);assert.equal(b.config.proxies.length,7);
 const front=b.config['proxy-groups'].find(g=>g.name==='前置选择'),exit=b.config['proxy-groups'].find(g=>g.name==='出口选择');
 assert.deepEqual(front.proxies,['前置 f1','前置 f2','前置 f3','前置 f4']);assert.deepEqual(exit.proxies,['后置 b1','后置 b2','后置 b3']);
 for(const n of b.config.proxies.filter(n=>n['dialer-proxy']))assert.equal(n['dialer-proxy'],front.name);
 assert.ok(b.config['proxy-groups'].filter(g=>g!==front).every(g=>g.proxies.every(n=>!front.proxies.includes(n))));checkReferences(b.config);
});
test('free mode cannot silently recreate excluded, out-of-quota, fixed sparse, or filtered paths',()=>{
 const {data,evidence}=fixture();
 for(const overrides of [{frontLimit:2,backLimit:2,pairLimit:3},{excludePairs:['f2::b2']},{mode:'fixed',fixedPairs:['f1::b1','f2::b2']}]){
  const b=buildExport(data,selectExport(data,evidence,{routingMode:'free',...overrides},now),null);assert.ok(b.errors.some(e=>e.includes('交叉组合')));
 }
 const s=selectExport(data,evidence,{routingMode:'free',verifiedOnly:true},now),b=buildExport(data,s,null);assert.equal(b.possiblePairs,1);assert.equal(b.config.proxies.length,2);assert.deepEqual(b.errors,[]);
});
test('free exit regions require valid agreement through every selected front, otherwise fallback',()=>{
 const {data,evidence}=fixture(),opts={routingMode:'free',scope:'manual',pinPairs:['f1::b1','f2::b1']};
 const build=()=>buildExport(data,selectExport(data,evidence,opts,now),template());
 let b=build();assert.deepEqual(b.config['proxy-groups'].find(g=>g.name==='美国').proxies,['出口选择']);
 const key=digest(['chain-link-v1','s','f2','b','b1']),version=digest(['v1','v1']);evidence.chain.exits.push({key,version,verified:true,ip:'192.0.2.2',at:now-1000,regionLookup:{nodeKey:key,configVersion:version,ip:'192.0.2.2',region:'US',queriedAt:now-1000}});
 b=build();assert.deepEqual(b.config['proxy-groups'].find(g=>g.name==='美国').proxies,['后置 b1']);
 evidence.chain.exits[1].regionLookup.region='DE';b=build();assert.deepEqual(b.config['proxy-groups'].find(g=>g.name==='美国').proxies,['出口选择']);
});
test('routing mode defaults/migration, draft restart, restore, reset and successful output persist separately',async t=>{
 assert.equal(settings({}).routingMode,'fixed-paths');assert.throws(()=>settings({routingMode:'invalid'}),/INVALID/);
 const {data,evidence}=fixture(),root=await fs.mkdtemp(path.join(os.tmpdir(),'export-readable-'));t.after(()=>fs.rm(root,{force:true,recursive:true}));const vault=memory(),opts={vault,library:()=>data,evidence:()=>evidence,clock:()=>now,validate:async()=>{}};
 let m=await new ExportManager(root,opts).init();await m.draft({settings:{routingMode:'free'}});m=await new ExportManager(root,opts).init();assert.equal(m.current().routingMode,'free');
 const p=await m.prepare();assert.equal(p.public.counts.nodeDefinitions,7);assert.equal(p.public.possiblePairs,12);assert.ok(!JSON.stringify(p.public).includes('fixture-private'));
 const output=await m.generate(p.public.token);assert.ok(output.startsWith('# Network Monitor'));assert.deepEqual(yaml.parse(output),p.config);
 await m.draft({settings:{routingMode:'fixed-paths'}});m=await new ExportManager(root,opts).init();assert.equal(m.current().routingMode,'fixed-paths');assert.equal(await fs.readFile(path.join(root,'runtime/generated/selected/chain.yaml'),'utf8'),output);
 await m.draft({action:'restore'});assert.equal(m.current().routingMode,'free');await m.draft({action:'reset'});assert.equal(m.current().routingMode,'per-back');assert.equal(m.current().independent,true);assert.equal(m.state.last.output,output);
});
test('UTF-8 commented exports in both modes roundtrip and pass pinned kernel, including group-name collisions and special original names',async t=>{
 const {data,evidence}=fixture(),root=await fs.mkdtemp(path.join(os.tmpdir(),'export-readable-core-'));t.after(()=>fs.rm(root,{force:true,recursive:true}));data.sources.s.nodes[0].name='🇭🇰 香港, A #1';data.sources.b.nodes[0].name='美国 B: test';
 const tplt=template();for(const name of ['前置选择','出口选择','链式出口'])tplt.doc['proxy-groups'].push({name,type:'select',proxies:['原始节点']});
 for(const routingMode of ['fixed-paths','free']){
  const s=selectExport(data,evidence,{routingMode},now),b=buildExport(data,s,tplt);assert.deepEqual(b.errors,[]);checkReferences(b.config);
  const raw=formatExport(b.config,s.settings,s.counts);assert.deepEqual(yaml.parse(raw),b.config);assert.ok(raw.includes('🇭🇰 香港, A #1'));await validateMihomo(Buffer.from(raw),KERNEL_BINARY,root);
 }
});
