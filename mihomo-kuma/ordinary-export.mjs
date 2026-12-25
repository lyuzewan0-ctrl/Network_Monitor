import {selectionFilter} from './export-filter.mjs';
import {downloads} from './quality-data.mjs';
import {stats} from './quality-model.mjs';
import {compareAction} from './rule-batch.mjs';
import {compilePlan} from './rule-model.mjs';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {settings} from './export-selection.mjs';
import {validRegion} from './regions.mjs';
import {excludedAt,proofAllowed} from './manual-exclusions.mjs';
import {pathEvidence} from './path-policy.mjs';
import {WINDOWS} from './stability-analysis.mjs';
import {awaitingRotation} from './export-rotation.mjs';
import {region} from './core.mjs';

// The scheduler owns QualityStore. Never construct it while reading a report:
// opening a second scheduler would interrupt in-flight measurement reservations.
export function readSpeeds(file,rows,window,now,rules){
 if(!existsSync(file))return;
 const db=new DatabaseSync(file,{readOnly:true,timeout:2000});
 try{
  db.exec('BEGIN');
  const data=downloads(db,now-WINDOWS[window]+1,now);
  for(const n of rows){
   if(!n.active||!n.configVersion)continue;
   const rows=data.forNode('ordinary:'+n.key,n).filter(r=>proofAllowed(rules,n,r.at,now));
   // Preserve existing 'speed' recipes, including confirmed automatic publications.
   const sample=rows.findLast(r=>r.version===n.configVersion&&r.outcome==='success');
   if(sample){n.mbps=sample.mbps;n.speedAt=sample.at;}
   const {avg,effectiveAvg,successAvg,successRate,cv,tests}=stats(rows,data.config);
   n.download={avg,effectiveAvg,successAvg,successRate,cv,tests};
  }
 }finally{db.close();}
}

export function ordinarySettings(target,input={}){
 const invalid=()=>{throw Error('EXPORT_INVALID_SETTINGS');};
 const {selectionMode='region',by='risk',regionLimit=5,totalLimit=20,regionRules={},
  globalGroup=true,regionGroups=true,manualNodes=[],confirmChanges=true}=input;
 const sort=v=>['risk','latency','speed','avg','effectiveAvg','successAvg','successRate','cv'].includes(v);
 const limit=v=>Number.isInteger(v)&&v>0&&v<=1000;
 if(!['region','global','manual'].includes(selectionMode)||!sort(by)||!limit(regionLimit)||!limit(totalLimit)||
    typeof globalGroup!=='boolean'||typeof regionGroups!=='boolean'||!regionRules||
    typeof regionRules!=='object'||Array.isArray(regionRules)||Object.keys(regionRules).length>300)invalid();
 for(const [key,r] of Object.entries(regionRules)){
  if(!validRegion(key)||!r||typeof r!=='object'||Array.isArray(r)||
    Object.keys(r).some(k=>!['enabled','limit','by'].includes(k))||
    r.enabled!==undefined&&typeof r.enabled!=='boolean'||r.by!==undefined&&!sort(r.by)||
    r.limit!==undefined&&!limit(r.limit))invalid();
 }
 // Reuse the common template, client, pin and policy validators only.
 if(!Array.isArray(manualNodes)||manualNodes.length>1000||manualNodes.some(id=>typeof id!=='string'||!id||id.length>200))invalid();
 const common={target,confirmChanges};
 for(const key of ['tree','filters','format','clientVersion','allowNewAdmissions','window','policy','templateId','inherit','local','regionFallback','allowExternal','pinFronts','excludeFronts'])
  if(Object.hasOwn(input,key))common[key]=input[key];
 if(!common.policy&&target==='concord')common.policy={type:'smart'};
 const s=settings(common,true);
 return {...s,routingMode:'ordinary',mode:selectionMode==='manual'?'fixed':'follow',
  selectionMode,by,regionLimit,totalLimit,regionRules,globalGroup,regionGroups,
  manualNodes:[...new Set(manualNodes)]};
}

export const ordinaryCompare=by=>(a,b)=>
 Number(!!b.preferExport)-Number(!!a.preferExport)||compareAction(a,b,'preferSelect')||compareAction(a,b,'preferExport')||
 (by==='cv'?(a.download?.cv??Infinity)-(b.download?.cv??Infinity):
   ['avg','effectiveAvg','successAvg','successRate'].includes(by)?(b.download?.[by]??-1)-(a.download?.[by]??-1):0)||
 (by==='speed'?(b.mbps??-1)-(a.mbps??-1):0)||
 (by==='latency'?(a.p95??Infinity)-(b.p95??Infinity):0)||
 (a.riskScore??Infinity)-(b.riskScore??Infinity)||
 (a.p95??Infinity)-(b.p95??Infinity)||a.id.localeCompare(b.id);

export function selectOrdinary(data,evidence,s,now){
 const filter=selectionFilter(s,true,evidence,now);
 const rules=evidence.rulePlan&&compilePlan(evidence.rulePlan);
 const scores=new Map((evidence.ordinary??[]).map(n=>[n.key,n]));
 const errors=[],warnings=[],members=[],selected=[],groups=new Map();
 const manual=s.selectionMode==='manual',regional=s.selectionMode==='region';
 const wanted=new Set(manual?s.manualNodes:s.pinFronts),missing=new Set(wanted),excluded=new Set(s.excludeFronts);
 for(const src of Object.values(data.sources))if(src.kind==='front')for(const n of src.nodes??[]){
  const id=n.key,stat=scores.get(id),r=stat?.configVersion===n.configVersion?stat:null;
  const active=!!r?.active,area=r?.effectiveRegion??r?.region??n.region??region(n.name);
  const code=validRegion(area)?area:'OTHER';
  const decision=r?.ruleFlags?r:rules?.evaluate('ordinary',{key:id,name:n.name,region:code,sourceName:src.name});
  const denied=decision?.ruleFlags?.blockExport||!manual&&!wanted.has(id)&&decision?.ruleFlags?.blockSelect;
  const available=!Object.hasOwn(evidence.poolHolds??{},id)&&!denied&&!!src.enabled&&n.present!==false&&!n.migrationOnly&&!n.config?.['dialer-proxy']&&
   !r?.exclusionActive&&!excludedAt(evidence.exclusions??[],{key:id,sourceId:src.id},now);
  const rated=active&&pathEvidence(r,n.configVersion,true,s.policy).policySource==='chain'&&r.failureRate!==1;
  const waiting=active&&awaitingRotation(r.enteredAt,evidence.lastRotationAt);
  let eligible=available&&rated&&(s.allowNewAdmissions||!waiting&&(!s.tree||!(r.observeUntil>now)));
  const row={id,key:id,version:n.configVersion,name:n.name,source:src.name,region:code,active,available,
   eligible,qualified:available&&rated,awaitingRotation:waiting,pinned:!manual&&wanted.has(id),fixed:manual&&wanted.has(id),
   p95:r?.p95??null,failureRate:r?.failureRate??null,riskScore:r?.riskScore??null,
   download:r?.download,mbps:r?.mbps??null,speedAt:r?.speedAt??null,policySource:'ordinary',policyScore:rated?r.riskScore:null};
  if(decision)Object.assign(row,{ruleTags:decision.ruleTags,ruleHits:decision.ruleHits,ruleOrder:decision.ruleOrder,preferExport:!!(decision.ruleFlags?.preferExport||!manual&&decision.ruleFlags?.preferSelect),ruleExcluded:!!denied});
  if((eligible||!s.tree&&wanted.has(id))&&!excluded.has(id)&&!filter.accept(row,r,n)){
   row.eligible=eligible=false;
   if(wanted.has(id))errors.push('指定节点不符合筛选或客户端要求，请检查节点选择。');
  }
  if(s.tree&&wanted.has(id)&&!eligible)errors.push('固定节点未通过在监资格或筛选，请解除固定后重试。');
  if(denied&&wanted.has(id))errors.push('指定节点命中导出排除规则：'+n.name);
  if(active||wanted.has(id)||excluded.has(id)||available)members.push(row);
  missing.delete(id);
  if(!available||excluded.has(id)){
   if(wanted.has(id))errors.push('指定或固定节点不可用、已排除或依赖其他拨号节点：'+n.name);
   continue;
  }
  if(s.tree&&!eligible||!wanted.has(id)&&(manual||!eligible))continue;
  if(!manual&&regional&&s.regionRules[code]?.enabled===false){
   if(wanted.has(id))errors.push('固定节点所在地区未勾选：'+n.name);
   continue;
  }
  const group=regional?code:'all';
  if(!groups.has(group))groups.set(group,[]);
  groups.get(group).push(row);
 }
 if(missing.size)errors.push('有 '+missing.size+' 个指定或固定节点已缺失，请解除选择。');
 filter.quotas([...groups.values()].flat());
 for(const [code,rows] of groups){
  const rule=regional?s.regionRules[code]:null;
  const max=s.tree?filter.single?1:filter.limits.get(code)??rows.length:manual?1000:regional?rule?.limit??s.regionLimit:s.totalLimit;
  if(rows.filter(n=>n.pinned).length>max)errors.push('固定节点超过导出上限，请增加名额或解除固定。');
  rows.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||ordinaryCompare(rule?.by??s.by)(a,b));
  selected.push(...rows.slice(0,max));
 }
 filter.verify(selected,errors);
 const held=members.filter(n=>n.qualified&&n.awaitingRotation&&!wanted.has(n.id)&&!excluded.has(n.id)&&
  (!regional||s.regionRules[n.region]?.enabled!==false)).length;
 if(!manual&&!s.allowNewAdmissions&&held)warnings.push('已跳过 '+held+' 个上轮起新入监的达标节点，等待下次常规轮换。');
 if(selected.some(n=>n.awaitingRotation&&(n.pinned||n.fixed)))warnings.push('手动固定或指定的节点中有上轮起新入监的成员，尚未经历下一次常规轮换。');
 const noEligible=!selected.length&&!errors.length&&!manual;
 if(!selected.length)errors.push(manual?'请指定至少一个可用节点。':held&&!s.allowNewAdmissions?'没有符合条件的留存节点，请等待下次轮换，或在高级设置中允许新入监节点参与优选。':'没有达标节点，请调整范围、缩短窗口或使用指定节点。');
 if(selected.length>1000)errors.push('一次最多导出 1000 个节点。');
 if(selected.some(n=>!n.qualified))warnings.push('部分手动选择的节点没有达标的在监成绩，请确认可用性。');
 selected.sort((a,b)=>a.region.localeCompare(b.region)||ordinaryCompare(regional?s.regionRules[a.region]?.by??s.by:s.by)(a,b));
 return {...s.tree?{choices:filter.choices,incompatible:filter.incompatible}:{},settings:s,selected,members,noEligible,errors:[...new Set(errors)],warnings,
  counts:{nodes:selected.length,regions:new Set(selected.map(n=>n.region)).size}};
}
