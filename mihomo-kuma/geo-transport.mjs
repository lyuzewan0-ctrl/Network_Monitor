import {verifiedCore} from './kernel-policy.mjs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {platform} from '../platform/index.mjs';
import {geoError,safeDetail} from './geo-errors.mjs';
import {startInstance} from './geo-instance.mjs';
import {loadSource,mergeProviderInventory} from './geo-source.mjs';

export const {tokenConfigured,loadToken}=platform;
export function routeMatches(connections,node,{port,host}){
  const matches=(connections?.connections??[]).filter(c=>Number(c.metadata?.sourcePort)===port&&
    ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(c.metadata?.sourceIP)&&
    c.metadata?.host===host&&Number(c.metadata?.destinationPort)===443&&c.metadata?.network==='tcp');
  // v1.19.29 Chain.Last() is chains[0], the final outbound, not a group or
  // an upstream dialer that merely happens to occur elsewhere in the chain.
  return matches.length===1&&matches[0].chains?.[0]===node.name;
}
export const IPPURE_URL='https://my.ippure.com/v1/info';
export function createRoutedJSON(get,{kernel='mihomo',guard=async()=>{},authorization=null,nodeLookup=name=>get('/proxies/'+encodeURIComponent(name)),onEvidence=()=>{},reputationOnly=false}={}){
  return async(node,address,headers={},enabled=()=>true)=>{
    const url=new URL(address);
    if(reputationOnly){
      if(address!==IPPURE_URL||Object.keys(headers).length)throw geoError('query_failed');
    }else if(url.protocol!=='https:'||!['api.ipify.org','api.ipinfo.io'].includes(url.hostname)||url.port||url.username||url.password)throw geoError('query_failed');
    await guard();
    const version=await get('/version');if(!verifiedCore(version,kernel))throw new Error('route_unverified');
    const before=await nodeLookup(node.name);
    if(before?.id!==node.id)throw new Error('route_unverified');
    const config=await get('/configs');const port=config['mixed-port']||config.port;
    if(!Number.isInteger(port)||port<=0||port>65535||!enabled())throw new Error('route_unverified');
    let connect,raw,secure,request,agent,phase='connect',timedOut=false;
    const fail=()=>{connect?.destroy();request?.destroy();secure?.destroy();raw?.destroy();agent?.destroy();};
    const timer=setTimeout(()=>{timedOut=true;connect?.destroy(geoError('request_timeout'));request?.destroy(geoError('request_timeout'));secure?.destroy(geoError('request_timeout'));raw?.destroy();},15000);
    try{
      raw=await new Promise((resolve,reject)=>{
        connect=http.request({host:'127.0.0.1',port,method:'CONNECT',path:url.hostname+':443',agent:false,
          headers:{Host:url.hostname+':443',...(authorization?{'Proxy-Authorization':authorization}:{})}});
        connect.once('response',res=>{res.resume();reject(geoError('proxy_connect'));});
        connect.once('connect',(res,socket,head)=>{if(res.statusCode!==200||head.length){socket.destroy();reject(new Error('route_unverified'));}else resolve(socket);});
        connect.once('error',reject);connect.end();
      });
      const localPort=raw.localPort;
      raw.on('error',()=>{});phase='tls';
      // TLS contains no API credential. Some listeners need the handshake to
      // finish dialing before the controller can expose the connection chain.
      secure=tls.connect({socket:raw,servername:url.hostname,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});
      await new Promise((resolve,reject)=>{secure.once('secureConnect',resolve);secure.once('error',reject);});
      secure.on('error',()=>{});phase='route';await guard();
      const connections=await get('/connections');
      if(!routeMatches(connections,node,{port:localPort,host:url.hostname})||!enabled())throw new Error('route_unverified');
      const connection=connections.connections.find(c=>Number(c.metadata?.sourcePort)===localPort);
      const evidence={version:1,coreVersion:version.version,node:node.name,isolatedId:node.id,connectionId:connection.id,
        sourceIP:connection.metadata.sourceIP,sourcePort:localPort,host:url.hostname,destinationPort:443,network:'tcp',
        chains:[...connection.chains],provedAt:Date.now(),tls:{authorized:secure.authorized===true,protocol:secure.getProtocol?.()??null,
          fingerprint256:secure.getPeerCertificate?.()?.fingerprint256??null},requestPath:url.pathname};
      agent=new https.Agent({keepAlive:false});agent.createConnection=()=>secure;
      phase='request';
      const data=await new Promise((resolve,reject)=>{
        request=https.get(url,{agent,headers:{Accept:'application/json',...headers}},res=>{
          if(reputationOnly&&res.statusCode!==200){
            const error=geoError([401,403].includes(res.statusCode)?'http_unauthorized':res.statusCode===429?'http_rate_limited':'http_error');
            error.retryAfter=res.headers['retry-after'];
            reject(error);res.destroy();return;
          }
          let size=0,body='';res.on('data',chunk=>{size+=chunk.length;if(size>32768)request.destroy(geoError('response_too_large'));else body+=chunk;});
          res.on('error',reject);res.on('aborted',()=>reject(geoError('query_failed')));res.on('end',()=>{if(res.statusCode!==200)return reject(geoError([401,403].includes(res.statusCode)?'http_unauthorized':res.statusCode===429?'http_rate_limited':'http_error'));
            try{resolve(JSON.parse(body));}catch{reject(geoError('invalid_response'));}});
        });request.once('error',reject);
      });
      const after=await nodeLookup(node.name);if(after?.id!==node.id)throw new Error('route_unverified');
      await guard();
      onEvidence({...evidence,completedAt:Date.now()});
      return data;
    }catch(e){const error=e.geoCode?e:geoError(timedOut?'request_timeout':e.message==='route_unverified'?'route_unverified':phase==='connect'?'proxy_connect':phase==='tls'?'tls_failed':'query_failed');
      if(safeDetail(e))error.detail=safeDetail(e);throw error;}
    finally{clearTimeout(timer);fail();}
  };
}

export async function createTargetSession(node,job){
  let source;try{source=await loadSource(node,job.profile);}catch(e){throw e.geoCode?e:geoError('config_unverified');}
  // This legacy path reproduces a live Verge provider and its exact native IDs.
  const core=await startInstance(source.config,{kernel:'mihomo'});
  try{
    const readProxies=async()=>mergeProviderInventory(await core.get('/proxies'),(await core.get('/providers/proxies')).providers??{}).proxies;
    const proxies=await readProxies();
    for(const d of source.dependencies){const p=proxies[d.name];
      if(!p||p.type!==d.type||(p['provider-name']??'')!==d.provider||(p['dialer-proxy']??'')!==d.dialer||(d.now&&p.now!==d.isolatedNow))throw geoError('config_unverified');
    }
    await source.guard();const isolated={...node,id:proxies[node.name].id};
    const evidence=[];
    return {evidence,diagnostics:core.diagnostics,lookupSelf:true,requestJSON:(_node,...args)=>createRoutedJSON(core.get,{kernel:core.kernel,guard:source.guard,authorization:core.authorization,
      onEvidence:proof=>evidence.push({...proof,profile:job.profile,targetId:node.id,sourceDigest:source.sourceDigest}),
      nodeLookup:async name=>(await readProxies())[name]})(isolated,...args),close:core.close};
  }catch(e){await core.close();throw e;}
}
