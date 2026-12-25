import {msg} from '../stability-web/i18n.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {ReportService} from '../report-service.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {subscriptionRequest} from '../subscription-api.mjs';
import {createServer} from '../stability-server.mjs';

test('Concord preview keeps timeout and service disconnect distinct without exposing unexpected errors',async t=>{
 const store=new StabilityStore(':memory:');
 let code;
 const server=createServer(store,{subscriptionClient:async()=>{throw Error(code);}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>{server.close();store.close();});
 for(code of ['EXPORT_REQUEST_TIMEOUT','SUBSCRIPTION_SERVICE_UNAVAILABLE','private detail']){
  const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/subscriptions/concord/export-preview',
   {method:'POST',headers:{'content-type':'application/json','x-rotation-control':'1'},body:'{}'});
  assert.equal(r.status,503);
  assert.equal((await r.json()).error,code==='private detail'?'ANALYSIS_UNAVAILABLE':code);
 }
});

test('isolated preview releases the reader, coalesces identical reads and recovers after process failure',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'export-reader-'));await fs.mkdir(path.join(root,'runtime'));
 new StabilityStore(path.join(root,'runtime/stability.sqlite')).close();
 const service=new ReportService({files:{root},ttl:0,isolate:true,workerURL:new URL('../export-evidence-worker.mjs',import.meta.url)});
 t.after(async()=>{await service.close();await fs.rm(root,{recursive:true,force:true});});
 const read=()=>service.get('export',{window:'24h'});
 const first=read(),worker=service.worker;
 assert.notEqual(worker.pid,process.pid);assert.equal(first,read());
 const other=service.get('export',{window:'6h'});
 assert.equal(service.worker,worker);
 assert.deepEqual((await first).ordinary,[]);await other;
 assert.equal(service.worker,null);
 const failed=read();service.worker.kill();
 await assert.rejects(failed,/REPORT_WORKER_UNAVAILABLE/);
 assert.deepEqual((await read()).ordinary,[]);
});

test('preview and freeze requests have time to finish; timeout is actionable and ordinary reads stay bounded',async t=>{
 let timeout,expire;
 t.mock.method(http,'request',()=>{
  const req=new EventEmitter();req.end=()=>queueMicrotask(()=>expire());
  req.setTimeout=(ms,fn)=>{timeout=ms;expire=fn;};req.destroy=e=>req.emit('error',e);
  return req;
 });
 for(const route of ['/export-preview','/export-draft','/export']){
  await assert.rejects(subscriptionRequest(route,{}),/EXPORT_REQUEST_TIMEOUT/);assert.equal(timeout,120000);
 }
 await assert.rejects(subscriptionRequest('/status'),/TIMEOUT/);assert.equal(timeout,20000);
});

test('real export worker coalesces overlapping previews, reads fresh data, and recovers from invalid input',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'export-evidence-'));await fs.mkdir(path.join(root,'runtime'));
 const store=new StabilityStore(path.join(root,'runtime/stability.sqlite'));store.close();
 const service=new ReportService({files:{root},ttl:0,workerURL:new URL('../export-evidence-worker.mjs',import.meta.url)});
 t.after(async()=>{await service.close();await fs.rm(root,{recursive:true,force:true});});
 const first=service.get('export',{window:'24h'}),second=service.get('export',{window:'24h'});
 assert.equal(first,second);const value=await first;assert.deepEqual(value.ordinary,[]);assert.equal(value.chain.state,'not_started');
 await service.get('export',{window:'24h'});assert.equal(service.serial,2);
 await assert.rejects(service.get('export',{window:'bad'}),/EXPORT_EVIDENCE_UNAVAILABLE/);
 assert.deepEqual((await service.get('export',{window:'6h'})).ordinary,[]);
});

async function previewHarness({save=async()=>{},api}={}){
 const source=await fs.readFile(new URL('../stability-web/export.js',import.meta.url),'utf8');
 const fn=source.slice(source.indexOf('async function preview('),source.indexOf('for(const [key,label]of Object.entries(labels))'));
 const elements=new Map(['preview','generate','actionStatus','actionError','error','status','addFront','addBack','addPair','pinFront','pinBack','pairFront','pairBack'].map(id=>[id,{disabled:id==='generate',textContent:'',value:''}]));
 const context=vm.createContext({msg,$:id=>elements.get(id),document:{querySelectorAll:()=>[...elements.values()]},Date,setInterval,clearInterval,save,api,renderMembers(){},renderPreview(p){elements.get('actionStatus').textContent=p.errors.length?'blocked':'ready';}});
 const controls=source.slice(source.indexOf('function updatePinControls('),source.indexOf('function renderPinControls('));
 vm.runInContext('let previewing=false,generating=false,previewData=null,members=[],revision=0;'+controls+fn,context);
 return {elements,run:options=>context.preview(options)};
}

test('preview prevents duplicate clicks and reports failure, then allows a successful retry',async()=>{
 let release,calls=0,saves=0;
 const pending=new Promise(r=>release=r);
 const h=await previewHarness({save:async()=>{saves++;},api:async()=>{calls++;if(calls===1){await pending;throw Error('EXPORT_REQUEST_TIMEOUT');}return {json:async()=>({members:[],errors:[]})};}});
 const first=h.run();await new Promise(r=>setImmediate(r));
 assert.equal(h.elements.get('preview').disabled,true);await h.run();assert.equal(calls,1);assert.equal(saves,1);
 release();await assert.rejects(first,/TIMEOUT/);
 assert.match(h.elements.get('actionStatus').textContent,/预览未完成/);
 assert.equal(h.elements.get('preview').disabled,false);assert.equal(h.elements.get('generate').disabled,false);
 await h.run();assert.equal(calls,2);assert.equal(h.elements.get('generate').disabled,false);assert.equal(h.elements.get('actionStatus').textContent,'ready');
});

test('initial preview never saves settings and a failed draft does not request a preview',async()=>{
 let saves=0,calls=0;
 const h=await previewHarness({save:async()=>{saves++;throw Error('SAVE_FAILED');},api:async()=>{calls++;return {json:async()=>({members:[],errors:[]})};}});
 await h.run({saveDraft:false});assert.equal(saves,0);assert.equal(calls,1);
 await assert.rejects(h.run(),/SAVE_FAILED/);assert.equal(calls,1);
 assert.match(h.elements.get('actionStatus').textContent,/预览未完成/);assert.equal(h.elements.get('preview').disabled,false);
});
