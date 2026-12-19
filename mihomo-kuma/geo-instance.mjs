import {concordResponse,checkConcordInventory} from './concord.mjs';
import {verifiedProbeCore,PROBE_KERNEL,kernelBinary,verifyKernel} from './kernel-policy.mjs';
import {fork} from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {geoError,safeCoreDetails} from './geo-errors.mjs';

async function freePort(){const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
export async function startInstance(config,{kernel=PROBE_KERNEL,binary=kernelBinary(kernel),persistent=false,interfaceName}={}){
  if(!await verifyKernel(binary,kernel).catch(()=>false))throw Object.assign(geoError('core_binary'),{safeCode:'PROBE_BINARY_INVALID'});
  const concord=kernel==='concord',instance=randomBytes(16).toString('hex');
  const port=await freePort();let controller=await freePort();while(controller===port)controller=await freePort();
  const secret=randomBytes(32).toString('hex'),password=randomBytes(32).toString('hex');
  const child=fork(new URL('./geo-child.mjs',import.meta.url),[],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
  let failed=false,pid=null,released=false,failure;const diagnostics=[];child.on('error',()=>{failed=true;});child.on('exit',()=>{failed=true;});
  child.on('message',m=>{if(m.error){failed=true;failure=m.error;}if(m.released)released=true;if(m.pid)pid=m.pid;for(const d of safeCoreDetails([m.diagnostic]))if(!diagnostics.includes(d))diagnostics.push(d);});
  const request=(route,timeout=2000)=>new Promise((resolve,reject)=>{
    const req=http.get({host:'127.0.0.1',port:controller,path:route,agent:false,headers:{Authorization:'Bearer '+secret}},res=>{
      let body='',size=0;res.on('data',d=>{size+=d.length;if(size>4*1024*1024)req.destroy();else body+=d;});
      res.on('error',()=>reject(Object.assign(geoError('instance_start'),{safeCode:'API_UNAVAILABLE'})));res.on('end',()=>{try{if(res.statusCode!==200)return reject(Object.assign(geoError('query_failed'),{safeCode:'API_HTTP_'+res.statusCode}));resolve(JSON.parse(body));}catch{reject(geoError('instance_start'));}});
    });req.setTimeout(timeout,()=>req.destroy());req.on('error',()=>reject(Object.assign(geoError('instance_start'),{safeCode:'API_UNAVAILABLE'})));
  });
  const get=concord?async (route,timeout)=>concordResponse(route,await request(route,timeout),instance):request;
  const close=async()=>{if(child.connected)child.disconnect();if(child.exitCode===null)await new Promise(r=>{child.once('exit',r);setTimeout(r,2500).unref();});};
  if (interfaceName) {
    // Inline node options take precedence over Mihomo's global interface.
    config = { ...config, 'interface-name': interfaceName,
      proxies: config.proxies?.map(proxy => ({ ...proxy, 'interface-name': interfaceName })) };
  }
  child.send({kernel,binary,persistent,config:{...config,'mixed-port':port,'external-controller':`127.0.0.1:${controller}`,secret,authentication:['geo:'+password]}});
  try{
    const end=Date.now()+8000;let ready=false,version=null;
    while(Date.now()<end){
      if(failed)throw Object.assign(geoError('instance_start'),{safeCode:failure==='CONCORD_CONFIG_WARNING'?failure:'CORE_START_FAILED'});
      if(pid)try{const v=await get('/version');if(!verifiedProbeCore(v,kernel))throw geoError('core_version');version=v.version;ready=true;break;}catch(e){if(e.geoCode==='core_version')throw e;}await sleep(80);}
    if(!ready)throw geoError('instance_timeout');
    if(concord){
      child.send({loaded:true});
      while(!released&&!failed&&Date.now()<end)await sleep(20);
      if(!released||failed)throw geoError('instance_start');
      checkConcordInventory(config,await get('/proxies'));
    }
    if (interfaceName && (await get('/configs'))['interface-name'] !== interfaceName) {
      throw Object.assign(geoError('route_unverified'), {safeCode:'PROBE_INTERFACE_UNVERIFIED'});
    }
    return {kernel,get,port,version,diagnostics,authorization:'Basic '+Buffer.from('geo:'+password).toString('base64'),close,get pid(){return pid;}};
  }catch(e){await close();throw e;}
}
