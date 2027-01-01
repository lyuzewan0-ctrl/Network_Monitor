// Run from the repository root on Windows. All requests use intercepted, synthetic data.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
const css=readFileSync('desktop/fluent.css','utf8');
const install=readFileSync('desktop/fluent.js','utf8');
const executablePath=[process.env.NM_BROWSER,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
const pages={'/':'workspace','/chain':'workspace','/history':'workspace','/subscriptions':'workspace',
  '/connectivity':'connectivity','/chain-export':'export','/rules':'rules','/exclusions':'exclusions'};

test('Control center and all eight desktop views', {timeout:120000},async t=>{
  const browser=await chromium.launch({executablePath,headless:true});
  t.after(()=>browser.close());
  for(const [lang,dark,width] of [['zh-CN',true,802],['en',false,1150],['zh-CN',false,620],['en',true,810]]){
    await t.test(lang+' '+(dark?'dark':'light')+' '+width,async()=>{
      const p=await browser.newPage({viewport:{width,height:710}});
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      await p.addInitScript(()=>{
        const host=new EventTarget();
        window.chrome.webview=host;
        window.ops=[];
        host.postMessage=key=>window.ops.push(key);
      });
      await p.goto(pathToFileURL('desktop/welcome.html').href);
      await p.evaluate(s=>chrome.webview.dispatchEvent(new MessageEvent('message',{data:s})),
        {lang,dark,theme:dark?'dark':'light',online:true,login:true,host:true,chain:false,origin:'http://127.0.0.1:12345',phase:'READY 12345 0'});
      assert.equal(await p.locator('#login').getAttribute('aria-checked'),'true');
      await p.locator('#login').click();
      await p.locator('#theme').selectOption('auto');
      await p.locator('#language').selectOption(lang==='en'?'zh-CN':'en');
      assert.deepEqual(await p.evaluate(()=>window.ops),['login','auto',lang==='en'?'zh-CN':'en']);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.deepEqual(errors,[]);
      await p.addInitScript({content:'('+install+')('+JSON.stringify(css)+','+dark+');'});
      await p.route('**/*',route=>{
        const {pathname}=new URL(route.request().url());
        if(pages[pathname]){
          const html=readFileSync('mihomo-kuma/stability-web/'+pages[pathname]+'.html','utf8');
          // Load page markup with real styles and translations but no network-backed controllers.
          return route.fulfill({contentType:'text/html; charset=utf-8',body:html.replace(/<script[^>]+src="\/[^"]+\.js"><\/script>/g,''),
            headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"}});
        }
        const path=pathname.endsWith('i18next.js')?'node_modules/i18next/dist/esm/i18next.js':'mihomo-kuma/stability-web'+pathname;
        if(!/^\/[\w.-]+\.(css|mjs)$/.test(pathname)&&!pathname.endsWith('i18next.js'))return route.abort();
        return route.fulfill({path,contentType:path.endsWith('css')?'text/css':'text/javascript'});
      });
      for(const url of Object.keys(pages)){
        await p.goto('http://127.0.0.1:43172'+url+'#nm-language='+lang);
        await p.waitForSelector('.nm-ready .nm-heading');
        const result=await p.evaluate(()=>{
          const s=e=>getComputedStyle(document.querySelector(e));
          return {width:document.documentElement.scrollWidth,nav:s('.app-nav').display,
            bg:s('body').backgroundColor,heading:s('h1').fontSize,language:!!document.querySelector('#language')};
        });
        assert.equal(result.nav,'none');
        assert.equal(result.bg,dark?'rgb(39, 39, 39)':'rgb(250, 250, 250)');
        assert.ok(result.language);
        assert.ok(result.width<=width,url+' overflowed to '+result.width);
        assert.deepEqual(errors,[]);
      }
      await p.close();
    });
  }
});
