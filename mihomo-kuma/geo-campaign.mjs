import {isIP} from 'node:net';
// Keep the first claim in its existing slot for upgrades and service health checks.
export const runningClaims=g=>g.claim?[g.claim,...(g.extraClaims??[])]:[];
export const checkingExit=(g,key)=>runningClaims(g).some(job=>job.key===key);
export function campaignAllows(g,key,now){
 const c=g.campaign;if(!c||c.status==='completed')return true;
 return c.status==='active'&&now<c.deadline&&now<c.leaseUntil&&c.nodes.some(n=>n.key===key)&&
   (c.attempts[key]??[]).length<c.maxAttempts;
}
export function provenResult(node,result,now=Date.now()){
 const v=result?.valid,e=v?.evidence;
 return Boolean(v&&isIP(v.ip)&&/^[A-Z]{2}$/.test(v.region)&&now-v.verifiedAt<7*86400000&&
   result.observedIP===v.ip&&!result.error&&Array.isArray(e)&&e.length&&e.every(p=>p.version===1&&p.node===node.name&&
     p.chains?.[0]===node.name&&p.network==='tcp'&&p.destinationPort===443&&p.sourcePort>0&&
     ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(p.sourceIP)&&p.tls?.authorized===true&&p.tls.fingerprint256&&
     p.profile===node.profile&&p.targetId===node.id&&p.sourceDigest&&p.provedAt<=p.completedAt&&p.completedAt<=v.verifiedAt)&&
   e.some(p=>p.host==='api.ipify.org'||p.host==='api.ipinfo.io'&&p.requestPath==='/lite/me'));
}
export function campaignReport(g,now=Date.now()){
 const c=g.campaign;if(!c)return null;
 const rows=c.nodes.map(n=>{const r=g.results[n.key]??{},a=c.attempts[n.key]??[];
   const proven=provenResult({...n,profile:c.profile},r,now),old=c.history[n.key]?.valid;
   return {key:n.key,name:n.name,type:n.type,reachable:c.reachable.includes(n.key),attempts:a.length,
     queued:g.jobs.includes(n.key),running:checkingExit(g,n.key),proven,
     oldHistory:Boolean(old),currentSuccess:proven&&r.valid.verifiedAt>=c.startedAt,
     error:r.error??null,detail:r.failure?.detail??null,operation:r.failure?.operation??null,
     result:r.valid??null,finishedAt:r.finishedAt??null,lastAttemptAt:r.lastAttemptAt??null,
     attemptsLog:a,currentFailure:a.at(-1)?.status==='failed'?a.at(-1).failure??{code:a.at(-1).error}:null};});
 const summarize=ns=>({total:ns.length,success:ns.filter(n=>n.proven).length,rate:ns.length?ns.filter(n=>n.proven).length/ns.length:null,
   currentSuccess:ns.filter(n=>n.currentSuccess).length,oldHistory:ns.filter(n=>n.oldHistory).length,
   queued:ns.filter(n=>n.queued).length,running:ns.filter(n=>n.running).length,
   unattempted:ns.filter(n=>!n.attempts).length,
   failures:Object.fromEntries(Object.entries(Object.groupBy(ns.filter(n=>n.error),n=>[n.error,n.detail,n.operation].filter(Boolean).join('/'))).map(([k,v])=>[k,v.length])),
   currentFailures:Object.fromEntries(Object.entries(Object.groupBy(ns.filter(n=>n.currentFailure),n=>[n.currentFailure.code,n.currentFailure.detail,n.currentFailure.operation].filter(Boolean).join('/'))).map(([k,v])=>[k,v.length])),
   legacyFailureCount:ns.filter(n=>n.error&&n.lastAttemptAt<c.startedAt).length});
 const overall=summarize(rows),reachable=summarize(rows.filter(n=>n.reachable));
 return {id:c.id,startedAt:c.startedAt,deadline:c.deadline,leaseUntil:c.leaseUntil,status:c.status,
   executionAllowed:c.status==='active'&&now<c.deadline&&now<c.leaseUntil,maxAttempts:c.maxAttempts,
   overall,reachable,protocols:Object.fromEntries(Object.entries(Object.groupBy(rows,n=>n.type)).map(([k,v])=>[k,{...summarize(v),reachable:summarize(v.filter(n=>n.reachable))}])),
   passed:overall.total===132&&overall.rate>=0.8&&reachable.total>0&&reachable.rate>=0.9,rows};
}
