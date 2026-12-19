import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {isDeepStrictEqual,promisify} from 'node:util';
import {kernelBinary,verifyKernel} from './kernel-policy.mjs';
import {concordConfig,prepareConcordBytes} from './concord.mjs';
import {yaml} from './subscription-model.mjs';
const run=promisify(execFile);
const builtin=new Set(['DIRECT','REJECT','REJECT-DROP','PASS','COMPATIBLE','GLOBAL']);
function checkTarget(target){
 if(!['mihomo','concord'].includes(target))throw Error('EXPORT_INVALID_TARGET');
}

// Both pinned versions ignore this obsolete global field. Render the effective
// node settings before preview, hashing and validation, never only for -t.
export function adaptExport(config,target='mihomo'){
 checkTarget(target);
 if(!Object.hasOwn(config,'global-client-fingerprint'))return {config,notes:[]};
 return {config:concordConfig(config),notes:[{status:'已调整',field:'global-client-fingerprint',
  detail:'内核已移除全局指纹选项。将默认指纹写入使用 TLS 的节点，保留节点单独设置的指纹。'}]};
}

// A successful -t alone cannot guarantee that a dialer will resolve at runtime.
// Fixed paths require a direct front. Legacy free selection permits one selector
// consisting solely of direct fronts. The source validator also accepts unchained nodes.
function checkTopology(config,target){
 const invalid=()=>{throw Error('EXPORT_INVALID_TOPOLOGY');};
 const nodes=new Map(),groups=new Map();
 for(const [entries,map] of [[config.proxies??[],nodes],[config['proxy-groups']??[],groups]]){
  if(!Array.isArray(entries))invalid();
  for(const p of entries){
   if(typeof p?.name!=='string'||!p.name||builtin.has(p.name)||nodes.has(p.name)||groups.has(p.name))invalid();
   map.set(p.name,p);
  }
 }
 const front=name=>nodes.has(name)&&!nodes.get(name)['dialer-proxy'];
 for(const g of groups.values()){
  if(g['dialer-proxy']||g.use?.length||g['include-all']||g['include-all-proxies']||g['include-all-providers'])invalid();
  if(!Array.isArray(g.proxies)||!g.proxies.length||g.proxies.some(n=>!nodes.has(n)&&!groups.has(n)&&!builtin.has(n)))invalid();
  if(g.type==='smart'&&target!=='concord'||g.type!=='smart'&&g['policy-priority']!==undefined)invalid();
 }
 for(const node of nodes.values()){
  const via=node['dialer-proxy'];
  if(via===undefined||via===''||front(via))continue;
  const group=groups.get(via);
  if(group?.type!=='select'||!group.proxies.every(front))invalid();
 }
}

function reviewedBytes(config,raw){
 if(raw===undefined)return Buffer.from(yaml.stringify(config,{lineWidth:0}));
 // Reject stale, duplicate-key or differently serialized content that changes
 // the configuration. Validate precisely the bytes subsequently served.
 try{
  const bytes=Buffer.from(raw);
  const doc=yaml.parseDocument(new TextDecoder('utf-8',{fatal:true}).decode(bytes),
    {uniqueKeys:true,prettyErrors:false,logLevel:'silent'});
  if(!doc.errors.length&&!doc.warnings.length&&
     isDeepStrictEqual(doc.toJS({maxAliasCount:50}),JSON.parse(JSON.stringify(config))))return bytes;
 }catch{/* YAML diagnostics may contain credentials. */}
 throw Error('EXPORT_CONTENT_MISMATCH');
}

// v1.19.31 can download missing *or corrupt* GEO files during -t, even with
// auto-update disabled. A first pass substitutes URLs rejected by net/url
// before DNS. Let the parser request the files (including implicit DNS and
// sniffer dependencies), then check the original bytes with staged assets.
const geoFiles={geoip:['GeoIP.dat'],geosite:['GeoSite.dat'],mmdb:['geoip.metadb','Country.mmdb','geoip.db'],asn:['ASN.mmdb']};
const offlineURLs=Object.fromEntries(Object.keys(geoFiles).map(k=>[k,'%NM-OFFLINE-'+k]));
async function testMihomo(binary,dir,env,raw,offline=false){
 // -f - keeps the plaintext out of argv, logs and temporary files.
 const task=run(binary,['-t','-d',dir,'-f','-'],{cwd:dir,env,windowsHide:true,timeout:30000,maxBuffer:4*1024*1024});
 task.child.stdin.on('error',()=>{});
 task.child.stdin.end(raw);
 const {stdout,stderr,failed}=await task.catch(({stdout,stderr})=>({stdout,stderr,failed:true}));
 const output=stdout+'\n'+stderr;
 if(offline&&output.includes('invalid URL escape')){
  const asset=Object.keys(offlineURLs).find(k=>output.includes(offlineURLs[k]));
  if(asset)return asset;
 }
 if(failed||/\blevel=(error|fatal|panic)\b/i.test(output))throw Error('EXPORT_KERNEL_INCOMPATIBLE');
}

async function stageGeo(config,root,assetRoots,binary,dir,env){
 const offline=Buffer.from(JSON.stringify({...config,'geox-url':offlineURLs}));
 const tried=new Set();
 while(true){
  const needed=await testMihomo(binary,dir,env,offline,true);
  if(!needed)return;
  if(!assetRoots){
   assetRoots=[path.join(root,'runtime/kernel')];
   try{
    const binding=JSON.parse(await fs.readFile(path.join(path.dirname(root),'clash-chain.binding.json'),'utf8'));
    if(typeof binding.app_data_directory==='string')assetRoots.push(binding.app_data_directory);
   }catch{/* Optional local asset source. */}
  }
  let found=false;
  search:for(const folder of assetRoots)for(const name of geoFiles[needed]){
   const file=path.join(folder,name);
   if(tried.has(file))continue;
   tried.add(file);
   try{await fs.copyFile(file,path.join(dir,name));found=true;break search;}
   catch(e){if(e.code!=='ENOENT')throw e;}
  }
  if(!found)throw Error('EXPORT_GEO_DATA_MISSING');
 }
}

async function testKernel(target,binary,dir,env,raw){
 try{
  if(target==='concord'){
   const release=await prepareConcordBytes(binary,dir,raw,env,30000);
   await release();
  }else await testMihomo(binary,dir,env,raw);
 }catch{/* execFile errors contain raw stdout/stderr and may expose secrets. */
  throw Error('EXPORT_KERNEL_INCOMPATIBLE');
 }
}

export async function validateExport(config,root,{target='mihomo',binary,assetRoots,raw}={}){
 checkTarget(target);
 // Snapshot before asynchronous work so the offline and final passes cannot diverge.
 config=structuredClone(config);
 const bytes=reviewedBytes(config,raw);
 checkTopology(config,target);
 binary??=kernelBinary(target);
 if(!await verifyKernel(binary,target).catch(()=>false))throw Error('EXPORT_CORE_BINARY_INVALID');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chain-export-validation-'));
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/(^CLASH_|^MIHOMO_|^CONCORD_|proxy)/i.test(k)));
 try{
  if(target==='mihomo')await stageGeo(config,root,assetRoots,binary,dir,env);
  await testKernel(target,binary,dir,env,bytes);
 }finally{await fs.rm(dir,{recursive:true,force:true,maxRetries:3});}
}
