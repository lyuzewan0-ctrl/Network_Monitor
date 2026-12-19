import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SourceVault,writeMachineVault} from './source-vault.mjs';
import {loadToken} from './geo-transport.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const backup=path.resolve(process.argv[2]??'.');
if(path.dirname(backup)!==path.join(root,'runtime/backups')||!/^boot-install-[a-f0-9]{32}$/.test(path.basename(backup)))throw Error('BOOT_BACKUP_REQUIRED');
let migrated=0;
for(const name of ['sources.dpapi','chain-sources.dpapi','subscriptions.dpapi','export-settings.dpapi']){
 const vault=new SourceVault(root);vault.file=path.join(root,'runtime',name);
 if(!await fs.stat(vault.file).catch(e=>{if(e.code!=='ENOENT')throw e;}))continue;
 const data=await vault.read();await vault.write(data);migrated++;
 if(JSON.stringify(await vault.read())!==JSON.stringify(data))throw Error('VAULT_MIGRATION_VERIFICATION_FAILED');
}
const file=path.join(process.env.USERPROFILE,'.mihomo-kuma/ipinfo-token.dpapi');
const token=await loadToken();
if(token){
 await fs.copyFile(file,path.join(backup,'ipinfo-token.dpapi'));
 await writeMachineVault(file,Buffer.from(token));
 if(await loadToken()!==token)throw Error('TOKEN_MIGRATION_VERIFICATION_FAILED');
}else if(await fs.stat(file).catch(()=>null))throw Error('EXISTING_TOKEN_UNREADABLE');
console.log(JSON.stringify({vaults:migrated,verified:true,tokenMigrated:Boolean(token)}));
