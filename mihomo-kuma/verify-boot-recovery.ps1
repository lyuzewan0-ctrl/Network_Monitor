$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$reportFile = Join-Path $root 'runtime/boot-recovery-verification.json'
$report = [ordered]@{ startedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); passed=$false; checks=@() }
function Save-Report { $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $reportFile -Encoding UTF8 }
function Read-State { Get-Content -LiteralPath (Join-Path $root 'runtime/background-start.json') -Raw | ConvertFrom-Json }
function Wait-Condition($Check,[int]$Seconds) {
    $limit = (Get-Date).AddSeconds($Seconds)
    do { if (& $Check) { return }; Start-Sleep -Seconds 2 } while ((Get-Date) -lt $limit)
    throw 'Recovery verification timed out.'
}
try {
    $before = Read-State
    if (-not $before.ok -or $before.processes.Count -ne 6) { throw 'Six healthy workers required before fault test.' }
    $worker = Get-CimInstance Win32_Process -Filter "ProcessId = $($before.processes[0].pid)"
    $daemon = Get-CimInstance Win32_Process -Filter "ProcessId = $($worker.ParentProcessId)"
    if ($daemon.SessionId -ne 0 -or $daemon.Name -ne 'node.exe' -or $daemon.CommandLine -notlike '*\pm2\lib\Daemon.js*') { throw 'Unexpected daemon identity.' }
    $faultAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    & taskkill.exe /PID $daemon.ProcessId /T /F | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not simulate daemon loss.' }
    Wait-Condition {
        $state = Read-State
        if (-not $state.ok -or $state.at -le $faultAt) { return $false }
        foreach($entry in $state.processes) {
            $p = Get-CimInstance Win32_Process -Filter "ProcessId = $($entry.pid)"
            if (-not $p -or $p.SessionId -ne 0 -or $entry.pid -in $before.processes.pid) { return $false }
        }
        return $true
    } 180
    $recovered = Read-State
    $report.checks += [ordered]@{name='daemon_tree_loss_auto_recovered';passed=$true;seconds=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$faultAt)/1000;processes=$recovered.processes}
    Save-Report
    $watch = Get-Content -LiteralPath (Join-Path $root 'runtime/background-supervisor.json') -Raw | ConvertFrom-Json
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $($watch.pid)"
    if ($p.SessionId -ne 0 -or $p.CommandLine -notlike '*\mihomo-kuma\background-start.mjs*--watch*') { throw 'Unexpected supervisor identity.' }
    $faultAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Stop-Process -Id $watch.pid -Force
    Wait-Condition {
        $next = Get-Content -LiteralPath (Join-Path $root 'runtime/background-supervisor.json') -Raw | ConvertFrom-Json
        return $next.at -gt $faultAt -and $next.ok -and $next.pid -ne $watch.pid
    } 180
    $after = Read-State
    if (@(Compare-Object $after.processes.pid $recovered.processes.pid).Count -ne 0) { throw 'Supervisor recovery unexpectedly replaced existing workers.' }
    $report.checks += [ordered]@{name='windows_recovers_supervisor_without_restarting_workers';passed=$true;seconds=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$faultAt)/1000}
    $preflight = Get-Content -LiteralPath (Join-Path $root 'runtime/boot-preflight.json') -Raw | ConvertFrom-Json
    if (-not $preflight.ok -or $preflight.at -le $faultAt) { throw 'Noninteractive credential preflight missing.' }
    $report.checks += [ordered]@{name='noninteractive_credential_decryption';passed=$true;evidence=$preflight}
    Start-ScheduledTask -TaskName 'Network Monitor Background'
    Start-Sleep -Seconds 5
    $after = Read-State
    if (@(Compare-Object $after.processes.pid $recovered.processes.pid).Count -ne 0) { throw 'Repeated task start changed workers.' }
    $report.checks += [ordered]@{name='duplicate_task_start_is_idempotent';passed=$true}
    $report.passed=$true
} catch { $report.error=$_.Exception.Message; throw }
finally { $report.finishedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();Save-Report }
