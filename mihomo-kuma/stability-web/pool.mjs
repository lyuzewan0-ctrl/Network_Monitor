import {msg,locale} from './i18n.mjs';
const t={
  dependency:msg('pool.dependency'),
  groupChange:msg('pool.groupChange'),
  resumeRotation:msg('pool.resumeRotation'),
  options:msg('pool.options'),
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
  noResults:msg('pool.noResults'),
  empty:msg('pool.empty'),
  next:msg('pool.next'),
  apply:msg('pool.apply'),
  back:msg('pool.back'),
  close:msg('pool.close'),
  loading:msg('pool.loading'),
  updated:msg('pool.updated'),
  added:msg('pool.added'),
  removed:msg('pool.removed'),
  selected:msg('pool.selected'),
  paused:msg('pool.paused'),
  excluded:msg('pool.excluded'),
  missing:msg('pool.missing'),
  minutes:msg('pool.minutes'),
  pauseHint:msg('pool.pauseHint'),
  excludeHint:msg('pool.excludeHint'),
  restoreHint:msg('pool.restoreHint'),
  expand:msg('pool.expand'),
  worst:msg('pool.worst'),
  choose:msg('pool.choose'),
  strategy:msg('pool.strategy'),
  replace:msg('pool.replace'),
  alsoPin:msg('pool.alsoPin'),
  shrink:msg('pool.shrink'),
  fill:msg('pool.fill'),
  leave:msg('pool.leave'),
  onRemove:msg('pool.onRemove'),
  removedHint:msg('pool.removedHint'),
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
  exitHint:msg('pool.exitHint'),
  more:msg('pool.more'),
  applyMode:msg('pool.applyMode'),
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
function listNames(title,items){
  const wrap=el('div',null,'pool-names');
  if(items.length)wrap.append(el('strong',title+' · '+items.length),el('p',items.join(' · ')));
  return wrap;
}

export function openPool(scope,json,initial,onChange){
  const chain=scope==='chain',url='/api/pool?scope='+scope;
  const dialog=el('dialog',null,'pool-dialog'),head=el('header'),body=el('div',null,'pool-body');
  const title=el('h2',t[scope]),close=button('×',()=>dialog.close(),'pool-x');
  title.id='pool-title';dialog.setAttribute('aria-labelledby',title.id);
  close.setAttribute('aria-label',t.close);head.append(title,close);
  const foot=el('footer'),error=el('div',null,'pool-error');error.setAttribute('role','alert');
  dialog.append(head,body,error,foot);document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();dialog.showModal();
  let data,nodes,backs,selected=new Set(),page='members',exit='',query='',source='',region='',status='';
  const reset=()=>{body.replaceChildren();foot.replaceChildren();error.replaceChildren();body.scrollTop=0;};
  const name=id=>{
    const [f,b]=id.split('::');
    if(!nodes.has(f)||chain&&!backs.has(b))return data.holds[id]?.name??id;
    return nodes.get(f).label+(chain?' → '+backs.get(b).label:'');
  };
  const inactive=id=>Object.hasOwn(data.holds,id)||data.omit.some(([b,f])=>id===f+'::'+b);
  function fail(e){
    error.replaceChildren(el('span',errors[e.message]??t.invalid),button(t.refresh,()=>load([])));
  }
  async function load(keys){
    reset();body.append(el('p',t.loading));
    try{
      data=await json(url);
      if(!dialog.open)return;
      for(const items of [data.nodes,data.backs]){
        const counts=new Map();
        for(const n of items)counts.set(n.name,(counts.get(n.name)??0)+1);
        for(const n of items)n.label=counts.get(n.name)>1?n.name+' · '+n.key.slice(-6):n.name;
      }
      nodes=new Map(data.nodes.map(n=>[n.key,n]));backs=new Map(data.backs.map(n=>[n.key,n]));
      const paths=new Map(data.current);
      exit=data.backs[0]?.key??'';
      const matches=[...keys].map(k=>chain?paths.get(k):k).filter(k=>k&&!inactive(k)&&(data.members.includes(k)||nodes.has(k)));
      page=matches.length&&matches.every(k=>!data.members.includes(k))?'stock':'members';
      selected=new Set(matches.filter(k=>data.members.includes(k)===(page==='members')));
      if(!data.members.length&&!selected.size)page='stock';
      query=source=region=status='';
      home();
    }catch(e){reset();fail(e);}
  }
  function home(){
    reset();
    const reserved=data.reserved;
    const summary=el('div',null,'pool-line');
    summary.append(el('span',msg('pool.count',{size:data.members.length,capacity:data.capacity,pins:data.pins.length,reserved})),
      button(t[data.mode]+' ›',modePage,'pool-link'));
    const tabs=el('div',null,'pool-tabs');
    for(const key of ['members','stock','holds','history']){
      const tab=button(t[key],()=>{
        if(page!==key){selected.clear();query=source=region=status='';page=key;home();}
      });
      tab.setAttribute('aria-pressed',String(page===key));tabs.append(tab);
    }
    body.append(summary,tabs);
    if(page==='history'){
      if(!data.events.length)body.append(el('p',t.empty));
      for(const e of data.events){
        const row=el('details');
        row.append(el('summary',date(e.at)+' · '+t[e.action]+' · '+t[e.mode]),
          el('p',msg('pool.caps',{before:e.from,after:e.capacity,size:e.size,pins:e.pins})),
          listNames(t.selected,e.selected.map(n=>n.name)),listNames(t.added,e.added),listNames(t.removed,e.removed));
        body.append(row);
      }
      if(data.undo)foot.append(button(t.undo,()=>preview({action:'undo',id:data.undo},home)));
      return;
    }
    if(chain&&page==='stock'){
      const back=picker(t.chooseBack,data.backs.map(b=>[b.key,b.label+' · '+(b.sourceName??'')]),exit);
      back.onchange=()=>{exit=back.value;render();};
      body.append(el('small',t.exitHint),back);
    }
    const filters=el('div',null,'pool-filters');
    const search=el('input');search.type='search';search.placeholder=t.search;search.value=query;
    search.setAttribute('aria-label',t.search);
    search.oninput=()=>{query=search.value;render();};
    filters.append(search);
    const filter=(title,values,v,set)=>{
      if(!values.length)return;
      const select=picker(title,[['',title],...values],v);
      select.onchange=()=>{set(select.value);render();};filters.append(select);
    };
    const options=key=>unique(data.nodes.map(n=>n[key])).map(v=>[v,v]);
    filter(t.source,options('sourceName'),source,v=>source=v);
    if(!chain)filter(t.regions,options('region'),region,v=>region=v);
    if(page==='members')filter(t.all,choices(['pinned','free']),status,v=>status=v);
    const bar=el('div',null,'pool-line'),list=el('div',null,'pool-list');
    body.append(filters,bar,list);
    let limit=100;
    function render(){
      const ids=page==='members'?data.members:page==='holds'?
        [...new Set([...Object.keys(data.holds),...data.omit.map(([b,f])=>f+'::'+b)])]:
        chain&&!exit?[]:data.nodes.map(n=>chain?n.key+'::'+exit:n.key).filter(id=>!inactive(id)&&!data.members.includes(id));
      const words=query.toLowerCase().trim().split(/\s+/);
      const rows=ids.filter(id=>{
        const [f,b]=id.split('::'),n=nodes.get(f);
        const text=[name(id),n?.sourceName,n?.region,backs.get(b)?.sourceName].join(' ').toLowerCase();
        return words.every(word=>text.includes(word))&&(!source||n?.sourceName===source)&&(!region||n?.region===region)&&
          (!status||data.pins.includes(id)===(status==='pinned'));
      });
      const set=(id,value)=>value?selected.add(id):selected.delete(id);
      function controls(){
        const all=box(t.select+' · '+rows.length,rows.length>0&&rows.every(id=>selected.has(id)),v=>{
          for(const id of rows)set(id,v);render();
        });
        all.firstChild.indeterminate=!all.firstChild.checked&&rows.some(id=>selected.has(id));
        bar.replaceChildren(all);
        if(selected.size)bar.append(button(t.clear,()=>{selected.clear();render();},'pool-link'));
        foot.replaceChildren(el('span',msg('pool.nSelected',{count:selected.size})));
        if(!selected.size)return;
        const actions=page==='stock'?['add','exclude']:page==='holds'?
          [...selected].every(k=>['removed','paused','missing'].includes(data.holds[k]?.kind))?['restore','exclude']:['restore']:
          [([...selected].every(k=>data.pins.includes(k))?'unpin':'pin'),'remove','pause','exclude'];
        const action=picker(t.selected,choices(actions));
        if(actions.length>1)foot.append(action);
        const go=button(t.next,()=>configure(action.value),'pool-primary');
        action.onchange=()=>{go.textContent=['pin','unpin','restore'].includes(action.value)?t.next:t.options;};
        action.onchange();
        foot.append(go);
      }
      controls();list.replaceChildren();
      for(const id of rows.slice(0,limit)){
        const n=nodes.get(id.split('::')[0]),h=data.holds[id],info=el('span');
        info.append(el('strong',name(id)),el('small',[n?.sourceName,n?.region,n?.protocol,
          h?.until?msg('pool.until',{time:date(h.until)}):null].filter(Boolean).join(' · ')));
        const row=box(info,selected.has(id),v=>{set(id,v);controls();});
        if(data.pins.includes(id)||page==='holds')row.append(el('b',data.pins.includes(id)?t.pinned:t[h?.kind??'excluded']));
        list.append(row);
      }
      if(!rows.length)list.append(el('p',t.noResults));
      if(rows.length>limit)list.append(button(t.more,()=>{limit+=100;render();}));
    }
    render();
  }
  function modePage(){
    reset();
    const mode=picker(t.mode,choices(['mixed','auto','manual']),data.mode);
    const hint=el('p'),go=button(t.applyMode,()=>preview({action:'mode',mode:mode.value},modePage),'pool-primary');
    mode.onchange=()=>{hint.textContent=({manual:t.manualHint,auto:t.automaticHint,mixed:t.mixedHint})[mode.value];go.disabled=mode.value===data.mode;};
    mode.onchange();
    body.append(el('h3',t.mode),mode,hint,el('small',msg('pool.balance',{fixed:data.pins.length,
      open:data.mode==='manual'?0:Math.max(0,data.capacity-data.pins.length-data.reserved)})));
    foot.append(button(t.back,home),go);
  }
  function configure(action){
    const input={action,ids:[...selected]};
    if(['pin','unpin','restore'].includes(action))return preview(input,home);
    reset();
    body.append(el('h3',t[action]+' · '+input.ids.length));
    if(action==='add'){
      const full=data.members.length+input.ids.length+data.reserved>data.capacity;
      const options=picker(t.strategy,choices(full?['expand','worst','choose']:['expand','choose']));
      const victims=el('div',null,'pool-list'),replace=new Set();
      options.onchange=()=>{input.strategy=options.value;victims.hidden=input.strategy!=='choose';};
      options.onchange();victims.append(el('strong',t.replace));
      for(const id of data.members)victims.append(box(name(id)+(data.pins.includes(id)?' · '+t.pinned:''),false,
        checked=>{if(checked)replace.add(id);else replace.delete(id);input.replace=[...replace];}));
      body.append(el('small',t.strategy),options,box(t.alsoPin,false,v=>input.pin=v),victims);
    }else if(action==='pause'){
      const minutes=el('input');minutes.type='number';minutes.min=1;minutes.max=525600;
      minutes.value=60;input.minutes=60;minutes.setAttribute('aria-label',t.minutes);
      minutes.oninput=()=>input.minutes=minutes.valueAsNumber;
      body.append(el('small',t.minutes),minutes,el('p',t.pauseHint));
    }else{
      body.append(el('p',action==='exclude'?t.excludeHint:t.removedHint));
      if(page==='members'){
        const opt=picker(t.onRemove,choices([data.mode==='manual'?'leave':'fill','shrink']));
        opt.onchange=()=>input.shrink=opt.value==='shrink';
        body.append(el('small',t.onRemove),opt);
      }
    }
    foot.append(button(t.back,home),button(t.next,()=>preview(input,()=>configure(action)),'pool-primary'));
  }
  async function preview(input,back){
    const request={...input,basis:data.basis};
    reset();body.append(el('p',t.loading));
    try{
      const plan=await json(url,request);
      reset();
      body.append(el('h3',t[plan.action]+' · '+t[plan.mode]),
        el('p',msg('pool.caps',{before:data.capacity,after:plan.capacity,size:plan.size,pins:plan.pins})));
      if(input.minutes)body.append(el('p',msg('pool.until',{time:date(plan.at+60000*input.minutes)})));
      if(input.action==='restore')body.append(el('p',t.restoreHint));
      for(const w of plan.warnings)body.append(el('p',t[w],'pool-note'));
      if(!plan.added.length&&!plan.removed.length||plan.action==='exclude')
        body.append(listNames(t.selected,plan.selected.map(n=>n.name)));
      body.append(listNames(t.added,plan.added),listNames(t.removed,plan.removed));
      const apply=button(t.apply,async()=>{
        apply.disabled=true;
        try{
          const {event}=await json(url,{...request,at:plan.at,token:plan.token});
          reset();body.append(el('p',t.updated));
          foot.append(button(t.close,()=>dialog.close(),'pool-primary'));
          if(event.action!=='undo')foot.prepend(button(t.undo,async()=>{
            await load([]);
            if(data.undo===event.id)await preview({action:'undo',id:event.id},home);
          }));
          void onChange();
        }catch(e){fail(e);}
      },'pool-primary');
      foot.append(button(t.back,back),apply);
    }catch(e){reset();fail(e);foot.append(button(t.back,back));}
  }
  void load(initial);
}
