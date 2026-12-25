import {ProbeCoordinator} from './probe-coordinator.mjs';
import {currentRules} from './rule-store.mjs';
import {config} from '../network-monitor.config.cjs';
import {createHash} from 'node:crypto';
import {createReportService} from './report-runtime.mjs';
import {historyReport} from './report-history.mjs';
import {subscriptionHistory} from './subscription-history.mjs';
import {exclusionRequest} from './exclusion-api.mjs';
import {collectionHealth} from './collection-health.mjs';
import {connectivityReport} from './connectivity-api.mjs';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { StabilityStore, DB_FILE } from './stability-store.mjs';
import { snapshot, csv, WINDOWS } from './stability-analysis.mjs';
import {poolRequest,poolHistory,poolDownloads} from './pool-management.mjs';
import { Rotation } from './rotation.mjs';
import { Geolocation } from './geolocation.mjs';
import {campaignReport} from './geo-campaign.mjs';
import { createTargetSession, loadToken, tokenConfigured } from './geo-transport.mjs';
import {SourceCatalog} from './source-catalog.mjs';
import {openMultiSession} from './multi-geo.mjs';
import {ROOT} from './local.mjs';
import {chainCapacityPreview,chainReport,chainSettings,chainCSV} from './chain-api.mjs';
import {subscriptionRequest} from './subscription-api.mjs';
import {ruleRequest} from './rule-api.mjs';
import {activeRules as downloadExclusions} from './manual-exclusions.mjs';
import {QualityStore} from './quality-store.mjs';
import {QualityService,qualityRequest} from './quality-service.mjs';
import {ReputationService,reputationRequest} from './reputation.mjs';

import {clients,filenameFor} from './export-clients.mjs';
export const PORT = config.ports.web;
const assets = new Map([['/', ['index.html','text/html; charset=utf-8']], ['/app.js',['app.js','text/javascript; charset=utf-8']], ['/style.css',['style.css','text/css; charset=utf-8']]]);
for(const file of ['i18n','en','zh-CN','legacy-filter','report-labels'])
 assets.set('/'+file+'.mjs',[file+'.mjs','text/javascript; charset=utf-8']);
assets.set('/i18n.css',['i18n.css','text/css; charset=utf-8']);
assets.set('/connectivity',['connectivity.html','text/html; charset=utf-8']);
assets.set('/connectivity.js',['connectivity.js','text/javascript; charset=utf-8']);
assets.set('/geo-picker.js',['geo-picker.js','text/javascript; charset=utf-8']);
assets.set('/chain',['chain.html','text/html; charset=utf-8']);
assets.set('/chain.js',['chain.js','text/javascript; charset=utf-8']);
assets.set('/chain.css',['chain.css','text/css; charset=utf-8']);
assets.set('/subscriptions',['subscriptions.html','text/html; charset=utf-8']);
assets.set('/subscriptions.js',['subscriptions.js','text/javascript; charset=utf-8']);
for(const route of ['/','/chain','/subscriptions','/history'])assets.set(route,['workspace.html','text/html; charset=utf-8']);
for(const file of ['node-filter','filter-editor','selection-tree','selection-editor'])
 assets.set('/'+file+'.mjs',[file+'.mjs','text/javascript; charset=utf-8']);
assets.set('/pool-draft.mjs',['pool-draft.mjs','text/javascript; charset=utf-8']);
assets.set('/pool-insights.mjs',['pool-insights.mjs','text/javascript; charset=utf-8']);
assets.set('/pool.mjs',['pool.mjs','text/javascript; charset=utf-8']);
assets.set('/pool.css',['pool.css','text/css; charset=utf-8']);
assets.set('/presentation.mjs',['presentation.mjs','text/javascript; charset=utf-8']);
assets.set('/subscription-comparison.mjs',['subscription-comparison.mjs','text/javascript; charset=utf-8']);
assets.set('/view-refresh.mjs',['view-refresh.mjs','text/javascript; charset=utf-8']);
assets.set('/tree-plan.mjs',['tree-plan.mjs','text/javascript; charset=utf-8']);
assets.set('/tree-ui.mjs',['tree-ui.mjs','text/javascript; charset=utf-8']);
assets.set('/workspace.js',['workspace.js','text/javascript; charset=utf-8']);
assets.set('/workspace.css',['workspace.css','text/css; charset=utf-8']);
assets.set('/quality',['quality.html','text/html; charset=utf-8']);
assets.set('/rules',['rules.html','text/html; charset=utf-8']);
assets.set('/rules.js',['rules.js','text/javascript; charset=utf-8']);
assets.set('/rules.css',['rules.css','text/css; charset=utf-8']);
assets.set('/quality.js',['quality.js','text/javascript; charset=utf-8']);
assets.set('/quality.css',['quality.css','text/css; charset=utf-8']);
assets.set('/chain-export',['export.html','text/html; charset=utf-8']);
assets.set('/ordinary-editor.mjs',['ordinary-editor.mjs','text/javascript; charset=utf-8']);
assets.set('/export-tools.mjs',['export-tools.mjs','text/javascript; charset=utf-8']);
assets.set('/publish.mjs',['publish.mjs','text/javascript; charset=utf-8']);
assets.set('/export.js',['export.js','text/javascript; charset=utf-8']);
assets.set('/export.css',['export.css','text/css; charset=utf-8']);
for(const [url,file,type]of [['/exclusions','exclusions.html','text/html'],['/exclusions.js','exclusions.js','text/javascript'],['/exclusions.css','exclusions.css','text/css']])assets.set(url,[file,type+'; charset=utf-8']);
export function createServer(store,{subscriptionClient=subscriptionRequest,chainReader=chainReport,poolChainFile,reports=null,readOnly=false,quality=null}={}) {
  const rotation=new Rotation(store,{readOnly});
  const geo=new Geolocation(store);
  const sources=new SourceCatalog({store,root:ROOT});
  let cache = new Map();
  const invalidate=()=>{cache.clear();reports?.invalidate();};
  const server=http.createServer(async (req,res) => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" };
    const send = (status, body, extra = {}) => { if(res.destroyed)return;res.writeHead(status, {...headers,...extra}); res.end(body); };
    const readReport=(kind,options)=>{
      const controller=new AbortController();
      res.once('close',()=>{if(!res.writableFinished)controller.abort();});
      return reports.get(kind,options,controller.signal);
    };
    if (!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host || '') ||
      (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) || req.headers['sec-fetch-site'] === 'cross-site') return send(403,'LOOPBACK_ONLY');
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if(req.method==='GET'&&url.pathname==='/api/connectivity')return send(200,JSON.stringify(await connectivityReport(url)),{'Content-Type':'application/json; charset=utf-8'});
      if(readOnly&&req.method!=='GET')return send(405,'READ_ONLY_PREVIEW');
      if(req.method==='GET'&&url.pathname==='/api/pool-speed'){
        if(!server.quality)return send(503,'QUALITY_UNAVAILABLE');
        const result=poolDownloads(rotation,server.quality,Number(url.searchParams.get('days')),poolChainFile);
        return send(200,JSON.stringify(result),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(req.method==='GET'&&url.pathname==='/api/pool-history'){
        const scope=url.searchParams.get('scope'),window=url.searchParams.get('window');
        const back=scope==='chain'?url.searchParams.get('back'):null;
        if(!['ordinary','chain'].includes(scope)||!Object.hasOwn(WINDOWS,window)||
           scope==='chain'&&(!back||back.length>200))return send(400,'INVALID_FILTER');
        const options={scope,window,back};
        const result=reports?await readReport('pool-history',options):poolHistory(rotation,options,poolChainFile);
        return send(200,JSON.stringify(result),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(url.pathname==='/api/pool'){
        let input=null;
        if(req.method==='POST'){
          if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')return send(403,'SAME_ORIGIN_JSON_REQUIRED');
          let body='';req.setEncoding('utf8');
          let bytes=0;for await(const chunk of req){bytes+=Buffer.byteLength(chunk);body+=chunk;if(bytes>16*1024*1024)return send(413,'TOO_LARGE');}
          try{input=JSON.parse(body);}catch{throw Error('POOL_INVALID');}
          if(!input||typeof input!=='object'||Array.isArray(input))throw Error('POOL_INVALID');
        }else if(req.method!=='GET')return send(405,'METHOD_NOT_ALLOWED');
        const result=poolRequest(rotation,url.searchParams.get('scope'),input,poolChainFile);
        if(result.event)invalidate();
        return send(200,JSON.stringify(result),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(url.pathname==='/api/reputation')return await reputationRequest(server.reputation,req,send);
      if(url.pathname==='/api/rules')return ruleRequest(store,req,url,send,reports?readReport:null,invalidate);
      if(url.pathname==='/api/quality')return qualityRequest(server.quality,req,url,send,invalidate);
      if(url.pathname==='/api/exclusions'){
        if(req.method==='GET')return send(200,JSON.stringify(exclusionRequest(store)),{'Content-Type':'application/json; charset=utf-8'});
        if(req.method!=='POST')return send(405,'METHOD_NOT_ALLOWED');
        if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')return send(403,'SAME_ORIGIN_JSON_REQUIRED');
        let body='';let bytes=0;for await(const chunk of req){bytes+=Buffer.byteLength(chunk);body+=chunk;if(bytes>16*1024*1024)return send(413,'TOO_LARGE');}
        let input;try{input=JSON.parse(body);}catch{return send(400,JSON.stringify({error:'INVALID_EXCLUSION'}),{'Content-Type':'application/json'});}
        if(!input||!['preview','create','end','revoke','events'].includes(input.action))throw Error('INVALID_EXCLUSION');
        if(input.action==='events'&&reports?.exclusionEvents){
          return send(200,JSON.stringify(await reports.exclusionEvents()),{'Content-Type':'application/json; charset=utf-8'});
        }
        const result=exclusionRequest(store,input);invalidate();return send(200,JSON.stringify(result),{'Content-Type':'application/json; charset=utf-8'});
      }
      const ordinary=url.pathname.startsWith('/api/subscriptions/ordinary/');
      const sub=(ordinary?url.pathname.replace('/ordinary/','/'):url.pathname).match(/^\/api\/subscriptions(?:\/(concord))?(?:\/profiles\/([0-9a-f]{24}))?(?:\/([a-z-]+))?$/);
      if(sub){
        const profileId=sub[2],route=sub[3]??'status',post=req.method==='POST';
        const allowed=post?['settings','refresh','export','export-draft','export-preview','export-publish','export-template','publication-reset','export-automation','export-run','export-rollback','export-profiles','probe-kernel']:['status','publication-state','export-state','export-index','export-download'];
        if((!post&&req.method!=='GET')||!allowed.includes(route)||(ordinary||profileId)&&!/^(export|publication)/.test(route))return send(404,'NOT_FOUND');
        let input;
        if(post){
          if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')return send(403,'SAME_ORIGIN_JSON_REQUIRED');
          req.setEncoding('utf8');let body='';
          for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>6*1024*1024)return send(413,'TOO_LARGE');}
          try{input=JSON.parse(body);}catch{return send(400,'INVALID_JSON');}
        }
        const target=sub[1]??url.searchParams.get('target')??input?.target??'mihomo';
        if(typeof target!=='string'||!Object.hasOwn(clients,target)||!ordinary&&!clients[target].chain||url.searchParams.getAll('target').some(v=>v!==target)||input?.target!==undefined&&input.target!==target)return send(400,'INVALID_TARGET');
        const prefix=(ordinary?'/ordinary':'')+(target==='concord'?'/concord':'')+(profileId?'/profiles/'+profileId:'');
        const suffix=clients[target].legacy?'':'?target='+target;
        let r;
        try{r=await subscriptionClient(prefix+'/'+route+suffix,input);}catch(e){
          if(!['EXPORT_REQUEST_TIMEOUT','SUBSCRIPTION_SERVICE_UNAVAILABLE'].includes(e.message))throw e;
          return send(503,JSON.stringify({error:e.message}),{'Content-Type':'application/json'});
        }
        if(post)invalidate();
        const file='network-monitor-'+filenameFor(target,ordinary,profileId,r.format);
        return send(r.status,r.body,{'Content-Type':r.type,...(['export','export-download'].includes(route)?{'Content-Disposition':'attachment; filename="'+file+'"'}:{})});
      }
      if(req.method==='POST'&&url.pathname==='/api/sources/settings'&&store.meta('sources')?.version===2){
        if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')return send(403,'SAME_ORIGIN_JSON_REQUIRED');
        let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>2048)return send(413,'TOO_LARGE');}const input=JSON.parse(body);
        const status=await subscriptionClient('/status'),source=JSON.parse(status.body).sources.find(s=>s.id===input.id);if(!source)return send(400,'INVALID_SOURCE_SETTINGS');
        const r=await subscriptionClient('/settings',{id:input.id,enabled:input.enabled,intervalMinutes:source.intervalMinutes});invalidate();return send(r.status,r.body,{'Content-Type':r.type});
      }
      if(req.method==='POST'&&['/api/chain/settings','/api/chain/capacity-preview','/api/rotation/capacity-preview'].includes(url.pathname)){
        if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')return send(403,'SAME_ORIGIN_JSON_REQUIRED');
        let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>(url.pathname==='/api/chain/settings'?131072:2048))return send(413,'TOO_LARGE');}
        const input=JSON.parse(body),result=url.pathname==='/api/chain/settings'?chainSettings(input):url.pathname==='/api/chain/capacity-preview'?chainCapacityPreview(input):rotation.capacityPreview(input.capacity);invalidate();return send(200,JSON.stringify(result),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(req.method==='POST'&&['/api/sources/settings','/api/rotation/settings','/api/geolocation/settings','/api/geolocation/verify','/api/geolocation/preview','/api/geolocation/calibration/preview','/api/geolocation/calibration/apply'].includes(url.pathname)) {
        if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')return send(403,'SAME_ORIGIN_JSON_REQUIRED');
        let body='';
        for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>524288)return send(413,'TOO_LARGE');}
        let input;try{input=JSON.parse(body);}catch{return send(400,'INVALID_JSON');}
        const result=url.pathname==='/api/geolocation/calibration/preview'?geo.previewCalibration(input):url.pathname==='/api/geolocation/calibration/apply'?geo.applyCalibration(input):url.pathname==='/api/sources/settings'?sources.configure(input):url.pathname==='/api/rotation/settings'?rotation.configure(input):url.pathname==='/api/geolocation/preview'?geo.previewOverride(input):url.pathname==='/api/geolocation/settings'?geo.configure(input):
          input&&Object.keys(input).length===1&&Object.hasOwn(input,'keys')?geo.request(input.keys):(()=>{throw new Error('INVALID_GEO_REQUEST');})();invalidate();
        return send(200,JSON.stringify(result),{'Content-Type':'application/json; charset=utf-8'});
      }
      if (req.method !== 'GET') return send(405,'METHOD_NOT_ALLOWED', { Allow: 'GET' });
      if(url.pathname==='/api/subscription-history'){
        const report=reports?await reports.subscriptionHistory():subscriptionHistory(store);
        return send(200,JSON.stringify(report),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(url.pathname==='/api/history'){
        const before=url.searchParams.has('before')?Number(url.searchParams.get('before')):Infinity;
        if(before!==Infinity&&(!Number.isSafeInteger(before)||before<=0))return send(400,'INVALID_CURSOR');
        const report=reports?await readReport('history',{before}):historyReport(store,{before});
        return send(200,JSON.stringify(report),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(url.pathname==='/api/node-history'){
        const key=url.searchParams.get('key');if(!key||key.length>200)return send(400,'INVALID_NODE');
        const samples=store.db.prepare('SELECT detected_at,kind,latency,admitted,provenance,exclusion FROM records WHERE node_key=? ORDER BY detected_at DESC LIMIT 100').all(key);
        const rotations=store.db.prepare('SELECT at,data FROM rotation_history WHERE node_key=? ORDER BY at DESC LIMIT 50').all(key).map(n=>({at:n.at,...JSON.parse(n.data)}));
        return send(200,JSON.stringify({samples,rotations}),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(['/api/chain','/chain.csv'].includes(url.pathname)){
        const batchId=url.searchParams.get('batch')??undefined;
        if(batchId&&!/^[0-9a-f-]{36}$/.test(batchId))return send(400,'INVALID_BATCH');
        const window=url.searchParams.get('window')??(batchId?undefined:'24h');
        if(window!==undefined&&!Object.hasOwn(WINDOWS,window))return send(400,'INVALID_CHAIN_WINDOW');
        const options={batchId,window};
        if(!batchId&&url.pathname==='/api/chain'&&url.searchParams.get('view')==='table')options.table=true;
        const report=reports?await readReport('chain',options):await chainReader(options);if(!report)return send(404,'BATCH_NOT_FOUND');
        return send(200,url.pathname==='/chain.csv'?chainCSV(report):JSON.stringify(report),{'Content-Type':url.pathname==='/chain.csv'?'text/csv; charset=utf-8':'application/json; charset=utf-8',...(url.pathname==='/chain.csv'?{'Content-Disposition':'attachment; filename="chain-monitor.csv"'}:{})});
      }
      if(url.pathname==='/api/sources')return send(200,JSON.stringify(sources.report()),{'Content-Type':'application/json; charset=utf-8'});
      if(url.pathname==='/api/sources/acceptance'){
        let r=null;try{const full=JSON.parse(readFileSync(new URL('./runtime/multi-acceptance.json',import.meta.url),'utf8')),current=store.meta('sources')?.nodes??{};
          const outdated=full.nodes.filter(n=>!current[n.key]?.present||current[n.key].configVersion!==n.configVersion).length;
          r={id:full.id,startedAt:full.startedAt,finishedAt:full.finishedAt,method:full.method,overall:full.overall,protocols:full.protocols,sources:full.sources,passed:full.passed&&outdated===0,outdated,frozenPassed:full.passed};}catch{}
        return send(200,JSON.stringify(r),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(url.pathname==='/api/geolocation/campaign')return send(200,JSON.stringify(campaignReport(store.meta('geolocation')??{})),{'Content-Type':'application/json; charset=utf-8'});
      if(url.pathname==='/api/rotation') {
        const before=url.searchParams.has('before')?Number(url.searchParams.get('before')):Infinity;
        if(before!==Infinity&&(!Number.isSafeInteger(before)||before<=0))return send(400,'INVALID_CURSOR');
        const options={before,table:url.searchParams.get('view')==='table'};
        const report=reports?await readReport('rotation',options):rotation.report(Date.now(),options);report.geolocation.tokenConfigured=tokenConfigured();
        return send(200,JSON.stringify(report),{'Content-Type':'application/json; charset=utf-8'});
      }
      if(url.pathname==='/node_modules/i18next/dist/esm/i18next.js')
        return send(200,readFileSync(new URL('../node_modules/i18next/dist/esm/i18next.js',import.meta.url)),{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'private, no-cache'});
      if(url.pathname==='/export-qr.js')return send(200,readFileSync(new URL('../node_modules/qrcode-generator/qrcode.js',import.meta.url)),{'Content-Type':'text/javascript; charset=utf-8'});
      if (assets.has(url.pathname)) {
        const [name,type] = assets.get(url.pathname);
        const body=readFileSync(new URL('./stability-web/'+name,import.meta.url)),etag='"'+createHash('sha256').update(body).digest('hex')+'"';
        return send(req.headers['if-none-match']===etag?304:200,req.headers['if-none-match']===etag?undefined:body,{'Content-Type':type,'Cache-Control':'private, no-cache',ETag:etag});
      }
      if (!['/api/analysis','/export.csv','/api/health'].includes(url.pathname)) return send(404,'NOT_FOUND');
      if (url.pathname === '/api/health') {const health=collectionHealth(store);return send(health.ok?200:503,JSON.stringify({...health,producer:store.meta('producer')}), {'Content-Type':'application/json'});}
      const options = { window:url.searchParams.get('window') || '6h', mode:url.searchParams.get('mode') || 'weighted',
        region:url.searchParams.get('region') || 'all',source:url.searchParams.get('source')||'all', strict:url.searchParams.get('strict') === '1' };
      if(url.pathname==='/api/analysis'&&url.searchParams.get('view')==='table')options.table=true;
      const key = JSON.stringify(options);
      let report = reports?await readReport('analysis',options):cache.get(key);
      // Recompute on the clock as well as on inserts: window expiry needs no new probe.
      if (!reports&&(!report || Date.now() - report.now >= 2000)) {
        report = snapshot(store,options);
        if (cache.size > 16) cache = new Map();
        cache.set(key,report);
      }
      if (url.pathname === '/export.csv') return send(200,csv(report), {'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="node-stability.csv"'});
      return send(200,JSON.stringify(report), {'Content-Type':'application/json; charset=utf-8'});
    } catch (e) {
      if(/^POOL_[A-Z_]+$/.test(e.message))return send(409,JSON.stringify({error:e.message}),{'Content-Type':'application/json'});
      const known=['CHAIN_TREE_CHANGED','INVALID_POOL_CAPACITY','CAPACITY_BELOW_PINNED','INVALID_EXCLUSION','EXCLUSION_CHANGED','INVALID_CHAIN_SETTINGS','CHAIN_TRANSITION_PENDING','CHAIN_NOT_STARTED','INVALID_SOURCE_SETTINGS','INVALID_FILTER','INVALID_ROTATION_SETTINGS','INVALID_PIN','ROTATION_APPLYING','INVALID_REGION_RULES','INVALID_GEO_SETTINGS','INVALID_GEO_REQUEST','GEO_DISABLED','GEO_PREVIEW_CHANGED'].includes(e.message);
      return send(known?(['CHAIN_TREE_CHANGED','EXCLUSION_CHANGED','ROTATION_APPLYING','GEO_PREVIEW_CHANGED'].includes(e.message)?409:400):503,JSON.stringify({error:known?e.message:'ANALYSIS_UNAVAILABLE'}),{'Content-Type':'application/json'});
    }
  });
  server.quality=quality;
  server.reputation=new ReputationService(store);
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Initialize only our independent database. Never open Kuma or controller connections.
  const store = new StabilityStore(DB_FILE);
  const reports=createReportService(store);
  const server = createServer(store,{reports});
  server.on('close',()=>void reports.close());
  server.listen(PORT,'127.0.0.1',()=>{
    console.log(JSON.stringify({event:'listening',url:`http://127.0.0.1:${PORT}`}));
    server.reputation.start();
    // Only the Web port owner schedules tests. Failure of the optional database
    // must not take down existing monitoring or subscription management.
    try{
      const sources=()=>Object.values(store.meta('sources')?.sources??{}).map(({id,name})=>({id,name,kind:'front'}));
      let last=0,known=[];
      const catalog=async()=>{
        if(Date.now()-last>60000){
          last=Date.now();
          const response=await subscriptionRequest('/status');
          known=JSON.parse(response.body).sources.map(({id,name,kind})=>({id,name,kind}));
        }
        return known;
      };
      const quality=new QualityStore(undefined,()=>downloadExclusions(store),sources());
      server.quality=new QualityService(quality,reports,{coordinator:new ProbeCoordinator('quality'),sources,catalog,rules:()=>currentRules(store)});
      server.quality.start();
    }catch{console.error('QUALITY_UNAVAILABLE');}
  });
  server.on('error',()=>{ console.error('LOCAL_WEB_LISTEN_FAILED'); store.close(); process.exitCode=1; });
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async()=>{
    await Promise.all([server.quality?.close(),server.reputation.close()]);
    server.close(()=>{store.close();process.exit(0);});
  });
}
