import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';

export const hash = raw => raw === null ? null : createHash('sha256').update(raw).digest('hex');
export async function readOptional(file) {
  try { return await fs.readFile(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
export async function atomicWrite(file, raw) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temp, 'wx', 0o600);
    await handle.writeFile(raw); await handle.sync(); await handle.close(); handle = null;
    // Same-directory rename uses replacement semantics on Windows. Never
    // unlink the destination first: failure leaves the original intact.
    await fs.rename(temp, file);
  } finally {
    if (handle) await handle.close();
    await fs.rm(temp, { force: true });
  }
}
