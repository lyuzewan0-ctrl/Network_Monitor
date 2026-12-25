import {reservedExit} from './pool-policy.mjs';
import {fillInitial,explorationView} from './chain-exploration.mjs';
import {followGroup} from './chain-follow.mjs';
import {digest} from './core.mjs';
import {MAX_CHAIN_TARGETS} from './pool-capacity.mjs';
import {assigned,movable,omitted} from './stability-web/tree-plan.mjs';

export function groupsFor(s){
 const pref=s.settings.preferences;
 if(!pref?.enabled||!pref.groups)return [];
 return s.focus?.revision===s.settings.preferenceRevision?s.focus.plan:pref.groups;
}
export const treeBasis=s=>digest([s.batchId,s.settings.preferenceRevision??0,s.settings.frontCount,s.settings.preferences,groupsFor(s)]);
export function treeSettings(value,s){
 const bad=()=>{throw Error('INVALID_CHAIN_SETTINGS');};
 const {enabled,budget,client,groups,omit=[],basis}=value;
 if(basis!==treeBasis(s))throw Error('CHAIN_TREE_CHANGED');
 if(enabled!==true||!Number.isInteger(budget)||budget<2||budget>MAX_CHAIN_TARGETS||
    !['manual','verge','flclash'].includes(client)||!Array.isArray(groups)||!groups.length||groups.length>budget||
    !Array.isArray(omit)||omit.length>500)bad();
 const backs=new Set(s.backs.map(n=>n.key)),fronts=new Set(s.fronts.map(n=>n.key));
 for(const g of groupsFor(s)){
   backs.add(g.key);for(const k of g.locked)fronts.add(k);
 }
 for(const [b,f] of s.settings.preferences?.omit??[]){backs.add(b);fronts.add(f);}
 const seen=new Set();
 const excluded=omit.map(p=>{
   if(!Array.isArray(p)||p.length!==2||!backs.has(p[0])||!fronts.has(p[1])||seen.has(p.join('::')))bad();
   seen.add(p.join('::'));return [...p];
 });
 seen.clear();
 const plan=groups.map(g=>{
  if(!g||!backs.has(g.key)||seen.has(g.key)||!Number.isInteger(g.count)||g.count<1||g.count>budget||
   typeof g.pinned!=='boolean'||!Array.isArray(g.locked)||g.locked.length>g.count||
   new Set(g.locked).size!==g.locked.length||g.locked.some(k=>!fronts.has(k)||omitted(excluded,g.key,k)))bad();
  seen.add(g.key);
  return {key:g.key,count:g.count,pinned:g.pinned,locked:[...g.locked]};
 });
 if(assigned(plan)>budget)bad();
 return {enabled,budget,client,followGroup:followGroup(value.followGroup,client),groups:plan,omit:excluded,explore:0,items:plan.filter(g=>g.pinned).map(g=>({key:g.key,min:g.count,weight:1}))};
}

export function exactPlan(s,available,now){
 const f=s.focus,p=s.settings.preferences;
 const changed=f.revision!==s.settings.preferenceRevision;
 const rows=(changed?p.groups:f.plan).map(g=>({...g,kind:g.pinned?'manual':'explore'}));
 if(changed){f.revision=s.settings.preferenceRevision;f.exploreAt=now;f.cursor=0;}
 fillInitial(s,rows,available);
 const current=new Set(rows.map(g=>g.key));
 const recent=(f.follow?.recent??[]).filter(n=>available.includes(n.key))
   .sort((a,b)=>Number(b.key===f.follow.lastActive)-Number(a.key===f.follow.lastActive));
 const canMove=g=>movable(g)&&!reservedExit(s,g.key,now);
 const slots=rows.filter(canMove).length;
 const protectedKeys=new Set(rows.filter(g=>!canMove(g)).map(g=>g.key));
 const wanted=recent.filter(n=>!protectedKeys.has(n.key)).slice(0,slots);
 const choices=new Set(wanted.map(n=>n.key));
 const replace=(g,k)=>{current.delete(g.key);g.key=k;current.add(k);};
 // A confirmed client choice can occupy a rotating group only. Keep the
 // configured capacity and all manual reservations intact.
 for(const {key} of wanted){
  if(current.has(key))continue;
  const g=rows.find(n=>canMove(n)&&!choices.has(n.key));
  if(g)replace(g,key);
 }
 for(const g of rows)if(!g.pinned&&choices.has(g.key))g.kind='client';
 // A vanished source cannot earn observation time. Repair at most one
 // unreserved group per refresh, without touching manual reservations.
 const missing=rows.find(g=>canMove(g)&&!available.includes(g.key));
 const spare=available.find(k=>!current.has(k)&&(s.cooldown.back[k]??0)<=now);
 if(missing&&spare)replace(missing,spare);
 return rows;
}
export function treeReport(s,eligible,now,evaluation){
 const pending=s.pending?.kind==='focus'&&s.pending.revision===s.settings.preferenceRevision?s.pending:null;
 const names=new Set([...(s.frontQueue??[]).map(q=>q.key),...(s.settings.preferences?.omit??[]).map(p=>p[1])]);
 const groups=groupsFor(s);
 for(const g of groups)for(const k of g.locked)names.add(k);
 return {basis:treeBasis(s),groups,exploration:explorationView(s,groups,[...eligible],now,evaluation),fronts:s.fronts.filter(n=>names.has(n.key)).map(n=>({
  key:n.key,name:n.name,ordinaryKey:n.ordinaryKey??n.key,
  eligible:eligible.has(n.key)&&(s.cooldown.front[n.key]??0)<=now&&
   !(s.focus?.failures?.[n.key]?.version===n.configVersion&&now-s.focus.failures[n.key].at<=s.settings.recheckFreshMs)
 })),scheduled:pending?{back:pending.backs[0],front:pending.candidates[0],out:pending.outgoing}:null};
}
