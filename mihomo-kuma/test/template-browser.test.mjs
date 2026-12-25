import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {fixture} from './publication-fixture.mjs';
const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>existsSync(p));
test('native profile matrix in isolated desktop and mobile browsers',{skip:!executablePath,timeout:600000},async t=>{
 let monitor;
 const f=await fixture(t,{evidence:data=>{
  const source=kind=>Object.values(data.sources).find(n=>n.kind===kind&&n.enabled);
  const s=source('front'),b=source('back');
  return {...monitor({sources:{s,b}}),ordinary:s.nodes.map((n,i)=>({key:n.key,configVersion:n.configVersion,active:true,
   samples:500,riskScore:i,p95:10,rankingEligible:true,effectiveRegion:'JP'}))};
 }});
 if(!f)return;
 monitor=(await import('./chain-client-fixture.mjs')).monitored;
 const {clients,clientFor}=await import('../export-clients.mjs');
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath,headless:true,args:['--disable-background-networking']});
 t.after(()=>browser.close());
 const page=await browser.newPage({locale:'zh-CN',acceptDownloads:true});
 const origin='http://127.0.0.1:'+f.ports.web,errors=[];
 page.setDefaultTimeout(16000);
 await page.route('**/*',r=>r.request().url().startsWith(origin+'/')||r.request().url().startsWith('blob:')?r.continue():r.abort());
 page.on('pageerror',e=>errors.push(e.name));
 page.on('dialog',d=>d.accept());
 for(const kind of ['front','back']){
  f.feed[kind]=[1,2].map(i=>({name:kind+i,server:'127.0.0.1',port:(kind==='front'?18000:18200)+i,
   type:'ss',cipher:'aes-128-gcm',password:'synthetic-password'}));
  const {id}=(await f.control('')).sources.find(n=>n.kind===kind);
  await f.control('/settings',{id,enabled:true,intervalMinutes:60,url:'https://fixtures.invalid/'+kind});
 }
 await f.service.tick();
 const ready=async()=>{
  await page.waitForSelector('#categories');
  for(const id of ['nodes','more','templates'])if(await page.isVisible('#'+id))await page.click('#'+id+'>summary');
 };
 const saved=[];
 for(const [target,base] of Object.entries(clients))for(const ordinary of [true,false]){
  if(!ordinary&&!base.chain)continue;
  await t.test(target+(ordinary?' ordinary':' chain'),async()=>{
   const prefix=ordinary?'/ordinary':'';
   const call=(id,action,body)=>f.control(prefix+(id?'/profiles/'+id:'')+'/'+action+'?target='+target,body);
   const {id}=await call('','export-profiles',{action:'create',name:'实验室'});
   const api=(action,body)=>call(id,action,body);
   const url=origin+'/chain-export?target='+target+'&profile='+id+(ordinary?'&kind=ordinary':'');
   await page.goto(url);await ready();
   const s=(await api('export-state')).settings,c=clientFor(target,ordinary,s.format);
   assert.equal(s.policy.type,c.policies.includes('smart')?'smart':c.policies.includes('fallback')?'fallback':'select');
   assert.equal(s.window,'24h');assert.equal(s.allowNewAdmissions,false);
   assert.equal(s.dnsMode,'default');
   if(!ordinary){
    assert.equal(s.scope,'pool');assert.equal(s.perBackLimit,c.single?1:5);
    assert.equal(s.routingMode,'per-back');assert.equal(s.groupScope,'all');
   }else assert.equal(s.by,'risk');
   assert.equal(await page.inputValue('#outputFormat'),s.format);
   for(const width of [1280,390]){
    await page.setViewportSize({width,height:850});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await page.isVisible('#scenarioPanel'),!c.nodes);
    if(!ordinary)assert.equal(await page.isVisible('#fixedBack'),!!c.single);
   }
   if(!ordinary&&c.single){await page.waitForSelector('#fixedBack option:nth-child(2)',{state:'attached'});await page.selectOption('#fixedBack',{index:1});}
   if(!c.nodes){
    assert.equal(await page.inputValue('#scene'),'smart');
    await page.selectOption('#scene','ai');
   }else await page.selectOption('#outputFormat','uri');
   const publish=async()=>{
    await page.click('#generate');await page.waitForSelector('#publishedDownload');
    const [file]=await Promise.all([page.waitForEvent('download'),page.click('#publishedDownload')]);
    assert.ok(file.suggestedFilename().endsWith('.'+c.extension));
    const body=await readFile(await file.path(),'utf8');await file.delete();
    assert.equal(await page.isVisible('#copyPrimary'),true);
    return body;
   };
   const first=await publish(),{links}=await api('publication-state');
   assert.ok(new URL(links.local).pathname.endsWith('.'+c.extension));
   const reply=await f.read(links.local);
   assert.equal(reply.raw,first);
   assert.equal(reply.headers['content-type'],c.mime+'; charset=utf-8');
   assert.ok(reply.headers['content-disposition'].endsWith('.'+c.extension+'"'));
   await f.read(links.local,304,{'If-None-Match':reply.headers.etag});
   await page.click('#modify');await ready();
   if(!c.nodes){
    assert.equal(await page.inputValue('#scene'),'ai');
    await page.selectOption('#scene','streaming');
   }else await page.selectOption('#outputFormat','base64');
   const second=await publish();
   assert.notEqual(first,second);
   assert.equal((await f.readFunnel(links.funnel)).raw,second);
   await api('export-rollback',{});
   assert.equal((await f.read(links.local)).raw,first);
   saved.push({api,links,first});
  });
 }
 await t.test('Shadowrocket Mieru publication and redacted skipped paths',async()=>{
  f.feed.front=[
   ...[1,2].map(i=>({name:'测试前置'+i,type:'mieru',transport:'TCP',server:'127.0.0.1',port:18210+i,username:'lab'+i,password:'fixture-private'})),
   {name:'未转换',type:'snell',version:4,psk:'fixture-private',server:'127.0.0.1',port:18213}
  ];
  await f.advance(3700000);
  const {id}=await f.control('/export-profiles?target=shadowrocket',{action:'create',name:'Mieru 实验'});
  await page.goto(origin+'/chain-export?target=shadowrocket&profile='+id);await ready();
  await page.click('#review>summary');
  const details=page.locator('#previewBody details').filter({hasText:'跳过与阻断明细'});
  await details.locator('summary').click();
  assert.match(await details.innerText(),/snell/);
  assert.doesNotMatch(await details.innerText(),/fixture-private|127\.0\.0\.1/);
  for(const width of [390,1280]){
   await page.setViewportSize({width,height:850});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.click('#generate');
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#publishedDownload')]);
  const output=await readFile(await download.path(),'utf8');await download.delete();
  assert.equal(output.match(/ = mieru,/g)?.length,2);
  assert.equal(output.match(/chain=前置/g)?.length,4);
  assert.doesNotMatch(output,/snell|DIRECT/);
 });
 assert.deepEqual(errors,[]);
 await f.restart();
 for(const {api,links,first} of saved){
  assert.deepEqual((await api('publication-state')).links,links);
  assert.equal((await f.read(links.local)).raw,first);
 }
});
