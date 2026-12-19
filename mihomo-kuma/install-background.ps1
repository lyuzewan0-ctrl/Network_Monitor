param([switch]$Rollback)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'runtime/boot-install.json')) { throw 'Boot mode is installed. Do not replace it with the legacy logon task. See BOOT-BACKGROUND.md.' }
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$recordPath = Join-Path $PSScriptRoot 'runtime/background-install.json'
$taskName = 'Network Monitor Background'
if ($Rollback) {
    $record = Get-Content -LiteralPath $recordPath -Raw | ConvertFrom-Json
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    if ($record.previous) { Set-ItemProperty -LiteralPath $runKey -Name PM2 -Value $record.previous }
    else { Remove-ItemProperty -LiteralPath $runKey -Name PM2 -ErrorAction SilentlyContinue }
    Write-Output 'Restored previous PM2 login entry. Databases are unchanged.'
    exit
}
. (Join-Path $PSScriptRoot 'runtime-config.ps1')
$installation = Get-NetworkMonitorInstallation
$account = New-Object Security.Principal.NTAccount($installation.account)
if ($account.Translate([Security.Principal.SecurityIdentifier]).Value -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    throw 'Run this installer as the configured account.'
}
Set-NetworkMonitorEnvironment $installation
$launcher = Join-Path $PSScriptRoot 'background-launch.ps1'
$nodeExe = $installation.nodeExecutable
if (-not (Test-Path -LiteralPath $launcher) -or -not (Test-Path -LiteralPath $nodeExe)) { throw 'Startup files missing.' }
$previous = (Get-ItemProperty -LiteralPath $runKey -Name PM2 -ErrorAction SilentlyContinue).PM2
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and -not (Test-Path -LiteralPath $recordPath)) { throw 'An unmanaged task with this name already exists.' }
if (-not (Test-Path -LiteralPath $recordPath)) {
    $backupDir = Join-Path $PSScriptRoot ('runtime/backups/background-' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    New-Item -ItemType Directory -Path $backupDir | Out-Null
    Copy-Item -LiteralPath (Join-Path $installation.pm2Home 'dump.pm2') -Destination (Join-Path $backupDir 'dump.pm2')
    [ordered]@{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); previous = $previous; taskName = $taskName; backupDir = $backupDir; scope = 'Current user logon' } | ConvertTo-Json | Set-Content -LiteralPath $recordPath -Encoding utf8
}
$identity = $installation.account
Save-NetworkMonitorInstallation $installation
$configFile = Get-NetworkMonitorConfigPath
$action = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe') -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $launcher + '" -Watch -ConfigFile "' + $configFile + '"') -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Network Monitor: hidden login startup and PM2 recovery, independent of Codex; no password stored.' -Force | Out-Null
if ((Get-ScheduledTask -TaskName $taskName).State -ne 'Running') { Start-ScheduledTask -TaskName $taskName }
$ready = $false
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    Start-Sleep -Seconds 1
    $startupFile = Join-Path $PSScriptRoot 'runtime/background-start.json'
    if (Test-Path -LiteralPath $startupFile) {
        $state = Get-Content -LiteralPath $startupFile -Raw | ConvertFrom-Json
        if ($state.ok -and (Get-ScheduledTask -TaskName $taskName).State -eq 'Running') { $ready = $true; break }
    }
}
if (-not $ready) { throw 'Background task has not confirmed recovery; the legacy login entry is preserved.' }
& $nodeExe (Join-Path $PSScriptRoot 'background-start.mjs') --check
if ($LASTEXITCODE -ne 0) { throw 'Services are not ready; the legacy login entry is preserved.' }
Remove-ItemProperty -LiteralPath $runKey -Name PM2 -ErrorAction SilentlyContinue
Export-ScheduledTask -TaskName $taskName | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime/background-task.xml') -Encoding utf8
Write-Output 'Hidden Windows logon task verified; legacy PM2 login entry backed up and replaced. No password stored.'
