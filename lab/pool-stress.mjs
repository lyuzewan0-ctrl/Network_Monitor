// Offline roster, SQLite and scheduler benchmark. No sockets or subscriptions.
import assert from 'node:assert/strict';
import {StabilityStore} from '../mihomo-kuma/stability-store.mjs';
import {ChainStore} from '../mihomo-kuma/chain-store.mjs';
import {ChainCampaign} from '../mihomo-kuma/chain-campaign.mjs';
import {ChainPool} from '../mihomo-kuma/chain-pool.mjs';
import {Rotation} from '../mihomo-kuma/rotation.mjs';
import {managePool} from '../mihomo-kuma/pool-management.mjs';
import {insight,compareRows,matches,scoreIndex} from '../mihomo-kuma/stability-web/pool-insights.mjs';
import {round} from '../mihomo-kuma/service.mjs';

const size=Number(process.argv[2]??2000);
assert.ok(Number.isSafeInteger(size)&&size>=256);
const nodes=(prefix,n)=>Array.from({length:n},(_,i)=>({
  name:prefix+i,key:prefix+i,id:'id'+i,sourceId:prefix,sourceName:'demo',configVersion:'one',region:'JP'
}));
const fronts=nodes('entry',size),backs=nodes('exit',8);
const t=()=>Math.round(performance.now());
const sample=async()=>{
  const at=Date.now();
  return {code:'HTTP_204_VERIFIED',phase:'evidence',startedAt:at,detectedAt:at,completedAt:at,ping:20,up:true};
};
for(const chain of [false,true]){
  const store=chain?new ChainStore(':memory:'):new StabilityStore(':memory:');
  store.start();
  const engine=chain?new ChainCampaign(store):new Rotation(store);
  const live={profile:'demo',nodes:fronts,multiSource:true};
  const meta={unified:true,selected:[],fronts,backs};
  if(chain){engine.init(meta);engine.updateMetadata(meta);}
  else{engine.configure({regionRules:{}});engine.sync(live);await engine.apply();}
  const read=()=>managePool(engine,chain),base=read();
  const present=new Set(base.members);
  const ids=fronts.map((n,i)=>n.key+(chain?'::exit'+i%8:'')).filter(k=>!present.has(k));
  const start=t();
  const steps=[{action:'add',ids,pin:true}];
  if(base.members.length)steps.push({action:'pin',ids:base.members});
  const input={action:'edit',steps,basis:base.basis};
  const {token,at}=managePool(engine,chain,input);
  managePool(engine,chain,{...input,token,at});
  assert.equal(read().pins.length,size);
  const saved=t();
  const transport={blockSize:256,ensure:async a=>assert.ok(a.length<=256),sample,verify:async()=>({ip:'192.0.2.1'})};
  const collect=async()=>{
    if(chain){
      engine.updateMetadata(meta);
      const status=await new ChainPool({store,campaign:engine,transport}).runRound();
      assert.equal(status.valid,size);
    }else{
      const status=await round({rotation:engine,recorder:store,previous:{},discoverLive:async()=>live,probeNode:sample,persist:async()=>{}});
      assert.equal(status.collection.valid,size);
    }
  };
  await collect();
  const done=t();
  const count=store.db.prepare('SELECT count(*) n,count(DISTINCT node_key) ids FROM records WHERE admitted=1').get();
  assert.equal(count.n,size);assert.equal(count.ids,size);
  const report=chain?engine.evaluation(engine.batch(),Date.now()):engine.report();
  assert.equal((chain?report.targets:report.active).length,size);
  const reported=t();
  const rows=chain?report.targets:report.active;
  const index=scoreIndex(chain?{chain:{ranking:report,exits:[],batch:{id:'fixture'},now:Date.now()}}:
    {analysis:{ranked:rows,insufficient:[],unstable:[],now:Date.now()}});
  const measured=rows.map(n=>insight({scope:chain?'chain':'ordinary',id:n.key,key:n.key,front:n,current:true,live:index}));
  const filter={conditions:[{key:'failureRate',max:1},{key:'p95',max:200}]};
  const filtered=measured.filter(r=>matches(r,'',filter)).sort((a,b)=>compareRows(a,b,'p95',1));
  assert.equal(filtered.length,size);
  console.log({chain,size,saveMs:saved-start,roundMs:done-saved,reportMs:reported-done,joinFilterSortMs:t()-reported,
    rssMiB:Math.round(process.memoryUsage().rss/1048576),dbMiB:Math.round(store.db.prepare('PRAGMA page_count').get().page_count/256)});
  store.close();
}
