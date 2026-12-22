import {NORMAL_PERCENT,rotationCount} from './pool-capacity.mjs';
import {VALID_TYPES} from './stability-store.mjs';

// A vote is a failed path with successful controls through the same peer.
// Missing, excluded and ambiguous observations cannot stand in for successes.
export const partnerPolicy=Object.freeze({
  version:'partner-v1', quorum:.8, controlRate:.75, minPeers:2,
  minRounds:3, minRoundShare:.05, minFailureShare:.7
});

// Keep one byte per matrix cell per round. A week of full SQLite records
// across all paths does not fit in the dashboard's 192 MB report worker.
export function indexRounds(rounds,records,i,size){
  for(const r of records){
    if(!r.round_id||!r.raw_code||!r.admitted||r.provenance!=='production'||!VALID_TYPES.has(r.kind))continue;
    let row=rounds.get(r.round_id);
    if(!row){row=new Int8Array(size);rounds.set(r.round_id,row);}
    row[i]=row[i]?2:r.kind==='success'?1:-1;
  }
}

export function partnerEvidence(batch,paths,rounds){
  const policy=partnerPolicy;
  const axes={front:new Map(),back:new Map()};
  const cells=paths.map(({target},i)=>{
    const cell={front:new Set(),back:new Set()};
    for(const axis of ['front','back']){
      const key=target[axis+'Key'];
      if(!axes[axis].has(key))axes[axis].set(key,{indices:[],commonRounds:0,commonFailures:0});
      axes[axis].get(key).indices.push(i);
    }
    return cell;
  });
  for(const [round,row] of rounds){
    if(!row.includes(-1))continue;
    for(const [axis,peer] of [['front','back'],['back','front']]){
      for(const group of axes[axis].values()){
        const total=group.indices.length;
        if(total<policy.minPeers)continue;
        const quorum=Math.ceil(total*policy.quorum);
        const failed=group.indices.filter(i=>row[i]===-1);
        if(failed.length<quorum)continue;
        const supported=failed.filter(i=>{
          const other=axes[peer].get(paths[i].target[peer+'Key']);
          const controls=other.indices.length-1;
          return controls>0&&other.indices.filter(j=>row[j]===1).length>=controls*policy.controlRate;
        });
        if(supported.length<quorum)continue;
        group.commonRounds++;
        group.commonFailures+=supported.length;
        // A peer with no healthy controls may itself be faulty. Keep its loss.
        for(const i of supported)cells[i][peer].add(round);
      }
    }
  }
  return {axes,cells};
}

export function correctPartners(rows,axis,paths,evidence,rescore){
  for(const row of rows){
    const group=evidence.axes[axis].get(row.key);
    if(!group)continue;
    const {indices,commonRounds,commonFailures}=group;
    let failures=0,adjustedExcluded=0,maxSamples=0;
    let weight=0,weightedRisk=0,adjustedPartners=0;
    for(const i of indices){
      const {raw}=paths[i],mask=evidence.cells[i][axis];
      failures+=raw.failures;
      maxSamples=Math.max(maxSamples,raw.samples);
      adjustedExcluded+=mask.size;
      const score=mask.size?rescore(paths[i],mask):raw;
      if(score.samples){
        // Preserve equal weighting for unaffected paths. A single retained
        // failure after an outage must not carry a full partner's weight.
        const retained=score.samples/raw.samples;
        weightedRisk+=retained*score.riskScore;
        weight+=retained;
        adjustedPartners++;
      }
    }
    // A fully masked path has no measured risk. Never award a zero for it.
    const adjustedRisk=row.riskScore!=null&&weight?weightedRisk/weight:null;
    const p=partnerPolicy;
    const sustained=commonRounds>=Math.max(p.minRounds,maxSamples*p.minRoundShare)
      &&commonFailures>=failures*p.minFailureShare;
    Object.assign(row,{adjustedRisk,adjustedExcluded,adjustedPartners,
      commonRounds,commonFailures,sustained});
  }
}

export function rotationPlan({fronts,backs}){
  // A matrix exchanges entire axes. At 3% both supported dimensions
  // (at most 24 fronts and 5 backs) round to one indivisible member.
  const frontCount=rotationCount(fronts.length),backCount=rotationCount(backs.length);
  const front=fronts.at(-1),back=backs.at(-1);
  const onlyFront=front?.sustained&&!backs.some(n=>n.sustained);
  const onlyBack=back?.sustained&&!fronts.some(n=>n.sustained);
  return {
    normalPercent:NORMAL_PERCENT,frontCount:onlyBack?0:frontCount,backCount:onlyFront?0:backCount,
    outFront:onlyBack?null:front?.key??null,
    outBack:onlyFront?null:back?.key??null,
    reason:onlyBack?`后置 ${back.name} 有 ${back.commonRounds} 轮共性异常，仅轮换后置，保留全部前置`
      :onlyFront?`前置 ${front.name} 有 ${front.commonRounds} 轮共性异常，仅轮换前置，保留全部后置`
      :'按搭档校正风险双向轮换'
  };
}
