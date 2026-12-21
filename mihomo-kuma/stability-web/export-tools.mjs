const dnsNames={default:'客户端默认','fake-ip':'Fake-IP','redir-host':'Redir-Host',inherit:'继承模板',custom:'自定义 IP'};
const presetBase='https://raw.githubusercontent.com/iluobei/miaomiaowu/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6/rule_templates/';
export function setupTools({$,E,state,ordinary,getDraft,api,loadState,changed,chooseMode}){
 const client=state.clients[state.target],recommended=ordinary?'daily':'fixed';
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
  pick.replaceChildren(new Option('使用内置场景',''));
  const convert=['surge','sing-box','stash','shadowrocket','loon-conf'].includes(client.validator);
  for(const [label,items]of [['我的模板',list.filter(t=>t.format==='converted'||!convert&&t.format==='clash')],
    ['可转换模板 · Clash',list.filter(t=>convert&&t.format==='clash')]]){
   if(!items.length)continue;
   const group=E('optgroup');group.label=label;
   for(const t of items)group.append(new Option(t.name+' · '+t.format,t.id));
   pick.append(group);
  }
  $('conversionHelp').textContent=convert&&list.length&&list.every(t=>t.format==='clash')?
   '当前只有 Clash 模板。你可以使用内置模板，或先预览转换结果。原模板会保留。':
   '原模板加密保存。在线来源仅按需获取，更新后请预览并确认新版本。INI 自动生成独立转换副本。';
 }
 function showVersions(){
  const t=current(),s=getDraft();
  $('versionPanel').hidden=!t;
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
  const s=getDraft(),box=$('business'),fixed=s.scene==='fixed';
  const items=[['off','关闭'],['proxy','代理'],...fixed||client.experimental?[]:[['DIRECT','直连']],['REJECT','拒绝'],
   ...(latest?.policies??[]).map(g=>['exit:'+g.backKey,g.name])];
  box.replaceChildren();
  for(const [index,item] of state.catalog.entries()){
   const line=E('label'),select=E('select'),value=s.business[item.id]??state.defaults[s.scene]?.[item.id]??'off';
   const options=items.filter(([key])=>key!=='off'||item.id!=='final');
   if(!options.some(([k])=>k===value))options.push([value,'原出口缺失']);
   menu(select,options,value);
   select.onchange=()=>{getDraft().business[item.id]=select.value;changed();};
   line.append(E('span',(index+1)+' · '+item.label),select,E('small',item.rules.join(' · ')));
   box.append(line);
  }
 }
 function render(){
  const s=getDraft(),custom=!!s.templateId;
  $('sceneField').hidden=client.nodes||custom||client.single;
  $('libraryPanel').hidden=!!client.single;
  $('scenarioPanel').hidden=!!client.nodes;
  if(client.nodes)return;
  if(custom&&!library.some(t=>t.id===s.templateId))$('templateId').add(new Option('绑定的模板已缺失',s.templateId));
  $('templateId').value=s.templateId;
  $('scene').value=s.scene;
  $('businessPanel').hidden=!!client.single||custom||s.scene==='legacy';
  $('fixedField').hidden=s.scene!=='fixed'||custom;
  const choices=[['','请选择后置'],...(latest?.members??[]).filter(n=>n.kind==='back'&&n.available).map(n=>[n.key,n.name])];
  if(s.fixedBack&&!choices.some(([k])=>k===s.fixedBack))choices.push([s.fixedBack,'原后置已失效']);
  menu($('fixedBack'),choices,s.fixedBack);
  $('dnsField').hidden=client.dns.length===1;
  menu($('dnsMode'),client.dns.filter(k=>custom||k!=='inherit').map(k=>[k,dnsNames[k]]),s.dnsMode);
  $('resolverField').hidden=!['custom','fake-ip','redir-host'].includes(s.dnsMode);
  $('resolvers').value=s.resolvers.join(' ');
  $('recommended').hidden=!!state.lastAt||!!state.hasDraft||custom||s.scene===recommended;
  $('recommended').textContent='采用推荐场景 · '+state.scenes[recommended];
  $('sceneHelp').textContent=custom?'模板版本随手动发布绑定，变更不会自动替换已确认版本。':
   ({fixed:'仅通过同一后置的已选完整路径拨号。全部失败时连接失败，供应商 IP 仍可能变化。',
    daily:'离线常用域名和局域网规则，未命中走代理。未加载完整 GEO。',full:'可逐项选择业务出口。外部规则集需单独导入或缓存。未加载完整 GEO。',
    global:'除局域网等已列明的例外，流量默认走代理。',minimal:'仅保留节点选择和明确的兜底规则。',legacy:'沿用原有简洁模式和选线策略。'})[s.scene];
  renderBusiness();showVersions();
 }
 function selectTemplate(id,hash){
  const s=getDraft();
  if(id&&s.scene==='fixed'){
   $('templateId').value=s.templateId;
   $('sceneHelp').textContent='固定出口保持不变。使用自定义模板前，请先明确选择其他场景。';
   return;
  }
  s.templateId=id;s.templateHash=hash??'';
  s.dnsMode=id&&client.dns.includes('inherit')?'inherit':'default';
  render();changed();
 }
 function useScene(scene){
  const s=getDraft();s.scene=scene;s.business={};
  if(scene==='fixed'&&s.routingMode!=='per-back')chooseMode('per-back');
  $('groupScopeField').hidden=scene==='fixed'||s.routingMode!=='per-back';
  if(!ordinary)$('chooseFree').disabled=$('choosePairs').disabled=scene==='fixed';
  render();changed();
 }
 menu($('scene'),[['legacy','原有简洁模式'],...Object.entries(state.scenes).filter(([k])=>ordinary?k!=='fixed':!client.experimental||['fixed','minimal'].includes(k))],'legacy');
 $('recommended').onclick=()=>useScene(recommended);
 $('scene').onchange=()=>useScene($('scene').value);
 $('fixedBack').onchange=()=>{getDraft().fixedBack=$('fixedBack').value;changed();};
 $('dnsMode').onchange=()=>{getDraft().dnsMode=$('dnsMode').value;render();changed();};
 $('resolvers').oninput=()=>{getDraft().resolvers=$('resolvers').value.split(/[\s,，]+/).filter(Boolean);changed();};
 $('restoreBusiness').onclick=()=>{getDraft().business={};renderBusiness();changed();};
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
  if(s.scene==='fixed')return result('固定出口依赖后置身份，请在订阅内调整，不能复制为普通规则。');
  for(const item of state.catalog){
   const via=s.business[item.id]??state.defaults[s.scene]?.[item.id]??(item.id==='final'?'proxy':'off');
   if(via==='off')continue;
   if(via.startsWith('exit:'))return result('指定出口依赖当前名单，请先改为代理或直连。');
   const label='分流 · '+item.label;
   groups.push({name:label,type:'select',proxies:[via==='proxy'?'__PROXY_NODES__':via]});
   for(const r of item.rules)rules.push(r+','+label+(r.startsWith('IP-CIDR')?',no-resolve':''));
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
  const response=await call({action,destination:state.target,id:original?.id??id,hash:original?.hash??hash,name,allowExternal:action==='cache',...input});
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
    const input=key==='fetch'?{url:preset?presetBase+preset+'__v3.yaml':$('templateSource').value,
     ...preset?{name:'V3 · '+preset}:{}}:key==='save'?{raw:$('templateText').value}:{};
    await perform(action,input);
   }catch{result('模板处理失败。请检查来源、大小、规则及策略组。含凭据或 URL 的分流不提供明文编辑。原有快照保留。');}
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
   '二维码包含完整订阅令牌，仅在本机生成。供客户端添加订阅使用。';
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
  preview(p){latest=p;render();},
  describe(p){return [p.template?p.template.name+' · '+p.template.hash.slice(0,8):state.scenes[p.scene]??'简洁模式',
   'DNS · '+dnsNames[p.dnsMode], '跳过 '+p.skipped.reduce((sum,x)=>sum+x.count,0)+' 个不兼容节点'].join('　');}};
}
