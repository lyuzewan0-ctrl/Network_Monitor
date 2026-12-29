// Run in a new, disposable extraction only. Never open an existing vault.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(process.argv[2]);
const cwd=path.join(root,'app');
const env={...process.env, PATH:process.env.SystemRoot+'\\System32;'+process.env.SystemRoot+'\\System32\\WindowsPowerShell\\v1.0;'+process.env.SystemRoot};
delete env.NETWORK_MONITOR_CONFIG;
delete env.NODE_PATH;
delete env.NODE_OPTIONS;
const ports={web:43172,subscriptions:43173,publication:43174};
const runtime=path.join(cwd,'mihomo-kuma/runtime');
assert.equal(await fs.stat(runtime).then(()=>true,e=>{if(e.code!=='ENOENT')throw e;return false;}),false);
await fs.writeFile(path.join(cwd,'network-monitor.local.json'), JSON.stringify({ports}),{flag:'wx'});
const exe=path.join(root,'Network Monitor.exe');
async function verifyExe(code) {
  const proc=spawn(exe,['--check'],{cwd:root,env,windowsHide:true});
  const [rc]=await once(proc,'exit');
  console.log('Launcher exit',rc);
  assert.equal(rc,code);
}
const app=spawn(path.join(cwd,'node.exe'),['portable/launcher.mjs'],{cwd,env,windowsHide:true});
const done=once(app,'exit');
app.stderr.pipe(process.stderr);
try {
  let count=0;
  for await(const line of createInterface({input:app.stdout})){
    console.log(line);
    if(line.startsWith('ERROR')) throw Error(line);
    if(!line.startsWith('READY')) continue;
    assert.equal(line,'READY '+ports.web+' '+(count===1?'1':'0'));
    if(!count) {
      await verifyExe(1); // an occupied port must fail closed
      for(const page of ['/','/subscriptions','/chain','/history','/export-qr.js','/api/subscriptions']){
        const r=await fetch('http://127.0.0.1:'+ports.web+page,{signal:AbortSignal.timeout(30000)});
        console.log(page,r.status);
        assert.equal(r.status,200);
        assert.ok((await r.text()).length>0);
      }
    }
    if(++count===3) break;
    app.stdin.write('chain\n');
  }
  assert.equal(count,3);
}finally{
  app.stdin.end();
  const [rc]=await done;
  assert.equal(rc,0);
}
const vaults=async()=> (await fs.readdir(runtime)).filter(f=>f.endsWith('.dpapi')).sort();
const before=await vaults();
assert.ok(before.length);
await verifyExe(0);
assert.deepEqual(await vaults(),before);
console.log('Isolated startup, occupied ports, chain on/off, shutdown and restart passed');
