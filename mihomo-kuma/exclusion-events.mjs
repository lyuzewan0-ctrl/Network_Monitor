import {createHash} from 'node:crypto';
import {collectionHealth} from './collection-health.mjs';
import {readPolicy} from './manual-exclusions.mjs';

export const EVENT_POLICY=Object.freeze({bucketMs:300000,minNodes:3,minSamplesPerNode:2,failedNodeRatio:.8,failedSampleRatio:.8,minimumCoverage:.8,consecutiveBuckets:2,recoveryBuckets:2,lookbackMs:48*3600000});
const id=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,24);
// Group independent nodes, not total request counts: one noisy node cannot
// manufacture a source-wide incident. Missing/collection-error rows never fail.
export function detectEvents(rows,{now=Date.now(),sources={},policy=EVENT_POLICY}={}){
  const grouped=new Map();
  for(const r of rows){
    if(r.admitted!==1||r.provenance!=='production'||!['success','timeout','connection_failure','http_status'].includes(r.kind)||!r.sourceId)continue;
    const bucket=Math.floor(r.detected_at/policy.bucketMs)*policy.bucketMs;
    // The current partial bucket cannot prove sustained failure or recovery.
    if(bucket+policy.bucketMs>now)continue;
    const group=grouped.get(r.sourceId)??new Map();grouped.set(r.sourceId,group);
    const nodes=group.get(bucket)??new Map();group.set(bucket,nodes);
    const n=nodes.get(r.node_key)??{total:0,failed:0,first:r.detected_at,last:r.detected_at};nodes.set(r.node_key,n);
    n.total++;n.failed+=Number(r.kind!=='success');n.first=Math.min(n.first,r.detected_at);n.last=Math.max(n.last,r.detected_at);
  }
  const groups=new Map([...grouped].map(([sourceId,group])=>[sourceId,[...group].map(([at,nodes])=>{const valid=[...nodes.values()].filter(n=>n.total>=policy.minSamplesPerNode);return {at,nodes:valid.length,failed:valid.filter(n=>n.failed/n.total>=policy.failedSampleRatio).length,samples:valid.reduce((s,n)=>s+n.total,0),failedSamples:valid.reduce((s,n)=>s+n.failed,0)};})]));
  return detectBuckets(groups,{now,sources,policy});
}

function detectBuckets(groups,{now,sources,policy,type='source_failure',reason='同一来源多个节点持续集中失败'}){
  const events=[];
  for(const [sourceId,group]of groups){
    const buckets=group.sort((a,b)=>a.at-b.at);
    let open=null,pending=[],recovery=[],history=[];
    const emit=(endAt,recovered)=>{if(!open)return;events.push({id:id(type==='source_failure'?[sourceId,open.startAt]:[type,sourceId,open.startAt]),type,scope:'source',targets:[sourceId],sourceNames:[sources[sourceId]?.name??sourceId],startAt:open.startAt,endAt,recovered,...open,reason,precisionMs:policy.bucketMs});open=null;pending=[];recovery=[];};
    for(const b of buckets){
      if(history.length&&b.at-history.at(-1).at>policy.bucketMs){if(open)emit(open.lastBadAt+policy.bucketMs,false);pending=[];recovery=[];history=[];}
      const expected=Math.max(b.expectedNodes??0,b.nodes,...history.slice(-6).map(h=>h.nodes));
      const covered=b.nodes>=policy.minNodes&&b.nodes>=expected*policy.minimumCoverage;
      const bad=covered&&b.failed/b.nodes>=policy.failedNodeRatio;
      const good=covered&&(b.healthyNodes??b.nodes-b.failed)/b.nodes>=policy.failedNodeRatio&&b.failedSamples/Math.max(1,b.samples)<=.2;
      if(bad){
        recovery=[];pending.push(b);
        const baseline=history.slice(-6).some(h=>h.healthy);
        if(!open&&pending.length>=policy.consecutiveBuckets&&(baseline||pending[0].baseline)){
          open={startAt:pending[0].at,lastBadAt:b.at,peakFailedNodes:Math.max(...pending.map(x=>x.failed)),observedNodes:Math.max(...pending.map(x=>x.nodes)),failedSamples:pending.reduce((s,x)=>s+x.failedSamples,0),samples:pending.reduce((s,x)=>s+x.samples,0)};
        }else if(open){open.lastBadAt=b.at;open.peakFailedNodes=Math.max(open.peakFailedNodes,b.failed);open.observedNodes=Math.max(open.observedNodes,b.nodes);open.samples+=b.samples;open.failedSamples+=b.failedSamples;}
        if(pending.length===1)pending[0].baseline=baseline;
      }else{
        pending=[];
        if(open){if(good){recovery.push(b);if(recovery.length>=policy.recoveryBuckets)emit(recovery[0].at,true);}else recovery=[];}
      }
      history.push({...b,healthy:good});if(history.length>12)history.shift();
    }
    if(open)emit(now-open.lastBadAt<=3*policy.bucketMs?null:open.lastBadAt+policy.bucketMs,false);
    const last=buckets.at(-1),source=sources[sourceId];
    if(source?.enabled===false&&last?.nodes>=policy.minNodes&&now-last.at>=3*policy.bucketMs)events.push({id:id([sourceId,last.at,'paused']),type:'source_paused',scope:'source',targets:[sourceId],sourceNames:[source.name??sourceId],startAt:last.at+policy.bucketMs,endAt:null,recovered:false,observedNodes:last.nodes,peakFailedNodes:0,samples:0,failedSamples:0,reason:'来源当前已停用；停采开始时间根据最后采样估计',precisionMs:policy.bucketMs});
  }
  // Keep individual suggestions too; a shared incident is a separate global
  // option, never an automatic diagnosis of a local-network failure.
  const collective=[];
  for(const e of events.filter(e=>e.type==='source_failure')){
    const peers=events.filter(p=>p.type==='source_failure'&&p.targets[0]!==e.targets[0]&&Math.abs(p.startAt-e.startAt)<=2*policy.bucketMs&&Math.min(p.endAt??now,e.endAt??now)-Math.max(p.startAt,e.startAt)>=2*policy.bucketMs);
    if(!peers.length)continue;
    const all=[e,...peers],targets=[...new Set(all.flatMap(x=>x.targets))].sort(),startAt=Math.min(...all.map(x=>x.startAt));
    const key=id(['global',targets,startAt]);if(collective.some(c=>c.id===key))continue;
    collective.push({id:key,type:'shared_failure',scope:'global',targets:[],sourceNames:all.flatMap(x=>x.sourceNames),startAt,endAt:all.some(x=>x.endAt===null)?null:Math.max(...all.map(x=>x.endAt)),recovered:all.every(x=>x.recovered),observedNodes:all.reduce((s,x)=>s+x.observedNodes,0),peakFailedNodes:all.reduce((s,x)=>s+x.peakFailedNodes,0),samples:all.reduce((s,x)=>s+x.samples,0),failedSamples:all.reduce((s,x)=>s+x.failedSamples,0),reason:'多个来源同期集中失败；可能涉及共同网络、采集端或测试目标，原因需人工确认',precisionMs:policy.bucketMs});
  }
  return [...collective,...events].sort((a,b)=>b.startAt-a.startAt||a.id.localeCompare(b.id));
}

// Each back gets one vote, regardless of its number of paths or requests.
// Require >=2 front partners and 80% of the scheduled partners to have >=2
// valid samples. A single broken front must not impersonate a back outage.
export function detectBackEvents(rows,{now=Date.now(),sources={},policy=EVENT_POLICY}={}){
  const grouped=new Map();
  for(const r of rows){
    if(r.admitted!==1||r.provenance!=='production'||!r.sourceId||!r.backKey||!r.frontKey)continue;
    const at=Math.floor(r.detected_at/policy.bucketMs)*policy.bucketMs;
    if(at+policy.bucketMs>now)continue;
    const group=grouped.get(r.sourceId)??new Map();grouped.set(r.sourceId,group);
    const bucket=group.get(at)??{backs:new Map(),expectedNodes:0};group.set(at,bucket);
    bucket.expectedNodes=Math.max(bucket.expectedNodes,r.expectedBacks??0);
    const back=bucket.backs.get(r.backKey)??{fronts:new Map(),expectedFronts:0};bucket.backs.set(r.backKey,back);
    back.expectedFronts=Math.max(back.expectedFronts,r.expectedFronts??0);
    if(!['success','timeout','connection_failure','http_status'].includes(r.kind))continue;
    const front=back.fronts.get(r.frontKey)??{total:0,failed:0};back.fronts.set(r.frontKey,front);
    front.total++;front.failed+=Number(r.kind!=='success');
  }
  const groups=new Map([...grouped].map(([sourceId,group])=>[sourceId,[...group].map(([at,bucket])=>{
    const b={at,expectedNodes:bucket.expectedNodes,nodes:0,failed:0,healthyNodes:0,samples:0,failedSamples:0};
    for(const back of bucket.backs.values()){
      const fronts=[...back.fronts.values()].filter(f=>f.total>=policy.minSamplesPerNode);
      if(fronts.length<2||fronts.length<back.expectedFronts*policy.minimumCoverage)continue;
      b.nodes++;
      b.failed+=Number(fronts.filter(f=>f.failed/f.total>=policy.failedSampleRatio).length/fronts.length>=policy.failedNodeRatio);
      b.healthyNodes+=Number(fronts.filter(f=>f.failed/f.total<=.2).length/fronts.length>=policy.failedNodeRatio);
      b.samples+=fronts.reduce((s,f)=>s+f.total,0);b.failedSamples+=fronts.reduce((s,f)=>s+f.failed,0);
    }
    return b;
  })]));
  return detectBuckets(groups,{now,sources,policy,type:'back_source_failure',reason:'同一后置来源多个独立后置节点的跨前置路径持续集中失败；可能涉及后置、共享前置或测试目标，原因需人工确认'});
}

function* backEventRows(chain,start,now){
  if(!chain)return;
  const state=chain.meta('chain');if(!state)return;
  const backs=new Map(state.backs.map(n=>[n.key,n])),owners=new Map();
  // Read each path's time range once. A path may belong to several batches.
  // Only its observation's original batch determines ownership and coverage.
  for(const row of chain.db.prepare('SELECT id,body FROM chain_batches WHERE started_at<=? AND (ended_at IS NULL OR ended_at>=?)').iterate(now,start)){
    const batch=JSON.parse(row.body),counts=new Map();
    for(const key of batch.backs){const source=backs.get(key)?.sourceId;if(source)counts.set(source,(counts.get(source)??0)+1);}
    for(const {key,frontKey,backKey} of batch.targets){
      if(!backKey||!backs.has(backKey))continue;
      const sourceId=backs.get(backKey).sourceId;
      if(!owners.has(key))owners.set(key,new Map());
      owners.get(key).set(row.id,{frontKey,backKey,sourceId,expectedFronts:batch.fronts.length,expectedBacks:counts.get(sourceId)});
    }
  }
  const query=chain.db.prepare(`SELECT r.detected_at,r.kind,r.admitted,r.provenance,o.batch_id
    FROM records r JOIN chain_observations o ON o.id=r.id
    WHERE r.node_key=? AND r.detected_at>=? AND r.detected_at<=?
      AND r.admitted=1 AND r.provenance='production' AND o.purpose='sample'`);
  for(const [key,batches] of owners)for(const r of query.iterate(key,start,now)){
    const owner=batches.get(r.batch_id);
    if(owner)yield Object.assign(r,owner);
  }
}
const cache=new WeakMap();
export function eventReport(store,{now=Date.now(),lookbackMs=EVENT_POLICY.lookbackMs,chain=null,chainKey=chain,sources={}}={}){
  const revision=readPolicy(store).revision,cached=cache.get(store),prior=cached?.report;
  if(prior&&cached.chainKey===chainKey&&prior.revision===revision&&prior.lookbackMs===lookbackMs&&now-prior.now<60000&&now>=prior.now)return prior;
  const sourceState=store.meta('sources')??{},nodes=sourceState.nodes??{};
  const rows=store.db.prepare(`SELECT r.node_key,r.detected_at,r.kind,r.admitted,r.provenance,v.source_id FROM records r LEFT JOIN record_versions v ON r.id=v.id WHERE r.detected_at>=? AND r.detected_at<=? AND r.admitted=1 AND r.provenance='production' `).iterate(now-lookbackMs,now).map(r=>{r.sourceId=r.source_id??nodes[r.node_key]?.sourceId;return r;});
  const rules=readPolicy(store).items,events=[...detectEvents(rows,{now,sources:sourceState.sources??{}}),...detectBackEvents(backEventRows(chain,now-lookbackMs,now),{now,sources})].map(e=>({...e,alreadyExcluded:rules.some(r=>!r.revokedAt&&r.startAt<=e.startAt&&(r.endAt===null||e.endAt!==null&&r.endAt>=e.endAt)&&(r.scope==='global'||e.scope==='source'&&e.targets.every(k=>r.scope==='source'&&r.targets.includes(k))))})).sort((a,b)=>b.startAt-a.startAt||a.id.localeCompare(b.id));
  const report={now,revision,lookbackMs,policy:EVENT_POLICY,collection:collectionHealth(store,now),events,note:'扫描普通节点及后置链路，只提供候选，不自动排除。至少3个独立节点、80%节点集中失败持续两个5分钟窗口，并有此前正常样本；后置按节点去重，需至少2个前置搭档及80%路径覆盖。起止时间为建议值。'};
  cache.set(store,{report,chainKey});return report;
}
