import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {QualityStore} from '../quality-store.mjs';
import {QualityService} from '../quality-service.mjs';
import {downloads} from '../quality-data.mjs';
import {defaults,cloudflare,ovh,sites,addresses,forSource,MiB,validate} from '../quality-model.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {measurements} from '../rule-quality.mjs';
import {downloadEvidence} from '../export-filter.mjs';

const sources=['ssone','魔戒','edge_tunnel','other','back'].map((name,i)=>({id:'s'+i,name,kind:i===4?'back':'front'}));
const nodes=sources.map(({id},i)=>{
  const kind=i===4?'chain':'ordinary',key='n'+i;
  return {key,name:key,id:kind+':'+key,kind,online:true,configVersion:'v1',
    ...i===4?{backKey:'back',sourceIds:['s2','s2',id],sourceId:'composite'}:{sourceId:id}};
});
const success={bytes:MiB,elapsed:1000,mbps:12,reason:'LIMIT'};
const alt='https://example.org/other.bin';
const now=Date.now()+60000;
function directory(t){
  const dir=mkdtempSync(join(tmpdir(),'nm-policy-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'quality.sqlite');
}

test('cross rotation and cold starts use the final source, preserving pool timing and one shared budget',async t=>{
  const q=new QualityStore(':memory:',undefined,sources);
  const c=q.settings().config;
  c.sampleMiB=1;c.dailyMiB=10;c.pool.perRun=5;c.concurrency=2;
  q.save(c,0,now);
  let time=now;
  const seen=new Map(nodes.map(n=>[n.id,[]]));
  const service=new QualityService(q,null,{clock:()=>time,candidates:async()=>nodes,
    sample:async(n,c)=>{seen.get(n.id).push(c.url);return success;}});
  t.after(()=>service.close());
  for(let i=0;i<3;i++){
    service.tick();await service.running;
    assert.equal(q.latest('@pool').steps[1].tested,i===2?0:5);
    assert.equal(q.latest('@pool').steps[1].budget,i===2?5:0);
    time+=900000;
  }
  assert.equal(q.used(time),10*MiB);
  for(const n of nodes){
    const urls=seen.get(n.id);
    if(n.sourceId==='s2')assert.deepEqual(urls,[ovh,ovh]);
    else assert.deepEqual(urls.sort(),[cloudflare,ovh].sort());
  }
  c.overrides.push({id:'s4',inherit:false,...sites(alt)});
  c.dailyMiB=15;
  q.save(c,1,time);
  service.tick();await service.running;
  assert.equal(seen.get('chain:n4').at(-1),alt);
  assert.equal(seen.get('ordinary:n2').at(-1),ovh);
  assert.equal(q.used(time),15*MiB);
  assert.equal(q.latest('standard'),undefined);
});

test('per-exit epoch isolates A/B/A, custom rules, export filters and as-of daily history',t=>{
  let q,store;
  t.after(()=>{q?.close();store?.close();});
  const file=directory(t);
  q=new QualityStore(file,undefined,sources);store=new StabilityStore(':memory:');
  store.qualityDb=q.db;
  const c=q.settings().config;
  const edge=nodes[2],chain=nodes[4],global=nodes[3],fixed=nodes[0];
  let run=0;
  const put=(n,at,result)=>q.finish(q.reserve(++run,n,c,at),result);
  for(const n of [edge,chain,global,fixed])put(n,now-1,{reason:'TIMEOUT'});
  Object.assign(c,sites(alt));
  q.save(c,0,now);
  const ranking=at=>q.ranking(nodes,7,at,c).filter(n=>!n.archived);
  const row=(n,at=now)=>ranking(at).find(r=>r.id===n.id);
  assert.equal(row(chain).tests,0);
  assert.equal(row(global).downloadScore,null);
  assert.equal(row(edge).effectiveAvg,0);
  assert.equal(row(fixed).tests,1);
  assert.equal(downloads(q.db,0,now-1).forNode(chain.id,chain).length,1);
  put(chain,now,success);
  put(chain,now+1,{reason:'TIMEOUT'});
  put(chain,now+1,{reason:'HTTP_503'});
  const r=row(chain,now+1);
  assert.equal(r.effectiveAvg,6);assert.equal(r.successRate,.5);assert.equal(r.invalid,1);
  assert.equal(r.p20,0);assert.ok(Math.abs(r.downloadScore-3.6/(1+Math.sqrt(.5)))<1e-8);
  const rule=measurements(store,'chain',[chain],{samples:1,window:7},now+1).stats.get(chain.key);
  assert.equal(rule.downloadScore,r.downloadScore);assert.equal(rule.addressCount,1);assert.equal(rule.balanced,1);
  const exportRow={...chain};
  downloadEvidence(file,[exportRow],'chain',7,now+1,[]);
  assert.equal(exportRow.download.tests,2);assert.equal(exportRow.download.successRate,.5);
  c.zeroFailures=false;c.dailyMiB++;c.pool.minutes++;
  c.endpoints.push({url:ovh,enabled:false});
  q.save(c,1,now+2);
  assert.equal(row(chain,now+2).tests,2);
  assert.equal(row(chain,now+2).policy,2);
  Object.assign(c,sites(cloudflare,ovh));
  q.save(c,2,now+3);
  assert.equal(row(chain,now+3).attempts,0);
  assert.equal(row(fixed,now+3).attempts,1);
  assert.equal(q.history(chain.id,'v1',7,now+3,c,chain,undefined,2).summary.tests,2);
  assert.equal(q.history(chain.id,'v1',7,now+3,c,chain).versions.length,3);
  assert.equal(q.used(now+3),MiB);
  assert.equal(q.last(chain),now+1);
  assert.equal(q.db.prepare('SELECT count(*) n FROM samples').get().n,7);
});

test('legacy upgrade preserves custom options, raw rows, budget, cooldown, task and explicit inheritance',t=>{
  for(const custom of [false,true]){
    const file=directory(t);
    let q=new QualityStore(file);
    const c={...defaults(),...sites(custom?alt:cloudflare)};
    c.pool.enabled=false;c.dailyMiB=32;
    q.save(c,0,now);
    const n=nodes[2];
    q.finish(q.reserve(1,n,c,now-120000),success);
    const raw=q.db.prepare('SELECT * FROM samples').all();
    q.db.exec('DROP TABLE source_options;DROP TABLE sample_policy;DROP TABLE download_policies;');
    if(!custom)q.db.exec('DELETE FROM download_options');
    q.close();
    q=new QualityStore(file,undefined,sources);
    const {config,revision}=q.settings();
    assert.deepEqual(addresses(config),custom?[alt]:[cloudflare,ovh]);
    assert.deepEqual(addresses(forSource(config,'s2')),[ovh]);
    assert.equal(config.pool.enabled,false);assert.equal(config.dailyMiB,32);
    assert.deepEqual(q.db.prepare('SELECT * FROM samples').all(),raw);
    assert.equal(q.history(n.id,'v1',7,now,config,n).summary.tests,0);
    assert.equal(q.history(n.id,'v1',7,now,config,n,undefined,1).summary.tests,1);
    assert.equal(q.used(now),MiB);assert.equal(q.last(n),now-120000);
    config.overrides.find(o=>o.id==='s2').inherit=true;
    q.save(config,revision,now);
    q.close();
    q=new QualityStore(file,undefined,sources);
    assert.deepEqual(q.settings(),{config,revision:revision+1});
    assert.deepEqual(addresses(forSource(q.settings().config,'s2')),addresses(config));
    q.close();
  }
});

test('disabled, invalid and duplicate addresses are validated per source, new sources seed once',()=>{
  const q=new QualityStore(':memory:');
  try{
    q.register(sources,now);q.register(sources,now);
    const {config:c,revision}=q.settings();
    assert.equal(revision,1);
    const local=c.overrides[0];
    assert.throws(()=>validate({...c,overrides:[local,local]}));
    for(const url of [ovh,'http://example.org','https://a.local','https://a:b@example.org']){
      assert.throws(()=>validate({...c,overrides:[{...local,endpoints:[...local.endpoints,{url,enabled:false}]}]}));
    }
    local.endpoints[1].enabled=false;
    assert.throws(()=>q.save(c,revision));
    assert.equal(q.settings().revision,revision);
    local.cross=false;
    q.save(c,revision,now+1);
    assert.equal(q.ranking(nodes,7,now+1,c).find(r=>r.id===nodes[0].id).policy,3);
  }finally{q.close();}
});

test('reverting in the same millisecond never resurrects old evidence or an upstream approval',async t=>{
  const q=new QualityStore(':memory:',undefined,sources);
  const svc=new QualityService(q,null,{clock:()=>now,candidates:async()=>[nodes[2]],sample:async()=>success});
  t.after(()=>svc.close());
  const {config:c}=q.settings();
  const task=c.tasks[0];
  task.steps=[{type:'speed',min:0}];
  const next={...task,id:'next',steps:[{type:'online'}],from:task.id};
  c.tasks.push(next);
  q.save(c,0,now);
  await svc.run(task,c);
  assert.equal(q.latest(task.id).passed.length,1);
  const edge=c.overrides.find(o=>o.id==='s2');
  edge.inherit=true;q.save(c,1,now);
  edge.inherit=false;q.save(c,2,now);
  await svc.run(next,c);
  assert.equal(q.latest(next.id).status,'UPSTREAM');
  const n=nodes[2];
  assert.equal(q.history(n.id,'v1',7,now,c,n).summary.tests,0);
  assert.equal(q.history(n.id,'v1',7,now,c,n,undefined,1).summary.tests,1);
  assert.equal(q.used(now),MiB);
});
