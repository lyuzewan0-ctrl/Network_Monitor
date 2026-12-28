import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../core.mjs';
import {fixture,now} from './export-fixture.mjs';
import {ExportManager} from '../export-manager.mjs';
import {selectExport,settings} from '../export-selection.mjs';
import {buildExport} from '../export-template.mjs';

function setup(){
 const {data,evidence}=fixture(),c=evidence.chain;
 const rows=[['f1','b1',4,12],['f2','b1',1,88],['f3','b2',1,19],['f4','b2',2,80]].map(([f,b,riskScore,p95])=>({
  key:digest(['chain-link-v1','s',f,'b',b]),configVersion:digest(['v1','v1']),frontKey:f,backKey:b,
  rankingEligible:true,riskScore,p95,samples:120
 }));
 c.batch.targets=rows;c.ranking.targets=rows;
 c.settings.preferences={enabled:true,groups:[{key:'b1',pinned:true},{key:'b2',pinned:false}]};
 const opts={guided:true,routingMode:'per-back',frontLimit:1,backLimit:1,pairLimit:1};
 const pick=input=>selectExport(data,evidence,{...opts,...input},now);
 return {data,evidence,pick,c,rows};
}
test('group quotas are independent of all three saved legacy caps and reject unmeasured pairs',()=>{
 const {pick,rows}=setup();
 assert.deepEqual(pick({}).counts,{fronts:4,backs:2,pairs:4,nodeDefinitions:8});
 const scoped=pick({perBackLimit:1,pathRules:{b1:{limit:1,by:'latency'}}});
 assert.deepEqual(scoped.selected.map(n=>n.id).sort(),['f1::b1','f3::b2']);
 assert.deepEqual(pick({groupScope:'custom',selectedBacks:['b2'],excludePairs:['f3::b2']}).selected.map(n=>n.id),['f4::b2']);
 assert.ok(pick({groupScope:'custom'}).errors.length);
 assert.equal(pick({perBackLimit:1,pathRules:{b1:{by:'latency'}}}).selected.length,2);
 assert.equal(pick({perBackLimit:2,pathRules:{b1:{by:'latency'}}}).selected.length,4);
 assert.ok(pick({pinPairs:['f3::b1']}).errors.length);
 rows[0].rankingEligible=false;
 assert.equal(pick({}).selected.length,3);
 assert.throws(()=>settings({groupScope:'x'}),/INVALID/);
});
test('free choices form a complete rectangle, never admitting excluded crosses; explicit mode only emits checked pairs',()=>{
 const {pick,data}=setup();
 const free={routingMode:'free',frontLimit:3,backLimit:2};
 const full=pick(free);
 assert.equal(full.selected.length,6);
 const trimmed=pick({...free,excludePairs:['f2::b2']});
 assert.ok(!trimmed.selected.some(n=>n.id==='f2::b2'));
 assert.equal(trimmed.counts.pairs,trimmed.counts.backs*trimmed.counts.fronts);
 assert.deepEqual(buildExport(data,trimmed).errors,[]);
 assert.ok(pick({...free,frontLimit:100,backLimit:11}).errors.length);
 const exact=pick({routingMode:'fixed-paths',fixedPairs:['f1::b1','f4::b2']});
 assert.deepEqual(exact.selected.map(n=>n.id).sort(),['f1::b1','f4::b2']);
 assert.ok(pick({routingMode:'fixed-paths'}).errors.length);
});
test('live exit scope is rechecked before issue and re-resolved in automation without writing pins or losing the last good output',async()=>{
 const {data,evidence,c,rows}=setup();
 const m=await new ExportManager('.',{library:()=>data,evidence:()=>evidence,clock:()=>now,
  vault:{read:async()=>({}),write:async()=>{}},validate:async()=>{},publish:async()=>{}}).init();
 assert.equal(m.current().guided,true);
 await m.draft({settings:{...m.current(),groupScope:'pinned',perBackLimit:1}});
 const first=(await m.prepare()).public;
 assert.equal(first.monitoredPaths.length,4);
 assert.equal(JSON.stringify(first).includes('fixture-private'),false);
 assert.deepEqual(first.selected.map(n=>n.id),['f2::b1']);
 const groups=c.settings.preferences.groups;
 groups[1].locked=['f3'];
 await assert.rejects(m.generate(first.token),/PREVIEW_CHANGED/);
 await m.generate((await m.prepare()).public.token);
 assert.deepEqual(m.state.last.settings.pinBacks,[]);
 groups[0].pinned=false;await m.run();
 assert.deepEqual(m.publishedLast.selected.map(n=>n.id),['f3::b2']);
 rows[2].rankingEligible=false;await m.run();
 assert.deepEqual(m.publishedLast.selected.map(n=>n.id),['f4::b2']);
 groups[1].locked=[];
 const before=m.publishedLast;
 await assert.rejects(m.run(),/PREVIEW_BLOCKED/);
 assert.equal(m.publishedLast,before);
});

test('manual publication validates and serves the reviewed group order and Smart weights across scoring rounds',async()=>{
 const {data,evidence,rows}=setup();
 let validated;
 const m=await new ExportManager('.',{target:'concord',profileId:'a'.repeat(24),
  library:()=>data,evidence:()=>evidence,clock:()=>now,
  vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{},
  validate:async config=>{validated=structuredClone(config);rows[2].riskScore=20;}
 }).init();
 const {editVersion}=await m.draft({settings:m.current()});
 const p=await m.prepare();
 assert.deepEqual(p.public.errors,[]);
 assert.equal(p.public.counts.pairs,4);
 rows[0].riskScore=0;
 const fresh=await m.prepare();
 assert.notDeepEqual(fresh.public.policies[0].members.map(n=>n.id),p.public.policies[0].members.map(n=>n.id));
 await m.generate(p.public.token,p.public.token,{editVersion});
 assert.deepEqual(validated,p.config);
 assert.deepEqual(m.publishedLast.config,p.config);
 assert.notDeepEqual((await m.prepare()).config,fresh.config);
});

test('refreshed scores cannot hide changed paths, exit proofs or definitions during manual publication',async()=>{
 for(const change of ['eligibility','exit','definition']){
  const {data,evidence,rows}=setup();
  const m=await new ExportManager('.',{target:'concord',library:()=>data,evidence:()=>evidence,clock:()=>now,
   vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{},validate:async()=>{
    rows[0].riskScore=0;
    if(change==='eligibility')rows[1].rankingEligible=false;
    if(change==='exit')evidence.chain.exits[0].ip='192.0.2.99';
    if(change==='definition')data.sources.s.nodes[0].config.password='changed';
   }}).init();
  const p=await m.prepare();
  assert.deepEqual(p.public.errors,[]);
  await assert.rejects(m.generate(p.public.token,p.public.token),/EXPORT_PREVIEW_CHANGED/);
  assert.equal(m.publishedLast,null);
 }
});

test('editor ignores stale and insufficient evidence and freezing keeps only reviewed paths',async()=>{
 const {data,evidence,rows}=setup();
 const m=await new ExportManager('.',{library:()=>data,evidence:()=>evidence,clock:()=>now,
  vault:{read:async()=>({}),write:async()=>{}},validate:async()=>{},publish:async()=>{}}).init();
 rows[0].samples=1;rows[2].configVersion='obsolete';
 const p=(await m.prepare()).public;
 assert.deepEqual(p.monitoredBacks.map(b=>b.ranked),[1,1]);
 assert.deepEqual(p.monitoredPaths.filter(n=>n.eligible).map(n=>n.id).sort(),p.selected.map(n=>n.id).sort());
 assert.equal(p.monitoredPaths[2].riskScore,null);
 await m.draft({action:'freeze',settings:m.current()});
 assert.equal(m.current().mode,'fixed');
 assert.equal(m.current().routingMode,'fixed-paths');
 assert.deepEqual(m.current().fixedPairs,p.selected.map(n=>n.id));
});
