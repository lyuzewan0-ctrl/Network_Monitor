import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {downloads} from './quality-data.mjs';
import {DAY,stats} from './quality-model.mjs';
import {excludedAt} from './manual-exclusions.mjs';
import {clientFor} from './export-clients.mjs';
import {checkMember} from './export-compatibility.mjs';
import {facts,evaluate} from './stability-web/node-filter.mjs';
import {predicate,groupRule,limitFor} from './stability-web/selection-tree.mjs';

// One read-only transaction per requested window. A missing database on first
// install means no samples. An unreadable/corrupt one must stop publication.
export function downloadEvidence(file,rows,kind,days,now,rules,score){
 if(!days||!existsSync(file))return;
 const db=new DatabaseSync(file,{readOnly:true,timeout:2000});
 try{
  db.exec('BEGIN');
  const data=downloads(db,now-days*DAY+1,now);
  for(const n of rows){
   if(!n.configVersion||kind==='chain'&&!n.backKey)continue;
   const samples=data.forNode(kind+':'+n.key,n);
   for(const r of samples)if(excludedAt(rules,n,r.at))r.outcome='invalid';
   n.download=stats(samples,data.config,score);
   const last=samples.findLast(r=>r.version===n.configVersion&&r.outcome==='success');
   if(last){n.mbps=last.mbps;n.speedAt=last.at;}
  }
 }finally{db.close();}
}

export function selectionFilter(s,ordinary,evidence,now){
 const tree=s.tree,scope=tree&&predicate(tree),choices=[],incompatible=[],limits=new Map();
 const client=clientFor(s.target,ordinary,s.format),checks=new Map();
 function compatible(n,landing){
  if(!tree)return true;
  if(checks.has(n.key))return checks.get(n.key);
  let ok=true;
  try{
   checkMember(n.config,client,landing,ordinary,n.name);
  }catch{ok=false;}
  checks.set(n.key,ok);
  return ok;
 }
 function accept(row,stat,front,back){
  if(!tree&&!s.filters?.conditions.length)return true;

  const group=back?.key??row.region,verified=ordinary?!!stat?.lookup?.verified:row.verified;
  const ip=verified&&(ordinary?stat.lookup.ip:row.exitIP);
  const record=ip&&evidence.reputation?.enabled&&evidence.reputation.entries?.[ip];
  const proof=record&&record.at<=now&&record.expires>now&&!record.error?record:null;
  const values=facts({...stat,verified,region:row.region,sourceName:stat?.sourceName??(back?
   [front.sourceName,back.sourceName].filter(Boolean).join(' → '):row.source),
   protocol:(back??front).config?.type,ruleTags:row.ruleTags??[],ipRisk:proof?.score,residential:proof?.residential},stat?.download,now);
  const eligible=!s.filters||evaluate(s.filters,values)===true;
  const choice={id:row.id,name:row.name,group,values,eligible};
  if(!compatible(front,false)||back&&!compatible(back,true)){
   if(eligible&&scope.has(choice))incompatible.push(row);
   return false;
  }
  if(tree)choices.push(choice);
  return eligible&&(!scope||scope.has(choice));
 }
 function quotas(rows){
  if(!tree)return;
  for(const [key,items] of Map.groupBy(rows,n=>ordinary?n.region:n.backKey)){
   limits.set(key,limitFor(groupRule(tree,key),items.length));
  }
 }
 function verify(selected,errors){
  if(!tree)return;
  const ids=new Set(selected.map(r=>r.id)),groups=new Set(selected.map(r=>ordinary?r.region:r.backKey));
  if(tree.groups.some(g=>!groups.has(g)))errors.push(ordinary?'指定地区无合格节点，请检查筛选或取消该地区。':'指定后置没有合格组合，请检查筛选或取消该后置。');
  if(tree.include.some(id=>!ids.has(id)))errors.push('指定项不可用或超出名额，请检查筛选、客户端兼容性和数量。');
  if(!selected.length)errors.push('没有符合条件的选择，请调整筛选或勾选范围。');
 }
 return {accept,choices,incompatible,quotas,limits,verify,single:client.single};
}
