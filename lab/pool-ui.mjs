// Local Chrome smoke test. Uses synthetic inventories and isolated databases.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {StabilityStore} from '../mihomo-kuma/stability-store.mjs';
import {ChainStore} from '../mihomo-kuma/chain-store.mjs';
import {ChainCampaign} from '../mihomo-kuma/chain-campaign.mjs';
import {chainReport} from '../mihomo-kuma/chain-api.mjs';
import {createServer} from '../mihomo-kuma/stability-server.mjs';
import {Rotation} from '../mihomo-kuma/rotation.mjs';
import {managePool} from '../mihomo-kuma/pool-management.mjs';

const dir=mkdtempSync(join(tmpdir(),'monitor-pool-'));
const file=join(dir,'chain.sqlite'),store=new StabilityStore(':memory:');
const nodes=(prefix,length)=>Array.from({length},(_,i)=>({
  id:prefix+i,key:prefix+i,sourceId:prefix,sourceName:'Demo '+(i%2+1),region:i%2?'JP':'SG',
  name:(i%2?'Tokyo':'Singapore')+' '+(i+1)+' · '+prefix,configVersion:'demo'
}));
store.start();
const engine=new Rotation(store);
engine.configure({capacity:8});
const fronts=nodes('Entry',Number(process.env.POOL_INVENTORY??24)),backs=nodes('Exit',4);
engine.sync({profile:'local',nodes:fronts,multiSource:true});
await engine.apply();
const chainStore=new ChainStore(file);
const c=new ChainCampaign(chainStore);
const meta={unified:true,fronts,backs,selected:[]};
c.init(meta);c.updateMetadata(meta);
const draft={basis:managePool(c,true).basis,action:'add',ids:['Entry0::Exit0','Entry1::Exit0']};
const {token,at}=managePool(c,true,draft);
managePool(c,true,{...draft,token,at});
store.meta('sources',{version:2,nodes:Object.fromEntries(fronts.map(n=>[n.key,n]))});
chainStore.start();
const pairs=c.batch().targets;
const samples=(db,nodes)=>{
  const now=Date.now(),round='demo';
  nodes.forEach((n,i)=>{
    const id=db.begin({...n,id:n.key},'local',round,now);
    db.complete(id,{code:'HTTP_204_VERIFIED',phase:'evidence',up:true,detectedAt:now,ping:80+i*44});
    if(db===chainStore)db.db.prepare('INSERT INTO chain_observations VALUES(?,?,?)').run(id,c.batch().id,'sample');
  });
  db.confirm(round);
};
samples(store,fronts.slice(0,11));
samples(chainStore,[...pairs,c.pair(meta,'Entry3','Exit0')]);
const speed=(kind,n,i)=>({kind,id:kind+':'+n.key,configVersion:n.configVersion,name:n.name,
  tests:3,count:3,attempts:3,avg:18+i*4,effectiveAvg:18+i*4,downloadScore:75,successRate:1,zeroFailures:true});
const quality={read:()=>({now:Date.now(),config:{dailyMiB:100},schedule:[],runs:[],used:0,
  nodes:[...fronts.slice(0,11).map((n,i)=>speed('ordinary',n,i)),...pairs.map((n,i)=>speed('chain',n,i))]})};
quality.rules=()=>null;
quality.store={settings:()=>({config:{}}),ranking:()=>quality.read().nodes};
const server=createServer(store,{poolChainFile:file,chainReader:o=>chainReport(o,file),quality});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  for(const lang of ['zh-CN','en'])for(const width of [320,390,1440]){
    const page=await browser.newPage({locale:lang,viewport:{width,height:width===320?640:900}});
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    for(const scope of ['ordinary','chain']){
      const base='http://127.0.0.1:'+server.address().port;
      await page.goto(base+(scope==='chain'?'/chain':'/'));
      await page.locator('#pool-manage').click();
      const dialog=page.locator('.pool-dialog');
      const panes=dialog.locator('.pool-pane');
      async function check(step){
        await dialog.locator('.pool-error:empty').waitFor({state:'attached'});
        assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&
          [...d.querySelectorAll('.pool-body,footer,.pool-line,.pool-list,.pool-popup,.pool-metrics')].every(e=>e.scrollWidth<=e.clientWidth+1)&&
          !/\[\[|pool\.[a-z]/.test(d.textContent)),scope+' '+lang+' '+width+' '+step);
        if(process.env.POOL_SCREENSHOTS)await dialog.screenshot({path:join(process.env.POOL_SCREENSHOTS,[lang,width,scope,step].join('-')+'.png')});
      }
      await panes.nth(1).waitFor();
      await dialog.locator('.pool-metrics.limited').first().waitFor();
      await dialog.locator('.pool-metrics.history').first().waitFor();
      await check('members');
      assert.match(await panes.first().locator('.pool-metrics').first().innerText(),/80 ms/);
      assert.ok(await panes.nth(1).locator('.pool-metrics.history').count());
      await panes.first().locator('.pool-metrics').first().click();
      if(scope==='chain'){
        await dialog.locator('.pool-reference summary').click();
        await dialog.locator('.pool-reference dl').first().waitFor();
      }
      await check('detail');
      await page.keyboard.press('Escape');
      await dialog.locator('.pool-filter').click();
      const popup=dialog.locator('.pool-popup');
      await popup.locator('.pool-options select').nth(1).selectOption('slow');
      await popup.locator('.pool-options select').nth(2).selectOption('avg');
      await check('filters');
      await popup.locator('footer .pool-primary').click();
      await dialog.locator('.pool-strip .pool-on').waitFor();
      assert.equal(await panes.first().locator('label').count(),scope==='chain'?2:3);
      assert.ok(await dialog.locator(':scope > footer .pool-primary').isDisabled());
      await dialog.locator('.pool-filter').click();
      await popup.locator('footer button').first().click();
      await dialog.locator('.pool-popup').waitFor({state:'detached'});
      if(scope==='chain'){
        const group=dialog.locator('.pool-exit');
        await group.selectOption('Exit1');
        await dialog.locator('.pool-metrics.none:enabled').first().waitFor();
        assert.equal(await dialog.locator('.pool-metrics.history').count(),0);
        await group.selectOption('Exit0');
        await dialog.locator('.pool-metrics.history').first().waitFor();
      }
      const pin=dialog.locator('.pool-pin'),unpin=dialog.locator('.pool-unpin');
      const checked=panes.first().locator('.pool-line:has(input:checked)');
      const pinned=panes.first().locator('.pool-star[aria-pressed=true]');
      const undo=dialog.locator('.pool-undo'),pref=dialog.locator('.pool-pin-preference input');
      assert.ok(await pin.isDisabled());
      assert.equal(await pref.isChecked(),false);
      if(scope==='chain'){
        const groupStar=dialog.locator('.pool-exit-star');
        await groupStar.click();
        assert.equal(await groupStar.getAttribute('aria-pressed'),'true');
        assert.equal(await pinned.count(),0);
        await undo.click();
        assert.equal(await groupStar.getAttribute('aria-pressed'),'false');
      }
      const firstStar=panes.first().locator('.pool-star').first();
      await firstStar.click();
      assert.equal(await checked.count(),0);
      assert.ok(await firstStar.evaluate(b=>b===document.activeElement));
      await page.keyboard.press('Enter');
      assert.equal(await pinned.count(),0);
      assert.ok(await dialog.locator(':scope > footer .pool-primary').isDisabled());
      await undo.click();assert.equal(await pinned.count(),1);
      await undo.click();
      if(fronts.length>200&&scope==='ordinary'){
        assert.equal(await panes.nth(1).locator('label').count(),80);
        await panes.nth(1).locator('.pool-bar input').check();
        await dialog.locator('.pool-add').click();
        assert.match(await dialog.locator('.pool-impact').innerText(),new RegExp(String(fronts.length)));
        await dialog.locator('.pool-undo').click();
      }
      await panes.nth(1).locator('label').first().click();
      await dialog.locator('.pool-add').click();
      assert.match(await dialog.locator('.pool-impact').innerText(),/\+1/);
      assert.equal(await checked.count(),1);
      assert.equal(await pinned.count(),0);
      await pin.click();assert.equal(await pinned.count(),1);
      await unpin.click();assert.equal(await pinned.count(),0);
      await checked.locator('.pool-star').click();
      assert.equal(await checked.count(),1);
      assert.equal(await pinned.count(),1);
      if(scope==='chain')assert.equal(await dialog.locator('.pool-exit-star').getAttribute('aria-pressed'),'false');
      await panes.first().locator('.pool-line:not(:has(input:checked)) label').first().click();
      assert.ok(await pin.isEnabled()&&await unpin.isEnabled());
      await check('mixed');
      await pin.click();assert.equal(await pinned.count(),2);
      await unpin.click();assert.equal(await pinned.count(),0);
      for(let i=0;i<5;i++)await undo.click();
      assert.equal(await pinned.count(),0);
      await panes.first().locator('label').first().click();
      await dialog.locator('.pool-remove').click();
      assert.match(await dialog.locator('.pool-impact').innerText(),/−1/);
      await page.keyboard.press('Control+z');await page.keyboard.press('Control+z');
      assert.ok(await dialog.locator('.pool-undo').isDisabled());
      const search=dialog.locator('input[type=search]');
      await search.fill('Tokyo');
      const rows=panes.nth(1).locator('label');
      await rows.first().click();await rows.nth(1).click();
      await check('stock');
      await dialog.locator('.pool-add').click();
      await search.fill('');
      await check('preview');
      if(width>1000){
        await rows.first().dragTo(panes.nth(0));
        assert.match(await dialog.locator('.pool-impact').innerText(),/\+3/);
        await page.keyboard.press('Control+z');
      }
      if(scope==='chain'){
        await dialog.locator('.pool-extra summary').click();
        await dialog.locator('.pool-extra select').first().selectOption('Exit1');
        assert.equal(await panes.first().locator('label').count(),4);
        assert.equal(await checked.count(),4);
        assert.equal(await pinned.count(),0);
        await dialog.locator('.pool-undo').click();
      }
      const go=dialog.locator(':scope > footer .pool-primary');
      await go.click();
      await page.waitForSelector('.pool-impact strong');
      await dialog.locator('.pool-history').click();
      await dialog.locator('.pool-log summary').first().click();
      await check('history');
      await go.click();
      await page.waitForSelector('.pool-impact strong');
      await page.keyboard.press('Escape');
      assert.equal((scope==='chain'?managePool(c,true):managePool(engine,false)).members.length,scope==='chain'?2:8);
      await page.locator('#pool-manage').click();
      await dialog.locator('.pool-extra summary').click();
      await pref.check();
      await page.keyboard.press('Escape');
      await page.locator('#pool-manage').click();
      assert.ok(await pref.isChecked());
      await panes.nth(1).locator('label').first().click();
      await dialog.locator('.pool-add').click();
      assert.equal(await checked.locator('.pool-star[aria-pressed=true]').count(),1);
      await go.click();
      await page.waitForSelector('.pool-impact strong');
      const read=()=>scope==='chain'?managePool(c,true):managePool(engine,false);
      assert.equal(read().pins.length,1);
      await dialog.locator('.pool-history').click();
      await go.click();
      await page.waitForSelector('.pool-impact strong');
      assert.equal(read().pins.length,0);
      await page.keyboard.press('Escape');
      if(scope==='chain')await page.locator('#scope').selectOption('combinations');
      await page.locator('#search').fill('Tokyo');
      await page.locator('#grid tbody input[type=checkbox]').first().check();
      await page.locator('#pool-manage').click();
      await dialog.locator('.pool-line input:checked').waitFor();
      assert.equal(await dialog.locator('.pool-line').count(),1);
      assert.equal(await dialog.locator('.pool-line input:checked').count(),1);
      await dialog.locator('.pool-remove').click();
      assert.match(await dialog.locator('.pool-impact').innerText(),/−1/);
      await page.keyboard.press('Escape');
      assert.deepEqual(errors,[]);
      console.log(lang,width,scope,'passed');
    }
    await page.close();
  }
}finally{
  await browser?.close();server.close();store.close();chainStore.close();
  rmSync(dir,{recursive:true,force:true});
}
