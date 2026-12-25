import {msg,locale} from './i18n.mjs';
import {categoryCode,categoryName,metrics,validateFilter,emptyFilter,presets,legacyFilter,label,needsDownloads,speedDays} from './node-filter.mjs';

const key=scope=>'network-monitor-filter-v1:'+scope;
const defaults=()=>legacyFilter({failureRate:1});
function get(k){
 try{return JSON.parse(localStorage.getItem(k));}catch{return null;}
}
export function savedFilter(scope){
 try{
  const current=get(key(scope));
  if(current)return validateFilter(current);
  if(scope==='excellent'){
   const old=get('network-monitor-excellence-v1');
   if(old?.values)return legacyFilter(old.values,old.days);
  }
 }catch{}
 return scope==='excellent'?defaults():emptyFilter();
}
export function storeFilter(scope,f){
 try{localStorage.setItem(key(scope),JSON.stringify(validateFilter(f)));return true;}catch{return false;}
}
const entry=(tag,text,cls)=>{
 const e=document.createElement(tag);
 if(text)e.textContent=text;
 if(cls)e.className=cls;
 return e;
};
function button(text,click){
 const b=entry('button',text);
 b.type='button';b.onclick=click;return b;
}
function select(title,items,value){
 const el=entry('select');
 el.setAttribute('aria-label',title);
 for(const [id,name] of items)el.add(new Option(name,id));
 el.value=value;return el;
}
function custom(){
 const list=get(key('presets'));
 return Array.isArray(list)?list.filter(x=>typeof x?.name==='string'&&x.filter):[];
}
export function filterEditor(root,{scope,value,onChange,ip=false,daysControl,available=()=>[],supports=()=>true}){
 let f=structuredClone(value),index=-1;
 const shell=entry('div',null,'filter-editor'),tags=entry('div',null,'filter-chips'),bar=entry('div',null,'filter-bar');
 const edit=entry('div',null,'filter-input'),notice=entry('small'),extra=entry('div',null,'filter-bar');
 root.replaceChildren(shell);
 notice.setAttribute('role','status');
 shell.append(tags,bar,edit,extra,notice);
 function change(next){
  try{validateFilter(next);}catch{notice.textContent=msg('filter_editor.checkTheValueRangeAndConditionFormat');return;}
  f=structuredClone(next);render();onChange(structuredClone(f));
 }
 function draw(k,i=-1){
  index=i;edit.replaceChildren();notice.textContent='';
  if(!k)return;
  const m=metrics[k],c=f.conditions[i]??{},mode=select(msg('filter_editor.conditionType'),[['yes',msg('filter_editor.include')],['no',msg('export.exclude')]],c.exclude?'no':'yes');
  edit.append(entry('strong',m.label+(m.unit?' · '+m.unit:'')),mode);
  const fields={};
  if(m.category){
   const entries=m.values??[...new Set(available(k).flat().filter(Boolean))].sort().slice(0,500);
   const input=fields.values=entry('input');
   input.type='text';input.placeholder=msg('filter_editor.separateValuesWithCommas');
   input.setAttribute('aria-label',m.label+msg('filter_editor.values'));input.value=c.values?.join(',')??'';
   if(m.values){
    const group=entry('fieldset');
    group.append(entry('legend',m.label));
    const active=new Set(c.values?.map(v=>categoryCode(k,v)));
    for(const code of entries){
     const row=entry('label'),check=entry('input');
     check.type='checkbox';check.value=code;check.checked=active.has(code);
     check.onchange=()=>{if(check.checked)active.add(code);else active.delete(code);input.value=[...active].join(',');};
     row.append(check,categoryName(k,code));group.append(row);
    }
    fields.focusTarget=group.querySelector('input');
    edit.append(group);
   }else{
   if(entries.length){
    const choices=select(msg('export.select')+m.label,[['',msg('export.select')+m.label],...entries.map(v=>[v,categoryName(k,v)])],'');
    choices.onchange=()=>{
     if(choices.value)input.value=[...new Set([...input.value.split(/[,，]/).filter(Boolean),choices.value])].join(msg('punctuation.comma'));
     choices.value='';
    };
    edit.append(choices);
   }
   edit.append(input);}
  }else{
   for(const side of ['min','max']){
    const input=fields[side]=entry('input');
    input.type='number';input.min=0;input.step=m.integer?'1':'any';
    if(m.max!=null)input.max=m.max;
    input.placeholder=side==='min'?msg('filter_editor.minimum2349'):msg('filter_editor.maximum');
    input.setAttribute('aria-label',m.label+(side==='min'?msg('filter_editor.minimum'):msg('presentation.limit')));
    input.value=c[side]??'';edit.append(input);
   }
  }
  const apply=()=>{
   const condition={key:k};
   if(mode.value==='no')condition.exclude=true;
   if(m.category)condition.values=fields.values.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean);
   else for(const [k,el] of Object.entries(fields)){
    if(!el.checkValidity()){el.reportValidity();return;}
    if(el.value!=='')condition[k]=el.valueAsNumber;
   }
   const next=structuredClone(f);
   next.conditions[index<0?next.conditions.length:index]=condition;
   change(next);
  };
  edit.append(button(msg('filter_editor.applyCondition'),apply),button(msg('workspace.cancel'),()=>render()));
  edit.onkeydown=e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT'){e.preventDefault();apply();}};
  (fields[m.direction]??fields.focusTarget??fields.values).focus({preventScroll:true});
 }
 function render(){
  tags.replaceChildren();bar.replaceChildren();extra.replaceChildren();draw('');
  f.conditions.forEach((c,i)=>{
   const chip=entry('div',null,'filter-chip'),remove=button('×',()=>change({...f,conditions:f.conditions.filter((_,j)=>i!==j)}));
   remove.setAttribute('aria-label',msg('presentation.remove')+metrics[c.key].label);
   chip.append(button(label(c),()=>draw(c.key,i)),remove);
   tags.append(chip);
  });
  const allowed=k=>supports(k)&&(ip||!metrics[k].ip);
  const add=select(msg('filter_editor.addFilterCondition'),[['',msg('filter_editor.addFilterCondition')],...Object.entries(metrics).filter(([k])=>allowed(k)).map(([k,m])=>[k,m.label])],'');
  add.onchange=()=>draw(add.value);
  const reuse=select(msg('filter_editor.applyFilterPreset'),[['',msg('filter_editor.applyPreset')]],'');
  let snapshots=[];
  const refresh=()=>{
   const saved=custom();
   snapshots=[...Object.entries(presets).map(([name,conditions])=>({name,filter:{...emptyFilter(),conditions}})),
    ...Object.entries({ordinary:msg('filter_editor.singleHopPool'),chain:msg('export.chainPool'),excellent:msg('filter_editor.currentExcellenceCriteria')}).filter(([s])=>s!==scope)
      .map(([s,name])=>({name,filter:savedFilter(s)})),...saved];
   reuse.options.length=1;
   snapshots.forEach(({name},i)=>reuse.add(new Option(name,String(i))));
  };
  refresh();reuse.onfocus=refresh;
  reuse.onchange=()=>{
   if(!reuse.value)return;
   const next=snapshots[Number(reuse.value)].filter;reuse.value='';
   try{validateFilter(next);}catch{notice.textContent=msg('filter_editor.invalidPresetSaveItAgain');return;}
   if(next.conditions.some(c=>!allowed(c.key))||scope==='excellent'&&next.days>30){
    notice.textContent=msg('filter_editor.presetSkippedBecauseAMetricOrWindow');return;
   }
   change(next);
  };
  bar.append(add,reuse);
  if(f.conditions.length){
   bar.append(button(msg('filter_editor.savePreset'),()=>{
    const name=prompt(msg('filter_editor.presetName'))?.trim();
    if(!name)return;
    const list=custom();
    if(name.length>40){notice.textContent=msg('filter_editor.useAtMost40Characters');return;}
    if(list.some(n=>n.name===name)&&!confirm(msg('filter_editor.overwriteThePresetWithThisNameActive')))return;
    try{
     localStorage.setItem(key('presets'),JSON.stringify([...list.filter(n=>n.name!==name),{name,filter:f}]));
     refresh();notice.textContent=msg('filter_editor.savedInThisBrowser');
    }catch{notice.textContent=msg('filter_editor.couldNotSaveCheckBrowserStorage');}
   }),button(msg('workspace.clearAll'),()=>change({...emptyFilter(),days:f.days})));
  }
  if(!daysControl){
   const days=select(msg('filter_editor.downloadWindow'),speedDays.map(d=>[d,msg('filter_editor.speed')+d+msg('app.days')]),String(f.days));
   days.onchange=()=>change({...f,days:Number(days.value)});extra.append(days);
  }else{
   daysControl.value=String(f.days);
   daysControl.onchange=()=>change({...f,days:Number(daysControl.value)});
  }
  if(needsDownloads(f)){
   const row=entry('label'),check=entry('input');
   check.type='checkbox';check.checked=f.keepMissing;
   check.onchange=()=>change({...f,keepMissing:check.checked});
   row.append(check,msg('filter_editor.keepNodesWithoutValidSpeedTests'));extra.append(row);
  }
 }
 render();
 return {replace(next){f=structuredClone(next);render();},get:()=>structuredClone(f)};
}
