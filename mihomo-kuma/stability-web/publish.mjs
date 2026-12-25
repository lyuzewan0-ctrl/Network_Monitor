import {profileTitle,reportLabel} from './report-labels.mjs';
import {msg,locale} from './i18n.mjs';
import {initializeAppearance} from './presentation.mjs';
initializeAppearance();
const $=id=>document.getElementById(id);
function el(tag,text,cls){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 if(cls)node.className=cls;
 return node;
}
const stamp=at=>at?new Date(at).toLocaleString(locale,{hour12:false}):msg('publish.unpublished');
const kind=p=>p.ordinary?msg('export.singleHopProxy'):msg('export.chainProxy');
const summary=p=>kind(p)+' · '+p.count+(p.ordinary?msg('export.nodes'):msg('export.exits'));
const page=(p,view='edit')=>'/chain-export?target='+p.target+'&kind='+(p.ordinary?'ordinary':'chain')+
 (p.id?'&profile='+p.id:'')+'&'+view+'=1';
const params=new URLSearchParams(location.search);
const editing=params.has('profile')||params.has('edit')||params.has('result')||location.hash==='#probeSettings';
let target=params.get('target')??'mihomo',ordinary=params.get('kind')!=='chain'&&
 (params.has('kind')||!params.has('target')||params.has('new'));
let clients,items,editor,loading,busy=false;
function fail(error){
 $('error').textContent=error instanceof TypeError?msg('request.unreachable'):error.message;
 $('error').scrollIntoView({block:'nearest'});
}
async function request(p,route,body){
 const url='/api/subscriptions/'+(p?.ordinary?'ordinary/':'')+(p?.target==='concord'?'concord/':'')+
  (p?.id?'profiles/'+p.id+'/':'')+route+(p&&!['mihomo','concord'].includes(p.target)?'?target='+p.target:'');
 const response=await fetch(url,body?{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},
  body:JSON.stringify({...body,target:p.target})}:{});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(({EXPORT_PROFILE_DUPLICATE:msg('publish.nameAlreadyUsedChooseAnother'),
  EXPORT_PROFILE_INVALID:msg('publish.enterASubscriptionNameOf160'),EXPORT_PROFILE_MISSING:msg('publish.subscriptionMissingRefreshThePage'),
  EXPORT_PREVIEW_CHANGED:msg('publish.subscriptionChangedRefreshBeforeContinuing')})[data.error]??msg('publish.actionFailedCheckTheSubscriptionServiceRefresh'));
 return data;
}
// Local vector marks. Never contact an icon service from a subscription page.
const marks={
 mihomo:['#2873cf','M4 18 5 5 10 9H14L19 5 20 18Q12 23 4 18ZM8 14h1m6 0h1'],
 concord:['#7353d8','M18 5H8L4 11h10L7 19M9 5l7 14 4-8h-5'],
 shadowrocket:['#147dc3','M6 14Q13 3 20 4 20 12 10 18ZM6 14H3l4-5h3m0 9v3l5-4v-3M4 20l2-2m9-9h.1'],
 stash:['#1d273d','M18 6H9L4 12h16l-5 6H6'],
 surge:['#007da8','M4 16 10 6h10L10 18H4m9 0h7'],
 loon:['#19837a','M6 5v10q0 4 4 4h9M10 9l4-4 5 5-5 5Z'],
 quantumultx:['#435366','M12 5a7 7 0 1 0 0 14 7 7 0 1 0 0-14Zm1 8 7 7'],
 singbox:['#36405f','M4 8l8-4 8 4v9l-8 4-8-4ZM4 8l8 4 8-4m-8 4v9'],
 openclash:['#22769c','M4 13h16v6H4ZM6 13 4 6m14 7 2-7M8 16h1m3 0h1'],
 clashmi:['#df6130','M4 18V6l8 8 8-8v12M12 18v1'],
 cmfa:['#23866c','M4 17a8 8 0 1 1 16 0ZM8 10 5 5m11 5 3-5M9 14h.1m6 0h.1'],
 v2rayn:['#4266b6','M3 6l5 12 5-12m1 12v-7l6 7v-7'],
 v2rayng:['#297b99','M3 6l5 12 5-12m7 5h-6v7h6v-3h-2'],
 generic:['#69758b','M10 8l2-2a4 4 0 0 1 6 6l-3 3M14 16l-2 2a4 4 0 0 1-6-6l3-3m0 6 6-6']
};
function icon(id){
 const [color,d]=marks[id]??marks.generic;
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
 const path=document.createElementNS(svg.namespaceURI,'path');
 path.setAttribute('d',d);svg.append(path);
 svg.style.backgroundColor=color;
 return svg;
}
function choose(id,normal){
 if(id===target&&normal===ordinary)return;
 if(loading)return editor?.leave(page({target:id||'mihomo',ordinary:normal},'new'));
 target=id;ordinary=normal;renderClients();
}
function renderClients(){
 $('ordinaryTab').setAttribute('aria-pressed',ordinary);
 $('chainTab').setAttribute('aria-pressed',!ordinary);
 $('clients').replaceChildren();
 for(const id of new Set([...Object.keys(marks),...Object.keys(clients)])){
  const c=clients[id];
  if(!c||!ordinary&&!c.chain)continue;
  const b=el('button');
  b.dataset.client=id;b.setAttribute('aria-pressed',id===target);
  b.append(icon(id),el('span',c.name));
  b.onclick=()=>choose(id,ordinary);
  $('clients').append(b);
 }
 $('generate').disabled=!target;
 $('advanced').hidden=!target;
}
async function loadEditor(){
 if(!loading){
  history.replaceState(null,'',page({target,ordinary,id:params.get('profile')},editing?'edit':'new')+
   (params.has('result')?'&result=1':'')+(params.has('success')?'&success=1':'')+(params.has('reset')?'&reset=1':'')+location.hash);
  loading=import('./export.js').then(async module=>{
   await module.start();editor=module;return module;
  });
 }
 return loading;
}
async function copy(p){
 const pub=await request(p,'publication-state');
 const mobile=clients[p.target].mobile;
 const link=mobile?pub.links.tailscale||pub.links.funnel:pub.links.local;
 if(!pub.ready||!link||mobile&&!link.startsWith('https://'))throw Error(msg('publish.phonesNeedCrossDeviceHttpsDownloadThe'));
 try{await navigator.clipboard.writeText(link);}
 catch{throw Error(msg('publish.copyFailedAllowClipboardAccessAndRetry'));}
 $('manageStatus').textContent=mobile&&!pub.links.tailscale?msg('publish.publicUrlCopiedKeepItPrivate'):msg('publish.subscriptionUrlCopied');
}
async function manage(p,action){
 const body={action};
 if(action==='delete'){
  if(!confirm(msg('publish.delete')+p.name+msg('publish.andItsVersionsAndScheduleAllRelated')))return;
 }else{
  body.name=prompt(action==='copy'?msg('publish.nameTheCopyItHasASeparate'):msg('publish.subscriptionName'),
   action==='copy'?p.name.slice(0,55)+msg('publish.copy'):p.name);
  if(body.name===null)return;
 }
 const result=await request(p,'export-profiles',body);
 if(action==='copy')return location.assign(page({...p,id:result.id}));
 if(editor&&p.id===params.get('profile'))return location.replace(action==='delete'?'/chain-export':page(p));
 await refresh();
}
async function records(p,config){
 const state=await request(p,'export-state');
 const body=$('recordBody'),s=state.lastSettings??state.settings,a=state.automation;
 $('recordTitle').textContent=profileTitle(p)+' · '+(config?msg('publish.configuration'):msg('publish.updateHistory'));
 body.replaceChildren();
 const rows=config?[
  [msg('export.client'),clients[p.target].name],[msg('export.proxyType'),kind(p)],[msg('export.format'),s.format],
  [msg('publish.template'),s.templateId?state.templates.find(t=>t.id===s.templateId)?.name:reportLabel(state.scenes[s.scene])??msg('publish.nodesOnly')],
  [msg('export.policy'),s.policy?.type],[msg('publish.rankingWindow'),s.window],['DNS',s.dnsMode],
  [msg('export.published'),stamp(state.lastAt)]]:[
   [msg('publish.lastCheck'),stamp(a.lastAt)],[msg('presentation.status'),({confirming:msg('publish.reviewPending'),published:msg('export.published'),unchanged:msg('export.configurationUnchanged'),failed:msg('publish.updateFailedServingTheLastSuccessfulVersion'),'rolled-back':msg('export.rolledBack')})[a.result]??msg('export.noRunsYet')],
   [msg('workspace.currentVersion'),stamp(state.lastAt)],[msg('publish.previousVersion'),state.previousAt?stamp(state.previousAt):msg('workspace.none')],
   [msg('publish.nextCheck'),a.enabled?stamp(a.nextAt):msg('publish.automaticUpdatesOff')]];
 for(const [key,value] of rows)body.append(el('p',key+'　'+(value??'—')));
 if(state.lastAt)body.append(link(msg('publish.subscriptionDetailsAndDownloads'),page(p,'result')));
 $('records').showModal();
}
function link(text,url){const a=el('a',text);a.href=url;return a;}
function command(text,fn){
 const button=el('button',text);
 button.onclick=async()=>{
  if(busy)return;
  button.closest('details')?.removeAttribute('open');
  busy=true;button.disabled=true;$('manageStatus').textContent='';
  try{await fn();}
  catch(e){$('manageStatus').textContent=e instanceof TypeError?msg('request.unreachable'):e.message;}
  finally{busy=false;button.disabled=false;}
 };
 return button;
}
function row(p){
 const line=el('article',undefined,'subscription');
 const identity=el('div'),client=clients[p.target].name;
 const subtitle=p.name.startsWith(client+' · '+kind(p))?
  (p.publishedAt?summary(p).split(' · ').at(-1):msg('publish.unpublished')):client+' · '+(p.publishedAt?summary(p):kind(p));
 identity.append(el('strong',profileTitle(p)),el('small',subtitle));
 const state=el('div'),failed=p.result==='failed';
 state.append(el('span',failed?msg('publish.updateFailedPreviousVersionRetained'):p.running?msg('publish.updating'):!p.publishedAt?msg('publish.draft'):p.enabled?msg('export.automaticUpdates'):msg('export.manualUpdates'),failed?'failure':''),
  el('small',stamp(p.publishedAt)));
 const actions=el('div',undefined,'row-actions');
 if(p.publishedAt)actions.append(command(msg('publish.copyUrl'),()=>copy(p)));
 actions.append(link(msg('workspace.settings'),page(p)));
 const menu=el('details'),panel=el('div',undefined,'actions-panel');
 menu.append(el('summary',msg('workspace.more')),panel);
 if(p.publishedAt)panel.append(link(msg('export.subscriptionDetails'),page(p,'result')));
 if(p.id)panel.append(command(msg('publish.rename'),()=>manage(p,'rename')));
 panel.append(command(msg('publish.duplicateSubscription'),()=>manage(p,'copy')),command(msg('publish.viewConfiguration'),()=>records(p,true)),command(msg('publish.updateHistory'),()=>records(p,false)));
 if(p.previousAt)panel.append(link(msg('publish.rollBack'),page(p)+'#rollbackPanel'));
 if(p.publishedAt)panel.append(link(msg('publish.resetLink'),page(p,'result')+'&reset=1'));
 if(p.id)panel.append(command(msg('publish.deleteSubscription'),()=>manage(p,'delete')));
 actions.append(menu);
 line.append(icon(p.target),identity,state,actions);
 return line;
}
document.addEventListener('click',e=>{
 for(const menu of document.querySelectorAll('.row-actions details[open]'))if(!menu.contains(e.target))menu.open=false;
});
async function refresh(){
 const data=await request(null,'export-index');
 clients=data.clients;items=data.items;
 for (const c of Object.values(clients)) c.name=reportLabel(c.name);
 $('management').hidden=!items.length&&!data.unavailable;
 $('manageStatus').textContent=data.unavailable?msg('publish.someSubscriptionsAreUnreadableCheckEncryptedFiles'):'';
 $('subscriptions').replaceChildren(...items.map(row));
}
async function init(){
 await refresh();
 if(!Object.hasOwn(clients,target)||!ordinary&&!clients[target].chain||
  ['target','kind','profile'].some(k=>params.getAll(k).length>1)||params.has('kind')&&!['chain','ordinary'].includes(params.get('kind')))
  throw Error(msg('publish.chooseAnAvailableClientAndProxyType'));
 $('advanced').ontoggle=()=>{if($('advanced').open)loadEditor().catch(fail);};
 $('generate').onclick=async()=>{
  if(busy)return;
  busy=true;
  try{await (await loadEditor()).publish();}
  catch(e){fail(e);}finally{busy=false;}
 };
 if(!editing){
  $('paths').hidden=false;
  $('ordinaryTab').onclick=()=>choose(target,true);
  $('chainTab').onclick=()=>choose(clients[target]?.chain?target:'',false);
  renderClients();
  return;
 }
 $('chooser').hidden=true;
 $('backHome').hidden=false;
 const selected=items.find(p=>p.id===(params.get('profile')??'')&&p.target===target&&p.ordinary===ordinary);
 if(params.has('profile')&&!selected)throw Error(msg('publish.subscriptionMissingCreateOneOrSelectOne'));
 if(params.has('result')){
  if(!selected?.publishedAt)throw Error(msg('publish.noPublishedVersionPublishFromSettings'));
  $('backHome').hidden=true;
  return (await loadEditor()).showResult(selected);
 }
 $('pageTitle').textContent=msg('publish.subscriptionSettings');
 $('generate').textContent=selected?.publishedAt?msg('publish.updateSubscription'):msg('workspace.publishSubscription');
 $('paths').hidden=$('editing').hidden=false;
 await loadEditor();
 $('advanced').open=true;
 if(location.hash==='#rollbackPanel'){
  $('updates').open=$('rollbackPanel').open=true;$('rollbackPanel').scrollIntoView();
 }else if(location.hash==='#probeSettings'){
  $('more').open=$('probeSettings').querySelector('details').open=true;$('probeSettings').scrollIntoView();
 }
}
window.addEventListener('subscriptions-changed',()=>refresh().catch(fail));
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
init().catch(fail);
