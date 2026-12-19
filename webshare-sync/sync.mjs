import {installation} from '../network-monitor.config.cjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { SyncError, check, parse, subscriptionUrl, parseSubscription, buildCandidate } from './config.mjs';
import { readOptional, hash, download, pipeApi, validateMihomo, acquireLock, clearStaleLock } from './io.mjs';
import { safeProfileFile, boundProfile, checkExtensions, runtimeCandidate, ruleDefinitions,
  selections, verifyTopology, verifyRuntimeSettings, restoreSelections } from './client.mjs';
import { commit, recover } from './transaction.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const defaults = {
  root: path.dirname(HERE), stateDirectory: path.join(HERE, '.state'),
  mihomo: installation.clientMihomoExecutable,
};
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');

export async function run(options = {}, dependencies = {}) {
  const opts = { ...defaults, ...options };
  const log = dependencies.log || console.log;
  const fetch = dependencies.download || download;
  const validate = dependencies.validate || validateMihomo;
  const makeApi = dependencies.apiFactory || pipeApi;
  const watch = new Map();
  const read = async file => {
    const raw = await readOptional(file); watch.set(file, raw);
    check(raw !== null, 'FILE_MISSING'); return raw;
  };
  const bindingPath = path.join(opts.root, 'clash-chain.binding.json');
  const binding = JSON.parse((await read(bindingPath)).toString().replace(/^\uFEFF/, ''));
  check(path.resolve(binding.source_path) === path.join(opts.root, 'clash_config_chain.yaml'), 'BINDING_INVALID');
  const data = binding.app_data_directory;
  check(typeof data === 'string' && path.isAbsolute(data), 'BINDING_INVALID');
  const profilesPath = path.join(data, 'profiles.yaml');
  const profilesRaw = await read(profilesPath);
  const profiles = parse(profilesRaw);
  const item = boundProfile(binding, profiles);
  const target = safeProfileFile(data, item.file);
  const runtimePath = path.join(data, 'clash-verge.yaml');
  const statePath = path.join(opts.stateDirectory, 'names.json');
  const lockPath = path.join(opts.stateDirectory, 'sync.lock');
  const active = profiles.current === binding.profile_uid;
  const requireActive = async () => {
    check(parse(await fs.readFile(profilesPath)).current === binding.profile_uid, 'PROFILE_CHANGED');
  };
  // Recovery runs before subscription download and even with broken extensions.
  if (opts.recover) {
    await clearStaleLock(lockPath);
    await fs.mkdir(opts.stateDirectory, { recursive: true, mode: 0o700 });
    const release = await acquireLock(lockPath);
    try {
      let api, journal;
      const recovered = await recover(opts.stateDirectory, [binding.source_path, target, statePath, runtimePath], binding, {
        prepare: async j => {
          journal = j;
          if (!j.reload) return;
          await requireActive();
          const runtime = j.entries.find(e => e.runtime);
          check(runtime, 'BACKUP_INVALID');
          const old = parse(await fs.readFile(path.join(opts.stateDirectory, 'backups', j.id, runtime.backup)));
          api = makeApi(binding.controller_pipe, old.secret || '');
        },
        beforeRuntime: requireActive,
        afterRuntime: async () => {
          await api('PUT', '/configs?force=true', { path: runtimePath });
          await restoreSelections(api, journal.choices, requireActive);
          const restored = parse(await fs.readFile(runtimePath));
          verifyTopology(await api('GET', '/proxies'), restored, restored);
          check(equal(ruleDefinitions(await api('GET', '/rules')), journal.rules), 'ROLLBACK_VERIFY');
          check(equal(await api('GET', '/configs'), journal.configs), 'ROLLBACK_VERIFY');
        },
      });
      log(recovered ? '已从事务备份恢复；本次未下载或同步。' : '无需恢复；残留锁已检查。');
      return { recovered };
    } finally { await release(); }
  }
  check(!await readOptional(path.join(opts.stateDirectory, 'pending.json')), 'RECOVERY_REQUIRED');
  let release = async () => {};
  // dry-run changes no persistent files, locks, registry or backups. The only
  // temporary candidate is removed after the real Mihomo syntax check.
  if (!opts.dryRun) {
    await fs.mkdir(opts.stateDirectory, { recursive: true, mode: 0o700 });
    release = await acquireLock(lockPath);
  } else check(!await readOptional(lockPath), 'LOCKED');
  try {
    await checkExtensions(binding, profiles, item, read);
    const sourceRaw = await read(binding.source_path);
    const targetRaw = await read(target);
    check(equal(parse(sourceRaw), parse(targetRaw)), 'CLIENT_COPY_DRIFT');
    const templateRaw = await read(path.join(opts.root, 'clash_config.yaml'));
    const listRaw = await read(path.join(opts.root, 'proxy_list.md'));
    const stateRaw = await readOptional(statePath); watch.set(statePath, stateRaw);
    const records = parseSubscription(await fetch(subscriptionUrl(listRaw)));
    const saved = stateRaw ? JSON.parse(stateRaw) : null;
    const candidate = await buildCandidate(templateRaw, sourceRaw, saved, records, async ip => {
      const body = await fetch(new URL(`https://ipwho.is/${ip}?lang=zh-CN&fields=success,ip,country,country_code,city`), 128 * 1024);
      const info = JSON.parse(body);
      check(info.ip === ip, 'GEO_INVALID'); return info;
    });
    let runtimeRaw, runtimeNew, api, beforeProxies, rules, configs;
    const choices = {};
    if (active) {
      runtimeRaw = await read(runtimePath);
      runtimeNew = runtimeCandidate(runtimeRaw, parse(targetRaw), candidate.doc, binding.controller_pipe);
      api = makeApi(binding.controller_pipe, parse(runtimeRaw).secret || '');
      beforeProxies = await api('GET', '/proxies');
      verifyTopology(beforeProxies, parse(targetRaw), parse(targetRaw));
      Object.assign(choices, selections(beforeProxies));
      rules = ruleDefinitions(await api('GET', '/rules'));
      configs = await api('GET', '/configs');
      verifyRuntimeSettings(parse(runtimeRaw), configs);
    }
    await validate(candidate.raw, opts.mihomo, data);
    if (active) await validate(runtimeNew, opts.mihomo, data);
    const c = candidate.counts;
    log(`校验通过：静态节点 ${c.total}；新增 ${c.added}，删除 ${c.removed}，端口/凭据变化 ${c.changed}。`);
    const guard = async (written = new Map()) => {
      check(!opts.signal?.aborted, 'INTERRUPTED');
      for (const [file, original] of watch) {
        check(hash(await readOptional(file)) === hash(written.has(file) ? written.get(file) : original), 'CONCURRENT_EDIT');
      }
    };
    await guard();
    if (opts.dryRun) {
      log(`dry-run：未写入、未备份、未重载；${active ? '正式运行将按需重载已启用配置' : '正式运行将只更新副本，不切换当前配置'}。`);
      return { dryRun: true, active, counts: c };
    }
    const entries = [
      { path: binding.source_path, before: sourceRaw, after: candidate.raw },
      { path: target, before: targetRaw, after: candidate.raw },
      { path: statePath, before: stateRaw, after: json(candidate.state) },
    ];
    const reload = active && !equal(parse(runtimeRaw), parse(runtimeNew));
    if (reload) entries.push({ path: runtimePath, before: runtimeRaw, after: runtimeNew, runtime: true });
    if (entries.every(e => hash(e.before) === hash(e.after))) {
      log(active ? '无变化；未重载，节点选择保持。' : '无变化；未切换当前配置。');
      return { active, changed: false, counts: c };
    }
    let dropped = 0;
    const backup = await commit({ stateDirectory: opts.stateDirectory, entries,
      metadata: { profileUid: binding.profile_uid, reload, choices, rules, configs }, guard,
      write: dependencies.write,
      beforeRuntime: requireActive,
      afterRuntime: async () => {
        await api('PUT', '/configs?force=true', { path: runtimePath });
        await restoreSelections(api, choices, requireActive);
        verifyTopology(await api('GET', '/proxies'), parse(targetRaw), candidate.doc);
        check(equal(ruleDefinitions(await api('GET', '/rules')), rules) && equal(await api('GET', '/configs'), configs), 'ROLLBACK_VERIFY');
      },
      activate: async () => {
        await requireActive();
        await api('PUT', '/configs?force=true', { path: runtimePath });
        await requireActive();
        verifyTopology(await api('GET', '/proxies'), candidate.doc, parse(targetRaw));
        dropped = await restoreSelections(api, choices, requireActive);
        check(equal(ruleDefinitions(await api('GET', '/rules')), rules), 'RULES_VERIFY');
        check(equal(await api('GET', '/configs'), configs), 'CONFIGS_VERIFY');
      },
    });
    log(`备份已保存：webshare-sync/.state/backups/${backup}`);
    log(active ? `已更新${reload ? '并重载；仍有效的选择已恢复' : '；运行内容无变化，未重载'}${dropped ? `；${dropped} 个失效选择由内核重新选择` : ''}。`
      : '已更新、未切换当前配置。');
    return { active, changed: true, reloaded: reload, counts: c, backup };
  } finally { await release(); }
}

const messages = {
  EXTENSION_SCRIPT: '扩展脚本不是默认原样返回函数，无法保证兼容；未写入。',
  EXTENSION_TOPOLOGY: '扩展配置改写了节点、策略组或规则，无法保证兼容；未写入。',
  CLIENT_COPY_DRIFT: '客户端副本与项目链式配置不同，请先核对两份配置。',
  RUNTIME_TRANSFORM: '运行时节点或策略组经过改写，无法安全重载。',
  TEMPLATE_RUNTIME_DRIFT: '模板中节点/策略组之外的内容已变化，请先在客户端重新生成该配置。',
  RUNTIME_SETTINGS_DRIFT: '内核运行设置与运行 YAML 不一致，请先在客户端重新生成当前配置。',
  LOCKED: '已有同步运行或残留锁；确认原进程结束后运行 --recover。',
  RECOVERY_REQUIRED: '发现未完成事务，请先运行 --recover。',
  ROLLBACK_INCOMPLETE: '回滚未完全成功；备份和事务记录已保留。恢复客户端连接并保持绑定配置启用后运行 --recover；如有并发编辑请先核对备份。',
  CONCURRENT_EDIT: '检测到并发修改，已中止同步。',
  MIHOMO_VALIDATE: 'Mihomo 候选配置校验失败，内核输出已脱敏丢弃。',
  MIHOMO_EXEC: '未能启动 Mihomo，请确认 Clash Verge 安装目录。',
  DOWNLOAD_NETWORK: '订阅或所在地查询连接失败，请检查当前系统代理或 HTTPS_PROXY。',
  DOWNLOAD_TIMEOUT: '订阅或所在地查询超时，请稍后手动重试。',
  DOWNLOAD_HTTP: '下载服务返回非成功状态；未采用响应内容，请检查订阅是否有效。',
  GEO_INVALID: '新 IP 所在地查询未返回有效结果，未写入；请稍后手动重试。',
  SUBSCRIPTION_EMPTY: '订阅为空，未删除现有节点；请确认订阅服务状态。',
  SUBSCRIPTION_RECORD: '订阅记录格式无效，未采用部分结果。',
  BINDING_INVALID: '客户端绑定记录与配置 UID/文件不一致。',
  FILE_MISSING: '必要配置文件缺失，请检查绑定和项目文件。',
  PROXY_PAC: '仅有 PAC 代理，未自动解析；可通过 HTTPS_PROXY 指定已知 HTTP 代理。',
  ARGUMENTS: '参数仅支持 --dry-run、--recover 和 --help；预演与恢复不能同时使用。',
};
export function errorMessage(error) {
  const code = error instanceof SyncError ? error.code : 'IO_OR_DATA_ERROR';
  return `同步失败 [${code}]：${messages[code] || '操作未完成；错误详情已脱敏。'}${error.rolledBack ? ' 本次事务已回滚并核验。' : ''}`;
}

async function main() {
  const args = process.argv.slice(2);
  check(args.every(a => ['--dry-run', '--recover', '--help'].includes(a)) &&
    !(args.includes('--dry-run') && args.includes('--recover')), 'ARGUMENTS');
  if (args.includes('--help')) {
    console.log('node sync.mjs [--dry-run | --recover]\n手动同步 Webshare；--dry-run 预览并校验；--recover 恢复未完成事务。');
    return;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  try { await run({ dryRun: args.includes('--dry-run'), recover: args.includes('--recover'), signal: controller.signal }); }
  finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(e => { console.error(errorMessage(e)); process.exitCode = 1; });
}
