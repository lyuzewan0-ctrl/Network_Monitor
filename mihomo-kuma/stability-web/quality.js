import {facts,evaluate,label,emptyFilter} from './node-filter.mjs';
import {filterEditor,savedFilter,storeFilter} from './filter-editor.mjs';
import {medianSpeed} from './presentation.mjs';
const $=id=>document.getElementById(id);
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const fmt=(x,d=1)=>x==null?'—':x.toFixed(d);
const pct=x=>x==null?'—':fmt(x*100,0)+'%';
const date=x=>new Date(x).toLocaleString('zh-CN',{hour12:false});
const mib=x=>fmt(x/1048576,2);
const labels={history:'历史下载质量',online:'连通性',latency:'P95 延迟',region:'地区',speed:'下载速度',stability:'长期稳定性',loading:'读取监控'};
const messages={INVALID_ENDPOINTS:'请检查重复地址，单址须启用，交叉测速至少启用两个地址',
  CERTIFICATE:'测速站证书异常',LOCAL_CONNECT:'本机内核连接异常',INVALID_BUDGET:'24 小时预算须不低于单次上限',INVALID_URL:'请填写不含账号、端口和片段的公网 HTTPS 地址',
  INVALID_SETTINGS:'设置无效，请检查数值范围、步骤和地区代码',INVALID_DEPENDENCY:'上游任务已删除或存在循环引用',
  CHANGED:'配置或执行状态已变化，请刷新后重试',BUSY:'任务执行中，请等待或停止后重试',
  QUALITY_UNAVAILABLE:'测速服务暂不可用，请检查数据库与看板版本',UPSTREAM:'上游结果缺失、已过期或条件已改变',
  TASK_ERROR:'无法获取监控数据',INTERRUPTED:'上次进程中断',CANCELLED:'已停止',running:'执行中',ok:'已完成',
  LIMIT:'达到流量上限',EOF:'下载完成',DURATION:'达到时长',STALE:'监控证据过期或离线',ROUTE:'出站核验失败',
  TIMEOUT:'下载超时',TLS:'证书或握手失败',CONNECT:'代理连接失败',NETWORK:'传输中断',EMPTY:'空响应',CONTENT:'非下载内容',
  CORE:'内核或订阅不可用',TARGET_CHANGED:'目标已变化',EXCLUDED:'排除中',PENDING:'测速中'};
const explain=code=>Object.hasOwn(messages,code)?messages[code]:code;
const option=(key,text,selected)=>`<option value="${esc(key)}" ${selected?'selected':''}>${esc(text)}</option>`;
const badge=(text,cls='')=>`<span class="badge ${cls}">${esc(text)}</span>`;
const num=(name,label,value,min,max,step=1)=>`<label>${label}<input type="number" name="${name}" min="${min}" max="${max}" step="${step}" required value="${value}"></label>`;

let state=null,current=null,editRevision,ui,loading,refreshed=0,generation=0;
let index=new Map();
let pendingDetail;
const identity=n=>n.id+'@'+n.configVersion;
const lookup=(kind,row)=>index.get(kind+':'+row.key+'@'+row.configVersion);
const days=()=>Number($('days').value);
const filterIds=['results','minEffective','speedState'];
let pool,editor,activeFilter=emptyFilter(),poolRows=[];
const values=row=>facts(row,lookup(ui.view(),row),state?.now);
function mirror(){
 const quick=activeFilter.conditions.find(c=>c.key==='effectiveAvg'&&!c.exclude&&c.max==null);
 $('minEffective').value=quick?.min??'';
 if(ui.view()==='ordinary'){
  for(const key of ['source','region']){
   const c=activeFilter.conditions.find(n=>n.key===key&&!n.exclude&&n.values.length===1);
   const el=$(key);
   el.value=[...el.options].find(o=>(key==='region'?o.value:o.text)===c?.values[0])?.value??'all';
  }
 }
 const status=activeFilter.conditions.find(c=>c.key==='speedState'&&!c.exclude&&c.values.length===1);
 $('speedState').value=[...$('speedState').options].find(o=>o.text===status?.values[0])?.value??'';
}
function update(next){
 const changed=next.days!==activeFilter.days;
 activeFilter=next;
 if(!storeFilter(ui.view(),next))$('message').textContent='浏览器存储不可用，条件仅本次有效。';
 mirror();
 if(changed){index.clear();void syncQuality(true);}
 ui.render();
}
export function poolFilters(s){
 const view=s.view;
 if(!['ordinary','chain'].includes(view))return;
 poolRows=s.rows;
 const signature=view+!!s.reputation?.enabled;
 if(pool===signature)return;
 pool=signature;
 activeFilter=savedFilter(view);
 const changed=days()!==activeFilter.days;
 editor=filterEditor($('pool-filter'),{scope:view,value:activeFilter,ip:s.reputation?.enabled,daysControl:$('days'),
  available:k=>poolRows.map(n=>values(n)[k]),onChange:update});
 mirror();
 if(changed){index.clear();void syncQuality(true);}
 const quick=(key,condition)=>{
  const conditions=activeFilter.conditions.filter(c=>c.key!==key||c.exclude||c.max!=null||c.values?.length>1);
  if(condition)conditions.push(condition);
  const next={...activeFilter,conditions};editor.replace(next);update(next);
 };
 for(const key of ['source','region'])$(key).onchange=e=>{
  const el=e.target;
  if(!directScope(ui.view(),$('scope').value)){ui.render();return;}
  quick(key,el.value!=='all'&&{key,values:[key==='region'?el.value:el.selectedOptions[0].text]});
 };
 $('minEffective').oninput=e=>{
  const el=e.target;
  if(el.validity.valid)quick('effectiveAvg',el.value!==''&&{key:'effectiveAvg',min:el.valueAsNumber});
 };
 $('speedState').onchange=e=>quick('speedState',e.target.value&&{key:'speedState',values:[e.target.selectedOptions[0].text]});
}
export function poolTags(tags,action){
 if(!directScope(ui.view(),$('scope').value))return {count:0};
 const remove=c=>{
  const next={...activeFilter,conditions:c?activeFilter.conditions.filter(n=>n!==c):[]};
  editor.replace(next);update(next);
 };
 for(const c of activeFilter.conditions)tags.append(action(label(c)+' ×',()=>remove(c)));
 return {count:activeFilter.conditions.length,clear:()=>remove()};
}

function error(e){
  const reason=explain(e.message)||'请求失败';
  if($('problem'))$('problem').textContent=reason;
  else ui.fail(Error(reason));
}
function panel(title,html){
  const root=ui.panel(title);
  editRevision=state.revision;
  root.innerHTML='<p role="alert" id="problem"></p><div id="body" class="quality-form">'+html+'</div>';
  $('close-detail').focus();
}
function status(data){
  current=data.current;
  Object.assign(state,data);
  if(data.runs){
    const selected=$('results').value;
    $('results').innerHTML=option('','不限')+data.runs.filter(r=>r.status==='ok').map(r=>option(r.id,r.name+' · '+date(r.started),String(r.id)===selected)).join('');
  }
  const due=state.schedule.filter(t=>t.next!=null).map(t=>t.next);
  const pool=state.config.pool;
  const button=$('pool-speed');
  button.hidden=!pool;
  if(pool){
    button.textContent=pool.enabled?'自动测速 · 每 '+pool.minutes+' 分钟 '+pool.perRun+' 项':'自动测速 · 已关闭';
    button.title='打开下载测速设置，调整监控池自动测速';
  }
  $('meter').value=Math.min(1,state.used/(state.config.dailyMiB*1048576));
  $('stop').hidden=!current||ui.view()==='subscriptions';
  $('quality-status').textContent=state.error?explain(state.error):current?
    current.name+' · '+labels[current.stage]+(current.total?' '+current.completed+'/'+current.total:''):
    due.length?'下次执行 '+(Math.min(...due)>state.now?date(Math.min(...due)):'等待调度'):'定时任务已关闭';
}
function install(data){
  state=data;
  state.nodes.sort((a,b)=>a.kind.localeCompare(b.kind)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
  index=new Map(data.nodes.filter(n=>!n.archived).map(n=>[identity(n),n]));
  refreshed=Date.now();
  status(data);
  ui.rebuild();
  const pending=pendingDetail;
  pendingDetail=null;
  if(pending?.block.isConnected&&!$('detail').hidden){
    pending.block.remove();
    qualityDetails(pending.root,pending.row);
  }
}
export async function syncQuality(force=false){
  if(!ui||ui.view()==='subscriptions'||!force&&(document.hidden||ui.paused()||loading))return;
  const seq=++generation;
  loading=true;
  const windowDays=days();
  try{
    if(!force&&state&&Date.now()-refreshed<60000){
      const brief=await ui.json('/api/quality?view=status&known='+encodeURIComponent(state.stamp));
      if(seq!==generation)return;
      if(brief.revision===state.revision&&brief.stamp===state.stamp){
        status(brief);return;
      }
    }
    const data=await ui.json('/api/quality?days='+windowDays);
    if(seq===generation)install({...data,days:windowDays});
  }catch{
    if(seq!==generation)return;
    refreshed=0;
    $('quality-status').textContent='测速数据暂不可用，请刷新';
    if(!state)$('quality-summary').textContent='测速未加载';
  }finally{if(seq===generation)loading=false;}
}

function resultText(r){
  const speed=r.steps.find(s=>s.type==='speed');
  if(r.status!=='ok')return explain(r.status);
  if(!speed)return '通过 '+r.passed.length+' 项';
  const reasons=Object.entries(speed.failures).map(([code,n])=>explain(code)+' '+n);
  return ['实测 '+speed.tested,'通过 '+r.passed.length,speed.cooldown?'冷却跳过 '+speed.cooldown:'',
    speed.budget?'预算跳过 '+speed.budget:'',...reasons].filter(Boolean).join(' · ');
}
async function act(action,extra={}){
  const editing=['run','save'].includes(action);
  try{
    const result=await ui.json('/api/quality',{action,revision:editing?editRevision:state.revision,...extra});
    ++generation;loading=false;
    if(action==='save')state.config=extra.config;
    status(result);
    if(editing)ui.close();
    $('error').hidden=true;
    $('message').textContent=action==='save'?'设置已保存。':action==='cancel'?'已请求停止。':'已提交，可在执行记录查看各阶段结果。';
    ui.rebuild();
    if(action==='save'||!current)await syncQuality(true);
  }catch(e){error(e);}
}
export function resetFilters(){
  pool=null;
  for(const id of filterIds){
    if($(id).type==='checkbox')$(id).checked=false;
    else $(id).value='';
  }
}
export function initQuality(callbacks){
  ui=callbacks;
  const shortcut=document.createElement('button');
  shortcut.id='pool-speed';shortcut.hidden=true;
  shortcut.onclick=settingsForm;
  $('quality-status').before(shortcut);
  $('days').onchange=()=>{ui.close();syncQuality(true);};
  $('results').onchange=ui.render;
  $('quality-runs').onclick=()=>ui.history();
  $('stop').onclick=()=>current&&act('cancel',{run:current.id});
  setInterval(()=>{if(current)void syncQuality();},4000);
}
const directScope=(view,scope)=>view==='ordinary'&&scope!=='queue'||view==='chain'&&['tree','combinations'].includes(scope);
const basis=q=>q?.zeroFailures===false?'仅成功':'有效失败计零';
const few=q=>(q.zeroFailures?q.tests:q.count)<2;
function summaryText(q){
  if(!q)return '未加载匹配的测速资料';
  const status=!q.attempts?'尚未测速':!q.tests?'仅无效检测':!q.count?'测速全部失败':few(q)?'波动样本不足':'已测速';
  return [status,basis(q),'下载质量分 '+fmt(q.downloadScore,2)+' · P20 '+fmt(q.p20,2)+' Mbps · 下行波动率 '+pct(q.downsideCV),'成功 '+q.count+' / 有效 '+q.tests+' · 成功率 '+pct(q.successRate),
    '有效失败 '+q.validFailures+' · 无效 '+q.invalid+' · 继承 '+q.inherited,
    q.lastAt?'最近成功 '+fmt(q.last,2)+' Mbps · '+date(q.lastAt):''].filter(Boolean).join(' · ');
}
export function qualityMatch(row){
  if(!directScope(ui.view(),$('scope').value))return true;
  const q=lookup(ui.view(),row),run=$('results').value;
  return (!activeFilter.conditions.length||evaluate(activeFilter,values(row))===true)&&
    (!run||q&&state.runs.find(r=>String(r.id)===run)?.passed.includes(identity(q)));
}
export function qualityControls(view,scope){
  const direct=directScope(view,scope);
  const summary=view==='chain'&&['fronts','backs'].includes(scope);
  const history=view==='history'&&['runs','archive'].includes(scope);
  $('quality-filter').hidden=(!['ordinary','chain'].includes(view)&&scope!=='archive')||view==='chain'&&!direct&&!summary&&$('back-filter').hidden&&$('chain-rank-label').hidden;
  $('quality-fields').hidden=!direct;
  $('quality-strip').hidden=!history;
  $('quality-runs').hidden=!['ordinary','chain'].includes(view);
  $('quality-window').hidden=!(direct||summary||history&&scope==='archive');
  if($('quality-filter').hidden)$('quality-filter').open=false;
  if(!state||!history)return;
  $('quality-summary').textContent=`近 24 小时 ${mib(state.used)} / ${state.config.dailyMiB} MiB（含预留）`;
}

export function qualityColumns(s,scope,c){
  const {view}=s;
  if(view==='history'&&scope==='runs'){
    s.rows=(state?.runs??[]).map(r=>({...r,key:'run-'+r.id,reason:resultText(r)}));
    s.columns=[c('name','检测任务'),c('started','开始时间','started',date),c('status','状态',r=>explain(r.status)),
      c('input','输入'),c('passed','通过',r=>r.passed.length),c('reason','执行结果')];
    $('summary').textContent='最近 30 次执行 · 点击查看逐步结果与通过名单';return;
  }
  const archive=view==='history'&&scope==='archive';
  if(archive){
    s.rows=(state?.nodes??[]).filter(n=>n.archived).map(n=>({...n,key:identity(n)+'#'+n.policy}));
    s.columns=[c('name','历史对象'),c('kind','类型',r=>r.kind==='chain'?'链式':'普通'),c('configVersion','配置版本'),c('policy','测速策略',r=>'v'+r.policy)];
    $('summary').textContent='所选测速窗口内已轮出或变更版本的对象';
  }
  if(view==='chain'&&['fronts','backs'].includes(scope)){
    const axis=scope==='fronts'?'frontKey':'backKey';
    for(const row of s.rows){
      const paths=s.chain.batch.targets.filter(n=>n[axis]===row.key&&n.backKey);
      row.pathSpeeds=paths.map(p=>({name:p.name,speed:lookup('chain',p)?.avg}));
      row.medianSpeed=medianSpeed(row.pathSpeeds);
    }
    s.columns.push(c('medianSpeed','组合均速中位数 Mbps','medianSpeed',v=>fmt(v,2)));
    return;
  }
  if(!archive&&!directScope(view,scope))return;
  const item=n=>archive?n:lookup(view,n);
  if(view==='chain')s.columns.push(c('currentState','最近检测',n=>ui.status(n.currentState),ui.badge));
  s.columns.push({...c('speed',state?.config.zeroFailures===false?'成功均速 Mbps':'有效均速 Mbps',n=>item(n)?.avg,v=>fmt(v,2)),hint:n=>summaryText(item(n))},
    c('speedCV','速度波动 CV',n=>item(n)?.cv,pct),
    c('downloadScore','下载质量分',n=>item(n)?.downloadScore,v=>fmt(v,2)),
    c('p20','P20 Mbps',n=>item(n)?.p20,v=>fmt(v,2)),c('downsideCV','下行波动率',n=>item(n)?.downsideCV,pct),
    c('peak','晚高峰 Mbps',n=>item(n)?.peak,v=>fmt(v,2)),
    c('lastSpeed','最近 Mbps',n=>item(n)?.last,v=>fmt(v,2)),c('lastAt','最近测速成功',n=>item(n)?.lastAt,date),
    c('speedCount','测速成功 / 尝试',n=>item(n)?item(n).count+' / '+item(n).attempts:null));
}
export function qualityCell(td,key,row){
  const q=lookup(ui.view(),row);
  if(['speed','speedCV','downloadScore','p20','downsideCV','peak','speedCount'].includes(key))td.title=summaryText(row.archived?row:q);
  if(key==='medianSpeed')td.title='按所选口径统计有均速的当前组合，点击名称查看各组合均速';
  if(key==='name'&&['ordinary','chain'].includes(ui.view())){
    const code=ui.view()==='ordinary'?row.effectiveRegion:row.exit?.current?row.exit.region:null;
    if(/^[A-Z]{2}$/.test(code??'')){
      const tag=document.createElement('small');tag.className='region-code';tag.textContent=code;
      tag.title=ui.view()==='ordinary'?'名额归属地区':'最终出口地区';
      td.prepend(tag);
    }
  }
}
export function qualitySettings(root){
  const group=document.createElement('div');group.className='quality-links';
  root.append(group);
  for(const [name,open] of [['下载测速',settingsForm],['自定义检测任务',taskList]]){
    const b=document.createElement('button');b.textContent=name;
    if(name==='下载测速'&&state?.config?.pool){
      const pool=state.config.pool;
      b.textContent+=' · '+(pool.enabled?'每 '+pool.minutes+' 分钟':'已关闭');
    }
    b.onclick=async()=>{
      if(!state)await syncQuality(true);
      if(!state)return error(Error('QUALITY_UNAVAILABLE'));
      if(group.isConnected)open();
    };
    group.append(b);
  }
}
function runDetails(root,r){
  const steps=r.steps.map(s=>[labels[s.type],s.input,s.output,s.type==='speed'?resultText(r):'—']);
  root.innerHTML=`<p>${date(r.started)} · ${esc(explain(r.status))}</p>${table(['步骤','输入','通过','说明'],steps)}`;
  const picks=state.nodes.filter(n=>!n.archived&&r.passed.includes(identity(n)));
  root.insertAdjacentHTML('beforeend',`<h3>通过名单 · ${r.passed.length} 项</h3>${table(['对象','类型','配置版本'],picks.map(n=>[n.name,n.kind==='ordinary'?'普通':'链式',n.configVersion]))}`);
  if(picks.length<r.passed.length)root.append('部分对象已轮出或不在当前测速窗口内。');
  for(const kind of ['ordinary','chain']){
    const count=picks.filter(n=>n.kind===kind&&!n.archived).length;
    if(!count)continue;
    const b=document.createElement('button');
    b.textContent=`查看${kind==='ordinary'?'普通节点':'链式组合'}（${count}）`;
    b.onclick=()=>ui.showResults(kind,r.id);
    root.append(b);
  }
}
export function qualityDetails(root,row){
  if(row.steps&&ui.view()==='history'){runDetails(root,row);return;}
  if(row.pathSpeeds){
    root.insertAdjacentHTML('beforeend','<h3>组合均速中位数 '+fmt(row.medianSpeed,2)+' Mbps</h3>'+
      table(['当前组合','均速 Mbps'],row.pathSpeeds.map(p=>[p.name,fmt(p.speed,2)])));
    return;
  }
  if(row.role==='queue'||ui.view()==='chain'&&!row.backKey)return;
  const item=row.archived?row:lookup(ui.view(),row);
  const block=document.createElement('div');block.className='quality-data';root.append(block);
  if(!item){
    if(!state)pendingDetail={block,root,row};
    block.textContent=!state&&loading?'正在读取测速资料…':'暂无匹配当前版本的测速资料。';
    return;
  }
  void historyChart(block,item,state.days,state.config);
}
function activeSites(c,id){
  const o=c.overrides.find(item=>item.id===id&&!item.inherit)??c;
  const urls=o.cross?o.endpoints.filter(e=>e.enabled).map(e=>e.url):[o.url];
  return JSON.stringify(urls.map(u=>URL.canParse(u)?new URL(u).href:u));
}

function siteEditor(c,sources){
  const scope=$('siteScope'),inherit=$('inherit'),cross=$('cross'),list=$('endpoints');
  const draft=structuredClone(c);
  const candidates=[
    ['Cloudflare','https://speed.cloudflare.com/__down?bytes=4194304'],
    ['OVH','https://proof.ovh.net/files/10Mb.dat'],
    ['Init7','https://speedtest.init7.net/1GB.dd'],
    ['wilhelm.tel','https://speedtest.wtnet.de/files/1000mb.rbin']
  ];
  const global={url:draft.url,cross:draft.cross,endpoints:draft.endpoints};
  if(!global.endpoints.length)global.endpoints.push({url:draft.url,enabled:true});
  const drafts=new Map([['',global],...draft.overrides.map(o=>[o.id,o])]);
  const names=new Map(sources.map(s=>[s.id,s.name+' · '+(s.kind==='back'?'链式出口':'普通')]));
  for(const o of draft.overrides)if(!names.has(o.id))names.set(o.id,'未连接来源 · '+o.id.slice(0,8));
  for(const [id,name] of names)scope.add(new Option(name,id));
  const canonical=url=>URL.canParse(url)?new URL(url).href:url;
  function summary(){
    const local=drafts.get(scope.value);
    const current=local&&!local.inherit?local:global;
    const urls=current.cross?current.endpoints.filter(e=>e.enabled).map(e=>e.url):[current.url];
    $('siteSummary').textContent=(current===global?'全局':'独立')+' · '+(current.cross?'交叉':'单址')+' · '+
      (urls.map(url=>URL.canParse(url)?new URL(url).hostname:'待填写').join(' → ')||'请启用地址');
    for(const opt of scope.options)if(opt.value)opt.textContent=names.get(opt.value)+
      (drafts.get(opt.value)?.inherit===false?' · 独立':' · 继承');
  }
  function draw(){
    const id=scope.value,o=drafts.get(id);
    $('inheritRow').hidden=!id;
    inherit.checked=!!id&&(!o||o.inherit);
    $('siteEditor').hidden=inherit.checked;
    list.replaceChildren();
    summary();
    if(inherit.checked)return;
    cross.checked=o.cross;
    cross.onchange=()=>{o.cross=cross.checked;summary();};
    const endpoints=o.endpoints;
    let single=endpoints.find(e=>e.enabled&&canonical(e.url)===canonical(o.url))??endpoints.find(e=>e.enabled);
    o.url=single?.url??'';
    for(const [i,e] of endpoints.entries()){
      const box=document.createElement('div');box.className='endpoint';
      box.innerHTML='<input type="url" placeholder="https://…" maxlength="1024" required aria-label="测速地址 '+(i+1)+'">'+
        '<div class="actions"><label><input type="checkbox">启用</label><label><input type="radio" name="single">单址</label>'+
        '<button type="button" aria-label="上移">↑</button><button type="button" aria-label="下移">↓</button><button type="button">删除</button></div>';
      const [url,enabled,pick]=box.querySelectorAll('input');
      url.value=e.url;
      url.oninput=()=>{e.url=url.value.trim();if(single===e)o.url=e.url;summary();};
      enabled.checked=e.enabled;enabled.onchange=()=>{e.enabled=enabled.checked;draw();};
      pick.checked=single===e;pick.disabled=!e.enabled;
      pick.onchange=()=>{single=e;o.url=e.url;summary();};
      const [up,down,remove]=box.querySelectorAll('button');
      up.disabled=!i;down.disabled=i===endpoints.length-1;remove.disabled=endpoints.length===1;
      function move(offset){
        endpoints.splice(i,1);
        if(offset)endpoints.splice(i+offset,0,e);
        draw();
      }
      up.onclick=()=>move(-1);down.onclick=()=>move(1);remove.onclick=()=>move(0);
      list.append(box);
    }
    const add=url=>{endpoints.push({url,enabled:true});draw();list.lastChild.firstChild.focus();};
    $('addEndpoint').disabled=endpoints.length>=32;
    $('addEndpoint').onclick=()=>add('');
    $('siteCandidates').replaceChildren();
    for(const [name,url] of candidates){
      const button=document.createElement('button');
      button.type='button';button.textContent=name;button.title=url;
      button.disabled=endpoints.length>=32||endpoints.some(e=>canonical(e.url)===url);
      button.onclick=()=>add(url);
      $('siteCandidates').append(button);
    }
    summary();
  }
  scope.onchange=draw;
  inherit.onchange=()=>{
    if(!drafts.has(scope.value))drafts.set(scope.value,{...structuredClone(global),id:scope.value});
    drafts.get(scope.value).inherit=inherit.checked;
    draw();
  };
  draw();
  return next=>{
    for(const [id,o] of drafts){
      const urls=o.endpoints.map(e=>canonical(e.url));
      const active=o.endpoints.filter(e=>e.enabled);
      const badURL=urls.some(url=>!URL.canParse(url)||new URL(url).protocol!=='https:');
      if(badURL||!active.length||o.cross&&active.length<2||new Set(urls).size!==urls.length){
        if(o.inherit){
          // Discard incomplete edits when the user switches back to inheritance.
          drafts.set(id,{...(c.overrides.find(x=>x.id===id)??structuredClone(global)),id,inherit:true});
          continue;
        }
        scope.value=id;scope.closest('details').open=true;draw();
        error(Error(badURL?'INVALID_URL':'INVALID_ENDPOINTS'));
        return false;
      }
    }
    Object.assign(next,global,{overrides:[...drafts.values()].slice(1)});
    return true;
  };
}
function settingsForm(){
  const c=state.config;
  const nextPool=state.schedule.find(t=>t.id==='@pool')?.next;
  panel('下载测速',`<form id="form">
  <label><strong>监控池定时自动测速</strong><input type="checkbox" name="poolEnabled" ${c.pool.enabled?'checked':''}></label>
  <div class="hint">普通节点与链式组合共用名额。先检查在线状态，跳过排除项，优先测未采样或最久未测的对象。关闭此项不影响自定义任务。</div>
  ${num('poolMinutes','自动测速间隔（分钟）',c.pool.minutes,15,43200)}
  ${num('poolPerRun','自动测速每轮最多（项）',c.pool.perRun,1,40)}
  <p class="hint" id="pool-estimate" role="status"></p>
  ${nextPool!=null?'<div class="hint">当前计划 · '+(nextPool>state.now?'下次 '+date(nextPool):'等待调度')+'</div>':''}
  ${num('dailyMiB','滚动 24 小时预算（MiB）',c.dailyMiB,0.25,4096,'any')}
  <details><summary>测速地址与统计 · ${c.cross?'交叉':'单址'} · ${basis(c)}</summary>
  <p class="hint">每次只测一站，交叉时按启用顺序轮流测速。链式组合只看最终出口。建议保留共同站点，便于横向比较。</p>
  <label>应用范围<select id="siteScope"><option value="">全局设置</option></select></label>
  <label id="inheritRow">继承全局设置<input id="inherit" type="checkbox"></label>
  <p class="hint" id="siteSummary" aria-live="polite"></p>
  <div id="siteEditor">
  <label>交叉测速<input id="cross" type="checkbox" ${c.cross?'checked':''}></label>
  <div id="endpoints"></div>
  <button type="button" id="addEndpoint">添加测速地址</button>
  <details class="siteCandidates"><summary>公共测速站候选</summary>
  <div class="actions" id="siteCandidates"></div>
  <div class="hint">点击添加，仍需保存。仅使用不含凭据的公开 HTTPS 文件，默认端口 443，不跟随重定向。完整地址会保留在本机历史中。</div></details>
  </div>
  <label>有效失败按 0 Mbps 计算<input id="zeroFailures" type="checkbox" ${c.zeroFailures?'checked':''}></label>
  <div class="hint">所有来源共用此统计选项。下载质量分、P20 和下行波动率始终计入有效失败。</div>
  </details><details><summary>高级下载设置与晚高峰时段</summary>
  ${num('seconds','下载时长上限（1–30 秒）',c.seconds,1,30)}
  ${num('sampleMiB','单次上限（0.25–128 MiB）',c.sampleMiB,0.25,128,'any')}
  ${num('concurrency','同时下载（1–4）',c.concurrency,1,4)}
  ${num('perRun','自定义任务每轮最多（项）',c.perRun,1,40)}
  <div class="hint">所有测速共用滚动预算，按响应正文计量，协议和缓冲开销另计。同一对象至少间隔 15 分钟。自定义任务的周期在各任务内设置。</div>
  <h3>晚高峰 · 服务器本地时间</h3>
  <div class="fields">${num('peakStart','起始小时',c.peakStart,0,23)}${num('peakEnd','结束小时（不含）',c.peakEnd,1,24)}</div>
  </details><div class="actions sticky"><button type="button" id="back">监控设置</button><button class="primary">保存设置</button></div></form>`,'settings');
  $('back').onclick=ui.settings;
  const form=$('form'),fields=form.elements;
  const collect=siteEditor(c,state.sources??[]);
  form.addEventListener('invalid',event=>{
    const section=event.target.closest('details');
    if(section)section.open=true;
  },true);
  const estimate=()=>{
    const enabled=fields.poolEnabled.checked;
    fields.poolMinutes.disabled=fields.poolPerRun.disabled=!enabled;
    const hint=$('pool-estimate');
    if(!enabled){hint.textContent='保存后暂停监控池自动测速，保留历史记录。';return;}
    const [period,batch,size,budget]=['poolMinutes','poolPerRun','sampleMiB','dailyMiB'].map(k=>fields[k].valueAsNumber);
    if(![period,batch,size,budget].every(v=>v>0)||size>budget){hint.textContent='请检查周期、数量和预算。';return;}
    const online=state.nodes.filter(n=>!n.archived&&!n.excluded&&n.online&&n.configVersion).length;
    const slots=Math.min(online,batch)*1440/period;
    const capacity=Math.min(slots,Math.floor(budget/size));
    hint.textContent='当前在线可测 '+online+' 项。'+(capacity?
      '按每次满额、无其他任务估算，平均每天约 '+fmt(capacity,1)+' 次，约 '+fmt(online*24/capacity,1)+' 小时覆盖一轮。':
      '暂时没有可测对象。');
  };
  form.oninput=estimate;estimate();
  form.onsubmit=e=>{
    e.preventDefault();const next=structuredClone(c);
    if(!collect(next))return;
    next.zeroFailures=$('zeroFailures').checked;
    next.pool.enabled=e.target.elements.poolEnabled.checked;
    for(const [k,v] of new FormData(e.target)){
      if(k==='poolEnabled'||k==='single')continue;
      if(k==='poolMinutes')next.pool.minutes=Number(v);
      else if(k==='poolPerRun')next.pool.perRun=Number(v);
      else next[k]=Number(v);
    }
    const changed=next.seconds!==c.seconds||next.sampleMiB!==c.sampleMiB||
      ['',...new Set(next.overrides.map(o=>o.id))].some(id=>activeSites(next,id)!==activeSites(c,id));
    if(changed&&!confirm('采样条件已改变。受影响的来源将从保存时重新计算测速指标，旧记录可在详情中查看。确认保存？'))return;
    if(!changed&&next.zeroFailures!==c.zeroFailures&&!confirm('显示均速、波动和跟随设置的规则将按新口径计算。确认保存？'))return;
    act('save',{config:next});
  };
};

function taskList(){
  const tasks=state.config.tasks;
  panel('检测任务',`<div class="actions"><button id="add" class="primary">新建任务</button><button id="back">监控设置</button></div>
    <p class="hint">手动执行也使用当前预算。定时任务保存后按上次开始时间计算，首次启用将在 30 秒内开始。任务串行执行。</p>
    ${tasks.map((t,i)=>{
      const next=state.schedule.find(v=>v.id===t.id)?.next;
      return `<div class="task"><strong>${esc(t.name)}</strong> ${badge(t.enabled?'每 '+t.minutes+' 分钟':'仅手动',t.enabled?'good':'')}
      <p>${({ordinary:'普通节点',chain:'链式组合',all:'两类对象'})[t.scope]} · ${t.targets.length?'指定 '+t.targets.length+' 项':'全部在测'} ${t.from?' · 上游 '+esc(tasks.find(v=>v.id===t.from)?.name):''}</p>
      <p>${t.steps.map(s=>labels[s.type]).join(' → ')}</p>
      ${t.enabled?'<small>下次执行 '+(next>state.now?date(next):'等待调度')+'</small>':''}
      <div class="actions"><button data-run="${i}" ${current?'disabled':''}>立即执行</button>
      <button data-edit="${i}">编辑</button><button data-delete="${i}">删除</button></div></div>`;
    }).join('')}`,'tasks');
  $('back').onclick=ui.settings;
  $('add').onclick=()=>edit({id:crypto.randomUUID(),name:'',enabled:false,minutes:360,scope:'all',targets:[],from:'',steps:[{type:'online'}]});
  $('body').querySelectorAll('[data-run]').forEach(b=>b.onclick=()=>act('run',{id:tasks[b.dataset.run].id}));
  $('body').querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>edit(structuredClone(tasks[b.dataset.edit])));
  $('body').querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>{
    const t=tasks[b.dataset.delete];
    if(tasks.some(x=>x.from===t.id))return error(Error('请先解除下游任务的引用'));
    if(confirm('删除「'+t.name+'」？保留既有记录。'))act('save',{config:{...state.config,tasks:tasks.filter(x=>x!==t)}});
  });
}

const preset={history:{days:7,tests:2,effectiveAvg:null,successAvg:null,successRate:null,cv:null},online:{},latency:{max:500},region:{codes:[]},speed:{min:1},stability:{max:10,samples:30}};
function edit(t){
  const tasks=state.config.tasks;
  const choices=new Map(state.nodes.filter(n=>!n.archived).map(n=>[n.id,(n.kind==='chain'?'链式 · ':'普通 · ')+n.name]));
  for(const id of t.targets)if(!choices.has(id))choices.set(id,'已轮出 · '+id.slice(-8));
  panel('任务设置',`<form id="form">
    <label>名称<input name="title" value="${esc(t.name)}" required maxlength="60"></label>
    <div class="fields"><label><input type="checkbox" name="enabled" ${t.enabled?'checked':''}>定时执行</label>
    ${num('minutes','周期（15–43200 分钟）',t.minutes,15,43200)}</div>
    <label>检测范围<select name="scope">${Object.entries({all:'两类对象',ordinary:'普通节点',chain:'链式组合'}).map(([k,v])=>option(k,v,k===t.scope)).join('')}</select></label>
    <label>上游结果<select name="from">${option('','不使用')+tasks.filter(x=>x.id!==t.id).map(x=>option(x.id,x.name,x.id===t.from)).join('')}</select></label>
    <div class="hint">取上游最近一次成功执行的通过名单与当前范围的交集。上游失败、配置变更或超过一个上游周期，需重新执行上游。</div>
    <details><summary id="chosen"></summary>
    <p class="hint">不选时跟随当前监控池。按 Ctrl 可多选，已轮出的对象暂不参与。</p>
    <select multiple name="targets" aria-label="指定对象">${[...choices].map(([id,name])=>option(id,name,t.targets.includes(id))).join('')}</select>
    <button type="button" id="clear">取消指定</button></details>
    <h3>依次筛选</h3><div class="hint">只对在线、近期确认成功且未排除的对象下载。其他步骤复用现有监控证据，建议先过滤再测速。</div>
    <div id="steps"></div><div class="actions"><select id="type" aria-label="可用步骤"></select><button type="button" id="append">添加步骤</button></div>
    <div class="actions sticky"><button type="button" id="back">返回</button><button class="primary">保存任务</button></div>
  </form>`,'edit');
  const f=$('form'),list=f.elements.targets;
  function chosen(){$('chosen').textContent=list.selectedOptions.length?'指定对象 · '+list.selectedOptions.length+' 项':'指定对象 · 当前不限';}
  chosen();list.onchange=chosen;$('clear').onclick=()=>{list.selectedIndex=-1;chosen();};
  function draw(){
    const remaining=Object.keys(preset).filter(k=>!t.steps.some(s=>s.type===k));
    $('append').disabled=!remaining.length;
    $('type').innerHTML=remaining.map(k=>option(k,labels[k])).join('');
    $('steps').innerHTML=t.steps.map((s,i)=>{
      const params={
        history:'仅用已完成轮次，空白不限。<label>天数<select name="days">'+[1,7,30,90,365].map(d=>option(d,d,d===s.days)).join('')+'</select></label>'+
          num('tests','有效次数 ≥',s.tests,1,100000)+
          Object.entries({effectiveAvg:'有效均速 ≥',successAvg:'成功均速 ≥',successRate:'成功率 % ≥',cv:'波动 % ≤'})
            .map(([k,label])=>num(k,label,s[k]??'',0,k==='successRate'?100:100000,'any').replace('required','')).join(''),
        online:'最近确认在线',
        latency:num('max','≤ ms',s.max,1,60000),
        region:`<label>允许<input name="codes" value="${esc(s.codes?.join(','))}" placeholder="如 HK,JP · 留空不限"></label>`,
        speed:num('min','≥ Mbps',s.min,0,100000,'any'),
        stability:num('max','风险 ≤',s.max,0,1e7,'any')+num('samples','样本 ≥',s.samples,1,100000)
      };
      return `<div class="step" data-pos="${i}"><b>${i+1} · ${labels[s.type]}</b>${params[s.type]}<div class="order">
      <button type="button" data-move="-1" aria-label="上移" ${i?'':'disabled'}>↑</button>
      <button type="button" data-move="1" aria-label="下移" ${i+1<t.steps.length?'':'disabled'}>↓</button>
      <button type="button" data-move="0" ${t.steps.length===1?'disabled':''}>移除</button></div></div>`;
    }).join('');
  }
  $('steps').oninput=e=>{
    const s=t.steps[e.target.closest('.step').dataset.pos],{name,value}=e.target;
    s[name]=name==='codes'?value.toUpperCase().split(/[,，\s]+/).filter(Boolean):value===''?(s.type==='history'?null:''):Number(value);
  };
  $('steps').onclick=e=>{
    const offset=Number(e.target.dataset.move);
    if(Number.isNaN(offset))return;
    const i=Number(e.target.closest('.step').dataset.pos),[s]=t.steps.splice(i,1);
    if(offset)t.steps.splice(i+offset,0,s);
    draw();
  };
  draw();
  $('append').onclick=()=>{const type=$('type').value;t.steps.push({type,...structuredClone(preset[type])});draw();};
  $('back').onclick=taskList;
  f.onsubmit=e=>{
    e.preventDefault();
    const data=new FormData(f);
    Object.assign(t,{name:data.get('title').trim(),enabled:data.has('enabled'),minutes:Number(data.get('minutes')),
      scope:data.get('scope'),targets:data.getAll('targets'),from:data.get('from')});
    if(t.targets.length&&t.scope!=='all'&&!t.targets.some(x=>x.startsWith(t.scope+':')))return error(Error('指定对象与检测范围没有交集'));
    const next=[...tasks],i=next.findIndex(x=>x.id===t.id);
    next[i<0?next.length:i]=t;
    act('save',{config:{...state.config,tasks:next}});
  };
}

function plot(rows){
  const valid=rows.filter(r=>r.outcome==='success');
  if(!valid.length)return '<p class="hint">窗口内暂无成功样本。</p>';
  const first=rows[0].at,span=rows.at(-1).at-first;
  const max=valid.reduce((m,v)=>Math.max(m,v.mbps),0.01);
  const points=valid.map(r=>[span?50+510*(r.at-first)/span:305,162-138*r.mbps/max]);
  return `<svg viewBox="0 0 585 200" role="img" aria-label="按采样时间显示的下载速度曲线，单位 Mbps">
    ${[0,.5,1].map(k=>`<path d="M50 ${162-138*k} h510" stroke="#dde4ee"/><text x="42" y="${166-138*k}" text-anchor="end">${fmt(k*max)}</text>`).join('')}
    <polyline points="${points.map(p=>p.join(',')).join(' ')}" fill="none" stroke="#0f6cbd" stroke-width="2"/>
    ${points.map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="3.5" fill="#0f6cbd"><title>${date(valid[i].at)} · ${fmt(valid[i].mbps,2)} Mbps</title></circle>`).join('')}
    <text x="50" y="188">${date(first)}</text><text x="560" y="188" text-anchor="end">${span?date(first+span):''}</text></svg>`;
}
function table(head,rows){
  return '<div class="compact-table"><table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(r=>'<tr>'+r.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
async function historyChart(content,n,days,c,policy=n.archived?n.policy:null){
  try{
    const {rows,summary:s,hourly,addresses,versions,current,selected}=await ui.json('/api/quality?'+new URLSearchParams({view:'history',id:n.id,version:n.configVersion??'',days,...(policy?{policy}:{})}));
    if(!content.isConnected)return;
    content.insertAdjacentHTML('beforeend',`<p><b>${esc(n.name)}</b> ${badge(n.kind==='chain'?'链式组合':'普通节点')} ${badge('版本 '+(n.configVersion??'未知').slice(0,8))}</p>
    <div id="policySelector"></div>
    <h3>下载趋势 · ${days} 天 · Mbps</h3>
    <p class="metric">${esc(summaryText(s))}</p>
    <p>有效均速 ${fmt(s.effectiveAvg,2)} · 成功均速 ${fmt(s.successAvg,2)} · 波动 ${pct(s.cv)} · 晚高峰 ${fmt(s.peak,2)}</p>
    ${plot(rows)}
    <p class="hint">下载质量分、P20 和下行波动率将有效失败计零。趋势仅连成功值。晚高峰 ${c.peakStart}–${c.peakEnd} 时计入 ${s.peakCount} 条。波动需要至少两条入选样本且均速大于零。不同站点会影响总均速和波动，请对照分站结果。旧记录仅能核实域名。</p>
    ${rows.length?'<h3>各测速地址</h3>'+table(['地址','有效均速','成功均速','成功 / 有效','成功率','波动','无效'],addresses.map(a=>[a.address+(a.hostOnly?'（仅域名）':''),fmt(a.effectiveAvg,2),fmt(a.successAvg,2),a.count+' / '+a.tests,pct(a.successRate),pct(a.cv),a.invalid]))+
    '<details><summary>分时统计 · 服务器本地时间</summary>'+table(['时段','成功 / 有效','均速 Mbps','波动'],hourly.flatMap((h,i)=>h.attempts?[[i+'–'+(i+1)+' 时',h.count+' / '+h.tests,fmt(h.avg,2),pct(h.cv)]]:[]))+'</details>'+
    '<h3>窗口内全部记录 · '+rows.length+' 条</h3>'+table(['时间','判定','原始 Mbps','MiB','秒','结束原因','归因依据','下载地址','配置版本'],rows.reverse().map(r=>[date(r.at),{success:'成功',failure:'有效失败',invalid:'无效'}[r.outcome],fmt(r.mbps,2),mib(r.bytes),fmt(r.elapsed/1000,2),
      [explain(r.reason),r.reason,r.detail].filter(Boolean).join(' '),{shared:'疑似共同故障',uncertain:'证据不足',control:'同站对照成功',isolated:'孤立故障推定',download:'下载完成',manual:'手动排除',pending:'任务未结束',excluded:'不计入'}[r.basis],
      r.endpoint??r.host,(r.inherited?'兼容继承 · ':'')+r.version])):''}`);
    const selector=content.querySelector('#policySelector'),chosen=versions.find(v=>v.version===selected);
    const info=v=>'v'+v.version+' · '+(v.version===current?'当前':'历史')+' · '+v.count+' 条';
    selector.innerHTML=(versions.length>1?'<label>测速策略<select>'+versions.slice().reverse().map(v=>option(v.version,info(v),v.version===selected)).join('')+'</select></label>':'')+
      '<p class="hint">'+(selected===current?'当前策略':'仅供回看，不参与当前排名')+' v'+selected+' · '+(chosen.at?date(chosen.at)+' 生效':'初始记录')+
      ' · '+chosen.seconds+' 秒 / '+chosen.sampleMiB+' MiB · '+esc(chosen.urls.map(u=>new URL(u).hostname).join(' → '))+'</p>'+
      '<details><summary>策略地址与顺序</summary>'+chosen.urls.map(u=>'<p class="hint">'+esc(u)+'</p>').join('')+
      '<p class="hint">历史分数按当前公式复算。升级前仅存域名的记录以原始证据为准。</p></details>';
    const select=selector.querySelector('select');
    if(select)select.onchange=()=>{
      const version=Number(select.value);
      content.replaceChildren();
      void historyChart(content,n,days,c,version);
    };
  }catch{content.append('读取速度历史失败。');}
}
