import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {digest} from '../mihomo-kuma/core.mjs';
import {pipeName,sqliteLock,acquireServiceLock} from '../platform/lock.mjs';

test('all four process locks match the exact pre-upgrade Windows names',()=>{
  const root='C:\\Dev\\Mixed Case\\目录';
  for (const service of ['mihomo-kuma','mihomo-chain','nm-compare']) {
    assert.equal(pipeName(service,root),'\\\\.\\pipe\\'+service+'-'+digest(root.toLowerCase()));
  }
  const id=createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,16);
  assert.equal(pipeName('network-connectivity',root),'\\\\.\\pipe\\network-connectivity-'+id);
  assert.throws(()=>pipeName('../unsafe',root),/LOCK_SERVICE_INVALID/);
});

for (const [kind,lock] of [['native',acquireServiceLock],['sqlite',sqliteLock]]) {
  test(kind+' locks exclude overlapping writers and recover when an owner exits without closing',
    {timeout:15000},async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'nm-lock-'));
    const moduleURL=new URL('../platform/lock.mjs',import.meta.url).href;
    const code='import {'+lock.name+' as lock} from '+JSON.stringify(moduleURL)+';\n'+
      "const held=await lock('mihomo-kuma',process.argv[1]);process.send('ready');"+
      "process.on('message',()=>process.exit(0));";
    const child=spawn(process.execPath,['--input-type=module','-e',code,root],
      {windowsHide:true,stdio:['ignore','ignore','inherit','ipc']});
    const exited=once(child,'exit');
    try {
      assert.equal((await Promise.race([once(child,'message'),exited]))[0],'ready');
      await assert.rejects(lock('mihomo-kuma',root),/LOCK_DENIED|database is locked/);
      const other=await lock('mihomo-chain',root);
      other.close();
      child.send('exit');
      assert.equal((await exited)[0],0);
      const replacement=await lock('mihomo-kuma',root);
      replacement.close();
    } finally {
      if (child.exitCode===null) child.kill();
      await exited;
      assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
      assert.match(path.basename(root),/^nm-lock-/);
      await fs.rm(root,{recursive:true,force:true});
    }
  });
}
