import test from 'node:test';
import assert from 'node:assert/strict';
import {ExportManager} from '../export-manager.mjs';
import {fixture,now} from './export-fixture.mjs';
import {digest} from '../core.mjs';

async function setup(settings={}){
 const {data,evidence}=fixture();
 const r={data,evidence,at:now,writes:0,publishes:0,validations:0};
 const vault={value:{},async read(){return structuredClone(this.value);},async write(next){this.value=structuredClone(next);r.writes++;}};
 const options={target:'concord',vault,clock:()=>r.at,library:()=>data,evidence:()=>evidence,
  validate:async (config,{target})=>{r.validations++;assert.equal(target,'concord');if(r.failure)throw Error('sensitive kernel text');},
  publish:async()=>{r.publishes++;}};
 const m=await new ExportManager('.',options).init();r.m=m;
 const t=evidence.chain.ranking.targets[0];
 Object.assign(t,{rankingEligible:true,riskScore:0});
 data.sources.b.lastSuccessAt=now-86400000;
 await m.draft({settings:{routingMode:'per-back',policy:{type:'smart'},...settings}});
 const p=await m.prepare();
 assert.deepEqual(p.public.errors,[]);
 await m.generate(p.public.token);
 await m.configureAutomation({enabled:true,intervalMinutes:1});
 r.restart=async()=>new ExportManager('.',options).init();
 return r;
}

test('automation uses changing evidence but ignores small score changes and does not write on a no-op',async()=>{
 const r=await setup(),{m,evidence}=r;
 const initial=m.publishedLast.output,before=r.writes;
 const t=evidence.chain.ranking.targets[0];
 t.riskScore=0.001;
 r.at+=59999;assert.equal(m.tick(),undefined);
 r.at++;
 const a=m.tick();assert.equal(a,m.tick());await a;
 assert.equal(m.automation().result,'unchanged');
 assert.deepEqual([r.writes,r.publishes,r.validations],[before,1,1]);
 const reviewed=await m.prepare();
 await m.draft({settings:{policy:{type:'fallback'}}});
 t.riskScore=2;
 r.at+=60000;await m.tick();
 assert.equal(m.automation().result,'published');
 assert.notEqual(m.publishedLast.output,initial);
 assert.equal(m.publishedLast.settings.policy.type,'smart');
 assert.equal(m.current().policy.type,'fallback');
 await m.draft({action:'restore'});
 await assert.rejects(m.generate(reviewed.public.token),/PREVIEW_CHANGED/);
 const again=await r.restart();
 assert.equal(again.automation().enabled,true);
 assert.equal(again.state.previous.output,initial);
 r.failure=true;
 await assert.rejects(again.rollback(),/KERNEL_INCOMPATIBLE/);
 assert.equal(again.publishedLast.output,m.publishedLast.output);
 r.failure=false;await again.rollback();
 assert.equal(again.publishedLast.output,initial);
 assert.equal(again.automation().enabled,false);
});

test('one scoring round during validation requires a new validated output and a stable recheck',async()=>{
 for(const unstable of [false,true]){
  const r=await setup(),{m,evidence}=r;
  const row=evidence.chain.ranking.targets[0],old=m.publishedLast;
  row.riskScore=2;
  const validated=[];
  m.validate=async config=>{
   validated.push(config);
   if(validated.length===1)row.riskScore=10;
   else if(unstable)row.riskScore=2;
  };
  if(unstable){
   await assert.rejects(m.run(),/PREVIEW_CHANGED/);
   assert.equal(m.publishedLast,old);
   assert.equal(r.publishes,1);
  }else{
   await m.run();
   assert.equal(m.automation().result,'published');
   assert.deepEqual(m.publishedLast.config,validated[1]);
   assert.equal(r.publishes,2);
  }
  assert.equal(validated.length,2);
  assert.notDeepEqual(...validated);
 }
});

test('automation holds last good YAML when collection stops, validation input changes or an upstream fails',async()=>{
 const r=await setup(),{m,evidence,data}=r;
 const old=m.publishedLast;
 evidence.healthy=false;await assert.rejects(m.run(),/EVIDENCE_UNAVAILABLE/);
 evidence.healthy=true;
 data.sources.s.templateError='TEMPLATE_SNAPSHOT_PENDING';
 data.sources.s.error='DOWNLOAD_HTTP';await assert.rejects(m.run(),/SOURCE_UNAVAILABLE/);
 data.sources.s.error=null;
 evidence.chain.ranking.targets[0].riskScore=10;
 m.validate=async()=>{data.sources.s.nodes[0].config.password='changed-during-check';};
 await assert.rejects(m.run(),/PREVIEW_CHANGED/);
 assert.equal(m.publishedLast,old);assert.equal(r.publishes,1);
 assert.doesNotMatch(JSON.stringify(m.status()),/changed-during-check|fixture-private/);
});

test('explicit verified snapshot fallback requires the same exits, fresh proofs and a download error only',async()=>{
 const r=await setup({verifiedOnly:true}),{m,data,evidence}=r;
 const {chain}=evidence,proof=chain.exits[0];
 data.sources.b.error='DOWNLOAD_HTTP';
 await assert.rejects(m.run(),/SOURCE_UNAVAILABLE/);
 await m.configureAutomation({enabled:true,intervalMinutes:2,verifiedSnapshot:true});
 const key=digest(['chain-link-v1','s','f2','b','b1']);
 chain.exits.push({...proof,key});
 r.at+=120000;
 await m.tick();assert.equal(m.publishedLast.selected.length,2);
 const safe=m.publishedLast;
 data.sources.b.error='EXPORT_KERNEL_INCOMPATIBLE';
 await assert.rejects(m.run(),/SOURCE_UNAVAILABLE/);
 data.sources.b.error='DOWNLOAD_TIMEOUT';
 data.sources.s.error='DOWNLOAD_HTTP';await assert.rejects(m.run(),/SOURCE_UNAVAILABLE/);
 data.sources.s.error=null;
 for(const exit of chain.exits)exit.ip='192.0.2.32';
 await assert.rejects(m.run(),/EXPORT_EXIT_CHANGED/);
 data.sources.b.error=null;
 await assert.rejects(m.run(),/EXPORT_EXIT_CHANGED/);
 r.at+=chain.settings.exitEveryMs;
 await assert.rejects(m.run(),/PREVIEW_BLOCKED/);
 assert.equal(m.publishedLast,safe);
});

test('snapshot exception cannot activate for non-strict or legacy exports or add unseen exits',async()=>{
 for(const opts of [{verifiedOnly:false},{routingMode:'fixed-paths',verifiedOnly:true},{verifiedOnly:true}]){
  const {m,data,evidence}=await setup(opts);
  await m.configureAutomation({enabled:true,intervalMinutes:2,verifiedSnapshot:true});
  data.sources.b.error='DOWNLOAD_HTTP';
  evidence.chain.exits.push({...evidence.chain.exits[0],key:digest(['chain-link-v1','s','f1','b','b2'])});
  await assert.rejects(m.run(),/SOURCE_UNAVAILABLE/);
 }
});

test('the first proof for an unchanged path pins its exit across restart without republishing',async()=>{
 const r=await setup(),{m,evidence}=r;
 const before=m.publishedLast;
 const proof={...evidence.chain.exits[0],key:digest(['chain-link-v1','s','f1','b','b2']),ip:'192.0.2.7'};
 evidence.chain.exits.push(proof);
 r.at+=60000;await m.tick();
 assert.equal(m.automation().result,'unchanged');
 assert.equal(m.publishedLast.exitPins.b2,proof.ip);
 assert.equal(m.publishedLast.at,before.at);
 assert.equal(m.publishedLast.output,before.output);
 assert.equal(m.state.previous,undefined);
 assert.equal(r.publishes,1);
 const again=await r.restart();
 proof.ip='192.0.2.8';
 await assert.rejects(again.run(),/EXIT_CHANGED/);
 assert.equal(again.publishedLast.output,before.output);
});

test('changing a source URL blocks automatic reuse of old credentials until that URL succeeds',async()=>{
 const {m,data}=await setup({verifiedOnly:true});
 await m.configureAutomation({enabled:true,intervalMinutes:2,verifiedSnapshot:true});
 const old=m.publishedLast,back=data.sources.b;
 back.pendingURL=true;
 await assert.rejects(m.run(),/SOURCE_UNAVAILABLE/);
 back.error='DOWNLOAD_HTTP';
 await assert.rejects(m.run(),/SOURCE_UNAVAILABLE/);
 assert.equal(m.publishedLast,old);
 back.pendingURL=false;back.error=null;await m.run();
 assert.equal(m.automation().result,'unchanged');
});
