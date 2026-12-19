import test from 'node:test';
import assert from 'node:assert/strict';
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {Geolocation,geoState,regionDetails,WEEK} from '../geolocation.mjs';
import {buildConfig,isolatedDNS} from '../geo-source.mjs';
import {safeFailure} from '../geo-errors.mjs';
async function fixture(t){
  const store=new StabilityStore(':memory:'),r=new Rotation(store),now=1800000000000;
  const nodes=Array.from({length:48},(_,i)=>({key:'key-'+i,id:'id-'+i,name:'无地区字样 '+i,region:i%2?'JP':'US'}));
  store.start(now);r.sync({profile:'p',nodes},[],now);await r.apply(()=>{},()=>now);
  const geo=new Geolocation(store);t.after(()=>store.close());return {store,r,nodes,geo,now};
}
test('batch preview includes candidates absent from statistics; atomic set/clear, stale preview and foreign profile rejected',async t=>{
  const f=await fixture(t),before=JSON.stringify(f.r.state()),keys=['key-0','key-46'];
  const p=f.geo.previewOverride({keys,region:'HK'},f.now);assert.equal(p.rows[1].role,'candidate');assert.equal(p.regions.find(r=>r.region==='HK').after,1);
  assert.deepEqual(geoState(f.store).overrides,{});assert.equal(JSON.stringify(f.r.state()),before);
  f.geo.configure({overrides:{keys,region:'HK',token:p.token}},f.now);assert.equal(geoState(f.store).overrides['key-46'],'HK');
  assert.throws(()=>f.geo.configure({overrides:{keys,region:'HK',token:p.token}},f.now),/GEO_PREVIEW_CHANGED/);
  const clear=f.geo.previewOverride({keys,region:null},f.now);f.geo.configure({overrides:{keys,region:null,token:clear.token}},f.now);assert.deepEqual(geoState(f.store).overrides,{});
  assert.throws(()=>f.geo.previewOverride({keys:['foreign'],region:'JP'}),/INVALID_GEO_REQUEST/);
  const s=f.r.state();s.pending={id:'test'};f.r.save(s);assert.throws(()=>f.geo.configure({overrides:{keys,region:'HK',token:p.token}}),/ROTATION_APPLYING/);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM records').get().n,0);
});
test('queue deduplicates active and candidates, throttles retries, discards stale-profile queue on restart',async t=>{
  const f=await fixture(t);f.geo.configure({enabled:true},f.now);
  assert.deepEqual(f.geo.request(['key-0','key-0','key-46'],f.now),{queued:2,added:2,duplicate:0,throttled:0});
  assert.equal(f.geo.request(['key-0'],f.now).duplicate,1);
  const deps={now:()=>f.now,token:async()=>null,resolveNode:async()=>{throw Error('unexpected');}};
  await f.geo.tick(deps);assert.equal(f.geo.request(['key-0'],f.now+1).throttled,1);
  const s=f.r.state();s.currentProfile='other';s.profiles.other={nodes:{},active:{},queue:[]};f.r.save(s);
  await new Geolocation(f.store).tick(deps);assert.deepEqual(geoState(f.store).jobs,[]);
});
test('safe structured stages distinguish no-history and retained-history failures, expire by verification time',async t=>{
  const f=await fixture(t),g=geoState(f.store);g.useLookup=true;
  g.results['key-0']={error:'tun_interference',failure:{operation:'exit_ip',message:'secret'}};
  g.results['key-1']={error:'http_rate_limited',valid:{nodeKey:'key-1',sourceId:null,configVersion:'id-1',source:'fixture',ip:'192.0.2.1',region:'HK',queriedAt:f.now,verifiedAt:f.now}};
  const a=regionDetails(f.nodes[0],g,f.now),b=regionDetails(f.nodes[1],g,f.now);
  assert.equal(a.lookup.status,'failed_empty');assert.equal(a.lookup.failure.stage,'isolation');assert.ok(!JSON.stringify(a).includes('secret'));
  assert.equal(b.lookup.status,'failed_history');assert.equal(b.effectiveRegion,'HK');g.results['key-1'].error='tun_interference';assert.equal(regionDetails(f.nodes[1],g,f.now).effectiveRegion,'JP');
  delete g.results['key-1'].error;g.results['key-1'].valid.verifiedAt=f.now-WEEK;assert.equal(regionDetails(f.nodes[1],g,f.now).lookup.stale,true);
  assert.equal(safeFailure(Error('Bearer secret')).message,'查询未完成');
});
const dns={enable:true,nameserver:['https://dns.example.test/dns-query'],'default-nameserver':['1.1.1.1']};
test('compiled config keeps target credentials and selector dialer closure, disables all unrelated activity',()=>{
  const doc={dns,proxies:[{name:'target',type:'http',server:'192.0.2.1',port:80,password:'fixture-only','dialer-proxy':'chain'},{name:'up',type:'socks5',server:'192.0.2.2',port:1080},
    {name:'unused',type:'hysteria2',server:'192.0.2.3',port:443}], 'proxy-groups':[{name:'chain',type:'select',proxies:['up','unused']}]};
  const live={proxies:{target:{id:'t',type:'Http','dialer-proxy':'chain'},chain:{id:'g',type:'Selector',now:'up'},up:{id:'u',type:'Socks5'}}};
  const b=buildConfig(doc,{name:'target'},live,{});assert.deepEqual(b.config.proxies.map(p=>p.name),['up','target']);assert.deepEqual(b.config['proxy-groups'][0].proxies,['up']);
  assert.equal(b.config.proxies[1].password,'fixture-only');assert.equal(b.config.dns.listen,'');assert.equal(b.config.tun.enable,false);assert.equal(b.config['geo-auto-update'],false);assert.deepEqual(b.config.rules,['MATCH,target']);
  doc['proxy-groups'][0].type='url-test';assert.throws(()=>buildConfig(doc,{name:'target'},live,{}),/chain_unsupported/);
  doc['proxy-groups'][0].type='select';live.proxies.chain.now='target';assert.throws(()=>buildConfig(doc,{name:'target'},live,{}),/chain_unsupported/);
});
test('subscription overrides preserved natively in inline-only provider, unsupported DNS and providers fail closed',()=>{
  const doc={dns},live={proxies:{renamed:{id:'t',type:'Http','provider-name':'sub'}}};
  const providers={sub:{type:'http',url:'https://secret-subscription',payload:[{name:'raw',type:'http',server:'192.0.2.1',port:80}],override:{'additional-prefix':'renamed','skip-cert-verify':false}}};
  const b=buildConfig(doc,{name:'renamed'},live,providers);assert.equal(b.config['proxy-providers'].sub.type,'inline');assert.equal(b.config['proxy-providers'].sub['health-check'].enable,false);
  assert.ok(!JSON.stringify(b.config).includes('secret-subscription'));assert.deepEqual(b.config['proxy-providers'].sub.override,providers.sub.override);
  providers.sub.override['override-expr']=['.name = "x"'];assert.throws(()=>buildConfig(doc,{name:'renamed'},live,providers),/provider_unverified/);
  for(const change of [{'nameserver-policy':{}},{nameserver:['https://dns.example#group']},{nameserver:['system']},{nameserver:['http://127.0.0.1/dns']}])assert.throws(()=>isolatedDNS({...dns,...change}),/dns_unsupported/);
});
