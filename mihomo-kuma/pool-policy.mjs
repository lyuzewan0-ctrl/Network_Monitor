// Pool decisions live beside each collector's state. An absent policy is the
// pre-upgrade mixed mode. Holds are keyed by stable ID, never a display name.
export const policyOf=s=>s.pool??{version:1,mode:'mixed',holds:{},serial:0};
export const pairId=(front,back)=>front+'::'+back;
export const held=(s,id)=>Object.hasOwn(s.pool?.holds??{},id);
export const reservations=s=>Object.values(s.pool?.holds??{}).filter(h=>h.reserve).length;
export function returnReady(s,now,available,admit){
  for(const [id,h] of Object.entries(s.pool?.holds??{})){
    if(h.kind==='excluded'||h.until>now||!available(id))continue;
    if(h.reserve)admit(id,h);
    delete s.pool.holds[id];
  }
}
export function rememberMissing(s,id,label,pinned){
  if(!pinned&&s.pool?.mode!=='manual')return;
  s.pool??=policyOf(s);
  s.pool.holds[id]={kind:'missing',name:label,reserve:true,pinned};
}
// Preserve a manually admitted exit through its first observation window.
// Follow-client and automatic exit moves may continue for other groups.
export function reservedExit(s,key,now){
  return (s.pool?.observeExit?.[key]??0)>now||Object.entries(s.pool?.holds??{})
    .some(([id,h])=>h.reserve&&id.split('::')[1]===key);
}
export function managedPaths(c,s,b,now){
  const fronts=new Set(s.fronts.map(n=>n.key)),backs=new Set(s.backs.map(n=>n.key));
  const available=id=>{
    const [f,k]=id.split('::');
    return fronts.has(f)&&backs.has(k);
  };
  const plan=s.focus?.plan??[];
  const rows=[];
  for(const t of b.targets){
    const id=pairId(t.frontKey,t.backKey);
    if(!available(id))rememberMissing(s,id,t.name,!!plan.find(g=>g.key===t.backKey)?.locked?.includes(t.frontKey));
    else if(!held(s,id))rows.push(t);
  }
  returnReady(s,now,available,id=>{
    const [frontKey,backKey]=id.split('::');
    rows.push({frontKey,backKey});
  });
  if(rows.length===b.targets.length&&rows.every((t,i)=>t===b.targets[i]&&
    c.pair(s,t.frontKey,t.backKey).configVersion===t.configVersion))return b;
  const keys=field=>[...new Set(rows.map(t=>t[field]))];
  return c.open(s,'steady',keys('frontKey'),keys('backKey'),now,'pool_sync',rows);
}
