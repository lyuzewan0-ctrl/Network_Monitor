import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {platform} from './platform/index.mjs';

// Check the current account using disposable data. Do not open production
// vaults, PM2 sockets, user databases, subscription URLs or kernel instances.
async function testVault(adapter) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-doctor-'));
  const file = path.join(dir, 'test.vault');
  try {
    const sample = randomBytes(32);
    await adapter.writeVault(file, sample);
    const bytes = await fs.readFile(file);
    return !bytes.includes(sample) && (await adapter.decryptVault(bytes)).equals(sample);
  } finally {
    await fs.rm(file, {force:true});
    await fs.rmdir(dir);
  }
}

export function featureStatus(checks, kernel) {
  const core = ['node','sqlite','dependencies'];
  const probes = [...core,'vault','interface','choice',kernel].filter(Boolean);
  const requirements = {
    web: core,
    subscriptions: [...core,'vault'],
    collectors: probes,
    connectivity: ['node','sqlite','proxyDependencies','systemProxy'],
    mihomo: [...core,'vault','mihomo'],
    concord: [...core,'vault','concord'],
    notifications: ['notificationScript'],
    pm2: ['pm2Module'],
  };
  return Object.fromEntries(Object.entries(requirements).map(([name, keys]) =>
    [name, keys.filter(key => checks[key] !== 'ok')]));
}

export async function diagnose(adapter = platform) {
  const {installation,WORKSPACE,kernelBuild} = await import('./network-monitor.config.cjs');
  const {verifyKernel} = await import('./mihomo-kuma/kernel-policy.mjs');
  const {readProbeInterface} = await import('./mihomo-kuma/probe-interface.mjs');
  const checks = {};
  let kernel = null;
  async function check(key, test, reason = 'unavailable') {
    try { checks[key] = await test() ? 'ok' : reason; }
    catch { checks[key] = reason; }
  }
  async function checkProxy() {
    try {
      const settings = await adapter.readSystemProxy();
      if (settings.pac) { checks.systemProxy = 'pac_unsupported'; return; }
      const {proxyFor} = await import('./proxy-sync/system-proxy.mjs');
      const {normalizeConfig} = await import('./proxy-sync/monitor.mjs');
      let raw = {};
      try { raw = JSON.parse(await fs.readFile(path.join(WORKSPACE,'proxy-sync/monitor.config.json'),'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const {targets,protocol} = normalizeConfig(raw);
      for (const target of targets) proxyFor(settings,target.url,protocol);
      checks.systemProxy = 'ok';
    } catch { checks.systemProxy = 'unavailable'; }
  }
  async function binary(name) {
    if (!kernelBuild(name, adapter.os)) { checks[name] = 'unsupported'; return; }
    await check(name, () => verifyKernel(undefined, name), 'missing_or_unverified');
  }
  await Promise.all([
    check('node', () => Number(process.versions.node.split('.')[0]) >= 24, 'requires_node_24'),
    check('sqlite', async () => {
      const {DatabaseSync} = await import('node:sqlite');
      const db = new DatabaseSync(':memory:');
      try { return db.prepare('SELECT 1 AS ok').get().ok === 1; } finally { db.close(); }
    }),
    check('dependencies', async () => {
      await Promise.all([import('yaml'),import('https-proxy-agent'),import('mmdb-lib')]);
      return true;
    }, 'install_root_dependencies'),
    check('proxyDependencies', () => import('./proxy-sync/http-check.mjs'), 'install_proxy_dependencies'),
    check('choice', async () => {
      const {readProbeKernel} = await import('./mihomo-kuma/probe-choice.mjs');
      kernel = await readProbeKernel(path.join(WORKSPACE,'mihomo-kuma'));
      return true;
    }, 'invalid_probe_choice'),
    check('vault', () => testVault(adapter)),
    check('interface', () => readProbeInterface(adapter)),
    checkProxy(),
    check('notificationScript', () => adapter.notificationAvailable()),
    check('pm2Module', async () => (await fs.stat(path.join(installation.pm2Module,'package.json'))).isFile()),
    binary('mihomo'), binary('concord'),
  ]);
  return {platform:adapter.os, arch:process.arch, node:process.versions.node, kernel,
    checks, missing:featureStatus(checks,kernel)};
}

const labels = {
  web:'Web 看板', subscriptions:'订阅库', collectors:'普通与链式采集', connectivity:'系统网络监控',
  mihomo:'Mihomo 导出', concord:'Concord 导出', notifications:'通知脚本', pm2:'PM2 模块',
};

async function main(args) {
  const json = args.includes('--json');
  try {
    const required = new Set(['web']);
    for (const arg of args) {
      if (arg === '--json') continue;
      if (!arg.startsWith('--require=')) throw Error('INVALID_ARGUMENT');
      for (const name of arg.slice(10).split(',')) {
        if (!Object.hasOwn(labels,name)) throw Error('INVALID_ARGUMENT');
        required.add(name);
      }
    }
    const result = await diagnose();
    const ok = [...required].every(name => !result.missing[name].length);
    if (json) console.log(JSON.stringify({...result,ok}));
    else {
      console.log(result.platform, result.arch, 'Node', result.node, '探测内核', result.kernel ?? '未知');
      for (const [name,missing] of Object.entries(result.missing)) {
        console.log(labels[name], missing.length ? '缺少或不可用  ' +
          missing.map(key => key + ' (' + result.checks[key] + ')').join(', ') : '依赖检查通过');
      }
    }
    if (!ok) process.exitCode = 1;
  } catch (error) {
    const code = error.message === 'INVALID_ARGUMENT' ? 'INVALID_ARGUMENT' : 'CONFIG_OR_RUNTIME_UNAVAILABLE';
    console.log(json ? JSON.stringify({ok:false,error:code}) : code);
    process.exitCode = 1;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
