import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readFile,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {connections} from '../local.mjs';
import {expectedProcesses,validateSaved} from '../background-start.mjs';
import {StabilityStore} from '../stability-store.mjs';

test('binding loads without Kuma installation or login configuration; startup requires only five project services',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'standalone-binding-'));
  try{
    const file=path.join(dir,'binding.json');await writeFile(file,JSON.stringify({controller_transport:'named-pipe',controller_pipe:'\\\\.\\pipe\\fixture'}));
    const result=await connections(file);assert.equal(typeof result.get,'function');assert.equal(result.login,undefined);
    assert.equal(Object.keys(expectedProcesses).length,5);assert.equal(expectedProcesses['uptime-kuma'],undefined);
    const saved=Object.entries(expectedProcesses).map(([name,pm_exec_path])=>({name,pm_exec_path,autorestart:true,status:'online'}));
    assert.doesNotThrow(()=>validateSaved(saved));
  }finally{assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('standalone-binding-'));await rm(dir,{recursive:true,force:true});}
});
test('local membership commits atomically and preserves legacy identity/history',()=>{
  const s=new StabilityStore(':memory:');
  try{
    const node={key:'stable-key',name:'Node',region:'JP',monitorId:123};s.start();s.syncNodes('profile',[node]);
    const before=s.db.prepare('SELECT * FROM nodes').get();
    assert.throws(()=>s.transaction(()=>{s.syncNodes('profile',[]);throw Error('DISK_FAILURE');}),/DISK_FAILURE/);
    assert.deepEqual(s.db.prepare('SELECT * FROM nodes').get(),before);
    s.syncNodes('profile',[]);s.syncNodes('profile',[{key:node.key,name:node.name,region:node.region}]);
    assert.equal(s.db.prepare('SELECT monitor_id FROM nodes').get().monitor_id,123);
    assert.equal(s.db.prepare('SELECT first_seen FROM nodes').get().first_seen,before.first_seen);
  }finally{s.close();}
});
test('active source modules cannot import a Kuma client, its source tree or its database',async()=>{
  for(const dir of [new URL('../',import.meta.url),new URL('../../proxy-sync/',import.meta.url)]){
    for(const name of await readdir(dir))if(name.endsWith('.mjs')){
      const source=await readFile(new URL(name,dir),'utf8');
      assert.doesNotMatch(source,/from\s+['"][^'"]*kuma\.mjs|socket\.io-client|uptime-kuma[/\\]|kuma\.db/,name);
    }
  }
});
