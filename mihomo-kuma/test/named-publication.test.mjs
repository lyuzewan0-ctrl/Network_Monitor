import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fixture} from './publication-fixture.mjs';

test('named subscriptions isolate drafts, URLs, schedules, rotations and deletion across restarts',
 {skip:process.platform!=='win32',timeout:180000},async t=>{
 const f=await fixture(t);if(!f)return;
 const {control,read,readFunnel}=f;
 const base='/concord',state=p=>control(p+'/export-state'),publication=p=>control(p+'/publication-state');
 const manage=(p,action,name,status)=>control(p+'/export-profiles',{action,name},status);
 const sources=(await control('')).sources;
 for(const kind of ['front','back']){
  const {id}=sources.find(s=>s.kind===kind);
  await control('/settings',{id,enabled:true,intervalMinutes:1,url:'https://fixtures.invalid/'+kind+'?key=subscription-key'});
 }
 await f.service.tick();
 const original=await publication(base);
 await manage(base,'delete',undefined,400);
 for(const name of ['','默认订阅',' '.repeat(3),'a'.repeat(61),'a\nb'])await manage(base,'create',name,400);
 const a=await manage(base,'create','手机');
 assert.match(a.id,/^[0-9a-f]{24}$/);
 const one=base+'/profiles/'+a.id;
 await manage(base,'create',' 手机 ',400);
 await control('/ordinary'+one+'/export-state',undefined,404);
 await control('/profiles/'+a.id+'/export-state',undefined,404);
 await control(one+'/export-draft',{settings:{target:'concord',routingMode:'per-back',policy:{type:'smart',url:'http://127.0.0.1:1/204'}}});
 const b=await manage(one,'copy','平板'),two=base+'/profiles/'+b.id;
 assert.equal((await state(two)).hasDraft,true);
 assert.equal((await state(two)).automation.enabled,false);
 const links1=(await publication(one)).links,links2=(await publication(two)).links;
 assert.notEqual(new URL(links1.local).search,new URL(links2.local).search);
 await read(links1.local,503);await readFunnel(links2.funnel,503);
 const preview1=await control(one+'/export-preview',{}),preview2=await control(two+'/export-preview',{});
 assert.notEqual(preview1.token,preview2.token);
 await control(two+'/export',{token:preview1.token},400);
 const first=await control(one+'/export',{token:preview1.token});
 await control(two+'/export-draft',{settings:{policy:{type:'select'}}});
 const second=await control(two+'/export',{token:(await control(two+'/export-preview',{})).token});
 assert.notEqual(first,second);
 assert.equal((await read(links1.local)).raw,first);
 assert.equal((await readFunnel(links2.funnel)).raw,second);
 await read(links1.local.replace(a.id,b.id),404);
 await read(links1.local.replace('concord.yaml','chain.yaml'),404);
 await readFunnel(links2.funnel.replace(b.id,a.id),404);
 await readFunnel(links2.funnel.replace('concord.yaml','export-state'),404);
 await assert.rejects(fs.access(f.file('concord')),{code:'ENOENT'});
 for(const [p,intervalMinutes] of [[one,1],[two,10]])await control(p+'/export-automation',{enabled:true,intervalMinutes});
 await manage(one,'rename','平板',400);
 await manage(one,'rename','手机新版');
 const summary=(await state(base)).profiles;
 assert.equal(summary.length,3);
 assert.equal(summary.find(s=>s.id===a.id).name,'手机新版');
 assert.doesNotMatch(JSON.stringify(summary),/token|secret|password|https?:/);
 assert.equal((await state('/ordinary/concord')).profiles.length,1);
 await f.restart();
 assert.deepEqual((await publication(one)).links,links1);
 assert.deepEqual((await publication(base)).links,original.links);
 assert.equal((await state(two)).automation.intervalMinutes,10);
 f.feed.front.push(f.node('新增',19109));
 await f.advance();
 assert.equal((await state(one)).automation.result,'published');
 assert.notEqual((await readFunnel(links1.funnel)).raw,first);
 assert.equal((await read(links2.local)).raw,second);
 await control(one+'/export-rollback',{});
 assert.equal((await read(links1.local)).raw,first);
 const [rotated]=await Promise.all([
  control(two+'/publication-reset',{scope:'funnel'}),
  control(two+'/export-draft',{settings:{policy:{type:'fallback'}}}),
  manage(two,'rename','平板新版')
 ]);
 await readFunnel(links2.funnel,404);
 assert.equal((await readFunnel(rotated.links.funnel)).raw,second);
 await manage(one,'delete');
 await read(links1.local,404);await readFunnel(links1.funnel,404);
 await control(one+'/export-draft',{settings:{}},404);
 const ordinaryBase='/ordinary/concord';
 const {id}=await manage(ordinaryBase,'create','平板新版');
 const ordinary=ordinaryBase+'/profiles/'+id;
 const nodes=Object.values(f.service.manager.data.sources).filter(s=>s.kind==='front'&&s.enabled).flatMap(s=>s.nodes.map(n=>n.key));
 await control(ordinary+'/export-draft',{settings:{selectionMode:'manual',manualNodes:nodes}});
 const raw=await control(ordinary+'/export',{token:(await control(ordinary+'/export-preview',{})).token});
 const other=(await publication(ordinary)).links;
 assert.equal((await read(other.local)).raw,raw);
 assert.equal((await readFunnel(other.funnel)).raw,raw);
 assert.equal((await publication(ordinaryBase)).ready,false);
 const file=f.service.exporters[id].root+'/runtime/export-profile-'+id+'.dpapi';
 await fs.writeFile(file,'broken synthetic record');
 await f.restart();
 assert.equal((await state(ordinaryBase)).unavailableProfiles,1);
 await read(other.local,404);await readFunnel(other.funnel,404);
 assert.equal(await fs.readFile(file,'utf8'),'broken synthetic record');
 assert.equal((await state(base)).profiles.length,2);
 assert.equal((await state(two)).profiles.find(p=>p.id===b.id).name,'平板新版');
 assert.equal((await state(two)).settings.policy.type,'fallback');
 assert.equal((await readFunnel(rotated.links.funnel)).raw,second);
 await read(links1.local,404);
 assert.equal((await publication(base)).ready,false);
});
