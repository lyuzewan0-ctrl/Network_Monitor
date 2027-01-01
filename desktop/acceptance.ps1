#requires -Version 7.2
# Run on a test account without an installed desktop edition. Leaves test data for inspection.
param([Parameter(Mandatory)][string]$Installer,[Parameter(Mandatory)][string]$Trial)
$ErrorActionPreference='Stop'
$setup=(Resolve-Path -LiteralPath $Installer).Path
$base=[IO.Path]::GetFullPath($Trial,$PWD.Path)
$exe=Join-Path $base 'Network Monitor.exe'
$reg='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\NetworkMonitorDesktop'
$run='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if((Test-Path -LiteralPath $base) -or (Test-Path $reg) -or (Get-Process -Name 'Network Monitor' -ErrorAction Ignore) -or (Get-ItemProperty $run).'Network Monitor Desktop'){throw 'Use a new test folder and a free install slot'}
foreach($port in 43172,43173,43174){
    $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$port)
    $listener.Start()
    $listener.Stop()
}
function Install-Trial {
    $p=Start-Process -FilePath $setup -ArgumentList "/S /D=$base" -PassThru -Wait -WindowStyle Hidden
    if($p.ExitCode -ne 0 -or !(Test-Path -LiteralPath $exe)){throw 'Installation failed'}
}
function Start-Trial {
    Start-Process -FilePath $exe -WindowStyle Hidden
    for($i=0;$i -lt 240;$i++){
        Start-Sleep -Seconds 1
        if(!(Test-Path "$base\User\status")){continue}
        $line=Get-Content -LiteralPath "$base\User\status" -Raw
        if($line -like 'ERROR*'){throw $line}
        if($line -eq 'READY 43172 1'){return}
    }
    throw 'Startup timeout'
}
function Read-Trial {
    foreach($route in '/','/subscriptions','/api/subscriptions','/chain','/history','/chain-export'){
        $resp=Invoke-WebRequest "http://127.0.0.1:43172$route" -NoProxy -TimeoutSec 30
        if($resp.StatusCode -ne 200 -or !$resp.RawContentLength){throw $route}
    }
}
Install-Trial
# Isolate the test even if a separate source installation is listening on 3012.
[void][IO.Directory]::CreateDirectory("$base\User")
[void][IO.Directory]::CreateDirectory("$base\app\mihomo-kuma\runtime")
Set-Content -LiteralPath "$base\User\owned" -Value 1
Set-Content -LiteralPath "$base\app\mihomo-kuma\runtime\portable-chain.enabled" -Value 1
Set-Content -LiteralPath "$base\app\network-monitor.local.json" -Value '{"ports":{"web":43172,"subscriptions":43173,"publication":43174}}'
Start-Trial
Read-Trial
$token="$base\app\mihomo-kuma\runtime\publication-token.dpapi"
$hash=(Get-FileHash $token).Hash
if((Get-ItemProperty $run).'Network Monitor Desktop' -ne ('"'+$exe+'" --login')){throw 'Autostart'}
Start-Process -FilePath $exe -ArgumentList '--exit' -Wait -WindowStyle Hidden
Start-Sleep -Seconds 3
Read-Trial
Start-Process -FilePath $exe -WindowStyle Hidden
Start-Sleep -Seconds 4
Install-Trial
$snap=Get-ChildItem "$base\Backups" -Directory | Where-Object Name -Match '^\d' | Sort-Object Name | Select-Object -Last 1
if((Get-ChildItem $snap.FullName -Filter *.sqlite -Recurse).Count -ne 5){throw 'Backup'}
Push-Location "$base\app"
try {
    Set-Content -LiteralPath .\mihomo-kuma\runtime\rollback-canary.json -Value '{}'
    .\node.exe portable/snapshots.mjs restore
    if($LASTEXITCODE -or (Test-Path .\mihomo-kuma\runtime\rollback-canary.json)){throw 'Rollback'}
}finally{Pop-Location}
Start-Trial
Read-Trial
$p=Start-Process -FilePath "$base\Uninstall.exe" -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
Start-Sleep -Seconds 3
if($p.ExitCode -or (Test-Path $exe) -or (Test-Path "$base\app\node.exe") -or (Test-Path $reg) -or (Get-ItemProperty $run).'Network Monitor Desktop'){throw 'Uninstall'}
if((Get-FileHash $token).Hash -ne $hash -or (Get-ChildItem "$base\app" -Filter *.sqlite -Recurse).Count -ne 5){throw 'Data retention'}
Write-Output 'PASS install, first run, 5 services, autostart, UI quit, restart, in-place upgrade, backup, restore, uninstall and retention'
