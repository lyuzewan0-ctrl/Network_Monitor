import {draftOf,applyStep} from './pool-draft.mjs';
import {msg,locale} from './i18n.mjs';
const t={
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
export function openPool(scope,json,initial,onChange){
  const chain=scope==='chain',url='/api/pool?scope='+scope;
  const dialog=el('dialog',null,'pool-dialog'),head=el('header'),body=el('div',t.loading,'pool-body');
  const foot=el('footer'),error=el('div',null,'pool-error'),impact=el('div',null,'pool-impact');
  const history=button(t.history,showHistory,'pool-history');
  head.append(el('h2',t[scope]),history);
  dialog.setAttribute('aria-label',t[scope]);error.setAttribute('role','alert');impact.setAttribute('role','status');
  dialog.append(head,body,impact,error,foot);document.body.append(dialog);dialog.showModal();
  let data,d,nodes,backs,queue,exit='',steps=[],selected=new Set(),drag,revision=0,timer,saving=false;
  let query='',region='',source='',filter='',view='',more=false,historyOpen=false,limit=[80,80];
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
    revision++;clearTimeout(timer);steps=[];reset();historyOpen=false;error.replaceChildren();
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
      const ids=keys.map(k=>current.get(k)??k);
      if(chain)exit=ids.find(k=>k.includes('::'))?.split('::')[1]??ids.find(k=>backs.has(k))??
        (backs.has(exit)?exit:data.members[0]?.split('::')[1]??backs.keys().next().value??'');
      for(const k of ids){
        const id=chain&&nodes.has(k)&&exit?idFor(k):k;
        if(d.members.has(id)||available(id))selected.add(id);
      }
      if(saved){view='';query='';source='';region='';filter='';}
      render();
      if(saved)impact.prepend(el('strong',t.saved+' · '));
    }catch(e){fail(e);}
  }
  function change(step){
    if(saving)return;
    try{
      applyStep(d,step,env());
      const positions=[...body.querySelectorAll('.pool-list')].map(n=>n.scrollTop);
      steps.push(step);selected.clear();render();preview();
      body.querySelectorAll('.pool-list').forEach((n,i)=>n.scrollTop=positions[i]??0);
    }catch(e){replay();fail(e);}
  }
  function replay(){
    d=draftOf(data);
    for(const step of steps)applyStep(d,step,env());
    reset();render();preview();
  }
  function undo(){
    if(!steps.length||saving)return;
    steps.pop();historyOpen=false;replay();
  }
  const onKey=e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!e.shiftKey&&
      !(e.target.matches('input[type=search],input[type=text]')&&e.target.value)){
      e.preventDefault();undo();
    }
  };
  document.addEventListener('keydown',onKey);
  dialog.oncancel=e=>{if(saving)e.preventDefault();};
  dialog.onclose=()=>{document.removeEventListener('keydown',onKey);clearTimeout(timer);revision++;dialog.remove();};
  function preview(){
    const id=++revision;
    clearTimeout(timer);error.replaceChildren();
    if(!steps.length)return;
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
  function render(){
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
    search.oninput=()=>{query=search.value;reset();draw();};
    if(chain){
      const counts=new Map();
      for(const id of d.members){const k=id.split('::')[1];counts.set(k,(counts.get(k)??0)+1);}
      const options=[...backs].map(([k,n])=>[k,(d.exits.has(k)?'★ ':'')+n.name+' · '+(counts.get(k)??0)]);
      const group=picker(t.chooseBack,options,exit);
      group.className='pool-exit';group.onchange=()=>{exit=group.value;reset();render();};
      toolbar.append(group);
    }
    toolbar.append(search,button(t.filters+(source||region||filter?' •':''),()=>{more=!more;render();},more?'pool-on':''));
    body.append(toolbar);
    if(more){
      const tools=el('div',null,'pool-tools');
      const field=(title,items,value,apply)=>{
        const pick=picker(title,items,value);
        pick.onchange=()=>{apply(pick.value);reset();render();};tools.append(pick);
      };
      const by=key=>unique(data.nodes.map(n=>n[key])).map(v=>[v,v]);
      field(t.source,[['',t.source],...by('sourceName')],source,v=>source=v);
      field(t.regions,[['',t.regions],...by('region')],region,v=>region=v);
      field(t.all,[['',t.all],...choices(['pinned','free','available','paused','excluded','missing'])],filter,v=>filter=v);
      body.append(tools);
    }
    const board=el('div',null,'pool-board'),actions=el('div',null,'pool-actions');
    const lists=[0,1].map(()=>el('section',null,'pool-pane'));
    const arrows=el('div',null,'pool-arrows');
    board.append(lists[0],arrows,lists[1]);body.append(board,actions);
    const mode=picker(t.mode,choices(['mixed','auto','manual']),d.mode);
    mode.onchange=()=>change({action:'mode',mode:mode.value});
    mode.title=t[d.mode==='auto'?'automaticHint':d.mode+'Hint'];
    const back=button('↶ '+t.undo,undo,'pool-undo');back.disabled=!steps.length;back.title='Ctrl+Z';
    const submit=button(t.save,()=>save(),'pool-primary');submit.disabled=!steps.length;
    foot.append(mode,back,cancel,submit);
    const added=[...d.members].filter(k=>!original.has(k)).length;
    const removed=original.size+added-d.members.size;
    impact.append(el('span',t.net+' '+d.members.size+' · '+t.pinned+' '+d.pins.size+
      (steps.length?'　+'+added+'  −'+removed+' · '+steps.length+' '+t.steps:'')));
    if(d.mode!==data.mode)impact.append(el('small',mode.title));
    if(d.members.size>120)impact.append(el('small',t.loadHint));
    if(chain&&exit&&!backs.get(exit)?.missing){
      const adv=el('details',null,'pool-extra'),row=el('div',null,'pool-tools');
      adv.append(el('summary',t.advance),row);
      row.append(box(t.fixedExit,d.exits.has(exit),fixed=>change({action:'exit',key:exit,fixed})));
      const copy=picker(t.copy,[['',t.copy],...[...backs].filter(([k,n])=>k!==exit&&!n.missing).map(([k,n])=>[k,n.name])],'');
      copy.title=t.copyHint;
      copy.onchange=()=>{
        const dest=copy.value;if(!dest)return;
        const ids=[...d.members].filter(id=>id.endsWith('::'+exit)).map(id=>idFor(id.split('::')[0],dest))
          .filter(id=>!d.members.has(id)&&!blocked(id));
        if(!ids.length){copy.value='';error.textContent=t.noCopy;return;}
        exit=dest;change({action:'add',ids});
      };
      const follow=picker(msg('tree_ui.followClient'),[['manual',msg('tree_ui.doNotFollow')],['verge','Clash Verge'],['flclash','FlClash']],d.client);
      const group=el('input');group.type='text';group.placeholder=msg('workspace.followPolicyGroup');group.value=d.followGroup;group.maxLength=256;group.hidden=d.client==='manual';
      follow.onchange=()=>change({action:'follow',client:follow.value,followGroup:''});
      group.onchange=()=>change({action:'follow',client:d.client,followGroup:group.value});
      row.append(copy,follow,group);body.append(adv);
    }
    function draw(){
      const all=new Set([...nodes.keys()].map(k=>idFor(k)));
      for(const id of [...d.holds.keys(),...d.omit])if(!chain||id.endsWith('::'+exit))all.add(id);
      const rows=[[],[]],needle=query.trim().toLocaleLowerCase();
      for(const id of all){
        if(chain&&!exit)break;
        const f=id.split('::')[0],n=nodes.get(f),live=d.members.has(id);
        if(!live&&backs.get(exit)?.missing&&!blocked(id))continue;
        if(source&&n?.sourceName!==source||region&&n?.region!==region)continue;
        if(needle&&![n?.name??name(id),n?.sourceName,n?.region,n?.protocol].join(' ').toLocaleLowerCase().includes(needle))continue;
        if(live){
          if(filter==='pinned'&&!d.pins.has(id)||filter==='free'&&d.pins.has(id))continue;
        }else{
          if(view==='queue'&&(!queue.has(f)||blocked(id))||view==='holds'&&!blocked(id))continue;
          if(filter==='available'&&blocked(id)||['paused','excluded','missing'].includes(filter)&&kind(id)!==filter)continue;
        }
        rows[+!live].push(id);
      }
      if(view==='queue')rows[1].sort((a,b)=>queue.get(a.split('::')[0])-queue.get(b.split('::')[0]));
      const move=(side,ids)=>{if(ids.length)change({action:side?'add':'remove',ids});};
      function controls(){
        const a=left(),b=right(),ready=b.filter(k=>!blocked(k)),held=b.filter(blocked);
        const add=button('←',()=>move(1,ready),'pool-add'),out=button('→',()=>move(0,a),'pool-remove');
        for(const [btn,label,count] of [[add,t.add,ready.length],[out,t.remove,a.length]]){
          btn.title=label;btn.disabled=!count;btn.setAttribute('aria-label',label);
        }
        arrows.replaceChildren(add,out);actions.replaceChildren();
        if(!selected.size)return;
        actions.append(button(msg('pool.nSelected',{count:selected.size})+' ×',()=>{reset();draw();}));
        const commands=[['',t.moreActions]];
        if(a.some(k=>!d.pins.has(k)))commands.push(['pin',t.pin]);
        if(a.some(k=>d.pins.has(k)))commands.push(['unpin',t.unpin]);
        if(a.length)commands.push(['pause',t.pause]);
        const restorable=held.filter(k=>!d.holds.get(k)?.reserve||available(k));
        if(restorable.length)commands.push(['restore',t.restore]);
        if([...selected].some(k=>kind(k)!=='excluded'))commands.push(['exclude',t.exclude]);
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
          }else change({action,ids:action==='restore'?restorable:action==='exclude'?[...selected]:a});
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
          pick.onchange=()=>{view=pick.value;reset();draw();};bar.append(pick);
        }else bar.append(el('strong',t.members));
        bar.append(el('b',ids.length));pane.replaceChildren(bar,list);
        for(const id of ids.slice(0,limit[side])){
          const f=id.split('::')[0],n=nodes.get(f),h=d.holds.get(id),title=n?.name??name(id);
          const row=box('',selected.has(id),checked=>{if(checked)selected.add(id);else selected.delete(id);update();controls();});
          const info=el('span'),tag=d.pins.has(id)?'★ ':blocked(id)?t[kind(id)]+' · ':'';
          const sub=[side&&queue.has(f)&&!blocked(id)?'#'+queue.get(f):'',n?.sourceName,n?.region,h?.until?date(h.until):''].filter(Boolean).join(' · ');
          row.title=title+' · '+sub;info.append(el('strong',tag+title),el('small',sub));row.append(info);
          row.draggable=!blocked(id);
          row.ondragstart=e=>{
            drag={side,ids:selected.has(id)?(side?right():left()).filter(k=>!blocked(k)):[id]};
            e.dataTransfer.setData('text/plain',title);e.dataTransfer.effectAllowed='move';
          };
          row.ondragend=()=>{drag=null;};
          list.append(row);
        }
        if(!ids.length)list.append(el('p',side||needle||filter?t.none:t.emptyLeft));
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
    draw();
  }
  let original=new Set();
  load(initial);
}
