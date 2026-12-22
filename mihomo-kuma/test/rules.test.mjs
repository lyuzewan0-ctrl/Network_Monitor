import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formula} from '../rule-formula.mjs';
import {defaultBook,defaultPlan,validateBook,compilePlan,DAY} from '../rule-model.mjs';
import {saveBook,readBook,versions,currentRules} from '../rule-store.mjs';
import {qualityPlan,recordExchange,due,archiveReview} from '../rule-quality.mjs';
import {ruleReport} from '../rule-reports.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {QualityStore} from '../quality-store.mjs';
import {createServer} from '../stability-server.mjs';
import {selectOrdinary,ordinarySettings} from '../ordinary-export.mjs';
import {selectExport} from '../export-selection.mjs';
import {fixture} from './export-fixture.mjs';

const now=1800000000000;
const rule=(action,when={field:'name',op:'contains',value:'Node'})=>({
  action,tag:action==='tag'?'低速':'',name:'条件',scope:'all',enabled:true,when
});
function setup(t){
  const store=new StabilityStore(':memory:'),q=new QualityStore(':memory:');
  store.qualityDb=q.db;t.after(()=>{store.close();q.close();});
  return store;
}
function speeds(store,pool,n,list,span=4,until=now){
  const add=store.qualityDb.prepare("INSERT INTO samples(target,version,at,mbps,bytes,elapsed,reason) VALUES(?,?,?,?,10,1,'LIMIT')");
  list.forEach((m,i)=>add.run(pool+':'+n.key,n.configVersion,Math.round(until-span*DAY*(1-i/(list.length-1))),m));
}
function sample(t,pool='ordinary',bad=4){
  const store=setup(t),rules=currentRules(store);
  const rows=Array.from({length:12},(_,i)=>({key:'k'+i,name:'Node'+i,configVersion:'v1',eligible:true,
    ...(pool==='chain'?{backKey:'b'+i%4,frontKey:'f'+i}:{})}));
  rows.forEach((n,i)=>speeds(store,pool,n,Array(8).fill(i<bad?2:20)));
  return {store,rows,rules,review:(state={})=>qualityPlan(store,pool,rows,rules,now,state)};
}

test('numeric parser has fixed grammar, resource bounds and finite arithmetic',()=>{
  assert.equal(formula('clamp(-1 + max(sqrt(16), abs(-7)) * 2,0,20)',[] )({}),13);
  assert.equal(formula('3/0',[])({}),null);
  assert.equal(formula('x+2',['x'])({x:null}),null);
  for(const invalid of ['this','__proto__','constructor','x.name','x[0]','globalThis.process','min(1)','x=3','1e500','(1','(-'.repeat(21)+'1'+')'.repeat(21),'x + alert()','3/*foo*/','1+'.repeat(55)+'1']){
    assert.throws(()=>formula(invalid,['x']),/RULE_FORMULA/);
  }
});
test('tag pass precedes actions, no cycles, missing values never match ne, protection wins',()=>{
  const p=defaultPlan(),match={field:'tag',op:'has',value:'低速'};
  p.risk='riskScore / p95';
  p.rules=[rule('preferExit'),rule('protect',match),rule('tag',{join:'all',items:[
    {field:'mean',op:'lt',value:5},{join:'any',items:[{field:'region',op:'eq',value:'HK'},{field:'tests',op:'ge',value:8}]}]}),
    rule('blockExport',match),rule('blockEntry',{field:'region',op:'ne',value:'US'})];
  const e=compilePlan(p),r=e.evaluate('ordinary',{riskScore:10,name:'Node'},{mean:2,tests:8});
  assert.deepEqual(r.ruleTags,['低速']);assert.ok(r.ruleFlags.protect&&r.ruleFlags.blockExport);
  assert.ok(!r.ruleFlags.preferExit&&!r.ruleFlags.blockEntry);
  assert.equal(r.riskScore,10);assert.equal(e.evaluate('chain',{riskScore:10,p95:2}).riskScore,5);
  p.rules.push(rule('tag',match));assert.throws(()=>compilePlan(p));
});
test('named parameters are reusable, numeric and cannot shadow built-in variables',()=>{
  const plan=defaultPlan();
  plan.parameters=[{name:'p_limit',value:10}];plan.risk='riskScore + p_limit';
  plan.ordinary.formula='p_limit * rank';
  plan.rules=[rule('holdQuality',{field:'p95',op:'ge',value:'p_limit'})];
  const rules=compilePlan(plan),d=rules.evaluate('ordinary',{riskScore:4,p95:12});
  assert.equal(d.riskScore,14);assert.ok(d.ruleFlags.holdQuality);assert.equal(rules.quality.ordinary({rank:.5}),5);
  plan.parameters[0].name='riskScore';assert.throws(()=>compilePlan(plan),/INVALID_RULES/);
  plan.parameters=[];assert.throws(()=>compilePlan(plan),/RULE_FORMULA/);
});
test('validated plans, stale updates, rollback and explicit activation preserve existing meta',t=>{
  const store=setup(t),book=defaultBook();
  store.meta('rotation',{period:'6h',active:['x']});
  assert.deepEqual(readBook(store),book);
  for(const o of [{samples:1},{span:7},{interval:-1},{weekly:1.5},{mode:'live'},{extra:true}]){
    const b=defaultBook();Object.assign(b.plans[0].ordinary,o);assert.throws(()=>validateBook(b));
  }
  book.plans[0].ordinary.mode='auto';
  const save={action:'save',book,revision:0};
  assert.throws(()=>saveBook(store,save),/CONFIRM_AUTO/);
  saveBook(store,{...save,confirmAuto:true});assert.throws(()=>saveBook(store,save),/RULES_CHANGED/);
  assert.equal(saveBook(store,{action:'reset',revision:1}).plans[0].ordinary.mode,'preview');
  assert.equal(saveBook(store,{action:'rollback',revision:2,to:1,confirmAuto:true}).plans[0].ordinary.mode,'auto');
  assert.equal(versions(store).length,3);assert.deepEqual(store.meta('rotation'),{period:'6h',active:['x']});
});
test('quality version, residency, positive samples, span, speed, failure, exclusion, freshness and future boundaries',t=>{
  const {store,rows,review}=sample(t),q=store.qualityDb;
  assert.equal(review().checks[0].span,4);assert.equal(review().checks[0].rank,8/11);
  rows[0].configVersion='v2';rows[1].enteredAt=now-4*DAY+1;
  q.exec("UPDATE samples SET reason='CANCELLED' WHERE id=17;UPDATE samples SET mbps=5 WHERE target='ordinary:k3'");
  const a=review();assert.equal(a.checks[0].tests,0);assert.equal(a.checks[1].tests,7);
  assert.equal(a.checks[2].tests,7);assert.ok(!a.checks[3].slow);assert.equal(a.selected.length,0);
  speeds(store,'ordinary',rows[0],Array(8).fill(1),3.9);
  assert.equal(review().checks[0].reason,'观测跨度不足');
  q.exec('UPDATE samples SET at=at+60000');assert.equal(review().checks[0].tests,7);
  q.exec('UPDATE samples SET at=at-180000000');assert.equal(review().checks[4].reason,'测速已过期');
  store.meta('manualExclusions',{revision:1,items:[{scope:'global',startAt:now-7*DAY,endAt:null}]});
  assert.equal(review().checks[4].tests,0);
  q.exec('PRAGMA user_version=2');assert.equal(review().selected.length,0);assert.ok(review().error);
});
test('weekly rolling caps and cooldown survive plan changes, volatility alone can qualify, healthy weeks stay empty',t=>{
  const {store,rows,rules,review}=sample(t);
  assert.equal(review().selected.length,3);
  rows[0].pinned=true;assert.ok(!review().selected.includes('k0'));
  const state={at:now,mode:'preview'};recordExchange(state,rows.slice(1,4),now,rules.plan.ordinary,'abc');
  assert.equal(review(state).selected.length,0);assert.equal(state.cooldown.k1,now+14*DAY);
  assert.ok(!due(state,rules.plan.ordinary,now+7*DAY-1));assert.ok(due(state,rules.plan.ordinary,now+7*DAY));
  store.qualityDb.exec('UPDATE samples SET mbps=10');assert.equal(review().selected.length,0);
  store.qualityDb.exec("UPDATE samples SET mbps=99 WHERE id=10");assert.deepEqual(review().selected,['k1']);
  store.qualityDb.exec('UPDATE samples SET mbps=1');assert.equal(review().selected.length,0);
});
test('full path cohorts, missing controls, shared front and back, per-back weekly budget',t=>{
  const {store,rows,review}=sample(t,'chain');
  assert.equal(review().selected.length,3);
  rows[1].frontKey=rows[0].frontKey;
  assert.equal(review().checks[0].reason,'同前置共同异常');
  rows[1].frontKey='f1';
  const q=store.qualityDb;
  q.exec("UPDATE samples SET mbps=1 WHERE target='chain:k4'");
  assert.equal(review().selected.filter(k=>['k0','k4'].includes(k)).length,1);
  assert.equal(review({events:[{back:'b0',at:now-1}]}).checks[0].reason,'同后置周额度已满');
  q.exec("UPDATE samples SET mbps=1 WHERE target='chain:k8'");
  assert.equal(review().checks[0].reason,'同后置共同异常');
  rows[0].backKey='singleton';assert.equal(review().checks[0].reason,'缺少同后置健康对照');
});
test('replay uses immutable previous inputs and alternate rules, no sampling or roster changes',t=>{
  const {store,review}=sample(t);archiveReview(store,{},review());
  const before=store.meta('qualityReviews'),book=defaultBook();book.plans[0].rules=[rule('protect')];
  store.qualityDb.exec('DELETE FROM samples');
  const historical=ruleReport(store,null,{book,pool:'ordinary',at:now});
  assert.ok(historical.checks[0].draft.ruleFlags.protect);assert.equal(historical.checks[0].tests,8);
  assert.deepEqual(store.meta('qualityReviews'),before);
});
test('custom export exclusions cannot leak through manual nominations or unmonitored combinations',()=>{
  const {data,evidence}=fixture(),plan=defaultPlan();
  const first=data.sources.s.nodes[0];
  plan.rules=[rule('blockExport',{field:'name',op:'contains',value:first.name})];evidence.rulePlan=plan;
  const manual=ordinarySettings('mihomo',{selectionMode:'manual',manualNodes:[first.key]});
  const result=selectOrdinary(data,evidence,manual,now);
  assert.equal(result.selected.length,0);assert.ok(result.errors.some(e=>e.includes('导出排除')));
  const chain=selectExport(data,evidence,{},now);
  assert.ok(chain.excluded.rule>0);assert.ok(chain.selected.every(n=>n.frontKey!==first.key));
});
test('loopback API requires JSON control header and revision, simulation does not save settings',async t=>{
  const store=setup(t),server=createServer(store);
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/api/rules';
  const {book}=await (await fetch(url)).json();
  const post=(body,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json','x-rotation-control':'1',...headers},body:JSON.stringify(body)});
  const save={action:'save',book,revision:0};
  assert.equal((await post(save,{origin:'https://example.org'})).status,403);
  assert.equal((await post(save,{'x-rotation-control':'0'})).status,403);
  assert.equal((await post({action:'simulate',book,pool:'ordinary'})).status,200);
  assert.equal(store.meta('ruleBook'),null);
  assert.equal((await post(save)).status,200);assert.equal((await post(save)).status,409);
  book.plans[0].risk='eval(1)';assert.equal((await post({...save,revision:1})).status,400);
});
