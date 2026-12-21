// Shared by the editor and the collector. No Cartesian expansion.
export const groupFloor=g=>Math.max(1,g.locked.length);
export const assigned=groups=>groups.reduce((n,g)=>n+g.count,0);
export const movable=g=>!g.pinned&&!g.locked.length;
export const omitted=(pairs,back,front)=>pairs?.some(p=>p[0]===back&&p[1]===front);
export function donors(groups,key){
 return groups.filter(g=>g.key!==key&&g.count>groupFloor(g))
   .sort((a,b)=>Number(!movable(a))-Number(!movable(b))||b.count-a.count);
}
export function retain(rows,group,omit,scores){
 if(!group)return [];
 const locked=new Set(group.locked??[]);
 const allowed=rows.filter(t=>!omitted(omit,t.backKey,t.frontKey));
 const pinned=allowed.filter(t=>locked.has(t.frontKey));
 const other=allowed.filter(t=>!locked.has(t.frontKey));
 const count=group.count-locked.size;
 if(other.length>count)other.sort((a,b)=>{
   const x=scores.get(a.key),y=scores.get(b.key);
   return Number(!!y?.rankingEligible)-Number(!!x?.rankingEligible)||
     (x?.riskScore??Infinity)-(y?.riskScore??Infinity);
 });
 return [...pinned,...other.slice(0,count)];
}
export function startingPlan(r){
 const p=r.settings.preferences;
 const exact=p?.enabled&&p.groups;
 const current=exact?r.tree.groups:r.focus?.plan;
 const groups=current?.length?current.map(g=>({key:g.key,count:g.count,pinned:g.pinned??(g.kind==='manual'),locked:[...(g.locked??[])]})):
  r.batch.backs.map(key=>({key,count:r.batch.targets.filter(t=>t.backKey===key).length||r.matrixPlan.fronts||1,pinned:false,locked:[]}));
 const budget=p?.enabled?p.budget:r.matrixPlan.combinations;
 return {enabled:true,budget:Math.max(budget,assigned(groups)),groups,client:p?.enabled?p.client:'manual',followGroup:p?.enabled?p.followGroup??'':'',omit:exact?p.omit.map(p=>[...p]):[],basis:r.tree.basis};
}
