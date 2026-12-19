param([Parameter(Mandatory=$true)][string]$ConfigFile)
$ErrorActionPreference = 'Stop'
$env:NETWORK_MONITOR_CONFIG = $ConfigFile
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime-config.ps1')
$installation = Get-NetworkMonitorInstallation
Save-NetworkMonitorInstallation $installation
$saved = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($saved.filters.excludedNodeNames[0] -ne 'fixture-preserved') { throw 'Installer discarded existing settings.' }
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::Write(($installation | ConvertTo-Json -Compress))
