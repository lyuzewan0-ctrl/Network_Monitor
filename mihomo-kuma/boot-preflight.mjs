import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SourceVault} from './source-vault.mjs';
import {loadToken,tokenConfigured} from './geo-transport.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
try{
 let vaultsReadable=0;
 const publicationWarnings=[];
 for(const name of ['sources.dpapi','chain-sources.dpapi','subscriptions.dpapi']){
  const vault=new SourceVault(root);vault.file=path.join(root,'runtime',name);
  if(Object.keys(await vault.read()).length)vaultsReadable++;
 }
 // Publication vaults are optional for collection. The subscription service
 // independently keeps an unreadable target offline until it is restored.
 for(const [target,files] of Object.entries({mihomo:['export-settings.dpapi','publication-token.dpapi'],
  concord:['export-concord.dpapi','publication-concord-token.dpapi']})){
  try{
   for(const name of files){
    const vault=new SourceVault(root);vault.file=path.join(root,'runtime',name);
    if(Object.keys(await vault.read()).length)vaultsReadable++;
   }
  }catch{publicationWarnings.push(target);}
 }
 const configured=tokenConfigured();if(configured&&!await loadToken())throw Error('TOKEN_UNREADABLE');
 await fs.writeFile(path.join(root,'runtime/boot-preflight.json'),JSON.stringify({at:Date.now(),pid:process.pid,vaultsReadable,publicationWarnings,tokenReadable:configured,ok:true}));
}catch{
 await fs.writeFile(path.join(root,'runtime/boot-preflight.json'),JSON.stringify({at:Date.now(),ok:false,error:'BOOT_CREDENTIALS_UNREADABLE'}));process.exitCode=1;
}
