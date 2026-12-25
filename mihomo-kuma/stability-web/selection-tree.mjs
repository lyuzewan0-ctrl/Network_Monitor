import {msg,locale} from './i18n.mjs';
// Group membership is dynamic. Exceptions follow stable node/pair identities
// across rotations. A search is a view and never changes the saved predicate.
export const newSelection=(all=true)=>({version:1,all,groups:[],omit:[],include:[],exclude:[],
 quantity:{mode:'all'},overrides:{}});
export const quantities={all:msg('selection_tree.allEligible'),top:msg('selection_tree.keepTopN3136'),percent:msg('selection_tree.keepTopN'),drop:msg('selection_tree.dropBottomN')};
const record=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const key=x=>typeof x==='string'&&!!x.trim()&&x.length<=401&&!/[\x00-\x1f]/.test(x);
export function validateSelection(t){
 const bad=()=>{throw Error('EXPORT_INVALID_SETTINGS');};
 if(!record(t)||t.version!==1||typeof t.all!=='boolean'||Object.keys(t).some(k=>!Object.hasOwn(newSelection(),k))||
   !record(t.overrides)||Object.keys(t.overrides).length>2000||!Object.keys(t.overrides).every(key))bad();
 for(const ids of [t.groups,t.omit,t.include,t.exclude]){
  if(!Array.isArray(ids)||ids.length>10000||!ids.every(key)||new Set(ids).size!==ids.length)bad();
 }
 if(t.groups.some(k=>t.omit.includes(k))||t.include.some(k=>t.exclude.includes(k)))bad();
 for(const rule of [t.quantity,...Object.values(t.overrides)]){
  if(!record(rule)||typeof rule.mode!=='string'||!Object.hasOwn(quantities,rule.mode)||
    Object.keys(rule).some(k=>!['mode','n'].includes(k)))bad();
  if(rule.mode==='all'?rule.n!==undefined:!Number.isInteger(rule.n)||rule.n<1||rule.n>(rule.mode==='percent'?100:10000))bad();
 }
 return t;
}
export function predicate(t){
 const groups=new Set(t.groups),omit=new Set(t.omit),include=new Set(t.include),exclude=new Set(t.exclude);
 const follows=g=>groups.has(g)||t.all&&!omit.has(g);
 return {follows,has:r=>include.has(r.id)||follows(r.group)&&!exclude.has(r.id)};
}
function set(list,id,on){
 const i=list.indexOf(id);
 if(i<0&&on)list.push(id);
 if(i>=0&&!on)list.splice(i,1);
}
export function toggleItem(t,r,on){
 const dynamic=predicate(t).follows(r.group);
 set(t.include,r.id,on&&!dynamic);
 set(t.exclude,r.id,!on&&dynamic);
}
export function toggleGroup(t,group,on,rows,ordinary){
 set(t.groups,group,on);
 set(t.omit,group,t.all&&!on);
 const ids=new Set(rows.map(n=>n.id));
 const outside=id=>ordinary?!ids.has(id):!id.endsWith('::'+group);
 t.include=t.include.filter(outside);
 t.exclude=t.exclude.filter(outside);
}
export function limitFor(rule,size){
 switch(rule.mode){
  case 'all':return size;
  case 'top':return Math.min(size,rule.n);
  case 'percent':return Math.ceil(size*rule.n/100);
  case 'drop':return Math.max(0,size-rule.n);
  default:throw Error('EXPORT_INVALID_SETTINGS');
 }
}
export const groupRule=(t,key)=>Object.hasOwn(t.overrides,key)?t.overrides[key]:t.quantity;
export const followsText=t=>t.all?(t.exclude.length||t.omit.length?msg('selection_tree.followWithExclusions'):msg('selection_tree.followAll')):t.groups.length?t.include.length?msg('selection_tree.followGroupsAndIndividualSelections'):msg('selection_tree.followSelectedGroups'):msg('workspace.manualOnly');
