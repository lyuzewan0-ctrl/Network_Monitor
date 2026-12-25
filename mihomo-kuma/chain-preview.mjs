import {explorationView} from './chain-exploration.mjs';
import {chainFronts,targetFronts} from './pool-capacity.mjs';
// Read-only projections. Never draw random members, enqueue probes or commit a batch.
export function chainPreview({state:s,batch:b,evaluation:e,exits,now,eligibleFronts,backSelection,projectedBacks,collectorAvailable=true}){
 const axis=()=>({incoming:[],outgoing:[],retained:[],candidates:[],needed:0,note:''});
 const view={at:now,batchId:b.id,kind:s.pending?.kind??s.repair?.phase??b.phase,tentative:!s.pending,
  notBefore:b.targets.length?Math.max(...b.targets.map(t=>Math.max(t.observationUntil??0,(t.observationSince??b.startedAt)+b.durationMs))):b.startedAt+b.durationMs,
  waitingReason:s.pending?'等待链式预算内前置复核完成':!e.complete?'等待完整观察期、有效覆盖及当前版本证据达标':'等待自然轮次确认',fronts:axis(),backs:axis()};
 if(b.id!==s.batchId||b.endedAt){view.kind='historical';view.waitingReason='历史批次不生成当前预计名单';return view;}
 const eligible=new Set(eligibleFronts),p=s.pending;
 const currentProof=(key,side)=>{
  const paths=b.targets.filter(t=>t[side==='fronts'?'frontKey':'backKey']===key);
  const valid=paths.map(t=>exits.find(x=>x.key===t.key&&x.version===t.configVersion)).filter(x=>x?.verified&&x.ip&&x.at<=now&&now-x.at<s.settings.exitEveryMs);
  return {verification:paths.length?`当前${b.backs.length?'组合路径':'前置直测路径'}核验 ${valid.length}/${paths.length}`:'新组合尚未建立；入场后按链式预算核验具体路径',verifiedAt:valid.length?Math.min(...valid.map(x=>x.at)):null};
 };
 const row=(side,key,decision,tentative=view.tentative)=>{
  const node=s[side].find(n=>n.key===key),score=e[side]?.find(n=>n.key===key);
  return {key,name:node?.name??key,decision,tentative,waitingReason:view.waitingReason,notBefore:view.notBefore,riskScore:score?.riskScore??null,adjustedRisk:score?.adjustedRisk??null,...currentProof(key,side)};
 };
 const frontRow=key=>{
  const r=row('fronts',key,'按普通池独立 FIFO 选择，入场前使用链式预算复核');
  r.position=(s.frontQueue??[]).findIndex(q=>q.key===key)+1||null;
  const check=p?.checks[key],node=s.fronts.find(n=>n.key===key);
  const current=check&&check.configVersion===node?.configVersion&&check.at<=now&&now-check.at<=s.settings.recheckFreshMs;
  r.verification=current?(check.up?'链式预算内前置连通及出口复核通过':'链式前置复核失败，等待冷却重试'):eligible.has(key)?'普通池资格通过；待链式前置连通及出口复核':'等待普通池当前版本成绩合格，再进行链式前置复核';
  r.verifiedAt=current&&check.up?check.at:null;r.retryAt=current&&!check.up?check.at+s.settings.recheckFreshMs:null;
  r.tentative=!p||!eligible.has(key);return r;
 };
 if(b.focus||s.focus){
  view.kind='focus';view.waitingReason=s.reason;view.tentative=true;
  view.fronts.note='后置独立选择前置，同一前置可以为多个后置服务。';
  view.backs.note='偏好后置保留，探索名额按周期轮换。';
  const outgoing=b.targets.find(t=>t.key===p?.outgoing);
  const name=s.backs.find(n=>n.key===p?.backs[0])?.name;
  view.fronts.retained=b.fronts.filter(k=>k!==outgoing?.frontKey).map(k=>row('fronts',k,'继续采样'));
  view.backs.retained=b.backs.map(k=>row('backs',k,'按后置独立分配名额'));
  const x=s.pool?.mode!=='manual'&&explorationView(s,s.focus?.plan??[],eligibleFronts,now,e);
  if(x){
   view.backs.note='每个后置独立探索。固定、跟随和保护中的组保留，成熟组按综合分复评。';
   view.backs.candidates=x.pending.map(n=>row('backs',n.key,n.coolingUntil?'冷却中':n.seen?'历史已测':'尚未测试'));
   if(x.out&&x.in){
    view.backs.retained=view.backs.retained.filter(n=>n.key!==x.out);
    view.backs.outgoing=[{...row('backs',x.out,'成熟组中综合分最低，期满复评'),notBefore:x.due}];
    view.backs.incoming=[{...row('backs',x.in,'优先未测后置，按原组名额逐条复核前置'),notBefore:x.due}];
    view.backs.candidates=view.backs.candidates.filter(n=>n.key!==x.in);
   }
  }
  if(outgoing)view.fronts.outgoing=[row('fronts',outgoing.frontKey,'仅替换通往 '+name+' 的路径')];
  if(p?.kind==='focus'&&p.candidates.length)view.fronts.incoming=[row('fronts',p.candidates[0],'等待前置复核，仅加入 '+name)];
  return view;
 }
 const chooseFronts=(needed,retained=[],pendingCandidates=null)=>{
  view.fronts.needed=Math.max(0,needed);
  const allowed=k=>!retained.includes(k)&&(s.cooldown.front[k]??0)<=now&&s.fronts.some(n=>n.key===k);
  let keys;
  if(pendingCandidates){
   // Same ordering as finishRechecks/recheckTargets: accepted checks, next
   // checkable FIFO entries, then entries waiting for their retry time.
   const good=k=>{const c=p.checks[k];return c?.up&&c.configVersion===s.fronts.find(n=>n.key===k)?.configVersion&&now-c.at<=s.settings.recheckFreshMs;};
   const checkable=k=>{const c=p.checks[k];return !c||c.configVersion!==s.fronts.find(n=>n.key===k)?.configVersion||now-c.at>s.settings.recheckFreshMs;};
   keys=[...pendingCandidates.filter(good),...pendingCandidates.filter(k=>!good(k)&&checkable(k)),...pendingCandidates.filter(k=>!good(k)&&!checkable(k))].filter(allowed);
  }else{
   const fifo=s.unified?(s.frontQueue??[]).map(q=>q.key):eligibleFronts;
   keys=[...eligibleFronts.filter(allowed),...fifo.filter(k=>!eligible.has(k)&&allowed(k))];
  }
  view.fronts.incoming=[...new Set(keys)].slice(0,Math.max(0,needed)).map(frontRow);
  view.fronts.note=`需补 ${Math.max(0,needed)} 个前置；预计 ${view.fronts.incoming.length} 个。普通池资格、冷却或复核结果变化时重新确定；普通节点核验不能替代链式前置复核。`;
  if(view.fronts.incoming.length<needed)view.fronts.note+=' 当前候选不足，保持原成员等待。';
 };
 const randomBacks=(needed,exclude)=>{
  const available=s.backs.filter(n=>!exclude.includes(n.key)&&(s.cooldown.back[n.key]??0)<=now);
  const untested=available.filter(n=>!s.testedBacks.includes(n.key));
  const pool=untested.length?untested:available;
  view.backs.needed=needed;
  view.backs.candidates=pool.map(n=>row('backs',n.key,untested.length?'未测试后置优先抽取候选':'冷却已结束的后置抽取候选',true));
  view.backs.note=`需轮入 ${needed} 个后置；${pool.length} 个候选，边界评价完成后按既有规则随机抽取，当前尚未确定具体节点。`;
  if(pool.length<needed)view.backs.note+=' 候选不足时保留当前成员。';
 };
 if(b.phase==='steady'&&targetFronts(s)<b.fronts.length&&!s.pending){
  view.kind='capacity';view.waitingReason=e.decisionExclusionHold?'评价窗口包含手动排除时段，等待保护解除':e.complete?'等待自然轮次结束时缩容':'等待当前完整矩阵的观察与有效覆盖达标';
  const outgoing=e.fronts.slice(targetFronts(s)).map(n=>n.key);
  view.fronts.outgoing=outgoing.map(k=>row('fronts',k,'容量缩减：跨后置风险排序靠后，执行时复评'));
  view.fronts.retained=b.fronts.filter(k=>!outgoing.includes(k)).map(k=>row('fronts',k,'保留前置及已有组合观察进度'));
  view.backs.retained=b.backs.map(k=>row('backs',k,'缩容保持 5 个后置'));
  view.fronts.note=`目标 ${targetFronts(s)}×5，移出 ${b.fronts.length-targetFronts(s)} 个前置及对应组合；不补入替代节点。`;
  view.backs.note='后置成员保持，历史记录保留。';return view;
 }
 if(e.decisionExclusionHold){
  view.waitingReason='轮换评价窗口包含已排除时段，继续采样等待窗口移出';
  for(const side of ['fronts','backs'])view[side].retained=b[side].map(k=>row(side,k,'保留当前成员，等待有效评价窗口',false));
  return view;
 }
 if(p?.kind==='grow'){
  view.kind='grow';view.notBefore=now;view.waitingReason='已有组合继续采样；等待普通池资格、FIFO 前置复核及自然轮次入场';
  chooseFronts(Math.max(0,chainFronts(s)-b.fronts.length),b.fronts,p.candidates.length?p.candidates:null);
  // Include unqualified FIFO entries in the forecast without scheduling them.
  if(view.fronts.incoming.length<view.fronts.needed){
   const known=new Set([...b.fronts,...view.fronts.incoming.map(n=>n.key)]);
   for(const q of s.frontQueue??[])if(!known.has(q.key)&&s.fronts.some(n=>n.key===q.key)&&(s.cooldown.front[q.key]??0)<=now){
    view.fronts.incoming.push(frontRow(q.key));known.add(q.key);if(view.fronts.incoming.length===view.fronts.needed)break;
   }
  }
  view.fronts.retained=b.fronts.map(k=>row('fronts',k,'保留现有前置及组合观察进度',false));
  view.fronts.note=`当前 ${b.fronts.length}×${b.backs.length}，目标 ${chainFronts(s)}×5；还需轮入 ${view.fronts.needed} 个前置，预计名单 ${view.fronts.incoming.length} 个。每个自然轮次最多复核一个，合格即入场；不再补回旧5×9。`;
  view.backs.retained=b.backs.map(k=>row('backs',k,'保留后置筛选结果；组合轮入后核验路径及最终出口地区',false));
  view.backs.needed=Math.max(0,5-b.backs.length);
  view.backs.note=`已保留 ${b.backs.length} 个后置；${view.backs.needed?'等待来源可用后补齐5个后置':'无需新增后置轮入'}。补齐${chainFronts(s)}×5且新增组合完成观察及覆盖后，才开始常态淘汰轮换。`;
 }else if(p){
  view.notBefore=p.evaluatedAt;view.waitingReason='旧矩阵已评价，等待前置预算复核及自然提交';
  const retained=p.retained??[];
  chooseFronts(p.needed,retained,p.candidates);
  view.fronts.outgoing=b.fronts.filter(k=>!retained.includes(k)).map(k=>row('fronts',k,p.kind==='rotate'?'旧矩阵前置综合风险靠后':'阶段切换未保留前置',false));
  view.fronts.retained=retained.map(k=>row('fronts',k,'保留当前前置',false));
  view.backs.incoming=p.backs.filter(k=>!b.backs.includes(k)).map(k=>row('backs',k,p.kind==='rotate'?'边界已抽取的替补后置':'补齐目标矩阵后置',false));
  view.backs.outgoing=b.backs.filter(k=>!p.backs.includes(k)).map(k=>row('backs',k,p.kind==='rotate'?'旧矩阵后置综合风险靠后':'后置筛选未入选；保留候选资格',false));
  view.backs.retained=p.backs.filter(k=>b.backs.includes(k)).map(k=>row('backs',k,'保留已选后置',false));
  view.backs.needed=view.backs.incoming.length;view.backs.note='后置名单已在阶段边界确定；新组合建立后仍须逐条核验具体路径。';
  if(p.kind==='rotate'&&!p.outBack)view.backs.note=p.report?.rotation?.reason??'本次保留全部后置';
 }else if(s.repair){
  view.notBefore=now;view.waitingReason='等待缺失成员补位候选及链式预算内复核';
  const r=s.repair;chooseFronts(r.fronts-b.fronts.length,b.fronts);
  view.fronts.retained=b.fronts.map(k=>row('fronts',k,'保留现有成员'));
  const available=s.backs.filter(n=>!b.backs.includes(n.key)&&(s.cooldown.back[n.key]??0)<=now);
  view.backs.needed=Math.max(0,r.backs-b.backs.length);
  view.backs.incoming=available.slice(0,view.backs.needed).map(n=>row('backs',n.key,'按现有补位顺序填补缺失后置'));
  view.backs.note='成员缺失补位，已退出的路径不再采样；候选及复核不足时等待。';
 }else if(b.phase==='back_screen'){
  const retained=s.unified?b.fronts:[];chooseFronts(chainFronts(s)-retained.length,retained);
  view.fronts.retained=retained.map(k=>row('fronts',k,'目标矩阵切换保留当前前置'));
  view.fronts.outgoing=b.fronts.filter(k=>!retained.includes(k)&&!view.fronts.incoming.some(n=>n.key===k)).map(k=>row('fronts',k,'阶段切换重新复核前置'));
  view.fronts.note+=` 当前 ${b.fronts.length}×${b.backs.length}；按现存完整共同矩阵（至少2个前置、5个后置）完成后置筛选后逐步补齐${chainFronts(s)}×5，不先恢复旧5×9。`;
  const selected=backSelection.selected.length===5?backSelection.selected:projectedBacks.selected;
  view.backs.retained=selected.map(k=>row('backs',k,'按跨前置稳定性、覆盖、路径核验及出口多样性拟保留',true));
  view.backs.outgoing=b.backs.filter(k=>!selected.includes(k)).map(k=>row('backs',k,'当前后置筛选排序未入前 5；轮出后保留候选资格',true));
  view.backs.note=`后置筛选：从当前 ${b.backs.length} 个保留 5 个，无新增后置轮入。依据 ${b.fronts.length}×${b.backs.length} 共同矩阵，观察、有效覆盖及路径核验达标后确定。`;
 }else if(b.phase==='steady'){
  const {outFront,outBack,reason}=e.rotation;
  if(outFront){
   chooseFronts(1,b.fronts);
   view.fronts.outgoing=[row('fronts',outFront,reason+'，期满复评')];
  }else{
   view.fronts.note=reason;
   view.fronts.retained=b.fronts.map(k=>row('fronts',k,reason));
  }
  if(outBack){
   view.backs.outgoing=[row('backs',outBack,reason+'，期满复评')];
   randomBacks(1,b.backs);
  }else{
   view.backs.note=reason;
   view.backs.retained=b.backs.map(k=>row('backs',k,reason));
  }
 }else{
  const keep=e.targets.slice(0,5).map(n=>n.frontKey);
  view.fronts.retained=keep.map(k=>row('fronts',k,'当前初筛排名前 5，期满复评'));
  view.fronts.outgoing=b.fronts.filter(k=>!keep.includes(k)).map(k=>row('fronts',k,'当前初筛排名未入前 5，期满复评'));
  view.fronts.note='前置初筛阶段从当前成员保留 5 个，无新前置轮入。';randomBacks(9,[]);
 }
 if(!collectorAvailable){
  view.waitingReason='等待链式采集恢复；'+view.waitingReason;
  for(const side of ['fronts','backs'])for(const list of ['incoming','outgoing','retained','candidates'])for(const n of view[side][list])n.waitingReason='等待链式采集恢复；'+n.waitingReason;
 }
 return view;
}
