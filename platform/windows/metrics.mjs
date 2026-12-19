import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
export async function metrics(cores){
  const ids=cores.map(c=>c.pid);
  if(!ids.every(Number.isSafeInteger))return [];
  const cmd='$ErrorActionPreference="Stop";$ids=@('+ids.join(',')+');'+
    '$m=Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "IDProcess='+ids.join(' OR IDProcess=')+'" -Property IDProcess,WorkingSetPrivate;'+
    '$rows=foreach($id in $ids){$p=Get-Process -Id $id;$w=($m | Where-Object IDProcess -eq $id).WorkingSetPrivate;'+
    'if($null -eq $w){throw "counter"};[pscustomobject]@{privateMiB=[math]::Round($w/1MB,2);cpuMs=[math]::Round($p.CPU*1000,1)}};ConvertTo-Json -Compress -InputObject @($rows)';
  try{
    const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:10000});
    return JSON.parse(stdout);
  }catch{return [];}
}
