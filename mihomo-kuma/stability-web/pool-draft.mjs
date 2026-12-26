// Same transition function in the browser and in the server transaction.
// IDs are stable keys or concrete front::exit pairs. Never build a full matrix.
const ensure=(ok,code='INVALID')=>{if(!ok)throw Error('POOL_'+code);};
export function draftOf(model){
  return {mode:model.mode,exits:new Set(model.exits??model.groups.filter(g=>g.pinned).map(g=>g.key)),
    client:model.client,followGroup:model.followGroup,members:new Set(model.members),pins:new Set(model.pins),
    holds:new Map(Object.entries(model.holds)),omit:new Set(model.omit.map(([b,f])=>f+'::'+b)),
    release:false};
}

export function applyStep(d,step,{now,available,name,backs}){
  const {action,ids,minutes,mode}=step;
  if(action==='mode'){
    ensure(['auto','manual','mixed'].includes(mode));
    d.mode=mode;
    if(mode==='auto'){
      d.release=true;d.exits.clear();
      d.pins.clear();
      for(const [k,h] of d.holds)if(h.pinned)d.holds.set(k,{...h,pinned:false});
    }
    return;
  }
  if(action==='exit'){
    ensure(backs?.has(step.key)&&typeof step.fixed==='boolean');
    if(step.fixed)d.exits.add(step.key);
    else d.exits.delete(step.key);
    if(d.mode==='auto'&&step.fixed)d.mode='mixed';
    return;
  }
  if(action==='follow'){
    ensure(backs&&['manual','verge','flclash'].includes(step.client)&&typeof step.followGroup==='string'&&
      step.followGroup.length<=256&&!/[\x00-\x1f\x7f]/.test(step.followGroup));
    d.client=step.client;d.followGroup=d.client==='manual'?'':step.followGroup;
    return;
  }
  ensure(Array.isArray(ids)&&ids.length&&new Set(ids).size===ids.length);
  if(action==='add')ensure(step.pin===undefined||typeof step.pin==='boolean');
  if(action==='pause')ensure(Number.isSafeInteger(minutes)&&minutes>=1&&minutes<=525600);
  for(const id of ids){
    ensure(typeof id==='string'&&id.length<=512);
    const live=d.members.has(id),pin=d.pins.has(id),hold=d.holds.get(id),exists=available(id);
    ensure(exists||hold||d.omit.has(id),'STALE');
    switch(action){
      case 'add':
        ensure(exists&&!live&&!d.omit.has(id)&&(!hold||hold.kind==='removed'),'STALE');
        d.holds.delete(id);
        d.members.add(id);
        if(step.pin===true)d.pins.add(id);
        break;
      case 'pin': case 'unpin':
        ensure(live,'STALE');
        if(action==='pin')d.pins.add(id);
        else d.pins.delete(id);
        break;
      case 'remove': case 'pause': case 'exclude':
        ensure(live||action==='exclude','STALE');
        d.members.delete(id);
        d.pins.delete(id);
        d.holds.set(id,action==='exclude'?{kind:'excluded',name:name(id)}:
          action==='pause'?{kind:'paused',name:name(id),reserve:true,pinned:pin,until:now+minutes*60000}:
          {kind:'removed',name:name(id),until:now+86400000});
        break;
      case 'restore':
        ensure(hold||d.omit.has(id),'STALE');
        if(hold?.reserve){
          ensure(exists,'STALE');
          d.members.add(id);
          if(hold.pinned)d.pins.add(id);
        }
        d.holds.delete(id);
        d.omit.delete(id);
        break;
      default: ensure(false);
    }
    if(d.mode==='auto'&&d.pins.size)d.mode='mixed';
  }
}
