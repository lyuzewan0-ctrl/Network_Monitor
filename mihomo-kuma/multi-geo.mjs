import {startInstance} from './geo-instance.mjs';
import {isolatedConfig} from './source-catalog.mjs';
import {mergeProviderInventory} from './geo-source.mjs';
import {createRoutedJSON} from './geo-transport.mjs';
import {lookup} from 'node:dns/promises';
import {confirmProbeInterface} from './probe-interface.mjs';
export async function openMultiSession(catalog,node){
 const entry=catalog.entries[node.sourceId];if(!entry)throw new Error('config_unverified');
 await catalog.guard(node);
 const route=catalog.probeInterface;
 if(route)await confirmProbeInterface(route);
 const core=await startInstance(isolatedConfig(entry.doc,node.coreName??node.name),{kernel:catalog.kernel,interfaceName:route?.name});
 try{
  const read=async()=>mergeProviderInventory(await core.get('/proxies'),(await core.get('/providers/proxies')).providers??{}).proxies;
  const p=(await read())[node.coreName??node.name];if(!p)throw new Error('config_unverified');
  const isolated={...node,name:node.coreName??node.name,id:p.id},evidence=[];
  let resolvedAddresses=[];if(!route)try{resolvedAddresses=await lookup(node.entryAddress,{all:true});}catch{}
  const request=createRoutedJSON(core.get,{
   kernel:core.kernel,authorization:core.authorization,guard:()=>catalog.guard(node),nodeLookup:async name=>(await read())[name],
   onEvidence:proof=>evidence.push({...proof,profile:node.sourceId,targetId:node.id,sourceDigest:entry.hash,configVersion:node.configVersion,
    sourceId:node.sourceId,entryAddress:node.entryAddress,resolvedAddresses,dnsEvidence:route?'probe-interface':'system-resolution-reference-only'})});
  return {evidence,diagnostics:core.diagnostics,lookupSelf:true,close:core.close,requestJSON:async(_node,...args)=>{
    const result=await request(isolated,...args);
    if(route)await confirmProbeInterface(route);
    return result;
  }};
 }catch(e){await core.close();throw e;}
}
