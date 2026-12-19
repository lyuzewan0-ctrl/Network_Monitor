import * as network from './windows/network.mjs';
import * as vault from './windows/vault.mjs';
import * as notifications from './windows/notifications.mjs';
import {metrics} from './windows/metrics.mjs';
import {holdConcordProfile} from './windows/profile.mjs';
import {protectExports} from './windows/permissions.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';

const unavailable = code => async () => { throw Error(code); };

// Never reuse a permissive cached file, or follow a link to another file.
async function protectPosixExports(dir) {
  for (const name of ['', 'chain.yaml', 'concord.yaml']) {
    const file = path.join(dir, name);
    let stat;
    try { stat = await fs.lstat(file); }
    catch (error) { if (name && error.code === 'ENOENT') continue; throw error; }
    if (stat.uid !== process.getuid() || (name ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())) {
      throw Error('EXPORT_FILE_PROTECTION_FAILED');
    }
    await fs.chmod(file, name ? 0o600 : 0o700);
  }
}

// Windows helpers have no launch-time side effects. Select implementations
// here so an unavailable capability cannot silently change routing or storage.
export function platformFor(os = process.platform) {
  if (os === 'win32') return Object.freeze({
    os, ...network, ...vault, ...notifications, metrics, holdConcordProfile, protectExports,
  });
  return Object.freeze({
    os,
    listRoutes: unavailable('PROBE_INTERFACE_UNAVAILABLE'),
    readSystemProxy: unavailable('SYSTEM_PROXY_UNAVAILABLE'),
    decryptVault: unavailable('VAULT_UNAVAILABLE'),
    writeVault: unavailable('VAULT_UNAVAILABLE'),
    tokenConfigured: () => false,
    loadToken: async () => null,
    notificationAvailable: async () => false,
    notify: async (_, message, log) => log({event:'notification_unavailable'}),
    metrics: async () => [],
    holdConcordProfile: unavailable('CONCORD_PROFILE_FAILED'),
    protectExports: protectPosixExports,
  });
}

export const platform = platformFor();
