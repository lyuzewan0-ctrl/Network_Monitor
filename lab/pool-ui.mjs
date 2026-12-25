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
const server=createServer(store,{poolChainFile:file,chainReader:o=>chainReport(o,file)});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  for(const lang of ['zh-CN','en'])for(const width of [320,390,1440]){
    const page=await browser.newPage({locale:lang,viewport:{width,height:width===320?640:900}});
    page.setDefaultTimeout(7000);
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
          [...d.querySelectorAll('.pool-body,footer,.pool-line,.pool-list')].every(e=>e.scrollWidth<=e.clientWidth+1)&&
          !/\[\[|pool\.[a-z]/.test(d.textContent)),scope+' '+lang+' '+width+' '+step);
        if(process.env.POOL_SCREENSHOTS)await dialog.screenshot({path:join(process.env.POOL_SCREENSHOTS,[lang,width,scope,step].join('-')+'.png')});
      }
      await panes.nth(1).waitFor();
      await check('members');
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
        await dialog.locator('.pool-undo').click();
      }
      const go=dialog.locator('footer .pool-primary');
      await go.click();
      await page.waitForSelector('.pool-impact strong');
      await dialog.locator('.pool-history').click();
      await dialog.locator('.pool-log summary').first().click();
      await check('history');
      await go.click();
      await page.waitForSelector('.pool-impact strong');
      await page.keyboard.press('Escape');
      assert.equal((scope==='chain'?managePool(c,true):managePool(engine,false)).members.length,scope==='chain'?2:8);
      assert.deepEqual(errors,[]);
      console.log(lang,width,scope,'passed');
    }
    await page.close();
  }
}finally{
  await browser?.close();server.close();store.close();chainStore.close();
  rmSync(dir,{recursive:true,force:true});
}
