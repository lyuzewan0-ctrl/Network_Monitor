// Guardian: no credentials in argv, environment or logs. See concord.mjs for startup file isolation.
// Losing the parent's IPC pipe (including a PM2 crash) terminates our core.
import {spawn} from 'node:child_process';
import {mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {coreDiagnostic} from './geo-errors.mjs';
import {concordConfig,prepareConcord} from './concord.mjs';
let core,closing=false,release;
const home=path.join(os.tmpdir(),'mihomo-geo-'+randomUUID());
async function close(){
  if(closing)return;closing=true;
  await release?.().catch(()=>{});
  if(core&&core.exitCode===null){core.kill();await new Promise(r=>{core.once('exit',r);setTimeout(r,1500).unref();});}
  // The absolute, random child directory is checked before recursive cleanup.
  if(path.dirname(path.resolve(home))===path.resolve(os.tmpdir())&&/^mihomo-geo-[0-9a-f-]{36}$/.test(path.basename(home)))await rm(home,{recursive:true,force:true}).catch(()=>{});
  process.exit(0);
}
process.once('disconnect',close);process.once('SIGTERM',close);process.once('SIGINT',close);
const deadline=setTimeout(close,60000);deadline.unref();
process.once('message',async ({binary,config,persistent,kernel})=>{
  try{
    if(persistent)clearTimeout(deadline);
    await mkdir(home,{recursive:false});if(closing)return;
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^CLASH_|^MIHOMO_|^CONCORD_|proxy/i.test(k)&&!/_proxy$/i.test(k)));
    const concord=kernel==='concord';
    if(concord){
      release=await prepareConcord(binary,home,config,env);
      if(closing){await release();return;}
      process.once('message',async m=>{
        try{
          if(!m.loaded)throw Error();
          await release();release=null;
          if(process.connected)process.send({released:true});
        }catch{await close();}
      });
    }
    core=spawn(binary,concord?['run','-d',home]:['-d',home,'-f','-'],{windowsHide:true,stdio:['pipe','pipe','pipe'],env});
    // Raw core output never leaves this process or reaches a log file.
    // Only finite reason codes cross IPC; buffer size is strictly bounded.
    for(const stream of [core.stdout,core.stderr]){let pending='';stream.on('data',chunk=>{
      pending=(pending+chunk.toString('utf8')).slice(-16384);const lines=pending.split('\n');pending=lines.pop();
      for(const line of lines){const diagnostic=coreDiagnostic(line);if(diagnostic&&process.connected)process.send({diagnostic},()=>{});}
    });}
    core.once('error',()=>{if(process.connected)process.send({error:'instance_start'},()=>{});close();});
    core.once('exit',()=>{if(process.connected)process.send({error:'instance_start'},()=>{});close();});
    // Both pinned engines dropped global-client-fingerprint. Use the same
    // per-node TLS defaults as prepareConcord and export validation.
    core.stdin.on('error',()=>{});core.stdin.end(concord?undefined:JSON.stringify(concordConfig(config)));
    if(process.connected)process.send({pid:core.pid},()=>{});
  }catch(e){if(process.connected)process.send({error:e.safeCode==='CONCORD_CONFIG_WARNING'?e.safeCode:'instance_start'},()=>{});await close();}
});
