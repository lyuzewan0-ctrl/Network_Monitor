// Use the admitted matrix, not a future capacity target or a temporary FIFO check.
const tiers=[6,8,12,16];
export const MAX_CHAIN_CONCURRENCY=tiers.at(-1);
export const EXIT_BATCH=3;
export const chainBase=count=>count<=45?6:count<=60?8:12;

export function chainPlan(settings,batch,previous,session,now){
  const adaptive=settings.adaptiveConcurrency!==false&&batch.phase==='steady';
  const generation=settings.concurrencyGeneration??0;
  const base=batch.phase==='steady'?chainBase(batch.targets.length):3;
  const prior=previous?.concurrency;
  const resume=adaptive&&prior?.adaptive&&prior.generation===generation&&prior.base===base&&
    previous.session===session&&previous.batchId===batch.id&&previous.purpose==='sample'&&
    now>=previous.completedAt&&now-previous.completedAt<=90000&&tiers.includes(prior.nextTier);
  const tier=resume?prior.nextTier:base;
  return {adaptive,generation,base,tier,limit:Math.min(tier,batch.fronts?.length??0),
    slow:resume?prior.slow:0,fast:resume?prior.fast:0};
}

export function finishChainPlan(plan,status,fronts){
  const {adaptive,base,tier}=plan;
  const healthy=!plan.load?.restMs&&status.purpose==='sample'&&!status.error&&!status.collectionErrors&&status.targets>0;
  const index=tiers.indexOf(tier);
  let slow=0,fast=0,nextTier=base;
  if(adaptive&&healthy){
    nextTier=tier;
    if(status.durationMs>=45000&&tier<fronts&&index<tiers.length-1)slow=plan.slow+1;
    if(status.durationMs<=25000&&index>0)fast=plan.fast+1;
    if(slow>=2){nextTier=tiers[index+1];slow=0;}
    if(fast>=5){nextTier=tiers[index-1];fast=0;}
  }
  return {...plan,slow,fast,nextTier,nextLimit:Math.min(fronts,nextTier)};
}
