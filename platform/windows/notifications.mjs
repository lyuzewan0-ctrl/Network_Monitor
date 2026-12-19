import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
function scriptPath(){
  return process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'Programs/NotificationForAll/notify-all.ps1');
}
export async function notificationAvailable(){
  try {return (await fs.stat(scriptPath())).isFile();} catch {return false;}
}
export async function notify(settings,message,log){
  if(!await notificationAvailable()){log({event:'notification_unavailable'});return;}
  const script=scriptPath();
  await new Promise(resolve=>{
    const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,
      '-Source',settings.source??'NetworkMonitor','-Title',message.title,'-Message',message.message,
      '-Priority',String(message.priority),'-Id',message.id];
    const child=spawn('powershell.exe',args,{windowsHide:true,stdio:'ignore'});
    const timer=setTimeout(()=>{child.kill();resolve();},15000);
    child.once('error',()=>{clearTimeout(timer);log({event:'notification_failed'});resolve();});
    child.once('exit',code=>{clearTimeout(timer);if(code!==0)log({event:'notification_failed'});resolve();});
  });
}
