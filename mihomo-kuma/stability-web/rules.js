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
  INVALID_RULES:'无法保存，请检查名称、条件和数值范围。',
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
    E('small',names.map(n=>n+' '+schema.fields[n]).join(' · ')));
  return row;
}
function summary(){
  const p=plan();
  $('modeHint').textContent=p.enabled?Object.keys(pools).map(k=>pools[k]+' · '+modes[p[k].mode]).join('　'):'方案已停用，质量轮换仅模拟';
  $('hint').textContent=book.active!==baseline.active?'导入草稿指定了新的生效方案。保存修改也会切换方案。':p.id===book.active?'当前方案的修改保存后生效。停用后恢复系统规则。':'保存修改会保存所有方案的编辑，执行方案保持不变。选择“保存并使用”可切换方案。';
}
function drawPools(){
  const p=plan();$('pools').replaceChildren();
  for(const [key,name] of Object.entries(pools)){
    const c=p[key],box=E('details'),grid=E('div',null,'parameters');
    const caption=E('summary');
    const update=()=>caption.textContent=name+' · '+modes[c.mode]+' · 每 '+c.interval+' 天轮出 '+c.percent+'%';
    update();box.ontoggle=update;
    const mode=select(modes,c.mode,v=>{c.mode=v;summary();update();},name+'执行方式');
    grid.append(title('执行方式',mode));
    for(const [k,[label,,...range]] of Object.entries(schema.defaults))grid.append(title(label,input(c,k,name+label,range)));
    grid.addEventListener('input',update);
    box.append(caption,grid,E('small','全池按分数从低到高轮出。按容量四舍五入，至少 1 条。有效失败计零，无效检测排除，全失败得 0 分。'),
      formula(c,'formula','下载质量分公式（越高越好）',schema.qualityNames));
    if(key==='chain')box.append(E('small','按完整组合排名，保留后置，逐条复核替补前置。均衡矩阵不拆组。'));
    $('pools').append(box);
  }
  $('policy').replaceChildren(line(...Object.entries({normal:'常规轮换',early:'持续故障提前轮出',explore:'后置探索轮换'})
    .map(([k,n])=>title(n,input(p,k,n)))));
  const params=E('div',null,'parameters');
  params.append(title('普通池常规轮出（%）',input(p,'normalPercent','普通池常规轮出比例',[.1,100,.1])),
    title('链式分组常规轮出（%）',input(p,'chainNormalPercent','链式分组常规轮出比例',[.1,100,.1])),
    title('普通池自定义轮换上限',input(p,'batch','自定义轮换上限',[1,5,1])),
    title('提前轮出连续失败次数',input(p,'minFailures','连续失败次数',[30,1440,1])));
  $('policy').append(params,E('small','常规轮换按容量四舍五入，至少 1 条。链式按每个后置组容量分别计算，在组内排名并更换前置。均衡矩阵按整行整列轮换。'),formula(p,'risk','风险公式（riskScore 指系统原始分）',schema.riskNames));
}
const condition=()=>({field:'p95',op:'gt',value:500});
const group=(...items)=>({join:'all',items:items.length?items:[condition()]});
const ruleModes={preview:'仅模拟',auto:'自动执行',off:'停用'};
const fields=()=>({...schema.fields,...Object.fromEntries((plan().scores??[]).map(s=>[s.name,s.label]))});
const numeric=()=>Object.fromEntries(Object.entries(fields()).filter(([k])=>!schema.strings.includes(k)&&!schema.relative.includes(k)));
const allowed=action=>schema.timing[action]??['before'];
function makeRule(name='新规则',action='tag',items=[],options={},tag='高延迟'){
  return {id:crypto.randomUUID(),name,enabled:true,action,scope:'all',tag:action==='tag'?tag:'',
    when:group(...items.map(([field,op,value])=>({field,op,value}))),
    run:{...schema.options,trigger:allowed(action)[0],...options}};
}
const interval=(sort,n,every,hours=every,direction='asc')=>({trigger:'interval',every,hours,sort,take:n,limit:n,direction,cooldown:24});
const templates={
 '持续失败轮出':()=>makeRule('持续失败轮出','rotate',[['currentFailureStreak','ge',30]],{trigger:'monitor',sort:'currentFailureStreak',take:1,limit:1,cooldown:24}),
 '常规轮出':()=>makeRule('常规轮出','rotate',[['qualified','eq',1]],{...interval('riskScore',3,24,24,'desc'),percent:true,limit:30}),
 '下载质量轮出':()=>makeRule('下载质量轮出','rotate',[['tests','ge',5]],{...interval('downloadScore',5,96,168),percent:true,limit:30,cooldown:0}),
 '优秀节点':()=>makeRule('优秀节点','tag',[['tests','ge',8],['effectiveAvg','ge',30],['successRate','ge',.95]],{hours:168},'优秀节点'),
 '优秀节点保护':()=>makeRule('优秀节点保护','protect',[['tag','has','优秀节点']]),
 '广播 IP 限制':()=>makeRule('广播 IP 限制','blockExport',[['tag','has','广播IP']]),
 '高波动节点':()=>makeRule('高波动节点','tag',[['tests','ge',8],['cv','gt',.8]],{hours:168},'高波动'),
 '低质量轮出':()=>makeRule('低质量轮出','rotate',[['tests','ge',10],['successRate','lt',.5]],interval('successRate',2,72,168)),
 '特定地区优先轮入':()=>makeRule('特定地区优先轮入','preferEntry',[['region','eq','JP']]),
 '综合评分优选':()=>{
   const s=addScore();
   if(s)return makeRule('综合评分优选','preferSelect',[[s.name,'ge',0]],{sort:s.name,hours:168});
 },
 '广播 IP 标记':()=>makeRule('广播 IP 标记','tag',[['broadcast','eq',1]],{},'广播IP'),
 '手动标签':()=>makeRule('手动标签','tag',[['key','eq','请粘贴成员标识']],{},'自定义标签'),
 '临时保护':()=>makeRule('入池保护','protect',[['residenceHours','lt',48]])
};
const editing=new WeakSet(),picked=new WeakSet();
const ops={gt:'>',ge:'≥',lt:'<',le:'≤',ne:'≠',eq:'等于',contains:'包含',has:'有标签',lacks:'无标签',between:'介于',in:'属于',missing:'缺失',present:'有值'};
function sentence(n){
  const text=n.items?n.items.map(sentence).join(n.join==='all'?' 且 ':' 或 '):
    [fields()[n.field],ops[n.op],Array.isArray(n.value)?n.value.join(n.op==='between'?' 至 ':'、'):n.value].join(' ');
  return n.not?'不满足（'+text+'）':n.items&&n.items.length>1?'（'+text+'）':text;
}
function describe(r){
  const o=r.run;
  const when=o?schema.triggers[o.trigger]+(o.trigger==='interval'?' '+o.every+' 小时':
    ['daily','weekly'].includes(o.trigger)?(o.trigger==='weekly'?'日一二三四五六'[o.weekday]:'')+' '+o.time:''):'按原策略';
  return [(pools[r.scope]??'两个池'),when,o?.hours?'近 '+o.hours+' 小时':'跟随窗口',sentence(r.when),
    o?.sort?'按'+fields()[o.sort]+(o.direction==='desc'?'降序':'升序'):'',
    o?.take?'取前 '+o.take+(o.percent?'%':' 名'):'',(schema.actions[r.action]??'旧版质量动作（已停用）')+(r.tag?'「'+r.tag+'」':'')+(o?.limit?'最多 '+o.limit+' 个':'')].filter(Boolean).join(' · ');
}
function drawCondition(n,rule,depth,remove){
  const negate=button(n.not?'取消取反':'取反',()=>{n.not=!n.not;redraw();});
  if(n.items){
    const box=E('div',null,'group');
    const bar=line(select({all:'全部满足',any:'任一满足'},n.join,v=>n.join=v,'条件关系'),
      button('加条件',()=>{n.items.push(condition());redraw();}),negate);
    if(depth<3)bar.append(button('加条件组',()=>{n.items.push(group());redraw();}));
    if(remove)bar.append(button('移除组',remove));
    box.append(bar);
    n.items.forEach((c,i)=>box.append(drawCondition(c,rule,depth+1,n.items.length>1?()=>{n.items.splice(i,1);redraw();}:null)));
    return box;
  }
  const choices=fields();if(rule.action==='tag')delete choices.tag;
  if(!rule.run?.sort)for(const k of schema.relative)delete choices[k];
  const pick=select(choices,n.field,v=>{
    n.field=v;n.op=v==='tag'?'has':schema.strings.includes(v)?'eq':'ge';
    n.value=schema.strings.includes(v)?'':0;redraw();
  },'条件字段');
  const number=!schema.strings.includes(n.field);
  const keys=n.field==='tag'?['has','lacks']:[...(number?['gt','ge','eq','ne','lt','le','between']:['eq','ne','contains']),'in','present','missing'];
  const row=line(pick,select(Object.fromEntries(keys.map(k=>[k,ops[k]])),n.op,v=>{
    const plain=!['in','between','missing','present'].includes(n.op);
    n.op=v;n.value=['missing','present'].includes(v)?null:v==='between'?[0,1]:v==='in'?[number?0:'']:plain?n.value:number?0:'';redraw();
  },'比较方式'));
  if(n.op==='between')row.append(input(n.value,0,'下限'),E('span','至'),input(n.value,1,'上限'));
  else if(n.op==='in'){
    const list=E('input');list.value=n.value.join(',');list.placeholder='逗号分隔';list.setAttribute('aria-label','集合');
    list.oninput=()=>{n.value=list.value.split(/[,，]/).map(s=>number&&s.trim()?Number(s):s.trim());changed();};row.append(list);
  }else if(n.value!==null){
    if(number&&(plan().parameters.length||typeof n.value==='string')){
      const names=Object.fromEntries(plan().parameters.map(p=>[p.name,p.name]));
      if(typeof n.value==='string'&&!Object.hasOwn(names,n.value))names[n.value]=n.value+'（已失效）';
      row.append(select({'':'指定值',...names},typeof n.value==='string'?n.value:'',v=>{n.value=v||0;redraw();},'取值方式'));
    }
    if(!number||typeof n.value==='number'){const field=input(n,'value','比较值');if(!number)field.maxLength=160;row.append(field);}
  }
  row.append(negate);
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
function updateRule(r){
  if(!r.run){
    r.id=crypto.randomUUID();
    r.run={...schema.options,mode:r.enabled?'auto':'off',trigger:allowed(r.action)[0]};
  }
  return r.run;
}
function addScore(){
  const scores=plan().scores??=[];
  if(scores.length>=12){message('每个方案最多 12 项评分。',true);return;}
  let i=1;while(scores.some(s=>s.name==='s_'+i))i++;
  const s={name:'s_'+i,label:'综合评分 '+i,formula:'effectiveAvg / (1 + riskScore / 100) / (1 + p95 / 1000)'};
  scores.push(s);changed();drawScores();return s;
}
function drawScores(){
  const list=plan().scores??[];$('scores').replaceChildren();
  for(const s of list){
    const box=E('div',null,'rule');
    const name=input(s,'label','评分名称');name.onchange=drawRules;
    box.append(line(name,E('code',s.name),button('删除评分',()=>{list.splice(list.indexOf(s),1);drawScores();redraw();})),
      formula(s,'formula','计算公式',Object.keys(numeric()).filter(k=>!k.startsWith('s_'))));
    $('scores').append(box);
  }
}
function move(r,step){
  const list=plan().rules,i=list.indexOf(r);
  if(i+step<0||i+step>=list.length)return;
  list.splice(i,1);list.splice(i+step,0,r);redraw();
}
function drawEditor(box,r,i){
  const rules=plan().rules;
  const action=select(schema.actions[r.action]?schema.actions:{[r.action]:'旧版质量动作（已停用）',...schema.actions},r.action,v=>{
    const cycle=n=>n.items?n.items.some(cycle):n.field==='tag';
    if(v==='tag'&&cycle(r.when)){action.value=r.action;message('请先移除引用标签的条件，避免循环。',true);return;}
    const o=updateRule(r);
    r.action=v;r.tag=v==='tag'?'新标签':'';
    if(!allowed(v).includes(o.trigger))o.trigger=allowed(v)[0];
    if(v==='rotate'){o.sort||='riskScore';o.limit=Math.min(o.limit||1,30);}
    redraw();
  },'执行动作');
  const head=line(input(r,'name','规则名称'),select({all:'两个池',...pools},r.scope,v=>r.scope=v,'适用监控池'),
    select(ruleModes,modeOf(r),v=>{updateRule(r).mode=v;r.enabled=v!=='off';redraw();},'规则状态'),action);
  if(r.action==='tag')head.append(input(r,'tag','标签名称'));
  box.append(head);
  const o=r.run;
  if(!o)box.append(button('设置触发、排序与数量',()=>{updateRule(r);redraw();}));
  else{
    const grid=E('div',null,'parameters');
    const param=(k,label,min,max)=>grid.append(title(label,input(o,k,label,[min,max,1])));
    grid.append(title('触发时机',select(Object.fromEntries(allowed(r.action).map(k=>[k,schema.triggers[k]])),o.trigger,v=>{o.trigger=v;redraw();},'触发时机')));
    if(o.trigger==='interval')param('every','间隔（小时）',1,8760);
    if(o.trigger==='weekly')grid.append(title('星期',select([...'日一二三四五六'],o.weekday,v=>o.weekday=Number(v),'星期')));
    if(['daily','weekly'].includes(o.trigger)){const t=input(o,'time','本机时间');t.type='time';grid.append(title('本机时间',t));}
    param('hours','窗口小时 · 0 跟随',0,336);
    grid.append(title('排序指标',select({...r.action==='rotate'?{}:{'':'原顺序'},...numeric()},o.sort,v=>{o.sort=v;redraw();},'排序指标')));
    if(o.sort)grid.append(title('顺序',select({desc:'从高到低',asc:'从低到高'},o.direction,v=>o.direction=v,'顺序')));
    grid.append(title('选取单位',select({count:'个数',percent:'百分比'},o.percent?'percent':'count',v=>{o.percent=v==='percent';redraw();},'选取单位')));
    param('take','取前 · 0 全部',0,o.percent?100:5000);
    param('limit',r.action==='rotate'?'最多轮换':'动作上限 · 0 全部',r.action==='rotate'?1:0,r.action==='rotate'?30:5000);
    param('priority','优先级 · 大值先执行',0,999);
    if(r.action==='rotate')param('cooldown','冷却（小时）',0,4320);
    box.append(grid,E('small','比例条件用 0–1。排序跳过缺值，同分按成员标识。相对指标以当前池或候选集为基准。'));
    if(r.action==='rotate')box.append(E('small','先筛选和排名，再扣除保护对象。仍需有效观察、健康对照和替补核验。普通池受每轮上限与地区名额限制，链式按后置分轮复核，均衡矩阵不拆组。自定义轮换独立于内置下载质量轮换。'));
  }
  box.append(drawCondition(r.when,r,0));
  const controls=line(button('模拟此条',()=>simulate([i])),button('上移',()=>move(r,-1)),button('下移',()=>move(r,1)),
    button('复制',()=>{
      if(rules.length>=48)return;
      const clone=structuredClone(r);updateRule(clone).mode='preview';clone.id=crypto.randomUUID();clone.enabled=true;
      rules.splice(i+1,0,clone);editing.add(clone);redraw();
    }),button('删除规则',()=>{rules.splice(i,1);redraw();}));
  if(o?.trigger==='manual'&&modeOf(r)==='auto')controls.append(button('手动执行',async()=>{
    if(dirty||selected!==book.active)return message('请先保存并使用此方案。',true);
    if(!confirm('在所选监控池下一次安全采集边界执行？轮换动作可能更换成员。'))return;
    try{await api({action:'execute',revision:book.revision,id:r.id,pool:$('pool').value,confirmAuto:true});message('已排队，一小时内有效。');}
    catch(e){message(e.message,true);}
  }));
  box.append(controls);
}
const modeOf=r=>schema.actions[r.action]&&r.enabled?r.run?.mode??'auto':'off';
function drawRules(){
  const root=$('rules'),rules=plan().rules;
  root.replaceChildren();
  const term=$('find').value.trim().toLowerCase();
  rules.forEach((r,i)=>{
    if($('filter').value&&$('filter').value!==modeOf(r)||!(r.name+describe(r)).toLowerCase().includes(term))return;
    const box=E('details',null,'rule'),summary=E('summary'),check=E('input'),state=E('span',ruleModes[modeOf(r)]);
    check.type='checkbox';check.checked=picked.has(r);check.setAttribute('aria-label','勾选 '+r.name);
    check.onchange=()=>check.checked?picked.add(r):picked.delete(r);
    state.dataset.mode=modeOf(r);
    const name=E('b',r.name),desc=E('small',describe(r));
    summary.append(check,state,name,desc);box.append(summary);
    box.open=editing.has(r);
    const show=()=>{if(box.open){editing.add(r);if(box.childElementCount===1)drawEditor(box,r,i);}else editing.delete(r);};
    box.ontoggle=show;show();
    box.addEventListener('input',()=>{name.textContent=r.name;desc.textContent=describe(r);});
    box.addEventListener('change',()=>{desc.textContent=describe(r);});
    root.append(box);
  });
  $('count').textContent=root.childElementCount+' / '+rules.length+' 条';
  const current=$('plans').querySelector('[aria-pressed=true] small');
  if(current)current.textContent=(baseline.active===selected?'正在使用 · ':book.active===selected?'待切换 · ':'')+(plan().enabled?rules.length+' 条自定义规则':'已停用');
  if(!root.childElementCount)root.append(E('p',rules.length?'没有符合筛选条件的规则。':'系统规则正在管理监控池。添加模板后可先模拟，再决定是否自动执行。','empty'));
  $('add').disabled=$('example').disabled=$('templates').disabled=rules.length>=48;
}
function appendRule(r){
  if(!r)return;
  $('find').value=$('filter').value='';
  plan().rules.push(r);editing.add(r);redraw();
  $('rules').lastElementChild.scrollIntoView({block:'nearest'});
}
function render(){
  $('plans').replaceChildren();
  for(const p of book.plans){
    const b=button(p.name,()=>{selected=p.id;render();});
    b.append(E('small',(baseline.active===p.id?'正在使用 · ':book.active===p.id?'待切换 · ':'')+(p.enabled?p.rules.length+' 条自定义规则':'已停用')));
    b.setAttribute('aria-pressed',String(p.id===selected));$('plans').append(b);
  }
  $('remove').disabled=selected===book.active;
  $('copy').disabled=$('new').disabled=book.plans.length>=12;
  $('name').value=plan().name;$('enabled').checked=plan().enabled;
  $('compare').replaceChildren(new Option('不对比',''),...book.plans.filter(p=>p.id!==selected).map(p=>new Option(p.name,p.id)));
  $('find').value=$('filter').value='';
  $('raw').open=false;
  drawPools();drawParameters();drawScores();drawRules();summary();invalidate();
}
function create(copy){
  const p=structuredClone(copy?plan():schema.template);
  p.id=crypto.randomUUID();p.name=copy?p.name.slice(0,44)+' 副本':'新方案';
  book.plans.push(p);selected=p.id;changed();render();$('name').select();
}
function load(data){
  if(data.basic)$('basic').textContent='普通池轮换'+(data.basic.enabled?'已打开':'已暂停')+'，周期和默认连接窗口 '+(data.basic.period??'未设定')+'。基础周期与容量在监控设置中管理，独立规则窗口保持不变。';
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
  const auto=action!=='reset'&&p.enabled&&(Object.keys(pools).some(k=>p[k].mode==='auto')||p.rules.some(r=>r.enabled&&r.run?.mode==='auto'));
  if(action==='rollback'&&!confirm('回滚至 v'+to+'？该版本可能包含自动轮换或导出筛选。当前编辑将被替换。'))return;
  if(action==='reset'&&!confirm('恢复默认将启用两池自动下载质量轮换，并替换全部方案。确认恢复？已保存的版本可回滚。'))return;
  if(action!=='rollback'&&auto&&!confirm('确认使用自动规则？轮换可能更换成员，导出和优选规则会影响后续自动发布。'))return;
  if(['save','apply'].includes(action)&&JSON.stringify(p)!==JSON.stringify(baseline.plans.find(v=>v.id===baseline.active))&&
    (p.risk!==schema.template.risk||p.rules.some(r=>r.enabled&&['preferExport','blockExport'].includes(r.action)))&&
    !confirm('评分或筛选会影响后续导出和已启用的自动发布。确认使用此方案？'))return;
  busy=true;$('layout').inert=true;
  try{
    load(await api({action:action==='apply'?'save':action,to,revision:book.revision,book:draft,confirmAuto:auto||action==='rollback'||action==='reset'}));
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
  const ranked=review.settings?.percent!=null;
  const quota=r=>'容量 '+r.capacity+' × '+r.settings.percent+'%，本轮 '+r.count+' 个名额';
  summary.textContent=(replay?'历史回放 · ':'模拟 · ')+date(review.at)+' · '+review.plan+' · '+review.checks.length+
    ' 条线路 · 建议轮出 '+selected.size+' 条 · '+(review.jobs?'按所选独立规则同时触发估算':ranked?quota(review):'旧版阈值评价')+'。'+
    (review.error??review.hold??review.note??'')+
    (ranked?' 有效失败计零，按下载质量分从低到高轮出。':'')+
    (replay?' 保留当时的指标、判定和执行结果，另列草稿重算结果。':' 替补须在执行时通过复核。')+
    (replay&&!review.comparable?' 历史缺少同口径指标或窗口已改变，无法重算下载质量分。':'')+
    (!replay&&review.next?' 下次质量评价 '+(review.due?'已到期':date(review.next)):'');
  if(review.partial)summary.append(' 历史仅保留聚合值，无法还原独立窗口、完整候选或当时的所有字段。');
  function detail(label,text){
    const box=E('details');box.append(E('summary',label),E('p',text));$('normal').append(box);
  }
  if(review.quality){
    const q=review.quality;
    detail('独立计时的下载质量轮换 · '+modes[q.mode]+' · 建议轮出 '+q.selected.length+' 条',
      quota(q)+'。'+(q.error??q.hold??(q.selected.map(k=>{
        const n=q.checks.find(x=>x.key===k);
        return n.name+'（'+decimal(n.score)+' 分） → '+n.replacement;
      }).join('，')||'暂无建议')));
  }
  if(review.matches?.length)detail('条件命中与执行时间',review.matches.map(x=>x.name+' '+x.count+' 条').join(' · ')+
    review.schedule.map(x=>'　'+x.name+' 上次评价 '+(x.evaluated?date(x.evaluated):'尚未评价')+(x.next?' 下次 '+date(x.next):'')).join(''));
  if(review.comparison){
    const c=review.comparison;
    const describe=x=>x.checks.filter(n=>x.selected.includes(n.key)).map(n=>n.name+' → '+(n.replacement??'等待复核')).join('，')||'无';
    const effects=x=>x.checks.filter(n=>n.ruleFlags.blockExport||n.ruleFlags.blockSelect).length;
    detail('对比 '+c.plan+' · 建议轮出 '+c.selected.length+' 条',review.plan+'　'+describe(review)+'，排除导出或优选 '+effects(review)+' 条。'+
      c.plan+'　'+describe(c)+'，排除导出或优选 '+effects(c)+' 条。');
  }
  if(review.normal){
    const box=E('details'),r=review.normal;
    box.append(E('summary',pools[review.pool]+'常规轮换预估 · '+r.percent+(r.groups?'% · 各后置组独立计时':'% · 每周期 '+r.quota+' 条')+' · '+(r.enabled?'沿用原周期':'已暂停')),
      E('p','按当前证据预估，实际轮次会重新核对。轮出 '+(r.out.join('、')||'无')+'。轮入 '+(r.into.join('、')||'无')+'。'+(r.early?'提前轮出 '+(r.early.join('、')||'无')+'。':'')));
    for(const g of r.groups??[])box.append(E('p',g.name+' · 容量 '+g.capacity+' · 每周期 '+g.quota+' 条 · 剩余 '+g.remaining+' 条'));
    $('normal').append(box);
  }
  const body=$('decisions').tBodies[0];body.replaceChildren();
  for(const n of review.checks.sort((a,b)=>Number(selected.has(b.key))-Number(selected.has(a.key))||(a.bottomRank??Infinity)-(b.bottomRank??Infinity))){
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
    if(!ranked&&n.score!=null)reason.append(E('small','旧版质量优先级 '+decimal(n.score)));
    if(replay)reason.append(E('small','草稿风险 '+decimal(n.draft.riskScore)+(n.draft.score==null?'':' · 下载质量分 '+decimal(n.draft.score))+' · '+(n.draft.ruleHits.join('，')||'无命中')));
    if(n.ruleScores)reason.append(E('small',Object.entries(n.ruleScores).map(([k,v])=>(fields()[k]??k)+' '+decimal(v)).join(' · ')));
    const traces=n.draft?.trace??n.trace;
    if(traces?.length){
      const box=E('details');box.append(E('summary','逐项依据'),E('small','成员标识 '+n.key));
      for(const t of traces)box.append(E('p',t.name+' · '+(t.reason??(t.missingSort?'排序缺值':t.selected?'入选':t.hit?'命中':'未命中'))+
        (t.rank?' · 第 '+t.rank+' 名':'')+'　'+Object.entries(t.fields).map(([k,v])=>(fields()[k]??k)+' '+(v??'缺失')).join('，')));
      reason.append(box);
    }else name.append(E('small','标识 '+n.key));
    tr.append(name,pair(n.tests,n.validFailures==null?'—':n.validFailures),pair(decimal(n.mean),decimal(n.p20)),
      pair(percent(n.cv),percent(n.downsideCV)),pair(ranked?decimal(n.score):'—',n.bottomRank?'倒数第 '+n.bottomRank:'—'),pair(decimal(n.riskScore),n.baseRisk!==n.riskScore?'原 '+decimal(n.baseRisk):''),reason);
    body.append(tr);
  }
  $('decisions').hidden=!review.checks.length;
}
async function simulate(indices){
  invalidate();const token=generation,at=Number($('review').value)||null;
  $('summary').textContent='正在读取本地记录…';$('simulate').disabled=true;
  try{
    const result=await api({action:'simulate',indices,compare:$('compare').value||undefined,pool:$('pool').value,at,book:{...book,active:selected}});
    if(token===generation){show(result,!!at);$('results').scrollIntoView({block:'start'});}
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
$('add').onclick=()=>appendRule(makeRule());
$('addScore').onclick=()=>{addScore();drawRules();};
$('find').oninput=$('filter').onchange=drawRules;
for(const name of Object.keys(templates))$('templates').add(new Option(name,name));
$('templates').onchange=e=>{const name=e.target.value;e.target.value='';if(name)appendRule(templates[name]());};
$('example').onclick=()=>{
  const r=makeRule('持续低速','tag',[['tests','ge',8],['span','ge',4],['mean','lt',5]],{},'低速观察');
  if(confirm('保存后自动显示“低速观察”标签？取消则只模拟。'))r.run.mode='auto';
  appendRule(r);
};
$('subset').onclick=()=>{
  const ids=plan().rules.flatMap((r,i)=>picked.has(r)?[i]:[]);
  if(!ids.length)return message('请先在规则列表勾选规则。',true);
  simulate(ids);
};
$('compare').onchange=invalidate;
const asJson=()=>JSON.stringify({version:schema.version,book},null,2);
$('toJson').onclick=()=>$('json').value=asJson();
$('raw').ontoggle=()=>{if($('raw').open)$('toJson').click();};
$('fromJson').onclick=async()=>{
  try{
    const raw=JSON.parse($('json').value);
    if(raw.version!=null&&![1,2,3].includes(raw.version))throw Error('不支持此版本。');
    const draft=raw.book??raw;draft.revision=book.revision;
    const token=generation;
    const data=await api({action:'validate',book:draft});
    if(token!==generation||!confirm('替换全部未保存草稿？载入后请先模拟。'))return;
    book=data.book;selected=book.active;changed();render();
  }catch(e){message('载入失败。'+e.message,true);}
};
$('upload').onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  if(f.size>1000000)return message('文件过大。',true);
  $('json').value=await f.text();e.target.value='';$('fromJson').click();
};
$('download').onclick=()=>{
  const a=E('a');a.href=URL.createObjectURL(new Blob([asJson()],{type:'application/json'}));
  a.download='monitor-rules-v'+book.revision+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
$('pool').onchange=()=>historyList().catch(e=>message(e.message,true));
$('review').onchange=()=>{invalidate();$('simulate').textContent=$('review').value?'回放并比较':'模拟当前方案';};
$('simulate').onclick=()=>simulate();
for(const id of ['apply','save','reset'])$(id).onclick=()=>save(id);
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
async function start(){
  try{load(await api());message('规则仅在本机保存。现有轮换周期、固定成员和地区名额继续有效。');await historyList();}
  catch(e){message(e.message,true);}
}
$('cancel').onclick=()=>{if(!dirty||confirm('放弃所有未保存修改？'))start();};
if(location.search==='?pool=chain'){$('pool').value='chain';$('back').href='/chain';}
start();
