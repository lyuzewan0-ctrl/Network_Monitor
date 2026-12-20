import {VALID_TYPES} from './stability-store.mjs';
import {readPolicy} from './manual-exclusions.mjs';
import {blocksEvaluation} from './exclusion-decisions.mjs';
import {movable} from './stability-web/tree-plan.mjs';

const MINUTE=60000, SIX_HOURS=360*MINUTE;
const fresh=(s,e,now)=>e&&now>=e.at&&now-e.at<=1.5*s.settings.periodMs;
const ready=v=>v?.count>=30&&v.last-v.first>=29*MINUTE;
const signature=rows=>JSON.stringify(rows.map(t=>[t.key,t.configVersion,t.observationSince]).sort());
const same=(t,v)=>v&&t.configVersion===v.version&&t.observationSince===v.since;

// Only called after the natural observations have been confirmed. A direct
// admission check uses one slot and can never increment a path's failure count.
export function recordChainFailures(c,s,b,results,started){
  const f=s.focus;
  if(!f)return;
  const prior=f.early;
  if(prior?.at===started&&prior.session===c.store.session)return;
  delete f.early;
  if(!b.focus||b.id!==s.batchId||s.sourceError||!s.settings.preferences?.enabled||
     s.settings.preferences.groups&&f.revision!==s.settings.preferenceRevision)return;
  const revision=readPolicy(c.store).revision;
  if(blocksEvaluation(c.store,started,started))return;
  const old=fresh(s,prior,started)&&prior.session===c.store.session&&prior.revision===revision?prior:null;
  const e=f.early={at:started,session:c.store.session,revision,paths:{},exits:{},shared:false};
  const samples=new Map(results.filter(t=>t.backKey&&VALID_TYPES.has(t.kind)&&t.provenance!=='acceptance'&&
    c.allowed(t,t.detectedAt??started,t.detectedAt??started,s)).map(t=>[t.key,t]));
  const held=s.pending?.kind==='focus'&&results.some(t=>!t.backKey)?s.pending.outgoing:null;
  const groups=Object.entries(Object.groupBy(b.targets,t=>t.backKey)).map(([key,rows])=>{
    const checked=rows.filter(t=>t.key!==held);
    const valid=checked.filter(t=>samples.get(t.key)?.configVersion===t.configVersion&&samples.has(t.key));
    const up=valid.filter(t=>samples.get(t.key).kind==='success').length;
    const complete=valid.length>0&&valid.length===checked.length;
    return {key,rows,valid,up,complete,down:complete&&up<=.2*valid.length};
  });
  e.shared=groups.filter(g=>g.down).length>=2;
  if(e.shared)return;
  for(const {key,rows,valid,up,complete,down} of groups){
    const peers=groups.filter(g=>g.key!==key);
    const controls=peers.length&&peers.filter(g=>g.complete&&!g.down&&g.up>=.5*g.valid.length).length>=.8*peers.length;
    const previous=old?.exits[key];
    // A singleton needs proof that the same front can reach another exit.
    const independent=rows.length>=2||results.some(t=>t.backKey&&t.backKey!==key&&
      t.frontKey===rows[0].frontKey&&samples.get(t.key)?.kind==='success');
    if(complete&&!up&&valid.length===rows.length&&controls&&independent){
      const identity=signature(rows);
      const last=previous?.signature===identity?previous:null;
      e.exits[key]={signature:identity,first:last?.first??started,count:(last?.count??0)+1};
    }
    if(!complete||down)continue;
    for(const t of rows){
      const priorPath=old?.paths[t.key];
      const last=same(t,priorPath)?priorPath:null;
      // The skipped incumbent must remain eligible through this round's
      // pre-commit metadata refresh, but gets no credit for the skipped round.
      if(t.key===held){
        if(last&&started-last.last<=1.5*s.settings.periodMs&&up>=.8*valid.length)e.paths[t.key]=last;
        continue;
      }
      if(samples.get(t.key)?.kind==='success')continue;
      const healthy=valid.length>1&&up>=.8*(valid.length-1);
      e.paths[t.key]={version:t.configVersion,since:t.observationSince,first:last?.first??started,
        last:started,count:(last?.count??0)+1,healthy:healthy?(last?.healthy??0)+1:0};
    }
  }
}

export function chainFailures(c,s,b,now,checking=s.pending?.outgoing){
  const e=s.focus?.early;
  const plan={paths:new Map(),shared:false};
  if(!fresh(s,e,now)||s.sourceError||e.session!==c.store.session||e.revision!==readPolicy(c.store).revision)return plan;
  if(e.shared)return {...plan,shared:true};
  const hits=new Map(),failed=[];
  for(const t of b.targets){
    const v=e.paths[t.key];
    if(v&&v.last<e.at&&checking!==t.key)continue;
    if(!same(t,v)||!ready(v)||v.healthy<3||now-v.last>2*s.settings.periodMs||
       !c.allowed(t,v.first,now,s)||blocksEvaluation(c.store,v.first,now))continue;
    hits.set(t.frontKey,(hits.get(t.frontKey)??0)+1);
    const g=s.focus.plan.find(g=>g.key===t.backKey);
    if(g&&!g.locked?.includes(t.frontKey))failed.push({...t,first:v.first,count:v.count});
  }
  failed.sort((a,b)=>Number(b.key===checking)-Number(a.key===checking)||hits.get(b.frontKey)-hits.get(a.frontKey)||b.count-a.count||a.key.localeCompare(b.key));
  for(const t of failed)if(!plan.paths.has(t.backKey))plan.paths.set(t.backKey,t);
  if(s.settings.preferences.groups){
    plan.exit=s.focus.plan.find(g=>{
      const v=e.exits[g.key];
      if(!v||!movable(g)||g.kind==='client'||e.at-v.first<SIX_HOURS||v.count<360||
         blocksEvaluation(c.store,v.first,now))return false;
      const rows=b.targets.filter(t=>t.backKey===g.key);
      return rows.length===g.count&&v.signature===signature(rows)&&
        rows.every(t=>s.fronts.some(n=>n.key===t.frontKey)&&s.backs.some(n=>n.key===t.backKey)&&
          c.allowed(t,v.first,now,s)&&c.pair(s,t.frontKey,g.key).configVersion===t.configVersion);
    })?.key;
  }
  return plan;
}
