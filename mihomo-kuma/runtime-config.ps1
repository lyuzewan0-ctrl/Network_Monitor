function Get-NetworkMonitorConfigPath {
    $workspace = Split-Path -Parent $PSScriptRoot
    $file = $env:NETWORK_MONITOR_CONFIG
    if (-not $file) { $file = 'network-monitor.local.json' }
    if (-not [IO.Path]::IsPathRooted($file)) { $file = Join-Path $workspace $file }
    return [IO.Path]::GetFullPath($file)
}

function Get-NetworkMonitorInstallation {
    $workspace = Split-Path -Parent $PSScriptRoot
    $file = Get-NetworkMonitorConfigPath
    $nodeExe = $null
    if (Test-Path -LiteralPath $file) {
        $settings = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
        $nodeExe = $settings.installation.nodeExecutable
    }
    if (-not $nodeExe) { $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source }
    if (-not [IO.Path]::IsPathRooted($nodeExe)) { $nodeExe = Join-Path $workspace $nodeExe }
    if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { throw 'Configured Node.js executable was not found.' }
    $previousEncoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
        $resolved = & $nodeExe (Join-Path $workspace 'network-monitor.config.cjs') --installation
        if ($LASTEXITCODE -ne 0) { throw 'Network Monitor configuration is invalid.' }
        return ($resolved | ConvertFrom-Json)
    } finally { [Console]::OutputEncoding = $previousEncoding }
}

function Set-NetworkMonitorEnvironment($Installation) {
    $env:USERPROFILE = $Installation.userProfile
    $env:APPDATA = $Installation.appData
    $env:LOCALAPPDATA = $Installation.localAppData
    $env:PM2_HOME = $Installation.pm2Home
}

function Save-NetworkMonitorInstallation($Installation) {
    $file = Get-NetworkMonitorConfigPath
    $settings = [pscustomobject]@{}
    if (Test-Path -LiteralPath $file) { $settings = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json }
    $settings | Add-Member -NotePropertyName installation -NotePropertyValue $Installation -Force
    $temp = $file + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    try {
        [IO.File]::WriteAllText($temp, ($settings | ConvertTo-Json -Depth 16), (New-Object Text.UTF8Encoding($false)))
        if (Test-Path -LiteralPath $file) { [IO.File]::Replace($temp, $file, [NullString]::Value) }
        else { [IO.File]::Move($temp, $file) }
    } finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp } }
}
