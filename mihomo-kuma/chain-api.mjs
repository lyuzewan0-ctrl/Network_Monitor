import {readBook} from './rule-store.mjs';
import {existsSync} from 'node:fs';
import {ChainStore,CHAIN_DB} from './chain-store.mjs';
import {markChainAdmissions,markRetainedSamples} from './export-rotation.mjs';
import {ChainCampaign} from './chain-campaign.mjs';

// Open only on demand so starting the old dashboard cannot initialize, sample,
// or draw a new chain campaign. A separate database keeps old reports isolated.
export function chainReport(options={},file=CHAIN_DB){
  if(!existsSync(file))return {state:'not_started'};
  const store=new ChainStore(file,{readOnly:true,exclusionFile:options.exclusionFile});try{
    store.db.exec('PRAGMA cache_size=-32768');
    const book=readBook(store);store.readRuleBook=()=>book;
    const policy=store.readExclusionPolicy();store.readExclusionPolicy=()=>policy;
    store.db.exec('BEGIN');try{
      const report=new ChainCampaign(store,{check:options.check}).report(options);
      if(options.exportAdmissions)markChainAdmissions(store,report?.batch);
      if(options.exportOnly)markRetainedSamples(store,report);
      return report;
    }finally{store.db.exec('COMMIT');}
  }finally{store.close();}
}
export function chainSettings(input,file=CHAIN_DB){
  if(!existsSync(file))throw Error('CHAIN_NOT_STARTED');
  const store=new ChainStore(file);try{return new ChainCampaign(store).configure(input);}finally{store.close();}
}
export function chainCSV(report){
  const ranking=report.ranking??report.evaluation;
  const fields=['batchId','windowStart','windowEnd','group','key','name','frontKey','backKey','configVersion','riskScore','failureRate','longestFailure','currentFailureStreak','p95','samples','manualExcluded','exclusionActive','excludedDurationMs','coverage','rankingEligible','scoreScope','currentConfigSamples','currentConfigFailureRate','currentConfigState','observationSince','adjustedRisk','adjustedExcluded','adjustedPartners','commonRounds','commonFailures','sustained','activeMs','wallMs','wallCoverageRatio'];
  const quote=x=>'"'+String(x??'').replace(/^[=+\-@\t\r]/,"'$&").replaceAll('"','""')+'"';
  const rows=[];for(const [group,items]of Object.entries({links:ranking?.targets??[],fronts:ranking?.fronts??[],backs:ranking?.backs??[],frozen:report.frozen?.rows??[]}))for(const n of items)rows.push({...n,currentConfigSamples:n.currentVersion?.samples,currentConfigFailureRate:n.currentVersion?.failureRate,currentConfigState:n.currentVersion?.state,group,batchId:n.batchId??ranking.batchId,windowStart:group==='frozen'?report.frozen.windowStart:ranking.windowStart,windowEnd:group==='frozen'?report.frozen.windowEnd:ranking.windowEnd,activeMs:n.coverage?.activeMs,wallMs:n.coverage?.wallMs,wallCoverageRatio:n.coverage?.wallRatio,coverage:typeof n.coverage==='object'?n.coverage.ratio:n.coverage});
  return '\ufeff'+[fields,...rows.map(n=>fields.map(k=>n[k]))].map(row=>row.map(quote).join(',')).join('\r\n');
}

export function chainCapacityPreview(input,file=CHAIN_DB){
  if(!existsSync(file))throw Error('CHAIN_NOT_STARTED');
  const store=new ChainStore(file,{readOnly:true});try{
    store.db.exec('BEGIN');try{return new ChainCampaign(store).capacityPreview(input.frontCount);}finally{store.db.exec('COMMIT');}
  }finally{store.close();}
}
