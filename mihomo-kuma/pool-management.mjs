import {monitorWindow} from './monitor-time.mjs';
import {editRoster} from './pool-edit.mjs';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {digest} from './core.mjs';
import {WINDOWS,analyzeNode,observationReader} from './stability-analysis.mjs';
import {activeRules} from './manual-exclusions.mjs';
import {versionFilter} from './observation-policy.mjs';
import {ChainStore,CHAIN_DB} from './chain-store.mjs';
import {ChainCampaign} from './chain-campaign.mjs';
import {groupsFor} from './chain-tree.mjs';
import {ordinaryCapacity,targetFronts,MAX_CAPACITY} from './pool-capacity.mjs';
import {policyOf,pairId,reservations} from './pool-policy.mjs';
import {takeCandidates,regionCounts} from './regions.mjs';
import {geoState,regionDetails} from './geolocation.mjs';

const modes=['auto','mixed','manual'];
const actions=['add','remove','pin','unpin','pause','exclude','restore','mode','undo'];
const requirePool=(ok,code='INVALID')=>{if(!ok)throw Error('POOL_'+code);};
const distinct=a=>[...new Set(a)];
const count=groups=>groups.reduce((n,g)=>n+g.count,0);
const fields=({key,name,sourceName,region,protocol,ordinaryKey,configVersion})=>({key,name,sourceName,region,protocol,ordinaryKey,configVersion});
const groupFor=(groups,k)=>groups.find(g=>g.key===k);
const blocked=(model,id)=>Object.hasOwn(model.holds,id);
const reserve=m=>reservations({pool:m});
const signature=m=>digest([m.mode,m.capacity,m.client??'manual',m.followGroup??'',
  [...m.members].sort(),[...m.pins].sort(),m.holds,m.omit,
  m.groups.map(g=>[g.key,g.count,g.pinned,[...g.locked].sort()])]);
const byRisk=(a,b)=>(b.riskScore??-1)-(a.riskScore??-1)||a.key.localeCompare(b.key);
const path=t=>pairId(t.frontKey,t.backKey);
const ledger=store=>store.meta('poolLedger')??{events:[]};

// Never serialize subscription definitions, authentication, or raw score rows.
function context(engine,chain,now){
  const s=engine.state();
  requirePool(s&&(chain?s.unified&&s.phase==='steady':s.profiles[s.currentProfile]),'OFFLINE');
  const p=chain?null:s.profiles[s.currentProfile],batch=chain?engine.batch(s.batchId):null;
  const pref=s.settings?.preferences;
  const groups=chain?(pref?.groups?groupsFor(s):s.focus?.plan??batch.backs.map(key=>({
    key,count:batch.targets.filter(t=>t.backKey===key).length||targetFronts(s)
  }))).map(g=>({key:g.key,count:g.count,locked:[...(g.locked??[])],pinned:g.pinned??g.kind==='manual'})):[];
  const members=chain?batch.targets.map(path):Object.keys(p.active);
  const active=new Set(members);
  const model={...(chain?{client:pref?.client??'manual',followGroup:pref?.followGroup??''}:{}),mode:policyOf(s).mode,holds:policyOf(s).holds,members,groups,omit:pref?.omit??[],
    capacity:chain?(pref?.enabled?pref.budget:targetFronts(s)*5):ordinaryCapacity(s),
    pins:chain?groups.flatMap(g=>g.locked.map(k=>pairId(k,g.key))).filter(id=>active.has(id)):members.filter(k=>p.active[k].pinned)};
  const fronts=new Map((chain?s.fronts:Object.values(p.nodes)).map(n=>[n.key,n]));
  const backs=new Map((s.backs??[]).map(n=>[n.key,n]));
  const lookup=id=>{
    if(!chain)return fronts.get(id);
    const [f,b,...extra]=id.split('::');
    if(!extra.length&&fronts.has(f)&&backs.has(b))return engine.pair({...s,fronts:[fronts.get(f)],backs:[backs.get(b)]},f,b);
  };
  const name=id=>lookup(id)?.name??model.holds[id]?.name??id;
  const inventory=[...fronts.values(),...backs.values()].map(n=>[n.key,n.configVersion,n.name,n.region]);
  const basis=digest([policyOf(s).serial,signature(model),inventory,s.currentProfile,s.regionRules,s.settings?.preferenceRevision,batch?.id]);
  return {engine,s,p,batch,chain,model,fronts,backs,lookup,name,basis,now};
}

function inventory(ctx,history){
  const {basis,fronts,backs,s,model,chain,batch}=ctx;
  const {members,mode,pins,capacity,holds,omit}=model;
  return {basis,mode,capacity,client:model.client,followGroup:model.followGroup,
    exits:model.groups.filter(g=>g.pinned).map(g=>g.key),members,pins,holds,omit,reserved:reserve(model),
    nodes:[...fronts.values()].map(fields),backs:[...backs.values()].map(fields),
    batchId:batch?.id,current:chain?batch.targets.map(t=>[t.key,path(t)]):[],
    queue:chain?(s.frontQueue??[]).map(q=>q.key):ctx.p.queue,
    events:history.events.map(({selected,added,removed,...event})=>({...event,total:selected.length,
      selected:selected.slice(0,100),added:added.length,removed:removed.length})),undo:history.undo?.id,independent:!!s.settings?.preferences?.groups};
}

function chooseOutgoing(ctx,n){
  const {chain,engine,s,batch,now,model}=ctx;
  const rows=chain?engine.withPolicySnapshot(c=>c.evaluation(batch,now).targets):engine.scores(s,now);
  const ids=rows.filter(r=>!model.pins.includes(chain?path(r):r.key)&&!r.ruleFlags?.protect&&!r.exclusionActive)
    .sort(byRisk).slice(0,n).map(r=>chain?path(r):r.key);
  requirePool(ids.length===n,'PROTECTED');
  return ids;
}

// Allocate concrete pairs without rebuilding a Cartesian product. Reuse a
// vacant seat before increasing the budget. Locked or paused seats cannot donate.
function fitGroups(m){
  const needed=new Map();
  for(const id of [...m.members,...Object.keys(m.holds).filter(k=>m.holds[k].reserve)]){
    const [,key]=id.split('::');
    needed.set(key,(needed.get(key)??0)+1);
  }
  for(const key of needed.keys())if(!groupFor(m.groups,key))m.groups.push({key,count:0,locked:[],pinned:false});
  const floor=g=>(needed.get(g.key)??0)+g.locked.filter(k=>{
    const id=pairId(k,g.key);
    return !m.members.includes(id)&&!m.holds[id]?.reserve;
  }).length;
  for(const g of m.groups)g.count=Math.max(g.count,floor(g));
  let excess=count(m.groups)-m.capacity;
  for(const g of [...m.groups].sort((a,b)=>Number(a.pinned)-Number(b.pinned))){
    const take=Math.min(Math.max(0,excess),g.count-floor(g));
    g.count-=take;excess-=take;
  }
  requirePool(excess<=0,'CAPACITY');
  m.groups=m.groups.filter(g=>g.count);
}

function change(ctx,input){
  const {chain,s,p,engine,lookup,name,model,now}=ctx;
  const {action,ids=[],replace=[],strategy='expand',shrink=false}=input;
  requirePool(!shrink||['remove','exclude'].includes(action));
  requirePool(actions.includes(action)&&Array.isArray(ids)&&Array.isArray(replace)&&
    [ids,replace].every(a=>a.every(id=>typeof id==='string'&&id.length<=512)&&distinct(a).length===a.length)&&
    ['expand','worst','choose'].includes(strategy)&&typeof shrink==='boolean');
  const m=structuredClone(model),warnings=[];
  requirePool(action!=='mode'||!ids.length);
  const selected=ids.map(id=>({id,name:name(id)}));
  if(action==='mode'){
    requirePool(modes.includes(input.mode)&&input.mode!==m.mode);
    m.mode=input.mode;
    if(m.mode==='auto'){
      if(m.pins.length||m.groups.some(g=>g.pinned||g.locked.length))warnings.push('release');
      m.pins=[];
      for(const h of Object.values(m.holds))h.pinned=false;
      for(const g of m.groups){g.pinned=false;g.locked=[];}
    }
    if(m.mode==='manual')warnings.push('freeze');
    else if(!chain&&!s.enabled)warnings.push('resumeRotation');
  }else requirePool(ids.length>0);
  const pin=(id,value)=>{
    m.pins=m.pins.filter(k=>k!==id);
    if(value)m.pins.push(id);
    if(value&&m.mode==='auto'){m.mode='mixed';warnings.push('toMixed');}
    if(chain){
      const [f,b]=id.split('::'),g=groupFor(m.groups,b);
      if(g){g.locked=g.locked.filter(k=>k!==f);if(value)g.locked.push(f);}
    }
  };
  const remove=(id,kind)=>{
    const active=m.members.includes(id),pinned=m.pins.includes(id);
    requirePool(lookup(id)||blocked(m,id),'STALE');
    if(kind!=='exclude')requirePool(active,'STALE');
    if(pinned)warnings.push('pinnedOut');
    if(kind==='pause'){
      requirePool(Number.isInteger(input.minutes)&&input.minutes>=1&&input.minutes<=525600);
      m.holds[id]={kind:'paused',name:name(id),until:input.until,reserve:true,pinned};
      requirePool(Number.isSafeInteger(input.until)&&input.until>now&&Math.abs(input.until-now-input.minutes*60000)<300000,'STALE');
    }else{
      pin(id,false);
      if(kind==='exclude')m.holds[id]={kind:'excluded',name:name(id)};
      else m.holds[id]={kind:'removed',name:name(id),until:input.until};
      if(shrink&&(active||model.holds[id]?.reserve)){
        m.capacity--;
        if(chain){
          const group=groupFor(m.groups,id.split('::')[1]);
          if(group)group.count--;
        }
      }
    }
    m.members=m.members.filter(k=>k!==id);
  };
  if(action==='add'){
    requirePool(ids.every(id=>lookup(id)&&!m.members.includes(id)&&!blocked(m,id)),'STALE');
    const shortage=Math.max(0,m.members.length+reserve(m)+ids.length-m.capacity);
    const outgoing=strategy==='worst'?chooseOutgoing(ctx,shortage):strategy==='choose'?replace:[];
    if(strategy==='choose')requirePool(outgoing.length===ids.length,'REPLACE');
    if(strategy==='expand')m.capacity+=shortage;
    for(const id of outgoing)remove(id,'remove');
    for(const id of ids){
      const [f,b]=id.split('::');
      const cooling=chain?Math.max(s.focus?.cooldown?.[b+'::'+f]??0,s.cooldown.front[f]??0,s.cooldown.back[b]??0):
        s.early?.cooldowns?.[id]??0;
      if(cooling>now||s.quality?.cooldown?.[lookup(id).key]>now)warnings.push('cooldown');
      if(chain&&!s.qualified?.some(n=>n.key===f&&n.at>=now-3600000))warnings.push('bypass');
      requirePool(!m.omit.some(([back,front])=>back===b&&front===f),'EXCLUDED');
      m.members.push(id);
    }
    if(chain)fitGroups(m);
    if(input.pin===true)for(const id of ids)pin(id,true);
  }
  if(['remove','exclude','pause'].includes(action)){
    for(const id of ids)remove(id,action);
    if(action!=='pause'&&!shrink&&m.members.length<model.members.length){
      if(m.mode==='manual')warnings.push('vacant');
      else if(chain)warnings.push('recheck');
      else{
        const region=n=>n.region??'OTHER';
        const queue=engine.queue(s,p,now,true).filter(k=>!blocked(m,k));
        const {incoming}=takeCandidates(queue,p.nodes,regionCounts(m.members.map(k=>p.nodes[k]),region),
          s.regionRules,new Set(),Math.min(model.members.length-m.members.length,m.capacity-m.members.length-reserve(m)),region);
        m.members.push(...incoming);
        if(m.members.length<model.members.length)warnings.push('vacant');
      }
    }
  }
  if(action==='pin'||action==='unpin')for(const id of ids){
    requirePool(m.members.includes(id),'STALE');pin(id,action==='pin');
  }
  if(action==='restore')for(const id of ids){
    const [f,b]=id.split('::'),h=blocked(m,id)?m.holds[id]:null;
    requirePool(h||m.omit.some(([back,front])=>back===b&&front===f),'STALE');
    m.omit=m.omit.filter(([back,front])=>back!==b||front!==f);
    if(h?.reserve&&lookup(id)){m.members.push(id);pin(id,h.pinned);}
    else if(h?.reserve)pin(id,false);
    delete m.holds[id];
  }
  if(chain){
    fitGroups(m);
    if(model.groups.some(g=>g.pinned&&g.count!==groupFor(m.groups,g.key)?.count))warnings.push('groupChange');
  }else{
    const geo=geoState(engine.store),region=n=>regionDetails(n,geo,now).effectiveRegion;
    const counts=regionCounts(m.members.map(k=>p.nodes[k]),region);
    for(const [key,r] of Object.entries(s.regionRules))if(r.enabled&&counts[key]>r.limit)warnings.push('quota');
  }
  requirePool(m.capacity<=MAX_CAPACITY&&m.capacity>=0,'CAPACITY');
  requirePool(signature(m)!==signature(model),'UNCHANGED');
  return {m,warnings,selected};
}

function applyOrdinary({engine,s,p,now},m,event,previous){
  if(event.priorMode!==m.mode&&m.mode!=='manual'&&!s.enabled){
    s.enabled=true;s.recoveryAfter=now;s.nextDue=now+WINDOWS[s.period];
  }
  if(previous&&previous.enabled!==undefined){
    s.enabled=previous.enabled;s.nextDue=previous.nextDue;
  }
  const original=Object.keys(p.active);
  const members=new Set(m.members),pins=new Set(m.pins);
  const leaving=new Set(original.filter(k=>!members.has(k)));
  if(leaving.size)engine.archive(event.id,engine.scores(s,now,undefined,undefined,leaving),now);
  for(const id of leaving){
    delete p.active[id];
    if(p.waiting)p.waiting[id]=now;
    if(s.early?.evidence)delete s.early.evidence[id];
  }
  for(const id of m.members){
    p.active[id]??={enteredAt:now,observeUntil:now+WINDOWS[s.period],preserveHistory:false};
    p.active[id].pinned=pins.has(id);
  }
  p.queue=distinct([...p.queue,...original]).filter(k=>p.nodes[k]&&!p.active[k]);
  s.capacity=m.capacity;s.revision++;s.retryAt=null;
  engine.store.syncNodes(s.currentProfile,m.members.map(k=>p.nodes[k]),now);
  engine.save(s);
}

function applyChain({engine,s,batch,now},m,previous){
  const old=s.settings.preferences;
  const pref=previous?previous.preferences:{enabled:true,budget:m.capacity,groups:m.groups,omit:m.omit,
    client:m.client??old?.client??'manual',followGroup:m.followGroup??old?.followGroup??'',explore:0,
    items:m.groups.filter(g=>g.pinned).map(g=>({key:g.key,min:g.count,weight:1}))};
  s.settings.preferences=pref;
  const revision=s.settings.preferenceRevision=(s.settings.preferenceRevision??0)+1;
  s.pending=null;s.repair=null;s.expansion=null;
  if(pref?.enabled){
    const f=s.focus??={next:{},cooldown:{},failures:{},exploreAt:now};
    f.plan=m.groups.map(g=>({...g,kind:g.pinned?'manual':'explore'}));
    f.revision=revision;
    for(const g of f.plan)f.next[g.key]??=now+s.settings.rotationMs;
  }else delete s.focus;
  engine.store.meta('chain',s);
  const rows=m.members.map(id=>{const [frontKey,backKey]=id.split('::');return {frontKey,backKey};});
  const sparse=!previous||previous.focus;
  const members=new Set(m.members);
  if(Boolean(batch.focus)!==sparse||m.members.length!==batch.targets.length||batch.targets.some(t=>!members.has(path(t)))){
    const fronts=distinct(rows.map(t=>t.frontKey)),backs=distinct(rows.map(t=>t.backKey));
    engine.open(s,'steady',fronts,backs,now,'pool_edit',sparse?rows:null);
  }
  engine.save(s);
}

// Preview is pure. Re-plan under BEGIN IMMEDIATE and compare the entire
// decision (including automatic victims), not just a client-provided revision.
export function managePool(engine,chain,input=null,now=Date.now(),dependencies=()=>false){
  const store=engine.store;
  const run=()=>{
    const ctx=context(engine,chain,now),{s,model,basis,name,batch}=ctx;
    const history=ledger(store);
    if(!input)return inventory(ctx,history);
    requirePool(!s.pending||chain&&s.pending.kind==='focus','BUSY');
    requirePool(input.basis===basis,'STALE');
    const commit=input.token!==undefined;
    const at=commit?input.at:now;
    requirePool(Number.isSafeInteger(at)&&at<=now&&now-at<300000,'STALE');
    const undo=input.action==='undo';
    let result,previous;
    if(undo){
      const record=history.undo;
      requirePool(record&&record.id===input.id&&record.profile===s.currentProfile,'STALE');
      // A natural refill may occupy a vacancy before Undo. Reject other
      // changes, including a later pin or a rotated-out incumbent.
      const expected=record.after;
      const wanted=new Set(expected.members);
      const retained=model.members.filter(k=>wanted.has(k));
      requirePool(signature({...model,members:retained})===signature(expected)&&
        record.before.members.every(id=>ctx.lookup(id)?.configVersion===record.versions[id]&&ctx.lookup(id)),'STALE');
      previous=record.previous;
      result={m:record.before,warnings:[],selected:record.selected};
    }else if(input.action==='edit'||(['add','remove','exclude'].includes(input.action)&&
      !('pin' in input||'strategy' in input||'shrink' in input))){
      result=editRoster(ctx,input.action==='edit'?input.steps:[input],at);
      requirePool(signature(result.m)!==signature(model),'UNCHANGED');
    }else result=change(ctx,{...input,until:at+(input.action==='pause'?input.minutes:1440)*60000});
    const {m,warnings,selected}=result;
    if(chain&&!s.settings.preferences?.groups&&!undo)warnings.push('convert');
    if(chain&&s.pending)warnings.push('pending');
    const before=new Set(model.members),after=new Set(m.members);
    const added=m.members.filter(id=>!before.has(id));
    const removed=model.members.filter(id=>!after.has(id));
    if(added.length||removed.length)warnings.push('publication');
    if(!chain&&removed.length&&dependencies(removed))warnings.push('dependency');
    const changes=input.action==='edit'?input.steps.map(step=>({action:step.action,count:step.ids?.length??0})):undefined;
    const preview={action:input.action,at,changes,selected,added:added.map(name),removed:removed.map(name),
      mode:m.mode,capacity:m.capacity,size:m.members.length,pins:m.pins.length,warnings:distinct(warnings)};
    const token=digest([basis,preview,m]);
    if(!commit)return {...preview,token};
    requirePool(input.token===token,'STALE');
    const observeExit=chain?Object.fromEntries(Object.entries(s.pool?.observeExit??{}).filter(([k,v])=>
      v>now&&m.groups.some(g=>g.key===k))):undefined;
    if(chain)for(const id of added)observeExit[id.split('::')[1]]=now+s.settings.rotationMs;
    const id=randomUUID();
    const event={...preview,id,at:now,from:model.capacity,priorMode:model.mode};
    history.events=[event,...history.events].slice(0,50);
    history.stack??=[];
    if(!undo&&history.undo){
      store.meta('poolUndo:'+history.undo.id,history.undo);
      history.stack.push(history.undo.id);
      if(history.stack.length>49)store.db.prepare('DELETE FROM meta WHERE key=?').run('poolUndo:'+history.stack.shift());
    }
    const prior=undo&&history.stack.pop();
    history.undo=undo?(prior?store.meta('poolUndo:'+prior):null):{id,profile:s.currentProfile,before:model,after:m,selected,
      versions:Object.fromEntries(model.members.map(k=>[k,ctx.lookup(k)?.configVersion])),
      previous:chain?{preferences:s.settings.preferences,focus:!!batch.focus,observeExit:s.pool?.observeExit}:
        model.mode!==m.mode?{enabled:s.enabled,nextDue:s.nextDue}:null};
    if(prior)store.db.prepare('DELETE FROM meta WHERE key=?').run('poolUndo:'+prior);
    const touched=chain?undefined:Object.fromEntries(Object.entries(s.pool?.touched??{}).filter(([,at])=>now-at<15*86400000));
    if(!chain)for(const k of [...added,...removed,...selected.map(n=>n.id)])touched[k]=now;
    s.pool={version:1,serial:policyOf(s).serial+1,mode:m.mode,holds:m.holds,changedAt:now,
      touched,observeExit:undo?previous?.observeExit:observeExit};
    if(chain)applyChain(ctx,m,previous);
    else applyOrdinary(ctx,m,event,previous);
    store.meta('poolLedger',history);
    return {event};
  };
  if(input?.token!==undefined)return store.transaction(run);
  store.db.exec('BEGIN');
  try{return run();}finally{store.db.exec('ROLLBACK');}
}

// A download summary needs configuration and exclusion identities, never a
// second 24-hour stability analysis of both pools. Only pass allowlisted keys.
export function poolDownloads(rotation,quality,days,file=CHAIN_DB,now=Date.now()){
  requirePool([1,7,30,90,365].includes(days));
  const nodes=[];
  const add=(kind,n,policy={})=>{
    const {key,configVersion,observationVersions,observationVersion,sourceId,frontKey,backKey,backSourceId}=n;
    nodes.push({id:kind+':'+key,kind,key,configVersion,observationVersions,observationVersion,
      sourceId,frontKey,backKey,backSourceId,...policy});
  };
  const {store}=rotation;
  store.db.exec('BEGIN');
  try{
    const s=rotation.state(),profile=s?.profiles[s.currentProfile],catalog=store.meta('sources')?.nodes??{};
    for(const key of Object.keys(profile?.active??{})){
      const n=profile.nodes[key],source=catalog[key];
      if(n)add('ordinary',source?{...source,key}:n);
    }
  }finally{store.db.exec('ROLLBACK');}
  if(existsSync(file)){
    const chain=new ChainStore(file,{readOnly:true});
    try{
      chain.db.exec('BEGIN');
      const campaign=new ChainCampaign(chain),s=campaign.state();
      const fronts=new Map(s?.fronts.map(n=>[n.key,n])),backs=new Map(s?.backs.map(n=>[n.key,n]));
      for(const t of s?.batchId?campaign.batch(s.batchId)?.targets??[]:[]){
        if(!t.backKey)continue;
        const {sourceIds,nodeKeys,backSourceId}=campaign.policyNode(t,{fronts:[fronts.get(t.frontKey)].filter(Boolean),
          backs:[backs.get(t.backKey)].filter(Boolean)});
        add('chain',t,{sourceIds,nodeKeys,backSourceId});
      }
    }finally{chain.close();}
  }
  const {config}=quality.store.settings();
  const results=quality.store.ranking(nodes,days,now,config,quality.rules()?.quality);
  // Combined scores are deliberately absent without a stability window.
  return {now,nodes:results.map(({name,region,parts,score,coverage,online,p95,riskScore,samples,excluded,...speed})=>speed)};
}

// Read only inactive identities for one group. Active scores are already supplied
// by the dashboard. Never project a previous admission onto a new live member.
export function poolHistory(rotation,{scope,window,back,check,now=Date.now()},file=CHAIN_DB,exclusionFile){
  const chain=scope==='chain',duration=WINDOWS[window];
  requirePool((chain||scope==='ordinary')&&Object.hasOwn(WINDOWS,window));
  const store=chain?new ChainStore(file,{readOnly:true,exclusionFile}):rotation.store;
  try{
    store.db.exec('BEGIN');
    const engine=chain?new ChainCampaign(store):rotation;
    const {basis,model,fronts,backs,lookup}=context(engine,chain,now);
    requirePool(!chain||backs.has(back));
    const members=new Set(model.members),rows=[],clock=monitorWindow(store,now,duration),start=clock.start;
    const read=observationReader(store.db,{chain}),exclusions=activeRules(store);
    const events=store.db.prepare('SELECT * FROM events WHERE at>? AND at<=?').all(start,now);
    const delays=store.scheduleDelays(start,now);
    const legacy=!chain&&store.meta('sources')?.version!==2;
    const seen=chain&&store.db.prepare('SELECT 1 FROM records WHERE node_key=? LIMIT 1');
    const byKey=Map.groupBy(events,e=>e.node_key),globalEvents=byKey.get(null)??[];
    for(const [key,front] of fronts){
      check?.();
      const id=chain?pairId(key,back):key;
      if(members.has(id))continue;
      const target=lookup(id);
      const records=read(target.key,start,now,legacy?null:versionFilter(target));
      if(!records.length){
        // A download window can extend beyond the stability window.
        if(chain&&seen.get(target.key))rows.push({id,key:target.key,configVersion:target.configVersion});
        continue;
      }
      const node=chain?engine.policyNode(target,{fronts:[front],backs:[backs.get(back)]}):target;
      const boundaries=globalEvents.concat(byKey.get(target.key)??[]);
      const score=analyzeNode({...node,active:false},records,boundaries,{now,duration,delays,exclusions,clock});
      if(!score.samples){
        if(chain)rows.push({id,key:target.key,configVersion:target.configVersion});
        continue;
      }
      const {failureRate,p95,riskScore,timeoutRate,samples,longestFailure,firstDetection,coverage}=score;
      rows.push({id,key:target.key,configVersion:target.configVersion,failureRate,p95,riskScore,timeoutRate,
        samples,longestFailure,firstDetection,coverage,lastAt:score.lastDetection?.at});
    }
    return {basis,now,rows};
  }finally{
    if(store.db.isTransaction)store.db.exec('ROLLBACK');
    if(chain)store.close();
  }
}

export function poolRequest(rotation,scope,input,file=CHAIN_DB){
  if(scope==='ordinary')return managePool(rotation,false,input,Date.now(),ids=>{
    if(!existsSync(file))return false;
    const db=new ChainStore(file,{readOnly:true});
    try{
      const campaign=new ChainCampaign(db),state=campaign.state();
      if(!state?.batchId)return false;
      const removed=new Set(ids);
      const affected=new Set(state.fronts.filter(n=>removed.has(n.ordinaryKey??n.key)).map(n=>n.key));
      return campaign.batch(state.batchId).targets.some(t=>affected.has(t.frontKey));
    }finally{db.close();}
  });
  requirePool(scope==='chain'&&existsSync(file),'OFFLINE');
  const store=new ChainStore(file,{readOnly:input?.token===undefined});
  try{return managePool(new ChainCampaign(store),true,input);}finally{store.close();}
}
