const dnsNames={default:'客户端默认','fake-ip':'Fake-IP','redir-host':'Redir-Host',inherit:'继承模板',custom:'自定义 IP'};
const presetBase='https://raw.githubusercontent.com/iluobei/miaomiaowu/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6/rule_templates/';
export function setupTools({$,E,state,ordinary,getDraft,api,loadState,changed,chooseMode,getClient}){
 const recommended='smart',isFixed=s=>s.scene==='fixed'||s.exitMode==='fixed';
 let client=getClient();
 let library=state.templates,latest,editing=false;
 const result=text=>{$('templateResult').textContent=text;};
 const menu=(el,values,value)=>{
  el.replaceChildren();
  for(const [key,label]of values)el.add(new Option(label,key));
  el.value=value;
 };
 const current=()=>library.find(t=>t.id===$('templateId').value);
 const call=async body=>(await api('export-template',body)).json();
 function renderLibrary(list){
  list=list.filter(t=>!t.destination||t.destination===state.target);
  library=list;
  const pick=$('templateId');
  pick.replaceChildren(new Option('',''));
  const scenes=$('scene');
  scenes.replaceChildren();
  const add=(name,items)=>{
   const group=E('optgroup');group.label=name;
   for(const [key,title] of items)group.append(new Option(title,key));
   if(items.length)scenes.append(group);
  };
  add('内置离线模板',Object.entries(state.presets).map(([k,[name]])=>[k,name]));
  add('兼容选项',Object.entries({legacy:'原有简洁模式',minimal:'仅兜底',daily:'日常分流',full:'全功能',global:'全局代理（局域网例外）',fixed:'原固定出口'})
   .filter(([k])=>k===state.settings.scene||k==='legacy'||k==='minimal'||k!=='fixed'&&ordinary));
  const convert=['surge','sing-box','stash','shadowrocket','loon-conf','qx-conf'].includes(client.validator);
  for(const [label,items]of [['我的模板',list.filter(t=>t.format==='converted'||!convert&&t.format==='clash')],
    ['可转换模板 · Clash',list.filter(t=>convert&&t.format==='clash')]]){
   if(!items.length)continue;
   const group=E('optgroup');group.label=label;
   for(const t of items)group.append(new Option(t.name+' · '+t.format,t.id));
   pick.append(group);
   add(label,items.map(t=>['saved:'+t.id,t.name+' · '+(t.destination?'转换副本':t.remote?'在线快照':'个人')]));
  }
  $('conversionHelp').textContent=convert&&list.length&&list.every(t=>t.format==='clash')?
   '当前只有 Clash 模板。你可以使用内置模板，或先预览转换结果。原模板会保留。':
   '原模板加密保存。在线来源仅按需获取，更新后请预览并确认新版本。INI 自动生成独立转换副本。';
 }
 function showVersions(){
  const t=current(),s=getDraft();
  $('editTemplate').hidden=$('versionPanel').hidden=!t;
  $('copyScene').hidden=!!t;
  if(!t)return;
  const items=t.versions.map(v=>[v.hash,new Date(v.updatedAt).toLocaleString('zh-CN')+' · '+v.hash.slice(0,8)+' · '+v.groups+' 组 / '+v.rules+' 条']);
  if(s.templateHash&&!items.some(([id])=>id===s.templateHash))items.push([s.templateHash,'已绑定版本缺失，请重新选择']);
  menu($('templateRevision'),items,s.templateHash||t.hash);
  $('convertTemplate').hidden=client.legacy||!!t.destination;
  $('refreshTemplate').hidden=!t.remote&&!library.some(v=>'converted-'+v.id===t.id&&v.remote);
  $('cacheTemplate').hidden=!t.providers.length;
  $('providerInfo').textContent=[...t.providers,...t.issues,...t.changes].join(' · ');
 }
 function renderBusiness(){
  if(!$('businessPanel').open)return;
  const s=getDraft(),box=$('business'),locked=isFixed(s);
  const allowDirect=ordinary||client.legacy&&!locked&&!state.presets[s.scene];
  const items=[['off','未单独设置，继续匹配'],['proxy','明确走默认代理'],...allowDirect?[['DIRECT','显式直连']]:[],['REJECT','拒绝'],
   ...client.single?[]:(latest?.policies??[]).filter(g=>!locked||g.backKey===s.fixedBack).map(g=>['exit:'+g.backKey,'指定出口 · '+g.name])];
  box.replaceChildren();
  const list=s.scene==='custom'?[{id:'custom',label:'自定义规则',rules:s.customRules??[]},...state.catalog]:state.catalog;
  for(const [index,item] of list.entries()){
   const line=E('div'),select=E('select'),value=s.business[item.id]??state.defaults[s.scene]?.[item.id]??(item.id==='custom'?'proxy':'off');
   const options=items.filter(([key])=>key!=='off'||item.id!=='final');
   if(!options.some(([k])=>k===value))options.push([value,'原出口不可用，请重新选择']);
   menu(select,options,value);
   select.setAttribute('aria-label',item.label+' 出口');
   select.onchange=()=>{s.business[item.id]=select.value;summary();changed();};
   const details=E('details');
   details.append(E('summary',item.id==='final'?'兜底规则':item.rules.length+' 条规则'),E('small',item.rules.join(' · ')));
   line.append(E('span',(index+1)+' · '+item.label),select,details);
   box.append(line);
  }
 }
 function summary(){
  const s=getDraft(),p=latest?.settings;
  const valid=p&&['scene','templateId','templateHash','routingMode','exitMode','fixedBack','business','customRules','format']
   .every(k=>JSON.stringify(s[k])===JSON.stringify(p[k]));
  const fallback=s.business.final??'proxy',master=s.routingMode==='free'?'出口选择':s.routingMode==='fixed-paths'?'链式出口':'节点选择';
  const next=fallback==='proxy'?master:fallback.startsWith('exit:')?
   latest?.policies.find(g=>g.backKey===fallback.slice(5))?.name??'指定出口待核对':fallback;
  const r=valid&&latest.routing;
  const gate=!ordinary&&client.validator==='shadowrocket';
  const final=r?.final??(s.templateId?'请预览模板的最终规则':next);
  const flow=r?.first?' → '+r.first:'';
  const initial=gate?'核对两跳组初始拒绝。核对代理通过后逐组启用，刷新后再次检查。':'';
  $('routeSummary').textContent=initial+'未命中时 → '+final+flow+'。'+(s.templateId?'规则和优先级取自所选版本，详见预览。':
   '未单独设置的业务继续向下匹配。'+(!ordinary?'所有已选路径失效时连接失败。':''));
 }
 function render(){
  const s=getDraft(),custom=!!s.templateId,locked=isFixed(s);
  client=getClient();
  $('scenarioPanel').hidden=$('routeSection').hidden=!!client.nodes;
  $('exitField').hidden=ordinary||!!client.single||s.routingMode!=='per-back'&&!locked;
  $('exitMode').value=locked?'fixed':'pool';
  $('fixedField').hidden=ordinary||!locked;
  $('exitNote').textContent=client.single?(ordinary?'完整 JSON 仅支持一条普通出站。全局优选一条或手动指定一个节点。':'Xray 每轮只导出一条路径，必须指定后置。故障后需等服务端重新选线并在客户端更新。'):
   ordinary?'':locked?'只在指定后置内切换前置。固定后置不保证供应商 IP 不变。':
   s.routingMode==='per-back'?'跟随监控时，各后置按正式历史成绩独立优选前置。组内切换不会更换后置。':'';
  if(!ordinary){
   $('groupScopeField').hidden=!s.guided||locked||s.routingMode!=='per-back';
   $('chooseFree').disabled=$('choosePairs').disabled=locked;
  }
  const choices=[['','请选择在监后置'],...(latest?.members??[]).filter(n=>n.kind==='back'&&n.available&&n.chainMonitored).map(n=>[n.key,n.name])];
  if(s.fixedBack&&!choices.some(([k])=>k===s.fixedBack))choices.push([s.fixedBack,'原后置已失效']);
  menu($('fixedBack'),choices,s.fixedBack);
  if(client.nodes)return;
  $('libraryPanel').hidden=!!client.single;
  if(custom&&!library.some(t=>t.id===s.templateId)){
   $('templateId').add(new Option('绑定的模板已缺失',s.templateId));
   $('scene').add(new Option('绑定的模板已缺失','saved:'+s.templateId));
  }
  $('templateId').value=s.templateId;
  $('scene').value=custom?'saved:'+s.templateId:s.scene;
  $('businessPanel').hidden=custom||s.scene==='legacy';
  $('customField').hidden=s.scene!=='custom';
  $('customRules').value=(s.customRules??[]).join('\n');
  $('dnsPanel').hidden=client.dns.length===1;
  menu($('dnsMode'),client.dns.filter(k=>custom||k!=='inherit').map(k=>[k,dnsNames[k]]),s.dnsMode);
  $('resolverField').hidden=!['custom','fake-ip','redir-host'].includes(s.dnsMode);
  $('resolvers').value=s.resolvers.join(' ');
  $('recommended').hidden=s.scene===recommended&&!custom;
  $('recommended').textContent='使用智能分流';
  const t=current();
  $('sceneHelp').textContent=custom?(t?(t.remote?'在线快照':t.destination?'转换副本':'个人模板')+' · '+t.name+' · '+(s.templateHash||t.hash).slice(0,8)+'。发布绑定此版本。':'原模板不可用，请重新选择。'):
   '内置离线 · '+client.label+' · '+(state.presets[s.scene]?.[1]??({fixed:'兼容原固定后置，切换模板保留指定出口',daily:'局域网与部分国内服务直连',full:'兼容旧业务目录，包含直连例外',global:'局域网直连，其他流量走代理',minimal:'仅兜底',legacy:'沿用原简洁模式'})[s.scene]);
  renderBusiness();summary();showVersions();
 }
 function selectTemplate(id,hash){
  const s=getDraft();
  s.templateId=id;s.templateHash=hash??'';
  s.dnsMode=id&&client.dns.includes('inherit')?'inherit':'default';
  render();changed();
 }
 function useScene(scene){
  const s=getDraft();
  if(isFixed(s))s.exitMode='fixed';
  if(s.templateId){s.templateId='';s.templateHash='';s.dnsMode='default';}
  s.scene=scene;s.business={};
  render();changed();
 }
 $('scene').onchange=()=>{
  const key=$('scene').value;
  if(key.startsWith('saved:')){
   const id=key.slice(6);selectTemplate(id,library.find(t=>t.id===id)?.hash);
  }else useScene(key);
 };
 $('exitMode').onchange=()=>{
  const s=getDraft();
  s.exitMode=$('exitMode').value;
  if(s.scene==='fixed'&&s.exitMode!=='fixed')s.scene='minimal';
  if(s.exitMode==='fixed'&&(!s.guided||s.routingMode!=='per-back'))chooseMode('per-back');
  render();changed();
 };
 $('customRules').oninput=()=>{
  getDraft().customRules=$('customRules').value.split(/\r?\n/).map(r=>r.trim()).filter(Boolean);
  renderBusiness();changed();
 };
 $('recommended').onclick=()=>useScene(recommended);
 $('fixedBack').onchange=()=>{getDraft().fixedBack=$('fixedBack').value;render();changed();};
 $('dnsMode').onchange=()=>{getDraft().dnsMode=$('dnsMode').value;render();changed();};
 $('resolvers').oninput=()=>{getDraft().resolvers=$('resolvers').value.split(/[\s,，]+/).filter(Boolean);changed();};
 $('restoreBusiness').onclick=()=>{getDraft().business={};renderBusiness();summary();changed();};
 $('templateId').onchange=()=>selectTemplate($('templateId').value,current()?.hash);
 $('templateRevision').onchange=()=>{getDraft().templateHash=$('templateRevision').value;changed();};
 $('templateText').oninput=()=>{editing=true;};
 const unsaved=()=>editing&&!!$('templateText').value;
 const checkEdit=()=>{
  if(!unsaved())return true;
  if(!confirm('编辑中的模板尚未保存，确认放弃本次编辑？'))return false;
  editing=false;return true;
 };
 window.addEventListener('beforeunload',event=>{if(unsaved()){event.preventDefault();event.returnValue='';}});
 function copy(raw){
  if(!checkEdit())return;
  $('templateText').value=raw;editing=true;
  $('templateName').value='';$('templateText').focus();
  result('复制了分流与策略组。请填写副本名称，核对规则后保存。');
 }
 $('copyScene').onclick=()=>{
  const s=getDraft(),rules=[],groups=[];
  if(s.scene==='custom'&&s.customRules?.length){
   const via=s.business.custom??'proxy';
   if(via.startsWith('exit:'))return result('指定出口依赖当前名单，请先改为代理。');
   if(via!=='off')for(const rule of s.customRules)rules.push(rule+','+(via==='proxy'?'默认代理':via)+(rule.startsWith('IP-CIDR')?',no-resolve':''));
  }
  groups.push({name:'默认代理',type:'select',proxies:['__PROXY_NODES__']});
  for(const item of state.catalog){
   const via=s.business[item.id]??state.defaults[s.scene]?.[item.id]??(item.id==='final'?'proxy':'off');
   if(via==='off')continue;
   if(via.startsWith('exit:'))return result('指定出口依赖当前名单，请先改为代理或直连。');
   const label='分流 · '+item.label;
   if(via==='proxy')groups.push({name:label,type:'select',proxies:['默认代理']});
   for(const r of item.rules)rules.push(r+','+(via==='proxy'?label:via)+(r.startsWith('IP-CIDR')?',no-resolve':''));
  }
  copy(JSON.stringify({'proxy-groups':groups,rules},null,2));
 };
 async function perform(action,input={}){
  const t=current(),id=t?.id,hash=$('templateRevision').value;
  const name=$('templateName').value.trim();
  if(action==='rollback'&&!confirm('只调整模板库当前版本，已发布的绑定保持不变。继续？'))return;
  if(action==='cache'&&!confirm('允许从列出的 HTTPS 来源下载并校验外部规则，保存独立离线副本？'))return;
  if(action==='import'&&!input.name&&!name)return result('请填写模板名称。');
  const original=action==='refresh'&&library.find(v=>'converted-'+v.id===id);
  result('正在处理模板…');
  const response=await call({action,destination:state.target,outputFormat:getDraft().format,id:original?.id??id,hash:original?.hash??hash,name,allowExternal:action==='cache',...input});
  if(action==='edit')return copy(response.raw);
  if(action==='diff')return result('与当前版本差异 · '+(response.fields.join('、')||'无'));
  if(input.raw&&!input.name){editing=false;$('templateText').value='';}
  const next=await loadState();renderLibrary(next.templates);
  selectTemplate(response.id,response.hash);
  result(['已保存 · '+response.name,...response.issues,...response.changes,
   '变更字段 · '+(response.fields?.join('、')||'无')].join('\n'));
 }
 for(const [key,action]of Object.entries({convert:'convert',edit:'edit',refresh:'refresh',rollback:'rollback',cache:'cache',diff:'diff',
    fetch:'import',save:'import'})){
  const button=$(key+'Template');
  button.onclick=async()=>{
   button.disabled=true;
   try{
    const preset=$('onlinePreset').value;
    const input=key==='fetch'?{url:preset==='mini'?'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Mini_NoAuto.ini':preset?presetBase+preset+'__v3.yaml':$('templateSource').value,
     ...preset?{name:preset==='mini'?'ACL4SSR · Mini 无测速':'妙妙屋 V3 · '+preset}:{}}:key==='save'?{raw:$('templateText').value}:{};
    await perform(action,input);
    }catch(e){result(e.code?.startsWith('EXPORT_RULESET_')?e.message:'模板处理失败。请检查来源、大小、规则及策略组。含凭据或 URL 的分流不提供明文编辑。原有快照保留。');}
   finally{button.disabled=false;$('templateSource').value='';}
  };
 }
 function hideQR(){
  $('qrCanvas').width=0;$('qrCanvas').hidden=$('qrClose').hidden=true;
 }
 $('qrClose').onclick=hideQR;
 document.addEventListener('visibilitychange',()=>{if(document.hidden)hideQR();});
 function publication(p){
  hideQR();
  const link=kind=>{
   const value=p.links?.[kind];
   try{
    const url=new URL(value);
    return url.protocol==='https:'&&!url.username&&!url.password&&!/^(?:localhost\.?$|127\.|0\.0\.0\.0$|\[::1\]$)/i.test(url.hostname)?value:null;
   }catch{return null;}
  };
  $('copyLocal').hidden=!!client.mobile;
  $('mobileHint').textContent=client.mobile&&!link('tailscale')&&!link('funnel')?
   '尚未配置跨设备地址。手机无法使用发布电脑的回环链接。可先下载文件，或配置受信私网。':
   '';
  for(const [id,kind] of [['qrTail','tailscale'],['qrPublic','funnel']]){
   const url=link(kind),button=$(id);button.hidden=!p.ready||!url;
   button.onclick=()=>{
    if(!p.ready||!url)return;
    if(!globalThis.qrcode){$('publicationError').textContent='本地二维码依赖缺失，请检查 npm 安装。';return;}
    const qr=globalThis.qrcode(0,'M');qr.addData(url);qr.make();
    const size=qr.getModuleCount(),canvas=$('qrCanvas');
    canvas.width=canvas.height=(size+8)*6;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='black';
    for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(qr.isDark(y,x))ctx.fillRect((x+4)*6,(y+4)*6,6,6);
    canvas.hidden=$('qrClose').hidden=false;
   };
  }
 }
 return {render,renderLibrary,publication,selectTemplate,checkEdit,
  formatChanged(){client=getClient();renderLibrary(library);render();},
  preview(p){latest=p;render();},renderBusiness,
  describe(p){return [p.template?p.template.name+' · '+p.template.hash.slice(0,8):state.scenes[p.scene]??'简洁模式',
   'DNS · '+dnsNames[p.dnsMode], '跳过 '+p.skipped.reduce((sum,x)=>sum+x.count,0)+(ordinary?' 个不兼容节点':' 条不兼容组合')].join('　');}};
}
