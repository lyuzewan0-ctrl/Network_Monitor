import {msg,locale} from './i18n.mjs';
import {initializeAppearance} from './presentation.mjs';
initializeAppearance();
const $=id=>document.getElementById(id);
const labels={up:msg('presentation.healthy'),down:msg('connectivity.unreachable'),pending:msg('workspace.waitingToRetry'),unknown:msg('connectivity.checkUnavailable'),waiting:msg('connectivity.awaitingFirstCheck'),direct:msg('connectivity.direct'),proxy:msg('connectivity.systemProxy')};
let paused=false,busy=false,controller;
const date=v=>v?new Date(v).toLocaleString(locale,{hour12:false}):'—';
function rows(root,values){root.replaceChildren(...values.map(cells=>{const row=document.createElement('tr');for(const value of cells){const cell=document.createElement('td');if(value instanceof Node)cell.append(value);else cell.textContent=value??'—';row.append(cell);}return row;}));}
let pending=false;
function historyButton(t){
 const button=document.createElement('button');
 button.className='name-button';button.textContent=t.name;
 button.onclick=()=>{
   $('network-detail').hidden=false;
   $('target').value=String(t.id);
   $('target').focus();showHistory();
 };
 return button;
}
function showHistory(){
 $('history').replaceChildren();
 if(busy)pending=true;else void refresh();
}
function closeHistory(){
 $('network-detail').hidden=true;
 $('refresh').focus();
}
$('close-history').onclick=closeHistory;
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('network-detail').hidden)closeHistory();});
async function refresh(){
  if(busy)return;busy=true;controller=new AbortController();const timer=setTimeout(()=>controller.abort(),10000);
  try{
    const id=$('target').value,res=await fetch('/api/connectivity'+(id?'?id='+encodeURIComponent(id):''),{signal:controller.signal});
    if(!res.ok)throw Error(msg('connectivity.couldNotLoad'));const report=await res.json();
    $('error').textContent='';$('updated').textContent=msg('connectivity.updated')+date(report.at);
    $('summary').textContent=!report.available?msg('connectivity.monitoringHasYetToStart'):report.stale?msg('connectivity.recordsAreStaleCheckTheService'):report.targets.length?msg('workspace.total')+report.targets.length+msg('connectivity.targets')+report.targets.filter(t=>!t.stale&&t.status==='up').length+msg('connectivity.healthy'):msg('connectivity.noTargetsYet');
    const selected=$('target').value;$('target').replaceChildren(...report.targets.map(t=>new Option(t.name,String(t.id))));if(selected)$('target').value=selected;
    rows($('targets'),report.targets.map(t=>[historyButton(t),t.stale?msg('connectivity.staleRecords'):labels[t.status]??t.status,labels[t.route]??'—',t.ping==null?'—':t.ping+' ms',date(t.checkedAt),t.code]));
    if(id&&id===$('target').value)rows($('history'),report.history.map(t=>[date(t.at),labels[t.status]??t.status,labels[t.route]??'—',t.ping==null?'—':t.ping+' ms',t.code]));
    if($('target').value&&id!==$('target').value)pending=true;
  }catch{$('error').textContent=msg('connectivity.couldNotLoadCurrentStatusCheckThe');}finally{clearTimeout(timer);busy=false;if(pending){pending=false;queueMicrotask(refresh);}}
}
$('show-codes').onchange=()=>document.body.classList.toggle('show-codes',$('show-codes').checked);
$('show-codes').onchange();
$('refresh').onclick=()=>void refresh();$('target').onchange=showHistory;$('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?msg('workspace.resumeUpdates'):msg('workspace.pauseUpdates');if(!paused)void refresh();};
setInterval(()=>{if(!paused&&!document.hidden)void refresh();},5000);
document.addEventListener('visibilitychange',()=>{if(document.hidden)controller?.abort();else if(!paused)void refresh();});
void refresh();
