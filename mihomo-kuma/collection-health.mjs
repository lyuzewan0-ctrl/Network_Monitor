import {VALID_TYPES,classify} from './stability-store.mjs';
export function roundHealth(results,{session=null,roundId=null,now=Date.now(),error=null}={}){
 const valid=results.filter(r=>VALID_TYPES.has(classify(r))).length;
 return {session,roundId,completedAt:now,total:results.length,valid,errors:results.length-valid,error};
}
export function collectionHealth(store,now=Date.now(),round=store.meta('collectionRound')){
 const producer=store.meta('producer'),sources=store.meta('sources');
 const alive=producer?.state==='running'&&Number.isFinite(producer.heartbeat)&&now>=producer.heartbeat&&now-producer.heartbeat<=70000;
 const sourceErrors=Object.values(sources?.sources??{}).filter(s=>s.enabled&&s.status!=='removed'&&(s.status!=='synced'||s.error)).map(s=>({id:s.id,name:s.name,code:s.error??'SOURCE_UNAVAILABLE'}));
 const fresh=round?.session===producer?.session&&Number.isFinite(round?.completedAt)&&now>=round.completedAt&&now-round.completedAt<=Math.max(90000,(round.concurrency?.durationMs??0)+30000);
 const code=!alive?'COLLECTOR_STOPPED':sources?.error?sources.error:sourceErrors.length?sourceErrors[0].code:!fresh?'NO_RECENT_COMPLETE_ROUND':round.error??(!round.total&&!round.idle?'NO_ELIGIBLE_NODES':round.errors?'COLLECTION_ERRORS':null);
 return {ok:code===null,state:code===null?(round.idle?'idle':'healthy'):!alive?'stopped':fresh&&round.valid>0?'degraded':'unavailable',code,round:round??null,sourceErrors};
}
