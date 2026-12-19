import https from 'node:https';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {platform} from '../platform/index.mjs';
import {SyncError,check,checkedURL} from './subscriptions.mjs';

export async function proxyAgent(url, env = process.env, adapter = platform) {
  const bypass = (env.NO_PROXY || env.no_proxy || '').split(',').map(x => x.trim()).filter(Boolean);
  if (bypass.some(x => x === '*' || url.hostname === x.replace(/^\./, '') || url.hostname.endsWith(x.startsWith('.') ? x : `.${x}`))) return undefined;
  let proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  if (!proxy) {
    const settings = await adapter.readSystemProxy();
    check(!settings.pac, 'PROXY_PAC');
    if (settings.enabled) {
      const parts = settings.server.split(';');
      proxy = parts.find(x => x.startsWith('https='))?.slice(6) ||
        parts.find(x => x.startsWith('http='))?.slice(5) || parts.find(x => !x.includes('='));
      check(proxy, 'PROXY_UNSUPPORTED');
    }
  }
  if (!proxy) return undefined;
  if (!proxy.includes('://')) proxy = 'http://' + proxy;
  check(['http:', 'https:'].includes(new URL(proxy).protocol), 'PROXY_UNSUPPORTED');
  return new HttpsProxyAgent(proxy);
}

// Fixed HTTPS origins only; no redirects carrying the subscription token.
export async function download(url, limit = 5 * 1024 * 1024) {
  const agent = await proxyAgent(url);
  return new Promise((resolve, reject) => {
    const request = https.get(url, { agent, headers: { 'User-Agent': 'mihomo', 'Accept-Encoding': 'identity' } }, response => {
      if (response.statusCode !== 200) {
        response.resume(); reject(new SyncError('DOWNLOAD_HTTP')); return;
      }
      const chunks = []; let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > limit) request.destroy(new SyncError('DOWNLOAD_SIZE'));
        else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks)));
      response.on('error', () => reject(new SyncError('DOWNLOAD_NETWORK')));
    });
    const timer = setTimeout(() => request.destroy(new SyncError('DOWNLOAD_TIMEOUT')), 25000);
    request.on('close', () => { clearTimeout(timer); agent?.destroy(); });
    request.on('error', e => reject(e instanceof SyncError ? e : new SyncError('DOWNLOAD_NETWORK')));
  });
}

// Deliberately independent of the desktop client's proxy and cache. URLs and
// remote error text never enter logs or public responses.
export const webshareListURL='https://proxy.webshare.io/api/v2/proxy/list/?mode=direct';
export function downloadIndependent(url,redirects=0,agent=false,webshareToken){return new Promise((resolve,reject)=>{
 const u=checkedURL(String(url));let done=false;
 const headers={'User-Agent':'clash-verge/v2.4.2','Accept-Encoding':'identity'};
 if(webshareToken!==undefined){
  if(u.origin+u.pathname!==webshareListURL.split('?')[0]||typeof webshareToken!=='string'||!/^[a-zA-Z0-9_-]{20,128}$/.test(webshareToken))throw Error('SUBSCRIPTION_WEBSHARE_AUTH');
  headers.Authorization='Token '+webshareToken;
  headers.Accept='application/json';
 }
 const req=https.get(u,{agent,headers,...webshareToken!==undefined?{rejectUnauthorized:true}:{}},res=>{
  if(webshareToken!==undefined&&res.statusCode>=300&&res.statusCode<500){res.resume();return finish(Object.assign(Error('SUBSCRIPTION_WEBSHARE_HTTP'),{statusCode:res.statusCode}));}
  if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){res.resume();if(redirects>=3)return finish(Error('DOWNLOAD_REDIRECT'));let next;try{next=checkedURL(new URL(res.headers.location,u).href);}catch{return finish(Error('DOWNLOAD_REDIRECT'));}downloadIndependent(next,redirects+1,agent).then(b=>finish(null,b),e=>finish(e));return;}
  if(res.statusCode!==200){res.resume();return finish(Object.assign(Error('DOWNLOAD_HTTP'),{statusCode:res.statusCode}));}
  if(Number(res.headers['content-length'])>5*1024*1024){req.destroy();return finish(Error('DOWNLOAD_SIZE'));}
  let size=0;const chunks=[];res.on('data',b=>{size+=b.length;if(size>5*1024*1024){finish(Error('DOWNLOAD_SIZE'));req.destroy();}else chunks.push(b);});res.on('end',()=>finish(null,Buffer.concat(chunks)));res.on('error',()=>finish(Error('DOWNLOAD_NETWORK')));
 });const timer=setTimeout(()=>{finish(Error('DOWNLOAD_TIMEOUT'));req.destroy();},25000);
 function finish(e,b){if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(b);}
 req.on('error',()=>finish(Error('DOWNLOAD_NETWORK')));
 });}
