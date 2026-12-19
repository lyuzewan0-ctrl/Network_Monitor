import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {analyzeNode,snapshot,WINDOWS} from '../stability-analysis.mjs';
import {withEvidence} from '../observation-policy.mjs';
import {changePolicy,readPolicy,activeRules,excludedAt,excludedDuration,validateRule} from '../manual-exclusions.mjs';
import {exclusionRequest} from '../exclusion-api.mjs';
import {Rotation} from '../rotation.mjs';
import {admissionReady,trustedExit} from '../admission.mjs';
import {recordEarlyRound} from '../early-rotation.mjs';
import {createServer} from '../stability-server.mjs';
const now=1800000000000,M=60000,H=3600000,node={key:'n',name:'示例来源节点',sourceId:'magic',region:'JP',configVersion:'v',active:1,first_seen:now-10*H};
const rule=(extra={})=>({id:'r',scope:'source',targets:['magic'],startAt:now-3*M,endAt:now-M,reason:'维护',...extra});
const sample=(at,kind='timeout')=>({id:String(at),detected_at:at,kind,raw_code:'CODE',admitted:1,provenance:'production',config_version:'v',latency:50});
const analyze=(records,exclusions)=>analyzeNode(node,records,[],{now,duration:6*H,producer:{state:'running',heartbeat:now},exclusions});
function storeFixture(t){const s=new StabilityStore(':memory:');s.start(now-10*H);s.touch(now);s.syncNodes('p',[node],now-10*H);s.meta('sources',{version:2,nodes:{n:node},sources:{magic:{id:'magic',name:'示例来源'}}});t.after(()=>s.close());return s;}
function add(s,n,at,success=false,round='round'){const id=s.begin({...n,id:'runtime'},'p',round,at);s.complete(id,{code:success?'HTTP_204_VERIFIED':'API_HTTP_504',phase:success?'evidence':'delay',detectedAt:at,completedAt:at,ping:50});s.confirm(round);return id;}
test('whole interval excludes successes and failures, half-open endpoints, source isolation and immutable input',()=>{
 const rows=[sample(now-4*M),sample(now-3*M),sample(now-2*M,'success'),sample(now-M),sample(now)],before=JSON.stringify(rows),r=analyze(rows,[rule()]);
 assert.equal(r.samples,3);assert.equal(r.failures,3);assert.equal(r.longestFailure,2);assert.equal(r.consecutivePenalty,1);assert.equal(r.p95,null);assert.equal(r.manualExcluded,2);assert.equal(JSON.stringify(rows),before);
 assert.equal(analyze(rows,[rule({targets:['other']})]).samples,5);
});
test('interval with no samples still breaks failure runs; overlapping time is deducted once',()=>{
 const r=analyze([sample(now-4*M),sample(now)],[rule()]);assert.equal(r.longestFailure,1);
 assert.equal(excludedDuration([rule(),rule({startAt:now-2*M,endAt:now})],node,now-10*M,now),3*M);
 assert.equal(excludedAt([rule()],node,now-3*M),true);assert.equal(excludedAt([rule()],node,now-M),false);
});
test('coverage denominator is unchanged, ongoing rules block ranking and current-version proof',()=>{
 const rows=Array.from({length:360},(_,i)=>sample(now-(359-i)*M,'success')),rules=[rule({startAt:now-60*M,endAt:null})],r=analyze(rows,rules);
 assert.equal(r.samples,299);assert.equal(r.coverage.expected,360);assert.equal(r.rankingEligible,false);assert.ok(r.rankingReasons.includes('manual_exclusion'));
 const mixed={...node,observationVersions:['old','v']},proof=withEvidence(r,rows,mixed,now);assert.equal(proof.currentVersion.samples,299);assert.equal(proof.currentVersion.state,'pending');assert.equal(proof.evaluationEligible,false);
});
test('preview is read-only; create/end/revoke are audited, optimistic and restore raw scoring',t=>{
 const s=storeFixture(t);add(s,node,now-2*M);add(s,node,now-M,true);const raw=s.db.prepare('SELECT * FROM records ORDER BY id').all();
 const r=rule({endAt:null}),preview=exclusionRequest(s,{action:'preview',rule:r},{chainFile:null,now});assert.equal(preview.totals.samples,2);assert.equal(preview.totals.failures,1);assert.equal(preview.totals.successes,1);assert.equal(readPolicy(s).revision,0);
 let p=changePolicy(s,{action:'create',rule:r,revision:0},now);assert.equal(activeRules(s).length,1);assert.throws(()=>changePolicy(s,{action:'revoke',id:p.items[0].id,revision:0},now),/EXCLUSION_CHANGED/);
 const report=snapshot(s,{now,window:'6h'});assert.equal(report.insufficient[0].samples,0);assert.equal(report.insufficient[0].currentState,'success');
 p=changePolicy(s,{action:'end',id:p.items[0].id,revision:1},now+1);assert.equal(p.items[0].endAt,now+1);
 p=changePolicy(s,{action:'revoke',id:p.items[0].id,revision:2},now+2);assert.equal(p.items[0].revokedAt,now+2);assert.equal(activeRules(s).length,0);assert.equal(snapshot(s,{now,window:'6h'}).insufficient[0].samples,2);assert.deepEqual(s.db.prepare('SELECT * FROM records ORDER BY id').all(),raw);
});
test('validation rejects future/reversed times and invalid target identities',t=>{
 const s=storeFixture(t);for(const change of [{startAt:now+1},{endAt:now+1},{endAt:now-4*M},{reason:' '},{scope:'all'},{targets:[]}])assert.throws(()=>validateRule(rule(change),now),/INVALID_EXCLUSION/);
 assert.throws(()=>exclusionRequest(s,{action:'preview',rule:rule({targets:['unknown']})},{chainFile:null,now}),/INVALID_EXCLUSION/);
});
test('admission rejects excluded cached verification and active interval even with lookup disabled',()=>{
 const valid={nodeKey:'n',sourceId:'magic',configVersion:'v',ip:'192.0.2.1',region:'JP',source:'test',queriedAt:now-2*M,verifiedAt:now-2*M},g={useLookup:true,results:{n:{valid}},manualExclusions:[rule()]};
 assert.equal(trustedExit(node,{...g,manualExclusions:[]},now),true);assert.equal(trustedExit(node,g,now),false);assert.equal(admissionReady(['n'],{n:node},{useLookup:false,manualExclusions:[rule({endAt:null})]},now),false);
});
test('rotation scores match ranking, observation excludes maintenance time, queue skips active exclusions',t=>{
 const s=storeFixture(t),rotation=new Rotation(s),state=rotation.state();state.currentProfile='p';state.period='6h';state.window='6h';state.profiles.p={nodes:{n:node,q:{...node,key:'q',sourceId:'other'}},active:{n:{enteredAt:now-6*H,observeUntil:now,preserveHistory:true}},queue:['q'],frontFifo:['n']};state.recoveryAfter=now-10*H;rotation.save(state);
 for(let i=0;i<360;i++)add(s,node,now-(359-i)*M,i%10!==0,'r'+i);
 changePolicy(s,{action:'create',revision:0,rule:rule({startAt:now-2*H,endAt:now-H})},now);
 const scored=rotation.scores(rotation.state(),now)[0],view=snapshot(s,{now,window:'6h'}).insufficient[0];assert.equal(scored.samples,view.samples);assert.equal(scored.riskScore,view.riskScore);assert.equal(scored.reason,'excluded_decision_window');assert.equal(scored.eligible,false);
 changePolicy(s,{action:'create',revision:1,rule:rule({scope:'node',targets:['q'],endAt:null})},now);assert.deepEqual(rotation.queue(rotation.state(),rotation.state().profiles.p,now),[]);
});
test('policy revision clears cached early evidence and excluded rounds cannot rebuild it',t=>{
 const s=storeFixture(t),rotation=new Rotation(s),state=rotation.state();state.currentProfile='p';state.profiles.p={nodes:{n:{...node,id:'runtime'}},active:{n:{enteredAt:now-10*H}},queue:[]};state.lastStartedAt=now-2*M;state.early={evidence:{n:{count:80}},events:[],cooldowns:{}};rotation.save(state);
 changePolicy(s,{action:'create',revision:0,rule:rule({endAt:null})},now);assert.deepEqual(rotation.state().early.evidence,{});
 add(s,node,now-M,false,'early');const next=rotation.state();recordEarlyRound(s,next,{roundId:'early',now,sampledKeys:['n']});assert.deepEqual(next.early.evidence,{});
});
test('chain inherits source/node exclusions, does not count excluded latency or observation, and blocks recheck admission',t=>{
 const s=new ChainStore(':memory:');t.after(()=>s.close());s.start(now);let clock=now-6*H;const c=new ChainCampaign(s,{clock:()=>clock,settings:{stageMs:6*H}}),front={...node,ordinaryKey:'ordinary-n'},back={key:'b',name:'后置',sourceId:'backs',configVersion:'bv'};
 c.init({fronts:[front],backs:[back],selected:['n']});const b=c.batch(),target=b.targets[0];
 for(let i=0;i<360;i++){const id=add(s,target,now-(359-i)*M,true,'c'+i);s.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)').run(id,b.id,'sample');}
 clock=now;changePolicy(s,{action:'create',revision:0,rule:rule({startAt:now-2*H,endAt:now-H})},now);
 const r=c.evaluation();assert.equal(r.targets[0].samples,300);assert.equal(r.targets[0].observationElapsedMs,5*H);assert.equal(r.complete,false);
 assert.equal(excludedAt(activeRules(s),c.policyNode(target),now-90*M),true);
 changePolicy(s,{action:'create',revision:1,rule:rule({scope:'node',targets:['ordinary-n'],endAt:null})},now);assert.equal(c.allowed(target,now),false);
 const state=c.state();c.open(state,'steady',[],['b'],now,'test');state.expansion={evaluatedAt:now};state.pending={kind:'grow',candidates:['n'],needed:1,checks:{},backs:['b'],retained:[]};c.save(state);assert.deepEqual(c.recheckTargets(),[]);c.finishRechecks([{...target,kind:'success',exitVerified:true,detectedAt:now}]);assert.deepEqual(c.batch().fronts,[]);assert.equal(c.state().pending.checks.n?.up,undefined);
});
test('HTTP preview/save enforce same-origin and revision checks; page assets are served',async t=>{
 const s=storeFixture(t),server=createServer(s);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const url='http://127.0.0.1:'+server.address().port;
 const headers={'Content-Type':'application/json','X-Rotation-Control':'1'},r=rule({startAt:Date.now()-M,endAt:null});
 assert.equal((await fetch(url+'/exclusions')).status,200);assert.match(await (await fetch(url+'/exclusions.js')).text(),/Asia\/Shanghai/);
 assert.equal((await fetch(url+'/api/exclusions',{method:'POST',headers:{...headers,Origin:'https://evil.invalid'},body:JSON.stringify({action:'create',revision:0,rule:r})})).status,403);
 const preview=await (await fetch(url+'/api/exclusions',{method:'POST',headers,body:JSON.stringify({action:'preview',rule:r})})).json();assert.equal(preview.revision,0);
 assert.equal((await fetch(url+'/api/exclusions',{method:'POST',headers,body:JSON.stringify({action:'create',revision:0,rule:r})})).status,200);
 assert.equal((await fetch(url+'/api/exclusions',{method:'POST',headers,body:JSON.stringify({action:'create',revision:0,rule:r})})).status,409);
});
