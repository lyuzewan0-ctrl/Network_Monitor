import {pathSuffix} from './path-policy.mjs';

// Display names are independent of stable inventory identities. Allocate in ID
// order so a ranking change cannot reshuffle suffixes for duplicate names.
export function readableNames(entries,occupied){
 const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim()||'未命名节点';
 const counts=new Map();for(const e of entries){e.base=clean(e.base);counts.set(e.base,(counts.get(e.base)??0)+1);}
 const result=new Map();
 for(const e of [...entries].sort((a,b)=>a.id.localeCompare(b.id))){
  let base=e.base;if(counts.get(base)>1||occupied.has(base))base+='【'+clean(e.source)+'】';
  let name=base,index=2;while(occupied.has(name))name=base+'（'+index+++'）';
  occupied.add(name);result.set(e.id,name);
 }
 return result;
}

// A unique suffix remains the final token even when an imported template uses
// a colliding group name. Keep the previous published alias across a rename,
// since clients remember group selections and Smart history by display name.
export function policyNames(entries,occupied,aliases={}){
 const names=new Map(),suffixes=new Set();
 for(const {id,base} of entries){
  const suffix=pathSuffix(id);
  if(suffixes.has(suffix))throw Error('EXPORT_PATH_NAME_COLLISION');
  suffixes.add(suffix);
  const prior=aliases?.[id];
  const label=String(base).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim()||'未命名节点';
  let name=typeof prior==='string'&&prior.endsWith(suffix)?prior:label+suffix;
  let index=2;
  while(occupied.has(name))name=label+'（'+index+++'）'+suffix;
  occupied.add(name);
  names.set(id,name);
 }
 return names;
}
