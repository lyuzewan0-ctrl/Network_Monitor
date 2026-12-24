import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fixture} from './publication-fixture.mjs';

test('HTTP + DPAPI dual publication follows scheduled refresh, isolates failures, persists links and rolls back',
 {skip:process.platform!=='win32',timeout:180000},async t=>{
 const f=await fixture(t);if(!f)return;
 const {control,read,yaml}=f;
 const targets=['mihomo','concord'],prefix={mihomo:'',concord:'/concord'};
 const state=target=>control(prefix[target]+'/export-state');
 const publication=target=>control(prefix[target]+'/publication-state');
 const sources=(await control('')).sources;
 for(const kind of ['front','back']){
  const {id}=sources.find(s=>s.kind===kind);
  await control('/settings',{id,enabled:true,intervalMinutes:1,url:'https://fixtures.invalid/'+kind+'?key=subscription-key'});
 }
 await f.service.tick();
 assert.deepEqual([...f.requests].sort(),['back','front']);
 assert.equal((await control('')).sources.filter(s=>s.configured&&!s.error).length,2);
 const ordinaryLinks=[];
 for(const target of targets){
  const path='/ordinary'+prefix[target];
  const state=await control(path+'/export-state');
  assert.equal(state.ordinary,true);
  assert.equal(state.hasDraft,false);
  const nodes=Object.values(f.service.manager.data.sources).filter(s=>s.kind==='front'&&s.enabled).flatMap(s=>s.nodes.map(n=>n.key));
  await control(path+'/export-draft',{target,settings:{selectionMode:'manual',manualNodes:nodes}});
  const p=await control(path+'/export-preview',{target});
  assert.deepEqual(p.errors,[]);assert.equal(p.selected.length,2);
  const raw=await control(path+'/export',{target,token:p.token});
  const doc=yaml.parse(raw),group=doc['proxy-groups'][0];
  assert.deepEqual(group.proxies.slice(-3),[...doc.proxies.map(n=>n.name),'DIRECT']);
  const {local:url,funnel}= (await control(path+'/publication-state')).links;
  assert.equal((await read(url)).raw,raw);
  assert.equal((await f.readFunnel(funnel)).raw,raw);
  assert.equal(await fs.readFile(f.file('ordinary-'+target),'utf8'),raw);
  assert.equal((await publication(target)).ready,false);
  ordinaryLinks.push({url,raw});
 }
 const links={},first={},etags={};
 for(const target of targets){
  const route=prefix[target],type=target==='concord'?'smart':'fallback';
  const initial=await publication(target);
  links[target]=initial.links.local;
  assert.equal(initial.ready,false);
  await read(links[target],503);
  await control(route+'/export-draft',{target,settings:{target,routingMode:'per-back',policy:{type,url:'http://127.0.0.1:1/204'}}});
  const preview=await control(route+'/export-preview',{target});
  assert.deepEqual(preview.errors,[]);
  assert.equal(preview.policies.length,1);
  assert.equal(preview.policies[0].members.length,2);
  first[target]=await control(route+'/export',{target,token:preview.token});
  const fresh=await control(route+'/export-preview',{target,recommended:true});
  assert.equal(fresh.lastAt,null);
  assert.deepEqual(fresh.priorPaths,[]);
  assert.equal(fresh.changes.routing,undefined);
  assert.equal(fresh.risks.some(r=>r.startsWith('请确认变更')),false);
  assert.ok((await state(target)).lastAt);
  const group=yaml.parse(first[target])['proxy-groups'].find(g=>g.type===type);
  assert.equal(group.proxies.length,2);
  assert.equal(!!group['policy-priority'],target==='concord');
  await control(route+'/export-automation',{target,enabled:true,intervalMinutes:1});
  const {raw,headers}=await read(links[target]);
  assert.equal(raw,first[target]);
  etags[target]=headers.etag;
  assert.ok(etags[target]);
  await fs.utimes(f.file(target),100,100);
 }
 assert.equal(new URL(links.mihomo).pathname,'/chain.yaml');
 assert.equal(new URL(links.concord).pathname,'/concord.yaml');
 assert.notEqual(new URL(links.mihomo).search,new URL(links.concord).search);
 for(const [from,to] of [['mihomo','concord'],['concord','mihomo']]){
  await read(new URL(links[to]).pathname+new URL(links[from]).search,404);
 }
 assert.equal((await control('/export-state?target=concord')).target,'concord');
 await f.request(f.ports.web,'/api/subscriptions/concord/export-rollback',{body:{},status:403});
 await f.request(f.ports.subscriptions,'/export-state',{status:403});
 await read('/api/subscriptions/export-state',404);

 // A pending draft on one target must not leak into the scheduled release.
 await control('/concord/export-draft',{target:'concord',settings:{policy:{type:'select'}}});
 f.feed.front.reverse()[0].name='改名前置';
 await f.advance(59999);assert.equal(f.requests.length,2);
 const job=f.advance(1);assert.equal(f.service.tick(),job);await job;
 assert.equal(f.requests.length,4);
 for(const target of targets){
  const s=await state(target);
  assert.equal(s.automation.result,'unchanged');
  assert.equal(s.previousAt,null);
  assert.equal((await fs.stat(f.file(target))).mtimeMs,100000);
  assert.equal((await read(links[target])).raw,first[target]);
  assert.equal((await read(links[target],304,{'If-None-Match':etags[target]})).raw,'');
 }
 // Point only the Concord checker at the wrong signed binary. Real identity
 // checks should reject it before execution, leaving Mihomo free to advance.
 const concord=f.service.exporters.concord,validate=concord.validate;
 concord.validate=(doc,options)=>validate(doc,{...options,binary:f.kernelBinary('mihomo')});
 f.feed.front.push(f.node('前置丙',19104));
 await f.advance();
 assert.equal((await state('concord')).automation.error,'EXPORT_KERNEL_INCOMPATIBLE');
 assert.equal((await read(links.concord)).raw,first.concord);
 assert.equal((await fs.stat(f.file('concord'))).mtimeMs,100000);
 assert.equal((await state('mihomo')).automation.result,'published');
 concord.validate=validate;
 await control('/concord/export-run',{target:'concord'});
 const second={};
 for(const target of targets){
  const s=await state(target);
  assert.equal(s.automation.result,'published');
  assert.ok(s.previousAt<s.lastAt);
  const result=await read(links[target]);
  assert.notEqual(result.headers.etag,etags[target]);
  second[target]=result.raw;
  const group=yaml.parse(result.raw)['proxy-groups'].find(g=>g.type===(target==='concord'?'smart':'fallback'));
  assert.equal(group.proxies.length,3);
  assert.equal(await control(prefix[target]+'/export-download'),result.raw);
 }
 assert.equal((await state('concord')).settings.policy.type,'select');
 const saved=f.feed.front;f.feed.front=[];
 await f.advance();
 for(const target of targets){
  assert.equal((await state(target)).automation.error,'EXPORT_SOURCE_UNAVAILABLE');
  assert.equal((await read(links[target])).raw,second[target]);
 }
 f.feed.front=saved;
 await f.restart();
 for(const target of targets){
  assert.equal((await publication(target)).links.local,links[target]);
  assert.equal((await read(links[target])).raw,second[target]);
  assert.equal((await state(target)).automation.enabled,true);
 }
 for(const {url,raw} of ordinaryLinks){
  assert.equal((await read(url)).raw,raw);
  for(const link of Object.values(links)){
   await read(new URL(link).pathname+new URL(url).search,404);
   await read(new URL(url).pathname+new URL(link).search,404);
  }
 }
 const rolled=await control('/concord/export-rollback',{target:'concord'});
 assert.equal(rolled.automation.enabled,false);
 assert.equal(rolled.automation.result,'rolled-back');
 assert.equal(rolled.hasDraft,true);
 assert.equal((await read(links.concord)).raw,first.concord);
 assert.equal((await read(links.mihomo)).raw,second.mihomo);
 assert.equal((await state('mihomo')).automation.enabled,true);
 const previous=(await publication('concord')).links.funnel;
 const publicReset=await control('/concord/publication-reset',{target:'concord',scope:'funnel'});
 await f.readFunnel(previous,404);
 assert.equal((await f.readFunnel(publicReset.links.funnel)).raw,first.concord);
 assert.equal(publicReset.links.local,links.concord);
 const rotated=await control('/concord/publication-reset',{target:'concord'});
 assert.equal(rotated.links.funnel,publicReset.links.funnel);
 await read(links.concord,404);
 assert.equal((await read(rotated.links.local)).raw,first.concord);
 await f.advance();
 assert.equal((await read(rotated.links.local)).raw,first.concord);
 assert.equal((await read(links.mihomo)).raw,second.mihomo);
 assert.equal((await state('mihomo')).automation.result,'unchanged');

 // A damaged target must never take down the shared source library or
 // trigger a new token on restart. Corrupt only this synthetic vault.
 const tokenFile=f.service.publications.concord.vault.file;
 const bad=Buffer.from('synthetic unreadable token');
 await fs.writeFile(tokenFile,bad);
 await f.restart();
 assert.deepEqual(await control('/concord/export-state',undefined,503),{error:'EXPORT_TARGET_UNAVAILABLE'});
 await read(rotated.links.local,404);
 assert.equal((await read(links.mihomo)).raw,second.mihomo);
 assert.equal((await control('')).sources.filter(s=>s.configured).length,2);
 assert.deepEqual(await fs.readFile(tokenFile),bad);
});
