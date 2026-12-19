import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const repo = fileURLToPath(new URL('../',import.meta.url));

// Install only the root lockfile's packages and public sources. Deliberately
// omit every local setting, database, kernel, plugin and sibling application.
test('standalone Web with no Webshare, proxy-sync, PM2, desktop client or kernels',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nm-web-'));
  t.after(async()=>{
    assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));
    assert.match(path.basename(dir),/^nm-web-/);
    await fs.rm(dir,{recursive:true,force:true});
  });
  const copy=relative=>fs.cp(path.join(repo,relative),path.join(dir,relative),{recursive:true});
  const lock=JSON.parse(await fs.readFile(path.join(repo,'package-lock.json'),'utf8'));
  for(const name of Object.keys(lock.packages).filter(Boolean)){
    assert.match(name,/^node_modules\/[a-z0-9-]+$/);
    await copy(name);
  }
  for(const name of ['package.json','network-monitor.config.cjs','platform','shared','mihomo-kuma/stability-web']) await copy(name);
  for(const name of await fs.readdir(path.join(repo,'mihomo-kuma'))) if(name.endsWith('.mjs')) await copy('mihomo-kuma/'+name);
  const run=promisify(execFile);
  const {stdout}=await run(process.execPath,['--input-type=module','-e',[
    "import assert from 'node:assert/strict';",
    "import {createServer} from './mihomo-kuma/stability-server.mjs';",
    "import {StabilityStore} from './mihomo-kuma/stability-store.mjs';",
    "import './mihomo-kuma/subscription-service.mjs';",
    "import './mihomo-kuma/service.mjs';",
    "import './mihomo-kuma/chain-service.mjs';",
    "const store=new StabilityStore();",
    "const server=createServer(store,{subscriptionClient:async()=>{throw Error('unavailable');}});",
    "await new Promise(r=>server.listen(0,'127.0.0.1',r));",
    "const get=route=>fetch('http://127.0.0.1:'+server.address().port+route);",
    "try {",
    "  assert.equal((await get('/api/subscriptions')).status,503);",
    "  assert.match(await (await get('/')).text(),/Network Monitor/);",
    "  assert.equal((await get('/api/exclusions')).status,200);",
    "  console.log('standalone-ok');",
    "} finally { server.close();store.close(); }",
  ].join('\n')],{cwd:dir,env:{...process.env,NETWORK_MONITOR_CONFIG:'',NODE_PATH:''},windowsHide:true,timeout:15000});
  assert.equal(stdout.trim(),'standalone-ok');
});
