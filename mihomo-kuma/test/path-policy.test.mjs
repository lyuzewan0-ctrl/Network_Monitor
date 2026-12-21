import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {digest} from '../core.mjs';
import {settings,selectExport} from '../export-selection.mjs';
import {buildExport} from '../export-template.mjs';
import {formatExport} from '../export-format.mjs';
import {validateExport} from '../export-validation.mjs';
import {kernelBinary} from '../kernel-policy.mjs';
import {DEFAULT_POLICY,policyWeight} from '../path-policy.mjs';
import {fixture,template,now} from './export-fixture.mjs';

function matrix(scores=[[3,0],[0,3],[1,null]]) {
  const {data,evidence}=fixture();
  const {chain}=evidence;
  chain.batch={fronts:[],backs:[],targets:[]};chain.ranking.targets=[];chain.exits=[];
  for(const [i,row] of scores.entries()){
    const frontKey='f'+(i+1);
    chain.batch.fronts.push(frontKey);
    for(const [j,riskScore] of row.entries()){
      const backKey='b'+(j+1),key=digest(['chain-link-v1','s',frontKey,'b',backKey]);
      if(!i)chain.batch.backs.push(backKey);
      const configVersion=digest(['v1','v1']),target={key,frontKey,backKey,configVersion};
      chain.batch.targets.push(target);
      chain.ranking.targets.push({...target,riskScore,samples:1300,coverage:{ratio:0.92},rankingEligible:riskScore!==null,
        currentVersion:{configVersion,state:'verified'}});
      const ip='192.0.2.'+(j+1);
      chain.exits.push({key,version:configVersion,verified:true,ip,at:now-1000,
        regionLookup:{nodeKey:key,configVersion,ip,queriedAt:now-1000,region:j?'DE':'US'}});
    }
  }
  const select=(opts={})=>selectExport(data,evidence,{routingMode:'per-back',scope:'pool',...opts},now);
  const build=(opts={},t,aliases)=>buildExport(data,select(opts),t,aliases);
  return {data,evidence,chain,select,build};
}
const smart={target:'concord',policy:{type:'smart'}};

test('policy validation is target-specific, applies to overrides and rejects malformed parameters',()=>{
  assert.equal(settings().target,'mihomo');
  assert.deepEqual(settings().policy,DEFAULT_POLICY);
  assert.throws(()=>settings({target:'invalid'}),/INVALID/);
  for(const policy of [null,[],{type:'smart'},{type:'relay'},{overrides:{b1:'smart'}},{overrides:[]},
    {url:'file:///secret'},{url:'http://a:b@localhost/test'},{url:'https://u:p@test/'},{url:'http://foo\\x'},
    {interval:0},{interval:1.5},{timeout:1},{tolerance:-1},{strategy:'random'},
    {minWeight:2},{maxWeight:Infinity},{weightStep:0.001},{weightStep:2},{weightStep:0.1234}]){
    assert.throws(()=>settings({policy}),/EXPORT_INVALID_SETTINGS/);
  }
  assert.equal(settings(smart).policy.type,'smart');
  assert.equal(settings({target:'concord',policy:{overrides:{b1:'smart'}}}).policy.overrides.b1,'smart');
});

test('each back gets its own scored list of full dialer paths with a stable master selector',()=>{
  const {build,data}=matrix();
  data.sources.b.nodes[1].config.port=19111;
  const {config,errors,policies,aliases}=build();
  assert.deepEqual(errors,[]);
  const [master,...rest]=config['proxy-groups'],auto=rest.pop(),groups=rest;
  assert.equal(master.name,'节点选择');
  assert.equal(auto.type,'url-test');
  assert.deepEqual(auto.proxies,groups.map(g=>g.name));
  assert.deepEqual(master.proxies,[...auto.proxies,auto.name]);
  assert.equal(master.type,'select');
  assert.equal(config.profile['store-selected'],true);
  assert.deepEqual(policies.map(g=>g.members.map(m=>m.id)),[
    ['f2::b1','f3::b1','f1::b1'],['f1::b2','f2::b2','f3::b2']
  ]);
  assert.deepEqual(policies.map(g=>g.members.map(m=>m.weight)),[[1.5,1,0.75],[1.5,0.75,0.5]]);
  for(const [i,g] of groups.entries()){
    assert.equal(g.type,'fallback');
    assert.equal(g.lazy,false);
    assert.equal(g['expected-status'],'204');
    assert.ok(!('policy-priority' in g));
    assert.deepEqual(g.proxies,policies[i].members.map(m=>m.name));
    for(const member of policies[i].members){
      const path=config.proxies.find(p=>p.name===member.name);
      assert.equal(path.port,i?19111:19000);
      assert.equal(path['dialer-proxy'],aliases['front:'+member.id.split('::')[0]]);
    }
  }
  assert.equal(new Set(groups.flatMap(g=>g.proxies)).size,6);
  assert.ok(!JSON.stringify(policies).includes('fixture-private'));
});

test('Smart priorities match each generated member exactly once despite duplicate or hostile display names',()=>{
  const {data,build}=matrix();
  for(const n of [...data.sources.s.nodes,...data.sources.b.nodes])n.name='相同 [名];.*:9 \\ ( )$';
  const {config,policies}=build(smart);
  for(const g of config['proxy-groups'].filter(g=>g.type==='smart')){
    const rules=g['policy-priority'].split(';');
    assert.equal(rules.length,g.proxies.length);
    assert.ok(rules.every(s=>/^\^[^;:]+\$:[\d.]+$/.test(s)));
    for(const member of policies.find(p=>p.name===g.name).members){
      const matched=rules.map(r=>r.split(':')).filter(([pattern])=>new RegExp(pattern).test(member.name));
      assert.equal(matched.length,1);
      assert.equal(Number(matched[0][1]),member.weight);
    }
  }
});

test('custom policy overrides leave manual selection free of checks and pass only relevant options',()=>{
  const {build}=matrix([[0,1,2],[1,2,3]]);
  const policy={type:'url-test',url:'http://localhost:1234/test',interval:15,timeout:2000,tolerance:123,
    strategy:'round-robin',overrides:{b1:'select',b3:'load-balance'}};
  for(const target of ['mihomo','concord']){
    const [,manual,url,load]=build({policy,target}).config['proxy-groups'];
    assert.deepEqual(Object.keys(manual),['name','type','proxies']);
    assert.equal(manual.type,'select');
    assert.equal(url.type,'url-test');
    assert.equal(url.tolerance,123);
    assert.equal(url.strategy,undefined);
    assert.equal(load.type,'load-balance');
    assert.equal(load.strategy,'round-robin');
    assert.equal(load.tolerance,undefined);
    for(const group of [url,load]){
      assert.equal(group.timeout,2000);
      assert.equal(group.interval,15);
      assert.equal(group.url,policy.url);
      assert.equal(group['expected-status'],undefined);
    }
  }
});

test('weights and aliases are stable under reordering but mirror monitor renames',()=>{
  const {data,build,chain}=matrix(),before=build(smart);
  for(const r of chain.ranking.targets)if(r.riskScore!==null){r.riskScore+=0.001;r.samples++;r.coverage.ratio=0.96;}
  chain.ranking.targets.reverse();chain.batch.targets.reverse();
  data.sources.b.nodes.reverse();data.sources.s.nodes.reverse();
  assert.deepEqual(build(smart).config,before.config);
  for(const n of [...data.sources.s.nodes,...data.sources.b.nodes])n.name='新名称';
  assert.deepEqual(build(smart,undefined,before.aliases).config['proxy-groups'].slice(1,3).map(g=>g.name.split(' · ')[0]),['新名称','新名称']);
  const previous=build(smart,undefined,before.aliases);
  chain.ranking.targets.find(r=>r.frontKey==='f2'&&r.backKey==='b1').riskScore=50;
  const after=build(smart,undefined,before.aliases);
  assert.deepEqual(after.config.proxies,previous.config.proxies);
  assert.deepEqual(after.config['proxy-groups'][0],previous.config['proxy-groups'][0]);
  assert.notDeepEqual(after.config['proxy-groups'][1],previous.config['proxy-groups'][1]);
  assert.deepEqual(after.config['proxy-groups'][2],previous.config['proxy-groups'][2]);
});

test('only current eligible evidence counts, and ordinary evidence for a new path is discounted',()=>{
  const {evidence,chain,select}=matrix([[0],[0],[0]]);
  chain.ranking.targets[0].currentVersion.state='pending';
  chain.ranking.targets[1].configVersion='old';
  chain.ranking.targets[2].rankingEligible=false;
  evidence.ordinary.push({key:'f4',configVersion:'v1',active:true,riskScore:0,rankingEligible:true,samples:1400});
  const rows=select({scope:'pool-first',backLimit:1}).selected;
  assert.equal(rows.length,4);
  assert.ok(rows.filter(r=>r.pairMonitored).every(r=>r.policyWeight===0.5&&r.policyScore===null));
  assert.equal(rows.find(r=>r.frontKey==='f4').policyWeight,1);
  assert.equal(policyWeight(1e8,DEFAULT_POLICY),0.5);
  assert.equal(policyWeight(null,DEFAULT_POLICY),0.5);
  assert.equal(policyWeight(0,{...DEFAULT_POLICY,weightStep:0.75}),1.5);
  assert.equal(policyWeight(0,{...DEFAULT_POLICY,weightStep:1},'front'),1);
});

test('per-exit quotas prefer stable paths, keep redundancy and spread scarce slots across exits',()=>{
  const {select}=matrix([[3,1],[0,2]]);
  assert.equal(select().selected.length,4);
  assert.deepEqual(select({pairLimit:2}).selected.map(r=>r.id),['f2::b1','f1::b2']);
  assert.deepEqual(select({pairLimit:1,pinPairs:['f1::b1']}).selected.map(r=>r.id),['f1::b1']);
  assert.ok(select({pairLimit:1}).warnings.some(w=>w.includes('无法切换')));
  const assigned=select({frontLimit:1,backLimit:1});
  assert.equal(assigned.selected[0].id,'f2::b1');
});

test('source and node exclusions apply even outside the monitored matrix, including retrospective proof gaps',()=>{
  const {select,evidence,chain}=matrix([[1],[0]]);
  const rule={scope:'node',targets:['b2'],startAt:now-500,endAt:null};
  evidence.exclusions=[rule];
  assert.ok(!select({scope:'pool-first'}).selected.some(r=>r.backKey==='b2'));
  assert.ok(select({pinPairs:['f3::b2']}).errors.length);
  rule.scope='source';rule.targets=['b'];
  assert.equal(select().selected.length,0);
  rule.endAt=now-100;
  assert.equal(select({verifiedOnly:true}).selected.length,0);
  assert.equal(select().selected.length,2);
  assert.equal(select().selected[0].region,'未知');
  rule.scope='node';rule.targets=[chain.batch.targets[1].key];rule.endAt=null;
  assert.deepEqual(select().selected.map(r=>r.id),['f1::b1']);
});

test('templates reference back groups only, regions need complete proof and conflicting verified IPs block release',()=>{
  const {build,select,chain}=matrix([[1,2],[2,3]]);
  const t=template();
  const {config,policies,errors}=build(smart,t);
  assert.deepEqual(errors,[]);
  const group=(c,name)=>c['proxy-groups'].find(g=>g.name===name);
  assert.deepEqual(group(config,'美国').proxies,[policies[0].name]);
  assert.ok(policies.every(g=>group(config,'业务').proxies.includes(g.name)));
  chain.exits[0].verified=false;
  assert.deepEqual(group(build(smart,t).config,'美国').proxies,['链式出口']);
  assert.equal(select({verifiedOnly:true}).selected.length,3);
  chain.exits[0].verified=true;chain.exits[0].ip='192.0.2.33';
  assert.ok(select().errors.some(e=>e.includes('多个有效出口 IP')));
  assert.ok(!select({routingMode:'fixed-paths'}).errors.length);
});

for(const target of ['mihomo','concord']){
  test(target+' validates a full 9×5 matrix with mixed per-exit policies, duplicate names and business rules',
    {skip:!existsSync(kernelBinary(target))},async()=>{
      const scores=Array.from({length:9},(_,i)=>Array.from({length:5},(_,j)=>i*j/10));
      const {data,select,chain}=matrix(scores);
      for(const [source,keys] of [[data.sources.s,chain.batch.fronts],[data.sources.b,chain.batch.backs]]){
        const base=source.nodes[0];
        source.nodes=keys.map(key=>({...base,key,name:'🇭🇰 同名 #1; [出口]: special'}));
      }
      const overrides={b1:'select',b2:'url-test',b3:'load-balance',b4:'fallback'};
      const selection=select({target,policy:{type:target==='concord'?'smart':'fallback',overrides}});
      const {config,errors,policies}=buildExport(data,selection,template());
      assert.deepEqual([...selection.errors,...errors],[]);
      assert.equal(policies.length,5);
      assert.ok(policies.every(p=>p.members.length===9));
      assert.equal(config.proxies.length,54);
      const raw=Buffer.from(formatExport(config,selection.settings,selection.counts));
      await validateExport(config,tmpdir(),{target,raw});
    });
}
