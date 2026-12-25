import {reportLabel} from './report-labels.mjs';
import {msg,locale} from './i18n.mjs';
const dnsNames={default:msg('export_tools.clientDefault'),'fake-ip':'Fake-IP','redir-host':'Redir-Host',inherit:msg('export_tools.inheritTemplate'),custom:msg('export_tools.customIp')};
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
  add(msg('export_tools.builtInOfflineTemplates'),Object.entries(state.presets).map(([k,[name]])=>[k,reportLabel(name)]));
  add(msg('export_tools.compatibilityOptions'),Object.entries({legacy:msg('export_tools.originalSimpleMode'),minimal:msg('export_tools.fallbackOnly'),daily:msg('export_tools.everydayRouting'),full:msg('export_tools.fullFeatures'),global:msg('export_tools.globalProxyExceptLan'),fixed:msg('export_tools.originalFixedExit')})
   .filter(([k])=>k===state.settings.scene||k==='legacy'||k==='minimal'||k!=='fixed'&&ordinary));
  const convert=['surge','sing-box','stash','shadowrocket','loon-conf','qx-conf'].includes(client.validator);
  for(const [label,items]of [[msg('export_tools.myTemplates'),list.filter(t=>t.format==='converted'||!convert&&t.format==='clash')],
    [msg('export_tools.convertibleTemplatesClash'),list.filter(t=>convert&&t.format==='clash')]]){
   if(!items.length)continue;
   const group=E('optgroup');group.label=label;
   for(const t of items)group.append(new Option(t.name+' · '+t.format,t.id));
   pick.append(group);
   add(label,items.map(t=>['saved:'+t.id,t.name+' · '+(t.destination?msg('export_tools.convertedCopy'):t.remote?msg('export_tools.onlineSnapshot'):msg('export_tools.personal'))]));
  }
  $('conversionHelp').textContent=convert&&list.length&&list.every(t=>t.format==='clash')?
   msg('export_tools.onlyClashTemplatesAreAvailableUseA'):
   msg('export_tools.originalTemplatesAreEncryptedOnlineSourcesAre');
 }
 function showVersions(){
  const t=current(),s=getDraft();
  $('editTemplate').hidden=$('versionPanel').hidden=!t;
  $('copyScene').hidden=!!t;
  if(!t)return;
  const items=t.versions.map(v=>[v.hash,new Date(v.updatedAt).toLocaleString(locale)+' · '+v.hash.slice(0,8)+' · '+v.groups+msg('export_tools.groups')+v.rules+msg('workspace.paths808')]);
  if(s.templateHash&&!items.some(([id])=>id===s.templateHash))items.push([s.templateHash,msg('export_tools.boundVersionMissingSelectAnother')]);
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
  const items=[['off',msg('export_tools.noOverrideContinueMatching')],['proxy',msg('export_tools.alwaysUseDefaultProxy')],...allowDirect?[['DIRECT',msg('export_tools.alwaysDirect')]]:[],['REJECT',msg('export_tools.reject')],
   ...client.single?[]:(latest?.policies??[]).filter(g=>!locked||g.backKey===s.fixedBack).map(g=>['exit:'+g.backKey,msg('export_tools.designatedExit')+g.name])];
  box.replaceChildren();
  const list=s.scene==='custom'?[{id:'custom',label:msg('export_tools.customRules'),rules:s.customRules??[]},...state.catalog]:state.catalog;
  for(const [index,item] of list.entries()){
   const line=E('div'),select=E('select'),value=s.business[item.id]??state.defaults[s.scene]?.[item.id]??(item.id==='custom'?'proxy':'off');
   const options=items.filter(([key])=>key!=='off'||item.id!=='final');
   if(!options.some(([k])=>k===value))options.push([value,msg('export_tools.previousExitUnavailableSelectAnother')]);
   menu(select,options,value);
   select.setAttribute('aria-label',reportLabel(item.label)+msg('export_tools.exit'));
   select.onchange=()=>{s.business[item.id]=select.value;summary();changed();};
   const details=E('details');
   details.append(E('summary',item.id==='final'?msg('export_tools.fallbackRule'):item.rules.length+msg('export_tools.rules')),E('small',item.rules.join(' · ')));
   line.append(E('span',(index+1)+' · '+reportLabel(item.label)),select,details);
   box.append(line);
  }
 }
 function summary(){
  const s=getDraft(),p=latest?.settings;
  const valid=p&&['scene','templateId','templateHash','routingMode','exitMode','fixedBack','business','customRules','format']
   .every(k=>JSON.stringify(s[k])===JSON.stringify(p[k]));
  const fallback=s.business.final??'proxy',master=s.routingMode==='free'?msg('export_tools.exitSelection'):s.routingMode==='fixed-paths'?msg('export_tools.chainExit'):msg('export_tools.nodeSelection');
  const next=fallback==='proxy'?master:fallback.startsWith('exit:')?
   latest?.policies.find(g=>g.backKey===fallback.slice(5))?.name??msg('export_tools.designatedExitPendingReview'):fallback;
  const r=valid&&latest.routing;
  const gate=!ordinary&&client.validator==='shadowrocket';
  const final=r?.final??(s.templateId?msg('export_tools.previewTheFinalTemplateRules'):next);
  const flow=r?.first?' → '+r.first:'';
  const initial=gate?msg('export_tools.twoHopVerificationGroupsInitiallyRejectTraffic'):'';
  $('routeSummary').textContent=initial+msg('export_tools.noMatch')+final+flow+msg('punctuation.stop')+(s.templateId?msg('export_tools.theSelectedVersionDefinesRulesAndPriority'):
   msg('export_tools.servicesWithoutAnOverrideContinueToThe')+(!ordinary?msg('export_tools.connectionsFailIfAllSelectedPathsBecome'):''));
 }
 function render(){
  const s=getDraft(),custom=!!s.templateId,locked=isFixed(s);
  client=getClient();
  $('scenarioPanel').hidden=$('routeSection').hidden=!!client.nodes;
  $('exitField').hidden=ordinary||!!client.single||s.routingMode!=='per-back'&&!locked;
  $('exitMode').value=locked?'fixed':'pool';
  $('fixedField').hidden=ordinary||!locked;
  $('exitNote').textContent=client.single?(ordinary?msg('export_tools.fullJsonSupportsOneSingleHopOutbound'):msg('export_tools.xrayExportsOnePathPerRoundChoose')):
   ordinary?'':locked?msg('export_tools.switchEntriesWithinTheDesignatedExitOnly'):
   s.routingMode==='per-back'?msg('export_tools.whenFollowingThePoolEachExitSelects'):'';
  if(!ordinary){
   $('groupScopeField').hidden=!s.guided||locked||s.routingMode!=='per-back';
   $('chooseFree').disabled=$('choosePairs').disabled=locked;
  }
  const choices=[['',msg('export_tools.selectAMonitoredExit')],...(latest?.members??[]).filter(n=>n.kind==='back'&&n.available&&n.chainMonitored).map(n=>[n.key,n.name])];
  if(s.fixedBack&&!choices.some(([k])=>k===s.fixedBack))choices.push([s.fixedBack,msg('export_tools.previousExitUnavailable')]);
  menu($('fixedBack'),choices,s.fixedBack);
  if(client.nodes)return;
  $('libraryPanel').hidden=!!client.single;
  if(custom&&!library.some(t=>t.id===s.templateId)){
   $('templateId').add(new Option(msg('export_tools.boundTemplateMissing'),s.templateId));
   $('scene').add(new Option(msg('export_tools.boundTemplateMissing'),'saved:'+s.templateId));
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
  $('recommended').textContent=msg('export_tools.useSmartRouting');
  const t=current();
  $('sceneHelp').textContent=custom?(t?(t.remote?msg('export_tools.onlineSnapshot'):t.destination?msg('export_tools.convertedCopy'):msg('export_tools.personalTemplate'))+' · '+t.name+' · '+(s.templateHash||t.hash).slice(0,8)+msg('export_tools.publicationPinsThisVersion'):msg('export_tools.previousTemplateUnavailableChooseAnother')):
   msg('export_tools.builtInOffline')+client.label+' · '+(reportLabel(state.presets[s.scene]?.[1])??({fixed:msg('export_tools.retainTheDesignatedExitWhenSwitchingLegacy'),daily:msg('export_tools.directAccessToLanAndSelectedServices'),full:msg('export_tools.legacyServiceListWithDirectExceptions'),global:msg('export_tools.directLanAccessProxyOtherTraffic'),minimal:msg('export_tools.fallbackOnly'),legacy:msg('export_tools.keepOriginalSimpleMode')})[s.scene]);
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
  if(!confirm(msg('export_tools.discardUnsavedTemplateChanges')))return false;
  editing=false;return true;
 };
 window.addEventListener('beforeunload',event=>{if(unsaved()){event.preventDefault();event.returnValue='';}});
 function copy(raw){
  if(!checkEdit())return;
  $('templateText').value=raw;editing=true;
  $('templateName').value='';$('templateText').focus();
  result(msg('export_tools.routesAndPolicyGroupsCopiedNameThe'));
 }
 $('copyScene').onclick=()=>{
  const s=getDraft(),rules=[],groups=[];
  if(s.scene==='custom'&&s.customRules?.length){
   const via=s.business.custom??'proxy';
   if(via.startsWith('exit:'))return result(msg('export_tools.thisExitDependsOnCurrentMembersChoose1645'));
   if(via!=='off')for(const rule of s.customRules)rules.push(rule+','+(via==='proxy'?msg('export_tools.defaultProxy'):via)+(rule.startsWith('IP-CIDR')?',no-resolve':''));
  }
  groups.push({name:msg('export_tools.defaultProxy'),type:'select',proxies:['__PROXY_NODES__']});
  for(const item of state.catalog){
   const via=s.business[item.id]??state.defaults[s.scene]?.[item.id]??(item.id==='final'?'proxy':'off');
   if(via==='off')continue;
   if(via.startsWith('exit:'))return result(msg('export_tools.thisExitDependsOnCurrentMembersChoose'));
   const label=msg('export_tools.routing')+reportLabel(item.label);
   if(via==='proxy')groups.push({name:label,type:'select',proxies:[msg('export_tools.defaultProxy')]});
   for(const r of item.rules)rules.push(r+','+(via==='proxy'?label:via)+(r.startsWith('IP-CIDR')?',no-resolve':''));
  }
  copy(JSON.stringify({'proxy-groups':groups,rules},null,2));
 };
 async function perform(action,input={}){
  const t=current(),id=t?.id,hash=$('templateRevision').value;
  const name=$('templateName').value.trim();
  if(action==='rollback'&&!confirm(msg('export_tools.onlyTheCurrentLibraryVersionWillChange')))return;
  if(action==='cache'&&!confirm(msg('export_tools.downloadAndVerifyExternalRulesFromThe')))return;
  if(action==='import'&&!input.name&&!name)return result(msg('export_tools.enterATemplateName'));
  const original=action==='refresh'&&library.find(v=>'converted-'+v.id===id);
  result(msg('export_tools.processingTemplate'));
  const response=await call({action,destination:state.target,outputFormat:getDraft().format,id:original?.id??id,hash:original?.hash??hash,name,allowExternal:action==='cache',...input});
  if(action==='edit')return copy(response.raw);
  if(action==='diff')return result(msg('export_tools.changesFromCurrentVersion')+(response.fields.join(msg('punctuation.list'))||msg('workspace.none')));
  if(input.raw&&!input.name){editing=false;$('templateText').value='';}
  const next=await loadState();renderLibrary(next.templates);
  selectTemplate(response.id,response.hash);
  result([msg('workspace.saved')+response.name,...response.issues,...response.changes,
   msg('export_tools.changedFields')+(response.fields?.join(msg('punctuation.list'))||msg('workspace.none'))].join('\n'));
 }
 for(const [key,action]of Object.entries({convert:'convert',edit:'edit',refresh:'refresh',rollback:'rollback',cache:'cache',diff:'diff',
    fetch:'import',save:'import'})){
  const button=$(key+'Template');
  button.onclick=async()=>{
   button.disabled=true;
   try{
    const preset=$('onlinePreset').value;
    const input=key==='fetch'?{url:preset==='mini'?'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Mini_NoAuto.ini':preset?presetBase+preset+'__v3.yaml':$('templateSource').value,
     ...preset?{name:preset==='mini'?msg('export_tools.acl4ssrMiniWithoutSpeedTests'):msg('export_tools.miaomiaowuV3')+preset}:{}}:key==='save'?{raw:$('templateText').value}:{};
    await perform(action,input);
    }catch(e){result(e.code?.startsWith('EXPORT_RULESET_')?e.message:msg('export_tools.templateProcessingFailedCheckTheSourceSize'));}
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
   msg('export_tools.noCrossDeviceAddressConfiguredAPhone'):
   '';
  for(const [id,kind] of [['qrTail','tailscale'],['qrPublic','funnel']]){
   const url=link(kind),button=$(id);button.hidden=!p.ready||!url;
   button.onclick=()=>{
    if(!p.ready||!url)return;
    if(!globalThis.qrcode){$('publicationError').textContent=msg('export_tools.localQrLibraryMissingCheckYourNpm');return;}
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
  describe(p){return [p.template?p.template.name+' · '+p.template.hash.slice(0,8):reportLabel(state.scenes[p.scene])??msg('export_tools.simpleMode'),
   'DNS · '+dnsNames[p.dnsMode], msg('export_tools.skipped')+p.skipped.reduce((sum,x)=>sum+x.count,0)+(ordinary?msg('export_tools.incompatibleNodes'):msg('export_tools.incompatiblePairs'))].join('　');}};
}
