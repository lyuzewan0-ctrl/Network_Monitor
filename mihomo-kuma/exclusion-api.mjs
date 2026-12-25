import {withdrawalPreview} from './exclusion-decisions.mjs';
import {eventReport} from './exclusion-events.mjs';
import {existsSync} from 'node:fs';
import {ChainStore,CHAIN_DB} from './chain-store.mjs';
import {ChainCampaign} from './chain-campaign.mjs';
import {readPolicy,validateRule,changePolicy,matches,contains,excludedAt} from './manual-exclusions.mjs';

function inventory(store,chain){
  const sourceNodes=store.meta('sources')?.nodes??{},rotation=store.meta('rotation');
  const nodes=new Map();
  for(const p of Object.values(rotation?.profiles??{}))for(const n of Object.values(p.nodes))nodes.set(n.key,{...n,pool:'ordinary'});
  for(const n of store.db.prepare('SELECT key,name,active FROM nodes').all())nodes.set(n.key,{...nodes.get(n.key),...n,...sourceNodes[n.key],key:n.key,pool:'ordinary'});
  const c=chain?new ChainCampaign(chain):null,s=c?.state();
  const chainTargets=s?c.batch().targets.map(t=>({...c.policyNode(t,s),pool:'chain'})):[];
  // Include persisted historical paths so corrections cover exited batches too.
  const known=new Set(chainTargets.map(t=>t.key));
  if(s)for(const row of chain.db.prepare('SELECT body FROM chain_batches').iterate()){
    for(const t of JSON.parse(row.body).targets)if(!known.has(t.key)){
      known.add(t.key);chainTargets.push({...c.policyNode(t,s),pool:'chain'});
    }
  }
  const members=s?[...s.fronts,...s.backs].map(n=>({...n,pool:'chain-member'})):[];
  return {nodes:[...nodes.values()],chainTargets,members};
}
export function exclusionRequest(store,input=null,{chainFile=CHAIN_DB,now=Date.now()}={}){
  const chain=chainFile&&existsSync(chainFile)?new ChainStore(chainFile,{readOnly:true}):null;
  try{
    const inv=inventory(store,chain),all=[...inv.nodes,...inv.members,...inv.chainTargets];
    const catalog=new Map(all.map(n=>[n.key,{key:n.key,name:n.name,sourceId:n.sourceId,sourceName:n.sourceName,pool:n.pool}]));
    const sourceNames=store.meta('sources')?.sources??{};
    const sourceIds=[...new Set(all.flatMap(n=>[n.sourceId,...(n.sourceIds??[])]).filter(Boolean))];
    const sources=sourceIds.filter(id=>inv.nodes.some(n=>n.sourceId===id)||inv.members.some(n=>n.sourceId===id)).map(id=>({id,name:sourceNames[id]?.name??all.find(n=>n.sourceId===id&&n.sourceName)?.sourceName??(chain?.meta('chain')?.backs.some(n=>n.sourceId===id)?'后置来源 '+id.slice(0,8):id)}));
    const validate=input=>{
      const rule=validateRule(input,now);
      if(rule.scope==='source'&&rule.targets.some(id=>!sources.some(s=>s.id===id))||rule.scope==='node'&&rule.targets.some(id=>!catalog.has(id)))throw Error('INVALID_EXCLUSION');
      return rule;
    };
    if(!input)return {...readPolicy(store),now,sources,nodes:[...catalog.values()],withdrawals:{ordinary:store.meta('exclusionUndo')??{},chain:chain?.meta('exclusionUndo')??{}}};
    if(input.action==='events')return eventReport(store,{now,chain,chainKey:chain?String(chainFile):null,sources:Object.fromEntries(sources.map(s=>[s.id,s]))});
    if(input.action==='preview'){
      const rule=validate(input.rule),policy=readPolicy(store),rows=[];
      for(const [db,nodes]of [[store,inv.nodes],[chain,inv.chainTargets]]){
        if(!db)continue;
        const query=db.db.prepare('SELECT detected_at,kind,admitted,provenance FROM records WHERE node_key=? AND detected_at>=? AND detected_at<?');
        for(const n of nodes.filter(n=>matches(rule,n))){
          const samples=query.all(n.key,rule.startAt,rule.endAt??now+1),valid=samples.filter(r=>r.admitted&&r.provenance==='production'&&['success','timeout','connection_failure','http_status'].includes(r.kind));
          rows.push({key:n.key,name:n.name,pool:n.pool,samples:samples.length,successes:valid.filter(r=>r.kind==='success').length,failures:valid.filter(r=>r.kind!=='success').length,newlyExcluded:valid.filter(r=>!excludedAt(policy.items,n,r.detected_at)).length});
        }
      }
      return {rule,revision:policy.revision,at:now,withdrawal:withdrawalPreview(store,chain,rule),affected:rows,totals:{nodes:rows.length,samples:rows.reduce((s,n)=>s+n.samples,0),successes:rows.reduce((s,n)=>s+n.successes,0),failures:rows.reduce((s,n)=>s+n.failures,0),newlyExcluded:rows.reduce((s,n)=>s+n.newlyExcluded,0)}};
    }
    if(input.action==='create')validate(input.rule);
    return changePolicy(store,input,now);
  }finally{chain?.close();}
}
