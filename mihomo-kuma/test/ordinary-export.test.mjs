import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fixture,now} from './export-fixture.mjs';
import {ExportManager} from '../export-manager.mjs';
import {readSpeeds} from '../ordinary-export.mjs';
import {yaml} from '../subscription-model.mjs';

async function setup(target='mihomo'){
 const {data}=fixture();delete data.sources.b;
 const ordinary=data.sources.s.nodes.map((n,i)=>({key:n.key,configVersion:'v1',active:true,
  rankingEligible:true,samples:100,riskScore:[2,1,4,3][i],p95:[10,40,50,30][i],mbps:[25,100,200,null][i],
  effectiveRegion:i<2?'US':'JP'}));
 let at=now;
 const options={ordinary:true,target,clock:()=>at,library:()=>data,evidence:()=>({ordinary,healthy:true}),
  vault:{value:{},async read(){return structuredClone(this.value);},async write(v){this.value=structuredClone(v);}},
  publish:async()=>{},validate:async()=>{}};
 const manager=await new ExportManager('.',options).init();
 const preview=async settings=>{
  if(settings)await manager.draft({settings});
  return manager.prepare();
 };
 return {data,ordinary,manager,preview,options,advance:()=>at+=61000};
}
test('ordinary export lists every selected node directly, then DIRECT, without duplicate definitions or back sources',async()=>{
 for(const target of ['mihomo','concord']){
  const {data,manager,preview}=await setup(target);
  data.sources.s.nodes[2].name=data.sources.s.nodes[0].name;
  const p=await preview({scene:'legacy'});
  assert.deepEqual(p.public.errors,[]);
  assert.deepEqual(p.public.selected.map(n=>n.id),['f4','f3','f2','f1']);
  assert.ok(!JSON.stringify(p.public).includes('fixture-private'));
  const doc=yaml.parse(await manager.generate(p.public.token));
  const [master,global,...regions]=doc['proxy-groups'],names=doc.proxies.map(n=>n.name);
  assert.equal(master.name,'节点选择');
  assert.deepEqual(master.proxies,[global.name,...regions.map(n=>n.name),...names,'DIRECT']);
  assert.equal(new Set(names).size,4);
  assert.ok(doc.proxies.every(n=>!n['dialer-proxy']));
  assert.deepEqual(global.proxies,[names[2],names[3],names[0],names[1]]);
  assert.deepEqual(regions.flatMap(n=>n.proxies),names);
  assert.equal(global.type,target==='concord'?'smart':'fallback');
  const simple=(await preview({globalGroup:false,regionGroups:false})).config;
  assert.equal(simple['proxy-groups'].length,1);
  assert.deepEqual(simple['proxy-groups'][0].proxies,[...simple.proxies.map(n=>n.name),'DIRECT']);
 }
});
test('region and global ranking, manual picks, pins, exclusions, proof freshness and quotas',async()=>{
 const {preview,ordinary,manager}=await setup();
 const ids=async input=>(await preview(input)).selection.selected.map(n=>n.id);
 assert.deepEqual(await ids({regionLimit:1,regionRules:{US:{by:'latency'}},by:'speed'}),['f3','f1']);
 assert.deepEqual(await ids({regionRules:{JP:{enabled:false}}}),['f2']);
 assert.deepEqual(await ids({selectionMode:'global',totalLimit:1}),['f3']);
 assert.deepEqual(await ids({excludeFronts:['f3']}),['f2']);
 assert.deepEqual(await ids({pinFronts:['f1']}),['f1']);
 assert.ok((await preview({pinFronts:['f1','f2']})).public.errors.length);
 ordinary[1].configVersion='old';ordinary[0].active=false;
 assert.deepEqual(await ids({pinFronts:[]}),['f4']);
 assert.deepEqual(await ids({selectionMode:'manual',manualNodes:['f1']}),['f1']);
 assert.ok((await preview({manualNodes:['missing']})).public.errors.length);
 await assert.rejects(manager.draft({settings:{regionRules:{US:{limit:0}}}}),/INVALID/);
 await assert.rejects(manager.draft({settings:{by:'bogus'}}),/INVALID/);
});
test('ordinary verified membership, automation, rollback and drafts stay local to this publication',async()=>{
 const {manager,ordinary,data,preview,advance,options}=await setup();
 const p=await preview({regionLimit:1});
 ordinary[1].active=false;
 await assert.rejects(manager.generate(p.public.token),/PREVIEW_CHANGED/);
 ordinary[1].active=true;
 const first=await manager.generate((await preview()).public.token);
 await manager.draft({settings:{selectionMode:'manual',manualNodes:['f4']}});
 data.sources.b={enabled:true,kind:'back',error:'DOWNLOAD_FAILED'};
 ordinary[0].riskScore=0;
 await manager.run();assert.equal(manager.schedule.result,'confirming');
 advance();await manager.run();assert.equal(manager.schedule.result,'published');
 assert.notEqual(manager.publishedLast.output,first);
 assert.deepEqual(manager.current().manualNodes,['f4']);
 ordinary.forEach(n=>n.active=false);
 const last=manager.publishedLast;
 await assert.rejects(manager.run(),/PREVIEW_BLOCKED/);
 assert.equal(manager.publishedLast,last);
 const reloaded=await new ExportManager('.',options).init();
 await reloaded.rollback();assert.equal(reloaded.publishedLast.output,first);
 assert.deepEqual(reloaded.current().manualNodes,['f4']);
});
test('speed ranking only reads latest successful same-version measurements in window',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ordinary-quality-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const file=path.join(root,'quality.sqlite'),db=new DatabaseSync(file);
 db.exec('CREATE TABLE samples(target TEXT,version TEXT,at INTEGER,mbps REAL)');
 for(const row of [['ordinary:f1','v1',now-1,30],['ordinary:f1','v1',now,null],['ordinary:f1','v2',now,80],
  ['chain:f1','v1',now,60],['ordinary:f2','v1',now-86400000,80]])db.prepare('INSERT INTO samples VALUES(?,?,?,?)').run(...row);
 db.close();
 const rows=['f1','f2'].map(key=>({key,configVersion:'v1',active:true}));
 readSpeeds(file,rows,'6h',now,[]);
 assert.deepEqual(rows.map(n=>n.mbps),[30,undefined]);
});

test('template references to the main selector survive replacement, even when node names collide',async()=>{
 const {manager,data,preview}=await setup();
 data.sources.s.nodes[0].name='节点选择';
 await manager.capture('template','示例',{rules:['MATCH,节点选择'],'proxy-groups':[
  {name:'节点选择',type:'select',proxies:['DIRECT']},{name:'业务',type:'select',proxies:['节点选择']}
 ]});
 const p=await preview({templateId:'template'});
 assert.deepEqual(p.public.errors,[]);
 assert.deepEqual(p.config.rules,['MATCH,节点选择']);
 const groups=p.config['proxy-groups'];
 assert.equal(groups.filter(g=>g.name==='节点选择').length,1);
 assert.deepEqual(groups.find(g=>g.name==='业务').proxies,['节点选择']);
 assert.ok(p.config.proxies.every(n=>n.name!=='节点选择'&&groups[0].proxies.includes(n.name)));
});
