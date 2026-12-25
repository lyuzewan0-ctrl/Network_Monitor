// Standalone Windows acceptance test. All listeners, nodes and vaults are synthetic.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fixture} from './publication-fixture.mjs';

const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
test('desktop and mobile publish, edit, manage and recover',{timeout:200000,skip:!executablePath},async t=>{
 let healthy=true,digest;
 const f=await fixture(t,{evidence:data=>{
  const nodes=kind=>Object.values(data.sources).filter(s=>s.kind===kind&&s.enabled).flatMap(s=>s.nodes);
  const ordinary=nodes('front').map((n,i)=>({key:n.key,configVersion:n.configVersion,active:true,effectiveRegion:'US',
   rankingEligible:healthy,samples:healthy?1440:0,riskScore:i+1,p95:50,failureRate:0}));
  const targets=nodes('back').flatMap(b=>nodes('front').map((n,i)=>({
   key:digest(['chain-link-v1',n.sourceId,n.key,b.sourceId,b.key]),configVersion:digest([n.configVersion,b.configVersion]),
   frontKey:n.key,backKey:b.key,coverage:{ratio:1},rankingEligible:healthy,samples:1440,riskScore:i+1,p95:60
  })));
  return {healthy:true,ordinary,chain:{batch:{targets},ranking:{targets},exits:[]}};
 }});
 if(!f)return;
 ({digest}=await import('../core.mjs'));
 for(const kind of ['front','back']){
  const {id}=(await f.control('')).sources.find(s=>s.kind===kind);
  await f.control('/settings',{id,enabled:true,intervalMinutes:1440,url:'https://fixtures.invalid/'+kind});
 }
 await f.service.tick();
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath,headless:true,args:['--disable-background-networking']});
 t.after(()=>browser.close());
 const page=await browser.newPage({locale:'zh-CN',permissions:['clipboard-read','clipboard-write'],viewport:{width:1366,height:940}});
 await page.addInitScript(()=>{
  let clipboard='';
  Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{clipboard=v;},readText:async()=>clipboard}});
 });
 const url='http://127.0.0.1:'+f.ports.web+'/chain-export';
 const errors=[],routes=[];
 await page.route('**/*',r=>new URL(r.request().url()).origin===new URL(url).origin?r.continue():r.abort());
 page.on('pageerror',err=>{console.error(err.message,err.stack);errors.push(err.message);});
 page.on('request',r=>routes.push(new URL(r.url()).pathname));
 page.on('response',r=>{if(r.status()>=400)console.error(r.status(),new URL(r.url()).pathname);});
 page.setDefaultTimeout(20000);
 const shot=async name=>{
  if(process.env.PUBLISH_SCREENSHOTS)await page.screenshot({path:process.env.PUBLISH_SCREENSHOTS+'/'+name+'.png',fullPage:true});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 };
 const click=selector=>page.locator(selector).first().click();
 const text=id=>page.locator('#'+id).innerText();
 const index=async()=> (await f.control('/export-index')).items;
 try{
  const cards=()=>page.locator('#clients button').evaluateAll(buttons=>buttons.map(b=>({
   id:b.dataset.client,name:b.textContent,icon:b.querySelector('svg path')?.getAttribute('d'),
   selected:b.getAttribute('aria-pressed')
  })));
  for(const chain of [true,false]){
   await page.goto(url);
   if(chain)await click('#chainTab');
   await click('[data-client=shadowrocket]');
   const before=await cards();
   assert.equal(new Set(before.map(c=>c.name)).size,chain?12:14);
   assert.ok(before.every(c=>c.icon));
   assert.deepEqual(before.filter(c=>c.selected==='true').map(c=>c.id),['shadowrocket']);
   await click('#advanced>summary');
   await page.waitForSelector('#categories');
   assert.deepEqual(await cards(),before);
   await click('#advanced>summary');
   assert.deepEqual(await cards(),before);
  }
  routes.length=0;
  await page.goto(url);
  await page.waitForSelector('#clients button');
  assert.equal(await page.locator('#clients button').count(),14);
  assert.equal(await page.locator('#management').isVisible(),false);
  await shot('home');
  await click('[data-client=concord]');
  assert.equal(routes.some(x=>x.includes('export-preview')||x.includes('export-state')),false);
  await page.locator('#generate').dblclick();
  await page.waitForSelector('#copyPrimary',{timeout:30000});
  await shot('success');
  await click('#copyPrimary');
  await page.waitForFunction(()=>document.querySelector('#importStatus').textContent.includes('已复制'));
  const [item]=await index();
  assert.equal((await index()).length,1);
  assert.equal(item.ordinary,true);assert.equal(item.count,2);
  assert.ok(item.enabled&&item.intervalMinutes===60);
  const exp=f.service.exporters[item.id];
  assert.equal(exp.current().policy.type,'smart');
  const link=f.service.publications[item.id].links().local;
  assert.ok(await page.evaluate(()=>navigator.clipboard.readText())===link);
  await click('#modify');
  await page.waitForSelector('#categories');
  await shot('advanced');
  await click('#nodes>summary');await click('#rankDetails>summary');
  await page.waitForSelector('#exitEditor .recipe-name');await shot('nodes');
  await click('#nodes>summary');await click('#updates>summary');
  await page.fill('#autoInterval','17');
  await click('#generate');
  await page.waitForSelector('#copyPrimary',{timeout:30000});
  assert.equal((await index())[0].intervalMinutes,17);
  assert.ok(f.service.publications[item.id].links().local===link);
  await page.goto(url);await click('#chainTab');await click('[data-client=mihomo]');
  await click('#advanced>summary');await page.waitForSelector('#categories');
  await click('#nodes>summary');await click('#rankDetails>summary');
  await page.waitForSelector('#exitEditor .recipe-name');
  await click('#nodes>summary');await click('#generate');
  await page.waitForSelector('#copyPrimary',{timeout:30000});
  const chain=(await index()).find(p=>!p.ordinary);
  assert.equal(chain.count,1);
  assert.equal(f.service.exporters[chain.id].current().policy.type,'fallback');
  await page.goto(url);await page.setViewportSize({width:390,height:844});
  await page.waitForSelector('.subscription');await shot('mobile');
  await click('.row-actions summary');await shot('menu');
  await click('text=更新记录');await page.waitForSelector('#records[open]');await click('#records button');
  await click('[data-client=shadowrocket]');
  page.once('dialog',d=>d.dismiss());
  await click('#generate');
  await page.waitForFunction(()=>!document.querySelector('#generate').disabled&&location.search.includes('profile='));
  assert.equal((await index()).filter(p=>p.publishedAt).length,2);
  page.once('dialog',d=>d.accept());
  await click('#generate');await page.waitForSelector('#qrPublic',{timeout:30000});
  await click('#qrPublic');await page.waitForSelector('#qrCanvas');
  await click('#qrClose');await shot('mobile-success');
  await page.goto(url);
  const menuAction=async name=>{
   await click('.row-actions summary');
   await page.getByRole('button',{name,exact:true}).first().click();
  };
  page.once('dialog',d=>d.accept('独立副本'));
  await menuAction('复制为新订阅');
  await page.waitForSelector('#categories');
  assert.match(await text('editing'),/独立副本/);
  await page.goto(url);
  const copied=page.locator('.subscription').filter({hasText:'独立副本'});
  await copied.locator('summary').click();
  page.once('dialog',d=>d.accept('改名副本'));
  await copied.getByText('重命名').click();
  const renamed=page.locator('.subscription').filter({hasText:'改名副本'});
  await renamed.locator('summary').click();
  page.once('dialog',d=>d.accept());
  await renamed.getByText('删除订阅').click();
  await renamed.waitFor({state:'detached'});
  assert.equal((await index()).length,3);
  await click('#advanced>summary');await page.waitForSelector('#categories');
  await click('#nodes>summary');await page.selectOption('#rankWindow','6h');
  page.once('dialog',d=>d.accept());
  await click('#defaults');
  assert.equal(await page.inputValue('#rankWindow'),'24h');
  assert.equal(await page.inputValue('#autoInterval'),'60');
  await click('#advanced>summary');
  healthy=false;
  await click('#generate');
  await page.waitForSelector('#error:not(:empty)');await shot('empty');
  assert.match(await text('error'),/达标|选择|留存/);
  const before=exp.publishedLast;
  await f.advance(61*60000);
  assert.equal(exp.automation().result,'failed');
  assert.equal(exp.publishedLast,before);
  assert.equal(errors.length,0);
 }catch(e){
  console.error('UI',await text('error'),await text('actionError'),await text('status'));
  if(process.env.PUBLISH_SCREENSHOTS)await page.screenshot({path:process.env.PUBLISH_SCREENSHOTS+'/failure.png',fullPage:true});
  throw e;
 }
});
