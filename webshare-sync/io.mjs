import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {SyncError,check} from '../shared/subscriptions.mjs';
import {readOptional} from '../shared/files.mjs';
export {readOptional,atomicWrite,hash} from '../shared/files.mjs';
export {download} from '../shared/download.mjs';
export {validateMihomo} from '../shared/validate-mihomo.mjs';

export function pipeApi(pipe, secret = '', timeout = 15000) {
  return (method, route, payload) => new Promise((resolve, reject) => {
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const req = http.request({ socketPath: pipe, path: route, method, agent: false, headers: {
      Host: 'localhost', Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body), Connection: 'close',
    } }, res => {
      const chunks = []; let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) req.destroy(new SyncError('PIPE_RESPONSE_SIZE'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        if (![200, 204].includes(res.statusCode)) { reject(new SyncError('PIPE_HTTP')); return; }
        try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null); }
        catch { reject(new SyncError('PIPE_JSON')); }
      });
      res.on('error', () => reject(new SyncError('PIPE_IO')));
    });
    const timer = setTimeout(() => req.destroy(new SyncError('PIPE_TIMEOUT')), timeout);
    req.on('close', () => clearTimeout(timer));
    req.on('error', e => reject(e instanceof SyncError ? e : new SyncError('PIPE_IO')));
    req.end(body);
  });
}

export async function acquireLock(file) {
  // Kept until normal exit. A crashed run deliberately requires --recover.
  let handle;
  try { handle = await fs.open(file, 'wx', 0o600); }
  catch (e) { if (e.code === 'EEXIST') throw new SyncError('LOCKED'); throw e; }
  await handle.writeFile(JSON.stringify({ pid: process.pid, host: os.hostname() }));
  await handle.sync(); await handle.close();
  return () => fs.rm(file, { force: true });
}

export async function clearStaleLock(file) {
  const raw = await readOptional(file);
  if (!raw) return;
  let lock;
  try { lock = JSON.parse(raw); } catch { throw new SyncError('LOCK_INVALID'); }
  check(lock.host === os.hostname() && Number.isInteger(lock.pid) && lock.pid > 0, 'LOCK_INVALID');
  let alive = true;
  try { process.kill(lock.pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; }
  check(!alive, 'LOCKED');
  await fs.unlink(file);
}
