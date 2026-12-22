import {initializeAppearance} from './presentation.mjs';
initializeAppearance();
const $=id=>document.getElementById(id);
const E=(type,text,cls)=>{
  const el=document.createElement(type);
  if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
};
const line=(...children)=>{const row=E('div',null,'line');row.append(...children);return row;};
const button=(name,run)=>{const b=E('button',name);b.onclick=run;return b;};
const title=(name,input)=>{const label=E('label',name);label.append(input);return label;};
const modes={preview:'仅模拟',auto:'自动轮换',off:'关闭'};
const pools={ordinary:'普通池',chain:'链式池'};
const date=at=>new Date(at).toLocaleString('zh-CN',{hour12:false});
const decimal=x=>Number.isFinite(x)?String(Number(x.toFixed(2))):'—';
const percent=x=>Number.isFinite(x)?decimal(x*100)+'%':'—';
const errors={RULES_CHANGED:'其他窗口已修改方案。放弃本页修改后重新读取。',RULE_FORMULA:'公式无效，请检查可用变量、括号和参数数量。',
  INVALID_RULES:'无法保存，请检查名称、条件、数值范围和最短跨度。跨度须小于测速窗口。',
  CONFIRM_AUTO:'请明确确认启用自动轮换。',REVIEW_NOT_FOUND:'该记录已过期。'};
let book,selected,schema,dirty=false,busy=false,generation=0,baseline;
const plan=()=>book.plans.find(p=>p.id===selected);
function message(text,error=false){
  $('message').textContent=text;$('message').classList.toggle('warn',error);
  if(error)$('message').scrollIntoView({block:'nearest'});
}
async function api(data,query=''){
  const r=await fetch('/api/rules'+query,data?{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(data)}:{});
  const result=await r.json();
  if(!r.ok)throw Error(errors[result.error]??'读取或保存失败，请稍后重试。');
  return result;
}
function invalidate(){
  generation++;$('decisions').hidden=true;$('normal').replaceChildren();
  $('summary').textContent='使用当前编辑内容进行模拟。不会修改名单、产生测速流量或发布配置。';
}
function changed(){
  dirty=true;invalidate();message('有未保存的修改。可先模拟查看影响。');
}
function select(values,value,change,name){
  const el=E('select');el.setAttribute('aria-label',name);
  for(const [id,label] of Object.entries(values))el.add(new Option(label,id));
  el.value=value;el.onchange=()=>{changed();change(el.value);};return el;
}
function input(o,key,label,range){
  const el=E('input');el.setAttribute('aria-label',label);
  if(typeof o[key]==='boolean'){
    el.type='checkbox';el.checked=o[key];el.onchange=()=>{o[key]=el.checked;changed();};
  }else{
    if(typeof o[key]==='number'){
      el.type='number';el.step='any';el.required=true;
      if(range){[el.min,el.max,el.step]=range;el.title=range[0]+' – '+range[1];}
    }else{el.maxLength=48;el.required=true;}
    el.value=o[key];el.oninput=()=>{o[key]=el.type==='number'?el.valueAsNumber:el.value;changed();};
  }
  return el;
}
function formula(o,key,label,names){
  const field=E('textarea');field.rows=2;field.maxLength=256;field.value=o[key];
  field.oninput=()=>{o[key]=field.value;changed();};
  const row=title(label,field);row.className='formula';
  row.append(E('small','允许 + - * /、括号、min、max、abs、sqrt、clamp、共享参数和以下变量。'),
    E('small',names.map(n=>n+' '+(schema.fields[n]??({speedLimit:'低速线',cvLimit:'波动上限',lowLimit:'占比下限'})[n])).join(' · ')));
  return row;
}
function summary(){
  const p=plan();
  $('modeHint').textContent=p.enabled?Object.keys(pools).map(k=>pools[k]+' · '+modes[p[k].mode]).join('　'):'方案已停用，沿用系统默认';
  $('hint').textContent=p.id===book.active?'当前方案的修改保存后生效。停用后恢复系统规则。':'保存修改会保存所有方案的编辑，执行方案保持不变。选择“保存并使用”可切换方案。';
}
function drawPools(){
  const p=plan();$('pools').replaceChildren();
  for(const [key,name] of Object.entries(pools)){
    const c=p[key],box=E('details'),grid=E('div',null,'parameters');
    const caption=E('summary');
    const update=()=>caption.textContent=name+' · '+modes[c.mode]+' · 每 '+c.interval+' 天评价，7 天内最多 '+c.weekly+' 条';
    update();box.ontoggle=update;
    const mode=select(modes,c.mode,v=>{c.mode=v;summary();update();},name+'执行方式');
    grid.append(title('执行方式',mode),title('统计口径',select({unified:'跟随下载测速设置',legacy:'旧版 · 同版本成功样本'},c.basis??'legacy',v=>c.basis=v,name+'统计口径')));
    const specs={...schema.defaults};
    if(key==='chain')specs.perBack=['同后置每 7 天上限',1,1,30,1];
    for(const [k,[label,,...range]] of Object.entries(specs))grid.append(title(label,input(c,k,name+label,range)));
    box.append(caption,grid,E('small','比例用 0 到 1 的小数。均速低于低速线且低速占比达标，、CV 超限或命中触发规则时才考虑轮出。公式缺值不轮出。评分越高越优先。'),
      formula(c,'formula','质量优先级公式',schema.qualityNames));
    if(key==='chain')box.append(E('small','只替换通过复核的完整路径。同后置需有健康对照，均衡矩阵只提供建议。'));
    $('pools').append(box);
  }
  $('policy').replaceChildren(line(...Object.entries({normal:'常规轮换',early:'持续故障提前轮出',explore:'后置探索轮换'})
    .map(([k,n])=>title(n,input(p,k,n)))));
  const params=E('div',null,'parameters');
  params.append(title('普通池每轮上限',input(p,'batch','每轮上限',[1,5,1])),
    title('提前轮出连续失败次数',input(p,'minFailures','连续失败次数',[30,1440,1])));
  $('policy').append(params,formula(p,'risk','风险公式（riskScore 指系统原始分）',schema.riskNames));
}
const condition=()=>({field:'p95',op:'gt',value:500});
const group=()=>({join:'all',items:[condition()]});
const newRule=()=>({name:'新规则',enabled:true,scope:'all',when:group(),action:'tag',tag:'高延迟'});
function drawCondition(n,rule,depth,remove){
  if(n.items){
    const box=E('div',null,'group');
    const bar=line(select({all:'全部满足',any:'任一满足'},n.join,v=>n.join=v,'条件关系'),
      button('加条件',()=>{n.items.push(condition());redraw();}));
    if(depth<3)bar.append(button('加条件组',()=>{n.items.push(group());redraw();}));
    if(remove)bar.append(button('移除组',remove));
    box.append(bar);
    n.items.forEach((c,i)=>box.append(drawCondition(c,rule,depth+1,n.items.length>1?()=>{n.items.splice(i,1);redraw();}:null)));
    return box;
  }
  const fields={...schema.fields};if(rule.action==='tag')delete fields.tag;
  const pick=select(fields,n.field,v=>{
    n.field=v;n.op=v==='tag'?'has':schema.strings.includes(v)?'eq':'ge';
    n.value=schema.strings.includes(v)?'':0;redraw();
  },'条件字段');
  const ops=n.field==='tag'?{has:'有标签',lacks:'无标签'}:schema.strings.includes(n.field)?
    {eq:'等于',ne:'不等于',contains:'包含'}:{gt:'>',ge:'≥',eq:'=',ne:'≠',lt:'<',le:'≤'};
  const row=line(pick,select(ops,n.op,v=>n.op=v,'比较方式'));
  const number=!schema.strings.includes(n.field);
  if(number&&(plan().parameters.length||typeof n.value==='string')){
    const names=Object.fromEntries(plan().parameters.map(p=>[p.name,p.name]));
    if(typeof n.value==='string'&&!Object.hasOwn(names,n.value))names[n.value]=n.value+'（已失效）';
    row.append(select({'':'指定值',...names},typeof n.value==='string'?n.value:'',v=>{n.value=v||0;redraw();},'取值方式'));
  }
  if(!number||typeof n.value==='number')row.append(input(n,'value','比较值'));
  if(remove)row.append(button('移除',remove));return row;
}
function redraw(){changed();drawRules();}
function drawParameters(){
  const root=$('parameters'),params=plan().parameters;
  root.replaceChildren();
  for(const entry of params){
    const name=input(entry,'name','参数名');
    name.onchange=drawRules;
    root.append(line(title('参数名',name),title('数值',input(entry,'value','参数值')),
      button('删除参数',()=>{params.splice(params.indexOf(entry),1);drawParameters();redraw();})));
  }
  $('addParam').disabled=params.length>=16;
}
function drawRules(){
  const root=$('rules'),rules=plan().rules;
  root.replaceChildren();
  rules.forEach((r,i)=>{
    const box=E('div',null,'rule');
    const action=select(schema.actions,r.action,v=>{
      const cycle=n=>n.items?n.items.some(cycle):n.field==='tag';
      if(v==='tag'&&cycle(r.when)){action.value=r.action;message('请先移除引用标签的条件，避免循环。',true);return;}
      r.action=v;r.tag=v==='tag'?'新标签':'';redraw();
    },'执行动作');
    const head=line(title('启用',input(r,'enabled','启用规则')),input(r,'name','规则名称'),
      select({all:'两个池',...pools},r.scope,v=>r.scope=v,'适用监控池'),
      button('复制',()=>{rules.splice(i+1,0,structuredClone(r));redraw();}),
      button('删除规则',()=>{rules.splice(i,1);redraw();}));
    const effect=line(E('span','执行'),action);
    if(r.action==='tag')effect.append(input(r,'tag','标签名称'));
    box.append(head,drawCondition(r.when,r,0),effect);root.append(box);
  });
  $('add').disabled=rules.length>=48;$('example').disabled=rules.length>=48;
}
function render(){
  $('plans').replaceChildren();
  for(const p of book.plans){
    const b=button(p.name,()=>{selected=p.id;render();});
    b.append(E('small',(book.active===p.id?'正在使用 · ':'')+(p.enabled?p.rules.length+' 条自定义规则':'已停用')));
    b.setAttribute('aria-pressed',String(p.id===selected));$('plans').append(b);
  }
  $('remove').disabled=selected===book.active;
  $('copy').disabled=$('new').disabled=book.plans.length>=12;
  $('name').value=plan().name;$('enabled').checked=plan().enabled;
  drawPools();drawParameters();drawRules();summary();invalidate();
}
function create(copy){
  const p=structuredClone(copy?plan():schema.template);
  p.id=crypto.randomUUID();p.name=copy?p.name.slice(0,44)+' 副本':'新方案';
  book.plans.push(p);selected=p.id;changed();render();$('name').select();
}
function load(data){
  book=data.book;schema=data.schema;baseline=structuredClone(book);selected=book.active;dirty=false;
  $('active').textContent='当前使用 '+plan().name+' · v'+book.revision;
  $('layout').hidden=false;$('system').replaceChildren();
  for(const [name,info] of schema.system)$('system').append(E('dt',name),E('dd',info));
  $('history').replaceChildren();
  if(!data.history.length)$('history').append(E('small','首次保存后可在这里回滚。'));
  for(const h of data.history){
    const b=button('回滚至 v'+h.revision+' · '+h.name,()=>save('rollback',h.revision));
    b.append(E('small',date(h.at)));$('history').append(b);
  }
  render();
}
async function save(action,to){
  if(busy)return;
  const draft=structuredClone(book);
  if(action==='apply')draft.active=selected;
  const p=draft.plans.find(p=>p.id===draft.active);
  const auto=action!=='reset'&&p.enabled&&Object.keys(pools).some(k=>p[k].mode==='auto');
  if(action==='rollback'&&!confirm('回滚至 v'+to+'？该版本可能包含自动轮换或导出筛选。当前编辑将被替换。'))return;
  if(action==='reset'&&!confirm('恢复系统默认并替换全部方案？已保存的版本可回滚。'))return;
  if(action!=='rollback'&&auto&&!confirm('启用自动质量轮换？采集器将复核替补并按规则更换成员。建议先模拟。'))return;
  if(['save','apply'].includes(action)&&JSON.stringify(p)!==JSON.stringify(baseline.plans.find(v=>v.id===baseline.active))&&
    (p.risk!==schema.template.risk||p.rules.some(r=>r.enabled&&['preferExport','blockExport'].includes(r.action)))&&
    !confirm('评分或筛选会影响后续导出和已启用的自动发布。确认使用此方案？'))return;
  busy=true;$('layout').inert=true;
  try{
    load(await api({action:action==='apply'?'save':action,to,revision:book.revision,book:draft,confirmAuto:auto||action==='rollback'}));
    message('已保存。采集器在下一轮读取新规则。');await historyList();
  }catch(e){message(e.message,true);}finally{busy=false;$('layout').inert=false;}
}
async function historyList(){
  const pool=$('pool').value;
  $('review').replaceChildren(new Option('当前名单',''));$('simulate').textContent='模拟当前方案';invalidate();
  const records=await api(null,'?history='+pool);
  if(pool!==$('pool').value)return;
  for(const r of records)$('review').add(new Option(date(r.at)+' · v'+r.revision+' · '+modes[r.mode]+' · 已换 '+r.applied,r.at));
}
function show(review,replay){
  const summary=$('summary');
  if(!review){summary.textContent='此监控池尚未开始采集。';return;}
  const selected=new Set(review.selected);
  summary.textContent=(replay?'历史回放 · ':'模拟 · ')+date(review.at)+' · '+review.plan+' · '+review.checks.length+
    ' 条线路 · 建议轮出 '+selected.size+' 条 · 可用周名额 '+review.remaining+'。'+(review.error??review.note??'')+
    (review.basis&&!review.basis.legacy?' 设置 v'+review.basis.revision+' · '+(review.basis.cross?'交叉':'单址')+' · '+(review.basis.zeroFailures?'失败计零':'仅成功')+'。':' 旧版同版本成功样本。')+
    (replay?' 保留当时的指标、判定和执行结果，另列当前草稿重算的风险与动作。':' 替补须在执行时通过复核。')+
    (replay&&!review.comparable?' 统计口径、窗口或低速线已改变，历史不重算质量优先级。':'')+
    (!replay&&review.next?' 原周期下次评价 '+date(review.next):'');
  if(review.normal){
    const box=E('details'),r=review.normal;
    box.append(E('summary','普通池常规轮换预估 · '+(r.enabled?'沿用原周期':'已暂停')),
      E('p','按当前证据预估，实际轮次会重新核对。轮出 '+(r.out.join('、')||'无')+'。轮入 '+(r.into.join('、')||'无')+'。提前轮出 '+(r.early.join('、')||'无')+'。'));
    $('normal').append(box);
  }
  const body=$('decisions').tBodies[0];body.replaceChildren();
  for(const n of review.checks.sort((a,b)=>Number(selected.has(b.key))-Number(selected.has(a.key))||(b.score??0)-(a.score??0))){
    const tr=E('tr'),name=E('td',n.name);
    if(n.ruleTags.length)name.append(E('small',n.ruleTags.join(' · ')));
    const pair=(a,b)=>{const cell=E('td',a);cell.append(E('small',b));return cell;};
    const reason=E('td');
    if(selected.has(n.key)){tr.className='chosen';reason.append(E('strong','建议轮出 · '+n.trigger));}
    else reason.append(E('span',[n.trigger,n.reason].filter(Boolean).join(' · ')));
    if(n.outcome)reason.append(E('strong',' '+n.outcome));
    if(n.replacement)reason.append(E('small','候选 '+n.replacement));
    if(n.controls)reason.append(E('small','同前置异常 '+n.controls.frontBad+'/'+n.controls.front+' · 同后置异常 '+n.controls.backBad+'/'+n.controls.back));
    if(n.ruleHits.length)reason.append(E('small',n.ruleHits.join('，')));
    if(n.successes!=null)reason.append(E('small','有效均速 '+decimal(n.effectiveAvg)+' · 成功均速 '+decimal(n.successAvg)+' · 成功率 '+percent(n.successRate)+' · 失败 '+n.validFailures+' · 无效 '+n.invalid+' · 继承 '+n.inherited));
    if(n.score!=null)reason.append(E('small','质量优先级 '+decimal(n.score)));
    if(replay)reason.append(E('small','草稿风险 '+decimal(n.draft.riskScore)+(n.draft.score==null?'':' · 质量优先级 '+decimal(n.draft.score))+' · '+(n.draft.ruleHits.join('，')||'无命中')));
    tr.append(name,pair(n.tests,decimal(n.span)),E('td',decimal(n.mean)),E('td',percent(n.cv)),
      pair(percent(n.low),percent(n.rank)),pair(decimal(n.riskScore),n.baseRisk!==n.riskScore?'原 '+decimal(n.baseRisk):''),reason);
    body.append(tr);
  }
  $('decisions').hidden=!review.checks.length;
}
async function simulate(){
  invalidate();const token=generation,at=Number($('review').value)||null;
  $('summary').textContent='正在读取本地记录…';$('simulate').disabled=true;
  try{
    const result=await api({action:'simulate',pool:$('pool').value,at,book:{...book,active:selected}});
    if(token===generation)show(result,!!at);
  }catch(e){if(token===generation)$('summary').textContent=e.message;}
  finally{$('simulate').disabled=false;}
}
$('name').oninput=e=>{plan().name=e.target.value;changed();};
$('enabled').onchange=e=>{plan().enabled=e.target.checked;changed();summary();};
$('copy').onclick=()=>create(true);$('new').onclick=()=>create(false);
$('remove').onclick=()=>{book.plans=book.plans.filter(p=>p.id!==selected);selected=book.active;changed();render();};
$('addParam').onclick=()=>{
  const params=plan().parameters;
  let i=1;while(params.some(p=>p.name==='p_'+i))i++;
  params.push({name:'p_'+i,value:5});drawParameters();redraw();
};
$('add').onclick=()=>{plan().rules.push(newRule());redraw();};
$('example').onclick=()=>{
  plan().rules.push({...newRule(),name:'持续低速',tag:'低速观察',when:{join:'all',items:[
    {field:'tests',op:'ge',value:8},{field:'span',op:'ge',value:4},{field:'mean',op:'lt',value:5}]}});
  redraw();
};
$('pool').onchange=()=>historyList().catch(e=>message(e.message,true));
$('review').onchange=()=>{invalidate();$('simulate').textContent=$('review').value?'回放并比较':'模拟当前方案';};
$('simulate').onclick=simulate;
for(const id of ['apply','save','reset'])$(id).onclick=()=>save(id);
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
async function start(){
  try{load(await api());message('规则仅在本机保存。现有轮换周期、固定成员和地区名额继续有效。');await historyList();}
  catch(e){message(e.message,true);}
}
$('cancel').onclick=()=>{if(!dirty||confirm('放弃所有未保存修改？'))start();};
if(location.search==='?pool=chain'){$('pool').value='chain';$('back').href='/chain';}
start();
