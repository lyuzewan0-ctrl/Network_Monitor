import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {once} from 'node:events';
import {ROOT} from './local.mjs';
import {digest} from './core.mjs';
import {ordinaryConfig} from './unified-catalog.mjs';
import {alias,buildChainConfig} from './chain-transport.mjs';
import {libraryVault} from './subscription-manager.mjs';
import {startInstance} from './geo-instance.mjs';
import {routeMatches} from './geo-transport.mjs';
import {readProbeInterface,confirmProbeInterface} from './probe-interface.mjs';
import {readProbeKernel} from './probe-choice.mjs';
import {StabilityStore} from './stability-store.mjs';
import {ChainStore} from './chain-store.mjs';
import {activeRules,proofAllowed} from './manual-exclusions.mjs';
import {check,MiB} from './quality-model.mjs';

export async function loadCandidates(reports,scope='all'){
  const options={window:'24h',table:true};
  const rows=[];
  function add(n,kind,region){
    const {key,name,configVersion,frontKey,backKey,batchId,sourceId,sourceIds,nodeKeys,p95,samples,riskScore}=n;
    rows.push({sourceName:n.sourceName,backSourceId:n.backSourceId,observationVersion:n.observationVersion,observationVersions:n.observationVersions,id:kind+':'+key,kind,key,name,configVersion,frontKey,backKey,batchId,sourceId,sourceIds,nodeKeys,
      region,p95,samples,riskScore,online:n.currentState==='success',excluded:n.exclusionActive});
  }
  if(scope!=='chain'){
    const r=await reports.get('analysis',options);
    for(const n of [...r.ranked,...r.insufficient])add(n,'ordinary',n.effectiveRegion??n.region);
  }
  if(scope!=='ordinary'){
    const r=await reports.get('chain',options);
    for(const n of r?.ranking?.targets??[]){
      if(!n.backKey)continue;
      const exit=r.exits.find(e=>e.key===n.key&&e.version===n.configVersion&&!e.manualExcluded);
      add(n,'chain',exit?.region??null);
    }
  }
  return rows;
}

export function onlineCheck(store,now){
  const producer=store.meta('producer');
  if(producer?.state!=='running'||!(now-producer.heartbeat<70000))return ()=>false;
  const latest=store.db.prepare(`SELECT kind,admitted,config_version FROM records r
    LEFT JOIN record_versions v ON r.id=v.id WHERE node_key=? AND detected_at>? AND detected_at<=?
    AND (admitted=1 OR exclusion IS NOT NULL) ORDER BY detected_at DESC,r.id DESC LIMIT 1`);
  return n=>{
    const row=latest.get(n.key,now-90000,now);
    return row?.admitted&&row.kind==='success'&&row.config_version===n.configVersion;
  };
}

// Recheck membership and exclusions at dispatch and commit, even during long queues.
export function guard(n,since,checkExit){
  const now=Date.now(),ordinary=new StabilityStore(undefined,{readOnly:true});
  let chain;
  try{
    check(proofAllowed(activeRules(ordinary),n,since,now),'EXCLUDED');
    if(n.kind==='chain'){
      chain=new ChainStore(undefined,{readOnly:true});
      check(chain.meta('chain')?.batchId===n.batchId,'TARGET_CHANGED');
    }else check(ordinary.db.prepare('SELECT active FROM nodes WHERE key=?').get(n.key)?.active,'TARGET_CHANGED');
    check(onlineCheck(chain??ordinary,now)(n),'STALE');
    checkExit?.(ordinary,chain,now);
  }finally{chain?.close();ordinary.close();}
}

export async function preparePath(n,data){
  const sources=Object.values(data.sources).filter(s=>s.enabled);
  const fronts=sources.filter(s=>s.kind==='front');
  if(n.kind==='ordinary'){
    const source=fronts.find(s=>s.nodes.some(v=>v.key===n.key));
    const node=source?.nodes.find(v=>v.key===n.key&&!v.migrationOnly);
    check(node&&node.configVersion===n.configVersion,'TARGET_CHANGED');
    const config=ordinaryConfig(source,[node]),name='n-'+node.key;
    config.rules=['MATCH,'+name];
    return {config,name};
  }
  const front=fronts.flatMap(s=>s.nodes).find(v=>(v.chainKey??v.key)===n.frontKey);
  const back=sources.filter(s=>s.kind==='back').flatMap(s=>s.nodes).find(v=>v.key===n.backKey);
  check(front&&back&&digest([front.chainVersion??front.configVersion,back.configVersion])===n.configVersion,'TARGET_CHANGED');
  const prepared=await buildChainConfig([n],{data:{dns:data.chain?.dns},
    front:()=>({key:n.frontKey,config:front.chainConfig??front.config}),back:()=>back});
  return {config:prepared.config,name:alias(n),port:prepared.ports.get(n.key),authorization:prepared.authorization};
}

// Authenticate the loopback tunnel and verify the selected outbound before GET.
// The connection deadline is separate from the download timer (GET to last byte).
export async function download(core,path,c,signal){
  const url=new URL(c.url),cap=Math.floor(c.sampleMiB*MiB),host=url.hostname;
  const port=path.port??core.port,authorization=path.authorization??core.authorization;
  let connect,raw,secure,agent,req,tunnelStatus,bytes=0,start,phase='LOCAL_CONNECT';
  const stop=()=>{req?.destroy();secure?.destroy();raw?.destroy();connect?.destroy();agent?.destroy();};
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  deadline.addEventListener('abort',stop,{once:true});
  try{
    deadline.throwIfAborted();
    connect=http.request({host:'127.0.0.1',port,agent:false,method:'CONNECT',path:host+':443',
      headers:{Host:host+':443','Proxy-Authorization':authorization}});
    // A local socket failure says nothing about the selected node. Once
    // connected, the tunnel has its own deadline and response status.
    connect.once('socket',socket=>socket.once('connect',()=>{phase='CONNECT';}));
    connect.end();
    const [response,socket,head]=await once(connect,'connect',{signal:deadline});
    tunnelStatus=response.statusCode;
    raw=socket;raw.on('error',()=>{});
    check(![400,401,403,407].includes(response.statusCode)&&!head.length,'CORE');
    check(response.statusCode===200,'CONNECT');
    const localPort=raw.localPort;
    phase='TLS';
    secure=tls.connect({socket:raw,servername:host,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});
    secure.on('error',()=>{});
    await once(secure,'secureConnect',{signal:deadline});
    phase='ROUTE';
    check(secure.authorized&&routeMatches(await core.get('/connections'),{name:path.name},{port:localPort,host}),'ROUTE');
    deadline.throwIfAborted();
    deadline.removeEventListener('abort',stop);
    agent=new https.Agent({keepAlive:false});agent.createConnection=()=>secure;
    phase='NETWORK';
    start=performance.now();
    return await new Promise(resolve=>{
      let done=false;
      function finish(reason,valid=false){
        if(done)return;done=true;
        clearTimeout(timer);signal.removeEventListener('abort',cancel);
        const elapsed=Math.max(1,performance.now()-start);
        resolve({bytes,elapsed,reason,mbps:valid&&bytes?bytes*8/elapsed/1000:null});
        stop();
      }
      const timer=setTimeout(()=>finish(bytes?'DURATION':'TIMEOUT',true),c.seconds*1000);
      const cancel=()=>finish('CANCELLED');
      signal.addEventListener('abort',cancel,{once:true});
      req=https.get(url,{agent,headers:{Range:'bytes=0-'+(cap-1),'Accept-Encoding':'identity','Cache-Control':'no-cache'}},res=>{
        res.on('error',()=>finish('NETWORK'));
        if(![200,206].includes(res.statusCode))return finish('HTTP_'+res.statusCode);
        if((res.headers['content-encoding']??'identity')!=='identity'||/text\/html|application\/json/i.test(res.headers['content-type']??''))return finish('CONTENT');
        res.on('data',chunk=>{
          if(done)return;
          bytes=Math.min(cap,bytes+chunk.length);
          if(bytes===cap)finish('LIMIT',true);
        });
        res.on('end',()=>finish(bytes?'EOF':'EMPTY',true));
        res.on('aborted',()=>finish('NETWORK'));
      });
      req.on('error',()=>finish('NETWORK'));
    });
  }catch(e){
    const detail=tunnelStatus&&tunnelStatus!==200?'CONNECT_'+tunnelStatus:
      /^[A-Z0-9_]+$/.test(e.code)?e.code:null;
    const cert=phase==='TLS'&&/CERT|SELF_SIGNED|VERIFY_LEAF|UNABLE_TO_GET_ISSUER/.test(detail);
    return {bytes,detail,reason:signal.aborted?'CANCELLED':phase==='ROUTE'||phase==='LOCAL_CONNECT'?phase:
      deadline.aborted?'TIMEOUT':cert?'CERTIFICATE':e.qualityCode??phase};
  }finally{deadline.removeEventListener('abort',stop);stop();}
}

export async function measure(n,c,signal){
  const since=Date.now();
  let core,result={bytes:0};
  try{
    guard(n,since);
    const route=await readProbeInterface(),kernel=await readProbeKernel(ROOT);
    const path=await preparePath(n,await libraryVault(ROOT).read());
    signal.throwIfAborted();
    core=await startInstance(path.config,{kernel,interfaceName:route.name});
    const live=(await core.get('/proxies')).proxies;
    check(path.config.proxies.every(p=>live[p.name]?.id),'INVENTORY');
    guard(n,since);
    result=await download(core,path,c,signal);
    await confirmProbeInterface(route);
    guard(n,since);
    return result;
  }catch(e){
    return {...result,detail:result.reason??result.detail,mbps:null,reason:signal.aborted?'CANCELLED':e.qualityCode??
      (/^PROBE_[A-Z_]+$/.test(e.safeCode)?e.safeCode:'CORE')};
  }finally{await core?.close();}
}
