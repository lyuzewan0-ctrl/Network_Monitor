import {createHash} from 'node:crypto';
import {createReadStream,existsSync} from 'node:fs';
import {mkdir,readFile,rename,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';

const assets=JSON.parse(await readFile(join(import.meta.dirname,'assets.json'),'utf8'));
const dir=join(import.meta.dirname,'../diagnostics/research');
const args=process.argv.slice(2),targets=args.filter(x=>x!=='--offline');
if(!targets.length||targets.some(t=>!Object.hasOwn(assets,t)))throw Error('Specify windows, linux, openwrt or android');
async function sha(file){
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(file))hash.update(chunk);
 return hash.digest('hex');
}
const run=(command,params)=>execFileSync(command,params,{cwd:dir,windowsHide:true,stdio:'inherit'});
async function stage(name,[url,expected]){
 const path=join(dir,name);
 await mkdir(dirname(path),{recursive:true});
 if(existsSync(path)){
  if(await sha(path)!==expected)throw Error('Invalid cached SHA256: '+name);
  return;
 }
 if(args.includes('--offline'))throw Error('Missing: '+name);
 const part=path+'.'+process.pid+'.part';
 for(let i=0;i<3;i++){
  try{
   console.log('Downloading',name);
   run('curl',['-q','--proto','=https','--proto-redir','=https','-fsSL','--connect-timeout','20','--max-time','1200','-o',part,url]);
   if(await sha(part)!==expected)throw Error('Invalid SHA256: '+name);
   await rename(part,path);
   return;
  }catch(err){
   await rm(part,{force:true});
   if(i===2)throw err;
   await wait(2000*(i+1));
  }
 }
}
for(const t of targets){
 const files=Object.entries(assets[t]);
 for(const [name,source] of files)await stage(name,source);
 console.log(t,files.length,'SHA256 OK');
 // ZIPs contain portable executables / system images. Never invoke installers.
 if(t==='windows'||t==='android'){
  if(process.platform!=='win32')throw Error('Windows host required');
  for(const [name] of files)if(name.endsWith('.zip')){
   run('tar.exe',['-xf',name,...name.startsWith('Xray-')?['xray.exe']:[]]);
  }
 }
}
