import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {resolveDocument,reconcile,yaml} from '../subscription-model.mjs';
import {observationIdentity,withEvidence} from '../observation-policy.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {Rotation} from '../rotation.mjs';
import {snapshot} from '../stability-analysis.mjs';
const BASE=1800000000000,HOUR=3600000;
const proxy={name:'日本',type:'trojan',server:'node.test',port:443,password:'test','client-fingerprint':'chrome'};
const doc=p=>resolveDocument(Buffer.from(yaml.stringify({proxies:[p]})),()=>{throw Error('unexpected');});
function sample(store,key,version,at,{batch,kind='success',provenance='production'}={}){
 const id=randomUUID();store.db.prepare(`INSERT INTO records(id,node_key,profile,session,round_id,started_at,detected_at,kind,raw_code,latency,admitted,provenance,recorded_at) VALUES (?,?,'p','s','r',?,?,?,'HTTP_204_VERIFIED',10,1,?,?)`).run(id,key,at,at,kind,provenance,at);
 store.db.prepare('INSERT INTO record_versions VALUES (?,?,?)').run(id,'s',version);
 if(batch)store.db.prepare('INSERT INTO chain_observations VALUES (?,?,?)').run(id,batch,'sample');
}
test('fingerprint cycles keep observation identity and exact versions; credentials, TLS, transport and DNS break continuity',async()=>{
 const source={id:'s',name:'s',nodes:[]};source.doc=await doc(proxy);source.nodes=reconcile(source,source.doc,BASE).nodes;
 const initial=source.nodes[0];source.nodes=reconcile(source,await doc({...proxy,'client-fingerprint':'safari'}),BASE+1).nodes;
 const soft=source.nodes[0];assert.equal(soft.observationVersion,initial.observationVersion);assert.notEqual(soft.configVersion,initial.configVersion);assert.deepEqual(soft.observationVersions,[initial.configVersion,soft.configVersion]);assert.equal(soft.versionSince,BASE+1);
 const back=reconcile(source,source.doc,BASE+2).nodes[0];assert.equal(back.configVersion,initial.configVersion);assert.equal(back.observationVersions.length,2);assert.equal(back.versionSince,BASE+2);
 for(const change of [{password:'other'},{server:'other.test'},{port:444},{sni:'other.test'},{'skip-cert-verify':true},{'ws-opts':{path:'/new'}}]){const hard=reconcile(source,await doc({...proxy,...change}),BASE+3).nodes[0];assert.notEqual(hard.observationVersion,initial.observationVersion);assert.equal(hard.observationVersions.length,1);}
 const dns={...source.doc,dns:{...source.doc.dns,nameserver:['https://dns.example.test/dns-query']}};assert.notEqual(reconcile(source,dns,BASE+4).nodes[0].observationVersion,initial.observationVersion);
});
test('ordinary observation and history survive soft change; current version is separately gated and hard change resets only its node',t=>{
 const store=new StabilityStore(':memory:');t.after(()=>store.close());store.start(BASE);const rotation=new Rotation(store);
 const a={key:'a',name:'A',sourceId:'s',configVersion:'old',observationVersion:'connection-a',observationVersions:['old'],versionSince:BASE-6*HOUR},b={...a,key:'b',name:'B',observationVersion:'connection-b'};
 const state=rotation.state();state.currentProfile='p';state.profiles.p={active:{a:{enteredAt:BASE-7*HOUR,observeUntil:BASE-HOUR},b:{enteredAt:BASE-7*HOUR,observeUntil:BASE-HOUR}},queue:[],nodes:{a,b}};rotation.save(state);
 for(const n of [a,b])store.db.prepare('INSERT INTO nodes VALUES (?,?,?,?,?,?,?)').run(n.key,'p',n.name,'JP',1,BASE-7*HOUR,1);
 const next={...a,configVersion:'new',observationVersions:['old','new'],versionSince:BASE-31*60000};rotation.sync({profile:'p',nodes:[next,b]},[],BASE);
 assert.equal(rotation.state().profiles.p.active.a.enteredAt,BASE-7*HOUR);
 store.meta('sources',{version:2,nodes:{a:next,b},sources:{s:{enabled:true,status:'synced'}}});
 for(let i=0;i<360;i++)sample(store,'a',i<30?'new':'old',BASE-i*60000);
 const report=snapshot(store,{now:BASE,window:'6h'}),row=[...report.ranked,...report.insufficient].find(n=>n.key==='a');
 assert.equal(row.samples,360);assert.equal(row.currentVersion.samples,30);assert.equal(row.currentVersion.state,'verified');assert.equal(row.rankingEligible,true);assert.equal(row.scoreScope,'connection_history_across_fingerprints');
 rotation.sync({profile:'p',nodes:[{...next,configVersion:'hard',observationVersion:'other',observationVersions:['hard']},b]},[],BASE+1);
 assert.equal(rotation.state().profiles.p.active.a.enteredAt,BASE+1);assert.equal(rotation.state().profiles.p.active.b.enteredAt,BASE-7*HOUR);
});
test('current evidence cannot borrow old fingerprint, acceptance data or earlier runs of the same fingerprint; degradation is explicit',()=>{
 const n={configVersion:'new',observationVersions:['old','new'],versionSince:BASE},analysis={rankingEligible:true,rankingReasons:[]};
 const rows=Array.from({length:100},(_,i)=>({config_version:'new',detected_at:BASE-i-1,admitted:1,provenance:'production',kind:'success'}));
 rows.push({config_version:'new',detected_at:BASE+1,admitted:1,provenance:'acceptance',kind:'success'});
 let r=withEvidence(analysis,rows,n,BASE+3);assert.equal(r.currentVersion.samples,0);assert.equal(r.rankingEligible,false);
 for(let i=0;i<3;i++)rows.push({config_version:'new',detected_at:BASE+i+1,admitted:1,provenance:'production',kind:'timeout'});
 r=withEvidence(analysis,rows,n,BASE+3);assert.equal(r.currentVersion.state,'degraded');assert.deepEqual(r.rankingReasons,['current_version_degraded']);
});
function campaign(t){
 const store=new ChainStore(':memory:');t.after(()=>store.close());let now=BASE;store.start(now);
 const c=new ChainCampaign(store,{clock:()=>now,settings:{stageMs:HOUR}}),m={unified:true,fronts:Array.from({length:46},(_,i)=>({key:'f'+i,sourceId:'s',name:'F'+i,configVersion:'v'+i,observationVersion:'o'+i})),backs:[{key:'b',sourceId:'back',name:'B',configVersion:'b',observationVersion:'bo'}],selected:Array.from({length:45},(_,i)=>'f'+i),qualified:[]};c.init({...m,unified:false});return {c,m,store,set:v=>{now=v;store.touch(v);}};
}
test('chain soft changes preserve batch and elapsed coverage; strict current-version evidence still required',t=>{
 const {c,m,store,set}=campaign(t),before=c.batch(),target=before.targets[0];
 for(let i=1;i<=60;i++)sample(store,target.key,target.configVersion,BASE+i*60000,{batch:before.id});
 set(BASE+HOUR);m.fronts[0].configVersion='new';m.fronts[0].versionSince=BASE+HOUR;c.updateMetadata(m);
 assert.equal(c.batch().id,before.id);assert.equal(c.batch().startedAt,before.startedAt);
 const row=c.evaluation().targets.find(t=>t.key===target.key);assert.equal(row.samples,60);assert.equal(row.currentVersion.samples,0);assert.equal(row.observationElapsedMs,HOUR);
 const recovered=new ChainCampaign(store);assert.equal(recovered.batch().targets[0].observationVersions.length,2);
});
test('removed chain member carries only surviving path evidence; replacement and hard-changed paths observe afresh',t=>{
 const {c,m,store,set}=campaign(t),before=c.batch(),survivor=before.targets[1];
 sample(store,survivor.key,survivor.configVersion,BASE+1,{batch:before.id});
 set(BASE+HOUR/2);m.fronts=m.fronts.filter(n=>n.key!=='f0');c.updateMetadata(m);
 const retained=c.batch().targets.find(n=>n.key===survivor.key);assert.equal(retained.observationSince,BASE);assert.ok(retained.observationBatches.includes(before.id));
 const checks=c.recheckTargets();assert.equal(checks.length,1);c.finishRechecks(checks.map(t=>({...t,kind:'success',exitVerified:true})));
 const replacement=c.batch().targets.find(n=>n.frontKey==='f45');assert.equal(replacement.observationSince,BASE+HOUR/2);assert.equal(replacement.observationBatches.length,1);assert.equal(c.evaluation().targets.find(n=>n.key===survivor.key).samples,1);
 m.fronts.find(n=>n.key==='f1').configVersion='hard';m.fronts.find(n=>n.key==='f1').observationVersion='hard';set(BASE+HOUR/2+1);c.updateMetadata(m);
 assert.equal(c.batch().targets.find(n=>n.key===survivor.key).observationSince,BASE+HOUR/2+1);assert.equal(c.evaluation().targets.find(n=>n.key===survivor.key).samples,0);
});

test('bad current fingerprints block recommendations, not completion of a fully observed chain evaluation',t=>{
 const {c,m,store,set}=campaign(t),before=c.batch();
 for(const target of before.targets)for(let i=1;i<=30;i++)sample(store,target.key,target.configVersion,BASE+i*60000,{batch:before.id});
 set(BASE+HOUR/2);for(const n of m.fronts){n.configVersion+='new';n.versionSince=BASE+HOUR/2;}c.updateMetadata(m);
 for(const target of c.batch().targets)for(let i=31;i<=60;i++)sample(store,target.key,target.configVersion,BASE+i*60000,{batch:before.id,kind:'timeout'});
 set(BASE+HOUR);const r=c.evaluation();assert.equal(r.complete,true);assert.equal(r.eligible,45);assert.ok(r.targets.every(n=>n.currentVersion.state==='degraded'&&!n.rankingEligible&&n.evaluationEligible));
});
