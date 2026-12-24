// Browser and server use the same display units. A missing measurement stays
// unknown, even for a negated condition. Only missing download data is optional.
const number=(label,unit='',direction='max',options={})=>({label,unit,direction,...options});
const speed=(label,unit='Mbps',direction='min')=>number(label,unit,direction,{speed:true});
const category=(label,values,options={})=>({label,category:true,values,...options});
const count={integer:true};
export const metrics={
 failureRate:number('失败率','%','max',{max:100}),
 p95:number('成功延迟 P95','ms'),
 downloadScore:speed('下载质量分','分'),
 riskScore:number('风险分','分'),
 timeoutRate:number('超时率','%','max',{max:100}),
 longestFailure:number('最长连续失败','次','max',count),
 samples:number('有效检测次数','次','min',count),
 coverage:number('观察覆盖率','%','min',{max:100}),
 avg:speed('平均下载速度'),effectiveAvg:speed('有效均速'),successAvg:speed('成功均速'),
 p20:speed('P20 下载速度'),downsideCV:speed('下行波动率','%','max'),cv:speed('下载速度波动率 CV','%','max'),
 successRate:{...speed('测速成功率','%'),max:100},tests:{...speed('有效测速次数','次'),...count},
 age:speed('距最近有效测速','小时','max'),
 speedState:category('测速状态',['无有效数据','全部失败','样本不足','有成功样本','含有效失败','含无效检测','含兼容历史'],{speed:true}),
 region:category('地区'),source:category('来源'),protocol:category('协议'),tags:category('标签'),
 online:category('在线状态',['在线','离线']),ranked:category('排名资格',['正式榜','观察中']),
 verified:category('出口核验',['已核验','未核验']),residential:category('住宅 IP',['是','否'],{ip:true}),
 ipRisk:number('IP 风控分','分','max',{ip:true})
};
export const emptyFilter=()=>({days:7,conditions:[],keepMissing:false});
export const needsDownloads=f=>!!f?.conditions.some(c=>metrics[c.key].speed);
export const speedDays=[1,7,30,90,365];
const record=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const fields=(x,list)=>record(x)&&Object.keys(x).every(k=>list.includes(k));
export function validateFilter(f){
 const bad=()=>{throw Error('EXPORT_INVALID_SETTINGS');};
 if(!fields(f,['days','conditions','keepMissing'])||!speedDays.includes(f.days)||typeof f.keepMissing!=='boolean'||
    !Array.isArray(f.conditions)||f.conditions.length>40)bad();
 for(const c of f.conditions){
  if(!record(c)||typeof c.key!=='string'||!Object.hasOwn(metrics,c.key)||c.exclude!==undefined&&typeof c.exclude!=='boolean')bad();
  const m=metrics[c.key];
  if(m.category){
   if(!fields(c,['key','values','exclude'])||!Array.isArray(c.values)||!c.values.length||c.values.length>200||
    c.values.some(v=>typeof v!=='string'||!v.trim()||v.length>256||m.values&&!m.values.includes(v)))bad();
  }else{
   if(!fields(c,['key','min','max','exclude'])||c.min===undefined&&c.max===undefined||c.min>c.max)bad();
   for(const n of [c.min,c.max])if(n!==undefined&&(!Number.isFinite(n)||n<0||m.max!=null&&n>m.max||m.integer&&!Number.isSafeInteger(n)))bad();
  }
 }
 return f;
}
const list=v=>(Array.isArray(v)?v:[v]).filter(s=>typeof s==='string'&&s.trim());
const flag=(v,yes,no)=>v==null?null:v?yes:no;
export function facts(n,q=n.download,now=Date.now()){
 const success=q?.count>0,valid=q?.tests>0;
 const state=n.currentState;
 const values={region:n.effectiveRegion??(n.exit?.current?n.exit.region:n.region),source:n.sourceName??n.source,protocol:n.protocol,
  tags:n.ruleTags??[],online:flag(n.online??(state==null?null:state==='success'),'在线','离线'),
  verified:flag(n.lookup?.verified??n.verified??(n.backKey?!!n.exit?.current:null),'已核验','未核验'),
  residential:flag(n.residential,'是','否'),ranked:flag(n.rankingEligible,'正式榜','观察中'),ipRisk:n.ipRisk,
  samples:n.samples,coverage:n.coverage?.ratio??n.coverage,riskScore:n.riskScore,p95:n.p95,
  failureRate:n.failureRate,timeoutRate:n.timeoutRate,longestFailure:n.longestFailure,
  speedState:[!valid&&'无有效数据',valid&&!success&&'全部失败',success&&'有成功样本',
   success&&(q.zeroFailures===false?q.count:q.tests)<2&&'样本不足',q?.validFailures&&'含有效失败',
   q?.invalid&&'含无效检测',q?.inherited&&'含兼容历史'].filter(Boolean)};
 if(valid){
  for(const key of ['avg','effectiveAvg','successAvg','p20','cv','downsideCV','successRate','tests','downloadScore'])values[key]=q[key];
  const at=q.lastTestAt??q.lastAt;
  if(Number.isFinite(at)&&at<=now)values.age=(now-at)/3600000;
 }
 for(const key of ['coverage','failureRate','timeoutRate','successRate','cv','downsideCV'])
  if(Number.isFinite(values[key]))values[key]=Number((values[key]*100).toPrecision(14));
 return values;
}
export function evaluate(f,v){
 let missing=false,failed=false;
 for(const c of f.conditions){
  const m=metrics[c.key],value=v[c.key];
  const items=m.category?list(value):null;
  if(m.category?!items.length&&!(c.key==='tags'&&Array.isArray(value)):!Number.isFinite(value)){
   if(m.speed&&f.keepMissing&&!v.tests)continue;
   missing=true;continue;
  }
  const hit=m.category?items.some(s=>c.values.some(t=>s.trim().toLowerCase()===t.trim().toLowerCase())):
    (c.min===undefined||value>=c.min)&&(c.max===undefined||value<=c.max);
  if(hit===!!c.exclude)failed=true;
 }
 return missing?null:!failed;
}
export function label(c){
 const m=metrics[c.key];
 const v=m.category?c.values.join('、'):[c.min!=null?'≥ '+c.min:'',c.max!=null?'≤ '+c.max:''].filter(Boolean).join(' ')+m.unit;
 return (c.exclude?'排除 ':'')+m.label+' '+v;
}
export function legacyFilter(values,days=7){
 const conditions=[];
 for(let [key,value] of Object.entries(values??{})){
  if(key==='count')key='tests';
  if(!Object.hasOwn(metrics,key)||!Number.isFinite(value))continue;
  conditions.push({key,[metrics[key].direction]:value});
 }
 return validateFilter({...emptyFilter(),days,conditions});
}
export const presets={
 日常稳定:[{key:'failureRate',max:1},{key:'longestFailure',max:2}],
 高速下载:[{key:'effectiveAvg',min:30},{key:'successRate',min:90},{key:'tests',min:2}],
 低延迟:[{key:'p95',max:200}]
};
