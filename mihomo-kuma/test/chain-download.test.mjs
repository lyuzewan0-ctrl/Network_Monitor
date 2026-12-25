import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './publication-fixture.mjs';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';

const headers={'Content-Type':'application/json','X-Rotation-Control':'1'};
test('isolated chain publication, confirmation, named profiles, ETags, restart, browser and rollback',
 {skip:process.platform!=='win32',timeout:240000},async t=>{
 // Defer all application imports until the random port map is installed.
 let monitored;
 const f=await fixture(t,{evidence:data=>{
  const pick=kind=>Object.values(data.sources).find(s=>s.kind===kind&&s.enabled);
  return monitored({sources:{s:pick('front'),b:pick('back')}});
 }});
 if(!f)return;
 const lab=await import('./chain-client-fixture.mjs');
 monitored=lab.monitored;
 const {clientFor}=await import('../export-clients.mjs');
 const keys={};
 for(const kind of ['front','back']){
  const {id}=(await f.control('')).sources.find(s=>s.kind===kind);
  keys[kind]=id;
  await f.control('/settings',{id,enabled:true,intervalMinutes:5,url:'https://fixtures.invalid/'+kind});
 }
 await f.service.tick();
 const fixedBack=f.service.manager.data.sources[keys.back].nodes[0].key;
 const saved=new Map();
 for(const target of lab.chainTargets){
  const c=clientFor(target,false);
  const api=(route,value,status)=>f.control('/'+route+'?target='+target,value,status);
  const state=await api('export-state');
  assert.equal(state.settings.scene,'smart');
  assert.equal(state.settings.exitMode,c.single?'fixed':'pool');
  await api('export-draft',{settings:{fixedBack}});
  const p=await api('export-preview',{});
  assert.deepEqual(p.errors,[],target);
  const before=await api('publication-state');
  await f.read(before.links.local,503);
  const path='/api/subscriptions/export?target='+target;
  const bad=await f.request(f.ports.web,path,{headers,body:{token:p.token},status:400});
  assert.match(bad.raw,/CONFIRM_REQUIRED/);
  const r=await f.request(f.ports.web,path,{headers,body:{token:p.token,confirm:p.token}});
  const download=await f.read(before.links.local);
  assert.equal(download.raw,r.raw);
  assert.equal(download.headers['content-type'],c.mime+'; charset=utf-8');
  assert.equal(download.headers['content-type'],r.headers['content-type']);
  assert.ok(download.headers['content-disposition'].endsWith('.'+c.extension+'"'));
  await f.read(before.links.local,304,{'If-None-Match':download.headers.etag});
  assert.equal((await f.readFunnel(before.links.funnel)).raw,r.raw);
  saved.set(target,{link:before.links.local,output:r.raw});
  const ordinary=await f.control('/ordinary/publication-state?target='+target);
  assert.notEqual(new URL(ordinary.links.local).pathname,new URL(before.links.local).pathname);
  await f.read(new URL(before.links.local).pathname+new URL(ordinary.links.local).search,404);
 }
 await f.restart();
 for(const [target,{link,output}] of saved){
  assert.equal((await f.read(link)).raw,output,target);
  assert.equal((await f.control('/publication-state?target='+target)).links.local,link);
 }
 const browserPath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>existsSync(p));
 await t.test('Shadowrocket mobile conf, consent, update and rollback',{skip:!browserPath},async t=>{
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844},acceptDownloads:true});
  page.setDefaultTimeout(12000);
  const origin='http://127.0.0.1:'+f.ports.web,errors=[];
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')||r.request().url().startsWith('blob:')?r.continue():r.abort());
  page.on('pageerror',e=>errors.push(e.name));
  const ready=async()=>{
   await page.click('#advanced>summary');await page.waitForSelector('#categories');
   for(const id of ['more','nodes','templates'])await page.click('#'+id+'>summary');
  };
  await page.goto(origin+'/chain-export?target=shadowrocket');await ready();
  await page.click('#chainMatrix summary');
  assert.equal(await page.locator('.evidence-row').count(),14);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.selectOption('#exitMode','fixed');await page.selectOption('#fixedBack',fixedBack);
  await page.click('#review>summary');
  await page.waitForFunction(()=>document.querySelector('#actionStatus').textContent.includes('就绪'));
  const id=new URL(page.url()).searchParams.get('profile');
  const publication=()=>f.control('/profiles/'+id+'/publication-state?target=shadowrocket');
  page.once('dialog',d=>d.dismiss());
  await page.click('#generate');
  await page.waitForSelector('#generate:enabled');assert.equal((await publication()).ready,false);
  page.on('dialog',d=>d.accept());
  const publish=async()=>{
   await page.click('#generate');
   const [file]=await Promise.all([page.waitForEvent('download'),page.click('#publishedDownload')]);
   assert.ok(file.suggestedFilename().endsWith('.conf'));
   const output=await readFile(await file.path(),'utf8');await file.delete();
   assert.match(output,/close-if-proxy-chain-missing = true/);
   return output;
  };
  const first=await publish(),link=(await publication()).links.local;
  assert.equal((await f.read(link)).raw,first);
  await page.click('#modify');await page.click('#strategy>summary');
  assert.equal(await page.inputValue('#policy-type'),'fallback');
  await page.selectOption('#policy-type','select');
  const second=await publish();
  assert.notEqual(first,second);assert.equal((await f.read(link)).raw,second);
  await page.click('#modify');await page.click('#updates>summary');
  await page.getByText('版本回滚',{exact:true}).click();await page.click('#rollback');
  await page.waitForFunction(()=>document.querySelector('#autoFeedback').textContent.includes('回滚成功'));
  assert.equal((await f.read(link)).raw,first);
  await page.goto(origin+'/chain-export?target=v2rayng');await ready();
  assert.equal(await page.locator('#modePicker').isVisible(),false);
  assert.equal(await page.locator('#fixedBack').isVisible(),true);
  assert.equal(await page.locator('#businessPanel').isVisible(),true);
  assert.equal(await page.locator('#groupDefault').isVisible(),false);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
 });
});
