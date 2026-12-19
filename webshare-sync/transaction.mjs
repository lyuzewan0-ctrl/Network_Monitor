import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, SyncError } from './config.mjs';
import { hash, readOptional, atomicWrite } from './io.mjs';

const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');

export async function rollback(journal, directory, { write = atomicWrite, beforeRuntime, afterRuntime }) {
  let failed = false;
  // Backups stay available even after successful automatic recovery.
  for (const entry of [...journal.entries].reverse()) {
    try {
      const current = await readOptional(entry.path);
      check([entry.beforeHash, entry.afterHash].includes(hash(current)), 'CONCURRENT_EDIT');
      if (entry.runtime && journal.reload) await beforeRuntime();
      if (hash(current) === entry.beforeHash) continue;
      if (entry.beforeHash === null) await fs.unlink(entry.path);
      else {
        const raw = await fs.readFile(path.join(directory, entry.backup));
        check(hash(raw) === entry.beforeHash, 'BACKUP_INVALID');
        await write(entry.path, raw);
      }
      check(hash(await readOptional(entry.path)) === entry.beforeHash, 'ROLLBACK_VERIFY');
    } catch { failed = true; }
  }
  if (journal.reload) {
    try {
      const runtime = journal.entries.find(e => e.runtime);
      check(hash(await readOptional(runtime.path)) === runtime.beforeHash, 'ROLLBACK_VERIFY');
      await beforeRuntime(); await afterRuntime();
    } catch { failed = true; }
  }
  check(!failed, 'ROLLBACK_INCOMPLETE');
}

export async function commit({ stateDirectory, entries, metadata, guard, activate,
  beforeRuntime, afterRuntime, write = atomicWrite }) {
  const id = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
  const directory = path.join(stateDirectory, 'backups', id);
  const pending = path.join(stateDirectory, 'pending.json');
  await guard(new Map());
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const journal = { version: 1, id, ...metadata, entries: [] };
  for (const [index, entry] of entries.entries()) {
    const backup = `${index}.bin`;
    if (entry.before !== null) await fs.writeFile(path.join(directory, backup), entry.before, { flag: 'wx', mode: 0o600 });
    journal.entries.push({ path: entry.path, backup, beforeHash: hash(entry.before), afterHash: hash(entry.after), runtime: !!entry.runtime });
  }
  // Durable backup data must precede the durable recovery journal.
  for (const entry of journal.entries.filter(e => e.beforeHash !== null)) {
    const f = await fs.open(path.join(directory, entry.backup), 'r+');
    try { await f.sync(); } finally { await f.close(); }
  }
  await atomicWrite(path.join(directory, 'manifest.json'), json(journal));
  await atomicWrite(pending, json(journal));
  const written = new Map();
  try {
    for (const entry of entries) {
      await guard(written);
      if (hash(entry.before) !== hash(entry.after)) {
        await write(entry.path, entry.after);
        written.set(entry.path, entry.after);
        check(hash(await readOptional(entry.path)) === hash(entry.after), 'WRITE_VERIFY');
      }
    }
    await guard(written);
    if (journal.reload) await activate();
    await guard(written);
    await fs.unlink(pending);
    return id;
  } catch (error) {
    try {
      await rollback(journal, directory, { write, beforeRuntime, afterRuntime });
      await fs.unlink(pending);
    } catch { throw new SyncError('ROLLBACK_INCOMPLETE'); }
    const failure = error instanceof SyncError ? error : new SyncError('IO_FAILURE');
    failure.rolledBack = true;
    throw failure;
  }
}

export async function recover(stateDirectory, allowedPaths, binding, callbacks) {
  const pending = path.join(stateDirectory, 'pending.json');
  const raw = await readOptional(pending);
  if (!raw) return false;
  let journal;
  try { journal = JSON.parse(raw); } catch { throw new SyncError('BACKUP_INVALID'); }
  check(journal.version === 1 && /^[\dTZ-]+-[a-f\d]{8}$/.test(journal.id) &&
    journal.profileUid === binding.profile_uid && Array.isArray(journal.entries) && journal.entries.length > 0,
  'BACKUP_INVALID');
  const paths = new Set();
  for (const entry of journal.entries) {
    check(allowedPaths.includes(entry.path) && !paths.has(entry.path) && /^\d+\.bin$/.test(entry.backup) &&
      (entry.beforeHash === null || /^[a-f\d]{64}$/.test(entry.beforeHash)) && /^[a-f\d]{64}$/.test(entry.afterHash), 'BACKUP_INVALID');
    check(!entry.runtime || entry.path === path.join(binding.app_data_directory, 'clash-verge.yaml'), 'BACKUP_INVALID');
    paths.add(entry.path);
  }
  const directory = path.join(stateDirectory, 'backups', journal.id);
  check(hash(await fs.readFile(path.join(directory, 'manifest.json'))) === hash(raw), 'BACKUP_INVALID');
  await callbacks.prepare(journal);
  await rollback(journal, directory, callbacks);
  await fs.unlink(pending);
  return true;
}
