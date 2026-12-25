import {selectionFilter} from './export-filter.mjs';
import {validateSelection} from './stability-web/selection-tree.mjs';
import {emptyFilter,validateFilter} from './stability-web/node-filter.mjs';
import {compareAction} from './rule-batch.mjs';
import {compilePlan} from './rule-model.mjs';
import {digest} from './core.mjs';
import {chainRegionReport} from './chain-regions.mjs';
import {signature} from './subscription-model.mjs';
import {poolTrimPlans} from './export-pool-trim.mjs';
import {RANKING_POLICY} from './stability-analysis.mjs';
import {excludedAt,proofAllowed} from './manual-exclusions.mjs';
import {DEFAULT_POLICY,normalizePolicy,pathEvidence,comparePolicy} from './path-policy.mjs';
export const DEFAULT_EXPORT={allowNewAdmissions:false,guided:false,groupScope:'all',selectedBacks:[],independent:false,perBackLimit:5,pathRules:{},diverse:false,confirmChanges:false,scope:'pool-first',mode:'follow',routingMode:'fixed-paths',target:'mihomo',policy:DEFAULT_POLICY,frontLimit:9,backLimit:5,pairLimit:45,window:'24h',verifiedOnly:false,pinFronts:[],pinBacks:[],pinPairs:[],excludeFronts:[],excludeBacks:[],excludePairs:[],fixedPairs:[],templateId:'',inherit:{rules:true,dns:true,hosts:true,sniffer:true,ipv6:true,geo:true,connections:true},local:{port:7890,allowLan:false,controller:'',secret:'',tun:false},regionFallback:'chain',allowExternal:false};
export const pairId=(f,b)=>f+'::'+b;
export function settings(value={},ordinary=false){
 const s={...structuredClone(DEFAULT_EXPORT),...value,inherit:{...DEFAULT_EXPORT.inherit,...value.inherit},local:{...DEFAULT_EXPORT.local,...value.local}};
 const bad=()=>{throw Error('EXPORT_INVALID_SETTINGS');};
 if(s.tree!=null){
  s.tree=structuredClone(validateSelection(s.tree));
  if(s.filters===undefined)s.filters=emptyFilter();
 }
 if(s.filters!==undefined)s.filters=structuredClone(validateFilter(s.filters));
 if(typeof s.guided!=='boolean'||!['all','pinned','custom'].includes(s.groupScope))bad();
 if(s.guided){
  s.independent=s.routingMode==='per-back';
  s.mode=s.routingMode==='fixed-paths'?'fixed':'follow';
  if(s.independent)s.scope='pool';
 }
 if(!['pool','pool-first','manual'].includes(s.scope)||!['follow','fixed'].includes(s.mode)||!['fixed-paths','free','per-back'].includes(s.routingMode)||!['6h','24h','1week'].includes(s.window)||!['chain','reject'].includes(s.regionFallback))bad();
 if(['allowNewAdmissions','independent','diverse','confirmChanges'].some(k=>typeof s[k]!=='boolean')||
    !Number.isInteger(s.perBackLimit)||s.perBackLimit<1||s.perBackLimit>100||
    !s.pathRules||typeof s.pathRules!=='object'||Array.isArray(s.pathRules)||Object.keys(s.pathRules).length>2000)bad();
 for(const [key,rule] of Object.entries(s.pathRules)){
  if(!key||key.length>200||!rule||!['risk','latency'].includes(rule.by)||
     (rule.limit!==undefined&&(!Number.isInteger(rule.limit)||rule.limit<1||rule.limit>100))||Object.keys(rule).some(k=>!['limit','by'].includes(k)))bad();
 }
 s.policy=normalizePolicy(s.target,s.policy,ordinary);
 for(const [k,max] of [['frontLimit',100],['backLimit',100],['pairLimit',1000]])if(!Number.isInteger(s[k])||s[k]<1||s[k]>max)bad();
 for(const k of ['pinFronts','pinBacks','pinPairs','excludeFronts','excludeBacks','excludePairs','fixedPairs','selectedBacks']){if(!Array.isArray(s[k])||s[k].length>2000||s[k].some(x=>typeof x!=='string'||x.length>200))bad();s[k]=[...new Set(s[k])];}
 for(const v of [s.verifiedOnly,s.allowExternal,...Object.values(s.inherit),s.local.allowLan,s.local.tun])if(typeof v!=='boolean')bad();
 if(typeof s.templateId!=='string'||s.templateId.length>100||!Number.isInteger(s.local.port)||s.local.port<0||s.local.port>65535||typeof s.local.secret!=='string'||s.local.secret.length>512||typeof s.local.controller!=='string'||s.local.controller&&!/^127\.0\.0\.1:\d{1,5}$/.test(s.local.controller))bad();
 if(s.local.controller&&(!s.local.secret||Number(s.local.controller.split(':')[1])>65535||Number(s.local.controller.split(':')[1])<1))bad();
 return s;
}
export function chainFrontIdentity(f){
 return {key:f.chainKey??f.key,source:f.chainSourceId??f.sourceId,
   version:f.chainConfig&&signature(f.chainConfig)!==signature(f.config)?f.configVersion:f.chainVersion??f.configVersion};
}
// Resolve monitor membership on every preview and unattended run. Never
// store the resulting list as manual pins in the draft or published recipe.
export function monitoredPins(chain){
 const p=chain.settings?.preferences;
 if(!p?.enabled)return [];
 const groups=chain.tree?.groups??p.groups??[];
 return [...new Set([...groups.filter(g=>g.pinned||g.locked?.length).map(g=>g.key),
  ...(!p.groups?p.items??[]:[]).map(n=>n.key)])];
}
export function selectExport(data,evidence={},input={},now=Date.now(),reviewedIds){
 const recipe=settings(input),s=structuredClone(recipe),pinIssues=new Map(),errors=[],warnings=[],all=Object.values(data.sources??{}).flatMap(src=>(src.nodes??[]).map(n=>({...n,kind:src.kind,enabled:src.enabled,sourceName:src.name}))),fronts=all.filter(n=>n.kind==='front'),backs=all.filter(n=>n.kind==='back');
 const ordinary=new Map((evidence.ordinary??[]).map(n=>[n.key,n])),chain=evidence.chain??{},targets=chain.batch?.targets??[],rank=new Map((chain.ranking?.targets??[]).map(n=>[n.key,n])),exits=new Map((chain.exits??[]).map(n=>[n.key+'@'+n.version,n]));
 if(s.tree&&(!s.guided||s.routingMode!=='per-back'))throw Error('EXPORT_INVALID_SETTINGS');
 const filter=selectionFilter(s,false,evidence,now);
 const grouped=s.guided&&s.routingMode==='per-back';
 const monitored=new Set(targets.map(t=>t.backKey)),monitorPins=monitoredPins(chain);
 const scopeKeys=grouped?new Set(s.groupScope==='pinned'?monitorPins:s.groupScope==='custom'?s.selectedBacks:monitored):null;
 if(s.guided){
  if(s.routingMode==='free'){
   const total=s.frontLimit*s.backLimit;
   if(total>1000)errors.push('自由搭配最多支持 1000 条组合，请减少前置或后置数量。');
   s.pairLimit=Math.min(1000,total);
  }else{
   // Group quotas or the explicit list determine actual counts. Old global
   // limits remain available for a later switch back to free selection.
   s.frontLimit=s.backLimit=s.pairLimit=1000;
   if(grouped){
    for(const k of s.pinBacks)scopeKeys.add(k);
    for(const id of s.pinPairs)scopeKeys.add(id.split('::')[1]);
    for(const k of s.excludeBacks)scopeKeys.delete(k);
    if(!scopeKeys.size)errors.push(s.groupScope==='pinned'?'没有固定后置，请先在链式监控中固定后置或组合。':'请选择至少一个在监后置。');
   }else{
    s.pinFronts=[];s.pinBacks=[];s.pinPairs=[];
    if(!s.fixedPairs.length)errors.push('请勾选至少一条要导出的组合。');
   }
  }
 }
 if(reviewedIds&&!s.tree){s.mode='fixed';s.fixedPairs=reviewedIds;}
 const perBack=s.routingMode==='per-back',rules=evidence.exclusions??[];
 const independent=perBack&&s.independent;
 const unconfirmed=new Set(targets.filter(t=>t.retainedSample===false).map(t=>t.key));
 const waiting=new Set(targets.filter(t=>t.awaitingRotation).map(t=>t.key));
 let held=0;
 const currentTargets=new Map(targets.map(t=>[t.key,t.configVersion]));
 const measuredFronts=new Set(targets.map(t=>t.frontKey));
 const freshMs=chain.settings?.exitEveryMs??21600000;
 const pinnedFronts=new Set(s.pinFronts),pinnedBacks=new Set(s.pinBacks),pinnedPairs=new Set(s.pinPairs);
 const excludeFronts=new Set(s.excludeFronts),excludeBacks=new Set(s.excludeBacks),excludePairs=new Set(s.excludePairs);
 const fixedPairs=new Set(s.mode==='fixed'?s.fixedPairs:[]),missing=new Set([...pinnedPairs,...fixedPairs]);
 const available=n=>n.enabled&&n.present!==false&&!n.migrationOnly;
 const axes=new Set(targets.flatMap(t=>[t.frontKey,t.backKey]));
 const members=all.map(n=>({key:n.key,name:n.name,kind:n.kind,source:n.sourceName,available:available(n),status:!n.enabled?'来源已停用':n.present===false?'成员已失效':n.migrationOnly?'旧迁移定义已失效':'可用',ordinaryMonitored:!!ordinary.get(n.key)?.active,chainMonitored:axes.has(n.chainKey??n.key)}));
 for(const [list,kind]of [[s.pinFronts,'front'],[s.pinBacks,'back']])for(const k of list){const n=all.find(n=>n.key===k&&n.kind===kind);if(!n||!available(n)){
  const message='固定成员缺失、失效或停用：'+(n?.name??k);
  pinIssues.set(message,{code:'PIN_UNAVAILABLE',id:k});errors.push(message);
 }}
 if(!s.tree&&fronts.length*backs.length>250000)throw Error('EXPORT_CANDIDATES_TOO_LARGE');
 const policyRules=evidence.rulePlan&&compilePlan(evidence.rulePlan);
 const candidates=[],poolEvidence=new Map();const excluded={disabled:0,manual:0,scope:0,verification:0,...(independent?{evidence:0}:{})};
 const monitoredByFront=Map.groupBy(targets,t=>t.frontKey),backByKey=new Map(backs.map(b=>[b.key,b]));
 for(const f of fronts){
  const {key:ck,source:fs,version:fv}=chainFrontIdentity(f);
  const o=ordinary.get(f.key);
  for(const b of s.tree?(monitoredByFront.get(ck)??[]).map(t=>backByKey.get(t.backKey)).filter(Boolean):backs){
   const id=pairId(f.key,b.key);
   missing.delete(id);
   const key=digest(['chain-link-v1',fs,ck,b.sourceId,b.key]),version=digest([fv,b.configVersion]);
   const current=currentTargets.get(key)===version,proof=exits.get(key+'@'+version),r=rank.get(key);
   const subject={key,frontKey:ck,backKey:b.key,ordinaryKey:f.key,sourceIds:[fs,f.sourceId,b.sourceId]};
   const verified=!!(!proof?.manualExcluded&&proof?.verified&&proof.ip&&now>=proof.at&&now-proof.at<freshMs&&proofAllowed(rules,subject,proof.at,now));
   const pinned=pinnedPairs.has(id)||pinnedFronts.has(f.key)||pinnedBacks.has(b.key),fixed=fixedPairs.has(id);
   const inScope=(!scopeKeys||scopeKeys.has(b.key))&&(s.mode==='fixed'?fixed:pinned||s.scope==='pool-first'||s.scope==='pool'&&current);
   const decision=current&&r?.configVersion===version&&r.ruleFlags?r:
     policyRules?.evaluate('chain',{...subject,frontName:f.name,backName:b.name,name:f.name+' → '+b.name,sourceName:[f.sourceName,b.sourceName].filter(Boolean).join(' → ')});
   let exclusion;
   if(decision?.ruleFlags?.blockExport||!fixed&&!pinned&&decision?.ruleFlags?.blockSelect){exclusion='rule';excluded.rule??=0;}
   else if(r?.exclusionActive||o?.exclusionActive||!available(f)||!available(b))exclusion='disabled';
   else if(Object.hasOwn(chain.poolHolds??{},ck+'::'+b.key)||excludedAt(rules,subject,now)||excludeFronts.has(f.key)||excludeBacks.has(b.key)||excludePairs.has(id))exclusion='manual';
   else if(!inScope)exclusion='scope';
   else if(s.verifiedOnly&&!verified)exclusion='verification';
   if(exclusion){
    excluded[exclusion]++;
    const reason={rule:'命中导出排除规则',disabled:'成员失效或停用',manual:'手动排除',scope:'范围不符',verification:'缺少有效路径核验'}[exclusion];
    if(fixed||pinnedPairs.has(id))errors.push('固定组合被排除：'+f.name+' → '+b.name+'（'+reason+'）');
    continue;
   }
   if(s.tree){
    if(!current||unconfirmed.has(key)||r?.failureRate===1){excluded.evidence++;continue;}
    if(!s.allowNewAdmissions&&(waiting.has(key)||r?.observationDueAt>now)){held++;continue;}
   }
   const region=verified?chainRegionReport({...subject,configVersion:version},proof,now,freshMs).region:null;
   const expectedVersion=current?version:f.configVersion;
   let stats=current?r:o;
   if(perBack && (stats?.configVersion!==expectedVersion || !current&&!o?.active))stats=null;
   if(!perBack&&current&&r?.configVersion===version)poolEvidence.set(id,{
    sampled:(r.currentVersion?.samples??r.samples)>=RANKING_POLICY.minSamples,
    score:r.rankingEligible?r.riskScore:null
   });
   const policy=perBack?pathEvidence(stats,expectedVersion,current,s.policy):{};
   if(independent&&policy.policySource!=='chain'){
    excluded.evidence++;
    if(fixed||pinnedPairs.has(id))errors.push('独立优选需要当前组合正式成绩：'+f.name+' → '+b.name);
    continue;
   }
   // reviewedIds locks a preview during validation. It is not an explicit
   // user selection. Pinning an exit alone must not exempt all its paths.
   const awaitingRotation=current&&waiting.has(key);
   const explicit=recipe.mode==='fixed'||pinnedPairs.has(id)||pinnedFronts.has(f.key);
   if(perBack&&awaitingRotation&&!s.allowNewAdmissions&&!explicit){
    held++;
    if(fixed)errors.push('组合已重新入监，请重新预览：'+f.name+' → '+b.name);
    continue;
   }
   const candidate={...(decision?.ruleOrder?{ruleOrder:decision.ruleOrder}:{}),...(decision?.ruleFlags?.preferExport||!fixed&&decision?.ruleFlags?.preferSelect?{preferExport:true}:{}),...(decision?{ruleTags:decision.ruleTags,ruleHits:decision.ruleHits}:{}),awaitingRotation,...policy,...(independent?{frontSource:f.sourceId,p95:stats.p95??null}:{}),id,frontKey:f.key,backKey:b.key,name:f.name+' → '+b.name,tier:current?0:o?.active?1:2,
    reason:current?'当前链式池已有组合':o?.active?'普通监控池前置补充组合':'其他候选组合',
    frontMonitored:!!o?.active||measuredFronts.has(ck),pairMonitored:current,verified,
    verification:verified?'有效路径核验':proof?.verified?'路径核验已过期':proof?'最近核验失败':'待核验',
    region:region??'未知',coverage:stats?.coverage?.ratio??stats?.coverage??0,riskScore:stats?.riskScore??null,
    samples:stats?.samples??0,exitIP:verified?proof.ip:null,version:fv===f.configVersion?version:digest([f.configVersion,b.configVersion]),pinned,fixed};
   // Never substitute ordinary measurements for an unmonitored chain.
   if(!filter.accept(candidate,current&&r?.configVersion===version?r:null,f,b)){
    if(fixed||pinnedPairs.has(id))errors.push('指定组合不符合筛选或客户端要求，请检查节点选择。');
    continue;
   }
   candidates.push(candidate);
  }
 }
 for(const id of missing){
  const message='固定组合成员已缺失：'+id;
  pinIssues.set(message,{code:'PAIR_MISSING',id});errors.push(message);
 }
 filter.quotas(candidates);
 if(s.tree){
  s.treeLimits=filter.limits;
  if(filter.single)s.pairLimit=1;
 }
 let allocation,eligible,applied;
 // A per-exit group needs redundancy. Applying the legacy "drop worst axis"
 // rule to a two-front pool would remove its only standby. Keep both axes and
 // use the configured quotas plus quantized scores for these groups instead.
 const plans=perBack||s.guided?[{cuts:[],frontLimit:s.frontLimit,backLimit:s.backLimit}]:poolTrimPlans(candidates,chain.batch,s,poolEvidence);
 for(const plan of plans){
  eligible=plan.cuts.length?candidates.filter(path=>plan.cuts.every(cut=>path[cut.axis]!==cut.key)):candidates;
  allocation=allocate(eligible,{...s,frontLimit:plan.frontLimit,backLimit:plan.backLimit},all);
  applied=plan;
  if(!allocation.errors.length)break;
 }
 errors.push(...allocation.errors);
 for(const [message,issue] of allocation.pinIssues)pinIssues.set(message,issue);
 const {chosen,fs,bs}=allocation;
 filter.verify(chosen,errors);
 if(s.tree&&grouped&&s.groupScope==='custom'&&s.selectedBacks.some(k=>!bs.has(k)))errors.push('指定后置没有合格组合，请检查筛选。');
 const trimmed=applied.cuts.map(cut=>({...cut,name:members.find(n=>n.key===cut.key)?.name??cut.key}));
 excluded.poolTrim=candidates.length-eligible.length;
 if(held&&s.tree)warnings.push('已跳过 '+held+' 条观察中或待轮换的组合。');
 else if(held)warnings.push('已跳过 '+held+' 条本组上轮起新入监的组合，等待各后置下次常规轮换。');
 if(chosen.some(n=>n.awaitingRotation&&(recipe.mode==='fixed'||pinnedPairs.has(n.id)||pinnedFronts.has(n.frontKey))))
  warnings.push('手动固定或指定的组合中有新入监路径，尚未经历本组下一次常规轮换。');
 if(!chosen.length)errors.push('没有可生成的链式组合');
 if(perBack){
  let single=0,pending=0;
  for(const key of bs){
   const rows=chosen.filter(row=>row.backKey===key);
   if(independent&&rows.length<groupLimit(s,key))warnings.push((backs.find(b=>b.key===key)?.name??key)+' 仅选入 '+rows.length+' / '+groupLimit(s,key)+' 条达标路径');
   if(rows.length===1)single++;
   if(rows.some(r=>!r.verified))pending++;
   if(new Set(rows.map(r=>r.exitIP).filter(Boolean)).size>1)errors.push('同一后置存在多个有效出口 IP，无法保证固定出口：'+backs.find(b=>b.key===key)?.name);
  }
  if(single)warnings.push(single+' 个后置只有一条路径，无法切换前置。');
  if(pending)warnings.push(pending+' 个后置存在未核验路径，仅能固定后置节点。需要相同出口 IP 时，请启用有效核验筛选。');
 }
 const pairLimit=Math.min(s.pairLimit,applied.frontLimit*applied.backLimit);
 const derived=s.guided&&s.routingMode!=='free';
 const shortfall=derived?{fronts:0,backs:0,pairs:0}:{fronts:Math.max(0,applied.frontLimit-fs.size),backs:Math.max(0,applied.backLimit-bs.size),pairs:Math.max(0,pairLimit-chosen.length)};
 if(Object.values(shortfall).some(Boolean))warnings.push(s.guided?'部分名额未填满，已按可完整搭配的前置和后置计算组合数。':'数量为上限；范围、固定／排除、有效核验或组合上限导致未填满，请查看数量缺口。');
 for(const n of chosen)n.scoreBasis=n.pairMonitored?'组合成绩':n.samples?'前置成绩，不代表组合已监测':'暂无有效成绩';
 if(grouped&&s.mode==='follow'){
  const empty=[...scopeKeys].filter(key=>!bs.has(key));
  if(empty.length)warnings.push('未选入 '+empty.length+' 个后置，暂无符合条件的组合。');
 }
 return {...s.tree?{choices:filter.choices,incompatible:filter.incompatible}:{},settings:recipe,scopeKeys:scopeKeys?[...scopeKeys].sort():null,selected:chosen,members,excluded,trimmed,limits:derived?null:{fronts:applied.frontLimit,backs:applied.backLimit,pairs:pairLimit},shortfall,pinIssues:[...new Set(errors)].map(message=>pinIssues.get(message)??null),errors:[...new Set(errors)],warnings,counts:{fronts:fs.size,backs:bs.size,pairs:chosen.length,nodeDefinitions:fs.size+(s.routingMode==='free'?bs.size:chosen.length)},availablePairs:eligible.length};
}

const groupLimit=(s,key)=>s.treeLimits?s.treeLimits.get(key)??0:Object.hasOwn(s.pathRules,key)?(s.pathRules[key].limit??s.perBackLimit):s.perBackLimit;
export function comparePath(a,b,s){
 const by=Object.hasOwn(s.pathRules,a.backKey)?s.pathRules[a.backKey].by:'risk';
 const latency=(a.p95??Infinity)-(b.p95??Infinity);
 return (by==='latency'?latency:0)||a.policyScore-b.policyScore||latency||a.id.localeCompare(b.id);
}

function allocate(candidates,s,all){
 const errors=[],pinIssues=new Map();
 const chosen=[],fs=new Set(),bs=new Set(),ips=new Set();
 const perBack=s.routingMode==='per-back';
 const independent=perBack&&s.independent,counts=new Map();
 const original=independent?(a,b)=>a.backKey===b.backKey?comparePath(a,b,s):a.backKey.localeCompare(b.backKey):perBack?(a,b)=>a.tier-b.tier||comparePolicy(a,b):
  (a,b)=>a.tier-b.tier||b.coverage-a.coverage||(a.riskScore??Infinity)-(b.riskScore??Infinity)||Number(!!b.exitIP&&!ips.has(b.exitIP))-Number(!!a.exitIP&&!ips.has(a.exitIP))||b.samples-a.samples||a.id.localeCompare(b.id);
 const cmp=(a,b)=>a.tier-b.tier||Number(!!b.preferExport)-Number(!!a.preferExport)||compareAction(a,b,'preferSelect')||compareAction(a,b,'preferExport')||original(a,b);
 const fronts=new Set(s.pinFronts),backs=new Set(s.pinBacks),used=new Set();
 const fits=n=>(!independent||(counts.get(n.backKey)??0)<groupLimit(s,n.backKey))&&chosen.length<s.pairLimit&&fronts.size+Number(!fronts.has(n.frontKey))<=s.frontLimit&&backs.size+Number(!backs.has(n.backKey))<=s.backLimit;
 const add=n=>{if(used.has(n))return true;if(!fits(n))return false;chosen.push(n);counts.set(n.backKey,(counts.get(n.backKey)??0)+1);used.add(n);fronts.add(n.frontKey);backs.add(n.backKey);fs.add(n.frontKey);bs.add(n.backKey);if(n.exitIP)ips.add(n.exitIP);return true;};
 const groupedLimitError=n=>s.guided&&independent?'固定组合超过该后置的导出上限，请增加名额或解除固定：'+n.name:s.guided?'所选组合超过可导出数量，请减少选择或调整数量。':'固定组合超过前置、后置或组合上限';
 const pinPairs=new Set(s.pinPairs);
 for(const n of candidates.filter(n=>n.fixed||pinPairs.has(n.id)).sort(cmp))if(!add(n))errors.push(groupedLimitError(n));
 // Reserve pinned axes before filling the remaining quota; pins consume normal slots.
 const matching=new Map(),missingFronts=s.pinFronts.filter(k=>!fs.has(k)),missingBacks=new Set(s.pinBacks.filter(k=>!bs.has(k)));
 function match(f,seen=new Set()){for(const n of candidates.filter(n=>n.frontKey===f&&missingBacks.has(n.backKey)).sort(cmp)){if(seen.has(n.backKey))continue;seen.add(n.backKey);const prior=matching.get(n.backKey);if(!prior||match(prior.frontKey,seen)){matching.set(n.backKey,n);return true;}}return false;}
 for(const f of missingFronts)match(f);
 for(const n of matching.values())if(!add(n))errors.push('固定成员所需组合超过额度');
 for(const [keys,axis,set] of [[s.pinFronts,'frontKey',fs],[s.pinBacks,'backKey',bs]])for(const key of keys)if(!set.has(key)){const n=candidates.filter(n=>n[axis]===key&&fits(n)).sort(cmp)[0];if(n)add(n);else{
  const message='固定成员无法在当前额度、排除或核验条件下组成路径：'+(all.find(n=>n.key===key)?.name??key);
  pinIssues.set(message,{code:'PIN_UNALLOCATED',id:key});errors.push(message);
 }}
 if(s.mode==='follow'&&s.guided&&s.routingMode==='free'){
  // Every enabled cross must pass the filters. Expand a complete rectangle
  // without synthesizing any missing or excluded edge.
  const byId=new Map(candidates.map(n=>[n.id,n]));
  const sorted=[...candidates].sort(cmp);
  const connect=(fk,bk)=>byId.get(pairId(fk,bk));
  const expand=(fk,bk)=>{
   const fNew=!fronts.has(fk),bNew=!backs.has(bk);
   if(!fNew&&!bNew||fronts.size+Number(fNew)>s.frontLimit||backs.size+Number(bNew)>s.backLimit)return;
   if((fronts.size+Number(fNew))*(backs.size+Number(bNew))>s.pairLimit)return;
   const extra=[connect(fk,bk)];
   if(fNew)for(const b of backs)extra.push(connect(fk,b));
   if(bNew)for(const f of fronts)extra.push(connect(f,bk));
   if(extra.every(Boolean))for(const n of extra)add(n);
  };
  for(const f of fronts)for(const b of backs){
   const n=connect(f,b);
   if(!n)errors.push('固定成员之间存在不可用的交叉组合，请调整固定或排除条件。');
   else add(n);
  }
  for(const n of sorted){
   if(fronts.size===s.frontLimit&&backs.size===s.backLimit)break;
   expand(n.frontKey,n.backKey);
  }
 }else if(s.mode==='follow'&&independent&&s.tree&&!s.diverse){
  // The tree has no shared axis quotas. Sort each exit once.
  for(const rows of Map.groupBy(candidates,n=>n.backKey).values()){
   for(const n of rows.sort(cmp))add(n);
  }
 }else if(s.mode==='follow'&&independent){
  // The evidence gate bounds this list by the number of sampled paths.
  // Recompute diversity after each addition, including pinned members.
  while(chosen.length<s.pairLimit){
   const options=candidates.filter(n=>!used.has(n)&&fits(n));
   if(!options.length)break;
   const seen=new Set(chosen.map(n=>n.backKey+'::'+n.frontSource));
   const repeated=n=>s.diverse&&seen.has(n.backKey+'::'+n.frontSource);
   options.sort((a,b)=>(counts.get(a.backKey)??0)-(counts.get(b.backKey)??0)||
     Number(repeated(a))-Number(repeated(b))||cmp(a,b));
   add(options[0]);
  }
 }else if(s.mode==='follow'&&perBack){
  // Share scarce slots among exits within the same priority tier. A queue
  // head that no longer fits can be discarded as quotas only tighten.
  const queues=new Map();
  for(const row of candidates){
   if(!queues.has(row.backKey))queues.set(row.backKey,{rows:[],count:0,index:0});
   const queue=queues.get(row.backKey);
   if(used.has(row))queue.count++;else queue.rows.push(row);
  }
  for(const q of queues.values())q.rows.sort(cmp);
  while(chosen.length<s.pairLimit){
   let best;
   for(const [key,q] of queues){
    while(q.index<q.rows.length&&!fits(q.rows[q.index]))q.index++;
    if(q.index===q.rows.length){queues.delete(key);continue;}
    const a=q.rows[q.index],b=best?.rows[best.index];
    if(!b||(a.tier-b.tier||q.count-best.count||cmp(a,b))<0)best=q;
   }
   if(!best)break;
   add(best.rows[best.index++]);best.count++;
  }
 }else if(s.mode==='follow')while(chosen.length<s.pairLimit){const n=candidates.filter(n=>!used.has(n)&&fits(n)).sort(cmp)[0];if(!n)break;add(n);}
 return {chosen,fs,bs,errors,pinIssues};
}
