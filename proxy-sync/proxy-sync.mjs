import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {ConnectivityMonitor,normalizeConfig} from './monitor.mjs';
import {MonitorStore} from './monitor-store.mjs';
import {readSystemProxy} from './system-proxy.mjs';
import {canNotify} from './monitor-notifications.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const log=event=>console.log(JSON.stringify({at:Date.now(),...event}));

import {platform} from '../platform/index.mjs';
import {acquireServiceLock} from '../platform/lock.mjs';

export function notifier(settings,adapter=platform){return async message=>{
  if(canNotify(settings,message.monitorID))await adapter.notify(settings,message,log);
};}

export async function main(){
  const lock=await acquireServiceLock('network-connectivity',root);
  const abort=new AbortController();
  const stop=()=>abort.abort();process.once('SIGINT',stop);process.once('SIGTERM',stop);
  let store;
  try{
    let raw={};
    try{raw=JSON.parse(await fs.readFile(path.join(root,'monitor.config.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    const config=normalizeConfig(raw);
    store=new MonitorStore(path.join(root,'runtime/connectivity.sqlite'));
    const monitor=new ConnectivityMonitor({config,store,readProxy:readSystemProxy,notify:process.argv.includes('--no-notify')?()=>{}:notifier(config.notifications)});
    log({event:'connectivity_started',targets:config.targets.length});
    do{
      await monitor.tick({signal:abort.signal});
      const file=path.join(root,'runtime/status.json'),tmp=file+'.'+process.pid+'.tmp';
      await fs.writeFile(tmp,JSON.stringify({...monitor.status(),pid:process.pid})+'\n');await fs.rename(tmp,file);
      if(process.argv.includes('--once'))break;
      await sleep(config.pollIntervalMs,undefined,{signal:abort.signal}).catch(()=>{});
    }while(!abort.signal.aborted);
  }finally{store?.close();lock.close();process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{log({event:'connectivity_failed'});process.exitCode=1;});
