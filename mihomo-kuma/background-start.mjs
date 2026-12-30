import {installation} from '../network-monitor.config.cjs';
import {normalizeMonitorPriority} from '../platform/windows/priority.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {spawn} from 'node:child_process';
const root=path.dirname(fileURLToPath(import.meta.url)),workspace=path.dirname(root);
export const expectedProcesses={
 'proxy-sync':path.join(workspace,'proxy-sync/proxy-sync.mjs'),
 'mihomo-kuma':path.join(root,'service.mjs'),
 'mihomo-chain':path.join(root,'chain-service.mjs'),
 'mihomo-stability':path.join(root,'stability-server.mjs'),
 'mihomo-subscriptions':path.join(root,'subscription-service.mjs'),
};
const same=(a,b)=>typeof a==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
// A new client on every pass is essential: PM2's reconnecting RPC socket can
// keep a failed client alive indefinitely after the daemon has disappeared.
export function isolatedCheck({timeoutMs=120000,command=process.execPath,args=[fileURLToPath(import.meta.url)],spawnChild=spawn}={}){
 return new Promise(resolve=>{
  const child=spawnChild(command,args,{cwd:root,windowsHide:true,stdio:'ignore'});
  let timedOut=false,settled=false;
  const finish=code=>{if(settled)return;settled=true;clearTimeout(timer);resolve({ok:code===0&&!timedOut,timedOut,exitCode:code});};
  const timer=setTimeout(()=>{timedOut=true;child.kill();finish(null);},timeoutMs);
  child.once('error',()=>finish(null));child.once('exit',finish);
 });
}
async function supervise(){
 for(;;){
  const result=await isolatedCheck();
  await fs.writeFile(path.join(root,'runtime/background-supervisor.json'),JSON.stringify({at:Date.now(),pid:process.pid,...result}));
  await sleep(result.ok?60000:10000);
 }
}
export function validateSaved(saved,expected=expectedProcesses){
 for(const [name,script]of Object.entries(expected)){
  const rows=saved.filter(p=>p.name===name);
  if(rows.length!==1||!same(rows[0].pm_exec_path,script)||rows[0].autorestart!==true||rows[0].status!=='online')throw Error('SAVED_PROCESS_LIST_INVALID');
 }
}
export async function ensureBackground(pm,{expected=expectedProcesses,checkOnly=false}={}){
 let rows=await pm('list');
 const validate=()=>{for(const [name,script]of Object.entries(expected)){const matches=rows.filter(p=>p.name===name);if(matches.length>1||matches.some(p=>!same(p.pm2_env.pm_exec_path,script)))throw Error('RUNNING_PROCESS_IDENTITY_MISMATCH');}};
 validate();
 if(!checkOnly){
  if(Object.keys(expected).some(name=>!rows.some(p=>p.name===name))){await pm('resurrect');rows=await pm('list');validate();}
  for(const name of Object.keys(expected)){const p=rows.find(p=>p.name===name);if(p&&['stopped','errored'].includes(p.pm2_env.status))await pm('restart',name);}
  rows=await pm('list');validate();
 }
 const processes=Object.keys(expected).map(name=>{const p=rows.find(p=>p.name===name);return {name,pid:p?.pid??null,status:p?.pm2_env.status??'missing',autorestart:p?.pm2_env.autorestart===true,script:p?.pm2_env.pm_exec_path??null};});
 return {at:Date.now(),ok:processes.every(p=>p.status==='online'&&p.autorestart),processes};
}
async function main(){
 const checkOnly=process.argv.includes('--check'),watch=process.argv.includes('--watch'),home=installation.pm2Home;
 if(!checkOnly)normalizeMonitorPriority();
 if(watch)return supervise();
 process.env.PM2_HOME=home;
 const saved=JSON.parse(await fs.readFile(path.join(home,'dump.pm2'),'utf8'));validateSaved(saved);
 const pm2=createRequire(import.meta.url)(installation.pm2Module);
 const pm=(method,...args)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('PM2_'+method.toUpperCase()+'_TIMEOUT')),15000);pm2[method](...args,(e,v)=>{clearTimeout(timer);e?reject(Error('PM2_'+method.toUpperCase()+'_FAILED')):resolve(v);});});
 const deadline=setTimeout(()=>{console.error('BACKGROUND_START_TIMEOUT');process.exit(1);},120000);
 try{
  await pm('connect');let result;
  for(let attempt=0;attempt<(checkOnly?1:6);attempt++){
   try{result=await ensureBackground(pm,{checkOnly});if(result.ok)break;}catch(e){result={at:Date.now(),ok:false,error:/^[A-Z_]+$/.test(e.message)?e.message:'BACKGROUND_START_FAILED'};}
   if(!checkOnly&&attempt<5)await sleep(10000);
  }
  await fs.mkdir(path.join(root,'runtime'),{recursive:true});
  await fs.writeFile(path.join(root,'runtime',checkOnly?'background-status.json':'background-start.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;
  clearTimeout(deadline);
 }finally{clearTimeout(deadline);pm2.disconnect();}
}
if(process.argv[1]&&same(process.argv[1],fileURLToPath(import.meta.url)))main().then(()=>process.exit(process.exitCode??0),()=>{console.error('BACKGROUND_START_FAILED');process.exit(1);});
