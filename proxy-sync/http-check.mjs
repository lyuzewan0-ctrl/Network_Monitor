import http from 'node:http';
import https from 'node:https';
import {performance} from 'node:perf_hooks';
import {HttpProxyAgent} from 'http-proxy-agent';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {SocksProxyAgent} from 'socks-proxy-agent';

export const accepted=(code,ranges)=>ranges.some(value=>{
  const [a,b=a]=String(value).split('-').map(Number);return code>=a&&code<=b;
});

export async function checkHttp(target,{proxy=null,signal}={}) {
  const start=performance.now();
  const deadline=AbortSignal.timeout(target.timeoutMs);
  const abort=signal?AbortSignal.any([signal,deadline]):deadline;
  let address=new URL(target.url),redirects=0;
  try {
    while(true){
      const agent=!proxy?false:proxy.startsWith('socks')?new SocksProxyAgent(proxy):
        address.protocol==='https:'?new HttpsProxyAgent(proxy):new HttpProxyAgent(proxy);
      let result;
      try{
        result=await new Promise((resolve,reject)=>{
          const req=(address.protocol==='https:'?https:http).request(address,{agent,method:'GET',signal:abort,
            headers:{'User-Agent':'Network-Monitor','Accept-Encoding':'identity'}},res=>{
            // Headers suffice for a status check; do not buffer or download arbitrary bodies.
            const response={status:res.statusCode,location:res.headers.location};res.destroy();resolve(response);
          });
          req.on('error',reject);req.end();
        });
      }finally{agent&&agent.destroy();}
      if([301,302,303,307,308].includes(result.status)&&result.location&&target.maxRedirects>0){
        if(redirects++>=target.maxRedirects)return {up:false,code:'TOO_MANY_REDIRECTS',httpStatus:result.status};
        const next=new URL(result.location,address);
        if(!['http:','https:'].includes(next.protocol)||next.username||next.password||address.protocol==='https:'&&next.protocol!=='https:')return {up:false,code:'REDIRECT_REJECTED',httpStatus:result.status};
        address=next;continue;
      }
      const up=accepted(result.status,target.acceptedStatus);
      return {up,code:up?'HTTP_OK':'HTTP_STATUS',httpStatus:result.status,ping:Math.round(performance.now()-start)};
    }
  }catch{
    return {up:false,code:signal?.aborted?'CANCELLED':deadline.aborted?'HTTP_TIMEOUT':'HTTP_NETWORK',ping:null};
  }
}
