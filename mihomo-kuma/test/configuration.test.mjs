import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {loadConfig,resolveInstallation,WORKSPACE} from '../../network-monitor.config.cjs';
import {excludedSource} from '../source-catalog.mjs';
import {Rotation} from '../rotation.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {ChainSources,frontCandidates,backCandidates} from '../chain-sources.mjs';

const run = promisify(execFile);
async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'monitor-config-'));
  t.after(async () => {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('monitor-config-'));
    await fs.rm(dir, {recursive:true, force:true});
  });
  return dir;
}

test('fresh installation has generic defaults and rejects invalid or missing explicit configuration', async t => {
  const dir = await temporary(t), file = path.join(dir, 'settings.json');
  const defaults = loadConfig(file, {optional:true});
  assert.equal(defaults.probeNetwork.kernel, 'mihomo');
  await fs.writeFile(file, JSON.stringify({probeNetwork:{kernel:'concord'}}));
  assert.equal(loadConfig(file).probeNetwork.kernel, 'concord');
  await fs.unlink(file);
  assert.deepEqual(defaults.ports, {web:3012, subscriptions:3013, publication:3014});
  assert.ok(Object.values(defaults.filters).every(values => values.length === 0));
  assert.throws(() => loadConfig(file), /CONFIG_FILE_UNREADABLE/);
  const invalid = [null, [], {probeNetwork:{kernel:'auto'}}, {ports:{web:0}}, {ports:{web:'3012'}}, {ports:{web:3013}},
    {ports:{web:65536}}, {port:3012}, {installation:{unknown:'value'}},
    {filters:{excludedSourceIds:['']}}, {filters:{excludedNodeNames:'node'}},
    {legacyChain:{frontFile:42}}, {installation:{nodeExecutable:'bad\npath'}}];
  for (const value of invalid) {
    await fs.writeFile(file, JSON.stringify(value));
    assert.throws(() => loadConfig(file), /CONFIG_/);
  }
  await fs.writeFile(file, 'not-json');
  assert.throws(() => loadConfig(file), /CONFIG_FILE_UNREADABLE/);
});

test('installation and legacy paths resolve independently of the launch working directory', async t => {
  const dir = await temporary(t), file = path.join(dir, 'settings.json');
  await fs.writeFile(file, '\ufeff' + JSON.stringify({
    installation:{nodeExecutable:'tools/node.exe', pm2Module:'tools/pm2', pm2Home:'private/pm2'},
    legacyChain:{frontFile:'private/front.yaml'},
  }));
  const config = loadConfig(file);
  const installation = resolveInstallation(config);
  assert.equal(installation.nodeExecutable, path.join(WORKSPACE, 'tools/node.exe'));
  assert.equal(installation.pm2Module, path.join(WORKSPACE, 'tools/pm2'));
  assert.equal(installation.pm2Home, path.join(WORKSPACE, 'private/pm2'));
  assert.equal(config.legacyChain.frontFile, path.join(WORKSPACE, 'private/front.yaml'));
  const {stdout} = await run(process.execPath, [path.join(WORKSPACE, 'network-monitor.config.cjs'), '--installation'], {
    cwd:dir, env:{...process.env, NETWORK_MONITOR_CONFIG:file}, windowsHide:true,
  });
  assert.deepEqual(JSON.parse(stdout), installation);
});

test('configured exclusions work with synthetic identities and preserve older persisted exclusions', () => {
  const filters = {excludedSourceIds:['private-id'], excludedSourceNames:['private-front.yaml']};
  assert.equal(excludedSource({uid:'private-id'}, filters), true);
  assert.equal(excludedSource({file:'PRIVATE-FRONT.yaml'}, filters), true);
  assert.equal(excludedSource({uid:'other', file:'normal.yaml'}, filters), false);
  const store = new StabilityStore(':memory:');
  try {
    let rotation = new Rotation(store, {excludedNames:[]});
    const state = rotation.state();
    state.excludedNames = ['legacy-exclusion'];
    delete state.configuredExcludedNames;
    rotation.save(state);
    rotation = new Rotation(store, {excludedNames:['configured-exclusion']});
    assert.deepEqual(rotation.state().excludedNames, ['legacy-exclusion', 'configured-exclusion']);
    rotation = new Rotation(store, {excludedNames:[]});
    assert.deepEqual(rotation.state().excludedNames, ['legacy-exclusion']);
    const before = rotation.state();
    new Rotation(store, {readOnly:true, excludedNames:['ignored-in-readonly']});
    assert.deepEqual(rotation.state(), before);
  } finally { store.close(); }
});

test('fresh PM2 manifest can launch with defaults before a local config exists', async t => {
  const dir = await temporary(t);
  await fs.mkdir(path.join(dir, 'mihomo-kuma'));
  await fs.copyFile(path.join(WORKSPACE, 'network-monitor.config.cjs'), path.join(dir, 'network-monitor.config.cjs'));
  await fs.copyFile(path.join(WORKSPACE, 'mihomo-kuma/ecosystem.config.cjs'), path.join(dir, 'mihomo-kuma/ecosystem.config.cjs'));
  const source = "const {apps}=require('./mihomo-kuma/ecosystem.config.cjs'); console.log(JSON.stringify(apps.map(app=>app.env.NETWORK_MONITOR_CONFIG)))";
  const {stdout} = await run(process.execPath, ['-e', source], {
    cwd:dir, env:{...process.env, NETWORK_MONITOR_CONFIG:''}, windowsHide:true,
  });
  assert.deepEqual(JSON.parse(stdout), ['', '', '', '', '']);
});

test('Windows PowerShell resolves and persists shared installation settings without discarding filters', {skip:process.platform !== 'win32'}, async t => {
  const dir = await temporary(t), file = path.join(dir, 'settings.json');
  await fs.writeFile(file, JSON.stringify({
    installation:{nodeExecutable:process.execPath, pm2Home:path.join(dir, '用户 profile', 'pm2')},
    filters:{excludedNodeNames:['fixture-preserved']},
  }));
  const expected = resolveInstallation(loadConfig(file));
  const script = fileURLToPath(new URL('./config-powershell-fixture.ps1', import.meta.url));
  const {stdout} = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ConfigFile', file], {
    windowsHide:true, timeout:15000,
  });
  assert.deepEqual(JSON.parse(stdout.replace(/^\ufeff/, '')), expected);
  assert.deepEqual(loadConfig(file).filters.excludedNodeNames, ['fixture-preserved']);
});

test('legacy source refresh keeps persisted source and node identities after files move', async t => {
  const dir = await temporary(t);
  const frontFile = path.join(dir, 'moved-front.yaml'), backFile = path.join(dir, 'moved-back.md');
  const proxy = {name:'fixture-node', type:'vless', server:'example.test', port:443, uuid:'fixture-only'};
  const doc = {proxies:[proxy], 'proxy-groups':[{name:'Custom Group', proxies:[proxy.name]}]};
  const row = {server:'192.0.2.1', port:1080, username:'fixture', password:'fixture'};
  const fronts = frontCandidates(doc, {sourceId:'old-front-id', groupName:'Custom Group'});
  const backs = backCandidates([row], {sourceId:'old-back-id'});
  let saved = {version:1, fronts, backs, selected:[fronts[0].key], refreshedAt:0, createdAt:1};
  await fs.writeFile(frontFile, JSON.stringify(doc));
  await fs.writeFile(backFile, 'https://proxy.webshare.io/api/v2/proxy/list/download/fixture-token');
  const sources = await new ChainSources(dir, {
    frontFile, backFile, frontSourceId:'new-default', backSourceId:'new-default', manualGroup:'Custom Group',
    fetch:async () => Buffer.from('192.0.2.1:1080:fixture:fixture'),
    vault:{read:async () => structuredClone(saved), write:async value => { saved = structuredClone(value); }},
  }).init();
  await sources.refresh(7200000);
  assert.equal(saved.fronts[0].key, fronts[0].key);
  assert.equal(saved.backs[0].key, backs[0].key);
  assert.deepEqual(saved.selected, [fronts[0].key]);
});

test('custom ports propagate through web, subscription client, publication URLs and access checks', async t => {
  const dir = await temporary(t);
  const {stdout} = await run(process.execPath, [fileURLToPath(new URL('./config-http-fixture.mjs', import.meta.url))], {
    cwd:dir, env:{...process.env, NETWORK_MONITOR_CONFIG:path.join(dir, 'settings.json')},
    windowsHide:true, timeout:30000,
  });
  assert.equal(stdout.trim(), 'CUSTOM_PORTS_OK');
});
