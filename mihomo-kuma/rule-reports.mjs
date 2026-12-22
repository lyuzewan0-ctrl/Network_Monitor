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
  for(const n of review.checks){
    n.draft=rules.evaluate(pool,n,n);
    if(review.comparable&&n.balanced!==0&&n.tests>=config.samples&&n.span>=config.span&&n.age<=config.fresh)
      n.draft.score=rules.quality[pool]({...n,speedLimit:config.speed,cvLimit:config.cv,lowLimit:config.low});
  }
  return review;
}
function forecast(store,book,scope,now){
  const rules=engine(book),view=Object.create(store);
  view.readRuleBook=()=>book;
  if(scope.at!=null)return replay(store,rules,scope.pool,scope.at);
  if(scope.pool==='ordinary'){
    const r=new Rotation(view,{readOnly:true}),s=r.state();
    if(!s?.currentProfile)return null;
    const {review}=ordinaryReview(r,s,now,rules);
    const normal=r.candidatePlan(s,now,{kind:'normal'});
    const early=r.candidatePlan(s,now,{kind:'early'});
    review.normal={out:normal.outgoing.map(n=>n.name),into:normal.incoming.map(k=>s.profiles[s.currentProfile].nodes[k].name),
      early:early.outgoing.map(n=>n.name),next:s.nextDue,enabled:s.enabled&&rules.plan.normal};
    return review;
  }
  const campaign=new ChainCampaign(view),s=campaign.state();
  if(!s?.batchId)return null;
  const b=campaign.batch();
  const report=campaign.evaluation(b,now);
  const review=chainReview(campaign,s,b,now,rules,report);
  review.note=b.focus?'逐条前置复核，成功后才替换同后置下的组合':'均衡矩阵须保持完整，只分析路径，不自动拆组';
  return review;
}
export function ruleReport(store,chainFile,{book,pool,at,history},now=Date.now()){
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
    try{return forecast(source,book,{pool,at},now);}
    finally{source.db.exec('ROLLBACK');}
  }finally{chain?.close();}
}
