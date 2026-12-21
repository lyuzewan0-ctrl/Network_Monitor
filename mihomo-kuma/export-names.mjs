import {pathSuffix} from './path-policy.mjs';

// Display names are independent of stable inventory identities. Allocate in ID
// order so a ranking change cannot reshuffle suffixes for duplicate names.
export function readableNames(entries,occupied){
 const clean=cleanLabel;
 const counts=new Map();for(const e of entries){e.base=clean(e.base);counts.set(e.base,(counts.get(e.base)??0)+1);}
 const result=new Map();
 for(const e of [...entries].sort((a,b)=>a.id.localeCompare(b.id))){
  let base=e.base;if(counts.get(base)>1||occupied.has(base))base+='【'+clean(e.source)+'】';
  let name=base,index=2;while(occupied.has(name))name=base+'（'+index+++'）';
  occupied.add(name);result.set(e.id,name);
 }
 return result;
}

export const cleanLabel=value=>String(value??'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim()||'未命名节点';
export function exitTags(backs){
 const codes=new Map(),counts=new Map();
 for(const b of backs){
  const code=cleanLabel(b.name).match(/^Webshare ([a-f0-9]{10})$/i)?.[1];
  if(code)codes.set(b.key,code);
 }
 for(const code of new Set(codes.values()))for(let n=4;n<code.length;n++){
  const prefix=code.slice(0,n);counts.set(prefix,(counts.get(prefix)??0)+1);
 }
 return new Map(backs.map(b=>{
  const code=codes.get(b.key);
  let n=4;
  while(code&&counts.get(code.slice(0,n))>1)n++;
  return [b.key,code?.slice(0,n)??cleanLabel(b.name)];
 }));
}
export const disambiguate=(base,id,size)=>base+' · '+pathSuffix(id).slice(1,1+size);

// Reserve exact monitor labels first. Resolve duplicates against the full
// inventory, so rotating one of two identically named exits won't rename its peer.
export function policyNames(entries,occupied,aliases={},backs=[]){
 const names=new Map(),counts=new Map();
 const count=label=>counts.set(label,(counts.get(label)??0)+1);
 for(const b of backs)count(cleanLabel(b.name));
 for(const e of entries)if(!e.id.startsWith('exit:'))count(cleanLabel(e.base));
 const sorted=[...entries].sort((a,b)=>a.id.localeCompare(b.id));
 for(const {id,base,tag} of sorted){
  const label=cleanLabel(base),prior=aliases[id];
  if(typeof prior!=='string'||occupied.has(prior)||prior.endsWith(pathSuffix(id)))continue;
  // A source-only front rename must not clear the client's Smart history.
  // Exit labels and tags still follow the actual monitor name.
  const suffix=[4,6,8,10,12].map(n=>disambiguate('',id,n)).find(s=>prior.endsWith(s));
  const original=suffix?prior.slice(0,-suffix.length):prior;
  const keepFront=id.startsWith('front:')||tag&&original.endsWith(' · '+tag);
  if(keepFront||original===label&&(suffix||counts.get(label)===1)){
   names.set(id,prior);occupied.add(prior);
  }
 }
 for(const {id,base} of sorted){
  if(names.has(id))continue;
  const label=cleanLabel(base);
  let name=label;
  if(counts.get(label)>1||occupied.has(label)){
   for(const n of [4,6,8,10,12]){
    name=disambiguate(label,id,n);
    if(!occupied.has(name)&&!counts.has(name))break;
   }
   if(occupied.has(name)||counts.has(name))throw Error('EXPORT_PATH_NAME_COLLISION');
  }
  occupied.add(name);names.set(id,name);
 }
 return names;
}

// Existing automatic schedules retain their old names until a manual publication.
export function legacyNames(entries,occupied,aliases={}){
 const names=new Map(),suffixes=new Set();
 for(const {id,base} of entries){
  const suffix=pathSuffix(id);
  if(suffixes.has(suffix))throw Error('EXPORT_PATH_NAME_COLLISION');
  suffixes.add(suffix);
  const prior=aliases?.[id];
  const label=cleanLabel(base);
  let name=typeof prior==='string'&&prior.endsWith(suffix)?prior:label+suffix;
  let index=2;
  while(occupied.has(name))name=label+'（'+index+++'）'+suffix;
  occupied.add(name);
  names.set(id,name);
 }
 return names;
}
