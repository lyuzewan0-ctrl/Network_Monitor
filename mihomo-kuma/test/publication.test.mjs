import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Publication,authorized,freshToken} from '../publication.mjs';
import {ExportManager} from '../export-manager.mjs';
import {fixture,now} from './export-fixture.mjs';
import {yaml} from '../subscription-model.mjs';
const memory=()=>({value:{},async read(){return structuredClone(this.value);},async write(v){this.value=structuredClone(v);}});
async function setup(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'publication-test-')),{data,evidence}=fixture(),vault=memory(),access=memory();let validations=0,reads=0,reject=false,writeFail=false,gate;
 const options={vault,library:()=>data,evidence:()=>{reads++;return evidence;},clock:()=>now,validate:async()=>{validations++;if(gate)await gate;if(reject)throw Error('SECRET_CREDENTIAL');},publish:async()=>{if(writeFail)throw Error('disk full');}};
 // This suite exercises changes to the global pair limit in a saved legacy recipe.
 vault.value.draft={routingMode:'fixed-paths',mode:'follow'};
 const exporter=await new ExportManager(root,options).init(),publication=await new Publication(root,exporter,{vault:access}).init();
 const server=publication.server();await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const get=(suffix='/chain.yaml?token='+publication.state.token,init={})=>new Promise((resolve,reject)=>{const request=http.request({hostname:'127.0.0.1',port:server.address().port,path:suffix,method:init.method??'GET',headers:{host:'127.0.0.1:3014',...init.headers}},res=>{let body='';res.on('data',b=>body+=b);res.on('end',()=>resolve({status:res.statusCode,text:async()=>body,headers:new Headers(res.headers)}));});request.on('error',reject);request.end();});
 return {root,vault,access,options,exporter,publication,get,data,stats:()=>({validations,reads}),reject:v=>reject=v,writeFail:v=>writeFail=v,gate:v=>gate=v};
}
test('empty publication, immutable refresh, draft isolation, update and failed validation retain last config',async t=>{
 const f=await setup(t);assert.equal((await f.get()).status,503);
 let p=await f.exporter.prepare();await f.exporter.generate(p.public.token);const url=f.publication.links().local,first=await (await f.get()).text(),before=f.stats();assert.ok(yaml.parse(first).rules.length);
 await f.exporter.draft({settings:{pairLimit:1}});for(let i=0;i<5;i++)assert.equal(await(await f.get()).text(),first);assert.deepEqual(f.stats(),before);
 p=await f.exporter.prepare();await f.exporter.generate(p.public.token);const second=await(await f.get()).text();assert.notEqual(second,first);assert.equal(f.publication.links().local,url);
 await f.exporter.draft({settings:{pairLimit:2}});p=await f.exporter.prepare();f.reject(true);await assert.rejects(f.exporter.generate(p.public.token),/KERNEL/);assert.equal(await(await f.get()).text(),second);
 const restarted=await new ExportManager(f.root,f.options).init(),pub=await new Publication(f.root,restarted,{vault:f.access}).init();assert.equal(pub.links().local,url);assert.equal(restarted.publishedLast.output,second);assert.equal(restarted.current().pairLimit,2);
});
test('in-flight generation and failed output/vault commit cannot replace publication',async t=>{
 const f=await setup(t);let p=await f.exporter.prepare();await f.exporter.generate(p.public.token);const first=await(await f.get()).text();
 await f.exporter.draft({settings:{pairLimit:1}});p=await f.exporter.prepare();let release;f.gate(new Promise(r=>release=r));const pending=f.exporter.generate(p.public.token);assert.equal(await(await f.get()).text(),first);release();await pending;const second=await(await f.get()).text();assert.notEqual(second,first);
 await f.exporter.draft({settings:{pairLimit:2}});p=await f.exporter.prepare();f.writeFail(true);await assert.rejects(f.exporter.generate(p.public.token),/PUBLICATION_FAILED/);assert.equal(await(await f.get()).text(),second);f.writeFail(false);
 f.vault.write=async()=>{throw Error('storage failure');};await assert.rejects(f.exporter.generate(p.public.token),/PUBLICATION_FAILED/);assert.equal(await(await f.get()).text(),second);assert.equal(f.vault.value.last.output,second);
});
test('read-only HTTP rejects invalid access, management routes, cross-origin, and host spoofing; HEAD works',async t=>{
 const f=await setup(t),p=await f.exporter.prepare();await f.exporter.generate(p.public.token);const before=f.stats();
 for(const route of ['/','/api/subscriptions','/publication-reset','/export','/export-draft','/chain.yaml','/chain.yaml?token=wrong','/../export-settings.dpapi','/chain.yaml?token='+f.publication.state.token+'&x=1'])assert.equal((await f.get(route)).status,404);
 for(const headers of [{origin:'https://evil.test'},{host:'evil.test'},{'sec-fetch-site':'cross-site'}])assert.equal((await f.get(undefined,{headers})).status,404);
 assert.equal((await f.get(undefined,{method:'POST'})).status,405);
 const head=await f.get(undefined,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');assert.ok(head.headers.get('content-length'));assert.equal(head.headers.get('access-control-allow-origin'),null);assert.equal(head.headers.get('cache-control'),'no-store');assert.deepEqual(f.stats(),before);
 const token=freshToken(),req={socket:{remoteAddress:'192.168.1.2'},headers:{host:'127.0.0.1:3014','x-forwarded-for':'127.0.0.1'},url:'/chain.yaml?token='+token};assert.equal(authorized(req,token,['127.0.0.1:3014']),false);req.socket.remoteAddress='8.8.8.8';assert.equal(authorized(req,token,['127.0.0.1:3014']),false);
});
test('token rotation persists, invalidates old links and fails safely; snapshot unchanged',async t=>{
 const f=await setup(t),p=await f.exporter.prepare();await f.exporter.generate(p.public.token);const old=f.publication.state.token,body=await(await f.get()).text();await f.publication.reset();assert.notEqual(f.publication.state.token,old);assert.equal((await f.get('/chain.yaml?token='+old)).status,404);assert.equal(await(await f.get()).text(),body);
 const restarted=await new Publication(f.root,f.exporter,{vault:f.access}).init();assert.equal(restarted.state.token,f.publication.state.token);
 const current=f.publication.state.token;f.access.write=async()=>{throw Error('fail');};await assert.rejects(f.publication.reset());assert.equal(f.publication.state.token,current);assert.equal((await f.get()).status,200);
});
