import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readProbeKernel,probeStatus,setProbeKernel} from '../probe-choice.mjs';
import {PROBE_KERNEL} from '../kernel-policy.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {UnifiedCatalog} from '../unified-catalog.mjs';
import {ChainTransport} from '../chain-transport.mjs';
import {ChainPool} from '../chain-pool.mjs';

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'nm-probe-choice-'));
  const dir=path.join(root,'runtime');
  await fs.mkdir(dir);
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(dir,'probe-kernel.json');
  return {root,dir,file,select:kernel=>fs.writeFile(file,JSON.stringify({kernel}))};
}

test('choice distinguishes default, configured and actual engines and exposes no private round fields',async t=>{
  const {root,dir,select}=await fixture(t);
  assert.equal(await readProbeKernel(root),PROBE_KERNEL);
  assert.equal((await probeStatus(root)).override,null);
  assert.deepEqual(await fs.readdir(dir),[]);
  await select('concord');
  const now=Date.now();
  await fs.writeFile(path.join(dir,'status.json'),JSON.stringify({
    kernel:'mihomo',version:'v1.19.31,v1.19.31',completedAt:new Date(now).toISOString(),selected:[{name:'private'}]
  }));
  const store=new ChainStore(path.join(dir,'chain.sqlite'));
  try{store.meta('chainRound',{kernel:'concord',coreVersion:'v0.1.0',completedAt:now-150000,error:'COLLECTION_ERROR',details:'private'});}
  finally{store.close();}
  const status=await probeStatus(root);
  assert.equal(status.override,'concord');
  assert.equal(status.kernel,'concord');
  assert.deepEqual(status.ordinary,{kernel:'mihomo',version:'v1.19.31',at:now,error:null,stale:false});
  assert.deepEqual(status.chain,{kernel:'concord',version:'v0.1.0',at:now-150000,error:'COLLECTION_ERROR',stale:true});
  assert.ok(!JSON.stringify(status).includes('private'));
  await select('bad-value');
  await assert.rejects(readProbeKernel(root),/PROBE_CHOICE_UNAVAILABLE/);
  assert.equal((await probeStatus(root)).kernel,null);
  await assert.rejects(setProbeKernel(root,'auto'),/PROBE_KERNEL_INVALID/);
});

test('a missing or modified binary cannot replace the prior probe choice',async t=>{
  const {root,select}=await fixture(t);
  await select('mihomo');
  const file=path.join(root,'config.json'),bad=path.join(root,'bad.exe');
  await fs.writeFile(bad,'not a kernel');
  await fs.writeFile(file,JSON.stringify({installation:{probeConcordExecutable:bad,probeMihomoExecutable:path.join(root,'missing.exe')}}));
  await promisify(execFile)(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import {setProbeKernel} from '${new URL('../probe-choice.mjs',import.meta.url)}';
    for(const k of ['concord','default'])await assert.rejects(setProbeKernel(process.argv[1],k),/PROBE_BINARY_INVALID/);
  `,root],{env:{...process.env,NETWORK_MONITOR_CONFIG:file},windowsHide:true});
  assert.equal(await readProbeKernel(root),'mihomo');
});

test('the first round waits for the library and a failed kernel switch never samples cached engines',async t=>{
  const {root,select}=await fixture(t);
  const store=new StabilityStore(':memory:');
  const starts=[],closed=[];
  const start=async(config,{kernel})=>{
    starts.push(kernel);
    if(kernel==='concord')throw Object.assign(Error('unsupported'),{safeCode:'CORE_START_FAILED'});
    const proxies=Object.fromEntries(config.proxies.map(n=>[n.name,{name:n.name,id:n.name,type:'Http'}]));
    return {kernel,get:async route=>route==='/proxies'?{proxies}:{},close:async()=>{closed.push(kernel);}};
  };
  let data={};
  const catalog=new UnifiedCatalog({root,store,start,library:{read:async()=>structuredClone(data)}});
  const node={key:'n',sourceId:'front',name:'one',configVersion:'v1',config:{type:'http',server:'127.0.0.1',port:1234}};
  const transport=new ChainTransport({root,data:{dns:{}},front:key=>({...node,key})},{start});
  const targets=['a','b'].map(key=>({key,frontKey:key,configVersion:'v1'}));
  try{
    await select('mihomo');
    await assert.rejects(catalog.sync(),/LIBRARY_UNAVAILABLE/);
    data={pool:'existing',revision:1,sources:{front:{kind:'front',enabled:true,id:'front',name:'F',doc:{},nodes:[node]}}};
    const live=await catalog.sync();
    await transport.ensure(targets);
    await catalog.sync();
    await transport.ensure([...targets].reverse());
    assert.deepEqual(starts,['mihomo','mihomo']);
    await select('concord');
    await assert.rejects(catalog.sync(),/unsupported/);
    await assert.rejects(transport.ensure(targets),/unsupported/);
    assert.deepEqual(closed,['mihomo','mihomo']);
    assert.equal(catalog.cores.size,0);
    assert.equal(transport.core,null);
    assert.deepEqual(starts,['mihomo','mihomo','concord','concord']);
    await select('mihomo');
    assert.deepEqual(await catalog.sync(),live);
    assert.deepEqual(catalog.state().versions,[]);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM events').get().n,0);
  }finally{await catalog.close();await transport.close();store.close();}
});

test('an empty chain round retires the old listeners and stops reporting them as active',async()=>{
  const store=new ChainStore(':memory:');
  const transport={core:{kernel:'concord',version:'v0.1.0'},close:async()=>{transport.core=null;}};
  const campaign={state:()=>({settings:{periodMs:60000},roundNumber:1}),batch:()=>({id:'empty',targets:[]}),advance(){},save(){}};
  try{
    const result=await new ChainPool({store,campaign,transport}).runRound();
    assert.equal(transport.core,null);
    assert.equal(result.kernel,null);
    assert.equal(result.targets,0);
  }finally{store.close();}
});

test('an interrupted multi-source update cannot pair new instances with old scoring versions',async t=>{
  const {root,select}=await fixture(t);
  await select('concord');
  const store=new StabilityStore(':memory:');
  let revision=1,readable=true,attempt=0;
  const library={read:async()=>{
    if(!readable)throw Error('unavailable');
    const sources={};
    for(const id of ['a','b']){
      const node={key:id,sourceId:id,name:id,configVersion:'v'+revision,config:{type:'http',server:'127.0.0.1',port:1234+revision}};
      sources[id]={id,kind:'front',enabled:true,name:id,doc:{},nodes:[node]};
    }
    return {revision,pool:'existing',sources};
  }};
  const start=async config=>{
    if(++attempt===4)throw Error('interrupted');
    const name=config.proxies[0].name;
    return {get:async route=>route==='/proxies'?{proxies:{[name]:{id:name,name,type:'Http'}}}:{},close:async()=>{}};
  };
  const catalog=new UnifiedCatalog({root,library,store,start});
  try{
    const first=await catalog.sync();
    readable=false;
    assert.deepEqual(await catalog.sync(),first);
    readable=true;revision++;
    await assert.rejects(catalog.sync(),/interrupted/);
    readable=false;
    await assert.rejects(catalog.sync(),/LIBRARY_UNAVAILABLE/);
    readable=true;
    assert.deepEqual((await catalog.sync()).nodes.map(n=>n.configVersion),['v2','v2']);
  }finally{await catalog.close();store.close();}
});
