import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import YAML from 'yaml';
import { FRONT, FINAL, SyncError, parse, parseSubscription, subscriptionUrl, buildCandidate, replaceFields } from '../config.mjs';
import { identityScript, ruleDefinitions, safeProfileFile } from '../client.mjs';
import { atomicWrite, readOptional, hash, pipeApi, validateMihomo } from '../io.mjs';
import { run, errorMessage } from '../sync.mjs';

const encode = value => Buffer.from(YAML.stringify(value, { lineWidth: 0 }));
const record = (ip, password = 'test-password', port = 1080) => ({ server: ip, port, username: 'test-user', password });
const a = record('192.0.2.1'), b = record('192.0.2.2'), c = record('192.0.2.3');
const loc = async ip => ({ success: true, ip, country: '美国', country_code: 'US', city: '纽约' });
const lines = records => Buffer.from(records.map(p => `${p.server}:${p.port}:${p.username}:${p.password}`).join('\r\n'));
const template = {
  'mixed-port': 7897, dns: { enable: true, nameserver: ['1.1.1.1'] },
  proxies: [{ name: '原节点', type: 'socks5', server: 'original.invalid', port: 1080, password: 'original-secret' }],
  'proxy-groups': [{ name: '节点选择', type: 'select', proxies: ['自动选择', '原节点'] },
    { name: '自动选择', type: 'url-test', proxies: ['原节点'], url: 'https://example.org', interval: 600 },
    { name: '业务组', type: 'select', proxies: ['节点选择', 'DIRECT'] }],
  rules: ['DOMAIN,example.org,节点选择', 'MATCH,业务组'],
};
async function initial() {
  return buildCandidate(encode(template), encode({ proxies: [] }), null, [a, b], loc);
}

test('subscription parser rejects empty, malformed and conflicting records; allows colon passwords', () => {
  assert.equal(parseSubscription(lines([record(a.server, 'pass:word')]))[0].password, 'pass:word');
  assert.equal(parseSubscription(lines([a, a])).length, 1);
  for (const raw of ['', '<html>login</html>', '999.0.0.1:80:u:p', '192.0.2.1:0:u:p', '192.0.2.1:80::p']) {
    assert.throws(() => parseSubscription(Buffer.from(raw)), SyncError);
  }
  assert.throws(() => parseSubscription(lines([a, record(a.server, 'changed')])), /DUPLICATE/);
  assert.throws(() => subscriptionUrl(Buffer.from('https://untrusted.invalid/token')), /SUBSCRIPTION_URL/);
});

test('stable names, order and high water marks survive credentials, removals, additions and reappearance', async () => {
  const first = await initial();
  const unchanged = await buildCandidate(encode(template), first.raw, first.state, [b, a], () => assert.fail('geo lookup'));
  assert.deepEqual(unchanged.raw, first.raw);
  const changed = await buildCandidate(encode(template), first.raw, first.state, [record(b.server, 'new:secret', 1234), c], loc);
  assert.deepEqual(changed.counts, { total: 2, added: 1, removed: 1, changed: 1 });
  assert.deepEqual(changed.doc.proxies.slice(1).map(x => x.name), ['美国US-纽约-静态2', '美国US-纽约-静态3']);
  assert.equal(changed.doc.proxies[1].password, 'new:secret');
  const again = await buildCandidate(encode(template), changed.raw, changed.state, [c, a, b], () => assert.fail('geo lookup'));
  assert.deepEqual(again.doc.proxies.slice(1).map(x => x.name), ['美国US-纽约-静态', '美国US-纽约-静态2', '美国US-纽约-静态3']);
  assert.ok(!JSON.stringify(again.state).includes('password'));
});

test('template nodes, complete group order, rules and DNS survive; unrelated source bytes and BOM/CRLF survive', async () => {
  const raw = Buffer.from('\uFEFF# header\r\n' + YAML.stringify(template).replace(/\n/g, '\r\n') + '# tail\r\n');
  const candidate = await buildCandidate(raw, encode({ proxies: [] }), null, [a], loc);
  assert.deepEqual(candidate.doc.proxies[0], template.proxies[0]);
  assert.deepEqual(candidate.doc.rules, template.rules);
  assert.deepEqual(candidate.doc.dns, template.dns);
  assert.deepEqual(candidate.doc['proxy-groups'].map(g => g.name), ['节点选择', FRONT, FINAL, '自动选择', '业务组']);
  assert.deepEqual(candidate.doc['proxy-groups'].slice(3), template['proxy-groups'].slice(1));
  assert.deepEqual(candidate.doc['proxy-groups'][0].proxies, [...template['proxy-groups'][0].proxies, FRONT, FINAL]);
  assert.ok(candidate.raw.toString().startsWith('\uFEFF# header\r\n'));
  assert.equal(candidate.raw.toString().split('dns:')[1].split('proxies:')[0], raw.toString().split('dns:')[1].split('proxies:')[0]);
  assert.equal(candidate.raw.toString().split('\r\nrules:')[1], raw.toString().split('\r\nrules:')[1]);
});

test('YAML duplicates and invalid identity registry cannot silently discard configuration', async () => {
  assert.throws(() => parse('dns: {}\ndns: {}'), /YAML_INVALID/);
  const first = await initial();
  const state = structuredClone(first.state);
  state.nodes[0].name = state.nodes[1].name;
  await assert.rejects(buildCandidate(encode(template), first.raw, state, [a], loc), /STATE_INVALID/);
  assert.throws(() => safeProfileFile('/tmp', '../elsewhere.yaml'), /BINDING_INVALID/);
});

test('identity scripts accept shipped comments/second argument but reject arbitrary JS; rule statistics ignored', () => {
  assert.equal(identityScript('// comment\nfunction main(config, profileName) { return config; }'), true);
  assert.equal(identityScript('function main(config) { config.proxies = []; return config; }'), false);
  assert.deepEqual(ruleDefinitions({ rules: [{ type: 'Match', payload: '', proxy: '组', hitCount: 12 }] }),
    ruleDefinitions({ rules: [{ type: 'Match', payload: '', proxy: '组', hitCount: 90 }] }));
});

async function fixture(t, active = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'webshare-test-'));
  // This directory is created by this test and never accepts external paths.
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'client');
  await fs.mkdir(path.join(data, 'profiles'), { recursive: true });
  const stateDirectory = path.join(root, 'state');
  const old = await initial();
  const binding = { schema_version: 1, source_path: path.join(root, 'clash_config_chain.yaml'), profile_uid: 'test',
    profile_file: 'test.yaml', app_data_directory: data, controller_transport: 'named-pipe', controller_pipe: '\\\\.\\pipe\\verge-mihomo' };
  const profiles = { current: active ? 'test' : 'other', items: [
    { uid: 'test', type: 'local', file: 'test.yaml', option: { script: 's', proxies: 'p', rules: 'r' } },
    { uid: 's', type: 'script', file: 's.js' }, { uid: 'p', type: 'proxies', file: 'p.yaml' },
    { uid: 'r', type: 'rules', file: 'r.yaml' }, { uid: 'Merge', type: 'merge', file: 'Merge.yaml' },
  ] };
  const runtime = { ...old.doc, 'mixed-port': 17897, 'external-controller-pipe': binding.controller_pipe,
    secret: 'runtime-test-secret', tun: { enable: true, stack: 'mixed' },
    dns: { enable: true, nameserver: ['8.8.8.8'], 'enhanced-mode': 'fake-ip' } };
  const files = {
    source: binding.source_path, target: path.join(data, 'profiles', 'test.yaml'),
    runtime: path.join(data, 'clash-verge.yaml'), template: path.join(root, 'clash_config.yaml'),
    profiles: path.join(data, 'profiles.yaml'), state: path.join(stateDirectory, 'names.json'),
  };
  await Promise.all([
    fs.writeFile(files.source, old.raw), fs.writeFile(files.target, old.raw), fs.writeFile(files.runtime, encode(runtime)),
    fs.writeFile(files.template, encode(template)), fs.writeFile(files.profiles, encode(profiles)),
    fs.writeFile(path.join(root, 'clash-chain.binding.json'), JSON.stringify(binding)),
    fs.writeFile(path.join(root, 'proxy_list.md'), 'https://proxy.webshare.io/api/v2/proxy/list/download/test-token/-/any/username/direct/'),
    fs.writeFile(path.join(data, 'profiles', 's.js'), '// default\nfunction main(config, profileName) { return config; }'),
    fs.writeFile(path.join(data, 'profiles', 'p.yaml'), 'prepend: []\nappend: []\ndelete: []\n'),
    fs.writeFile(path.join(data, 'profiles', 'r.yaml'), 'prepend: []\nappend: []\ndelete: []\n'),
    fs.writeFile(path.join(data, 'profiles', 'Merge.yaml'), 'profile:\n  store-selected: true\n'),
  ]);
  let liveDoc = runtime, stats = 0;
  const selected = { [FRONT]: '原节点', [FINAL]: '美国US-纽约-静态2', '节点选择': FINAL, '业务组': 'DIRECT' };
  const calls = [], logs = [], validated = [];
  const live = () => ({ proxies: Object.fromEntries([
    ...liveDoc.proxies.map(p => [p.name, { name: p.name, type: p.type }]),
    ...liveDoc['proxy-groups'].map(g => [g.name, { type: g.type === 'select' ? 'Selector' : 'URLTest',
      all: g.proxies, now: selected[g.name] || g.proxies[0] }]),
  ]) });
  const behavior = { failReload: false, failSelection: false, badRules: false };
  const api = async (method, route, payload) => {
    calls.push({ method, route, payload });
    if (method === 'PUT' && route.startsWith('/configs')) {
      liveDoc = parse(await fs.readFile(files.runtime));
      for (const name of Object.keys(selected)) delete selected[name];
      if (behavior.badRulesOnReload) { behavior.badRulesOnReload = false; liveDoc.rules = ['MATCH,DIRECT']; }
      if (behavior.badSettingsOnReload) { behavior.badSettingsOnReload = false; liveDoc['mixed-port'] = 17898; }
      if (behavior.failReload) { behavior.failReload = false; throw new SyncError('PIPE_TIMEOUT'); }
      return null;
    }
    if (method === 'PUT' && route.startsWith('/proxies/')) {
      if (behavior.failSelection) { behavior.failSelection = false; throw new SyncError('PIPE_HTTP'); }
      selected[decodeURIComponent(route.slice('/proxies/'.length))] = payload.name; return null;
    }
    if (route === '/proxies') return live();
    if (route === '/rules') return { rules: liveDoc.rules.map(r => ({ type: 'test', payload: r,
      proxy: 'test', hitCount: stats++, extra: { counter: stats }, ...(behavior.badRules ? { payload: 'changed' } : {}) })) };
    if (route === '/configs') return { 'mixed-port': liveDoc['mixed-port'], tun: liveDoc.tun, dns: liveDoc.dns };
    assert.fail('unexpected API route');
  };
  const dependencies = { log: line => logs.push(line),
    download: async url => url.hostname === 'proxy.webshare.io' ? lines([b, c]) : Buffer.from(JSON.stringify(await loc(url.pathname.slice(1)))),
    validate: async raw => { validated.push(parse(raw)); },
    apiFactory: () => { assert.ok(active, 'inactive profile must not contact controller'); return api; },
  };
  return { root, data, files, binding, profiles, old, runtime, stateDirectory, logs, calls, selected, validated, behavior,
    dependencies, options: { root, stateDirectory }, live };
}

async function snapshot(f) {
  return new Map(await Promise.all(Object.values(f.files).map(async file => [file, hash(await readOptional(file))])));
}
async function unchanged(f, before) { assert.deepEqual(await snapshot(f), before); }

test('dry-run downloads and validates but changes no files, state, backups, selection or active profile', async t => {
  const f = await fixture(t, true), before = await snapshot(f);
  const result = await run({ ...f.options, dryRun: true }, f.dependencies);
  assert.equal(result.dryRun, true); await unchanged(f, before);
  assert.equal(await readOptional(path.join(f.stateDirectory, 'sync.lock')), null);
  await assert.rejects(fs.stat(f.stateDirectory), { code: 'ENOENT' });
  assert.equal(f.calls.filter(c => c.method === 'PUT').length, 0);
  assert.equal(f.validated.length, 2);
});

test('inactive profile updates exact client copy, preserves runtime and current profile, second run is idempotent', async t => {
  const f = await fixture(t), beforeRuntime = await fs.readFile(f.files.runtime), profiles = await fs.readFile(f.files.profiles);
  const first = await run(f.options, f.dependencies);
  assert.equal(first.reloaded, false);
  assert.deepEqual(await fs.readFile(f.files.source), await fs.readFile(f.files.target));
  assert.deepEqual(await fs.readFile(f.files.runtime), beforeRuntime);
  assert.deepEqual(await fs.readFile(f.files.profiles), profiles);
  assert.equal(f.calls.length, 0);
  assert.ok(f.logs.includes('已更新、未切换当前配置。'));
  const second = await run(f.options, f.dependencies);
  assert.equal(second.changed, false);
  assert.equal((await fs.readdir(path.join(f.stateDirectory, 'backups'))).length, 1);
});

test('active profile reload preserves overrides and still valid selections, ignores changing rule stats', async t => {
  const f = await fixture(t, true), wanted = { ...f.selected };
  const result = await run(f.options, f.dependencies);
  assert.equal(result.reloaded, true);
  const current = parse(await fs.readFile(f.files.runtime));
  for (const key of Object.keys(f.runtime).filter(k => !['proxies', 'proxy-groups'].includes(k))) assert.deepEqual(current[key], f.runtime[key]);
  for (const [group, choice] of Object.entries(wanted)) assert.equal(f.live().proxies[group].now, choice);
  assert.equal(f.calls.filter(c => c.method === 'PUT' && c.route.startsWith('/configs')).length, 1);
  assert.equal(await readOptional(path.join(f.stateDirectory, 'pending.json')), null);
});

test('removed selection falls back to an available member without restoring a dead node', async t => {
  const f = await fixture(t, true);
  f.selected[FINAL] = '美国US-纽约-静态';
  await run(f.options, f.dependencies);
  assert.ok(f.live().proxies[FINAL].all.includes(f.live().proxies[FINAL].now));
  assert.ok(!f.calls.some(c => c.method === 'PUT' && c.payload?.name === '美国US-纽约-静态'));
  assert.ok(f.logs.some(x => x.includes('1 个失效选择')));
});

for (const failure of ['reload', 'selection', 'file', 'rules', 'settings']) {
  test(`${failure} failure restores every original byte and all original selections`, async t => {
    const f = await fixture(t, true), before = await snapshot(f), wanted = { ...f.selected };
    if (failure === 'reload') f.behavior.failReload = true;
    if (failure === 'selection') f.behavior.failSelection = true;
    if (failure === 'rules') f.behavior.badRulesOnReload = true;
    if (failure === 'settings') f.behavior.badSettingsOnReload = true;
    if (failure === 'file') {
      let once = true;
      f.dependencies.write = async (file, raw) => {
        if (file === f.files.target && once) { once = false; throw new Error('test-secret-should-not-leak'); }
        await atomicWrite(file, raw);
      };
    }
    await assert.rejects(run(f.options, f.dependencies), e => e.rolledBack === true);
    await unchanged(f, before);
    for (const [group, choice] of Object.entries(wanted)) assert.equal(f.live().proxies[group].now, choice);
    assert.equal(await readOptional(path.join(f.stateDirectory, 'pending.json')), null);
  });
}

test('failed rollback retains journal, --recover restores it without downloading and verifies selections', async t => {
  const f = await fixture(t, true), before = await snapshot(f), wanted = { ...f.selected };
  let restoring = false;
  f.dependencies.write = async (file, raw) => {
    if (file === f.files.runtime) { restoring = true; throw new Error('disk failure'); }
    if (restoring && file === f.files.source) throw new Error('rollback disk failure');
    await atomicWrite(file, raw);
  };
  await assert.rejects(run(f.options, f.dependencies), /ROLLBACK_INCOMPLETE/);
  assert.ok(await readOptional(path.join(f.stateDirectory, 'pending.json')));
  const result = await run({ ...f.options, recover: true }, { ...f.dependencies,
    download: () => assert.fail('recovery must not download'), write: undefined });
  assert.equal(result.recovered, true); await unchanged(f, before);
  for (const [group, choice] of Object.entries(wanted)) assert.equal(f.live().proxies[group].now, choice);
});

test('Mihomo rejection happens before any persistent change or backup', async t => {
  const f = await fixture(t), before = await snapshot(f);
  f.dependencies.validate = () => { throw new SyncError('MIHOMO_VALIDATE'); };
  await assert.rejects(run(f.options, f.dependencies), /MIHOMO_VALIDATE/);
  await unchanged(f, before);
  assert.equal(await readOptional(path.join(f.stateDirectory, 'pending.json')), null);
  await assert.rejects(fs.stat(path.join(f.stateDirectory, 'backups')), { code: 'ENOENT' });
});

for (const extension of ['script', 'merge', 'proxies', 'rules']) {
  test(`rejects ${extension} transformations before write, including when inactive`, async t => {
    const f = await fixture(t), before = await snapshot(f);
    const file = { script: 's.js', merge: 'Merge.yaml', proxies: 'p.yaml', rules: 'r.yaml' }[extension];
    await fs.writeFile(path.join(f.data, 'profiles', file), extension === 'script'
      ? 'function main(config) { config.proxies = []; return config; }'
      : extension === 'merge' ? 'proxy-groups: []' : 'prepend: [something]\nappend: []\ndelete: []');
    await assert.rejects(run(f.options, f.dependencies), /EXTENSION_/);
    await unchanged(f, before);
  });
}

test('concurrent activation during preparation cannot silently switch the runtime', async t => {
  const f = await fixture(t), original = await fs.readFile(f.files.source), runtime = await fs.readFile(f.files.runtime);
  f.dependencies.validate = async () => {
    f.profiles.current = 'test'; await fs.writeFile(f.files.profiles, encode(f.profiles));
  };
  await assert.rejects(run(f.options, f.dependencies), /CONCURRENT_EDIT/);
  assert.deepEqual(await fs.readFile(f.files.source), original);
  assert.deepEqual(await fs.readFile(f.files.runtime), runtime);
  assert.equal(f.calls.length, 0);
});

test('project/client drift and runtime transforms stop before any write', async t => {
  const f = await fixture(t, true);
  const transformed = structuredClone(f.runtime);
  transformed.proxies[0].password = 'different';
  await fs.writeFile(f.files.runtime, encode(transformed));
  const before = await snapshot(f);
  await assert.rejects(run(f.options, f.dependencies), /RUNTIME_TRANSFORM/);
  await unchanged(f, before);
  await fs.writeFile(f.files.target, encode(template));
  await assert.rejects(run(f.options, f.dependencies), /CLIENT_COPY_DRIFT/);
});

test('live settings absent from stale runtime file are rejected before a reload can overwrite them', async t => {
  const f = await fixture(t, true);
  const stale = structuredClone(f.runtime); stale['mixed-port'] = 7899;
  await fs.writeFile(f.files.runtime, encode(stale));
  const before = await snapshot(f);
  await assert.rejects(run(f.options, f.dependencies), /RUNTIME_SETTINGS_DRIFT/);
  await unchanged(f, before);
  assert.equal(f.calls.filter(c => c.method === 'PUT').length, 0);
});

test('lost node identity state is reseeded from existing names without geolocation or renumbering', async t => {
  const f = await fixture(t);
  f.dependencies.download = async () => lines([b, a]);
  const result = await run(f.options, f.dependencies);
  assert.equal(result.counts.added, 0);
  const names = JSON.parse(await fs.readFile(f.files.state));
  assert.deepEqual(names.nodes.map(n => n.name), f.old.state.nodes.map(n => n.name));
  assert.deepEqual(await fs.readFile(f.files.source), f.old.raw);
});

test('logs never emit arbitrary error contents, tokens, raw YAML or credentials', async t => {
  const f = await fixture(t);
  f.dependencies.download = async () => { throw new Error('https://secret-url/?key=test-token user:secret-pass'); };
  try { await run(f.options, f.dependencies); } catch (e) { f.logs.push(errorMessage(e)); }
  assert.ok(!/secret-url|test-token|secret-pass|test-password|runtime-test-secret/.test(f.logs.join('\n')));
  assert.equal(errorMessage(new Error('credential')), '同步失败 [IO_OR_DATA_ERROR]：操作未完成；错误详情已脱敏。');
});

test('real HTTP over isolated Windows named pipe supports authorization, Unicode selection and timeouts', async t => {
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\webshare-test-${randomUUID()}` : path.join(os.tmpdir(), `ws-${randomUUID()}.sock`);
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer test-secret');
    if (req.url === '/timeout') return;
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'PUT') {
        assert.equal(decodeURIComponent(req.url), '/proxies/链式代理节点（最终）');
        assert.equal(JSON.parse(Buffer.concat(chunks)).name, '美国US-纽约-静态2');
        res.writeHead(204); res.end();
      } else { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ version: 'test' })); }
    });
  });
  await new Promise(resolve => server.listen(endpoint, resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const api = pipeApi(endpoint, 'test-secret', 500);
  assert.deepEqual(await api('GET', '/version'), { version: 'test' });
  assert.equal(await api('PUT', '/proxies/' + encodeURIComponent(FINAL), { name: '美国US-纽约-静态2' }), null);
  await assert.rejects(api('GET', '/timeout'), /PIPE_TIMEOUT/);
});

test('real Mihomo validates generated fixture and rejects broken groups', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t);
  const executable = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Clash Verge', 'verge-mihomo.exe');
  try { await fs.access(executable); } catch { t.skip('Mihomo not installed'); return; }
  await validateMihomo(f.old.raw, executable, f.data);
  const invalid = replaceFields(f.old.raw, { 'proxy-groups': [{ name: '节点选择', type: 'select', proxies: ['missing-node'] }] });
  await assert.rejects(validateMihomo(invalid, executable, f.data), /MIHOMO_VALIDATE/);
});
