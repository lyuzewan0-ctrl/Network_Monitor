import {cleanLabel,disambiguate} from './export-names.mjs';
import {pathSuffix} from './path-policy.mjs';

const valid=name=>typeof name==='string'&&name.length<=256&&!/[\x00-\x1f\x7f]/.test(name);
export function followGroup(value='',client){
 if(!valid(value))throw Error('INVALID_CHAIN_SETTINGS');
 return client==='manual'?'':value;
}

// The short tag is only a display hint. Identify an exit by the entire
// monitor name (or deterministic collision alias) plus its path group.
function identifyExits(groups,backs){
 const exits=new Map(),legacy=new Map();
 function add(name,key){exits.set(name,exits.has(name)?null:key);}
 for(const {key,name} of backs){
  const id='exit:'+key,base=cleanLabel(name);
  legacy.set(pathSuffix(id),key);
  for(const size of [0,4,6,8,10,12]){
   const label=size?disambiguate(base,id,size):base,g=groups.get(label);
   if(!g)continue;
   const code=base.match(/^Webshare ([a-f0-9]{10})$/i)?.[1];
   const matches=n=>code?code.startsWith(n.match(/ · ([a-f0-9]{4,10})$/i)?.[1]??'!'):n.endsWith(' · '+base);
   const paths=g.all.filter(n=>!groups.has(n));
   if(paths.length&&paths.every(n=>matches(n)||matches(n.replace(/ · [a-f0-9]{4,12}$/,''))))add(label,key);
  }
 }
 for(const g of groups.values())for(const name of g.all){
  if(/^出口｜.+-[a-f0-9]{12}$/.test(name)&&legacy.has(name.slice(-13)))exits.set(name,legacy.get(name.slice(-13)));
 }
 return exits;
}

// Prefer the live MATCH route, following wrappers rather than assuming the
// catch-all is the picker. Without it, rank selectors by actual references
// and distinct exits covered. A tie is not a reason to guess.
export function resolveChoice(proxies,backs,requested='',match){
 const groups=new Map(Object.entries(proxies??{}).filter(([name,g])=>name!=='GLOBAL'&&valid(name)&&
   Array.isArray(g?.all)&&g.all.length&&g.all.every(n=>typeof n==='string')));
 const exits=identifyExits(groups,backs);
 const selectors=[],parents=new Map();
 for(const [name,g] of groups){
  if(exits.has(name))continue;
  if(!g.type||/^(selector|select)$/i.test(g.type))selectors.push(name);
  for(const member of new Set(g.all))if(groups.has(member)||exits.has(member)){
   if(!parents.has(member))parents.set(member,new Set());
   parents.get(member).add(name);
  }
 }
 const reachable=new Set(exits.keys());
 for(const child of reachable)for(const p of parents.get(child)??[])reachable.add(p);
 const options=selectors.filter(n=>reachable.has(n));
 function trace(start){
  const seen=new Set();
  let name=start;
  while(name&&seen.size<=groups.size&&!seen.has(name)){
   if(exits.has(name))return exits.get(name);
   const g=groups.get(name);
   if(!g||!g.all.includes(g.now)||/loadbalance|load-balance/i.test(g.type))return null;
   seen.add(name);name=g.now;
  }
  return null;
 }
 let group=requested||match;
 if(!group){
  let best=-1;
  for(const name of options){
   const count=groups.get(name).all.filter(n=>exits.has(n)).length;
   const score=(parents.get(name)?.size??0)*10000+count;
   if(score>best){best=score;group=name;}
   else if(score===best)group=null;
  }
 }
 const key=group?trace(group):null;
 return {key,group:groups.has(group)?group:null,options:options.slice(0,300)};
}
