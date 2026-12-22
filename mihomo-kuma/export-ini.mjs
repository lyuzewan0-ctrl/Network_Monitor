import {rocketOptions,safeField} from './export-nodes.mjs';
const fail=()=>{throw Error('EXPORT_INVALID_FORMAT');};
function label(value){
 if(/^(DIRECT|PROXY|REJECT|REJECT-DROP|GLOBAL|FINAL|PASS|COMPATIBLE)$/i.test(value)||/[\/\r\n\u2028\u2029]/.test(value))fail();
 return safeField(value);
}
function proxy(n,format,name,chain=false){
 const rocket=format==='shadowrocket',loon=format==='loon-conf';
 const type=n.type==='http'&&n.tls?'https':loon&&n.type==='ss'?'Shadowsocks':n.type;
 const parts=[type,n.server,n.port],via=n['dialer-proxy'];
 if(n.type==='ss')parts.push((loon?'':rocket?'method=':'encrypt-method=')+n.cipher);
 if(n.uuid){
  parts.push('password='+n.uuid,'tls='+!!n.tls);
  if(n.type==='vmess')parts.push('method='+(n.cipher??'auto'),'alterId='+(n.alterId??0));
 }else if(n.username){
  parts.push(safeField(n.username),safeField(n.password));
 }else if(n.password){
  const pwd=safeField(n.password);
  parts.push(loon?'"'+pwd+'"':'password='+pwd);
 }
 if(n.sni||n.servername)parts.push((rocket?'peer=':'sni=')+(n.sni??n.servername));
 if(rocket&&n.uuid)parts.push(...rocketOptions(n,chain));
 if(via&&!loon)parts.push((rocket?'chain=':'underlying-proxy=')+label(via));
 return label(name)+' = '+parts.join(', ');
}
export function iniConfig({definitions,groups,format,topology},converted){
 const rocket=format==='shadowrocket',loon=format==='loon-conf';
 const names=new Set([...definitions,...groups].map(n=>label(n.name).normalize('NFKC').toLowerCase()));
 if(names.size!==definitions.length+groups.length)fail();
 const general=['[General]','dns-server = system'];
 if(rocket)general.push('close-if-proxy-chain-missing = true','udp-policy-not-supported-behaviour = REJECT');
 if(loon)general.push('udp-fallback-mode = REJECT');
 const chains=[];
 const nodes=definitions.map((n,i)=>{
  if(!loon||!n['dialer-proxy'])return proxy(n,format,n.name,!!topology);
  const land='NM-Landing-'+(i+1);
  if(names.has(land.toLowerCase()))fail();
  chains.push(label(n.name)+' = '+label(n['dialer-proxy'])+', '+land);
  return proxy(n,format,land);
 });
 const policies=groups.map(g=>{
  const members=g.proxies.map(n=>!topology||n==='REJECT'?safeField(n):label(n));
  if(rocket&&g.type==='fallback'){
   if(!Number.isInteger(g.interval)||g.timeout%1000||!/^https?:\/\/[^\s]+$/.test(g.url))fail();
   members.push('interval='+g.interval,'timeout='+g.timeout/1000,'url='+safeField(g.url));
  }else if(g.type!=='select')fail();
  return label(g.name)+' = '+g.type+', '+members.join(', ');
 });
 // Shadowrocket builds differ in how they import a chain. New rule targets
 // default to REJECT until the owner has checked "Proxy Through" on the device.
 const guarded=new Map();
 const rules=converted.map(({rule,target})=>{
  const parts=rule.replace(/^MATCH,/,'FINAL,').split(',');
  if(rocket&&topology&&target!=='REJECT'){
   if(!guarded.has(target)){
    const gate=label('核对两跳 · '+target);
    if(names.has(gate.normalize('NFKC').toLowerCase()))fail();
    guarded.set(target,gate);
    policies.push(gate+' = select, REJECT, '+label(target));
   }
   parts[parts.length-(parts.at(-1)==='no-resolve'?2:1)]=guarded.get(target);
  }
  return parts.join(',');
 });
 const lines=[...general,'','[Proxy]',...nodes,...chains.length?['','[Proxy Chain]',...chains]:[],
  '','[Proxy Group]',...policies,'','[Rule]',...rules];
 return {format,body:lines.join('\n')+'\n',...topology?{topology}:{}};
}

// Re-read the emitted sections independently. Missing entries, duplicate
// definitions and references to raw front/landing nodes are fatal.
export function validateIni({format,topology},output){
 const sections=new Map();
 let current;
 for(const line of output.split('\n')){
  if(!line)continue;
  if(/^\[.+\]$/.test(line)){
   if(sections.has(line))fail();
   current=[];sections.set(line,current);
  }else current.push(line);
 }
 const table=section=>{
  const map=new Map();
  for(const line of sections.get('['+section+']')??[]){
   const i=line.indexOf(' = '),name=line.slice(0,i);
   if(i<1||map.has(name))fail();
   map.set(name,line.slice(i+3).split(', '));
  }
  return map;
 };
 const nodes=table('Proxy'),groups=table('Proxy Group'),chains=table('Proxy Chain');
 const policies=new Set(topology?['REJECT']:['DIRECT','REJECT',...nodes.keys()]);
 const general=sections.get('[General]'),rules=sections.get('[Rule]');
 if(!nodes.size||!groups.size||!rules?.at(-1)?.startsWith('FINAL,')||!general)fail();
 if(format==='shadowrocket'&&(!general.includes('close-if-proxy-chain-missing = true')||
    !general.includes('udp-policy-not-supported-behaviour = REJECT')))fail();
 if(topology){
  if(!topology.edges.length)fail();
  for(const [exit,via] of topology.edges){
   if(!nodes.has(via)||policies.has(exit)||via===exit)fail();
   if(format==='loon-conf'){
    const pair=chains.get(exit);
    if(pair?.length!==2||pair[0]!==via||pair[1]===via||!nodes.has(pair[1])||nodes.has(exit))fail();
   }else if(nodes.get(exit)?.at(-1)!==(format==='shadowrocket'?'chain=':'underlying-proxy=')+via)fail();
   policies.add(exit);
  }
 }
 for(const name of groups.keys())policies.add(name);
 for(const [type,...members] of groups.values()){
  if(!['select','fallback'].includes(type)||!members.length||
    members.some(x=>!policies.has(x)&&!(type==='fallback'&&/^(interval|timeout|url)=/.test(x))))fail();
 }
 for(const rule of rules){
  const parts=rule.split(',');
  const target=parts.at(-1)==='no-resolve'?parts.at(-2):parts.at(-1);
  if(!policies.has(target))fail();
  if(topology&&format==='shadowrocket'&&target!=='REJECT'){
   const gate=groups.get(target);
   if(gate?.length!==3||gate[0]!=='select'||gate[1]!=='REJECT'||target!=='核对两跳 · '+gate[2])fail();
  }
 }
}
