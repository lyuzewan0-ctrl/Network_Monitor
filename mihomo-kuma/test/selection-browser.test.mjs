import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './publication-fixture.mjs';

const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
test('tree selection, filtered views, saved snapshots, publish and unattended rotation in Chrome',
 {skip:!executablePath,timeout:150000},async t=>{
 let monitor,advance=false;
 const f=await fixture(t,{evidence:data=>{
  const source=kind=>Object.values(data.sources).find(s=>s.kind===kind&&s.enabled);
  const s=source('front'),b=source('back');
  const e=monitor({sources:{s,b}});
  e.ordinary=s.nodes.map((n,i)=>({...n,active:true,rankingEligible:true,samples:1440,riskScore:i+1,effectiveRegion:'JP'}));
  for(const n of e.chain.ranking.targets){
   n.download={tests:2,count:2,downloadScore:125+n.riskScore};
   if(advance&&n.frontKey===s.nodes[1].key)n.rankingEligible=false;
  }
  return e;
 }});
 if(!f)return;
 monitor=(await import('./chain-client-fixture.mjs')).monitored;
 f.feed.front=Array.from({length:8},(_,i)=>({...f.feed.front[0],name:'东京 · 线路 '+(i+1),port:19110+i}));
 f.feed.back=['新加坡','洛杉矶'].map((name,i)=>({...f.feed.back[0],name,port:19120+i}));
 for(const kind of ['front','back']){
  const {id}=(await f.control('')).sources.find(s=>s.kind===kind);
  await f.control('/settings',{id,enabled:true,intervalMinutes:1440,url:'https://fixtures.invalid/'+kind});
 }
 await f.service.tick();
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath,headless:true,args:['--disable-background-networking']});
 t.after(()=>browser.close());
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1366,height:980}}),errors=[];
 page.setDefaultTimeout(18000);
 const origin='http://127.0.0.1:'+f.ports.web;
 await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',d=>d.accept(d.type()==='prompt'?'快速筛选':undefined));
 const click=s=>page.click(s),match=async text=>page.waitForFunction(text=>document.querySelector('#treeCount').textContent.includes(text),text);
 const shot=async name=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.NM_SELECTION_SCREENSHOTS)await page.locator('#nodes').screenshot({path:join(process.env.NM_SELECTION_SCREENSHOTS,name+'.png')});
 };
 await page.goto(origin+'/chain-export');await click('#chainTab');await click('[data-client=mihomo]');
 for(const id of ['advanced','nodes','rankDetails'])await click('#'+id+'>summary');
 await match('已选 16 / 合格 16');
 assert.equal(await page.locator('#categories > .category').count(),5);
 await page.locator('.recipe-name').first().click();
 await page.locator('.pick-row input').first().uncheck();
 await match('已选 15');
 assert.equal(await page.locator('.pick-head input').first().evaluate(el=>el.indeterminate),true);
 await page.fill('#treeSearch','线路 3');await match('搜索结果 2');
 await page.fill('#treeSearch','');await match('已选 15');
 await page.getByLabel('添加筛选条件').selectOption('downloadScore');
 await page.getByLabel('下载质量分下限').fill('130');
 await page.getByRole('button',{name:'应用条件'}).click();
 await match('已选 12 / 合格 12');
 await page.getByRole('button',{name:'保存预设'}).click();
 await shot('desktop');
 await page.getByLabel('移除下载质量分').click();await match('已选 15');
 await page.getByRole('button',{name:'取消全选',exact:true}).click();
 await match('已选 0');
 await page.locator('.pick-row input').nth(1).check();await match('已选 1 /');
 await page.locator('.pick-head input').last().check();await match('已选 9');
 await page.getByRole('button',{name:'全选并跟随'}).click();await match('已选 16');
 await page.getByLabel('应用筛选预设').selectOption({label:'快速筛选'});
 await match('已选 12');
 await page.setViewportSize({width:390,height:844});await shot('mobile');
 await page.locator('.pick-row input').first().uncheck();await match('已选 11');
 await click('#professional>summary');await click('#treeQuantity>summary');
 await page.getByLabel('默认数量方式').selectOption('drop');await match('名额内 9');
 await click('#generate');await page.waitForSelector('#copyPrimary',{timeout:35000});
 const item=(await f.control('/export-index')).items.find(p=>p.publishedAt);
 const m=f.service.exporters[item.id];
 assert.equal(m.publishedLast.selected.length,9);
 assert.equal(m.current().filters.conditions[0].min,130);
 assert.equal(m.current().tree.exclude.length,1);
 advance=true;
 await f.advance(61*60000);
 assert.equal(m.automation().result,'unchanged');
 await page.goto(origin+'/chain-export');
 for(const id of ['advanced','nodes','rankDetails'])await click('#'+id+'>summary');
 await match('已选 8 / 合格 8');
 await page.locator('.pick-head input').first().uncheck();await match('已选 0');
 assert.deepEqual(errors,[]);
});
