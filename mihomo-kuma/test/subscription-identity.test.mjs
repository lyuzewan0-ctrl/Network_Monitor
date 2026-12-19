import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcile,exportConfig} from '../subscription-model.mjs';
import {SubscriptionManager} from '../subscription-manager.mjs';

const day=86400000;
const proxy=(name,password)=>({type:'trojan',server:'private.example.test',port:443,name,password});
const source={id:'demo',name:'Demo',enabled:true,kind:'front'};
function refresh(previous,proxies,at,extra={}){
 const doc={proxies,...extra};
 const result=reconcile(previous,doc,at);
 return {...previous,...result,doc};
}
const keys=s=>Object.fromEntries(s.nodes.map(n=>[n.name,n.key]));

test('exact connections take precedence over a credential change and a reused display name in any order',()=>{
 const original=refresh(source,[proxy('A','one'),proxy('B','two')],1);
 const next=[proxy('A','three'),proxy('C','one'),proxy('B','two')];
 for(const order of [next,[...next].reverse()]){
  const s=refresh(original,order,2);
  assert.equal(keys(s).C,keys(original).A);
  assert.equal(keys(s).B,keys(original).B);
  assert.ok(!Object.values(keys(original)).includes(keys(s).A));
  assert.equal(s.stats.added,1);
  assert.equal(s.stats.renamed,1);
  assert.equal(s.stats.changed,0);
  assert.equal(s.stats.removed,0);
 }
});

test('equal connections preserve named matches first and never guess among ambiguous aliases',()=>{
 const original=refresh(source,[proxy('A','same'),proxy('B','same')],1);
 const s=refresh(original,[proxy('C','same'),proxy('A','same')],2);
 assert.deepEqual(keys(s),{C:keys(original).B,A:keys(original).A});
 const ambiguous=refresh(original,[proxy('C','same'),proxy('D','same')],3);
 assert.equal(ambiguous.stats.added,2);
 assert.equal(ambiguous.stats.removed,2);
 assert.equal(new Set([...original.nodes,...ambiguous.nodes].map(n=>n.key)).size,4);
 const expanded=refresh(refresh(source,[proxy('A','same')],1),[proxy('B','same'),proxy('A','same')],2);
 assert.equal(expanded.nodes[1].firstSeen,1);
 assert.equal(expanded.nodes[0].firstSeen,2);
 const oneGone=refresh(original,[proxy('A','same')],2);
 const renamed=refresh(oneGone,[proxy('C','same')],3);
 assert.ok(!Object.values(keys(original)).includes(keys(renamed).C));
 assert.equal(renamed.retiredIdentities.length,2);
});

test('a short disappearance retains encrypted-library identity and migrated path metadata without storing old credentials',()=>{
 const survivor=proxy('B','second'),before=refresh(source,[proxy('secret label','very private value'),survivor],1);
 const a=before.nodes[0];
 Object.assign(a,{chainKey:'legacy-front',chainSourceId:'legacy-source',chainVersion:'v1',
  chainConfig:a.config,chainVersionSince:1,chainObservationVersions:['v1']});
 const missing=refresh(before,[survivor],2);
 assert.equal(missing.stats.removed,1);
 assert.equal(missing.retiredIdentities.length,1);
 assert.doesNotMatch(JSON.stringify(missing.retiredIdentities),/secret label|very private value|private\.example|password|trojan/);
 assert.equal(exportConfig({sources:{demo:missing}}).proxies.length,1);
 const restarted=JSON.parse(JSON.stringify(refresh(missing,[survivor],day)));
 const restored=refresh(restarted,[survivor,proxy('renamed','very private value')],2*day);
 const b=restored.nodes[1];
 for(const k of ['key','configVersion','versionSince','observationVersion','observationVersions',
  'chainKey','chainSourceId','chainVersion','chainVersionSince','chainObservationVersions','firstSeen'])
  assert.deepEqual(b[k],a[k],k);
 assert.equal(b.chainConfig.name,'renamed');
 assert.equal(restored.retiredIdentities.length,0);
 assert.equal(restored.stats.added,1);
 assert.equal(restored.stats.removed,0);
});

test('legacy active nodes recover a missing environment digest from the previous snapshot on restart',()=>{
 const proxies=[proxy('A','one')];
 const legacy=refresh(source,proxies,1,{dns:{nameserver:['192.0.2.1']}});
 delete legacy.nodes[0].environment;
 delete legacy.nodes[0].observationVersion;
 const restarted=JSON.parse(JSON.stringify(legacy));
 const same=refresh(restarted,proxies,2,{dns:legacy.doc.dns});
 assert.equal(same.nodes[0].configVersion,legacy.nodes[0].configVersion);
 assert.equal(same.stats.changed,0);
 const changed=refresh(restarted,proxies,2,{dns:{nameserver:['192.0.2.2']}});
 assert.equal(changed.nodes[0].key,legacy.nodes[0].key);
 assert.notEqual(changed.nodes[0].configVersion,legacy.nodes[0].configVersion);
 assert.equal(changed.nodes[0].versionSince,2);
 assert.equal(changed.stats.changed,1);
 assert.deepEqual(changed.nodes[0].observationVersions,[changed.nodes[0].configVersion]);
 // First-time imports with no prior profile retain their original exact version.
 const imported=refresh({...restarted,doc:undefined},proxies,2);
 assert.equal(imported.nodes[0].configVersion,legacy.nodes[0].configVersion);
});

test('a removed key cannot be reused by anchor alone, after expiry, or to mask a DNS change',()=>{
 const survivor={...proxy('B','second'),port:444};
 const before=refresh(source,[proxy('A','one'),survivor],1);
 // Older migrated snapshots may lack an explicit environment/observation digest.
 delete before.nodes[0].environment;
 delete before.nodes[0].observationVersion;
 const missing=refresh(before,[survivor],2);
 const changed=refresh(missing,[proxy('A','three'),survivor],3);
 assert.notEqual(keys(changed).A,keys(before).A);
 const expired=refresh(missing,[proxy('A','one'),survivor],2+30*day);
 assert.notEqual(keys(expired).A,keys(before).A);
 assert.equal(expired.retiredIdentities.length,0);
 const dnsChange=refresh(missing,[proxy('A','one'),survivor],3,{dns:{enable:true}});
 assert.equal(keys(dnsChange).A,keys(before).A);
 assert.notEqual(dnsChange.nodes[0].configVersion,before.nodes[0].configVersion);
 assert.deepEqual(dnsChange.nodes[0].observationVersions,[dnsChange.nodes[0].configVersion]);
});

test('retired identities remain bounded per source and expire from removal, independent of intervening revisions',()=>{
 const previous=refresh(source,[proxy('A','one'),proxy('B','two')],1);
 previous.retiredIdentities=Array.from({length:10000},(_,i)=>({at:1,sig:'signature'+i,nameHash:'a',node:{key:'old'+i}}));
 const removed=refresh(previous,[proxy('B','two')],2);
 assert.equal(removed.retiredIdentities.length,10000);
 assert.equal(removed.retiredIdentities[0].node.key,keys(previous).A);
 const expired=refresh(removed,[proxy('B','two')],1+30*day);
 assert.equal(expired.retiredIdentities.length,1);
});

test('failed source validation cannot retire nodes, and a successful restoration survives a service restart',async()=>{
 let now=10,proxies=[proxy('A','one'),proxy('B','two')],reject=false;
 let saved={revision:0,sources:{demo:{...source,url:'https://example.test/feed',intervalMs:60000,nodes:[]}}};
 const vault={read:async()=>structuredClone(saved),write:async next=>{saved=structuredClone(next);}};
 const start=async()=>{
  const manager=await new SubscriptionManager('',{
   vault,clock:()=>now,fetch:async()=>Buffer.from(JSON.stringify({proxies})),
   readKernel:async()=>'mihomo',validate:async()=>{if(reject)throw Error('CORE_INVALID');}
  }).init();
  manager.writeExport=async()=>{};
  return manager;
 };
 const manager=await start();
 await manager.tick();
 const original=keys(saved.sources.demo);
 proxies=[proxy('B','two')];
 now+=60000;reject=true;
 await manager.tick();
 assert.deepEqual(keys(saved.sources.demo),original);
 assert.equal(saved.sources.demo.retiredIdentities.length,0);
 now+=60000;reject=false;
 await manager.tick();
 assert.equal(saved.sources.demo.retiredIdentities.length,1);
 assert.ok(!JSON.stringify(manager.report()).includes(original.A));
 const restarted=await start();
 proxies.push(proxy('C','one'));
 now+=60000;
 await restarted.tick();
 assert.deepEqual(keys(saved.sources.demo),{B:original.B,C:original.A});
 assert.equal(saved.sources.demo.retiredIdentities.length,0);
});
