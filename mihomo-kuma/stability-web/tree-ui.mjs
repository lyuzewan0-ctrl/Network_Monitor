import {treeExitSummary,exitReputation} from './presentation.mjs';
import {startingPlan,assigned,donors,retain,movable,groupFloor,omitted} from './tree-plan.mjs';

const $=id=>document.getElementById(id);
function el(tag,text,cls){
 const n=document.createElement(tag);
 if(cls)n.className=cls;
 if(text!=null)n.textContent=text;
 return n;
}
function button(text,run,cls='',label){
 const b=el('button',text,cls);b.type='button';
 if(label)b.setAttribute('aria-label',label);
 b.onclick=()=>Promise.resolve().then(run).catch(e=>{showMessage(e.message,true);});
 return b;
}
function select(label,options,value,change){
 const input=el('select');input.setAttribute('aria-label',label);
 for(const [v,name] of options)input.add(new Option(name,v));
 input.value=value;input.onchange=()=>change(input.value);return input;
}
function pop(title,fill){
 const d=el('dialog',null,'tree-dialog'),top=el('div',null,'tree-bar');
 top.append(el('h2',title),button('×',()=>d.close(),'','关闭'));
 d.append(top);d.setAttribute('aria-label',title);d.onclose=()=>d.remove();
 document.body.append(d);fill(d,()=>d.close());d.showModal();
}
function showMessage(text,error=false){
 const box=$(error?'error':'message');box.hidden=false;box.textContent=text;
}
const fmt=(v,d=1)=>Number.isFinite(v)?v.toFixed(d):'—';
const expanded=new Set();
let editing=false;
let draft=null,sortBy='riskScore',dir=1,writing=false;
const keyLabel=(map,key)=>map.get(key)??'已失效 · '+key.slice(-6);
const backName=(names,g)=>keyLabel(names,g.key);
const labelFor=(map,k)=>keyLabel(map,k);

export function renderTree({state,display,report:r,advanced,names,details,write,json,rebuild,exitFor,filtering}){
 const root=$('tree-board'),base=startingPlan(r),plan=draft??base;
 const {groups,budget}=plan,remaining=budget-assigned(groups);
 const dirty=!!draft,stale=dirty&&plan.basis!==base.basis;
 const real=r.batch.targets.filter(t=>t.backKey);
 const scores=new Map(r.evaluation.targets.map(n=>[n.key,n]));
 const ranks=new Map(r.ranking.targets.map(n=>[n.key,n]));
 const visible=new Map(state.filtered.map(n=>[n.key,n]));
 const speed=state.columns.find(c=>c.key==='speed');
 const download=state.columns.find(c=>c.key==='downloadScore');
 const variation=state.columns.find(c=>c.key==='speedCV');
 const fronts=new Map(r.tree.fronts.map(n=>[n.key,n.name]));
 for(const t of real)if(!fronts.has(t.frontKey))fronts.set(t.frontKey,t.name.split(' → ')[0]);
 const kept=new Set(groups.flatMap(g=>retain(real.filter(t=>t.backKey===g.key),g,plan.omit,scores).map(t=>t.key)));
 const removed=real.filter(t=>!kept.has(t.key));
 const vacancies=assigned(groups)-kept.size;
 const savedGroups=new Map(base.groups.map(g=>[g.key,g]));
 const byKey=new Map(groups.map(g=>[g.key,g]));
 const editable=!stale&&!writing;
 function update(change){
  if(!editable||writing)return;
  const next=structuredClone(plan);change(next);
  draft=JSON.stringify(next)===JSON.stringify(base)?null:next;
  rebuild();
 }
 function editGroup(g,change){update(p=>change(p.groups.find(n=>n.key===g.key),p));}
 function toggle(g){
  if(expanded.has(g.key))expanded.delete(g.key);else expanded.add(g.key);
  rebuild();
 }
 function changeLimit(g,add=false){
  function take(from){
   expanded.add(g.key);
   update(p=>{
    if(from==='grow')p.budget++;
    else if(from)p.groups.find(n=>n.key===from).count--;
    if(add)p.groups.push({key:g.key,count:1,pinned:true,locked:[]});
    else p.groups.find(n=>n.key===g.key).count++;
   });
  }
  if(remaining>0)return take();
  pop('名额已满 · '+backName(names,g),(d,close)=>{
   const list=donors(groups,g.key),auto=list.find(movable);
   const pick=k=>{close();take(k);};
   d.append(el('p','增加 1 条组合，需要腾出一个名额或扩大总预算。'));
   if(auto)d.append(button('自动调剂 · 从 '+backName(names,auto)+' 减少 1 条',()=>pick(auto.key),'primary'));
   if(list.length){
    const menu=select('手动调出名额',list.map(n=>[n.key,backName(names,n)+'  '+n.count+' → '+(n.count-1)]),list[0].key,()=>{});
    const row=el('div',null,'tree-bar');row.append(menu,button('从此组调出',()=>pick(menu.value)));d.append(row);
   }
   if(budget<120)d.append(button('扩大总预算至 '+(budget+1)+' 条',()=>pick('grow')));
   else d.append(el('p','总预算上限为 120 条。'));
  });
 }
 function chooseFront(g){
  const options=r.tree.fronts.filter(n=>n.eligible&&!g.locked.includes(n.key)&&
    !omitted(plan.omit,g.key,n.key)&&!real.some(t=>t.backKey===g.key&&t.frontKey===n.key));
  pop('指定前置 · '+backName(names,g),(d,close)=>{
   d.append(el('p',options.length?'仅列出普通池已达标的前置。通过入场复核后固定该组合，复核失败时为它保留空位。':'暂无可选前置，等待普通池产生合格候选。'));
   if(options.length){
    const menu=select('候选前置',options.map(n=>[n.key,n.name+' · '+n.key.slice(-5)]),options[0].key,()=>{});
    d.append(menu,button('指定并固定组合',()=>{close();editGroup(g,n=>n.locked.push(menu.value));},'primary'));
   }
  });
 }
 function exportPair(t){
  pop('加入导出草稿',(d,close)=>{
   d.append(el('p',t.name),el('p','仅固定在所选目标的导出草稿中。生成前仍需预览和检查额度。'));
   const status=el('p');status.setAttribute('role','status');
   const client=select('导出客户端',[['mihomo','Clash Verge'],['concord','FlClash']],'mihomo',()=>load());
   const profile=select('发布订阅',[],'',()=>{});
   const add=button('加入选定订阅',async()=>{
    const target=client.value,id=profile.value;
    const prefix='/api/subscriptions/'+(target==='concord'?'concord/':'')+(id?'profiles/'+id+'/':'');
    add.disabled=true;
    try{
     await json(prefix+'export-draft?target='+target,{target,action:'pin-monitored',frontKey:t.frontKey,backKey:t.backKey,version:t.version});
     close();showMessage('已加入所选导出草稿。已打开的配置页请刷新后再编辑。');
    }catch{status.textContent='加入失败，请核对组合版本、指定后置、排除设置和订阅状态。';add.disabled=false;}
   });
   async function load(){
    const target=client.value;
    add.disabled=true;profile.replaceChildren();
    try{
     const state=await json('/api/subscriptions/'+(target==='concord'?'concord/':'')+'export-state?target='+target);
     if(client.value!==target||state.target!==target)return;
     for(const [id,c] of Object.entries(state.clients??{}))if(c.chain&&![...client.options].some(o=>o.value===id))
      client.add(new Option(c.label+(c.legacy?'':' · 实验性'),id));
     for(const item of state.profiles??[{id:'',name:'默认订阅'}])profile.add(new Option(item.name,item.id));
     add.disabled=!profile.options.length;status.textContent='';
    }catch{status.textContent='无法读取订阅列表，请重试。';}
   }
   d.append(client,profile,add);load();
   d.append(status);
  });
 }
 function review(){
  pop('确认监控池调整',(d,close)=>{
   const changes=el('ul');
   for(const g of groups){
    const before=savedGroups.get(g.key),label=backName(names,g);
    if(!before||g.count!==before.count)changes.append(el('li',label+' · '+(before?.count??0)+' → '+g.count+' 条'));
    if(!before||g.pinned!==before.pinned)changes.append(el('li',label+(g.pinned?' · 固定后置':' · 允许后置轮换')));
    const old=before?.locked??[];
    for(const k of new Set([...g.locked,...old]))if(g.locked.includes(k)!==old.includes(k))
      changes.append(el('li',(g.locked.includes(k)?'固定组合 · ':'解除固定 · ')+labelFor(fronts,k)+' → '+label));
   }
   for(const g of base.groups)if(!byKey.has(g.key))changes.append(el('li','移出后置 · '+backName(names,g)));
   for(const [p,other,label] of [[plan,base,'排除'],[base,plan,'恢复候选']])for(const [b,f] of p.omit)
    if(!omitted(other.omit,b,f))changes.append(el('li',label+' · '+labelFor(fronts,f)+' → '+labelFor(names,b)));
   if(base.client!==plan.client)changes.append(el('li','跟随选择 · '+({verge:'Clash Verge',flclash:'FlClash',manual:'关闭'})[plan.client]));
   if(base.followGroup!==plan.followGroup)changes.append(el('li','跟随策略组 · '+(plan.followGroup||'自动识别')));
   d.append(el('p','总预算 '+base.budget+' → '+budget+' 条，保留 '+kept.size+' 条，待补 '+vacancies+' 条。'),changes);
   if(removed.length){
    const list=el('ul');for(const t of removed)list.append(el('li',t.name));
    d.append(el('strong','预计轮出 '+removed.length+' 条'),list);
   }
   if(!r.settings.preferences?.groups)d.append(el('p','应用将切换到独立探索，取代原来的矩阵或权重分配。未固定的后置可按周期轮换。'));
   if(groups.some(g=>!g.pinned&&g.locked.length))d.append(el('p','固定组合所在的后置会保留到该组合解除固定。'));
   d.append(el('p','下一自然轮次按最新成绩执行，候选须通过复核。历史记录和导出设置保留。'));
   const status=el('p');status.setAttribute('role','alert');
   const apply=button('应用调整',async()=>{
    if(writing)return;
    apply.disabled=true;writing=true;
    try{
     await write('/api/chain/settings',{preferences:plan});draft=null;editing=false;close();
    }catch(e){status.textContent=e.message==='CHAIN_TREE_CHANGED'?'名单或设置已改变，请撤销修改并刷新后重新调整。':'保存失败，请核对名额与成员是否仍然有效。';apply.disabled=false;}
    finally{writing=false;rebuild();}
   },'primary');
   const bottom=el('div',null,'tree-bar');bottom.append(button('返回修改',close),apply);d.append(status,bottom);
  });
 }

 const fragment=document.createDocumentFragment();
 root.classList.toggle('view-only',!editing);
 $('focus-settings').textContent=editing?'名额与分组设置':'管理分组';
 if(editing){
  const bar=el('div',null,'tree-changes');
  bar.append(el('span','正在编辑分组 · '+assigned(groups)+' / '+budget+' 条'),
   button('取消编辑',()=>{if(!writing){draft=null;editing=false;rebuild();}}));
  fragment.append(bar);
 }
 const exploration=r.tree.exploration;
 const progress=new Map(exploration?.groups.map(n=>[n.key,n]));
 const waiting=exploration?.pending.filter(n=>!byKey.has(n.key))??[];
 const adjustBudget=()=>pop('调整组合总预算',(d,close)=>{
  const count=el('input');count.type='number';count.min=Math.max(assigned(groups),2);count.max=120;count.value=budget;
  count.setAttribute('aria-label','组合预算');count.required=true;
  d.append(el('p','已分配 '+assigned(groups)+' 个名额。缩减预算前请先减少各组名额。'),count,button('预览',()=>{
    if(!count.reportValidity())return;close();update(p=>{p.budget=count.valueAsNumber;});
  },'primary'));
 });
 const showExcluded=()=>pop('已排除的监控组合',(d,close)=>{
  if(!plan.omit.length)d.append(el('p','暂无排除组合。'));
  for(const [b,f] of plan.omit){
   const row=el('div',null,'tree-bar');row.append(el('span',labelFor(fronts,f)+' → '+labelFor(names,b)),button('恢复候选',()=>{
    close();update(p=>{p.omit=p.omit.filter(n=>n[0]!==b||n[1]!==f);});
   }));d.append(row);
  }
 });
 const showWaiting=()=>pop('待探索后置',(d,close)=>{
   d.append(el('p','优先未测试的后置，再按离开时间排列。立即探索会替换所选组并沿用其名额，需预览并应用。'));
   const sources=groups.filter(g=>movable(g)&&progress.get(g.key)?.status!=='client');
   const options=sources.map(g=>[g.key,backName(names,g)+' · '+g.count+' 条']);
   const menu=select('选择要移出的后置',options,options.find(([k])=>k===exploration.out)?.[0]??options[0]?.[0]??'',()=>{});
   if(sources.length)d.append(el('span','从此组接替名额 '),menu);
   else d.append(el('p','没有可替换的组。可解除固定或在主表添加后置。'));
   for(const n of waiting){
    const row=el('div',null,'tree-bar explore-option');
    const choose=button('立即探索',()=>{
     const from=menu.value;
     close();expanded.add(n.key);
     update(p=>{p.groups.find(g=>g.key===from).key=n.key;});
    });
    choose.disabled=!sources.length||!editable;
    row.append(el('strong',labelFor(names,n.key)),el('span',n.coolingUntil?'自动轮换冷却至 '+new Date(n.coolingUntil).toLocaleString():n.left?'上次离开 '+new Date(n.left).toLocaleDateString()+' · 已测试 '+n.tested+' · 记忆 '+n.remembered+' 条':n.seen?'历史已测':'尚未测试'),choose);
    d.append(row);
   }
  });

 // No persistent management strip. Keep review actions visible while editing.
 if(dirty){
  const changes=el('div',null,'tree-changes');
  const summary=stale?'名单已变化，请撤销后重新调整。':[
    '调整未应用',vacancies?'待补 '+vacancies:'',removed.length?'预计轮出 '+removed.length:'',
    remaining?'可用 '+remaining:''
  ].filter(Boolean).join(' · ');
  const undo=button('撤销修改',()=>{draft=null;rebuild();});
  const confirm=button('预览调整',review,'primary');
  undo.disabled=writing;confirm.disabled=!editable||!groups.length;
  changes.append(el('span',summary),undo,confirm);fragment.append(changes);
 }
 const help=$('tree-help');
 help.replaceChildren(el('strong','后置与前置'),el('p','点后置名称展开前置组合，点前置名称查看出口 IP 和核验详情。固定后置后，组内前置仍可轮换。固定组合会同时保留所在后置。'),
  el('p','地区汇总全组有效核验。不同组合的出口不一致时会提示多地区或多出口 IP。波动需至少两个计入均速的样本且均速大于零，悬停查看测速口径。'));
 if(exploration)help.append(el('strong','持续失败'),
  el('p','单条组合连续失败 30 轮，同组对照正常时可提前更换前置。整组失效满 6 小时且其他组正常时可提前换组。固定组合与固定或跟随的后置受保护，多组同时异常时暂停淘汰。'),
  el('strong','后置评分'),
  el('p','综合分越高越好。最佳三条路径的平均风险占 50%，优质路径数量占 25%（最多计 5 条），近 7 天至少一路成功的有效轮次比例占 25%。'),
  el('p','风险分不高于 5 且当前版本通过验证的达标路径计为优质。每个前置累计 30 个有效样本后计入已测数量。'));
 function manage(){
  pop('分组管理',(d,close)=>{
   const form=el('div',null,'tree-manage');
   const field=(text,control)=>{const label=el('label',text);label.append(control);form.append(label);};
   const go=fn=>()=>{close();return fn();};
   const spare=[...names].filter(([key])=>!byKey.has(key));
   const add=select('添加后置',[['','选择后置'],...spare],'',key=>{if(key){close();changeLimit({key},true);}});
   const client=select('跟随客户端',[['manual','不跟随'],['verge','Clash Verge'],['flclash','FlClash']],plan.client,v=>{
    close();update(p=>{p.client=v;p.followGroup='';});
   });
   add.disabled=!editable||!spare.length;client.disabled=!editable;
   const budgetBtn=button('调整预算',go(adjustBudget));budgetBtn.disabled=!editable;
   const budgetRow=el('div',null,'tree-bar');
   budgetRow.append(el('strong','已分配 '+assigned(groups)+' / '+budget+' 条'),budgetBtn);
   form.append(budgetRow);
   field('添加后置',add);field('跟随客户端',client);
   const msg=el('p',exploration?'独立探索 · 后置每 '+(r.settings.backRotationDays??7)+' 天最多轮换 1 个，保护期 '+(r.settings.backProtectionDays??7)+' 个有效日。':
     r.settings.preferences?.enabled?'按权重分配':'均衡探索');
   if(plan.client!=='manual'){
    const live=plan.client===r.focus?.client?r.focus:null;
    const current=plan.followGroup===base.followGroup?live:null;
    const options=[...new Set([plan.followGroup,...(live?.options??[])])].filter(Boolean);
    const auto=!plan.followGroup&&current?.group?'自动识别（'+current.group+'）':'自动识别';
    const picker=select('跟随策略组',[['',auto],...options.map(n=>[n,n])],plan.followGroup,v=>{
     close();update(p=>{p.followGroup=v;});
    });
    picker.disabled=!editable||!options.length;
    field('跟随策略组',picker);
    msg.textContent+=' · '+({offline:'客户端离线',active:'正在跟随',observing:'等待稳定 15 分钟',unmatched:'无法确定唯一出口，请检查当前选择或手动指定策略组'}[current?.status]??'应用后将在下一轮读取可选策略组');
    if(current?.current)msg.textContent+=' · 当前出口 '+labelFor(names,current.current);
    if(!groups.some(movable))msg.textContent+=' · 没有可调剂的后置';
   }
   form.append(msg);
   if(!dirty&&exploration?.out&&exploration.in){
    const when=new Date(exploration.due).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    form.append(el('p','最早 '+when+' 复评 · '+labelFor(names,exploration.out)+' → '+labelFor(names,exploration.in)));
   }
   const actions=el('div',null,'tree-bar');
   if(exploration){
    const pool=button('待探索后置 '+waiting.length,go(showWaiting));pool.disabled=!waiting.length;
    actions.append(pool);
   }
   const omit=button('已排除 '+plan.omit.length,go(showExcluded));omit.disabled=!plan.omit.length;
   actions.append(omit);
   const allOpen=groups.length&&groups.every(g=>expanded.has(g.key));
   const expand=button(allOpen?'全部收起':'全部展开',go(()=>{
    for(const g of groups)if(allOpen)expanded.delete(g.key);else expanded.add(g.key);
    rebuild();
   }));
   const more=button('高级分配设置',go(advanced),'tree-link');
   more.disabled=dirty;
   const bottom=el('div',null,'tree-bar');bottom.append(expand,more);
   form.append(actions,bottom);d.append(form);
  });
 }
 const label=el('div',null,'tree-main tree-label');
 for(const title of ['后置节点','在监 / 目标','在线','已核验',...(editing?['目标组合数','后置轮换','']:['状态'])])label.append(el('span',title));
 fragment.append(label);
 if(filtering&&!state.filtered.length)fragment.append(el('p','没有符合筛选条件的组合。','tree-panel'));
 const scheduled=!dirty?r.tree.scheduled:null;
 for(const g of [...groups,...base.groups.filter(g=>!byKey.has(g.key)).map(g=>({...g,count:0}))]){
  const k=g.key,name=backName(names,g),open=expanded.has(k),paths=real.filter(t=>t.backKey===k);
  const shown=paths.map(t=>visible.get(t.key)).filter(Boolean);
  if(filtering&&!shown.length)continue;
  const online=paths.filter(t=>ranks.get(t.key)?.currentState==='success').length;
  const exits=paths.map(exitFor);
  const {label:region,verified,warning}=treeExitSummary(exits,display);
  const group=el('section',null,'tree-group'),row=el('div',null,'tree-main'+(open?' is-open':''));
  const title=button((open?'▾  ':'▸  ')+name,()=>toggle(g),'tree-name');
  title.setAttribute('aria-expanded',open);title.title=name;
  const titleBox=el('div',null,'tree-title');titleBox.append(title);
  const location=el('span',(warning?'⚠ ':'')+region,'tree-region'+(warning?' tree-wait':''));
  location.setAttribute('aria-label','出口地区 '+region);
  titleBox.append(location);
  if(display.has('ipRisk')&&paths.length){
   const scores=paths.map((t,i)=>exitReputation({exit:exits[i],configVersion:t.configVersion,
    exclusionActive:ranks.get(t.key)?.exclusionActive},state.reputation)?.score).filter(Number.isFinite);
   const min=Math.min(...scores),max=Math.max(...scores);
   const risk=el('small','IP 风控分 '+(!scores.length?'—':min===max?min:min+'–'+max));
   risk.title='已评分组合 '+scores.length+' / '+paths.length;
   titleBox.append(risk);
  }
  if(!names.has(k))titleBox.append(el('small','来源已失效','tree-out'));
  else if(!g.count)titleBox.append(el('small','预计移出','tree-out'));
  else {
   const out=paths.filter(t=>!kept.has(t.key)||scheduled?.out===t.key).length;
   const incoming=g.count-paths.length+out;
   const hints=[g.locked.length?'固定组合 '+g.locked.length:'',out?'预计轮出 '+out:'',
    incoming>0?(scheduled?.back===k?'预计轮入 1'+(incoming>1?' · 待补 '+(incoming-1):''):'待补 '+incoming):''].filter(Boolean);
   if(hints.length)titleBox.append(el('small',hints.join(' · '),'tree-wait'));
  }
  const metric=progress.get(k);
  if(metric&&g.count&&metric.status!=='missing'){
   const status=metric.outageMinutes>=30?'整组异常 '+metric.outageMinutes+' 分钟'+(!movable(g)?' · 固定保留':metric.status==='client'?' · 客户端跟随':''):!movable(g)?'固定保留':metric.status==='client'?'客户端跟随':metric.remaining?
    '保护剩余 '+Math.ceil(metric.remaining/3600000)+' 小时':metric.tested<metric.required?'继续探索':
    metric.status==='mature'?(!dirty&&exploration.out===k?'可能轮出':'成熟'):'积累成绩';
   const line=el('small',status+' · 已测前置 '+metric.tested+'（目标 '+metric.required+'）'+' · 综合分 '+fmt(metric.score),'explore-stats');
   line.title='优质路径 '+metric.goodCount+' 条 · 最佳路径平均风险 '+fmt(metric.risk,2)+' · 近 7 天可用性 '+(metric.availability==null?'—':fmt(metric.availability*100,2)+'%');
   titleBox.append(line);
  }
  const stat=(label,n,css)=>{const s=el('span',null,css);s.append(el('small',label+' ','tree-small'),document.createTextNode(n));return s;};
  const step=el('div',null,'tree-step');
  const less=button('−',()=>editGroup(g,n=>{n.count--; }),null,name+' 减少一条组合');
  const more=button('＋',()=>changeLimit(g),null,name+' 增加一条组合');
  less.disabled=!editable||g.count<=groupFloor(g);more.disabled=!editable||!g.count||g.count>=120;
  step.append(less,el('strong',g.count),more);
  const pin=button(g.pinned?'★ 已固定':'☆ 固定',()=>editGroup(g,n=>{n.pinned=!n.pinned;}),'tree-pin',name+' 固定后置');
  pin.setAttribute('aria-pressed',g.pinned);pin.disabled=!editable||!g.count;
  const saved=savedGroups.get(k);
  const restore=!g.count&&remaining>=saved.count;
  const drop=button(g.count?'移出':restore?'恢复':'重新添加',()=>{
   if(restore)return update(p=>{
    const pos=base.groups.indexOf(saved);
    p.groups.splice(pos,0,structuredClone(saved));
   });
   if(!g.count)return changeLimit(g,true);
   update(p=>{p.groups=p.groups.filter(n=>n.key!==k);});
  },'tree-link');
  drop.disabled=!editable||!!g.count&&(g.locked.length>0||groups.length<=1||g.pinned);
  row.append(titleBox,stat('在监',paths.length+' / '+g.count),stat('在线',online,online===paths.length&&online?'tree-good':''),stat('核验',verified),step,pin,drop);
  if(!editing){
   const status=!names.has(k)?'来源失效':paths.length<g.count?'补位中':!online?'无在线路径':
    online<paths.length?'部分未在线':g.pinned?'已固定':g.locked.length?'含固定组合':'正常';
   row.append(stat('状态',status,online<paths.length?'tree-wait':''));
  }
  group.append(row);fragment.append(group);
  if(!open)continue;
  const wrap=el('div',null,'tree-paths'),table=el('table'),thead=el('thead'),tr=el('tr'),body=el('tbody');
  table.setAttribute('aria-label',name+' 的前置组合');
  for(const [key,text] of [['','搭配前置'],['','组合状态'],['riskScore','风险分'],['failureRate','失败率'],['p95','P95 毫秒'],['speed',speed?.title??'均速 Mbps'],['speedCV','速度波动'],['downloadScore','下载质量分'],['','组合操作']]){
   const th=el('th');
   if(key===sortBy)th.setAttribute('aria-sort',dir===1?'ascending':'descending');
   if(!key)th.textContent=text;
   else th.append(button(text+(sortBy===key?(dir===1?' ↑':' ↓'):''),()=>{dir=sortBy===key?-dir:['speed','downloadScore'].includes(key)?-1:1;sortBy=key;rebuild();},'tree-link'));
   tr.append(th);
  }
  thead.append(tr);table.append(thead,body);wrap.append(table);group.append(wrap);
  const value=t=>sortBy==='downloadScore'?download?.value(t):sortBy==='speed'?speed?.value(t):sortBy==='speedCV'?variation?.value(t):t[sortBy];
  shown.sort((a,b)=>value(a)==null?(value(b)==null?0:1):value(b)==null?-1:dir*(value(a)-value(b)));
  for(const t of shown){
   const path=el('tr'),front=labelFor(fronts,t.frontKey),fixed=g.locked.includes(t.frontKey);
   const excluded=omitted(plan.omit,k,t.frontKey);
   const outgoing=!kept.has(t.key)||scheduled?.out===t.key;
   const failed=['timeout','connection_failure','http_status'].includes(t.currentState);
   const stateText=excluded?'待排除':outgoing?'预计轮出':t.exclusionActive?'排除时段':failed?'离线':t.currentState!=='success'?'待检测':t.rankingEligible?'正式榜':'观察中';
   const td=el('td'),actions=el('td');
   td.append(button(front,()=>details(t),'tree-link'));td.firstChild.title=t.name;if(t.ruleTags?.length)td.append(el('small',' '+t.ruleTags.join(' · ')));if(fixed&&!editing)td.append(el('small',' 已固定'));
   const lock=button(fixed?'★ 已固定':'固定',()=>editGroup(g,n=>{n.locked=fixed?n.locked.filter(v=>v!==t.frontKey):[...n.locked,t.frontKey];}),'tree-link');
   lock.disabled=!editable||!g.count||excluded||(!fixed&&g.count<=g.locked.length);
   const exclude=button(excluded?'撤销排除':'排除',()=>update(p=>{
    if(excluded)p.omit=p.omit.filter(v=>v[0]!==k||v[1]!==t.frontKey);
    else p.omit.push([k,t.frontKey]);
   }),'tree-link');
   exclude.disabled=!editable||fixed||!g.count;
   actions.append(lock,exclude,button('加入导出',()=>exportPair(t),'tree-link'));
   path.append(td,el('td',stateText,outgoing||failed?'tree-out':stateText==='正式榜'?'tree-good':'tree-wait'),
     el('td',fmt(t.riskScore,2)),el('td',t.failureRate==null?'—':fmt(t.failureRate*100)+'%'),el('td',fmt(t.p95,0)),
     el('td',fmt(speed?.value(t))),el('td',variation?.format(variation.value(t))??'—'),el('td',fmt(download?.value(t))),actions);
   if(speed?.hint)path.children[5].title=path.children[6].title=path.children[7].title=speed.hint(t);
   body.append(path);
  }
  const pending=g.locked.filter(key=>!paths.some(t=>t.frontKey===key));
  const vacancy=g.count-paths.filter(t=>kept.has(t.key)).length;
  const candidate=scheduled?.back===k?scheduled.front:null;
  if(candidate&&!pending.includes(candidate))pending.unshift(candidate);
  if(!filtering)for(let i=0;i<Math.max(vacancy,pending.length);i++){
   const key=pending[i],path=el('tr',null,'tree-gap'),info=el('td',key===candidate&&key?'预计轮入 · 待复核':key?'指定前置 · 等待资格及复核':'等待合格前置');
   info.colSpan=tr.childElementCount-2;
   const control=el('td');
   if(key&&g.locked.includes(key))control.append(button('解除指定',()=>editGroup(g,n=>{n.locked=n.locked.filter(f=>f!==key); }),'tree-link'));
   else if(!key)control.append(button('指定前置',()=>chooseFront(g),'tree-link'));
   path.append(el('td',key?labelFor(fronts,key):'＋ 空位 '+(i+1)),info,control);body.append(path);
  }
 }
 const scroll=[...root.querySelectorAll('.tree-paths')].map(n=>n.scrollLeft);
 root.replaceChildren(fragment);
 root.querySelectorAll('.tree-paths').forEach((n,i)=>{n.scrollLeft=scroll[i]??0;});
 return ()=>{
  if(writing)return;
  if(editing)return manage();
  editing=true;rebuild();
 };
}
