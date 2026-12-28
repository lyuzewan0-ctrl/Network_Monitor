import {draftOf,applyStep} from './pool-draft.mjs';
import {emptyFilter,needsDownloads} from './node-filter.mjs';
import {filterEditor,savedFilter} from './filter-editor.mjs';
import {compareRows,insight,matches,periods,quickOptions,scoreIndex,sortOptions,speedIndex,summaryButton,performanceDetails} from './pool-insights.mjs';
import {msg,locale} from './i18n.mjs';
const t={
  actual:msg('pool.actual'),
  queue:msg('pool.queue'),
  copy:msg('pool.copy'),
  save:msg('pool.save'),
  cancel:msg('pool.cancel'),
  edit:msg('pool.edit'),
  steps:msg('pool.steps'),
  filters:msg('pool.filters'),
  loadHint:msg('pool.loadHint'),
  moreActions:msg('pool.moreActions'),
  undoSaved:msg('pool.undoSaved'),
  fixedExit:msg('pool.fixedExit'),
  copyHint:msg('pool.copyHint'),
  noCopy:msg('pool.noCopy'),
  impact:msg('pool.impact'),
  advance:msg('pool.advance'),
  emptyLeft:msg('pool.emptyLeft'),
  applyNow:msg('pool.applyNow'),
  larger:msg('pool.larger'),
  net:msg('pool.net'),
  allStock:msg('pool.allStock'),
  saved:msg('pool.saved'),
  none:msg('pool.none'),

  dependency:msg('pool.dependency'),
  groupChange:msg('pool.groupChange'),
  resumeRotation:msg('pool.resumeRotation'),
  ordinary:msg('pool.ordinary'),
  chain:msg('pool.chain'),
  members:msg('pool.members'),
  stock:msg('pool.stock'),
  holds:msg('pool.holds'),
  history:msg('pool.history'),
  search:msg('pool.search'),
  source:msg('pool.source'),
  regions:msg('pool.regions'),
  all:msg('pool.all'),
  available:msg('pool.available'),
  pinned:msg('pool.pinned'),
  free:msg('pool.free'),
  chooseBack:msg('pool.chooseBack'),
  mode:msg('pool.mode'),
  auto:msg('pool.auto'),
  mixed:msg('pool.mixed'),
  manual:msg('pool.manual'),
  automaticHint:msg('pool.automaticHint'),
  mixedHint:msg('pool.mixedHint'),
  manualHint:msg('pool.manualHint'),
  add:msg('pool.add'),
  remove:msg('pool.remove'),
  pin:msg('pool.pin'),
  unpin:msg('pool.unpin'),
  pause:msg('pool.pause'),
  exclude:msg('pool.exclude'),
  restore:msg('pool.restore'),
  undo:msg('pool.undo'),
  select:msg('pool.select'),
  clear:msg('pool.clear'),
  empty:msg('pool.empty'),
  back:msg('pool.back'),
  loading:msg('pool.loading'),
  paused:msg('pool.paused'),
  excluded:msg('pool.excluded'),
  missing:msg('pool.missing'),
  minutes:msg('pool.minutes'),
  quota:msg('pool.quota'),
  release:msg('pool.release'),
  freeze:msg('pool.freeze'),
  toMixed:msg('pool.toMixed'),
  pinnedOut:msg('pool.pinnedOut'),
  vacant:msg('pool.vacant'),
  recheck:msg('pool.recheck'),
  cooldown:msg('pool.cooldown'),
  bypass:msg('pool.bypass'),
  publication:msg('pool.publication'),
  pending:msg('pool.pending'),
  convert:msg('pool.convert'),
  stale:msg('pool.stale'),
  refresh:msg('pool.refresh'),
  offline:msg('pool.offline'),
  busy:msg('pool.busy'),
  invalid:msg('pool.invalid'),
  capacity:msg('pool.capacity'),
  protected:msg('pool.protected'),
  same:msg('pool.same'),
  mismatch:msg('pool.mismatch'),
};
const el=(tag,text,cls)=>{
  const n=document.createElement(tag);
  if(text!=null)n.textContent=text;
  if(cls)n.className=cls;
  return n;
};
function button(title,run,cls){
  const b=el('button',title,cls);b.type='button';b.onclick=run;return b;
}
function picker(title,values,chosen){
  const select=el('select');
  select.setAttribute('aria-label',title);
  for(const [id,label] of values)select.add(new Option(label,id));
  if(chosen!=null)select.value=chosen;
  return select;
}
function box(label,checked,onchange){
  const l=el('label'),c=el('input');
  c.type='checkbox';c.checked=checked;c.onchange=()=>onchange(c.checked);
  l.append(c,label);return l;
}
const choices=keys=>keys.map(k=>[k,t[k]]);
const date=at=>new Date(at).toLocaleString(locale,{hour12:false});
const errors={POOL_OFFLINE:t.offline,POOL_STALE:t.stale,POOL_BUSY:t.busy,POOL_PROTECTED:t.protected,
  POOL_CAPACITY:t.capacity,POOL_UNCHANGED:t.same,POOL_REPLACE:t.mismatch};
const unique=items=>[...new Set(items.filter(Boolean))].sort();
export function openPool(scope,json,initial,onChange,options){
  const chain=scope==='chain',url='/api/pool?scope='+scope;
  const dialog=el('dialog',null,'pool-dialog'),head=el('header'),body=el('div',t.loading,'pool-body');
  const foot=el('footer'),error=el('div',null,'pool-error'),impact=el('div',null,'pool-impact');
  const history=button(t.history,showHistory,'pool-history');
  head.append(el('h2',t[scope]),history);history.disabled=true;
  dialog.setAttribute('aria-label',t[scope]);error.setAttribute('role','alert');impact.setAttribute('role','status');
  dialog.append(head,body,impact,error,foot);document.body.append(dialog);dialog.showModal();
  let data,d,nodes,backs,queue,exit=options.back||'',steps=[],selected=new Set(),drag,revision=0,timer,saving=false;
  let query='',region='',source='',filter='',view='',historyOpen=false,limit=[80,80];
  let period=options.period||'6h',conditions={...emptyFilter(),days:savedFilter(scope).days};
  const excellent=savedFilter('excellent');
  let quick='',sort='',dir=1,live,past,speeds,stale=false,failed=false,waiting=false;
  let fetcher,refreshTimer,redraw,statBar,detail,metricRows=new Map(),focusSelection=false;
  const selectedGroups=new Map();
  const targets=new Map();
  const periodLabel=()=>periods.find(([key])=>key===period)[1];
  const performanceFor=id=>{
    if(!metricRows.has(id)){
      const f=id.split('::')[0];
      metricRows.set(id,insight({scope,id,key:chain?targets.get(id):f,front:nodes.get(f),
        current:original.has(id),live,past,speeds}));
    }
    return metricRows.get(id);
  };
  function updateStats(){
    if(!statBar)return;
    const stamp=live?new Date(live.at).toLocaleTimeString(locale,{hour12:false}):'';
    statBar.textContent=[chain?t.actual:'',msg('pool.summary',{period:periodLabel(),days:conditions.days}),
      stale?msg('pool.staleData'):failed?msg('pool.failedData'):waiting?msg('pool.pendingData'):stamp].filter(Boolean).join(' · ');
    statBar.classList.toggle('pool-warning',failed||stale);
  }
  function stopMetrics(){
    clearTimeout(refreshTimer);fetcher?.abort();
  }
  function autoRefresh(){
    if(!document.hidden&&dialog.open&&!saving&&!historyOpen&&!detail&&!drag&&!options.paused()&&!selected.size){
      void loadMetrics(true);
    }else if(dialog.open)refreshTimer=setTimeout(autoRefresh,15000);
  }
  const historyCache=new Map();
  let speedFailed=false,historyFailed=false;
  async function loadMetrics(force=false){
    stopMetrics();
    const {signal}=fetcher=new AbortController();
    const params=new URLSearchParams({scope,window:period,back:exit});
    const loadPast=!chain||exit&&!backs.get(exit)?.missing;
    const cached=historyCache.get(String(params));
    const recent=value=>!force&&value&&Date.now()-value<60000;
    waiting=true;failed=stale=speedFailed=historyFailed=false;updateStats();
    const report=recent(live?.at)?Promise.resolve(live):options.snapshot(scope,period,signal).then(scoreIndex);
    const quality=recent(speeds?.now)?Promise.resolve(speeds):options.quality(conditions.days).then(speedIndex);
    const history=!loadPast?Promise.resolve({basis:data.basis,rows:[]}):recent(cached?.now)?
      Promise.resolve(cached):json('/api/pool-history?'+params,undefined,signal);
    const active=Promise.allSettled([report,quality]).then(([snapshot,downloads])=>{
      if(signal.aborted||!dialog.open)return;
      live=snapshot.value;speeds=downloads.value;
      speedFailed=downloads.status==='rejected';
      stale=!!live&&(chain?live.batchId!==data.batchId:live.scores.size!==original.size||
        [...original].some(k=>!live.scores.has(k)||nodes.get(k)?.configVersion&&
          live.scores.get(k).configVersion!==nodes.get(k).configVersion));
      if(stale)live=null;
      // Don't hold the active pane behind a long cold read of inactive history.
      if(!force&&live&&!past&&!quick&&!sort&&!conditions.conditions.length){
        metricRows.clear();requestAnimationFrame(()=>{
          if(waiting&&!signal.aborted&&!historyOpen&&!drag)redraw?.();
        });
      }
    });
    const [result]=await Promise.allSettled([history,active]);
    if(signal.aborted||!dialog.open)return;
    waiting=false;historyFailed=result.status==='rejected';
    failed=!live||historyFailed||speedFailed;
    stale||=!!result.value&&result.value.basis!==data.basis;
    if(stale){past=live=speeds=null;historyCache.clear();}
    else if(result.value){
      if(historyCache.size>=4)historyCache.delete(historyCache.keys().next().value);
      historyCache.set(String(params),result.value);
      past=new Map(result.value.rows.map(n=>[n.id,n]));
    }else past=null;
    metricRows.clear();updateStats();
    if(!historyOpen&&!drag)redraw?.();
    if(!stale)refreshTimer=setTimeout(autoRefresh,60000);
  }
  function popup(title){
    const panel=detail=el('dialog',null,'pool-popup');
    const header=el('header'),close=button('×',()=>panel.close());
    close.setAttribute('aria-label',t.cancel);
    header.append(el('h2',title),close);
    panel.setAttribute('aria-label',title);
    panel.append(header);dialog.append(panel);
    panel.onclose=()=>{panel.remove();detail=null;};
    panel.showModal();
    return panel;
  }
  function inspect(id,title){
    const panel=popup(chain?name(id):title),row=performanceFor(id);
    performanceDetails(panel,row,chain?t.actual:msg('workspace.singleHopMonitoring'),periodLabel(),conditions.days);
    if(!chain)return;
    const f=nodes.get(id.split('::')[0]);
    if(!f)return;
    const key=f.ordinaryKey??f.key;
    const ref=el('details',null,'pool-reference');
    ref.append(el('summary',msg('pool.reference')));
    panel.append(ref);
    ref.ontoggle=async()=>{
      if(!ref.open||ref.childElementCount>1)return;
      const note=el('p',t.loading);ref.append(note);
      try{
        const single=scoreIndex(await options.snapshot('ordinary',period,fetcher.signal));
        if(!panel.open)return;
        const score=single.scores.get(key);
        const reference=insight({scope:'ordinary',key,front:score??single.queue.get(key),current:!!score,live:single,speeds});
        note.remove();
        performanceDetails(ref,reference,msg('pool.reference'),periodLabel(),conditions.days);
      }catch{note.textContent=msg('pool.failedData');}
    };
  }
  function filters(){
    const panel=popup(t.filters),tools=el('div',null,'pool-options'),advanced=el('div');
    const field=(title,items,value)=>{
      const label=el('label',title),pick=picker(title,items,value);
      label.append(pick);tools.append(label);return pick;
    };
    const windowPick=field(msg('pool.clockWindow'),periods,period);
    windowPick.title=msg('pool.clockHint');
    const preset=field(msg('pool.quick'),quickOptions,quick);
    const order=field(msg('pool.sort'),sortOptions,sort);
    const direction=field(msg('pool.direction'),[['1',msg('pool.asc')],['-1',msg('pool.desc')]],dir);
    order.onchange=()=>{direction.value=['availability','avg','coverage','tests','samples','successRate','lastAt','downloadScore'].includes(order.value)?'-1':'1';};
    const by=key=>unique(data.nodes.map(n=>n[key])).map(v=>[v,v]);
    const origin=field(msg('node_filter.source'),[['',t.source],...by('sourceName')],source);
    const area=field(msg('node_filter.region'),[['',t.regions],...by('region')],region);
    const status=field(msg('presentation.status'),[['',t.all],...choices(['pinned','free','available','paused','excluded','missing'])],filter);
    const editor=filterEditor(advanced,{scope:'pool',value:conditions,ip:options.ip,
      available:key=>data.nodes.map(n=>performanceFor(idFor(n.key)).values[key]),onChange:syncDays});
    function syncDays(){
      const fixed=['excellent','poor'].includes(preset.value)&&needsDownloads(excellent);
      const control=advanced.querySelector('.filter-bar:last-of-type select');
      if(control){control.disabled=fixed;control.value=String(fixed?excellent.days:editor.get().days);}
    }
    preset.onchange=syncDays;syncDays();
    const apply=clear=>{
      const next=clear?emptyFilter():editor.get();
      quick=clear?'':preset.value;sort=clear?'':order.value;dir=Number(direction.value);
      source=clear?'':origin.value;region=clear?'':area.value;filter=clear?'':status.value;
      if(clear){query='';view='';focusSelection=false;}
      const nextPeriod=clear?options.period||'6h':windowPick.value;
      if(['excellent','poor'].includes(quick)&&needsDownloads(excellent))next.days=excellent.days;
      if(nextPeriod!==period){live=past=null;period=nextPeriod;}
      if(next.days!==conditions.days)speeds=null;
      conditions=next;metricRows.clear();
      panel.close();limit=[80,80];render();
      if(!live||!past||!speeds||failed)void loadMetrics();
    };
    const actions=el('footer');
    actions.append(button(msg('pool.resetView'),()=>apply(true)),button(t.applyNow,()=>apply(false),'pool-primary'));
    panel.append(tools,advanced,el('small',msg('pool.scopeHint')),actions);
  }
  const preference='network-monitor-pin-on-add:'+scope;
  let pinOnAdd=false;
  try{pinOnAdd=localStorage.getItem(preference)==='true';}catch{/* Storage is optional. */}
  function setPinOnAdd(value){
    pinOnAdd=value;
    try{localStorage.setItem(preference,String(value));}
    catch{error.textContent=msg('pool.sessionOnly');}
  }
  function star(pinned,label,run){
    const b=button(pinned?'★':'☆',run,'pool-star');
    b.title=label;b.setAttribute('aria-label',label);b.setAttribute('aria-pressed',String(pinned));
    return b;
  }
  const idFor=(key,b=exit)=>chain?key+'::'+b:key;
  const available=id=>{
    const [f,b]=id.split('::');
    return nodes.has(f)&&(!chain||backs.has(b)&&!backs.get(b).missing);
  };
  const name=id=>{
    const [f,b]=id.split('::');
    return available(id)?nodes.get(f).name+(chain?' → '+backs.get(b).name:''):d.holds.get(id)?.name??id;
  };
  const env=()=>({name,available,backs:chain?backs:null,now:Date.now()});
  const kind=id=>d.holds.get(id)?.kind??(d.omit.has(id)?'excluded':'');
  const blocked=id=>kind(id)&&kind(id)!=='removed';
  const left=()=>[...selected].filter(id=>d.members.has(id));
  const right=()=>[...selected].filter(id=>!d.members.has(id));
  const reset=()=>{selected.clear();limit=[80,80];};
  const request=()=>({action:'edit',basis:data.basis,steps});
  const fail=e=>error.replaceChildren(el('span',errors[e.message]??t.invalid),button(t.refresh,()=>load([])));
  async function load(keys,saved=false){
    revision++;clearTimeout(timer);stopMetrics();steps=[];reset();historyOpen=false;error.replaceChildren();
    selectedGroups.clear();targets.clear();historyCache.clear();metricRows.clear();live=past=speeds=null;
    try{
      data=await json(url);
      nodes=new Map(data.nodes.map(n=>[n.key,n]));
      backs=new Map(data.backs.map(n=>[n.key,n]));
      queue=new Map(data.queue.map((k,i)=>[k,i+1]));
      d=draftOf(data);original=new Set(data.members);
      for(const id of [...d.holds.keys(),...d.omit])if(chain){
        const b=id.split('::')[1];
        if(!backs.has(b))backs.set(b,{name:t.missing+' · '+b.slice(-6),missing:true});
      }
      const current=new Map(data.current);
      for(const [key,id] of current)targets.set(id,key);
      const ids=keys.map(k=>current.get(k)??k);
      if(chain)exit=ids.find(k=>k.includes('::'))?.split('::')[1]??ids.find(k=>backs.has(k))??
        (backs.has(exit)?exit:data.members[0]?.split('::')[1]??backs.keys().next().value??'');
      for(const k of ids){
        const id=chain&&nodes.has(k)&&exit?idFor(k):k;
        if(!d.members.has(id)&&!available(id))continue;
        const b=chain?id.split('::')[1]:'';
        if(!selectedGroups.has(b))selectedGroups.set(b,new Set());
        selectedGroups.get(b).add(id);
      }
      selected=selectedGroups.get(exit)??new Set();
      focusSelection=selected.size>0;
      if(saved){view='';query='';source='';region='';filter='';quick=sort='';conditions=emptyFilter();}
      history.disabled=false;waiting=true;render();void loadMetrics();
      if(saved)impact.prepend(el('strong',t.saved+' · '));
    }catch(e){fail(e);}
  }
  function change(step,focus){
    if(saving)return;
    try{
      // Capture the choice once so undo and server replay use the same intent.
      if(step.action==='add')step={...step,pin:pinOnAdd};
      applyStep(d,step,env());
      const positions=[...body.querySelectorAll('.pool-list')].map(n=>n.scrollTop);
      steps.push(step);
      if(step.action==='add'){
        selected=new Set(step.ids);selectedGroups.set(exit,selected);focusSelection=false;
        if(filter===(step.pin?'free':'pinned'))filter='';
      }else if(!['pin','unpin','exit'].includes(step.action)){
        selected.clear();focusSelection=false;
      }
      render(focus);preview();
      body.querySelectorAll('.pool-list').forEach((n,i)=>n.scrollTop=positions[i]??0);
    }catch(e){replay();fail(e);}
  }
  function replay(){
    d=draftOf(data);
    for(const step of steps)applyStep(d,step,env());
    reset();focusSelection=false;render();preview();
  }
  function undo(){
    if(!steps.length||saving)return;
    steps.pop();historyOpen=false;replay();
  }
  const onKey=e=>{
    if(!detail&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!e.shiftKey&&
      !(e.target.matches('input[type=search],input[type=text]')&&e.target.value)){
      e.preventDefault();undo();
    }
  };
  document.addEventListener('keydown',onKey);
  dialog.oncancel=e=>{if(saving)e.preventDefault();};
  dialog.onclose=()=>{stopMetrics();document.removeEventListener('keydown',onKey);clearTimeout(timer);revision++;dialog.remove();options.closed();};
  function pinsUnchanged(){
    const same=(set,ids)=>set.size===ids.length&&ids.every(id=>set.has(id));
    return d.mode===data.mode&&steps.every(s=>['pin','unpin','exit'].includes(s.action))&&
      same(d.pins,data.pins)&&same(d.exits,data.exits);
  }
  function preview(){
    const id=++revision;
    clearTimeout(timer);error.replaceChildren();
    if(!steps.length||pinsUnchanged())return;
    timer=setTimeout(async()=>{
      try{
        const plan=await json(url,request());
        if(id!==revision)return;
        const notes=plan.warnings.map(k=>t[k]).filter(Boolean);
        if(notes.length){
          const info=el('details');
          info.append(el('summary',t.impact+' · '+notes.length),...notes.map(n=>el('p',n)));
          impact.append(info);
        }
      }catch(e){if(id===revision)fail(e);}
    },160);
  }
  async function save(restore=false){
    if(saving)return;
    saving=true;dialog.setAttribute('aria-busy','true');body.inert=foot.inert=history.disabled=true;
    revision++;clearTimeout(timer);
    try{
      const input=restore?{action:'undo',id:data.undo,basis:data.basis}:request();
      const {at,token}=await json(url,input);
      await json(url,{...input,at,token});
      onChange();await load([],true);
    }catch(e){fail(e);}
    finally{saving=false;body.inert=foot.inert=history.disabled=false;dialog.removeAttribute('aria-busy');}
  }
  function showHistory(){
    historyOpen=!historyOpen;render();
    if(!historyOpen&&steps.length)preview();
  }
  function render(focus){
    body.replaceChildren();impact.replaceChildren();foot.replaceChildren();
    history.textContent=historyOpen?t.back:t.history;
    const cancel=button(t.cancel,()=>dialog.close());
    if(historyOpen){
      const list=el('div',null,'pool-log');
      if(!data.events.length)list.append(el('p',t.empty));
      for(const ev of data.events){
        const item=el('details');
        item.append(el('summary',date(ev.at)+' · '+(t[ev.action]??t.edit)+'  +'+ev.added+'  −'+ev.removed),
          el('p',t[ev.mode]+' · '+t.members+' '+ev.size+' · '+t.pinned+' '+ev.pins),
          el('p',(ev.changes??[]).map(({action,count})=>(t[action]??t.advance)+(count?' '+count:'')).join(' · ')),
          el('p',ev.selected.map(n=>n.name).join(' · ')+(ev.total>ev.selected.length?' …':'')));
        list.append(item);
      }
      body.append(list);foot.append(button(t.back,showHistory));
      if(data.undo&&!steps.length)foot.append(button(t.undoSaved,()=>save(true),'pool-primary'));
      return;
    }
    const toolbar=el('div',null,'pool-tools'),search=el('input');
    search.type='search';search.placeholder=t.search;search.value=query;search.setAttribute('aria-label',t.search);
    search.oninput=()=>{query=search.value;focusSelection=false;reset();draw();};
    if(chain){
      const counts=new Map();
      for(const id of d.members){const k=id.split('::')[1];counts.set(k,(counts.get(k)??0)+1);}
      const options=[...backs].map(([k,n])=>[k,(k!==exit&&d.exits.has(k)?'★ ':'')+n.name+' · '+(counts.get(k)??0)+
        (k!==exit&&selectedGroups.get(k)?.size?'  ✓ '+selectedGroups.get(k).size:'')]);
      const group=picker(t.chooseBack,options,exit);
      group.className='pool-exit';group.onchange=()=>{
        selectedGroups.set(exit,selected);exit=group.value;selected=selectedGroups.get(exit)??new Set();
        past=null;metricRows.clear();focusSelection=selected.size>0;limit=[80,80];waiting=true;render();void loadMetrics();
      };
      const fixed=d.exits.has(exit);
      const toggle=star(fixed,fixed?msg('pool.unpinExit'):t.fixedExit,
        ()=>change({action:'exit',key:exit,fixed:!fixed},'exit'));
      toggle.classList.add('pool-exit-star');
      toggle.disabled=!exit||backs.get(exit)?.missing||!fixed&&!counts.has(exit);
      if(toggle.disabled)toggle.title=msg('pool.emptyExit');
      toolbar.append(group,toggle);
    }
    const active=!!(source||region||filter||quick||sort||conditions.conditions.length);
    toolbar.append(search,button(t.filters+(active?' •':''),filters,'pool-filter'+(active?' pool-on':'')));
    const strip=el('div',null,'pool-strip');
    statBar=button('',()=>loadMetrics(true),'pool-stamp');statBar.title=msg('pool.refreshStats');updateStats();
    strip.append(statBar,el('span',msg('pool.detailsHint')));
    if(quick)strip.append(button(quickOptions.find(([k])=>k===quick)[1]+' ×',()=>{quick='';render();},'pool-on'));
    body.append(toolbar,strip);
    const board=el('div',null,'pool-board'),actions=el('div',null,'pool-actions');
    const lists=[0,1].map(()=>el('section',null,'pool-pane'));
    const arrows=el('div',null,'pool-arrows');
    board.append(lists[0],arrows,lists[1]);body.append(board,actions);
    const mode=picker(t.mode,choices(['mixed','auto','manual']),d.mode);
    mode.onchange=()=>change({action:'mode',mode:mode.value});
    mode.title=t[d.mode==='auto'?'automaticHint':d.mode+'Hint'];
    const back=button('↶ '+t.undo,undo,'pool-undo');back.disabled=!steps.length;back.title='Ctrl+Z';
    const unchanged=steps.length>0&&pinsUnchanged();
    const submit=button(t.save,()=>save(),'pool-primary');submit.disabled=!steps.length||unchanged;
    foot.append(mode,back,cancel,submit);
    const added=[...d.members].filter(k=>!original.has(k)).length;
    const removed=original.size+added-d.members.size;
    impact.append(el('span',t.net+' '+d.members.size+' · '+t.pinned+' '+d.pins.size+
      (unchanged?' · '+t.same:steps.length?'　+'+added+'  −'+removed+' · '+steps.length+' '+t.steps:'')));
    if(d.mode!==data.mode)impact.append(el('small',mode.title));
    if(d.members.size>120)impact.append(el('small',t.loadHint));
    const adv=el('details',null,'pool-extra'),row=el('div',null,'pool-tools');
    const preferenceBox=box(msg('pool.pinOnAdd'),pinOnAdd,setPinOnAdd);
    preferenceBox.className='pool-pin-preference';
    adv.append(el('summary',t.advance),row);row.append(preferenceBox);body.append(adv);
    if(chain&&exit&&!backs.get(exit)?.missing){
      const copy=picker(t.copy,[['',t.copy],...[...backs].filter(([k,n])=>k!==exit&&!n.missing).map(([k,n])=>[k,n.name])],'');
      copy.title=t.copyHint;
      copy.onchange=()=>{
        const dest=copy.value;if(!dest)return;
        const ids=[...d.members].filter(id=>id.endsWith('::'+exit)).map(id=>idFor(id.split('::')[0],dest))
          .filter(id=>!d.members.has(id)&&!blocked(id));
        if(!ids.length){copy.value='';error.textContent=t.noCopy;return;}
        selectedGroups.set(exit,selected);exit=dest;selected=selectedGroups.get(exit)??new Set();
        past=null;metricRows.clear();waiting=true;change({action:'add',ids});void loadMetrics();
      };
      const follow=picker(msg('tree_ui.followClient'),[['manual',msg('tree_ui.doNotFollow')],['verge','Clash Verge'],['flclash','FlClash']],d.client);
      const group=el('input');group.type='text';group.placeholder=msg('workspace.followPolicyGroup');group.value=d.followGroup;group.maxLength=256;group.hidden=d.client==='manual';
      follow.onchange=()=>change({action:'follow',client:follow.value,followGroup:''});
      group.onchange=()=>change({action:'follow',client:d.client,followGroup:group.value});
      row.append(copy,follow,group);
    }
    function draw(){
      const all=new Set([...nodes.keys()].map(k=>idFor(k)));
      for(const id of [...d.holds.keys(),...d.omit])if(!chain||id.endsWith('::'+exit))all.add(id);
      const rows=[[],[]],needle=query.trim().toLocaleLowerCase();
      for(const id of all){
        if(chain&&!exit)break;
        if(focusSelection&&!selected.has(id))continue;
        const f=id.split('::')[0],n=nodes.get(f),member=d.members.has(id);
        if(!member&&backs.get(exit)?.missing&&!blocked(id))continue;
        if(source&&n?.sourceName!==source||region&&n?.region!==region)continue;
        if(needle&&![n?.name??name(id),n?.sourceName,n?.region,n?.protocol].join(' ').toLocaleLowerCase().includes(needle))continue;
        if(member){
          if(filter==='pinned'&&!d.pins.has(id)||filter==='free'&&d.pins.has(id))continue;
        }else{
          if(view==='queue'&&(!queue.has(f)||blocked(id))||view==='holds'&&!blocked(id))continue;
          if(filter==='available'&&blocked(id)||['paused','excluded','missing'].includes(filter)&&kind(id)!==filter)continue;
        }
        if((quick||conditions.conditions.length)&&
          (waiting||stale||(!live&&original.has(id))||(historyFailed&&!original.has(id))||
            speedFailed&&(needsDownloads(conditions)||['slow','none'].includes(quick)||
              ['excellent','poor'].includes(quick)&&needsDownloads(excellent))||
            !matches(performanceFor(id),quick,conditions,excellent)))continue;
        rows[+!member].push(id);
      }
      if(view==='queue')rows[1].sort((a,b)=>queue.get(a.split('::')[0])-queue.get(b.split('::')[0]));
      if(sort)for(const list of rows)list.sort((a,b)=>compareRows(performanceFor(a),performanceFor(b),sort,dir));
      const visible=new Set(rows.flat());
      const move=(side,ids)=>{if(ids.length)change({action:side?'add':'remove',ids});};
      function controls(){
        const a=left().filter(id=>visible.has(id)),b=right().filter(id=>visible.has(id)),ready=b.filter(k=>!blocked(k)),held=b.filter(blocked);
        const add=button('←',()=>move(1,ready),'pool-add'),out=button('→',()=>move(0,a),'pool-remove');
        for(const [btn,label,count] of [[add,t.add,ready.length],[out,t.remove,a.length]]){
          btn.title=label;btn.disabled=!count;btn.setAttribute('aria-label',label);
        }
        arrows.replaceChildren(add,out);actions.replaceChildren();
        const free=a.filter(id=>!d.pins.has(id)),fixed=a.filter(id=>d.pins.has(id));
        const mixed=free.length&&fixed.length;
        const pinAction=(action,label,ids)=>{
          const btn=button(label,()=>change({action,ids},'batch'),'pool-'+action);
          btn.disabled=!ids.length;actions.append(btn);
        };
        if(free.length||!fixed.length)pinAction('pin','★ '+(mixed?msg('pool.pinAll'):t.pin),free);
        if(fixed.length)pinAction('unpin','☆ '+(mixed?msg('pool.unpinAll'):t.unpin),fixed);
        if(!selected.size&&!focusSelection)return;
        const shown=a.length+b.length;
        actions.append(button(msg('pool.nSelected',{count:shown})+(selected.size>shown?' / '+selected.size:'')+' ×',()=>{focusSelection=false;reset();draw();}));
        actions.append(button(focusSelection?msg('pool.showAll'):msg('pool.activeView'),()=>{focusSelection=!focusSelection;draw();},focusSelection?'pool-on':''));
        if(!shown)return;
        const commands=[['',t.moreActions]];
        if(a.length)commands.push(['pause',t.pause]);
        const restorable=held.filter(k=>!d.holds.get(k)?.reserve||available(k));
        if(restorable.length)commands.push(['restore',t.restore]);
        if([...a,...b].some(k=>kind(k)!=='excluded'))commands.push(['exclude',t.exclude]);
        const menu=picker(t.moreActions,commands,'');
        menu.onchange=()=>{
          const action=menu.value;
          if(!action)return;
          if(action==='pause'){
            const minutes=el('input');minutes.type='number';minutes.min=1;minutes.max=525600;minutes.required=true;minutes.value=60;
            minutes.setAttribute('aria-label',t.minutes);
            actions.replaceChildren(minutes,el('span',t.minutes),button(t.applyNow,()=>{
              if(minutes.reportValidity())change({action,ids:a,minutes:minutes.valueAsNumber});
            }),button('×',controls));
          }else change({action,ids:action==='restore'?restorable:action==='exclude'?[...a,...b]:a});
        };
        actions.append(menu);
      }
      for(const side of [0,1]){
        const ids=rows[side],pane=lists[side],bar=el('div',null,'pool-bar'),list=el('div',null,'pool-list');
        const top=pane.querySelector('.pool-list')?.scrollTop??0;
        const select=el('input');select.type='checkbox';select.title=t.select;select.setAttribute('aria-label',t.select);
        const update=()=>{
          const n=ids.reduce((count,id)=>count+selected.has(id),0);
          select.checked=!!n&&n===ids.length;select.indeterminate=!!n&&n<ids.length;
        };
        select.onchange=()=>{for(const k of ids)if(select.checked)selected.add(k);else selected.delete(k);draw();};
        bar.append(select);
        if(side){
          const pick=picker(t.stock,[['',t.allStock],['queue',t.queue],['holds',t.holds]],view);
          pick.onchange=()=>{view=pick.value;focusSelection=false;reset();draw();};bar.append(pick);
        }else bar.append(el('strong',t.members));
        bar.append(el('b',ids.length));pane.replaceChildren(bar,list);
        for(const id of ids.slice(0,limit[side])){
          const f=id.split('::')[0],n=nodes.get(f),h=d.holds.get(id),title=n?.name??name(id);
          const row=box('',selected.has(id),checked=>{if(checked)selected.add(id);else selected.delete(id);update();controls();});
          const info=el('span'),tag=blocked(id)?t[kind(id)]+' · ':'';
          const sub=[side&&queue.has(f)&&!blocked(id)?'#'+queue.get(f):'',n?.sourceName,n?.region,h?.until?date(h.until):''].filter(Boolean).join(' · ');
          row.title=title+' · '+sub;info.append(el('strong',tag+title),el('small',sub));row.append(info);
          row.draggable=!blocked(id);
          row.ondragstart=e=>{
            drag={side,ids:selected.has(id)?(side?right():left()).filter(k=>visible.has(k)&&!blocked(k)):[id]};
            e.dataTransfer.setData('text/plain',title);e.dataTransfer.effectAllowed='move';
          };
          row.ondragend=()=>{drag=null;if(!waiting&&list.querySelector('.pool-metrics:disabled'))draw();};
          const line=el('div',null,'pool-line');
          const pending=waiting&&!(original.has(id)?live:past);
          const unavailable=stale||(!waiting&&(original.has(id)?!live:historyFailed));
          line.append(row);
          if(!side){
            const pinned=d.pins.has(id),action=pinned?'unpin':'pin';
            const toggle=star(pinned,t[action]+' · '+title,()=>change({action,ids:[id]},{id}));
            line.append(toggle);
            if(focus?.id===id)focus=toggle;
          }
          line.append(summaryButton(performanceFor(id),title,()=>inspect(id,title),pending,unavailable));
          list.append(line);
        }
        if(!ids.length)list.append(el('p',side||needle||active||focusSelection?t.none:t.emptyLeft));
        if(ids.length>limit[side])list.append(button(t.larger,()=>{limit[side]+=80;draw();}));
        pane.ondragover=e=>{if(drag&&drag.side!==side){e.preventDefault();pane.classList.add('pool-drop');}};
        pane.ondragleave=()=>pane.classList.remove('pool-drop');
        pane.ondrop=e=>{
          e.preventDefault();pane.classList.remove('pool-drop');
          if(drag&&drag.side!==side)move(drag.side,drag.ids);
          drag=null;
        };
        list.scrollTop=top;update();
      }
      controls();
    }
    redraw=draw;draw();
    if(focus==='batch')focus=actions.querySelector('.pool-pin:enabled,.pool-unpin:enabled');
    if(focus==='exit')focus=toolbar.querySelector('.pool-exit-star');
    if(focus instanceof HTMLElement)focus.focus({preventScroll:true});
    focus=null;
  }
  let original=new Set();
  load(initial);
}
