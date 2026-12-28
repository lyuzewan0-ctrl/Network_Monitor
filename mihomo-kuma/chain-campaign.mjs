import {monitorWindow,elapsed,observationDue} from './monitor-time.mjs';
import {reviewMatrix} from './quality-chain.mjs';
import {basicNotice} from './rule-model.mjs';
import {currentRules,readBook} from './rule-store.mjs';
import {normalizeQuality,decorate,filterEntries} from './rule-quality.mjs';
import {independentDefaults,syncResidencies} from './chain-exploration.mjs';
import {groupsFor,treeReport,treeSettings,treeBasis} from './chain-tree.mjs';
import {preferences} from './chain-preferences.mjs';
import {focusQuota,updateFocus,finishFocus} from './chain-focus.mjs';
import {chainFronts,targetFronts,chainCapacity,validateCapacity,MAX_CHAIN_FRONTS,MAX_CHAIN_TARGETS} from './pool-capacity.mjs';
import {chainPlan,EXIT_BATCH} from './chain-concurrency.mjs';
import {undoChain,blocksEvaluation} from './exclusion-decisions.mjs';
import {activeRules,readPolicy,proofAllowed,excludedAt,excludedDuration,evaluationRecords} from './manual-exclusions.mjs';
import {randomUUID} from 'node:crypto';
import {digest} from './core.mjs';
import {analyzeNode,SCORE_VERSION,RANKING_POLICY,WINDOWS} from './stability-analysis.mjs';
import {draw} from './chain-sources.mjs';
import {sameObservation,inheritObservation,versionsFor,withEvidence} from './observation-policy.mjs';
import {chainPreview} from './chain-preview.mjs';
import {indexRounds,partnerEvidence,correctPartners,partnerPolicy,rotationPlan} from './chain-partner-risk.mjs';
import {chainRegionReport} from './chain-regions.mjs';

import {managedPaths} from './pool-policy.mjs';
export const DAY=86400000;
export const DEFAULTS=Object.freeze({periodMs:60000,stageMs:DAY,rotationMs:DAY,cooldownMs:2*DAY,recheckFreshMs:3600000,exitEveryMs:6*3600000});
export const linkKey=(front,back)=>digest(['chain-link-v1',front.sourceId,front.key,back.sourceId,back.key]);
export function targetsFor(state,frontKeys,backKeys=[]){
  return frontKeys.flatMap(f=>{
    const front=state.fronts.find(n=>n.key===f);
    return backKeys.length?backKeys.map(b=>{const back=state.backs.find(n=>n.key===b);return {key:linkKey(front,back),frontKey:f,backKey:b,
      sourceName:[front.sourceName,back.sourceName].filter(Boolean).join(' → ')||undefined,
      backSourceId:back.sourceId,sourceId:digest([front.sourceId,back.sourceId]),configVersion:digest([front.configVersion,back.configVersion]),observationVersion:digest([front.observationVersion??front.configVersion,back.observationVersion??back.configVersion]),versionSince:Math.max(front.versionSince??0,back.versionSince??0),name:front.name+' → '+back.name};}):
      [{key:digest(['chain-direct-v1',front.sourceId,f]),frontKey:f,backKey:null,sourceId:front.sourceId,configVersion:front.configVersion,observationVersion:front.observationVersion??front.configVersion,versionSince:front.versionSince??0,name:front.name}];
  });
}
const compare=(a,b)=>(a.riskScore??Infinity)-(b.riskScore??Infinity)||b.samples-a.samples||(a.p95??Infinity)-(b.p95??Infinity)||a.key.localeCompare(b.key);
const compareAdjusted=(a,b)=>(a.adjustedRisk??Infinity)-(b.adjustedRisk??Infinity)||b.samples-a.samples||(a.p95??Infinity)-(b.p95??Infinity)||a.key.localeCompare(b.key);
// Selection changes membership, never the published equal-partner risk score.
// Require current evidence for every concrete path. Diversity breaks stability
// ties; an unknown exit is not counted as a new, distinct exit.
export function selectBacks(report,batch,exits,now,freshMs,count=5,{projection=false}={}){
  const candidates=report.backs.map(row=>{
    const paths=batch.targets.filter(t=>t.backKey===row.key);
    const proofs=paths.map(t=>exits.find(e=>e.key===t.key&&e.version===t.configVersion));
    const valid=proofs.filter(e=>!e?.manualExcluded&&e?.verified&&e.ip&&e.at<=now&&now-e.at<freshMs);
    const scores=report.targets.filter(t=>t.backKey===row.key);
    return {...row,verifiedPaths:valid.length,exitIPs:[...new Set(valid.map(e=>e.ip))],
      worstPartnerRisk:Math.max(...scores.map(t=>t.riskScore??Infinity)),
      selectable:row.rankingEligible&&paths.length===batch.fronts.length&&valid.length===paths.length,
      selectionReason:!row.rankingEligible?'有效覆盖或当前版本证据未达标':valid.length!==paths.length?'组合路径核验不足或已过期':'跨前置覆盖及路径核验通过'};
  });
  const remaining=candidates.filter(r=>projection||r.selectable),selected=[],used=new Set();
  while(remaining.length&&selected.length<count){
    remaining.sort((a,b)=>(a.riskScore??Infinity)-(b.riskScore??Infinity)||a.worstPartnerRisk-b.worstPartnerRisk||b.coverage-a.coverage||
      b.exitIPs.filter(ip=>!used.has(ip)).length-a.exitIPs.filter(ip=>!used.has(ip)).length||compare(a,b));
    const next=remaining.shift();selected.push(next.key);for(const ip of next.exitIPs)used.add(ip);
  }
  return {selected,candidates,at:now,policy:'完整覆盖与有效组合路径为门槛；等权风险、最差搭档风险、覆盖依次优先，同等稳定性优先不同出口 IP；未入选保留候选资格'};
}
export function aggregates(rows,axis,batch,{latencies=new Map()}={}){
  const keys=axis==='front'?batch.fronts:batch.backs;
  const dimension=axis==='front'?batch.backs.length:batch.fronts.length;
  return keys.map(key=>{
    const partners=rows.filter(r=>r[axis+'Key']===key),expected=batch.focus?partners.length:dimension,complete=partners.length===expected&&partners.every(r=>r.rankingEligible);
    const values=partners.filter(r=>r.samples>0),mean=field=>values.length===expected?values.reduce((sum,r)=>sum+r[field],0)/expected:null;
    const successful=[...(latencies.get(key)??[])].sort((a,b)=>a-b);
    return {key,name:axis==='front'?partners[0]?.name.split(' → ')[0]:partners[0]?.name.split(' → ')[1],batchId:batch.id,windowStart:batch.windowStart,windowEnd:batch.windowEnd,
      partners:expected,coveredPartners:partners.filter(r=>r.rankingEligible).length,rankingEligible:complete,riskScore:mean('riskScore'),failureRate:mean('failureRate'),
      longestFailure:Math.max(0,...partners.map(r=>r.longestFailure)),currentFailureStreak:Math.max(0,...partners.map(r=>r.currentFailureStreak)),
      // Scores are equal-partner means; P95 is the nearest-rank quantile of
      // actual successful samples in this exact batch/window, never failures.
      p95:successful.length?successful[Math.ceil(successful.length*.95)-1]:null,
      coverage:Math.min(1,...partners.map(r=>r.coverage.ratio)),samples:partners.reduce((s,r)=>s+r.samples,0)};
  }).sort(compare);
}
export class ChainCampaign{
  constructor(store,{clock=Date.now,settings={},rng,check}={}){Object.assign(this,{store,clock,settings,rng,check});}
  state(){const s=this.store.meta('chain');normalizeQuality(s?.quality);return s;}
  save(s){
    // UI settings are written by another process. Never overwrite a newer
    // setting with a state snapshot captured before that UI transaction.
    const write=()=>{const current=this.store.meta('chain');
      if((current?.pool?.serial??0)!==(s.pool?.serial??0))throw Error('POOL_STALE');
      if(current)s.settings=current.settings;this.store.meta('chain',s);};
    if(this.store.db.isTransaction)write();else this.store.transaction(write);
  }
  log(kind,body,now=this.clock()){this.store.db.prepare('INSERT INTO chain_log VALUES (?,?,?,?)').run(randomUUID(),now,kind,JSON.stringify(body));}
  batch(id=this.state()?.batchId){const r=this.store.db.prepare('SELECT body,ended_at FROM chain_batches WHERE id=?').get(id);return r?{...JSON.parse(r.body),endedAt:r.ended_at}:null;}
  init(metadata){
    if(this.state()){
      // Upgrade only implicit defaults. Explicit balanced/weighted choices survive restart.
      return this.store.transaction(()=>{
        const s=this.state();
        if(metadata.unified&&s.unified&&s.phase==='steady'&&!s.settings.preferences&&!s.pending&&!s.expansion&&!s.repair){
          s.settings.preferences=independentDefaults(s,this.batch(s.batchId));
          s.settings.preferenceRevision=(s.settings.preferenceRevision??0)+1;
          this.store.meta('chain',s);this.log('settings',{mode:'independent',migration:true});
        }
        return s;
      });
    }
    const now=this.clock(),s={version:1,phase:'front_screen',capacityFronts:this.settings.frontCount??9,settings:{...DEFAULTS,...this.settings},fronts:metadata.fronts,backs:metadata.backs,screenFronts:[...metadata.selected],
      testedBacks:[],cooldown:{front:{},back:{}},frozen:null,pending:null,roundNumber:0,sourceError:null};
    this.store.transaction(()=>{
      if(metadata.unified){s.unified=true;s.qualified=metadata.qualified??[];s.frontQueue=metadata.frontQueue??[];this.open(s,'steady',[],[],now,'等待普通池 FIFO 前置复核');if(!s.settings.preferences){
        s.settings.preferences=independentDefaults(s,{backs:[]});s.settings.preferenceRevision=1;
      }else s.repair={fronts:chainFronts(s),backs:5,phase:'steady'};}
      else this.open(s,'front_screen',s.screenFronts,[],now,'initial_draw');
      this.save(s);
    });return s;
  }
  pair(s,front,back){return targetsFor(s,[front],[back])[0];}
  open(s,phase,fronts,backs,now,reason,pairs=null){
    const current=this.store.meta('chain');if(current)s.settings=current.settings;
    const previous=s.batchId?this.batch(s.batchId):null;
    if((pairs?pairs.length:fronts.length*(backs.length||1))>MAX_CHAIN_TARGETS||(!pairs&&phase==='steady'&&fronts.length>MAX_CHAIN_FRONTS)||new Set(fronts).size!==fronts.length||new Set(backs).size!==backs.length)throw Error('CHAIN_CAPACITY');
    if(s.batchId)this.store.db.prepare('UPDATE chain_batches SET ended_at=? WHERE id=? AND ended_at IS NULL').run(now,s.batchId);
    const batch={id:randomUUID(),targetFrontCount:chainFronts(s),phase,fronts:[...fronts],backs:[...backs],startedAt:now,durationMs:phase==='steady'?s.settings.rotationMs:s.settings.stageMs,reason,...(pairs?{focus:true}:{}),targets:pairs?pairs.map(t=>this.pair(s,t.frontKey,t.backKey)):phase!=='front_screen'&&!backs.length?[]:targetsFor(s,fronts,backs)};
    if(new Set(batch.targets.map(t=>t.key)).size!==batch.targets.length)throw Error('CHAIN_CAPACITY');
    const carry=Boolean(previous)&&(pairs||previous.focus||['后置筛选完成，逐步扩容至9×5','逐步补齐9×5'].includes(reason)||previous.phase===phase&&['config_change','成员已退出，等待受控补位','删除成员后补位','capacity_change'].includes(reason));
    // A preferred path may survive many independent admissions. Keep its
    // observation start, but stop carrying batch ids beyond the longest view.
    const recent=pairs||previous?.focus?new Set(this.store.db.prepare(
      'SELECT id FROM chain_batches WHERE ended_at>?').all(monitorWindow(this.store,now,WINDOWS['1week']).start).map(r=>r.id)):null;
    const prior=new Map(carry?previous.targets.map(t=>[t.key,t]):[]);
    batch.targets=batch.targets.map(t=>{
      const old=prior.get(t.key),compatible=sameObservation(old,t);
      return {...inheritObservation(compatible?old:null,t),observationSince:compatible?old.observationSince??previous.startedAt:now,
        observationUntil:compatible?old.observationUntil??(old.observationSince??previous.startedAt)+previous.durationMs:now+batch.durationMs,
        observationBatches:compatible?[...new Set([...(old.observationBatches??[previous.id]).filter(id=>!recent||recent.has(id)),batch.id])]:[batch.id]};
    });
    this.store.db.prepare('INSERT INTO chain_batches VALUES (?,?,?,NULL,?)').run(batch.id,phase,now,JSON.stringify(batch));
    s.batchId=batch.id;s.phase=phase;s.pending=null;s.reason=reason;
    s.testedBacks=[...new Set([...s.testedBacks,...backs])];this.log('batch_started',{batchId:batch.id,phase,fronts,backs,reason},now);return batch;
  }
  updateMetadata(metadata){
    if(metadata.unified)return this.updateUnified(metadata);
    const s=this.state(),old=this.batch();if(!s)return;
    const oldVersions=old.targets.map(t=>t.configVersion);
    // Keep missing candidates as identities, but transport refuses to use a
    // missing definition. Missing is a collection error, never a node failure.
    for(const kind of ['fronts','backs'])s[kind]=s[kind].map(n=>metadata[kind].find(p=>p.key===n.key)??n).concat(metadata[kind].filter(n=>!s[kind].some(p=>p.key===n.key)));
    const next=targetsFor(s,old.fronts,old.backs);
    this.store.transaction(()=>{
      if(next.some((t,i)=>t.configVersion!==oldVersions[i])){
        this.log('config_boundary',{oldBatch:old.id,oldVersions,newVersions:next.map(t=>t.configVersion)});
        this.open(s,old.phase,old.fronts,old.backs,this.clock(),'config_change');
      }
      this.save(s);
    });
  }
  policyNode(t,s=this.state()){const front=s.fronts.find(n=>n.key===t.frontKey),back=s.backs.find(n=>n.key===t.backKey);return {...t,backSourceId:back?.sourceId??t.backSourceId,sourceIds:[front?.sourceId,front?.ordinarySourceId,back?.sourceId],nodeKeys:[front?.ordinaryKey,back?.ordinaryKey]};}
  allowed(t,at,now=this.clock(),state){const r=activeRules(this.store),n=this.policyNode(t,state);return !blocksEvaluation(this.store,at,at)&&proofAllowed(r,n,at,now);}
  matrixAllowed(s,front,backs,now){
    if(!s.quality?.cooldown)return true;
    return !backs.some(b=>s.backs.some(n=>n.key===b)&&s.fronts.some(n=>n.key===front)&&
      (s.quality.cooldown[this.pair(s,front,b).key]??0)>now);
  }
  candidateFronts(s=this.state(),now=this.clock()){
    const matrix=s.quality?.cooldown&&!s.settings.preferences?.enabled?(s.pending?.backs??this.batch(s.batchId)?.backs):null;
    const entries=keys=>filterEntries(currentRules(this.store),'chain',matrix?keys.filter(k=>this.matrixAllowed(s,k,matrix,now)):keys,k=>s.fronts.find(f=>f.key===k)??{});
    if(!s.unified){
      const frozen=activeRules(this.store).length&&s.frozen?this.evaluation(this.batch(s.frozen.batchId),now).targets.filter(r=>r.rankingEligible).map(r=>r.frontKey):s.frozen?.rows.map(r=>r.frontKey)??s.screenFronts;
      return entries(frozen.filter(k=>this.allowed({...s.fronts.find(n=>n.key===k),frontKey:k},now)));
    }
    return entries((s.frontQueue??[]).filter(q=>this.allowed({...s.fronts.find(n=>n.key===q.key),frontKey:q.key},now)).filter(q=>(s.qualified??[]).some(r=>r.key===q.key&&(r.exclusionRevision??0)===readPolicy(this.store).revision&&!blocksEvaluation(this.store,r.windowStart??r.at-6*3600000,r.windowEnd??r.at)&&now-r.at<=3600000&&s.fronts.some(n=>n.key===r.key&&n.configVersion===r.configVersion))).map(r=>r.key));
  }
  withPolicySnapshot(fn){
    // A policy lookup may open the ordinary SQLite database. Evaluate all
    // alternatives against one revision, then recheck on admission.
    const store=Object.create(this.store),policy=readPolicy(this.store);
    store.readExclusionPolicy=()=>policy;
    const book=readBook(this.store);store.readRuleBook=()=>book;
    const view=Object.create(this);
    view.store=store;
    return fn(view);
  }
  updateUnified(metadata){
    // Read the batch and the pool policy under the same writer lock as
    // reconciliation. A web edit cannot split a source refresh in two.
    if(!this.store.db.isTransaction)return this.store.transaction(()=>this.updateUnified(metadata));
    const s=this.state();if(!s)return;const b=this.batch(),now=this.clock();
    s.unified=true;s.qualified=metadata.qualified??[];s.frontQueue=metadata.frontQueue??s.qualified.map(n=>({key:n.key}));s.fronts=metadata.fronts;s.backs=metadata.backs;
    if(s.settings.preferences?.enabled){
      this.withPolicySnapshot(c=>{
        const current=b.focus&&(s.pool||s.focus?.plan.some(g=>g.locked?.length))?managedPaths(c,s,b,now):b;
        if(s.pool?.mode==='manual'){s.pending=null;s.reason='pool_manual';}
        else updateFocus(c,s,current,now,metadata.clientChoice);
        this.save(s);
      });
      return;
    }
    if(b.focus||s.focus){
      // Rebuild a common matrix only from fronts already admitted. Preserve
      // compatible path observations and let normal FIFO repair fill gaps.
      if(s.exploration)syncResidencies(s,[],now,readPolicy(this.store).revision);
      delete s.focus;
      if(b.focus){
        const backs=b.backs.filter(k=>s.backs.some(n=>n.key===k)).slice(0,5);
        const fronts=b.fronts.filter(k=>s.fronts.some(n=>n.key===k)&&this.matrixAllowed(s,k,backs,now)).slice(0,chainFronts(s));
        this.store.transaction(()=>{
          this.open(s,'steady',fronts.length&&backs.length?fronts:[],backs,now,'恢复均衡探索');
          s.expansion={fromBatch:b.id,evaluatedAt:now};this.prepareExpansion(s,now);this.save(s);
        });return;
      }
      if(!b.targets.length)s.repair={fronts:chainFronts(s),backs:5,phase:'steady'};
    }
    const fs=new Set(s.fronts.map(n=>n.key)),bs=new Set(s.backs.map(n=>n.key));
    const fronts=b.fronts.filter(k=>fs.has(k)),backs=b.backs.filter(k=>bs.has(k));
    const removed=fronts.length!==b.fronts.length||backs.length!==b.backs.length;
    const versions=targetsFor(s,fronts,backs);
    const changed=versions.some(t=>!sameObservation(b.targets.find(x=>x.key===t.key),t));
    const softChanged=versions.some(t=>t.configVersion!==b.targets.find(x=>x.key===t.key)?.configVersion);
    this.store.transaction(()=>{
      // Retire the old 5x9 repair gate at the natural metadata boundary.
      // Existing samples and path proofs remain untouched.
      if(b.phase==='back_screen'){
        const insufficient=fronts.length<2||backs.length<5;
        s.repair=insufficient?{fronts:Math.max(2,fronts.length),backs:Math.max(5,backs.length),phase:'back_screen'}:null;
        if(s.pending?.kind==='promote'||s.pending?.kind==='repair'&&(!insufficient||s.pending.needed!==Math.max(0,2-fronts.length)))s.pending=null;
      }
      if(!removed&&!changed){
        b.targets=versions.map(t=>{const prior=b.targets.find(x=>x.key===t.key);return {...prior,...inheritObservation(prior,t)};});
        this.store.db.prepare('UPDATE chain_batches SET body=? WHERE id=?').run(JSON.stringify(b),b.id);
        if(softChanged)this.log('fingerprint_update',{batchId:b.id,reason:'保留观察进度，当前版本使用现有轮次复核'},now);
      }
      if(removed||changed){
        if(removed&&b.phase!=='back_screen'&&!s.expansion)s.repair??={fronts:b.fronts.length,backs:b.backs.length,phase:b.phase};
        this.log('config_boundary',{oldBatch:b.id,removed,changed},now);
        this.open(s,b.phase,fronts,backs,now,removed?'成员已退出，等待受控补位':'config_change');
      }
      if(s.pending){
        const p=s.pending;
        if(p.backs.some(k=>!bs.has(k))||(p.retained??[]).some(k=>!fs.has(k))||changed||removed||softChanged)s.pending=null;
        else {const eligible=p.kind==='repair'&&p.targetPhase==='front_screen'?s.fronts.map(n=>n.key):this.candidateFronts(s,now);p.candidates=eligible.filter(k=>fs.has(k)&&!(p.retained??[]).includes(k)&&(p.kind!=='rotate'||!b.fronts.includes(k))&&(s.cooldown.front[k]??0)<=now);for(const k of Object.keys(p.checks))if(!fs.has(k)||p.checks[k].configVersion!==s.fronts.find(n=>n.key===k)?.configVersion)delete p.checks[k];}
      }
      if(s.expansion)this.prepareExpansion(s,now);
      if(s.repair&&!s.pending){
        const r=s.repair,current=this.batch(s.batchId),fronts=[...current.fronts],backs=[...current.backs];
        const availableBack=s.backs.filter(n=>this.allowed(n,now)).filter(n=>!backs.includes(n.key)&&(s.cooldown.back[n.key]??0)<=now);
        backs.push(...availableBack.slice(0,r.backs-backs.length).map(n=>n.key));
        const candidates=(r.phase==='front_screen'?s.fronts.map(n=>n.key):this.candidateFronts(s,now)).filter(k=>!fronts.includes(k)&&(s.cooldown.front[k]??0)<=now);
        const needed=r.fronts-fronts.length;
        if(backs.length<r.backs||candidates.length<needed)s.reason='候选不足：等待同版本普通池成绩或后置订阅，已停止缺失路径';
        else if(!needed){this.open(s,r.phase,fronts,backs,now,'删除成员后补位');s.repair=null;}
        else{s.pending={kind:'repair',targetPhase:r.phase,retained:fronts,backs,candidates,needed,checks:{},evaluatedAt:now,report:null};s.reason='缺失成员已退出，使用链式池预算复核补位';}
      }
      this.save(s);
    });
  }
  prepareExpansion(s,now,checks=s.pending?.kind==='grow'?s.pending.checks:{}){
    let b=this.batch(s.batchId);
    const backs=[...b.backs];
    backs.push(...s.backs.filter(n=>this.allowed(n,now)&&b.fronts.every(k=>this.matrixAllowed(s,k,[n.key],now))).filter(n=>!backs.includes(n.key)&&(s.cooldown.back[n.key]??0)<=now).slice(0,5-backs.length).map(n=>n.key));
    if(backs.length!==b.backs.length)b=this.open(s,'steady',b.fronts,backs,now,'逐步补齐9×5');
    s.repair=null;
    if(b.fronts.length===chainFronts(s)&&b.backs.length===5){
      this.log('expansion_complete',{batchId:b.id,fronts:chainFronts(s),backs:5,reason:'9×5 已补齐；新增组合观察及覆盖达标后才常态轮换'},now);
      s.expansion=null;s.pending=null;s.reason='9×5 已补齐，等待新增组合观察及有效覆盖达标';return;
    }
    const candidates=this.candidateFronts(s,now).filter(k=>!b.fronts.includes(k)&&(s.cooldown.front[k]??0)<=now);
    s.pending={kind:'grow',retained:[...b.fronts],backs:[...b.backs],candidates,needed:Math.max(0,chainFronts(s)-b.fronts.length),
      checks:Object.fromEntries(Object.entries(checks).filter(([k,c])=>candidates.includes(k)&&c.configVersion===s.fronts.find(n=>n.key===k)?.configVersion)),evaluatedAt:s.expansion.evaluatedAt,report:null};
    s.reason=`当前 ${b.fronts.length}×${b.backs.length}，逐步补齐9×5；已有组合继续采样；`+(candidates.length?'前置按 FIFO 每轮最多复核一个，合格即入场':'等待普通池同版本合格 FIFO 前置');
  }
  evaluation(batch=this.batch(),now=this.clock()){
    const s=this.state(),duration=batch.durationMs??(batch.phase==='steady'?s.settings.rotationMs:s.settings.stageMs);
    return this.summarize(batch,now,duration);
  }
  ranking(batch=this.batch(),now=this.clock(),window='24h',evaluation,pathsOnly=false){
    if(!Object.hasOwn(WINDOWS,window))throw Error('INVALID_CHAIN_WINDOW');
    const end=batch.endedAt??now,start=monitorWindow(this.store,end,WINDOWS[window]).start;
    const history=this.store.db.prepare('SELECT body,ended_at FROM chain_batches WHERE started_at<=? AND ended_at>? AND id<>? ORDER BY started_at DESC,rowid DESC').all(batch.startedAt,start,batch.id).map(r=>({...JSON.parse(r.body),endedAt:r.ended_at}));
    // Browsing can follow a continuously retained concrete path across normal
    // matrix rotations. Decision observations keep their original batch limits.
    const targets=batch.targets.map(target=>{
      let cursor=batch,node={...target,observationVersions:versionsFor(target),observationBatches:[...(target.observationBatches??[batch.id])]};
      for(const previous of history){
        if(previous.endedAt!==cursor.startedAt)break;
        const old=previous.targets.find(n=>n.key===target.key);
        if(!sameObservation(old,node))break;
        node.observationSince=Math.min(node.observationSince??batch.startedAt,old.observationSince??previous.startedAt);
        node.observationBatches=[...new Set([...node.observationBatches,...(old.observationBatches??[previous.id])])];
        node.observationVersions=[...new Set([...node.observationVersions,...versionsFor(old)])];cursor=previous;
      }
      return node;
    });
    // A retained path can reach into earlier batches. Reuse the decision
    // summary only when all boundaries, versions and batch lists also match.
    const same=evaluation?.durationMs===WINDOWS[window]&&targets.every((t,i)=>{
      const old=batch.targets[i];
      return t.observationSince===old.observationSince&&
        JSON.stringify(t.observationBatches)===JSON.stringify(old.observationBatches)&&
        JSON.stringify(t.observationVersions)===JSON.stringify(old.observationVersions);
    });
    const report=same?{...evaluation,targets:[...evaluation.targets],fronts:[...evaluation.fronts],backs:[...evaluation.backs]}:this.summarize({...batch,targets},now,WINDOWS[window],pathsOnly);
    // Viewing a shorter window cannot complete an observation or choose members.
    delete report.complete;
    delete report.rotation;
    for(const key of ['targets','fronts','backs'])report[key].sort((a,b)=>Number(b.rankingEligible)-Number(a.rankingEligible)||(key==='targets'?compare:compareAdjusted)(a,b));
    return {...report,window};
  }
  summarize(batch,now,duration,pathsOnly=false){
    const s=this.state();
    const end=batch.endedAt??now,clock=monitorWindow(this.store,end,duration),start=clock.start,window={now:end,duration,clock,producer:this.store.meta('producer'),delays:this.store.scheduleDelays(start,end)};
    // Use the covering (config_version,id) index before fetching batch metadata.
    const query=this.store.db.prepare(`SELECT r.id,r.round_id,r.detected_at,r.kind,r.raw_code,r.latency,r.admitted,r.provenance,r.exclusion,v.config_version
      FROM records r CROSS JOIN record_versions v INDEXED BY record_versions_config ON v.id=r.id CROSS JOIN chain_observations c ON c.id=r.id
      WHERE c.batch_id IN (SELECT value FROM json_each(?)) AND c.purpose='sample' AND r.node_key=? AND v.config_version IN (SELECT value FROM json_each(?)) AND r.detected_at>? AND r.detected_at<=? ORDER BY r.detected_at,r.id`);
    const events=this.store.db.prepare('SELECT * FROM events WHERE at>? AND at<=?').all(start,end);
    const latencies={front:new Map(),back:new Map()};
    const rules=activeRules(this.store);
    const paths=[],rounds=new Map();
    const readPath=(t,since)=>{
      this.check?.();
      return query.all(JSON.stringify(t.observationBatches??[batch.id]),t.key,JSON.stringify(versionsFor(t)),since,end);
    };
    const rows=batch.targets.map(target=>{const t=this.policyNode(target,s);
      const since=Math.max(t.observationSince??batch.startedAt,start);
      const rawRecords=readPath(t,since);
      const realtime=rules.length?analyzeNode({...t,active:!batch.endedAt},rawRecords,events.filter(e=>e.at>since),window):null;
      const records=evaluationRecords(rawRecords,t,rules),successes=records.filter(r=>r.admitted&&r.provenance==='production'&&r.kind==='success'&&Number.isFinite(r.latency)).map(r=>r.latency);
      if(!pathsOnly)for(const axis of ['front','back']){const key=t[axis+'Key'];if(key){if(!latencies[axis].has(key))latencies[axis].set(key,[]);for(const ms of successes)latencies[axis].get(key).push(ms);}}
      const node={...t,active:!batch.endedAt,first_seen:t.observationSince??batch.startedAt},boundaries=events.filter(e=>e.at>since);
      const score=input=>analyzeNode(node,input,boundaries,{...window,exclusions:rules});
      const {timeline,...analysis}=withEvidence(score(records),records,t,end);
      if(!pathsOnly&&batch.backs.length){
        indexRounds(rounds,records,paths.length,batch.targets.length);
        paths.push({target:t,since,raw:analysis,score});
      }
      const entered=t.observationSince??batch.startedAt;
      const excluded=excludedDuration(rules,t,entered,end,clock.pauses);
      const observationElapsedMs=elapsed(clock.pauses,entered,end)-excluded;
      const observationDueAt=observationDue(clock,entered,(t.observationUntil??entered+batch.durationMs)+excluded);
      return {...analysis,protocol:s.backs.find(b=>b.key===t.backKey)?.protocol,...(realtime?{currentState:realtime.currentState,currentFailureStreak:realtime.currentFailureStreak}:{}),batchId:batch.id,observationElapsedMs,observationDueAt};
    });
    const policy=currentRules(this.store);
    if(policy.custom){
      const exits=this.latestExits({targets:batch.targets,state:s});
      for(const n of rows){
        const exit=exits.find(e=>e.key===n.key&&e.version===n.configVersion);
        n.frontName=s.fronts.find(f=>f.key===n.frontKey)?.name;
        n.backName=s.backs.find(f=>f.key===n.backKey)?.name;
        n.protocol=s.backs.find(f=>f.key===n.backKey)?.protocol;
        n.pinned=!!s.focus?.plan?.find(g=>g.key===n.backKey)?.locked?.includes(n.frontKey);
        if(exit){
          const info=chainRegionReport(n,exit,end,s.settings.exitEveryMs);
          n.region=info.region;n.city=info.city;
          if(exit.verified&&!exit.manualExcluded&&end>=exit.at&&end-exit.at<s.settings.exitEveryMs)n.exitIP=exit.ip;
        }
      }
      decorate(this.store,'chain',rows,end,policy);
      for(const path of paths)path.raw=rows.find(r=>r.key===path.target.key);
    }
    // Exports use path scores, never partner-adjusted endpoint aggregates.
    if(pathsOnly)return {targets:rows,fronts:[],backs:[]};
    const commonMatrix=batch.fronts.length>=2&&batch.backs.length>=5&&batch.fronts.length*batch.backs.length===rows.length&&
      new Set(rows.map(r=>r.frontKey+'::'+r.backKey)).size===rows.length;
    const decisionExclusionHold=blocksEvaluation(this.store,start,end);
    const complete=!decisionExclusionHold&&(batch.focus?rows.length>0:s.unified&&batch.phase==='back_screen'?commonMatrix:rows.length===(batch.phase==='steady'?(batch.targetFrontCount??9)*5:45)&&!s.repair&&!s.expansion)&&rows.every(r=>r.evaluationEligible&&r.observationElapsedMs>=duration&&end>=r.observationDueAt);
    const context={...batch,windowStart:start,windowEnd:end};
    const fronts=batch.backs.length?aggregates(rows,'front',context,{latencies:latencies.front}):[];
    const backs=batch.backs.length?aggregates(rows,'back',context,{latencies:latencies.back}):[];
    if(paths.length){
      const evidence=partnerEvidence(batch,paths,rounds);
      // Reuse the raw scorer so a masked failure breaks a run, including across
      // restart and exclusion boundaries. Never mutate stored or raw results.
      const rescore=({target,since,score},mask)=>{
        const result=score(readPath(target,since).map(r=>mask.has(r.round_id)&&r.admitted&&r.provenance==='production'&&r.kind!=='success'
        ?{...r,admitted:0,exclusion:'PARTNER_OUTAGE'}:r));
        if(policy.custom)Object.assign(result,policy.evaluate('chain',result));
        return result;
      };
      correctPartners(fronts,'front',paths,evidence,rescore);
      correctPartners(backs,'back',paths,evidence,rescore);
    }
    const rotation=batch.phase==='steady'&&!batch.focus?rotationPlan({fronts:[...fronts].sort(compareAdjusted),backs:[...backs].sort(compareAdjusted)}):null;
    return {batchId:batch.id,phase:batch.phase,windowStart:start,windowEnd:end,durationMs:duration,activeMs:clock.activeMs,wallMs:clock.wallMs,elapsedMs:elapsed(clock.pauses,batch.startedAt,end),complete,decisionExclusionHold,
      coverage:Math.min(1,...rows.map(r=>r.coverage.ratio)),eligible:rows.filter(r=>r.evaluationEligible).length,targets:rows.sort(compare),
      fronts,backs,rotation,partnerPolicy};
  }
  undoExclusions(){return undoChain(this);}
  advance(){
    if(this.undoExclusions())return;
    if(this.state().pool?.mode==='manual'||this.state().focus||this.batch().focus||this.state().settings.preferences?.enabled)return;
    if(this.applyCapacity())return;
    const s=this.state();if(s.pending||s.repair&&!(s.unified&&s.phase==='back_screen'))return;
    const b=this.batch(),report=this.evaluation(b),now=this.clock();
    reviewMatrix(this,s,b,now,report);
    if(blocksEvaluation(this.store,report.windowStart,report.windowEnd)){s.reason='轮换评价窗口包含已排除时段，继续采样等待窗口移出';this.save(s);return;}if(!report.complete){s.reason=report.elapsedMs<report.durationMs?'观察周期尚未结束':'有效覆盖不足，延长观察';this.save(s);return;}
    if(b.phase==='steady'&&!currentRules(this.store).plan.normal){s.reason='方案已暂停常规轮换';this.save(s);return;}
    this.store.transaction(()=>{
      this.log('evaluated',{batchId:b.id,phase:b.phase,windowStart:report.windowStart,windowEnd:now,fronts:report.fronts,backs:report.backs,coverage:report.coverage});
      if(s.phase==='front_screen'){
        s.frozen={at:now,batchId:b.id,windowStart:report.windowStart,windowEnd:now,scoreVersion:SCORE_VERSION,rows:report.targets};
        const fronts=report.targets.slice(0,5).map(r=>r.frontKey),backs=draw(s.backs.filter(n=>this.allowed(n,now)),9,this.rng).map(r=>r.key);
        if(backs.length!==9){s.reason='后置候选不足9个，保留当前阶段';this.save(s);return;}
        this.log('fronts_frozen',{batchId:b.id,at:now,fronts});this.open(s,'back_screen',fronts,backs,now,'front_screen_complete');
      }else if(s.phase==='back_screen'){
        const selection=selectBacks(report,b,this.latestExits(),now,s.settings.exitEveryMs);
        const backs=selection.selected;
        if(backs.length<5){s.reason='后置有效组合路径核验不足5个，保留当前矩阵等待自然核验';this.save(s);return;}
        report.backSelection=selection;
        const retained=s.unified?[...b.fronts]:[];
        if(s.unified){
          this.log('promotion',{fromBatch:b.id,evaluatedAt:now,committedAt:now,fronts:retained,backs,evidenceMatrix:{fronts:b.fronts.length,backs:b.backs.length,combinations:b.targets.length},evaluation:report});
          s.expansion={fromBatch:b.id,evaluatedAt:now,evidenceFronts:b.fronts.length,evidenceBacks:b.backs.length};
          this.open(s,'steady',retained,backs,now,'后置筛选完成，逐步扩容至9×5');
          this.prepareExpansion(s,now);this.save(s);return;
        }
        s.pending={exclusionRevision:readPolicy(this.store).revision,kind:'promote',backs,retained,candidates:this.candidateFronts(s,now).filter(k=>!retained.includes(k)&&(s.cooldown.front[k]??0)<=now),needed:chainFronts(s)-retained.length,checks:{},evaluatedAt:now,report};
        s.reason='后置初筛完成，使用链式预算复核普通池 FIFO 前置';this.log('recheck_started',{kind:'promote',backs,batchId:b.id});
      }else{
        const {outFront,outBack,reason}=report.rotation;
        const rules=currentRules(this.store);
        if(!rules.plan.normal||report.targets.some(n=>(n.frontKey===outFront||n.backKey===outBack)&&n.ruleFlags?.protect)){
          s.reason='轮换受规则保护';this.save(s);return;
        }
        const fronts=outFront?this.candidateFronts(s,now).filter(k=>!b.fronts.includes(k)&&(s.cooldown.front[k]??0)<=now):[];
        const available=outBack?s.backs.filter(n=>this.allowed(n,now)&&b.fronts.every(k=>this.matrixAllowed(s,k,[n.key],now))&&!b.backs.includes(n.key)&&(s.cooldown.back[n.key]??0)<=now):[];
        const untested=available.filter(n=>!s.testedBacks.includes(n.key));
        const incoming=outBack?draw(untested.length?untested:available,1,this.rng)[0]:null;
        if((outFront&&!fronts.length)||(outBack&&!incoming)){
          this.log('rotation_skipped',{batchId:b.id,reason:outFront&&!fronts.length?'无冷却期外的已测前置候选':'无冷却期外的后置候选',evaluation:report});
          this.open(s,'steady',b.fronts,b.backs,now,'候选不足，保留当前成员');
        }else if(!outFront){
          // There is no incoming front to recheck. Commit at the sampled
          // boundary without scheduling an empty round or touching front FIFO.
          const backs=b.backs.map(k=>k===outBack?incoming.key:k);
          this.log('rotation',{kind:'rotate',fromBatch:b.id,evaluatedAt:now,committedAt:now,reason,
            admissionEvidence:[],outFront:null,outBack,fronts:b.fronts,backs,evaluation:report},now);
          s.cooldown.back[outBack]=now+s.settings.cooldownMs;
          this.open(s,'steady',b.fronts,backs,now,'仅后置轮换完成');
        }else{
          s.pending={exclusionRevision:readPolicy(this.store).revision,kind:'rotate',backs:b.backs.map(k=>k===outBack?incoming.key:k),retained:b.fronts.filter(k=>k!==outFront),candidates:fronts,needed:1,
            checks:{},evaluatedAt:now,report,outFront,outBack};
          s.reason=reason+'，等待替补前置复核';this.log('recheck_started',{kind:'rotate',batchId:b.id,reason,outFront,outBack,inBack:incoming?.key??null});
        }
      }
      this.save(s);
    });
  }
  recheckTargets(){
    const s=this.state(),p=s.pending;if(!p)return [];
    const now=this.clock(),good=p.candidates.filter(k=>this.allowed({...s.fronts.find(n=>n.key===k),frontKey:k},p.checks[k]?.at)&&p.checks[k]?.up&&p.checks[k].configVersion===s.fronts.find(n=>n.key===k)?.configVersion&&now-p.checks[k].at<=s.settings.recheckFreshMs);
    const remaining=p.needed-good.length;
    return targetsFor(s,p.candidates.filter(k=>this.allowed({...s.fronts.find(n=>n.key===k),frontKey:k},now)&&!good.includes(k)&&(!p.checks[k]||p.checks[k].configVersion!==s.fronts.find(n=>n.key===k)?.configVersion||now-p.checks[k].at>s.settings.recheckFreshMs)).slice(0,Math.max(0,['grow','focus'].includes(p.kind)?Math.min(1,remaining):remaining)));
  }
  finishRechecks(results){
    if(this.undoExclusions())return;
    const s=this.state(),p=s.pending;if(!p)return;
    const now=this.clock();if(p.kind==='focus')return this.withPolicySnapshot(c=>this.store.transaction(()=>{
      const latest=this.state();
      if(latest.batchId!==s.batchId||latest.pool?.serial!==s.pool?.serial||latest.pool?.mode==='manual')return;
      return finishFocus(c,latest,p,results,now);
    }));
    if(p.report&&blocksEvaluation(this.store,p.report.windowStart,p.report.windowEnd)){s.pending=null;s.reason='评价引用已排除时段，取消待执行轮换';this.save(s);return;}if(['rotate','promote'].includes(p.kind)&&(p.exclusionRevision??0)!==readPolicy(this.store).revision){s.pending=null;s.reason='排除规则已变化，重新评价';this.save(s);return;}
    if(p.backs.some(k=>!this.allowed(s.backs.find(n=>n.key===k),now))){s.reason='手动排除期间等待成员恢复';this.save(s);return;}
    for(const r of results){
      if(!this.allowed(r,r.detectedAt??now)||!p.candidates.includes(r.frontKey)||r.configVersion!==s.fronts.find(n=>n.key===r.frontKey)?.configVersion)continue;
      p.checks[r.frontKey]={at:now,up:r.kind==='success'&&r.exitVerified===true,code:r.code,configVersion:r.configVersion};
    }
    // Recompute eligibility once after the metadata refresh. Rebuilding the
    // entire FIFO for each candidate stalls the next round on large pools.
    const eligible=s.unified&&!(p.kind==='repair'&&p.targetPhase==='front_screen')?new Set(this.candidateFronts(s,now)):null;
    const good=p.candidates.filter(k=>{
      const check=p.checks[k];
      if(!check?.up||now-check.at>s.settings.recheckFreshMs||(eligible&&!eligible.has(k)))return false;
      const front=s.fronts.find(n=>n.key===k);
      return front&&check.configVersion===front.configVersion&&this.allowed({...front,frontKey:k},check.at,now,s);
    });
    this.store.transaction(()=>{
      if(p.kind==='grow'){
        const b=this.batch();
        if(good.length&&b.fronts.length<chainFronts(s)){
          const fronts=[...b.fronts,...good.filter(k=>!b.fronts.includes(k)).slice(0,1)];
          this.log('expansion_admission',{admissionEvidence:good.slice(0,1).map(key=>({key,times:[p.checks[key].at],windows:s.unified?(s.qualified??[]).filter(q=>q.key===key).map(q=>[q.windowStart??q.at-6*3600000,q.windowEnd??q.at]):[]})),fromBatch:b.id,fronts,backs:b.backs,inFront:fronts.at(-1),reason:'FIFO 前置通过链式预算复核，保留已有组合观察'},now);
          this.open(s,'steady',fronts,b.backs,now,'逐步补齐9×5');
        }
        this.prepareExpansion(s,now,p.checks);this.save(s);return;
      }
      if(good.length>=p.needed){
        const fronts=[...(p.retained??[]),...good.slice(0,p.needed)];
        const record={admissionEvidence:good.slice(0,p.needed).map(key=>({key,times:[p.checks[key].at],windows:s.unified?(s.qualified??[]).filter(q=>q.key===key).map(q=>[q.windowStart??q.at-6*3600000,q.windowEnd??q.at]):[]})),kind:p.kind,fromBatch:s.batchId,evaluatedAt:p.evaluatedAt,committedAt:now,outFront:p.outFront??null,outBack:p.outBack??null,fronts,backs:p.backs,evaluation:p.report};
        if(p.kind==='rotate'){
          record.reason=p.report?.rotation?.reason;
          s.cooldown.front[p.outFront]=now+s.settings.cooldownMs;
          if(p.outBack)s.cooldown.back[p.outBack]=now+s.settings.cooldownMs;
        }
        this.log(p.kind==='rotate'?'rotation':p.kind==='repair'?'repair':'promotion',record);this.open(s,p.kind==='repair'?p.targetPhase:'steady',fronts,p.backs,now,p.kind==='rotate'?(p.outBack?'双向轮换完成':'仅前置轮换完成'):p.kind==='repair'?'删除成员后补位':'后置初筛完成');if(p.kind==='repair')s.repair=null;
      }else if(p.candidates.every(k=>p.checks[k]&&now-p.checks[k].at<=s.settings.recheckFreshMs)){
        if(p.kind==='rotate'){
          const b=this.batch();this.log('rotation_skipped',{batchId:b.id,reason:'普通池 FIFO 前置近期连通性/出口复核均未通过',evaluation:p.report});this.open(s,'steady',b.fronts,b.backs,now,'复核无合格替补，保留当前成员');
        }else{s.reason='近期复核合格前置不足'+p.needed+'个，等待普通池新候选及复核冷却';}
      }
      this.save(s);
    });
  }
  capacityPreview(frontCount,now=this.clock(),evaluation) {
    validateCapacity(frontCount,0,MAX_CHAIN_FRONTS);
    const s=this.state(),b=this.batch();evaluation??=this.evaluation(b,now);
    if(b.focus||s.settings.preferences?.enabled)return {
      current:b.fronts.length,target:null,backs:b.backs.length,combinations:s.settings.preferences?.budget,
      blocked:true,ready:false,excess:0,outgoing:[],note:'偏好模式按组合预算分配名额'
    };
    const changing=frontCount!==chainFronts(s),excess=Math.max(0,b.fronts.length-frontCount);
    const outgoing=(excess?evaluation.fronts.slice(-excess):[]).map(n=>({key:n.key,name:n.name,riskScore:n.riskScore}));
    return {current:b.fronts.length,target:frontCount,backs:5,combinations:frontCount*5,excess,outgoing,
      blocked:changing&&(b.phase!=='steady'||Boolean(s.pending||s.repair||s.expansion)),
      ready:evaluation.complete,notBefore:Math.max(now,...evaluation.targets.map(t=>t.observationDueAt??now)),
      waitingReason:evaluation.decisionExclusionHold?'评价窗口包含手动排除时段，等待保护解除':evaluation.complete?'等待自然轮次结束时应用':'等待完整矩阵观察及有效覆盖达标',
      note:excess?'完整矩阵观察及有效覆盖达标后，在自然轮次结束时按跨后置风险移出前置及对应组合；执行时复评，保留其余组合观察和全部历史。':frontCount>b.fronts.length?'下一自然轮次开始逐个复核 FIFO 前置，已有组合继续采样，新增组合独立观察。':'已达到目标矩阵。'};
  }
  applyCapacity() {
    return this.store.transaction(()=>{
      const s=this.state(),target=targetFronts(s),current=chainFronts(s),b=this.batch(),now=this.clock();
      if(target===current||b.phase!=='steady'||s.pending||s.repair||s.expansion)return false;
      const report=this.evaluation(b,now);
      if(target<current&&!report.complete)return true;
      s.capacityFronts=target;
      const outgoing=target<current?report.fronts.slice(target).map(n=>n.key):[];
      const fronts=b.fronts.filter(k=>!outgoing.includes(k));
      for(const key of outgoing)s.cooldown.front[key]=now+s.settings.cooldownMs;
      this.log('capacity',{from:current,to:target,outgoing,fronts,backs:b.backs,fromBatch:b.id,evaluation:report},now);
      this.open(s,'steady',fronts,b.backs,now,'capacity_change');
      if(target>current){s.expansion={fromBatch:b.id,evaluatedAt:now};this.prepareExpansion(s,now);}
      this.save(s);return true;
    });
  }
  configure(input){
    if(!input||typeof input!=='object'||Array.isArray(input)||!Object.keys(input).length||Object.keys(input).some(k=>!['rotationHours','frontCount','adaptiveConcurrency','preferences','backRotationDays','backProtectionDays'].includes(k))||
      ('adaptiveConcurrency' in input&&typeof input.adaptiveConcurrency!=='boolean')||
      ('rotationHours' in input&&(!Number.isFinite(input.rotationHours)||input.rotationHours<1||input.rotationHours>168)))throw Error('INVALID_CHAIN_SETTINGS');
    for(const k of ['backRotationDays','backProtectionDays'])if(k in input&&(!Number.isInteger(input[k])||input[k]<1||input[k]>90))throw Error('INVALID_CHAIN_SETTINGS');
    if('frontCount' in input)validateCapacity(input.frontCount,0,MAX_CHAIN_FRONTS);
    return this.store.transaction(()=>{
      const s=this.state();
      if('preferences' in input){
        if(!s.unified)throw Error('INVALID_CHAIN_SETTINGS');
        if(s.pool?.mode==='manual'||Object.values(s.pool?.holds??{}).some(h=>h.reserve)||
          (!input.preferences?.groups&&Object.keys(s.pool?.holds??{}).length))throw Error('CHAIN_TRANSITION_PENDING');
        if(input.preferences?.basis!==undefined&&input.preferences.basis!==treeBasis(s))throw Error('CHAIN_TREE_CHANGED');
        if(input.preferences?.mode==='independent'){
          if(!input.preferences.basis||s.settings.preferences?.groups||this.batch(s.batchId).backs.length)throw Error('INVALID_CHAIN_SETTINGS');
          s.settings.preferences=independentDefaults(s,this.batch(s.batchId));
        }else s.settings.preferences=input.preferences?.groups!==undefined?treeSettings(input.preferences,s):
          preferences(input.preferences,s.backs,s.settings.preferences);
        if(s.pool?.mode==='auto'&&s.settings.preferences?.groups?.some(g=>g.pinned||g.locked.length))s.pool.mode='mixed';
        s.settings.preferenceRevision=(s.settings.preferenceRevision??0)+1;
        input={...input,preferences:s.settings.preferences};
      }
      if(s.settings.preferences?.enabled&&'frontCount' in input)throw Error('INVALID_CHAIN_SETTINGS');
      if(s.pending&&s.pending.kind!=='focus'&&('frontCount' in input||'rotationHours' in input))throw Error('CHAIN_TRANSITION_PENDING');
      if('frontCount' in input){
        if(this.capacityPreview(input.frontCount).blocked)throw Error('CHAIN_TRANSITION_PENDING');
        s.settings.frontCount=input.frontCount;
      }
      for(const k of ['backRotationDays','backProtectionDays'])if(k in input)s.settings[k]=input[k];
      if('rotationHours' in input)s.settings.rotationMs=input.rotationHours*3600000;
      if('adaptiveConcurrency' in input&&input.adaptiveConcurrency!==(s.settings.adaptiveConcurrency??true)){
        s.settings.adaptiveConcurrency=input.adaptiveConcurrency;
        s.settings.concurrencyGeneration=(s.settings.concurrencyGeneration??0)+1;
      }
      this.store.meta('chain',s);this.log('settings',input);
      return {rotationHours:s.settings.rotationMs/3600000,frontCount:targetFronts(s),adaptiveConcurrency:s.settings.adaptiveConcurrency??true};
    });
  }
  latestExits({targets,state=this.state()}={}){
    const current=new Map(this.batch(state?.batchId)?.targets.map(t=>[t.key,t]));
    let rows;
    if(targets){
      const latest=this.store.db.prepare('SELECT body FROM chain_exits WHERE node_key=? AND version=? ORDER BY at DESC,rowid DESC LIMIT 1');
      rows=targets.map(t=>latest.get(t.key,t.configVersion)).filter(Boolean);
    }else rows=this.store.db.prepare('SELECT body FROM (SELECT body,ROW_NUMBER() OVER (PARTITION BY node_key,version ORDER BY at DESC,rowid DESC) rank FROM chain_exits) WHERE rank=1').all();
    return rows.map(r=>{
      const e=JSON.parse(r.body),t=current.get(e.key);
      // Deferred verification cannot revive proof from a previous admission.
      if(t&&t.configVersion===e.version&&e.at<t.observationSince)return null;
      return {...e,manualExcluded:t?!this.allowed(t,e.at,this.clock(),state):false};
    }).filter(Boolean);
  }
  report({now=this.clock(),batchId,window,table=false,exportOnly=false}={}){
    if(window!==undefined&&!Object.hasOwn(WINDOWS,window))throw Error('INVALID_CHAIN_WINDOW');
    const s=this.state();if(!s)return {state:'not_started'};
    const batch=this.batch(batchId??s.batchId);if(!batch)return null;
    if(exportOnly){
      const producer=this.store.meta('producer'),round=this.store.meta('chainRound');
      const ranking=this.ranking(batch,now,window,undefined,true);
      return {batch,ranking,round,producer,poolHolds:s.pool?.holds,sourceError:s.sourceError,settings:s.settings,
        state:producer?.state==='running'&&now-producer.heartbeat<70000?'running':'stopped',
        ruleRevision:currentRules(this.store).revision,tree:s.unified?{groups:groupsFor(s)}:null,
        exits:this.latestExits({state:s})};
    }
    const evaluation=this.evaluation(batch,now),producer=this.store.meta('producer'),exits=this.latestExits({targets:table?batch.targets:null,state:s}).map(exit=>{
      const target=batch.targets.find(t=>t.key===exit.key&&t.configVersion===exit.version);
      return target?{...exit,...chainRegionReport(target,exit,now,s.settings.exitEveryMs)}:exit;
    });
    const ranking=window===undefined?evaluation:this.ranking(batch,now,window,evaluation);
    const backSelection=batch.phase==='back_screen'?selectBacks(evaluation,batch,exits,now,s.settings.exitEveryMs):null;
    const eligibleFronts=this.candidateFronts(s,now),eligibleFrontSet=new Set(eligibleFronts);
    const preview=chainPreview({state:s,batch,evaluation,exits,now,collectorAvailable:producer?.state==='running'&&now-producer.heartbeat<70000,eligibleFronts,backSelection,
      projectedBacks:backSelection?selectBacks(evaluation,batch,exits,now,s.settings.exitEveryMs,5,{projection:true}):null});
    const logs=table?[]:this.store.db.prepare('SELECT at,kind,body FROM chain_log ORDER BY at DESC,rowid DESC LIMIT 40').all().map(r=>({at:r.at,kind:r.kind,...JSON.parse(r.body)}));
    const round=this.store.meta('chainRound'),current=batch.id===s.batchId?batch:this.batch();
    const plan=chainPlan(s.settings,current,round,producer?.session,now);
    const policy=currentRules(this.store);
    return {poolMode:s.pool?.mode??'mixed',ruleNotice:basicNotice(policy,'chain'),ruleRevision:policy.revision,state:producer?.state==='running'&&now-producer.heartbeat<70000?'running':'stopped',now,producer,phase:s.phase,reason:s.reason?.replace(/(^|补齐|扩容至)9×5/g,(_,prefix)=>prefix+targetFronts(s)+'×5'),
      tree:s.unified?treeReport(s,eligibleFrontSet,now,evaluation):null,
      backOptions:s.backs.map(({key,name,sourceId})=>({key,name,sourceId})),
      focus:s.focus?{normal:focusQuota(s,policy.plan,now,batch.targets),plan:s.focus.plan,client:s.focus.follow?.client,status:s.focus.follow?.status,
        current:s.focus.follow?.key,group:s.focus.follow?.group,options:s.focus.follow?.options,
        lastActive:s.focus.follow?.lastActive,at:s.focus.follow?.at,scheduledBack:s.pending?.kind==='focus'?s.pending.backs[0]:null}:null,
      maxFronts:MAX_CHAIN_FRONTS,concurrency:{adaptive:plan.adaptive,limit:plan.limit,exitBatch:EXIT_BATCH},
      frontQueue:(s.frontQueue??[]).map((q,i)=>({...q,position:i+1,name:s.fronts.find(n=>n.key===q.key)?.name??q.key,skipReason:batch.fronts.includes(q.key)?'current_member':(s.cooldown.front[q.key]??0)>now?'cooldown':!eligibleFrontSet.has(q.key)?'ordinary_unqualified':s.pending?.checks[q.key]&&!s.pending.checks[q.key].up&&now-s.pending.checks[q.key].at<=s.settings.recheckFreshMs?'recheck_failed':null})),
      settings:s.settings,scoreVersion:policy.custom?SCORE_VERSION+'+rules-'+policy.revision:SCORE_VERSION,rankingPolicy:RANKING_POLICY,batch,evaluation,ranking,frozen:s.frozen,qualifiedFronts:s.qualified?.length??null,repair:s.repair??null,
      capacityPlan:this.capacityPreview(targetFronts(s),now,batch.id===s.batchId?evaluation:undefined),
      matrixPlan:batch.focus?{fronts:null,backs:s.focus?.plan.length??0,combinations:s.settings.preferences?.budget,
        currentFronts:batch.fronts.length,currentBacks:batch.backs.length,currentCombinations:batch.targets.length,
        effective:batch.targets.length===s.settings.preferences?.budget,condition:'偏好后置按独立名额补位和轮换'}:{fronts:targetFronts(s),backs:5,combinations:targetFronts(s)*5,currentFronts:batch.fronts.length,currentBacks:batch.backs.length,currentCombinations:batch.targets.length,expanding:Boolean(s.expansion),missingFronts:Math.max(0,targetFronts(s)-batch.fronts.length),effective:batch.phase==='steady'&&batch.fronts.length===targetFronts(s)&&batch.backs.length===5,
        after:evaluation?.targets?.length?Math.max(...evaluation.targets.map(t=>t.observationDueAt)):batch.startedAt+batch.durationMs,condition:targetFronts(s)<batch.fronts.length?'等待当前完整观察、有效覆盖及排除时段保护条件满足后缩容':`已有组合继续采样；前置按 FIFO 逐个复核补齐 ${targetFronts(s)}×5；完整矩阵观察及覆盖达标后才常态轮换`},
      backSelection,preview,
      pending:s.pending?{kind:s.pending.kind,needed:s.pending.needed,checked:Object.keys(s.pending.checks).length,passed:Object.values(s.pending.checks).filter(c=>c.up&&now-c.at<=s.settings.recheckFreshMs).length}:null,
      round,sourceError:s.sourceError,sourceRefreshedAt:s.sourceRefreshedAt,
      exits,
      batches:this.store.db.prepare('SELECT id,phase,started_at,ended_at FROM chain_batches ORDER BY started_at DESC,rowid DESC LIMIT 60').all(),logs};
  }
}
