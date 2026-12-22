import {existsSync} from 'node:fs';
import {ChainStore} from './chain-store.mjs';
import {ChainCampaign} from './chain-campaign.mjs';
import {Rotation} from './rotation.mjs';
import {sameDownloadRevision} from './rule-quality.mjs';
import {engine,validateBook} from './rule-model.mjs';
import {ordinaryReview} from './quality-ordinary.mjs';
import {chainReview} from './quality-chain.mjs';

function replay(store,rules,pool,at){
  const review=(store.meta('qualityReviews')??[]).find(r=>r.at===at&&r.pool===pool);
  if(!review)throw Error('REVIEW_NOT_FOUND');
  // Keep the original aggregates, guards, quotas and outcome immutable.
  // Reapply only the draft scoring formula and conditions on the frozen facts.
  const config=rules.plan[pool];
  review.comparable=(review.basis?.legacy??true)===(config.basis!=='unified')&&
    (config.basis!=='unified'||sameDownloadRevision(store,review.basis?.revision))&&
    config.window===review.settings.window&&config.speed===review.settings.speed;
  const decisions=rules.batch(pool,review.checks,{preview:true,explain:true,jobs:rules.jobs.map(r=>r.id)});
  review.partial=true;
  for(const [i,n] of review.checks.entries()){
    n.draft=decisions[i];
    if(review.comparable&&n.balanced!==0&&n.tests>=config.samples&&n.span>=config.span&&n.age<=config.fresh)
      n.draft.score=rules.quality[pool]({...n,speedLimit:config.speed,cvLimit:config.cv,lowLimit:config.low});
  }
  return review;
}
function forecast(store,book,scope,now){
  book=structuredClone(book);
  const plan=book.plans.find(p=>p.id===book.active);
  if(scope.indices){
    plan.rules=plan.rules.filter((r,i)=>scope.indices.includes(i)||r.action==='tag'||r.action==='protect'||r.action.startsWith('hold')||r.action.startsWith('block'));
  }
  for(const r of plan.rules)if(r.run?.mode==='preview')r.run.mode='auto';
  const rules=engine(book),view=Object.create(store);
  rules.simulate=true;
  const run={ids:rules.jobs.filter(r=>[scope.pool,'all'].includes(r.scope)).map(r=>r.id),preview:true};
  function annotate(review,state){
    review.schedule=rules.jobs.filter(r=>run.ids.includes(r.id)).map(r=>({name:r.name,...state?.ticks?.[plan.id+':'+r.id]}));
    review.matches=plan.rules.map((r,i)=>({name:r.name,count:review.checks.filter(n=>n.trace?.some(x=>x.order===i&&x.hit)).length}));
    return review;
  }
  view.readRuleBook=()=>book;
  if(scope.at!=null)return replay(store,rules,scope.pool,scope.at);
  if(scope.pool==='ordinary'){
    const r=new Rotation(view,{readOnly:true}),s=r.state();
    if(!s?.currentProfile)return null;
    const {review,scored}=ordinaryReview(r,s,now,rules,undefined,run);
    const normal=r.candidatePlan(s,now,{kind:'normal',scored});
    const early=r.candidatePlan(s,now,{kind:'early',scored});
    review.normal={out:normal.outgoing.map(n=>n.name),into:normal.incoming.map(k=>s.profiles[s.currentProfile].nodes[k].name),
      early:early.outgoing.map(n=>n.name),next:s.nextDue,enabled:s.enabled&&rules.plan.normal};
    return annotate(review,s.quality);
  }
  const campaign=new ChainCampaign(view),s=campaign.state();
  if(!s?.batchId)return null;
  const b=campaign.batch();
  const report=campaign.evaluation(b,now);
  const review=chainReview(campaign,s,b,now,rules,report,run);
  review.note=b.focus?'逐条前置复核，成功后才替换同后置下的组合':'均衡矩阵须保持完整，只分析路径，不自动拆组';
  return annotate(review,s.quality);
}
export function ruleReport(store,chainFile,{book,pool,at,history,indices,compare},now=Date.now()){
  if(!['ordinary','chain'].includes(pool))throw Error('INVALID_RULES');
  if(!history)validateBook(book);
  let chain;
  try{
    if(pool==='chain'){
      if(!chainFile||!existsSync(chainFile))return history?[]:null;
      chain=new ChainStore(chainFile,{readOnly:true,exclusionFile:store.db.location()});
      const policy=chain.readExclusionPolicy();chain.readExclusionPolicy=()=>policy;
    }
    const source=chain??store;
    if(history)return (source.meta('qualityReviews')??[]).map(r=>({at:r.at,pool,plan:r.plan,mode:r.mode,revision:r.revision,
      selected:r.selected.length,applied:r.checks.filter(n=>n.applied).length}));
    source.db.exec('BEGIN');
    try{
      const result=forecast(source,book,{pool,at,indices},now);
      if(result&&compare!=null)result.comparison=forecast(source,{...book,active:compare},{pool,at},now);
      return result;
    }
    finally{source.db.exec('ROLLBACK');}
  }finally{chain?.close();}
}
