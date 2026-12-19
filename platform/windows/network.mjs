import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

export async function readSystemProxy(run=promisify(execFile)) {
  const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; $p=Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; @{enabled=[bool]$p.ProxyEnable; server=[string]$p.ProxyServer; pac=[bool]$p.AutoConfigURL} | ConvertTo-Json -Compress"],
  {windowsHide:true,timeout:10000,maxBuffer:16384});
  const state=JSON.parse(stdout);
  if(typeof state.enabled!=='boolean'||typeof state.server!=='string'||typeof state.pac!=='boolean')throw Error('SYSTEM_PROXY_INVALID');
  return state;
}

const run = promisify(execFile);
// Join by interface index. VPN and TUN interfaces can also have default routes.
const inventory = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$physical = @{}
foreach ($nic in Get-NetAdapter -Physical) {
    if ($nic.Status -eq 'Up') { $physical[[int]$nic.ifIndex] = $nic }
}
$routes = Get-NetRoute -PolicyStore ActiveStore | Where-Object {
    $_.DestinationPrefix -in @('0.0.0.0/0', '::/0') -and $physical.ContainsKey([int]$_.ifIndex)
}
$rows = foreach ($route in $routes) {
    $nic = $physical[[int]$route.ifIndex]
    [pscustomobject]@{ name = $nic.Name; index = [int]$nic.ifIndex; guid = [string]$nic.InterfaceGuid
        ipv4 = $route.DestinationPrefix -eq '0.0.0.0/0'; cost = [int]$route.RouteMetric + [int]$route.InterfaceMetric }
}
ConvertTo-Json -InputObject @($rows) -Compress`;

export async function listRoutes(execute = run) {
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', inventory],
    { windowsHide: true, timeout: 12000, encoding: 'utf8' });
  return JSON.parse(stdout.replace(/^\uFEFF/, ''));
}
