import fs from 'node:fs/promises';
import path from 'node:path';
import {platform} from '../platform/index.mjs';
import {atomicWrite} from '../shared/files.mjs';
export async function secureDirectory(dir){
 await fs.mkdir(dir,{recursive:true,mode:0o700});
 if((await fs.lstat(dir)).isSymbolicLink())throw Error('EXPORT_FILE_PROTECTION_FAILED');
 await platform.protectExports(dir);
}
export function exportFile(root,target='mihomo'){
 return path.join(root,'runtime','generated','selected',target==='concord'?'concord.yaml':'chain.yaml');
}
export async function publishExport(root,raw,target='mihomo'){
 const dir=path.join(root,'runtime','generated','selected');await secureDirectory(dir);
 const file=exportFile(root,target);
 // On restart repair missing or interrupted writes without touching an
 // unchanged file watched by an importer.
 try{if((await fs.readFile(file)).equals(raw))return;}catch(e){if(e.code!=='ENOENT')throw e;}
 await atomicWrite(file,raw);
}
