import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ordinaryFixture} from './rules-fixture.mjs';
import {defaultPlan,compilePlan,validateBook,schema,DAY} from '../rule-model.mjs';
import {ruleReport} from '../rule-reports.mjs';
import {nextTick,pendingJobs,tickJobs} from '../rule-schedule.mjs';
import {finishQuality} from '../quality-ordinary.mjs';
import {Rotation} from '../rotation.mjs';
import {saveBook} from '../rule-store.mjs';

const now=1800000000000;
const leaf=(field,op,value)=>({field,op,value});
const make=(id,action,when,run={})=>({id,name:id,enabled:true,scope:'all',action,tag:action==='tag'?'X':'',when,
  run:{...schema.options,mode:'auto',trigger:(schema.timing[action]??['before'])[0],...run}});
const rotate=(id,run={})=>make(id,'rotate',leaf('tests','ge',8),{sort:'effectiveAvg',direction:'asc',take:3,limit:1,hours:168,cooldown:2,...run});
test('negative groups, missing, inclusive intervals, membership, multi-source tags, conflict and per-row quota',()=>{
  const p=defaultPlan();
  p.rules=[make('first','tag',{join:'all',items:[leaf('tests','between',[0,8]),leaf('name','in',['a','b'])]}),
    make('also','tag',{...leaf('tests','lt',8),not:true}),
    make('protect','protect',leaf('tag','has','X')),make('missing','blockExport',leaf('p95','missing',null)),
    make('negative','preferEntry',{not:true,join:'any',items:[leaf('p95','ge',15),leaf('p95','eq',9)]}),
    rotate('low'),rotate('high',{priority:2})];
  const rules=compilePlan(p);
  const rows=['a','c','d','e'].map((name,i)=>({key:name,name,tests:i?9:8,effectiveAvg:i?1:0}));
  const d=rules.batch('ordinary',rows,{jobs:['low','high'],explain:true});
  assert.deepEqual(d[0].ruleTags,['X']);
  assert.ok(d[0].ruleFlags.blockExport&&!d[0].ruleFlags.preferEntry);
  assert.equal(d[0].exchange,undefined);
  assert.equal(d[0].trace.filter(t=>t.selected).length,4);
  const other=compilePlan({...p,rules:p.rules.filter(r=>r.id!=='also')}).batch('ordinary',rows,{jobs:['low','high']});
  assert.equal(other[1].exchange.id,'high');assert.equal(other[2].exchange.id,'low');
  assert.equal(other[3].exchange,undefined);
});
test('custom scores and percentile use distinct finite observations, stable ties, percentage and preview isolation',()=>{
  const p=defaultPlan();p.scores=[{name:'s_a',label:'A',formula:'effectiveAvg / (1 + riskScore)'},{name:'s_b',label:'B',formula:'p95 / 0'}];
  p.rules=[make('best','preferSelect',leaf('percentile','ge',.5),{mode:'preview',sort:'s_a',percent:true,take:25})];
  const e=compilePlan(p),rows=['b','a','c','d'].map((key,i)=>({key,riskScore:1,effectiveAvg:[5,5,0,null][i]}));
  assert.ok(e.batch('chain',rows).every(n=>!n.ruleFlags.preferSelect));
  const res=e.batch('chain',rows,{preview:true});
  assert.deepEqual(res.map(n=>!!n.ruleFlags.preferSelect),[false,true,false,false]);
  assert.deepEqual(res[2].ruleScores,{s_a:0,s_b:null});
  assert.equal(res[3].ruleScores.s_a,null);
  for(const edit of [{time:'24:00'},{every:0},{sort:'constructor'},{trigger:'monitor'},{take:101}]){
    assert.throws(()=>compilePlan({...p,rules:[{...p.rules[0],run:{...p.rules[0].run,...edit}}]}),/INVALID_RULES/);
  }
});
test('calendar, restart and clock rewind cause no interval catch-up bursts',()=>{
  const p=defaultPlan();p.rules=[rotate('a',{trigger:'interval',every:72})];
  const r=compilePlan(p),state={};
  const poll=t=>pendingJobs({},'ordinary',r,state,t);
  tickJobs(state,poll(now));assert.equal(poll(now+DAY).length,0);
  const jobs=poll(now+20*DAY);assert.ok(jobs[0].ready);tickJobs(state,jobs);
  assert.equal(poll(now+20*DAY+1).length,0);assert.equal(poll(now)[0].ready,false);
  const d=new Date(2026,1,2,9,0);
  assert.equal(nextTick({trigger:'daily',time:'09:00'},+d),+new Date(2026,1,3,9));
  assert.equal(nextTick({trigger:'weekly',weekday:d.getDay(),time:'09:00'},+d),+new Date(2026,1,9,9));
});
test('draft simulation, atomic exchange, independent clocks, cooldown and restart in ordinary pool',async t=>{
  const f=await ordinaryFixture(t,{now}),p=f.book.plans[0];
  p.ordinary.mode='off';p.rules=[rotate('go')];
  const before=f.rotation.state();
  const report=ruleReport(f.store,null,{pool:'ordinary',book:f.book},now);
  assert.deepEqual(report.selected,['n0']);assert.deepEqual(f.rotation.state(),before);
  assert.equal(f.store.meta('qualityReviews'),null);
  assert.throws(()=>saveBook(f.store,{action:'save',revision:0,book:f.book}),/CONFIRM_AUTO/);
  saveBook(f.store,{action:'save',revision:0,book:f.book,confirmAuto:true});
  let calls=0;
  const run=r=>finishQuality(r,{now,clock:()=>now,healthyKeys:f.keys,verify:async()=>{calls++;return true;}});
  assert.ok(await run(f.rotation));
  const after=f.rotation.state();
  assert.equal(after.nextDue,before.nextDue);assert.equal(after.quality.at,undefined);
  assert.equal(after.quality.cooldown.n0,now+7200000);
  assert.ok(after.profiles.ordinary.active.n5&&!after.profiles.ordinary.active.n0);
  assert.equal(await run(new Rotation(f.store)),false);assert.equal(calls,1);
});
test('24h interval looks at seven days, exact window facts and comparison never change production',async t=>{
  const f=await ordinaryFixture(t,{now}),p=f.book.plans[0];
  p.rules=[rotate('go',{trigger:'interval',every:24,mode:'preview'}),
    make('observed','tag',leaf('samples','ge',300),{hours:6})];
  const other=defaultPlan();other.id='other';other.rules=[rotate('daily',{hours:24})];f.book.plans.push(other);
  const before=structuredClone(f.book);
  const result=ruleReport(f.store,null,{pool:'ordinary',book:validateBook(f.book),compare:'other'},now);
  assert.equal(result.selected.length,1);assert.equal(result.comparison.selected.length,0);
  assert.deepEqual(result.checks[0].ruleTags,['X']);assert.deepEqual(before,f.book);
});
test('manual requests require the active revision, auto confirmation and an explicit matching trigger',async t=>{
  const {createServer}=await import('../stability-server.mjs');
  const f=await ordinaryFixture(t),p=f.book.plans[0];
  p.rules=[make('note','record',leaf('tests','ge',0),{trigger:'manual'})];p.ordinary.mode='off';
  const server=createServer(f.store);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
  const post=async body=>fetch('http://127.0.0.1:'+server.address().port+'/api/rules',
    {method:'POST',headers:{'content-type':'application/json','x-rotation-control':'1'},body:JSON.stringify(body)});
  const draft=await post({action:'validate',book:f.book});
  assert.deepEqual((await draft.json()).book,f.book);assert.equal(f.store.meta('ruleRequests'),null);
  const body={action:'execute',id:'note',revision:1,pool:'ordinary',confirmAuto:true};
  assert.equal((await post(body)).status,409);
  assert.equal((await post({action:'save',revision:0,book:f.book,confirmAuto:true})).status,200);
  assert.equal((await post({...body,confirmAuto:false})).status,400);
  assert.equal((await post(body)).status,202);
  assert.equal((await post(body)).status,409);
  const before=f.rotation.state().profiles;
  for(let i=0;i<2;i++)await finishQuality(f.rotation,{now:Date.now()+i*1000,healthyKeys:f.keys});
  assert.deepEqual(f.rotation.state().profiles,before);
  const history=f.store.meta('qualityReviews');
  assert.equal(history.length,1);assert.equal(history[0].selected.length,0);
  assert.ok(history[0].checks.every(n=>n.ruleHits.some(h=>h.includes('仅记录'))));
});
test('speed completion cursor only consumes a new pool-specific sample once',async t=>{
  const f=await ordinaryFixture(t,{now}),p=f.book.plans[0],state={};
  p.rules=[make('speed','record',leaf('tests','ge',1),{trigger:'speed'})];
  const e=compilePlan(p),poll=at=>pendingJobs(f.store,'ordinary',e,state,at);
  tickJobs(state,poll(now));assert.deepEqual(poll(now+1),[]);
  const insert=f.store.qualityDb.prepare("INSERT INTO samples(target,version,at,mbps,bytes,elapsed,reason) VALUES(?,'v0',?,1,20,2,'LIMIT')");
  insert.run('chain:n0',now+5);assert.deepEqual(poll(now+10),[]);
  insert.run('ordinary:n0',now+20);const jobs=poll(now+30);
  assert.equal(jobs[0].ready,true);tickJobs(state,jobs);
  assert.deepEqual(poll(now+100),[]);
});
test('only verified current IP attributes and matching source protocol can supply a tag',async t=>{
  const {ruleFacts}=await import('../rule-facts.mjs');
  const f=await ordinaryFixture(t,{now}),p=f.book.plans[0],ip='192.0.2.1';
  f.store.meta('ipReputation',{enabled:true,entries:{[ip]:{at:now,expires:now+100,broadcast:true}}});
  f.store.meta('sources',{nodes:{n0:{present:true,configVersion:'v0',type:'ss'}}});
  p.rules=[make('ip','tag',{join:'all',items:[leaf('protocol','eq','ss'),leaf('broadcast','eq',1)]})];
  const rows=[{...f.nodes[0],lookup:{verified:true,ip}}];
  const tags=at=>ruleFacts(f.store,'ordinary',rows,at,compilePlan(p)).decisions[0].ruleTags;
  assert.deepEqual(tags(now),['X']);assert.deepEqual(tags(now+100),[]);
  rows[0].lookup.verified=false;assert.deepEqual(tags(now),[]);
});
