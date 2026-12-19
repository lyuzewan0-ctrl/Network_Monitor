import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {platformFor} from '../platform/index.mjs';
import {readProbeInterface,confirmProbeInterface} from '../mihomo-kuma/probe-interface.mjs';
import {SourceVault} from '../mihomo-kuma/source-vault.mjs';
import {StabilityStore} from '../mihomo-kuma/stability-store.mjs';
import {resolveInstallation,kernelBuild} from '../network-monitor.config.cjs';
import {verifyKernel} from '../mihomo-kuma/kernel-policy.mjs';
import {diagnose,featureStatus} from '../doctor.mjs';
import {proxyAgent} from '../shared/download.mjs';
import {atomicWrite} from '../shared/files.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'nm-platform-'));
  t.after(async () => {
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert.match(path.basename(root),/^nm-platform-/);
    await fs.rm(root,{recursive:true,force:true});
  });
  return root;
}

for (const [platform,arch] of [['darwin','arm64'],['darwin','x64'],['linux','x64'],['linux','arm64']]) {
  test(platform+' '+arch+' resolves native paths and never trusts a Windows binary', () => {
    const env = {USERPROFILE:'C:/Windows',APPDATA:'C:/Private',HOME:'/home/demo',USER:'demo',
      XDG_CONFIG_HOME:'/custom/config',XDG_DATA_HOME:'/custom/data'};
    const host = {platform,arch,workspace:'/project'};
    const installation = {nodeExecutable:'/opt/bin/node',pm2Home:'state/pm2'};
    const paths = resolveInstallation({installation},env,host);
    assert.equal(paths.userProfile,'/home/demo');
    assert.equal(paths.account,'demo');
    assert.equal(paths.appData,platform==='darwin'?'/home/demo/Library/Application Support':'/custom/config');
    assert.equal(paths.localAppData,platform==='darwin'?paths.appData:'/custom/data');
    assert.equal(paths.pm2Home,'/project/state/pm2');
    assert.equal(paths.clientMihomoExecutable,null);
    assert.equal(paths.probeMihomoExecutable,null);
    assert.equal(paths.probeConcordExecutable,null);
    installation.probeMihomoExecutable = 'bin/mihomo';
    assert.equal(resolveInstallation({installation},env,host).probeMihomoExecutable,'/project/bin/mihomo');
    for (const name of ['mihomo','concord']) assert.equal(kernelBuild(name,platform,arch),null);
  });
}

test('Windows defaults, platform pins, overrides and tamper detection',async t => {
  const paths = resolveInstallation({installation:{}},{USERPROFILE:'C:\\home',USERNAME:'demo',USERDOMAIN:'PC'},
    {platform:'win32',arch:'x64',workspace:'C:\\project'});
  assert.equal(paths.account,'PC\\demo');
  assert.equal(paths.probeMihomoExecutable,'C:\\project\\mihomo-kuma\\runtime\\kernel\\verge-mihomo-v1.19.31.exe');
  assert.ok(paths.probeConcordExecutable.endsWith(kernelBuild('concord','win32','x64').file));
  assert.equal(kernelBuild('mihomo','win32','arm64'),null);
  assert.throws(()=>kernelBuild('unknown'),/INVALID_PROBE_KERNEL/);
  const file = path.join(await fixture(t),'untrusted');
  await fs.writeFile(file,'fixture');
  for (const name of ['mihomo','concord']) assert.equal(await verifyKernel(file,name),false);
});

test('Unicode paths, spaces and URL escapes work for SQLite and atomic writes',async t => {
  const root = await fixture(t), dir = path.join(root,'测试 #1 %20');
  const store = new StabilityStore(pathToFileURL(path.join(dir,'test.sqlite')));
  store.close();
  await atomicWrite(path.join(dir,'status'),'first');
  await atomicWrite(path.join(dir,'status'),'second');
  assert.equal(await fs.readFile(path.join(dir,'status'),'utf8'),'second');
  assert.ok(!(await fs.readdir(dir)).some(file=>file.endsWith('.tmp')));
  assert.deepEqual(await fs.readdir(root),[path.basename(dir)]);
});

test('missing platform adapters do not write plaintext, probe an arbitrary route or bypass the proxy',async t=>{
  const root = await fixture(t);
  for (const name of ['darwin','linux','other']) {
    const adapter = platformFor(name);
    const vault = new SourceVault(root,'subscriptions',adapter);
    await assert.rejects(vault.write({secret:'fixture'}),/VAULT_UNAVAILABLE/);
    await assert.rejects(adapter.decryptVault(Buffer.from('fixture')),/VAULT_UNAVAILABLE/);
    await assert.rejects(readProbeInterface(adapter),/PROBE_INTERFACE_UNAVAILABLE/);
    await assert.rejects(proxyAgent(new URL('https://example.test'),{},adapter),/SYSTEM_PROXY_UNAVAILABLE/);
    await assert.rejects(adapter.holdConcordProfile(),/CONCORD_PROFILE_FAILED/);
    assert.equal(await adapter.notificationAvailable(),false);
    assert.deepEqual(await adapter.metrics([]),[]);
  }
  assert.deepEqual(await fs.readdir(root),[]);
});

test('key provider errors cannot be mistaken for a new installation',async t=>{
  const root = await fixture(t);
  const vault = new SourceVault(root,'sources',{decryptVault:async()=>{
    throw Object.assign(Error('KEY_MISSING'),{code:'ENOENT'});
  }});
  assert.deepEqual(await vault.read(),{});
  await fs.mkdir(path.dirname(vault.file));
  await fs.writeFile(vault.file,'synthetic-protected-data');
  await assert.rejects(vault.read(),/KEY_MISSING/);
  assert.equal(await fs.readFile(vault.file,'utf8'),'synthetic-protected-data');
  assert.throws(()=>new SourceVault(root,'../escape'),/VAULT_NAME_INVALID/);
});

test('network adapters keep route selection stable and refuse malformed or changed results',async()=>{
  const row={name:'en0',guid:'stable-id',ipv4:true,cost:20,index:3};
  const mac={listRoutes:async()=>[row]};
  const selected=await readProbeInterface(mac,'auto');
  assert.equal(selected.name,'en0');
  const changed={listRoutes:async()=>[{...row,guid:'new-id'}]};
  await assert.rejects(confirmProbeInterface(selected,()=>readProbeInterface(changed,'auto')),/CHANGED/);
  for (const rows of [null,[{}],[{...row,cost:'0'}]]) {
    await assert.rejects(readProbeInterface({listRoutes:async()=>rows},'auto'),/UNAVAILABLE/);
  }
  const win=platformFor('win32');
  const rows=await win.listRoutes(async (exe,args,options)=>{
    assert.equal(exe,'powershell.exe');
    assert.match(args.at(-1),/Get-NetAdapter -Physical/);
    assert.equal(options.timeout,12000);
    return {stdout:'\ufeff'+JSON.stringify([row])};
  });
  assert.deepEqual(rows,[row]);
});

test('legacy downloads respect explicit environment settings and cannot ignore PAC',async()=>{
  const url=new URL('https://example.test');
  const adapter={readSystemProxy:async()=>({enabled:true,server:'localhost:9999',pac:true})};
  await assert.rejects(proxyAgent(url,{},adapter),/PROXY_PAC/);
  assert.equal(await proxyAgent(url,{NO_PROXY:'example.test'},adapter),undefined);
  const agent=await proxyAgent(url,{HTTPS_PROXY:'127.0.0.1:8765'},adapter);
  assert.equal(agent.proxy.port,'8765');
  agent.destroy();
});

test('offline diagnostics isolate unavailable modules and redact private details',async()=>{
  const result=await diagnose({...platformFor('darwin'),readSystemProxy:async()=>({pac:true,server:'private-hostname'})});
  assert.deepEqual(result.missing.web,[]);
  assert.ok(result.missing.subscriptions.includes('vault'));
  assert.ok(result.missing.collectors.includes('interface'));
  assert.equal(result.checks.systemProxy,'pac_unsupported');
  assert.equal(result.checks.mihomo,'unsupported');
  assert.doesNotMatch(JSON.stringify(result),/private-hostname/);
  const checks=Object.fromEntries(Object.keys(result.checks).map(k=>[k,'ok']));
  checks.concord='missing_or_unverified';
  checks.pm2Module=checks.notificationScript='unavailable';
  const features=featureStatus(checks,'mihomo');
  assert.deepEqual(features.collectors,[]);
  assert.deepEqual(features.mihomo,[]);
  assert.deepEqual(features.concord,['concord']);
  assert.deepEqual(featureStatus(checks,'concord').collectors,['concord']);
});
