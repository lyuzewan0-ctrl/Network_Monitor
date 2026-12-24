import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixture,now} from './export-fixture.mjs';
import {monitored} from './chain-client-fixture.mjs';
import {QualityStore} from '../quality-store.mjs';
import {DAY,stats} from '../quality-model.mjs';
import {downloadEvidence} from '../export-filter.mjs';
import {ExportManager} from '../export-manager.mjs';
import {selectExport,settings} from '../export-selection.mjs';
import {ordinarySettings,selectOrdinary} from '../ordinary-export.mjs';
import {facts,evaluate,emptyFilter,legacyFilter,validateFilter} from '../stability-web/node-filter.mjs';
import {excellentNode,subscriptionTrend} from '../stability-web/presentation.mjs';
import {newSelection,toggleItem,toggleGroup,limitFor} from '../stability-web/selection-tree.mjs';

const filter=(...conditions)=>({...emptyFilter(),conditions});
const measured=(score=130)=>({downloadScore:score,tests:3,count:2,successRate:2/3,cv:.5,downsideCV:.2,p20:25,lastTestAt:now-3600000});
function pool(){
 const {data}=fixture(),nodes=data.sources.s.nodes;
 for(let i=5;i<=9;i++)nodes.push({...nodes[0],key:'f'+i,name:'前置 '+i});
 data.sources.b.nodes.length=2;
 const e=monitored(data);
 e.ordinary=nodes.map((n,i)=>({...n,active:true,effectiveRegion:'JP',riskScore:i,samples:300,rankingEligible:true,download:measured()}));
 const s={guided:true,routingMode:'per-back',tree:newSelection(),filters:emptyFilter()};
 const pick=()=>selectExport(data,e,s,now);
 return {s,e,data,pick};
}
test('all qualified defaults, different capacities, exclusions, observation and opt-in legacy settings',()=>{
 const {s,e,data,pick}=pool();
 assert.equal(pick().selected.length,18);
 const [a,b,c,d,f,g,h,i]=e.chain.ranking.targets;
 a.rankingEligible=false;b.observationDueAt=now+10000;c.exclusionActive=true;
 d.ruleFlags={blockExport:true};f.configVersion='retired';
 e.chain.batch.targets[5].awaitingRotation=true;
 h.currentVersion={state:'pending'};i.failureRate=1;
 assert.deepEqual(pick().selected.filter(n=>n.backKey==='b1').map(n=>n.id),['f9::b1']);
 assert.equal(pick().counts.pairs,10);
 s.tree.quantity={mode:'percent',n:50};assert.equal(pick().counts.pairs,6);
 s.tree.overrides.b2={mode:'drop',n:2};assert.equal(pick().counts.pairs,8);
 s.tree.overrides.b2={mode:'top',n:3};assert.equal(pick().counts.pairs,4);
 assert.equal(limitFor({mode:'drop',n:9},1),0);
 assert.equal(selectExport(data,e,{routingMode:'per-back',guided:true,perBackLimit:2},now).selected.filter(n=>n.backKey==='b2').length,2);
 data.sources.b.nodes[1].present=false;
 assert.equal(pick().counts.pairs,1);
});
test('FlClash preview and automated update hold new paths even with early admissions enabled',async()=>{
 const {data,e}=pool();
 e.healthy=false;e.treeHealthy=true;
 e.chain.batch.targets[0].retainedSample=false;
 const manager=await new ExportManager('.',{target:'concord',clock:()=>now,library:()=>data,evidence:()=>e,
  vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{},validate:async()=>{}}).init();
 await manager.draft({settings:{...manager.current(),allowNewAdmissions:true}});
 const p=(await manager.prepare()).public;
 assert.deepEqual(p.errors,[]);assert.equal(p.selected.length,17);
 assert.ok(!p.selected.some(n=>n.id==='f1::b1'));
 await manager.generate(p.token,p.token);
 await manager.run();
 const last=manager.publishedLast;
 e.treeHealthy=false;e.issue='检测网卡不可用';
 assert.ok((await manager.prepare()).public.errors.includes(e.issue));
 await assert.rejects(manager.run(),/EVIDENCE/);
 assert.equal(last,manager.publishedLast);
});
test('tree intent survives hidden results and membership changes in either pool',()=>{
 const {e,s,data,pick}=pool();
 const first=pick().choices[0];
 toggleItem(s.tree,first,false);
 assert.equal(pick().selected.length,17);
 e.chain.ranking.targets[0].rankingEligible=false;
 e.chain.ranking.targets[1].rankingEligible=false;
 assert.equal(pick().selected.length,16);
 for(const n of e.chain.ranking.targets)n.rankingEligible=true;
 assert.equal(pick().selected.length,17);
 s.tree=newSelection(false);toggleItem(s.tree,first,true);
 assert.deepEqual(pick().selected.map(n=>n.id),[first.id]);
 toggleGroup(s.tree,'b2',true,[],false);
 assert.equal(pick().selected.length,10);
 toggleGroup(s.tree,'b2',false,[],false);
 assert.deepEqual(pick().selected.map(n=>n.id),[first.id]);
 const options=ordinarySettings('mihomo',{tree:newSelection(),filters:emptyFilter()});
 const ordinary=()=>selectOrdinary(data,e,options,now);
 assert.equal(ordinary().selected.length,9);
 toggleItem(options.tree,ordinary().choices[0],false);
 assert.equal(ordinary().selected.length,8);
 options.tree=newSelection(false);toggleItem(options.tree,ordinary().choices[2],true);
 const [selected]=ordinary().selected;
 assert.equal(ordinary().selected.length,1);
 e.ordinary.find(n=>n.key===selected.id).rankingEligible=false;
 assert.ok(ordinary().errors.length);
});
test('shared units, bounds, negation, missing, all failed and unmatched CV are distinct',()=>{
 const n={failureRate:.01,coverage:{ratio:.9},ruleTags:['fast'],protocol:'ss',currentState:'success'};
 const f=filter({key:'downloadScore',min:120,max:140},{key:'successRate',min:60},{key:'cv',max:50},
  {key:'downsideCV',max:20},{key:'failureRate',max:1},{key:'coverage',min:90},{key:'protocol',values:['SS']},
  {key:'tags',values:['bad'],exclude:true},{key:'age',max:1});
 assert.equal(evaluate(validateFilter(f),facts(n,measured(),now)),true);
 assert.equal(excellentNode({...n,asOf:now},f,measured()),true);
 assert.equal(evaluate(f,facts(n)),null);
 f.keepMissing=true;
 assert.equal(evaluate(f,facts(n)),true);
 const failed=stats([{outcome:'failure',at:now}],{});
 assert.equal(failed.downloadScore,0);
 assert.equal(evaluate(filter({key:'downloadScore',max:0}),facts(n,failed)),true);
 assert.equal(evaluate({...filter({key:'downloadScore',min:1}),keepMissing:true},facts(n,failed)),false);
 const single=stats([{outcome:'success',mbps:150,at:now}],{});
 assert.equal(evaluate({...filter({key:'cv',max:100}),keepMissing:true},facts(n,single)),null);
 assert.equal(evaluate(filter({key:'speedState',values:['样本不足']}),facts(n,single)),true);
 assert.equal(excellentNode(n,legacyFilter({failureRate:1})),true);
 const day={rates:[0],metrics:[{asOf:now,speeds:{7:measured()}}]};
 assert.equal(subscriptionTrend([day],1,filter({key:'age',max:1})).daily[0].count,1);
});
test('server refuses malformed filters, unsupported windows and contradictory selection recipes',()=>{
 for(const bad of [{key:'cv',min:3,max:1},{key:'p95',max:null},{key:'age',min:NaN},{key:'samples',min:.5},
  {key:'failureRate',max:110},{key:'__proto__',values:['x']},{key:'downloadScore',min:10,exclude:'no'}])
  assert.throws(()=>settings({filters:filter(bad)}),/INVALID/);
 assert.throws(()=>ordinarySettings('mihomo',{filters:{...emptyFilter(),days:2}}),/INVALID/);
 for(const bad of [{version:2},{include:['x'],exclude:['x']},{quantity:{mode:'percent',n:101}},{quantity:{mode:'top',n:0}}])
  assert.throws(()=>settings({tree:{...newSelection(),...bad}}),/INVALID/);
});
test('chain scores use actual chain samples, custom formula, observation versions, manual periods and as-of cutoff',t=>{
 const {e,s,pick}=pool(),r=e.chain.ranking.targets[0];
 const root=mkdtempSync(join(tmpdir(),'nm-quality-')),file=join(root,'quality.sqlite'),store=new QualityStore(file);
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const insert=store.db.prepare("INSERT INTO samples(target,version,at,mbps,bytes,elapsed,reason) VALUES(?,?,?,?,1024,4,'LIMIT')");
 r.observationVersions=['compatible'];
 for(const [version,at,value] of [['compatible',now-3*DAY,120],['old',now-2*DAY,999],[r.configVersion,now-60,500],[r.configVersion,now+1,800]])
  insert.run('chain:'+r.key,version,at,value);
 insert.run('ordinary:'+r.frontKey,'v1',now-500,999);
 const rules=[{scope:'node',targets:[r.frontKey],startAt:now-90,endAt:now-5}];
 const read=days=>downloadEvidence(file,[r],'chain',days,now,rules,m=>m.mean*2);
 s.filters=filter({key:'downloadScore',min:200});
 read(1);assert.equal(pick().selected.length,0);
 read(7);assert.equal(r.download.downloadScore,240);assert.equal(r.download.inherited,1);
 assert.deepEqual(pick().selected.map(n=>n.id),['f1::b1']);
 s.filters.keepMissing=true;assert.equal(pick().selected.length,18);
});
test('unattended update follows new qualifiers, preserves exclusion and blocks a missing explicit exit',async()=>{
 const {data,e}=pool(),calls=[];
 const manager=await new ExportManager('.',{clock:()=>now,library:()=>data,evidence:(window,days)=>{calls.push([window,days]);return e;},
  vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{},validate:async()=>{}}).init();
 const s=manager.current();
 assert.equal(s.filters.days,7);assert.equal(s.window,'24h');
 assert.equal((await manager.prepare()).public.selected.length,18);assert.equal(calls.at(-1)[1],0);
 for(const row of e.chain.ranking.targets)row.download=measured();
 s.filters=filter({key:'downloadScore',min:120});s.tree=newSelection(false);
 s.tree.groups=['b1','b2'];s.tree.exclude=['f1::b1'];
 e.chain.ranking.targets[1].download=measured(80);
 await manager.draft({settings:s});
 const p=(await manager.prepare()).public;
 assert.equal(p.selected.length,16);assert.deepEqual(calls.at(-1),['24h',7]);
 await manager.generate(p.token,p.token);
 s.filters.conditions[0].min=999;
 e.chain.ranking.targets[1].download=measured();
 await manager.run();assert.equal(manager.publishedLast.selected.length,17);
 assert.ok(!manager.publishedLast.selected.some(n=>n.id==='f1::b1'));
 const last=manager.publishedLast;
 for(const row of e.chain.ranking.targets.filter(r=>r.backKey==='b1'))row.rankingEligible=false;
 await assert.rejects(manager.run(),/BLOCKED/);
 assert.equal(manager.publishedLast,last);
 e.healthy=false;
 await assert.rejects(manager.run(),/EVIDENCE/);assert.equal(manager.publishedLast,last);
});
