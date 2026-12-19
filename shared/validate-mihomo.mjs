import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {SyncError} from './subscriptions.mjs';

export async function validateMihomo(raw, executable, dataDirectory) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'webshare-check-'));
  const file = path.join(dir, 'candidate.yaml');
  try {
    await fs.writeFile(file, raw, { mode: 0o600 });
    await new Promise((resolve, reject) => {
      // Core output can contain endpoints, passwords or the API secret.
      const child = spawn(executable, ['-t', '-d', dataDirectory, '-f', file], {
        windowsHide: true, stdio: 'ignore',
      });
      const timer = setTimeout(() => child.kill(), 30000);
      child.once('error', () => { clearTimeout(timer); reject(new SyncError('MIHOMO_EXEC')); });
      child.once('close', code => {
        clearTimeout(timer);
        code === 0 ? resolve() : reject(new SyncError('MIHOMO_VALIDATE'));
      });
    });
  } finally {
    await fs.rm(file, { force: true }); await fs.rmdir(dir);
  }
}
