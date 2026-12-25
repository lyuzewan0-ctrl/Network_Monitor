import {clientFor} from './export-clients.mjs';
import {checkNode,safeField,uri} from './export-nodes.mjs';

const reject=(reason,code,category)=>{throw Object.assign(Error(reason),{code,category});};
export function checkConversion(p,c,landing=false,chain=false){
 if(landing&&c.frontOnly?.includes(p.type))reject('此协议的后置拨号待验证',undefined,'version');
 if(chain&&c.validator==='loon-conf'&&p.network==='grpc')reject('Loon 仅支持普通 gRPC',undefined,'client');
 if(chain&&p.udp===false&&c.validator!=='stash'&&p.type!=='mieru'&&
    !(['surge','loon-conf','shadowrocket'].includes(c.validator)&&['vmess','vless'].includes(p.type))){
  p={...p};delete p.udp;
 }
 checkNode(p,c);
 if(c.validator==='uri')uri(p,c.rocketFeed);
 const v=c.validator;
 if(!['surge','loon','qx','shadowrocket','loon-conf','qx-conf'].includes(v))return;
 if(p.network==='ws'&&!['vmess','vless'].includes(p.type)){
  if(p.type!=='trojan'||!['loon','loon-conf'].includes(v))reject('当前格式尚未实现此 WS 传输',undefined,'exporter');
  const ws=p['ws-opts'];
  if(!/^\/[a-zA-Z0-9_./%~-]*$/.test(ws?.path??'/')||ws?.headers&&!/^[a-zA-Z0-9._-]+$/.test(ws.headers.Host))
   reject('WS 路径或主机无法安全写入');
 }
 if(p.alpn&&(!['shadowrocket','surge'].includes(v)||!['tuic','hysteria2'].includes(p.type)||p.alpn.length!==1))
  reject('当前格式尚未实现此 ALPN 组合',undefined,'exporter');
 for(const field of [p.password,p.username,p.psk])if(field!==undefined)safeField(field);
}

// Used for early candidate pruning and again for the final audited list.
export function checkMember(p,c,landing,ordinary,name){
 if(!p||p['dialer-proxy'])reject('来源节点缺失或已依赖其他拨号');
 if(c.legacy||c.validator==='mihomo')return;
 checkConversion(p,c,landing,!ordinary);
 if(ordinary&&['loon','qx','surge'].includes(c.validator))safeField(name);
}

// Aliases reflect inventory order. No substring of a source label, endpoint,
// credential, unknown key or raw parser error is needed in this report.
export function selectCompatible(selection,data,s,ordinary){
 const c=clientFor(s.target,ordinary,s.format);
 const all=Object.values(data.sources).flatMap(s=>s.nodes??[]);
 const nodes=new Map(all.map(n=>[n.key,n.config]));
 const alias=new Map(all.map((n,i)=>[n.key,'#'+(i+1)]));
 const protocol=p=>clientFor('mihomo').protocols.includes(p?.type)?p.type:'未知';
 const backs=new Map(),counts=new Map(),issues=[];
 const before=selection.selected.length;
 if(!ordinary)for(const {backKey:k} of selection.selected){
  if(!backs.has(k))backs.set(k,{back:'后置'+alias.get(k),before:0,after:0});
  backs.get(k).before++;
 }
 const rows=selection.selected.filter(row=>{
  const key=ordinary?row.id:row.frontKey;
  const fixed=ordinary?row.pinned||s.pinFronts.includes(key)||s.manualNodes.includes(key):
    s.mode!=='follow'||s.routingMode!=='per-back'||!s.guided||s.pinFronts.includes(key)||s.pinPairs.includes(row.id);
  const errors=[];
  let unsupportedFront=false;
  for(const k of ordinary?[key]:[key,row.backKey]){
   const p=nodes.get(k),landing=k!==key;
   try{
    checkMember(p,c,landing,ordinary,row.name);
   }catch(e){
    if(!landing)unsupportedFront=e.code==='PROTOCOL_UNSUPPORTED'||
     c.validator==='shadowrocket'&&p?.type==='vless'&&e.code==='FINGERPRINT_UNSUPPORTED';
    const reason=/^[\u4e00-\u9fff A-Za-z0-9]+$/.test(e.message)?e.message:'参数无法转换';
    const categoryCode=e.category??'parameters';
    const category=({version:'版本待核实',client:'客户端限制',exporter:'导出器缺口',parameters:'参数异常'})[categoryCode];
    const advice=categoryCode==='parameters'?'核对来源认证与传输，修正后重新预览':categoryCode==='version'?'核实客户端版本和原生样例':'改用可保真格式或调整选线';
    errors.push({front:'前置'+alias.get(key),back:ordinary?'—':backs.get(row.backKey).back,
     protocol:protocol(p),role:landing?'后置':'前置',format:s.format,categoryCode,category,reason,advice});
   }
  }
  if(!errors.length)return true;
  const [first]=errors;
  // Never silently discard malformed chains, pinned paths or a landing.
  const skip=!fixed&&(ordinary||errors.length===1&&unsupportedFront);
  for(const item of errors)issues.push({...item,blocked:!skip});
  if(skip)counts.set(first.reason,(counts.get(first.reason)??0)+1);
  else selection.errors.push(ordinary?'固定或指定节点无法转换，请检查协议和参数。':'完整路径无法转换，请查看兼容性明细。');
  return false;
 });
 selection.errors=[...new Set(selection.errors)];
 selection.selected=rows;
 selection.compatibility={before,after:rows.length,backs:[...backs.values()],issues};
 if(ordinary){
  selection.counts.nodes=rows.length;
  selection.counts.regions=new Set(rows.map(n=>n.region)).size;
  if(!rows.length)selection.errors.push('没有可用的兼容节点。');
 }else{
  for(const n of rows)backs.get(n.backKey).after++;
  const groups=[...backs.values()];
  if(groups.some(b=>!b.after))selection.errors.push('部分后置已无可转换的完整路径，请调整选线。禁止替换后置或直接拨号。');
  if(counts.size&&groups.some(b=>b.after===1))selection.warnings.push('兼容筛选后有后置仅余一条路径，断开时该组不可用。');
  const fronts=new Set(rows.map(n=>n.frontKey)).size,remaining=groups.filter(b=>b.after).length;
  Object.assign(selection.counts,{fronts,backs:remaining,pairs:rows.length,nodeDefinitions:fronts+(s.routingMode==='free'?remaining:rows.length)});
 }
 return [...counts].map(([reason,count])=>({reason,count}));
}
