import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {platform} from '../platform/index.mjs';

// Preserve the historical paths, including the separate publication tokens.
// Only the storage adapter interprets the encrypted bytes.
const names = new Set(['sources', 'chain-sources', 'subscriptions', 'export-settings',
  'export-ordinary-mihomo','export-ordinary-concord','publication-ordinary-mihomo-token','publication-ordinary-concord-token',
  'export-concord', 'publication-token', 'publication-concord-token','webshare-api']);
import {clients} from './export-clients.mjs';
for(const [id,c] of Object.entries(clients))if(!c.legacy){
 if(c.chain){names.add('export-'+id);names.add('publication-'+id+'-token');}
 const key='ordinary-'+id;
 names.add('export-'+key);names.add('publication-'+key+'-token');
}
export function vaultName(name) {
  if (!names.has(name) && !(typeof name==='string' && /^export-profile-[0-9a-f]{24}$/.test(name))) throw Error('VAULT_NAME_INVALID');
  return name + '.dpapi';
}

export const {decryptVault, writeVault:writeMachineVault} = platform;
export class SourceVault {
  constructor(root, name = 'sources', storage = platform) {
    this.storage = storage;
    this.file = path.join(root, 'runtime', vaultName(name));
  }
  async read() {
    let bytes;
    try { bytes = await readFile(this.file); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    // Errors from a key provider must never be treated as an empty vault.
    const clear = await this.storage.decryptVault(bytes);
    return JSON.parse(clear.toString());
  }
  async write(value) {
    await this.storage.writeVault(this.file, Buffer.from(JSON.stringify(value)));
  }
}
