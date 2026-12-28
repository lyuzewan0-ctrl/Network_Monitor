import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

// Read only system transition identifiers and timestamps, without event text.
// Kernel-Boot also covers Windows fast startup. A service restart is not a boot.
export async function powerEvents(since,run=promisify(execFile)){
  if(process.platform!=='win32'||!Number.isSafeInteger(since))return [];
  const script=`
    $from=[DateTimeOffset]::FromUnixTimeMilliseconds(${since}).LocalDateTime
    $events=Get-WinEvent -FilterHashtable @{LogName='System';StartTime=$from;
      ProviderName=@('Microsoft-Windows-Kernel-Boot','Microsoft-Windows-Kernel-Power','Microsoft-Windows-Kernel-General','Microsoft-Windows-Power-Troubleshooter');
      Id=@(1,12,13,27,42,107,506,507)} -MaxEvents 512 -ErrorAction SilentlyContinue
    $out=foreach($event in $events){
      $kind=switch ($event.ProviderName+'/'+$event.Id) {
        'Microsoft-Windows-Kernel-Boot/27' {'boot'}
        'Microsoft-Windows-Kernel-General/12' {'boot'}
        'Microsoft-Windows-Kernel-General/13' {'shutdown'}
        'Microsoft-Windows-Kernel-Power/42' {'sleep'}
        'Microsoft-Windows-Kernel-Power/506' {'sleep'}
        'Microsoft-Windows-Kernel-Power/107' {'wake'}
        'Microsoft-Windows-Kernel-Power/507' {'wake'}
        'Microsoft-Windows-Power-Troubleshooter/1' {'wake'}
      }
      if($kind){@{kind=$kind;at=([DateTimeOffset]$event.TimeCreated).ToUnixTimeMilliseconds()}}
    }
    ConvertTo-Json -InputObject @($out) -Compress`;
  const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:8000,maxBuffer:65536});
  return JSON.parse(stdout.trim());
}
