import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';

const services = new Set(['mihomo-kuma','mihomo-chain','nm-compare','nm-geo','network-connectivity']);

// Keep the exact legacy identities, including the two different hashes.
// Old workers must exclude new workers throughout a rolling Windows upgrade.
export function pipeName(service, root) {
  if (!services.has(service)) throw Error('LOCK_SERVICE_INVALID');
  const name = root.toLowerCase();
  const connectivity = service === 'network-connectivity';
  const key = createHash('sha256').update(connectivity ? name : JSON.stringify(name))
    .digest('hex').slice(0, connectivity ? 16 : 24);
  return '\\\\.\\pipe\\' + service + '-' + key;
}

async function windowsLock(service, root) {
  const server = net.createServer(socket => socket.end());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipeName(service, root), resolve);
  });
  return server;
}

// A separate local SQLite file per service provides OS-released locks even
// after a crash. Never remove it on close (a new inode would split the lock).
export async function sqliteLock(service, root) {
  if (!services.has(service)) throw Error('LOCK_SERVICE_INVALID');
  const {DatabaseSync} = await import('node:sqlite');
  const dir = path.join(root, 'runtime', 'locks');
  await fs.mkdir(dir, {recursive:true, mode:0o700});
  const db = new DatabaseSync(path.join(dir, service + '.sqlite'), {timeout:0});
  try { db.exec('BEGIN EXCLUSIVE'); }
  catch (error) { db.close(); throw error; }
  return {close: () => db.close()};
}

export async function acquireServiceLock(service, root, code = 'ALREADY_RUNNING_OR_LOCK_DENIED') {
  try {
    return await (process.platform === 'win32' ? windowsLock : sqliteLock)(service, root);
  } catch {
    throw Object.assign(Error(code), {safeCode:code});
  }
}
