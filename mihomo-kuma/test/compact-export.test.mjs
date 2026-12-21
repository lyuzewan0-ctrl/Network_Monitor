import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,now} from './export-fixture.mjs';
import {buildExport} from '../export-template.mjs';
import {selectExport} from '../export-selection.mjs';
import {ExportManager} from '../export-manager.mjs';
import {resolveChoice} from '../chain-follow.mjs';
import {preferences,trackChoice} from '../chain-preferences.mjs';
import {treeSettings,treeBasis} from '../chain-tree.mjs';
import {startingPlan} from '../stability-web/tree-plan.mjs';
import {pathSuffix} from '../path-policy.mjs';

const options={target:'concord',routingMode:'per-back',policy:{type:'smart'}};
const picker='🛰 Route',auto='Best',first='Webshare b2a9bad573',second='Webshare d4526df6b9';
function sample(){
 const {data,evidence}=fixture(),backs=data.sources.b.nodes;
 backs[0].name=first;backs[1].name=second;
 data.sources.s.nodes[0].name='香港02';
 const doc={proxies:[{name:'seed'}],'proxy-groups':[
  {name:picker,type:'select',proxies:[auto,'seed']},
  {name:auto,type:'url-test',proxies:['seed'],url:'https://example.org',interval:600},
  {name:'其他',type:'select',proxies:['DIRECT',picker]}],rules:['MATCH,其他']};
 const build=()=>buildExport(data,selectExport(data,evidence,options,now),{doc});
 return {data,evidence,backs,doc,build};
}
function controller(config){
 return Object.fromEntries(config['proxy-groups'].map(g=>[g.name,{type:g.type,all:g.proxies,now:g.proxies[0]}]));
}
test('template preserves business groups in order, with direct short exits and no orphan selector',()=>{
 const {build,doc}=sample();
 const {config,errors,aliases}=build();
 assert.deepEqual(errors,[]);
 assert.deepEqual(config['proxy-groups'].map(g=>g.name),[picker,auto,'其他',first,second,'后置 b3']);
 assert.deepEqual(config.rules,doc.rules);
 assert.equal(aliases['pair:f1::b1'],'香港02 · b2a9');
 assert.ok(config['proxy-groups'][0].proxies.includes(first));
 assert.ok(config['proxy-groups'][1].proxies.includes(second));
 assert.ok(!JSON.stringify(config).includes('链式出口'));
});
test('master is generated only for a real fallback reference, including DNS, provider and sub-rule routes',()=>{
 for(const modify of [
  doc=>{doc.dns={nameserver:['https://example.org/dns-query#seed']};},
  doc=>{doc['sub-rules']={sub:['MATCH,seed']};},
  doc=>{doc['rule-providers']={r:{type:'inline',proxy:'seed'}};},
  doc=>{doc.rules=['MATCH,GLOBAL'];},
  doc=>{doc['proxy-groups'].push({name:'空组',type:'select',proxies:[]});}
 ]){
  const {build,doc}=sample();modify(doc);
  const {config,errors}=build();assert.deepEqual(errors,[]);
  assert.equal(config['proxy-groups'].filter(g=>g.name==='链式出口').length,1);
  assert.equal(JSON.stringify(config).split('链式出口').length,3);
 }
});
test('colliding Webshare tags extend only as needed and duplicate exits remain unambiguous',()=>{
 const {build,backs}=sample();
 backs[1].name='Webshare b2a9cdef01';
 const a=build().aliases;
 assert.equal(a['pair:f1::b1'],'香港02 · b2a9b');
 assert.equal(a['pair:f1::b2'],'香港02 · b2a9c');
 backs[1].name=first;
 const {config,aliases}=build();
 const proxies=controller(config);
 for(const key of ['b1','b2']){
  proxies[picker].now=aliases['exit:'+key];
  assert.equal(resolveChoice(proxies,backs,picker).key,key);
 }
});
test('follow MATCH through a wrapper, an arbitrary selector and URLTest, without inferring from names',()=>{
 const {build,backs}=sample(),p=controller(build().config);
 p['其他'].now=picker;p[auto].now=second;
 p['节点选择']={type:'Selector',all:[first,second],now:first};
 assert.equal(resolveChoice(p,backs,'','其他').key,'b2');
 assert.equal(resolveChoice(p,backs).key,'b2');
 assert.equal(resolveChoice(p,backs,'节点选择','其他').key,'b1');
 assert.equal(resolveChoice(p,backs,'missing','其他').key,null);
 assert.equal(resolveChoice(p,backs,'','DIRECT').key,null);
 p['其他'].now='DIRECT';
 assert.equal(resolveChoice(p,backs,'','其他').key,null);
 p[auto].all.push(picker);p[auto].now=picker;
 assert.equal(resolveChoice(p,backs,picker).key,null);
 p[auto].now='missing';
 assert.equal(resolveChoice(p,backs,picker).key,null);
 delete p['其他'];delete p[auto];p[picker]={...p['节点选择']};
 assert.equal(resolveChoice(p,backs).key,null);
 p[first].all=['arbitrary'];assert.equal(resolveChoice(p,backs,picker).key,null);
});
test('manual follow persists in both settings editors and resets the observation clock when its source changes',()=>{
 const {backs}=sample(),pref={client:'flclash',followGroup:picker,enabled:true,budget:2};
 const s={settings:{},fronts:[],backs};
 const groups=[{key:'b1',count:2,pinned:false,locked:[]}];
 const saved=treeSettings({...pref,groups,basis:treeBasis(s)},s);
 assert.equal(startingPlan({settings:{preferences:saved},tree:{groups}}).followGroup,picker);
 assert.equal(preferences(pref,backs).followGroup,picker);
 assert.throws(()=>preferences({...pref,followGroup:[]},backs),/INVALID_CHAIN_SETTINGS/);
 const choice={client:'flclash',key:'b1',status:'observing'};
 const before=trackChoice(null,choice,now);
 const after=trackChoice(before,{...choice,requested:picker},now+60000);
 assert.equal(after.since,now+60000);
});
test('old automatic releases keep their original names until manual migration',async()=>{
 const {data,evidence}=sample();evidence.healthy=true;
 const m=await new ExportManager('.',{target:'concord',clock:()=>now,library:()=>data,evidence:()=>evidence,
  vault:{read:async()=>({}),write:async()=>{}},publish:async()=>{},validate:async()=>{}}).init();
 await m.draft({settings:options});
 await m.generate((await m.prepare()).public.token);
 await m.configureAutomation({enabled:true,intervalMinutes:1});
 const suffix=pathSuffix('exit:b1');
 m.state.last.aliases['exit:b1']='出口｜'+first+suffix;
 await m.run();
 const old=m.publishedLast;
 assert.ok(old.output.includes(first+suffix));
 await m.run();assert.equal(m.publishedLast,old);
 const p=(await m.prepare()).public;
 assert.equal(p.policies[0].name,first);
 assert.match(p.warnings.join(),/手动发布/);
 await m.generate(p.token);
 await m.run();
 assert.ok(!m.publishedLast.output.includes(first+suffix));
 assert.equal(m.publishedLast.aliases['exit:b1'],first);
});
