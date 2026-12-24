import {initializeAppearance} from './presentation.mjs';
initializeAppearance();
const $=id=>document.getElementById(id);
function el(tag,text,cls){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 if(cls)node.className=cls;
 return node;
}
const stamp=at=>at?new Date(at).toLocaleString('zh-CN',{hour12:false}):'尚未发布';
const kind=p=>p.ordinary?'普通代理':'链式代理';
const summary=p=>kind(p)+' · '+p.count+(p.ordinary?' 个节点':' 个出口');
const page=(p,view='edit')=>'/chain-export?target='+p.target+'&kind='+(p.ordinary?'ordinary':'chain')+
 (p.id?'&profile='+p.id:'')+'&'+view+'=1';
const params=new URLSearchParams(location.search);
const editing=params.has('profile')||params.has('edit')||params.has('result')||location.hash==='#probeSettings';
let target=params.get('target')??'mihomo',ordinary=params.get('kind')!=='chain'&&
 (params.has('kind')||!params.has('target')||params.has('new'));
let clients,items,editor,loading,busy=false;
function fail(error){
 $('error').textContent=error.message;
 $('error').scrollIntoView({block:'nearest'});
}
async function request(p,route,body){
 const url='/api/subscriptions/'+(p?.ordinary?'ordinary/':'')+(p?.target==='concord'?'concord/':'')+
  (p?.id?'profiles/'+p.id+'/':'')+route+(p&&!['mihomo','concord'].includes(p.target)?'?target='+p.target:'');
 const response=await fetch(url,body?{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},
  body:JSON.stringify({...body,target:p.target})}:{});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(({EXPORT_PROFILE_DUPLICATE:'名称已使用，请换一个订阅名称。',
  EXPORT_PROFILE_INVALID:'请填写 1 到 60 个字符的订阅名称。',EXPORT_PROFILE_MISSING:'找不到订阅，请刷新页面。',
  EXPORT_PREVIEW_CHANGED:'订阅已变更，请刷新后再操作。'})[data.error]??'操作失败，请检查订阅服务并刷新重试。');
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
 if(!pub.ready||!link||mobile&&!link.startsWith('https://'))throw Error('手机需要跨设备 HTTPS 地址。可在订阅详情下载配置或设置私网。');
 try{await navigator.clipboard.writeText(link);}
 catch{throw Error('复制失败，请允许浏览器访问剪贴板后重试。');}
 $('manageStatus').textContent=mobile&&!pub.links.tailscale?'已复制公网订阅链接，请妥善保管。':'已复制订阅链接。';
}
async function manage(p,action){
 const body={action};
 if(action==='delete'){
  if(!confirm('删除「'+p.name+'」及其版本和更新计划？所有相关链接将失效，无法撤销。'))return;
 }else{
  body.name=prompt(action==='copy'?'为副本命名。副本使用独立链接，发布前不会自动更新。':'订阅名称',
   action==='copy'?p.name.slice(0,55)+' 副本':p.name);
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
 $('recordTitle').textContent=p.name+' · '+(config?'配置':'更新记录');
 body.replaceChildren();
 const rows=config?[
  ['客户端',clients[p.target].name],['代理类型',kind(p)],['格式',s.format],
  ['模板',s.templateId?state.templates.find(t=>t.id===s.templateId)?.name:state.scenes[s.scene]??'仅节点'],
  ['策略',s.policy?.type],['排名窗口',s.window],['DNS',s.dnsMode],
  ['已发布',stamp(state.lastAt)]]:[
   ['最近检查',stamp(a.lastAt)],['状态',({confirming:'等待复核',published:'已发布',unchanged:'配置未变',failed:'更新失败，继续使用上次成功版本','rolled-back':'已回滚'})[a.result]??'尚未执行'],
   ['当前版本',stamp(state.lastAt)],['上一版本',state.previousAt?stamp(state.previousAt):'无'],
   ['下次检查',a.enabled?stamp(a.nextAt):'自动更新已关闭']];
 for(const [key,value] of rows)body.append(el('p',key+'　'+(value??'—')));
 if(state.lastAt)body.append(link('订阅详情与下载',page(p,'result')));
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
  catch(e){$('manageStatus').textContent=e.message;}
  finally{busy=false;button.disabled=false;}
 };
 return button;
}
function row(p){
 const line=el('article',undefined,'subscription');
 const identity=el('div'),client=clients[p.target].name;
 const subtitle=p.name.startsWith(client+' · '+kind(p))?
  (p.publishedAt?summary(p).split(' · ').at(-1):'尚未发布'):client+' · '+(p.publishedAt?summary(p):kind(p));
 identity.append(el('strong',p.name),el('small',subtitle));
 const state=el('div'),failed=p.result==='failed';
 state.append(el('span',failed?'更新失败，沿用上次版本':p.running?'更新中':!p.publishedAt?'草稿':p.enabled?'自动更新':'手动更新',failed?'failure':''),
  el('small',stamp(p.publishedAt)));
 const actions=el('div',undefined,'row-actions');
 if(p.publishedAt)actions.append(command('复制链接',()=>copy(p)));
 actions.append(link('设置',page(p)));
 const menu=el('details'),panel=el('div',undefined,'actions-panel');
 menu.append(el('summary','更多'),panel);
 if(p.publishedAt)panel.append(link('订阅详情',page(p,'result')));
 if(p.id)panel.append(command('重命名',()=>manage(p,'rename')));
 panel.append(command('复制为新订阅',()=>manage(p,'copy')),command('查看配置',()=>records(p,true)),command('更新记录',()=>records(p,false)));
 if(p.previousAt)panel.append(link('回滚版本',page(p)+'#rollbackPanel'));
 if(p.publishedAt)panel.append(link('重置链接',page(p,'result')+'&reset=1'));
 if(p.id)panel.append(command('删除订阅',()=>manage(p,'delete')));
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
 $('management').hidden=!items.length&&!data.unavailable;
 $('manageStatus').textContent=data.unavailable?'部分订阅无法读取，请检查加密文件与服务账户。':'';
 $('subscriptions').replaceChildren(...items.map(row));
}
async function init(){
 await refresh();
 if(!Object.hasOwn(clients,target)||!ordinary&&!clients[target].chain||
  ['target','kind','profile'].some(k=>params.getAll(k).length>1)||params.has('kind')&&!['chain','ordinary'].includes(params.get('kind')))
  throw Error('请选择可用的客户端与代理类型。');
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
 if(params.has('profile')&&!selected)throw Error('找不到订阅，请返回新建或从我的订阅中选择。');
 if(params.has('result')){
  if(!selected?.publishedAt)throw Error('暂无已发布版本，请从设置中发布。');
  $('backHome').hidden=true;
  return (await loadEditor()).showResult(selected);
 }
 $('pageTitle').textContent='订阅设置';
 $('generate').textContent=selected?.publishedAt?'更新订阅':'发布订阅';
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
