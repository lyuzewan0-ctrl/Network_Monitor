import {draftOf,applyStep} from './stability-web/pool-draft.mjs';
import {geoState,regionDetails} from './geolocation.mjs';
import {regionCounts} from './regions.mjs';

export function editRoster(ctx,steps,at){
  if(!Array.isArray(steps)||!steps.length)throw Error('POOL_INVALID');
  const {model,lookup,name,chain,s,engine,p,now}=ctx;
  const d=draftOf(model),touched=new Set(),warnings=new Set();
  const env={backs:chain?ctx.backs:null,now:at,available:id=>!!lookup(id),name};
  for(const step of steps){
    if(!step||typeof step!=='object')throw Error('POOL_INVALID');
    if(['remove','exclude','pause'].includes(step.action)&&Array.isArray(step.ids)&&step.ids.some(k=>d.pins.has(k)))warnings.add('pinnedOut');
    applyStep(d,step,env);
    if(!['mode','follow','exit'].includes(step.action))for(const id of step.ids)touched.add(id);
  }
  if(d.release)warnings.add('release');
  if(model.mode==='auto'&&d.mode==='mixed')warnings.add('toMixed');
  if(model.mode!==d.mode){
    if(d.mode==='manual')warnings.add('freeze');
    else if(!chain&&!s.enabled)warnings.add('resumeRotation');
  }
  const m={...(chain?{client:d.client,followGroup:d.followGroup}:{}),mode:d.mode,members:[...d.members],pins:[...d.pins],holds:Object.fromEntries(d.holds),
    omit:model.omit.filter(([b,f])=>d.omit.has(f+'::'+b)),groups:[],capacity:0};
  const original=new Set(model.members);
  const qualified=new Set(s.qualified?.filter(n=>n.at>=now-3600000).map(n=>n.key));
  const groups=new Map(model.groups.map(g=>[g.key,{key:g.key,pinned:d.exits.has(g.key),count:0,locked:[]}]));
  function add(id,pinned){
    m.capacity++;
    if(!chain)return;
    const [f,b]=id.split('::');
    if(!groups.has(b))groups.set(b,{key:b,pinned:d.exits.has(b),count:0,locked:[]});
    const g=groups.get(b);
    g.count++;
    if(pinned)g.locked.push(f);
  }
  for(const id of d.members){
    add(id,d.pins.has(id));
    if(original.has(id))continue;
    const [f,b]=id.split('::');
    if(chain&&!qualified.has(f))warnings.add('bypass');
    const cooling=chain?Math.max(s.focus?.cooldown?.[b+'::'+f]??0,s.cooldown.front[f]??0,s.cooldown.back[b]??0):s.early?.cooldowns?.[id]??0;
    if(cooling>now||s.quality?.cooldown?.[lookup(id).key]>now)warnings.add('cooldown');
  }
  for(const [id,h] of d.holds)if(h.reserve){
    if(h.kind==='paused'&&h.until<=now&&h.until>at)throw Error('POOL_STALE');
    add(id,h.pinned);
  }
  // Keep vacancies created by automatic reconciliation. Editing a pin or
  // another group must never cancel a pending subscription refill.
  const occupied=new Set([...model.members,...Object.keys(model.holds).filter(k=>model.holds[k].reserve)]);
  if(chain){
    const used=new Map();
    for(const id of occupied){
      const b=id.split('::')[1];
      used.set(b,(used.get(b)??0)+1);
    }
    for(const old of model.groups){
      const g=groups.get(old.key);
      const vacancies=Math.max(0,old.count-(used.get(g.key)??0));
      g.count+=vacancies;
      m.capacity+=vacancies;
      if(!d.release)for(const f of old.locked)if(!occupied.has(f+'::'+g.key))g.locked.push(f);
      if(old.pinned&&old.count!==g.count)warnings.add('groupChange');
    }
    m.groups=[...groups.values()].filter(g=>g.count);
  }else{
    m.capacity+=Math.max(0,model.capacity-occupied.size);
    const geo=geoState(engine.store),region=n=>regionDetails(n,geo,now).effectiveRegion;
    const counts=regionCounts(m.members.map(k=>p.nodes[k]),region);
    for(const [key,r] of Object.entries(s.regionRules))if(r.enabled&&counts[key]>r.limit)warnings.add('quota');
  }
  return {m,warnings:[...warnings],selected:[...touched].map(id=>({id,name:name(id)}))};
}
