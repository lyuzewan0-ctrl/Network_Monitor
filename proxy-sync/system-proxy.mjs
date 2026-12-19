import {platform} from '../platform/index.mjs';
export const {readSystemProxy}=platform;

export function proxyFor(state,target,protocol='http') {
  // PAC requires its own resolver. Never silently report a direct connection as PAC.
  if(state.pac)throw Error('PROXY_PAC_UNSUPPORTED');
  if(!state.enabled)return null;
  const scheme=new URL(target).protocol.slice(0,-1);
  const parts=state.server.split(';').map(s=>s.trim()).filter(Boolean);
  const entry=parts.find(s=>s.toLowerCase().startsWith(scheme+'='))?.slice(scheme.length+1)
    ??parts.find(s=>!s.includes('='));
  if(!entry)throw Error('PROXY_PROTOCOL_UNCONFIGURED');
  let url;
  try{url=new URL(entry.includes('://')?entry:protocol+'://'+entry);}catch{throw Error('PROXY_INVALID');}
  if(!['http:','https:','socks:','socks4:','socks5:','socks5h:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'&&url.pathname!==''||url.search||url.hash)throw Error('PROXY_INVALID');
  return url.href;
}
