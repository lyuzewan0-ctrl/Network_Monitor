param([ValidateSet('start', 'stop', 'restart', 'status', 'logs', 'save')][string]$Action = 'status')
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'runtime/boot-install.json')) {
    if ($Action -eq 'status') { Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime/background-start.json'); Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime/background-supervisor.json'); return }
    if ($Action -eq 'logs') { Get-Content -LiteralPath (Join-Path $PSScriptRoot 'logs/out.log') -Tail 30; Get-Content -LiteralPath (Join-Path $PSScriptRoot 'logs/error.log') -Tail 10; return }
    throw 'Boot mode runs in Session 0. Interactive PM2 commands are disabled to avoid a second daemon. See BOOT-BACKGROUND.md for maintenance.'
}
. (Join-Path $PSScriptRoot 'runtime-config.ps1')
$installation = Get-NetworkMonitorInstallation
Set-NetworkMonitorEnvironment $installation
$nodeExe = $installation.nodeExecutable
$pm2Cli = Join-Path $installation.pm2Module 'bin/pm2'
if (-not (Test-Path -LiteralPath $pm2Cli)) { throw 'Existing PM2 installation was not found.' }
switch ($Action) {
    'start' { & $nodeExe $pm2Cli start (Join-Path $PSScriptRoot 'ecosystem.config.cjs') --only mihomo-kuma }
    'stop' { & $nodeExe $pm2Cli stop mihomo-kuma }
    'restart' { & $nodeExe $pm2Cli restart mihomo-kuma }
    'status' { & $nodeExe $pm2Cli status }
    'logs' { & $nodeExe $pm2Cli logs mihomo-kuma --lines 30 --nostream }
    'save' { & $nodeExe $pm2Cli save }
}
if ($LASTEXITCODE -ne 0) { throw "PM2 command failed: $LASTEXITCODE" }
