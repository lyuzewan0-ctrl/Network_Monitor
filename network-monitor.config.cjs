const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const WORKSPACE = __dirname;
const CONFIG_FILE = path.resolve(WORKSPACE, process.env.NETWORK_MONITOR_CONFIG || 'network-monitor.local.json');
const fields = {
  probeNetwork: ['interfaceName', 'kernel'],
  ports: ['web', 'subscriptions', 'publication'],
  installation: ['account', 'userProfile', 'appData', 'localAppData', 'nodeExecutable', 'pm2Module', 'pm2Home', 'clientMihomoExecutable', 'probeMihomoExecutable', 'probeConcordExecutable'],
  filters: ['excludedSourceIds', 'excludedSourceNames', 'excludedNodeNames', 'ignoredNodeNameFragments'],
  legacyChain: ['frontFile', 'backFile', 'frontSourceId', 'backSourceId', 'manualGroup'],
};

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('CONFIG_INVALID_' + label);
}

function loadConfig(file = CONFIG_FILE, { optional = file === CONFIG_FILE && !process.env.NETWORK_MONITOR_CONFIG } = {}) {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (!(optional && error.code === 'ENOENT')) throw Error('CONFIG_FILE_UNREADABLE');
  }
  object(raw, 'ROOT');
  for (const [section, values] of Object.entries(raw)) {
    if (!Object.hasOwn(fields, section)) throw Error('CONFIG_UNKNOWN_SECTION');
    object(values, section);
    for (const key of Object.keys(values)) {
      if (!fields[section].includes(key)) throw Error('CONFIG_UNKNOWN_FIELD_' + section);
    }
  }
  const config = {
    probeNetwork: { interfaceName: 'auto', kernel: 'concord', ...raw.probeNetwork },
    ports: { web: 3012, subscriptions: 3013, publication: 3014, ...raw.ports },
    installation: { ...raw.installation },
    filters: { excludedSourceIds: [], excludedSourceNames: [], excludedNodeNames: [], ignoredNodeNameFragments: [], ...raw.filters },
    legacyChain: { frontFile: 'chain-front.yaml', backFile: 'proxy_list.md', manualGroup: '☑️ 手动切换', ...raw.legacyChain },
  };
  const ports = Object.values(config.ports);
  if (!['mihomo', 'concord'].includes(config.probeNetwork.kernel)) throw Error('CONFIG_INVALID_PROBE_KERNEL');
  const name = config.probeNetwork.interfaceName;
  if (typeof name !== 'string' || !name.trim() || name !== name.trim() || /[\r\n\0]/.test(name)) {
    throw Error('CONFIG_INVALID_PROBE_INTERFACE');
  }
  if (ports.some(port => !Number.isInteger(port) || port < 1 || port > 65535) || new Set(ports).size !== ports.length) {
    throw Error('CONFIG_INVALID_PORTS');
  }
  for (const values of Object.values(config.filters)) {
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())) throw Error('CONFIG_INVALID_FILTERS');
  }
  for (const section of ['installation', 'legacyChain']) {
    for (const value of Object.values(config[section])) {
      if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value)) throw Error('CONFIG_INVALID_' + section);
    }
  }
  for (const key of ['frontFile', 'backFile']) config.legacyChain[key] = path.resolve(WORKSPACE, config.legacyChain[key]);
  return config;
}

// Keep standalone configuration loading and the trusted filenames,
// platform identifiers and pins together here, outside user-editable settings.
const builds = {
  'win32-x64': {
    mihomo: Object.freeze({
      file: 'verge-mihomo-v1.19.31.exe', version: 'v1.19.31',
      sha256: '3a8a2d412e200407f3d5c96aedaa023898463295bc8ea5e0a2637d782a9b1f9d',
    }),
    concord: Object.freeze({
      file: 'concord-v0.1.0.3-x86_64-pc-windows-msvc.exe', version: 'v0.1.0',
      sha256: '6ddccdbb94b4fb5de537ea2f649142a4fca306826711729fd099ef42cbb94d42',
    }),
  },
};
function kernelBuild(kernel, platform = process.platform, arch = process.arch) {
  if (!['mihomo', 'concord'].includes(kernel)) throw Error('CONFIG_INVALID_PROBE_KERNEL');
  return builds[platform + '-' + arch]?.[kernel] ?? null;
}

function resolveInstallation(config, env = process.env, {
  platform = process.platform, arch = process.arch, workspace = WORKSPACE,
} = {}) {
  const win = platform === 'win32', mac = platform === 'darwin';
  const paths = win ? path.win32 : path.posix;
  const resolve = value => paths.resolve(workspace, value);
  const supplied = config.installation;
  const userProfile = resolve(supplied.userProfile || (win ? env.USERPROFILE : env.HOME) || os.homedir());
  const appData = resolve(supplied.appData || (win ? env.APPDATA : !mac && env.XDG_CONFIG_HOME) ||
    paths.join(userProfile, win ? 'AppData/Roaming' : mac ? 'Library/Application Support' : '.config'));
  const localAppData = resolve(supplied.localAppData || (win ? env.LOCALAPPDATA : !mac && env.XDG_DATA_HOME) ||
    paths.join(userProfile, win ? 'AppData/Local' : mac ? 'Library/Application Support' : '.local/share'));
  let pm2Module = supplied.pm2Module;
  if (!pm2Module) {
    try { pm2Module = paths.dirname(require.resolve('pm2/package.json')); }
    catch {
      pm2Module = win ? paths.join(appData, 'npm/node_modules/pm2') :
        paths.resolve(paths.dirname(resolve(supplied.nodeExecutable || process.execPath)), '../lib/node_modules/pm2');
    }
  }
  function binary(kernel, override) {
    const build = kernelBuild(kernel, platform, arch);
    if (override) return resolve(override);
    return build ? resolve('mihomo-kuma/runtime/kernel/' + build.file) : null;
  }
  const client = supplied.clientMihomoExecutable ||
    (win && paths.join(env.ProgramFiles || 'C:/Program Files', 'Clash Verge/verge-mihomo.exe'));
  return {
    account: supplied.account || (win ? [env.USERDOMAIN, env.USERNAME || os.userInfo().username].filter(Boolean).join('\\') :
      env.USER || os.userInfo().username),
    userProfile, appData, localAppData,
    nodeExecutable: resolve(supplied.nodeExecutable || process.execPath),
    pm2Module: resolve(pm2Module),
    pm2Home: resolve(supplied.pm2Home || env.PM2_HOME || paths.join(userProfile, '.pm2')),
    clientMihomoExecutable: client ? resolve(client) : null,
    probeMihomoExecutable: binary('mihomo', supplied.probeMihomoExecutable),
    probeConcordExecutable: binary('concord', supplied.probeConcordExecutable),
  };
}

const config = loadConfig();
exports.kernelBuild = kernelBuild;
exports.WORKSPACE = WORKSPACE;
exports.CONFIG_FILE = CONFIG_FILE;
exports.loadConfig = loadConfig;
exports.resolveInstallation = resolveInstallation;
exports.config = config;
exports.installation = resolveInstallation(config);
exports.WEB_URL = 'http://127.0.0.1:' + config.ports.web;
exports.SUBSCRIPTION_HOST = '127.0.0.1:' + config.ports.subscriptions;

if (require.main === module) {
  if (process.argv[2] !== '--installation') throw Error('CONFIG_ARGUMENTS');
  process.stdout.write(JSON.stringify(exports.installation));
}
