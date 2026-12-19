$ErrorActionPreference = 'Stop'
$taskName = 'Network Monitor Background'
$root = $PSScriptRoot
. (Join-Path $root 'runtime-config.ps1')
$installation = Get-NetworkMonitorInstallation
$identity = $installation.account
$account = New-Object Security.Principal.NTAccount($identity)
if ($account.Translate([Security.Principal.SecurityIdentifier]).Value -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    throw 'Run this installer as the configured account so its vaults and PM2 state can be migrated.'
}
Set-NetworkMonitorEnvironment $installation
$node = $installation.nodeExecutable
$pm2 = Join-Path $installation.pm2Module 'bin/pm2'
if (-not (Test-Path -LiteralPath $pm2) -or -not (Test-Path -LiteralPath (Join-Path $installation.pm2Home 'dump.pm2'))) {
    throw 'Start and save the project PM2 services before installing the boot task.'
}
New-Item -ItemType Directory -Path (Join-Path $root 'runtime') -Force | Out-Null
$log = Join-Path $root 'runtime/boot-install.log'
Start-Transcript -LiteralPath $log -Force | Out-Null
try {
    $backup = Join-Path $root ('runtime/backups/boot-install-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $backup | Out-Null
    $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($existing) { Export-ScheduledTask -TaskName $taskName | Set-Content -LiteralPath (Join-Path $backup 'previous-live-task.xml') -Encoding Unicode }
    Save-NetworkMonitorInstallation $installation
    $configFile = Get-NetworkMonitorConfigPath
    $powershell = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $action = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $root + '\boot-launch.ps1" -ConfigFile "' + $configFile + '"') -WorkingDirectory $root
    $boot = New-ScheduledTaskTrigger -AtStartup
    $boot.Delay = 'PT15S'
    $retry = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType S4U -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
    # Stop the old interactive supervisor and its daemon, so the replacement
    # daemon and all workers originate in the noninteractive Windows task.
    if ($existing) { Stop-ScheduledTask -TaskName $taskName }
    $stop = Start-Process -FilePath $node -ArgumentList ('"' + $pm2 + '" kill') -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'runtime/boot-handover-out.log') -RedirectStandardError (Join-Path $root 'runtime/boot-handover-error.log')
    if (-not $stop.WaitForExit(90000)) { Stop-Process -Id $stop.Id -Force; throw 'PM2 shutdown timed out; replacement was not started.' }
    $stop.Refresh()
    if ($null -ne $stop.ExitCode -and $stop.ExitCode -ne 0) { throw 'PM2 shutdown failed.' }
    if (-not ((Get-Content -LiteralPath (Join-Path $root 'runtime/boot-handover-out.log') -Raw) -match 'PM2 Daemon Stopped')) { throw 'PM2 shutdown was not confirmed.' }
    & icacls.exe $backup /inheritance:r /grant:r "${identity}:(OI)(CI)F" 'SYSTEM:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not restrict backup access.' }
    Get-ChildItem -LiteralPath (Join-Path $root 'runtime') -Filter '*.dpapi' | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $backup -Force }
    & $node (Join-Path $root 'migrate-boot-vaults.mjs') $backup
    if ($LASTEXITCODE -ne 0) { throw 'Encrypted vault migration failed.' }
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($boot,$retry) -Principal $principal -Settings $settings -Description 'Network Monitor: boot startup without user logon, isolated PM2 checks and automatic recovery. No Windows password stored.' -Force | Out-Null
    Export-ScheduledTask -TaskName $taskName | Set-Content -LiteralPath (Join-Path $root 'runtime/background-task.xml') -Encoding Unicode
    Start-ScheduledTask -TaskName $taskName
    [ordered]@{ installedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); taskName=$taskName; user=$identity; logonType='S4U'; bootTrigger=$true; periodicRecoverySeconds=60; backup=$backup } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'runtime/boot-install.json') -Encoding UTF8
    Write-Output 'Boot task installed and started. Validate fresh process and sampling evidence separately.'
} catch {
    Write-Output ('INSTALL_FAILED: ' + $_.Exception.Message)
    throw
} finally { Stop-Transcript | Out-Null }
