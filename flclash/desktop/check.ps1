param([switch]$Smoke,[string]$Official="$env:ProgramFiles\FlClash")
$ErrorActionPreference='Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..")
$env:CI='true'
$env:FLUTTER_SUPPRESS_ANALYTICS='true'
$env:PUB_CACHE="$PWD\diagnostics\dart-cache"
$env:PATH="$PWD\diagnostics\flutter\bin;$env:PATH"
$env:FRB_DART_LOAD_EXTERNAL_LIBRARY_NATIVE_LIB_DIR=$Official
node "$PSScriptRoot/integrate.mjs"
if ($LASTEXITCODE -ne 0){ throw 'Overlay mismatch' }
Push-Location diagnostics/flclash-upstream
try {
    flutter.bat --no-version-check analyze --no-pub --no-fatal-infos
    if ($LASTEXITCODE -ne 0) {throw 'Analysis failed'}
    $pubspec=Join-Path $PWD 'pubspec.yaml'
    $original=[IO.File]::ReadAllText($pubspec)
    try {
        [IO.File]::WriteAllText($pubspec,$original.Replace('build_assets: true','build_assets: false'))
        flutter.bat --no-version-check test --no-pub -r expanded test/monitor_test.dart test/views/navigation_test.dart test/pages/home_test.dart test/widgets/filled_prefix_icons_test.dart test/l10n test/lint/dynamic_message_key_test.dart
        if ($LASTEXITCODE -ne 0){throw 'Flutter regression failed'}
    } finally {[IO.File]::WriteAllText($pubspec,$original)}
} finally {Pop-Location}
if (!$Smoke) {return}
& "$PSScriptRoot/build.ps1" -Smoke -Official $Official
Push-Location flclash/dist/Monitor-smoke
try {
    $log='Monitor/panel-smoke.log'
    $start=if (Test-Path $log) {@(Get-Content $log).Count} else {0}
    $p=Start-Process -FilePath (Resolve-Path FlClash.exe).Path -WorkingDirectory $PWD.Path -WindowStyle Hidden -PassThru
    if (!$p.WaitForExit(35000) -or $p.ExitCode -ne 0){throw 'Smoke window failed'}
    $events=Get-Content $log | Select-Object -Skip $start
    $ready=@($events | Where-Object {$_ -like 'dashboard=true embedded=True visible=True*'})
    if ($ready.Count -lt 2 -or $events -notcontains 'received hide' -or
        @($events | Where-Object {$_ -eq 'ack'}).Count -ne 2) {throw 'Panel or client IPC failed'}
    'Verified embedded dashboard, navigation, resize and two synthetic actions.'
} finally {Pop-Location}
