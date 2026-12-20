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
  'ordinary-mihomo':['export-ordinary-mihomo.dpapi','publication-ordinary-mihomo-token.dpapi'],
  'ordinary-concord':['export-ordinary-concord.dpapi','publication-ordinary-concord-token.dpapi'],
  concord:['export-concord.dpapi','publication-concord-token.dpapi']})){
  try{
   for(const name of files){
    const vault=new SourceVault(root);vault.file=path.join(root,'runtime',name);
    if(Object.keys(await vault.read()).length)vaultsReadable++;
   }
  }catch{publicationWarnings.push(target);}
 }
 const tokenReadable=tokenConfigured()&&Boolean(await loadToken().catch(()=>null));
 await fs.writeFile(path.join(root,'runtime/boot-preflight.json'),JSON.stringify({at:Date.now(),pid:process.pid,vaultsReadable,publicationWarnings,tokenReadable,ok:true}));
}catch{
 await fs.writeFile(path.join(root,'runtime/boot-preflight.json'),JSON.stringify({at:Date.now(),ok:false,error:'BOOT_CREDENTIALS_UNREADABLE'}));process.exitCode=1;
}
