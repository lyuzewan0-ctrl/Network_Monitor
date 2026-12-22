import {checkConversion} from './export-compatibility.mjs';
import {ruleParts} from './export-template.mjs';

// Check the *expanded* graph, including groups introduced by templates. A
// dialer selector is a dependency, never a permissible business destination.
export function inspectChain(plan){
 const {client,definitions,groups,rules,config,paths,free}=plan;
 const invalid=()=>{throw Error('链路未闭合、包含旁路或与入选组合不一致。请使用内置固定出口并检查两跳。');};
 const nodes=new Map(definitions.map(n=>[n.name,n]));
 const selectors=new Map(groups.map(g=>[g.name,g]));
 const exits=new Set(paths.map(p=>p.name));
 const fronts=new Set(definitions.filter(n=>!exits.has(n.name)).map(n=>n.name));
 if(!paths.length||!fronts.size||nodes.size!==definitions.length||selectors.size!==groups.length||
    new Set([...nodes.keys(),...selectors.keys()]).size!==nodes.size+selectors.size)invalid();
 if(client.single&&paths.length!==1)throw Error('Xray 自定义配置必须恰好选中一条完整路径，请将该后置的名额设为 1。');
 if(free&&!['mihomo','concord','stash','sing-box'].includes(client.validator))
  throw Error('此格式不能使用独立前置选择器，请明确选择指定组合或按后置优选。');
 const edges=[];
 const viaGroup=free?nodes.get(paths[0].name)?.['dialer-proxy']:null;
 if(free){
  const g=selectors.get(viaGroup);
  if(g?.type!=='select'||g.proxies.length!==fronts.size||!g.proxies.every(n=>fronts.has(n))||
     paths.length!==fronts.size*exits.size)invalid();
 }
 for(const n of definitions){
  const {'dialer-proxy':via,...node}=n;
  if(exits.has(n.name)){
   if(free?via!==viaGroup:!fronts.has(via))invalid();
   edges.push([n.name,via]);
  }else if(via!==undefined)invalid();
  if(client.legacy||client.validator==='mihomo'){
   if(!client.protocols.includes(node.type))throw Error('无法确认该协议可作为链式节点。');
   continue;
  }
  try{
   if(plan.readback&&client.validator==='stash'){
    if(node.type==='ssh'&&node.username===undefined){node.username=node.user;delete node.user;}
    if(node.type==='hysteria'&&node.up===undefined&&node.down===undefined){
     node.up=node['up-speed']+' Mbps';node.down=node['down-speed']+' Mbps';
     delete node['up-speed'];delete node['down-speed'];
    }
    if(node.type==='mieru'&&node.transport==='tcp')node.transport='TCP';
    if(node.type==='hysteria2'&&node.auth!==undefined&&node.password===undefined){node.password=node.auth;delete node.auth;}
    if(node.type==='tuic'&&node.version===5)delete node.version;
   }
   checkConversion(node,client,!!via,true);
  }catch(err){
   const reason=/^[\u4e00-\u9fff A-Za-z0-9]+$/.test(err.message)?err.message:'连接参数无法无损转换';
   throw Error((via?'后置':'前置')+'无法转换 · '+reason+'。请调整入选组合。');
  }
 }
 if(edges.length!==exits.size||[...exits].some(name=>!nodes.has(name)))invalid();
 const done=new Set(),active=new Set();
 function walk(name){
  if(exits.has(name)||name==='REJECT'||name==='REJECT-DROP'||done.has(name))return;
  const group=selectors.get(name);
  if(name===viaGroup||!group?.proxies?.length||active.has(name)||!client.policies.includes(group.type))invalid();
  active.add(name);
  for(const member of group.proxies)walk(member);
  active.delete(name);done.add(name);
 }
 for(const g of groups)if(g.name!==viaGroup)walk(g.name);
 if(!rules.at(-1)?.startsWith('MATCH,')||config['sub-rules']||Object.keys(config['rule-providers']??{}).length)
  throw Error('新链式目标要求明确的最终出口，暂不接受子规则或外部规则集。');
 for(const rule of rules){
  const parts=ruleParts(rule);
  walk(parts.at(-1)==='no-resolve'?parts.at(-2):parts.at(-1));
 }
 return {edges,viaGroup};
}
