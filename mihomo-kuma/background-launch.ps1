param([switch]$Watch, [string]$ConfigFile)
$ErrorActionPreference = 'Stop'
if ($ConfigFile) { $env:NETWORK_MONITOR_CONFIG = $ConfigFile }
. (Join-Path $PSScriptRoot 'runtime-config.ps1')
$installation = Get-NetworkMonitorInstallation
Set-NetworkMonitorEnvironment $installation
Set-Location -LiteralPath $PSScriptRoot
$arguments = @((Join-Path $PSScriptRoot 'background-start.mjs'))
if ($Watch) { $arguments += '--watch' }
& $installation.nodeExecutable @arguments
exit $LASTEXITCODE
