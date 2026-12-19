param([string]$ConfigFile)
$ErrorActionPreference = 'Stop'
if ($ConfigFile) { $env:NETWORK_MONITOR_CONFIG = $ConfigFile }
. (Join-Path $PSScriptRoot 'runtime-config.ps1')
# Installation records resolve the same account paths before desktop logon.
$installation = Get-NetworkMonitorInstallation
Set-NetworkMonitorEnvironment $installation
Set-Location -LiteralPath $PSScriptRoot
& $installation.nodeExecutable (Join-Path $PSScriptRoot 'boot-preflight.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $installation.nodeExecutable (Join-Path $PSScriptRoot 'background-start.mjs') --watch
exit $LASTEXITCODE
