import test from 'node:test';
import assert from 'node:assert/strict';
import {compareSubscriptions,subscriptionTrend,excellentNode} from '../stability-web/presentation.mjs';

const source={id:'a',name:'同名来源',kind:'front',enabled:true,count:120};
const node={sourceId:'a',rankingEligible:true,samples:100,failures:1,riskScore:2,p95:180};

test('all selected limits are inclusive, optional and independent of failure rate',()=>{
 const rules={riskScore:2,p95:180,timeoutRate:0,longestFailure:1,avg:30,cv:.15,count:2};
 const evidence={...node,failureRate:.25,timeoutRate:0,longestFailure:1};
 const speed={avg:30,cv:.15,count:2};
 assert.equal(excellentNode(evidence,rules,speed),true);
 for(const [key,value] of Object.entries(rules)){
  const stricter=value+(['avg','count'].includes(key)?1:-.01);
  assert.equal(excellentNode(evidence,{...rules,[key]:stricter},speed),false,key);
 }
 assert.equal(excellentNode(evidence,{...rules,failureRate:.01},speed),false);
 assert.equal(excellentNode(evidence,{cv:.1},{cv:null}),null);
 assert.equal(excellentNode(evidence,{count:1},{count:0}),null);
 assert.equal(excellentNode({...evidence,p95:null},{p95:500}),null);
 assert.equal(excellentNode(evidence,{}),null);
});

test('speed joins only the same ordinary key and version and reports missing measurements separately',()=>{
 const ranked=['a','b','c'].map(key=>({...node,key,configVersion:'v2',effectiveRegion:'JP'}));
 const speeds=new Map([['ordinary:a@v1',{avg:100}],['chain:a@v2',{avg:100}],['ordinary:b@v2',{avg:10}],['ordinary:c@v2',{avg:40}]]);
 const [g]=compareSubscriptions([source],{ranked},'ranked',{riskScore:2,avg:30},speeds);
 assert.deepEqual([g.participants,g.missing,g.reliable,g.regions],[3,1,1,{JP:1}]);
 assert.equal(compareSubscriptions([source],{ranked},'ranked',{avg:30})[0].reliable,null);
});

test('daily multimetric decisions propagate to discovery, retention and stable cost denominators',()=>{
 const metrics=Array.from({length:8},(_,i)=>({riskScore:1,p95:100,speeds:{7:{avg:i===1?null:i===3?5:30}}}));
 const rows=[{rates:Array(8).fill(.4),metrics,departures:[],newNode:true}];
 const rules={avg:15,p95:100,riskScore:1};
 const g=subscriptionTrend(rows,8,rules,7);
 assert.deepEqual([g.newExcellent,g.stable,g.daily[1].tested,g.daily[3].count],[1,1,0,0]);
 assert.deepEqual(g.retention.map(p=>[p.known,p.kept]),[[0,0],[1,0],[1,1]]);
 assert.equal(subscriptionTrend(rows,8,rules,1).tested,0);
 assert.equal(subscriptionTrend(rows,8,{...rules,riskScore:0},7).discovered,0);
});

test('comparison joins by source id and excludes disabled, back, paused and unselected nodes',()=>{
 const sources=[source,{...source,id:'b'},{...source,id:'c',kind:'back'},{...source,id:'d',enabled:false}];
 const report={ranked:['a','b','c','d','old'].map(sourceId=>({...node,sourceId})),paused:[node]};
 const groups=compareSubscriptions(sources,report);
 assert.deepEqual(groups.map(g=>[g.id,g.count,g.active,g.participants]),[['a',120,1,1],['b',120,1,1]]);
 assert.deepEqual(compareSubscriptions([source],report),[groups[0]]);
});

test('eligibility is independent of reliability and missing samples never count as successes',()=>{
 const report={ranked:[node],insufficient:[
  {...node,rankingEligible:false,samples:0,failures:0},
  {...node,rankingEligible:false,samples:10,failures:10,p95:null,riskScore:120}
 ]};
 const [ranked]=compareSubscriptions([source],report);
 assert.equal(ranked.active,3);
 assert.equal(ranked.participants,1);
 assert.equal(ranked.failureRate,.01);
 const [sampled]=compareSubscriptions([source],report,'sampled');
 assert.equal(sampled.participants,2);
 assert.equal(sampled.failureRate,11/110);
 assert.equal(sampled.latency,180);
 assert.equal(sampled.latencyNodes,1);
 assert.equal(sampled.risk,61);
});

test('histogram includes each right endpoint and median uses only successful latency values',()=>{
 const ranked=[0,1,5,10,11,100].map((failures,i)=>({...node,failures,p95:[500,80,40,100,200,null][i]}));
 const [g]=compareSubscriptions([source],{ranked});
 assert.deepEqual(g.grades,[2,1,1,2]);
 assert.deepEqual(g.histogram,[1,1,1,1,2]);
 assert.equal(g.reliable,2);
 assert.equal(g.latency,100);
 assert.equal(compareSubscriptions([source],{ranked:ranked.slice(0,4)})[0].latency,90);
});

test('unavailable report, no samples, all failures and zero failures remain distinguishable',()=>{
 for(const report of [null,{}, {insufficient:[{...node,rankingEligible:false}]}]){
  const [g]=compareSubscriptions([source],report);
  assert.equal(g.count,120);
  assert.deepEqual([g.reliable,g.failureRate,g.latency,g.risk],[null,null,null,null]);
 }
 const [bad]=compareSubscriptions([source],{ranked:[{...node,failures:100,p95:null}]});
 assert.deepEqual([bad.reliable,bad.failureRate,bad.latency],[0,1,null]);
 const [good]=compareSubscriptions([source],{ranked:[{...node,failures:0,riskScore:0}]});
 assert.deepEqual([good.reliable,good.failureRate,good.risk],[1,0,0]);
});

test('cohorts use the latest applied regular rotation, including simultaneous admissions and later refills',()=>{
 const report={lastRotationAt:200,ranked:[199,200,300,null].map((enteredAt,i)=>({...node,enteredAt,failures:i,effectiveRegion:i===1?'HK':'JP'}))};
 const get=cohort=>compareSubscriptions([source],report,cohort,.02)[0];
 assert.equal(get('retained').reliable,1);
 assert.equal(get('incoming').participants,2);
 assert.deepEqual(get('incoming').regions,{HK:1,JP:1});
 assert.deepEqual(get('ranked').grades,[3,1,0,0]);
 report.lastRotationAt=null;
 assert.equal(get('retained').reliable,null);
});

test('retention separates missing evidence, confirmed exits, and immature cohorts',()=>{
 const make=(rates,departures=[])=>({rates,departures,newNode:true});
 const rows=[make(Array(8).fill(0)),make([0,null,null,.06,0,0,0,0]),make([0,0,0,0,0,0,0,0],[1]),make([null,null,null,null,null,null,null,.01])];
 const g=subscriptionTrend(rows,8,.01);
 assert.equal(g.discovered,4);assert.equal(g.newTested,4);assert.equal(g.stable,1);
 assert.deepEqual(g.daily[1],{tested:2,count:2});
 assert.deepEqual(g.retention.map(p=>[p.due,p.known,p.kept]),[[3,2,1],[3,3,1],[3,3,2]]);
 assert.equal(subscriptionTrend([],14,.01).daily[1].tested,0);
});
