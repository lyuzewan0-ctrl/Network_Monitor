const labels=new Intl.DisplayNames('zh-CN',{type:'region'});
const regionName=code=>code==='OTHER'?'其他地区':labels.of(code)+' · '+code;
const cards=[
 ['chooseGrouped','region','按地区优选','每个地区独立挑选'],
 ['chooseFree','global','全局优选','所有地区一起排名'],
 ['choosePairs','manual','指定节点','只保留勾选的节点']
];
const order={risk:'稳定优先',latency:'低延迟优先',speed:'最近成功 · 旧版',avg:'所选均速',effectiveAvg:'有效均速',successAvg:'成功均速',successRate:'测速成功率',cv:'低波动优先'};
export function ordinaryEditor({$,E,Option,button,table,addPolicyOptions,getDraft,changed,showPolicy}){
 const expanded=new Set(),seen=new Set();
 let last,valid=false;
 function controls(){
  const s=getDraft(),manual=s.selectionMode==='manual',regional=s.selectionMode==='region';
  for(const [id,mode,title,hint] of cards){
   const card=$(id);
   card.querySelector('strong').textContent=title;
   card.querySelector('small').textContent=hint;
   card.setAttribute('aria-pressed',String(!s.tree&&mode===s.selectionMode));
   card.onclick=()=>{
    if(mode===s.selectionMode&&!s.tree)return;
    s.tree=null;
    s.selectionMode=mode;
    s.mode=mode==='manual'?'fixed':'follow';
    controls();showPolicy();changed();
   };
  }
  $('ordinaryLimitField').hidden=$('ordinaryConfirmLabel').hidden=manual;
  $('ordinaryLimitTitle').textContent=regional?'每个地区最多选取':'最多选取节点';
  const field=regional?'regionLimit':'totalLimit';
  $('ordinaryLimit').value=s[field];
  $('ordinaryLimit').oninput=()=>{s[field]=Number($('ordinaryLimit').value);changed();};
  $('ordinarySort').value=s.by;
  $('ordinarySort').onchange=()=>{s.by=$('ordinarySort').value;changed();};
  $('rankWindow').value=s.window;
  for(const key of ['globalGroup','regionGroups','ordinaryConfirm']){
   const field=key==='ordinaryConfirm'?'confirmChanges':key;
   $(key).checked=s[field];
   $(key).onchange=()=>{s[field]=$(key).checked;showPolicy();changed();};
  }
  $('ordinarySearch').oninput=()=>render(last,valid);
  $('recipeHint').textContent=manual?'展开地区勾选订阅中的可用节点。名单不会随监控轮换。':
    '自动优选使用当前在监且成绩达标的节点。手动固定占用名额，缺少测速时按稳定性排序。';
 }
 function toggle(s,field,key,on){
  s[field]=s[field].filter(k=>k!==key);
  if(on)s[field].push(key);
 }
 function render(p,updated){
  last=p;valid=updated;
  const root=$('exitEditor'),s=getDraft(),manual=s.selectionMode==='manual',regional=s.selectionMode==='region';
  root.replaceChildren();
  $('recipeCount').textContent=updated&&p?'预计导出 '+p.counts.regions+' 个地区 · '+p.counts.nodes+' 个节点':
   manual?'已指定 '+s.manualNodes.length+' 个节点':'待重新预览';
  if(!p){root.textContent='正在读取普通监控…';return;}
  const selected=new Map(p.selected.map((n,i)=>[n.id,i]));
  const wanted=new Set(manual?s.manualNodes:s.pinFronts),excluded=new Set(s.excludeFronts);
  const missing=new Set([...wanted,...excluded]),groups=new Map();
  for(const n of p.members){
   missing.delete(n.id);
   if(!manual&&!n.active&&!wanted.has(n.id)&&!excluded.has(n.id))continue;
   if(!groups.has(n.region))groups.set(n.region,[]);
   groups.get(n.region).push(n);
  }
  for(const id of missing)root.append(button('移除缺失节点 '+String(id).slice(0,8),()=>{
   for(const k of ['pinFronts','excludeFronts','manualNodes'])toggle(s,k,id,false);
   changed();
  }));
  if(!groups.size){root.append(E('p',manual?'请先在订阅管理中添加普通节点来源。':'暂无在监节点。也可以切换到指定节点。'));return;}
  const query=$('ordinarySearch').value.trim().toLowerCase();
  const rowClass='recipe-row'+(regional?'':' exact');
  const header=E('div');header.className=rowClass+' recipe-head';
  for(const text of regional?['导出','地区','在监 / 可选','导出上限','优选依据','地区组策略','入选']:['地区',manual?'可选':'在监',manual?'已指定':'入选'])header.append(E('span',text));
  root.append(header);
  let shown=0;
  for(const code of [...groups.keys()].sort()){
   const all=groups.get(code),label=regionName(code);
   const rows=all.filter(n=>!query||[n.name,n.source,label].join(' ').toLowerCase().includes(query));
   if(!rows.length)continue;
   shown++;
   const rule=s.regionRules[code]??{},enabled=rule.enabled!==false;
   if(manual&&!seen.has(code)){
    seen.add(code);
    if(all.some(n=>wanted.has(n.id)))expanded.add(code);
   }
   const line=E('div'),body=E('div');line.className=rowClass;
   body.className='recipe-paths region-table';body.hidden=!expanded.has(code)&&!query;
   const display=()=>{
    if(body.hidden||body.childElementCount)return;
    const top=n=>manual&&wanted.has(n.id)?-1:selected.get(n.id)??Infinity;
    const ordered=rows.sort((a,b)=>top(a)-top(b)||(a.riskScore??Infinity)-(b.riskScore??Infinity));
    table(body,['节点 / 来源','状态','风险分','P95','失败率','下载 Mbps',manual?'指定':'操作'],ordered.map(n=>{
     const name=E('span',n.name);name.append(E('small',n.source));
     const waiting=!manual&&n.awaitingRotation&&!$('allowNewAdmissions').checked;
     const state=!n.available?'不可用':excluded.has(n.id)?'已排除':updated&&selected.has(n.id)?(n.awaitingRotation?'入选 · 新入监':'入选'):!n.active?'未在监':waiting?'待轮换':(n.qualified??n.eligible)?'达标':'观察中';
     const actions=E('div');actions.className='recipe-actions';
     if(manual){
      const check=E('input');check.type='checkbox';check.checked=wanted.has(n.id);
      check.disabled=!check.checked&&!n.available;check.setAttribute('aria-label','指定 '+n.name);
      check.onchange=()=>{toggle(s,'manualNodes',n.id,check.checked);if(check.checked)toggle(s,'excludeFronts',n.id,false);changed();};
      actions.append(check);
     }else{
      for(const [field,other,title,pressed] of [['pinFronts','excludeFronts','固定',wanted.has(n.id)],['excludeFronts','pinFronts','排除',excluded.has(n.id)]]){
       const action=button((pressed?'取消':'')+title,()=>{
        toggle(s,field,n.id,!pressed);toggle(s,other,n.id,false);changed();
       });
       action.disabled=field==='pinFronts'&&!pressed&&(!n.available||regional&&!enabled);
       action.setAttribute('aria-pressed',String(pressed));actions.append(action);
      }
     }
     const d=n.download,legacy=(regional?rule.by??s.by:s.by)==='speed';
     const speed=E('span',(legacy?n.mbps:d?.avg)?.toFixed(1)??'—');
     if(d)speed.title='有效均速 '+(d.effectiveAvg?.toFixed(2)??'—')+' · 成功均速 '+(d.successAvg?.toFixed(2)??'—')+
       ' · 成功率 '+(d.successRate==null?'—':(100*d.successRate).toFixed(1)+'%')+' · 波动 '+(d.cv==null?'—':(100*d.cv).toFixed(1)+'%')+' · 有效 '+d.tests;
     return [name,state,n.riskScore?.toFixed(2),n.p95==null?'—':n.p95+' ms',n.failureRate==null?'—':(100*n.failureRate).toFixed(1)+'%',speed,actions];
    }));
   };
   const title=button(label,()=>{
    body.hidden=!body.hidden;
    if(body.hidden)expanded.delete(code);else expanded.add(code);
    title.setAttribute('aria-expanded',String(!body.hidden));display();
   });
   title.className='recipe-name';title.setAttribute('aria-expanded',String(!body.hidden));
   const count=manual?all.filter(n=>wanted.has(n.id)).length:updated?all.filter(n=>selected.has(n.id)).length:'—';
   const active=all.filter(n=>n.active).length;
   if(regional){
    const update=change=>{s.regionRules[code]={...rule,...change};changed();};
    const check=E('input');check.type='checkbox';check.checked=enabled;
    check.setAttribute('aria-label','导出 '+label);check.onchange=()=>update({enabled:check.checked});
    const step=E('div');step.className='recipe-step';
    const limit=rule.limit??s.regionLimit;
    for(const delta of [-1,1]){
     const btn=button(delta<0?'−':'＋',()=>update({limit:limit+delta}));
     btn.disabled=!enabled||limit+delta<1||limit+delta>1000;
     btn.setAttribute('aria-label',label+(delta<0?' 减少':' 增加')+'名额');
     if(delta>0)step.append(E('strong',limit));step.append(btn);
    }
    const select=E('select');select.add(new Option('默认排序',''));
    for(const [key,name] of Object.entries(order))select.add(new Option(name,key));
    select.value=rule.by??'';select.disabled=!enabled;select.setAttribute('aria-label',label+' 排序');
    select.onchange=()=>update({by:select.value||undefined});
    const policy=E('select');policy.add(new Option(s.regionGroups?'跟随默认':'地区组已关闭',''));addPolicyOptions(policy);
    policy.value=s.regionGroups?s.policy.overrides[code]??'':'';
    policy.disabled=!enabled||!s.regionGroups;policy.setAttribute('aria-label',label+' 策略');
    policy.onchange=()=>{
     if(policy.value)s.policy.overrides[code]=policy.value;else delete s.policy.overrides[code];
     showPolicy();changed();
    };
    if(s.format&&['base64','uri','loon','qx'].includes(s.format))policy.hidden=true;
    line.append(check,title,E('span',active+' / '+all.filter(n=>(n.qualified??n.eligible)&&(!n.awaitingRotation||$('allowNewAdmissions').checked)).length),step,select,policy,E('b',count));
    if(rule.limit!==undefined){
     const reset=button('↺',()=>update({limit:undefined}));
     reset.title='恢复默认名额';reset.setAttribute('aria-label',label+' 恢复默认名额');
     reset.className='reset-region';step.append(reset);
    }
   }else line.append(title,E('span',manual?all.filter(n=>n.available).length:active),E('b',count));
   root.append(line,body);display();
  }
  if(!shown)root.append(E('p','没有匹配的节点。'));
 }
 return {controls,render};
}
