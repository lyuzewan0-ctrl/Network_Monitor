import {metrics,validateFilter,emptyFilter,presets,legacyFilter,label,needsDownloads,speedDays} from './node-filter.mjs';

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
  try{validateFilter(next);}catch{notice.textContent='请检查数值范围和条件格式。';return;}
  f=structuredClone(next);render();onChange(structuredClone(f));
 }
 function draw(k,i=-1){
  index=i;edit.replaceChildren();notice.textContent='';
  if(!k)return;
  const m=metrics[k],c=f.conditions[i]??{},mode=select('条件类型',[['yes','包含'],['no','排除']],c.exclude?'no':'yes');
  edit.append(entry('strong',m.label+(m.unit?' · '+m.unit:'')),mode);
  const fields={};
  if(m.category){
   const entries=m.values??[...new Set(available(k).flat().filter(Boolean))].sort().slice(0,500);
   const input=fields.values=entry('input');
   input.type='text';input.placeholder='多个值用逗号分隔';
   input.setAttribute('aria-label',m.label+'取值');input.value=c.values?.join('，')??'';
   if(entries.length){
    const choices=select('选择'+m.label,[['','选择'+m.label],...entries.map(v=>[v,v])],'');
    choices.onchange=()=>{
     if(choices.value)input.value=[...new Set([...input.value.split(/[,，]/).filter(Boolean),choices.value])].join('，');
     choices.value='';
    };
    edit.append(choices);
   }
   edit.append(input);
  }else{
   for(const side of ['min','max']){
    const input=fields[side]=entry('input');
    input.type='number';input.min=0;input.step=m.integer?'1':'any';
    if(m.max!=null)input.max=m.max;
    input.placeholder=side==='min'?'下限 ≥':'上限 ≤';
    input.setAttribute('aria-label',m.label+(side==='min'?'下限':'上限'));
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
  edit.append(button('应用条件',apply),button('取消',()=>render()));
  edit.onkeydown=e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT'){e.preventDefault();apply();}};
  (fields[m.direction]??fields.values).focus({preventScroll:true});
 }
 function render(){
  tags.replaceChildren();bar.replaceChildren();extra.replaceChildren();draw('');
  f.conditions.forEach((c,i)=>{
   const chip=entry('div',null,'filter-chip'),remove=button('×',()=>change({...f,conditions:f.conditions.filter((_,j)=>i!==j)}));
   remove.setAttribute('aria-label','移除'+metrics[c.key].label);
   chip.append(button(label(c),()=>draw(c.key,i)),remove);
   tags.append(chip);
  });
  const allowed=k=>supports(k)&&(ip||!metrics[k].ip);
  const add=select('添加筛选条件',[['','添加筛选条件'],...Object.entries(metrics).filter(([k])=>allowed(k)).map(([k,m])=>[k,m.label])],'');
  add.onchange=()=>draw(add.value);
  const reuse=select('应用筛选预设',[['','应用预设']],'');
  let snapshots=[];
  const refresh=()=>{
   const saved=custom();
   snapshots=[...Object.entries(presets).map(([name,conditions])=>({name,filter:{...emptyFilter(),conditions}})),
    ...Object.entries({ordinary:'普通监控池',chain:'链式监控池',excellent:'当前优秀标准'}).filter(([s])=>s!==scope)
      .map(([s,name])=>({name,filter:savedFilter(s)})),...saved];
   reuse.options.length=1;
   snapshots.forEach(({name},i)=>reuse.add(new Option(name,String(i))));
  };
  refresh();reuse.onfocus=refresh;
  reuse.onchange=()=>{
   if(!reuse.value)return;
   const next=snapshots[Number(reuse.value)].filter;reuse.value='';
   try{validateFilter(next);}catch{notice.textContent='预设无效，请重新保存。';return;}
   if(next.conditions.some(c=>!allowed(c.key))||scope==='excellent'&&next.days>30){
    notice.textContent='此处缺少对应指标或统计窗口，未应用预设。';return;
   }
   change(next);
  };
  bar.append(add,reuse);
  if(f.conditions.length){
   bar.append(button('保存预设',()=>{
    const name=prompt('预设名称')?.trim();
    if(!name)return;
    const list=custom();
    if(name.length>40){notice.textContent='名称最多 40 个字符。';return;}
    if(list.some(n=>n.name===name)&&!confirm('覆盖同名预设？已应用的条件不变。'))return;
    try{
     localStorage.setItem(key('presets'),JSON.stringify([...list.filter(n=>n.name!==name),{name,filter:f}]));
     refresh();notice.textContent='已保存到当前浏览器。';
    }catch{notice.textContent='无法保存，请检查浏览器存储。';}
   }),button('清除全部',()=>change({...emptyFilter(),days:f.days})));
  }
  if(!daysControl){
   const days=select('下载统计窗口',speedDays.map(d=>[d,'测速 · '+d+' 天']),String(f.days));
   days.onchange=()=>change({...f,days:Number(days.value)});extra.append(days);
  }else{
   daysControl.value=String(f.days);
   daysControl.onchange=()=>change({...f,days:Number(daysControl.value)});
  }
  if(needsDownloads(f)){
   const row=entry('label'),check=entry('input');
   check.type='checkbox';check.checked=f.keepMissing;
   check.onchange=()=>change({...f,keepMissing:check.checked});
   row.append(check,'保留无有效测速数据的节点');extra.append(row);
  }
 }
 render();
 return {replace(next){f=structuredClone(next);render();},get:()=>structuredClone(f)};
}
