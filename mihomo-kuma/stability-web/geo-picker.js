const geoSelection=new Set();let geoProfile=null,geoRows=[],geoFiltered=[],geoPreview=null,geoBusy=false,geoRequest=0,geoLoaded=false;
const calibrationReasons={no_result:'无出口核验结果，待核验',expired:'结果已过期，待重新核验',config_mismatch:'配置版本不匹配，待重新核验',identity_mismatch:'来源或节点身份不匹配 / 缺少绑定，待重新核验',unverified:'出口路径或结果无效，待重新核验',no_change:'当前地区与核验地区相同，无变化'};
const geoStatusNames={failed_history:'失败 · 保留历史',failed_empty:'失败 · 无历史',never:'从未成功核验',expired:'历史过期',verified:'核验成功'};
async function renderGeoCampaign(){try{
 const response=await fetch('/api/geolocation/campaign');if(!response.ok)return;
 const c=await response.json();$('geo-campaign').hidden=!c;if(!c)return;
 const rate=s=>`${s.success} / ${s.total}（${s.rate===null?'—':(s.rate*100).toFixed(1)+'%'}）`;
 $('geo-campaign-note').textContent=`固定 ${c.overall.total} 个节点；已有自然成功 ${c.reachable.total} 个。目标：总体 ≥80%，自然可连通 ≥90%。每节点最多 ${c.maxAttempts} 次。${c.executionAllowed?'受控执行中':'执行已暂停或结束'}；开始 ${fmt(c.startedAt)}。成功须有保存的目标路径证据；旧历史不自动计为本次成功。`;
 simpleTable('geo-campaign-summary',['范围 / 协议','有路径证据的成功率','自然可连通成功率','本次成功','启动前成功历史 / 仍未更新的旧失败','排队 / 进行中','本次失败分布'],
   [['总体',{...c.overall,reachable:c.reachable}],...Object.entries(c.protocols)].map(([name,s])=>[name,rate(s),rate(s.reachable),s.currentSuccess,`${s.oldHistory} / ${s.legacyFailureCount}`,`${s.queued} / ${s.running}`,Object.entries(s.currentFailures).map(([k,v])=>`${k}: ${v}`).join('；')||'无']));
 }catch{}}
function clearGeoPreview(){geoRequest++;geoPreview=null;$('geo-impact').hidden=true;}
async function refreshGeoAfterWrite(){
  const response=await fetch('/api/rotation');if(!response.ok)throw new Error('ANALYSIS_UNAVAILABLE');
  renderRotation(await response.json());void refresh();
}
function geoRegion(n){const basis=$('geo-region-basis').value;return basis==='lookup'?n.lookup?.region:basis==='override'?n.lookup?.override:n[basis];}
function geoSelectionChanged(){clearGeoPreview();$('geo-message').textContent=geoSelection.size?`已选 ${geoSelection.size} 个节点，请选择校准或统一手动指定地区并预览。`:'未选节点，请先搜索并勾选，或全选筛选结果。';renderGeoPicker(rotationReport);}
function renderGeoPicker(report){
  if(!report)return;
  if(!geoLoaded){geoLoaded=true;$('geo-message').textContent='节点已加载。未选节点，请先搜索并勾选，或全选筛选结果。';}
  void renderGeoCampaign();
  if(geoProfile!==report.profile){geoSelection.clear();clearGeoPreview();geoProfile=report.profile;}
  geoRows=[...report.active.map(n=>({...n,role:'monitor'})),...report.queue.map(n=>({...n,role:'candidate'}))];
  const keys=new Set(geoRows.map(n=>n.key));for(const k of geoSelection)if(!keys.has(k)){geoSelection.delete(k);clearGeoPreview();}
  const regions=[...new Set(geoRows.map(geoRegion).filter(Boolean))].sort(),current=$('geo-region').value;
  $('geo-region').replaceChildren(new Option('全部地区','all'),new Option('无此地区记录','none'),...regions.map(r=>new Option(r,r)));
  $('geo-region').value=['all','none',...regions].includes(current)?current:'all';
  const terms=$('geo-search').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean),role=$('geo-role').value,status=$('geo-filter').value,region=$('geo-region').value;
  geoFiltered=geoRows.filter(n=>{const l=n.lookup??{};return sourceMatches(n)&&terms.every(q=>n.name.toLocaleLowerCase().includes(q))&&(role==='all'||n.role===role)&&
    (status==='all'||status==='never'&&!l.hasHistory||status==='expired'&&l.stale||status==='failed'&&l.error||status==='verified'&&l.verified)&&
    (region==='all'||region==='none'&&!geoRegion(n)||geoRegion(n)===region);});
  const visibleSelected=geoFiltered.filter(n=>geoSelection.has(n.key)).length;
  $('geo-selection').textContent=`当前配置 ${geoRows.length} 个节点 · 筛选 ${geoFiltered.length} · 已选 ${geoSelection.size}（筛选内 ${visibleSelected}，筛选外 ${geoSelection.size-visibleSelected}）`;
  $('geo-select-all').disabled=geoBusy||!geoFiltered.length;
  $('geo-clear-selection').disabled=geoBusy;
  $('geo-override').disabled=geoBusy;
  $('geo-verify').disabled=geoBusy||!report.geolocation.enabled||!geoSelection.size;
  for(const id of ['geo-preview-set','geo-preview-clear','geo-preview-calibrate'])$(id).disabled=geoBusy||!geoSelection.size||Boolean(report.pending);
  $('geo-apply').disabled=geoBusy||!geoPreview||geoPreview.applicable===0||Boolean(report.pending);
  $('geo-verify-pending').disabled=geoBusy||!report.geolocation.enabled||!geoPreview?.pendingKeys?.length;
  simpleTable('geo-nodes',['选择','节点 / 身份','地区','核验状态 / 时间','出口查询 / 失败原因'],geoFiltered.map(n=>{
    const box=el('input');box.type='checkbox';box.checked=geoSelection.has(n.key);box.disabled=geoBusy;box.setAttribute('aria-label','选择 '+n.name);
    box.onchange=()=>{if(box.checked)geoSelection.add(n.key);else geoSelection.delete(n.key);geoSelectionChanged();};
    const name=el('div',n.name);name.append(el('small',`${n.role==='monitor'?'监控':'候选'} · ${n.sourceName??'原始配置'} · ${n.key.slice(0,10)}`,'muted'));
    const l=n.lookup??{},status=el('div',(l.queued?'排队 / 核验中 · ':'')+(geoStatusNames[l.status]??'未核实'));
    status.append(el('small',`尝试 ${fmt(l.lastAttemptAt)} · 完成 ${fmt(l.finishedAt)}`,'muted'));
    if(l.failure)status.append(el('small',`${l.failure.stage} / ${l.failure.operation??'prepare'}：${l.failure.message}${l.failure.detail?' · '+l.failure.detail:''}`,'geo-failure'));
    return [box,name,`标注 ${n.labeledRegion} → 约束 ${n.effectiveRegion}${l.override?' · 手动 '+l.override:n.calibration?' · 出口校准':''}`,status,lookupCell(n,n.role==='candidate')];
  }));
  if(!geoFiltered.length)$('geo-nodes').append(el('p','没有符合筛选条件的节点。','method'));
}
for(const id of ['geo-search','geo-role','geo-filter','geo-region','geo-region-basis'])$(id).addEventListener(id==='geo-search'?'input':'change',()=>renderGeoPicker(rotationReport));
$('geo-select-all').onclick=()=>{for(const n of geoFiltered)geoSelection.add(n.key);geoSelectionChanged();};
$('geo-clear-selection').onclick=()=>{geoSelection.clear();geoSelectionChanged();};
$('geo-override').oninput=clearGeoPreview;
async function verifyGeo(keys){if(!keys.length){$('geo-message').textContent='未选待核验节点。';return;}geoBusy=true;renderGeoPicker(rotationReport);$('geo-message').textContent=`正在提交 ${keys.length} 个节点至受控核验队列…`;try{
  const r=await control('/api/geolocation/verify',{keys},'geo-message');clearGeoPreview();await refreshGeoAfterWrite();
  $('geo-message').textContent=`新增 ${r.added} · 已在队列 ${r.duplicate} · 60 秒节流 ${r.throttled} · 队列共 ${r.queued}。刷新不触发查询。`;
}catch(e){controlError('geo-message',e);}finally{geoBusy=false;renderGeoPicker(rotationReport);}}
$('geo-verify').onclick=()=>verifyGeo([...geoSelection]);
$('geo-verify-pending').onclick=()=>verifyGeo(geoPreview?.pendingKeys??[]);
async function previewGeo(region,calibration=false){clearGeoPreview();if(!geoSelection.size){$('geo-message').textContent='未选节点，请先搜索并勾选。';return;}
 const request=geoRequest;geoBusy=true;renderGeoPicker(rotationReport);$('geo-message').textContent=`正在逐节点预览 ${geoSelection.size} 个节点…`;try{
  const input={keys:[...geoSelection],...(calibration?{}:{region})};const response=await fetch(calibration?'/api/geolocation/calibration/preview':'/api/geolocation/preview',{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});
  const result=await response.json();if(!response.ok)throw new Error(result.error);if(request!==geoRequest)return;
  geoPreview={input:{...input,token:result.token},calibration,pendingKeys:result.pendingKeys??[],applicable:calibration?result.applied:result.rows.length};
  $('geo-impact-note').textContent=`${calibration?'按出口核验地区批量校准':region===null?'取消覆盖 / 校准':'统一手动指定为 '+region} · ${result.rows.length} 个节点。${result.note}`;
  simpleTable('geo-impact-regions',['约束地区','监控数：当前 → 修改后','上限 / 影响'],result.regions.map(r=>[r.region,`${r.before} → ${r.after}`,`${r.limit??'不限'}${r.overLimit?' · 超额待合格轮次收敛':''}`]));
  simpleTable('geo-impact-nodes',['节点 / 来源','身份 / 配置版本',calibration?'当前地区 → 核验地区':'当前地区 → 目标地区','处理结果'],result.rows.map(r=>[`${r.name} · ${r.sourceName??'原始配置'}`,`${r.role==='monitor'?'监控':'候选'} · ${r.key} · ${r.configVersion??'—'}`,`${r.before} → ${calibration?r.verifiedRegion??'无结果':r.after}`,calibration?(r.reason?'跳过：'+calibrationReasons[r.reason]:'待应用 · '+r.calibration.source):'待应用']));
  $('geo-verify-pending').hidden=!result.pendingKeys?.length;
  $('geo-impact').hidden=false;$('geo-message').textContent=`预览完成：${geoPreview.applicable} 个可应用${calibration?`，${result.skipped} 个跳过，${result.pendingKeys.length} 个待核验`:''}。尚未保存。${!rotationReport.geolocation.enabled&&result.pendingKeys?.length?'需先启用核验才能提交待核验节点。':'检查逐节点结果后应用。'}`;
}catch(e){controlError('geo-message',e);}finally{geoBusy=false;renderGeoPicker(rotationReport);}}
$('geo-preview-calibrate').onclick=()=>previewGeo(undefined,true);
$('geo-preview-set').onclick=()=>previewGeo($('geo-override').value.trim().toUpperCase());
$('geo-preview-clear').onclick=()=>previewGeo(null);
$('geo-apply').onclick=async()=>{if(!geoPreview)return;const preview=geoPreview;let saved=false;geoBusy=true;renderGeoPicker(rotationReport);$('geo-message').textContent='正在复核版本并应用此批次…';try{
  const result=await control(preview.calibration?'/api/geolocation/calibration/apply':'/api/geolocation/settings',preview.calibration?preview.input:{overrides:preview.input},'geo-message');saved=true;clearGeoPreview();await refreshGeoAfterWrite();
  $('geo-message').textContent=preview.calibration?`校准完成：已应用 ${result.applied} 个，跳过 ${result.skipped} 个。未选节点保持原归属。`:'统一手动地区操作已完成。';
}catch(e){if(saved){$('geo-message').textContent='地区操作已保存，但列表刷新失败。请点击“立即分析”重试刷新。';}else if(e.message==='GEO_PREVIEW_CHANGED'){$('geo-message').textContent='节点、地区或名单已变化，请重新预览。';clearGeoPreview();}else controlError('geo-message',e);}
finally{geoBusy=false;renderGeoPicker(rotationReport);}};
refresh();
