import {verifiedCore} from './kernel-policy.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';
import { fail, pipeGet, digest, inventory, nodeKey } from './core.mjs';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE = path.dirname(ROOT);
export async function connections(bindingFile = path.join(WORKSPACE, 'clash-chain.binding.json')) {
  const binding = JSON.parse(await fs.readFile(bindingFile, 'utf8'));
  if (binding.controller_transport !== 'named-pipe' || !binding.controller_pipe.startsWith('\\\\.\\pipe\\')) throw fail('PIPE_CONFIG');
  return { binding, get: pipeGet(binding.controller_pipe) };
}
export async function currentProfile(binding) {
  // Only the client's current UID is used. Never load profile contents or any
  // workspace YAML. The authoritative node inventory is exclusively /proxies.
  const parsed = yaml.parseDocument(await fs.readFile(path.join(binding.app_data_directory, 'profiles.yaml'), 'utf8'), { prettyErrors: false, logLevel: 'silent' });
  if (parsed.errors.length || parsed.warnings.length) throw fail('PROFILE_METADATA_INVALID');
  const doc = parsed.toJS({ maxAliasCount: 100 });
  if (typeof doc?.current !== 'string' || !doc.current) throw fail('PROFILE_ID_UNAVAILABLE');
  return digest(doc.current);
}
export async function discover(get, binding) {
  const profile = await currentProfile(binding);
  const version = await get('/version');
  if (!verifiedCore(version)) throw fail('UNVERIFIED_MIHOMO_VERSION');
  const response = await get('/proxies');
  if (profile !== await currentProfile(binding)) throw fail('PROFILE_CHANGED');
  return { profile, version: version.version, nodes: inventory(response).map(p => ({ ...p, key: nodeKey(profile, p) })) };
}
export async function saveStatus(value, file = 'status.json') {
  const dir = path.join(ROOT, 'runtime');
  await fs.mkdir(dir, { recursive: true });
  const dest = path.join(dir, file);
  const temp = dest + '.' + process.pid + '.tmp';
  await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(temp, dest);
}
export async function loadStatus() {
  try { return JSON.parse(await fs.readFile(path.join(ROOT, 'runtime/status.json'), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw fail('STATE_INVALID'); }
}
