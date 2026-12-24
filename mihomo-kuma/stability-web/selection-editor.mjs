import {filterEditor} from './filter-editor.mjs';
import {emptyFilter,evaluate} from './node-filter.mjs';
import {predicate,toggleGroup,toggleItem,quantities,groupRule,limitFor,followsText} from './selection-tree.mjs';

const $=id=>document.getElementById(id);
function element(tag,text,cls){
 const node=document.createElement(tag);
 if(text)node.textContent=text;
 if(cls)node.className=cls;
 return node;
}
function button(text,click,cls){
 const el=element('button',text,cls);el.type='button';el.onclick=click;return el;
}
function check(label,on,mixed,update){
 const el=element('input');el.type='checkbox';
 el.checked=on;el.indeterminate=mixed;el.setAttribute('aria-label',label);
 el.onchange=()=>update(el.checked);
 return el;
}
function quantity(root,name,rule,change,inherit=false){
 const select=element('select'),n=element('input');
 select.setAttribute('aria-label',name+'数量方式');
 if(inherit)select.add(new Option('跟随默认',''));
 for(const [mode,title] of Object.entries(quantities))select.add(new Option(title,mode));
 select.value=rule?.mode??'';
 n.type='number';n.min='1';n.max=rule?.mode==='percent'?'100':'10000';n.value=rule?.n??1;
 n.setAttribute('aria-label',name+'数量值');
 n.hidden=!rule||rule.mode==='all';
 select.onchange=()=>change(!select.value?null:select.value==='all'?{mode:'all'}:{mode:select.value,n:select.value==='percent'?80:1});
 n.onchange=()=>{
  if(!n.value||!n.checkValidity()){n.value=rule.n;n.reportValidity();return;}
  change({mode:rule.mode,n:n.valueAsNumber});
 };
 root.append(select,n);
}
export function selectionEditor({ordinary,draft,client,changed,refresh,policyOptions}){
 const open=new Set(),optionsOpen=new Set(),search=$('treeSearch'),sort=$('treeSort'),root=$('exitEditor');
 let data,owner,filterUI,filterIp;
 function mount(p){
  data=p;
  const s=draft(),ip=!!p?.ipEnabled;
  if(s!==owner||filterIp!==ip){
   owner=s;filterIp=ip;
   filterUI=filterEditor($('publishFilters'),{scope:'publish',value:s.filters??emptyFilter(),ip,
    available:key=>data?.choices?.map(n=>n.values[key])??[],
    onChange:f=>{
     const reload=s.filters?.days!==f.days;
     s.filters=f;changed();
     if(reload||!s.tree)refresh();
    }});
  }
 }
 function render(p){
  mount(p);
  const s=owner,t=s.tree;
  $('treeTools').hidden=$('treeControls').hidden=!t;
  $('useTree').hidden=!!t;
  $('rankDetails').classList.toggle('tree-mode',!!t);
  $('ordinarySearchField').hidden=!!t||!ordinary;
  if(!t)return false;
  for(const id of ['groupDefault','groupScopeField','ordinaryLimitField'])$(id).hidden=true;
  $('rankTitle').textContent=ordinary?'按地区选择节点':'按后置选择组合';
  $('combinationsSummary').textContent='独立优选';
  const noun=ordinary?'节点':'组合',single=!!client()?.single;
  const info=$('treeCount');
  const summary=followsText(t)+' · '+(s.filters?.conditions.length?s.filters.conditions.length+' 项筛选 · ':'')+
    ({'6h':'6 小时','24h':'24 小时','1week':'一周'})[$('window').value];
  $('nodesSummary').textContent=summary;
  $('treeQuantity').hidden=single;
  const base=$('treeDefault');base.replaceChildren();
  if(!single)quantity(base,'默认',t.quantity,v=>{t.quantity=v;changed();});

  root.replaceChildren();
  if(!p?.choices||p.inventoryDays!==s.filters?.days||p.settings.window!==$('window').value){
   info.textContent='正在读取监控成绩…';return true;
  }
  const scope=predicate(t),names=new Map(p.members.map(n=>[n.key,n.name]));
  const all=p.choices,rows=all.filter(r=>evaluate(s.filters,r.values)===true);
  const groups=Map.groupBy(rows,n=>n.group);
  const title=k=>ordinary?k:names.get(k)??'已失效后置';
  const term=search.value.trim().toLowerCase(),by=sort.value;
  const cmp=by==='name'?(a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}):
   (a,b)=>(by==='downloadScore'?(b.values[by]??-Infinity)-(a.values[by]??-Infinity):
    (a.values[by]??Infinity)-(b.values[by]??Infinity))||a.name.localeCompare(b.name);
  const selected=rows.filter(scope.has);
  let total=0;
  for(const [g,items] of groups)total+=limitFor(groupRule(t,g),items.filter(scope.has).length);
  if(single)total=Math.min(1,total);
  const visible=rows.filter(n=>(n.name+' '+title(n.group)+' '+(n.values.source??'')).toLowerCase().includes(term));
  info.textContent='已选 '+selected.length+' / 合格 '+rows.length+(total!==selected.length?' · 名额内 '+total:'')+(term?' · 搜索结果 '+visible.length:'');
  $('rankTitle').textContent+=' · 已选 '+selected.length+' / '+rows.length+(total!==selected.length?'（导出 '+total+'）':'');
  if(!$('rankDetails').open)return true;
  $('recipeHint').textContent=term?'搜索仅定位。组勾选影响整组，批量修改搜索结果请用下方按钮。':
   t.all?'新增合格'+noun+'自动纳入，单独取消的项目持续排除。':'勾选整组会跟随新增项目，单独勾选只保留指定项。';
  const allToggle=on=>{
   Object.assign(t,{all:on,groups:[],omit:[],include:[],exclude:[]});changed();
  };
  const global=check('全部组',t.all&&!t.exclude.length&&!t.omit.length,(!t.all&&!!selected.length)||(t.all&&!!(t.exclude.length+t.omit.length)),allToggle);
  const controls=$('treeActions');controls.replaceChildren(global,button('全选并跟随',()=>allToggle(true)),button('取消全选',()=>allToggle(false)));
  if(term)for(const [text,on] of [['选中搜索结果',true],['取消搜索结果',false]])
   controls.append(button(text,()=>{for(const n of visible)toggleItem(t,n,on);changed();}));
  if(t.exclude.length||t.omit.length){
   const exceptions=element('details');
   exceptions.append(element('summary','持续排除 · '+(t.exclude.length+t.omit.length)));
   const exclusions=element('div',null,'pick-actions');
   for(const field of ['exclude','omit'])for(const key of t[field]){
    const name=field==='omit'?title(key):all.find(n=>n.id===key)?.name??'暂不在池 · '+key.slice(0,8);
    exclusions.append(button('恢复 '+name,()=>{t[field]=t[field].filter(k=>k!==key);changed();}));
   }
   exceptions.append(exclusions);root.append(exceptions);
  }
  const missing=t.include.filter(id=>!rows.some(r=>r.id===id));
  for(const id of missing)root.append(button('移除未达标指定项 · '+(all.find(r=>r.id===id)?.name??id.slice(0,8)),()=>{
   t.include=t.include.filter(k=>k!==id);changed();
  }));
  for(const k of t.groups)if(!groups.has(k))root.append(button('取消跟随 · '+title(k)+'（暂无合格项）',()=>{
   toggleGroup(t,k,false,all.filter(r=>r.group===k),ordinary);changed();
  }));
  for(const [group,items] of Map.groupBy(visible,n=>n.group)){
   const members=groups.get(group),matched=members.filter(scope.has).length;
   const name=title(group),line=element('div',null,'pick-head'),body=element('div',null,'pick-list');
   const box=check('跟随 '+name,matched===members.length,matched>0&&matched<members.length,on=>{
    toggleGroup(t,group,on,all.filter(r=>r.group===group),ordinary);changed();
   });
   const expand=button(name,()=>{open.has(group)?open.delete(group):open.add(group);render(data);},'recipe-name');
   const expanded=!!term||open.has(group);
   expand.setAttribute('aria-expanded',String(expanded));
   const status=scope.follows(group)?'跟随':matched?'指定':'';
   line.append(box,expand,element('small',status+' '+matched+' / '+members.length));
   root.append(line);
   if(!expanded)continue;
   for(const row of items.sort(cmp)){
    const label=element('label',null,'pick-row'),v=row.values;
    const item=check('选择 '+row.name,scope.has(row),false,on=>{toggleItem(t,row,on);changed();});
    const desc=[v.riskScore!=null?'风险 '+Number(v.riskScore.toFixed(2)):'',v.p95!=null?v.p95+' ms':'',
      v.downloadScore!=null?'下载 '+Number(v.downloadScore.toFixed(2))+(v.speedState.includes('全部失败')?' · 全失败':v.speedState.includes('样本不足')?' · 样本少':''):'无有效测速'].filter(Boolean);
    label.append(item,element('span',row.name),element('small',desc.join(' · ')));body.append(label);
   }
   if(!single){
    const detail=element('details'),options=element('div',null,'pick-quantity');
    const own=Object.hasOwn(t.overrides,group)?t.overrides[group]:null;
    detail.append(element('summary','本组设置 · '+(own?quantities[own.mode].replace('N',own.n):'跟随默认')));
    quantity(options,name,own,v=>{if(v)t.overrides[group]=v;else delete t.overrides[group];changed();},true);
    if(!ordinary){
     const order=element('select');order.setAttribute('aria-label',name+'优选依据');
     order.add(new Option('稳定优先','risk'));order.add(new Option('低延迟优先','latency'));
     order.value=s.pathRules[group]?.by??'risk';
     order.onchange=()=>{s.pathRules[group]={by:order.value};changed();};
     options.append(order);
    }
    if(!client().nodes){
     const policy=element('select');policy.setAttribute('aria-label',name+'切换策略');
     policy.add(new Option('跟随切换策略',''));policyOptions(policy);
     policy.value=s.policy.overrides[group]??'';
     policy.onchange=()=>{if(policy.value)s.policy.overrides[group]=policy.value;else delete s.policy.overrides[group];changed();};
     options.append(policy);
    }
    detail.open=optionsOpen.has(group);
    detail.ontoggle=()=>{if(detail.isConnected)detail.open?optionsOpen.add(group):optionsOpen.delete(group);};
    detail.append(options);body.append(detail);
   }
   root.append(body);
  }
  if(!visible.length)root.append(element('p',term?'未找到匹配项。':'暂无合格'+noun+'，请调整筛选或等待观察完成。'));
  return true;
 }
 search.oninput=sort.onchange=()=>render(data);
 return {render};
}
