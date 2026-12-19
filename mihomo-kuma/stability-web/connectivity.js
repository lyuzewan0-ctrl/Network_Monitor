import {initializeAppearance} from './presentation.mjs';
initializeAppearance();
const $=id=>document.getElementById(id);
const labels={up:'正常',down:'不可达',pending:'等待重试',unknown:'检测不可用',waiting:'等待首次检测',direct:'直连',proxy:'系统代理'};
let paused=false,busy=false,controller;
const date=v=>v?new Date(v).toLocaleString('zh-CN',{hour12:false}):'—';
function rows(root,values){root.replaceChildren(...values.map(cells=>{const row=document.createElement('tr');for(const value of cells){const cell=document.createElement('td');cell.textContent=value??'—';row.append(cell);}return row;}));}
async function refresh(){
  if(busy)return;busy=true;controller=new AbortController();const timer=setTimeout(()=>controller.abort(),10000);
  try{
    const id=$('target').value,res=await fetch('/api/connectivity'+(id?'?id='+encodeURIComponent(id):''),{signal:controller.signal});
    if(!res.ok)throw Error('读取失败');const report=await res.json();
    $('error').textContent='';$('updated').textContent='记录更新 '+date(report.at);
    $('summary').textContent=!report.available?'监控尚未启动':report.stale?'监控记录已过期，请检查服务':report.targets.length?'共 '+report.targets.length+' 个目标，'+report.targets.filter(t=>!t.stale&&t.status==='up').length+' 个正常':'暂无检测目标';
    const selected=$('target').value;$('target').replaceChildren(...report.targets.map(t=>new Option(t.name,String(t.id))));if(selected)$('target').value=selected;
    rows($('targets'),report.targets.map(t=>[t.name,t.stale?'记录过期':labels[t.status]??t.status,labels[t.route]??'—',t.ping==null?'—':t.ping+' ms',date(t.checkedAt),t.code]));
    rows($('history'),report.history.map(t=>[date(t.at),labels[t.status]??t.status,labels[t.route]??'—',t.ping==null?'—':t.ping+' ms',t.code]));
    if(!id&&$('target').value)queueMicrotask(refresh);
  }catch{$('error').textContent='无法读取最新状态，请检查本机服务。';}finally{clearTimeout(timer);busy=false;}
}
$('show-codes').onchange=()=>document.body.classList.toggle('show-codes',$('show-codes').checked);
$('show-codes').onchange();
$('refresh').onclick=()=>void refresh();$('target').onchange=()=>void refresh();$('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?'继续刷新':'暂停刷新';if(!paused)void refresh();};
setInterval(()=>{if(!paused&&!document.hidden)void refresh();},5000);
document.addEventListener('visibilitychange',()=>{if(document.hidden)controller?.abort();else if(!paused)void refresh();});
void refresh();
