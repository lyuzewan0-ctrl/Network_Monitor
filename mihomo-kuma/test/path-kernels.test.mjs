import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {digest} from '../core.mjs';
import {kernelBinary} from '../kernel-policy.mjs';
import {startInstance} from '../geo-instance.mjs';
import {selectExport} from '../export-selection.mjs';
import {buildExport} from '../export-template.mjs';
import {adaptExport,validateExport} from '../export-validation.mjs';
import {formatExport} from '../export-format.mjs';
import {yaml} from '../subscription-model.mjs';
import {fixture,now} from './export-fixture.mjs';
import {applyScene} from '../export-scenes.mjs';
import {pathFixture} from './path-wire-fixture.mjs';

async function exportedProfile(target,type,{fronts,back,url},equalRisk) {
  const {data,evidence}=fixture();
  const chain=evidence.chain;
  data.sources.s.nodes=fronts.map((front,i)=>({...data.sources.s.nodes[i],config:front.config}));
  data.sources.b.nodes=[{...data.sources.b.nodes[0],config:back.config}];
  const second={...chain.batch.targets[0],frontKey:'f2',key:digest(['chain-link-v1','s','f2','b','b1'])};
  chain.batch.targets.push(second);
  chain.ranking.targets=chain.batch.targets.map((path,i)=>({
    ...path,coverage:{ratio:1},samples:1440,rankingEligible:true,riskScore:i&&!equalRisk?100:0,
  }));
  const selection=selectExport(data,evidence,{
    target,routingMode:'per-back',scope:'pool',
    policy:{type,url,interval:1,timeout:2000,tolerance:0,strategy:'round-robin',minWeight:0.5,maxWeight:2.5},
  },now);
  assert.deepEqual(selection.errors,[]);
  const built=buildExport(data,selection);
  assert.deepEqual(built.errors,[]);
  if(type==='fallback'){
    applyScene(built,{...selection.settings,scene:'fixed',fixedBack:'b1',dnsMode:'default'},selection.selected);
    assert.deepEqual(built.errors,[]);
    assert.ok(!JSON.stringify(built.config['proxy-groups']).includes('DIRECT'));
  }
  const {config}=adaptExport(built.config,target);
  const raw=formatExport(config,selection.settings,selection.counts);
  await validateExport(config,import.meta.dirname,{target,raw,assetRoots:[]});
  const profile=yaml.parse(raw);
  const [policy]=built.policies;
  assert.equal(policy.type,type);
  assert.deepEqual(policy.members.map(member=>member.id),['f1::b1','f2::b1']);
  return {profile,policy};
}

async function until(check,description) {
  const end=Date.now()+10000;
  do {
    if(await check())return;
    await sleep(100);
  } while(Date.now()<end);
  assert.fail('Timed out waiting for '+description);
}

const types={select:'Selector',fallback:'Fallback','url-test':'URLTest','load-balance':'LoadBalance',smart:'Smart'};
function testRoute(kernel,type,equalRisk=false){
  const label=kernel+' per-back '+type+(equalRisk?' (equal risk)':'');
  test(label+' sends traffic through both hops of each selected path',
    {skip:!existsSync(kernelBinary(kernel)),timeout:45000},async t=>{
      const wire=await pathFixture(t);
      const {profile,policy}=await exportedProfile(kernel,type,wire,equalRisk);
      const [first,second]=wire.fronts;
      // Hold member order and delays fixed. URL-Test and equally weighted
      // Smart choose f2. Increasing only f2's historical risk should favor f1.
      if(type==='url-test'||type==='smart'){
        first.delay=320;
        second.delay=140;
      }
      const core=await startInstance(profile,{kernel});
      try {
        const lookup=name=>core.get('/proxies/'+encodeURIComponent(name));
        const group=()=>lookup(policy.name);
        const paths=policy.members.map(m=>m.name);
        if(type!=='select'){
          // Wait for both health results before consulting the group. An
          // earlier read can cache the first path before either probe ends.
          await until(async()=>{
            const items=await Promise.all(paths.map(lookup));
            return items.every(item=>item.history.at(-1)?.delay>0);
          },'healthy two-hop routes');
          assert.deepEqual(new Set(wire.health),new Set(['f1/b1','f2/b1']));
        }
        const live=await group();
        assert.equal(live.type,types[type]);
        assert.deepEqual(live.all,paths);
        if(type==='load-balance'){
          const a=await wire.request(core),b=await wire.request(core);
          assert.deepEqual(new Set([a,b]),new Set(['f1/b1','f2/b1']));
        }else{
          const index=type==='url-test'||equalRisk?1:0;
          if(type==='smart')assert.deepEqual(policy.members.map(m=>m.weight),[2.5,equalRisk?2.5:0.5]);
          await until(async()=>(await group()).now===paths[index],'selected route');
          assert.equal(await wire.request(core),index?'f2/b1':'f1/b1');
        }
        if(type==='fallback'){
          first.disabled=true;
          await until(async()=>first.blocked>0&&(await group()).now===paths[1],'failover');
          assert.equal(await wire.request(core),'f2/b1');
          second.disabled=true;
          const failed=await wire.request(core).catch(()=>null);
          assert.ok(failed===null||/^HTTP (5|4)/.test(failed),'both paths down must not route directly');
          assert.ok(second.blocked>0);
          second.disabled=false;
          first.disabled=false;
          await until(async()=>(await group()).now===paths[0],'failback');
          assert.equal(await wire.request(core),'f1/b1');
        }
        assert.deepEqual(wire.unexpected,[]);
      }finally{await core.close();}
    });
}
for(const kernel of ['mihomo','concord']){
  for(const type of Object.keys(types)){
    if(type!=='smart'||kernel==='concord')testRoute(kernel,type);
  }
}
testRoute('concord','smart',true);
