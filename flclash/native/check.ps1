param([string]$Official="$env:ProgramFiles\FlClash")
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
    flutter.bat --no-version-check gen-l10n
    if ($LASTEXITCODE -ne 0){throw 'Localization failed'}
    flutter.bat --no-version-check analyze --no-pub --no-fatal-infos
    if ($LASTEXITCODE -ne 0) {throw 'Analysis failed'}
    $pubspec=Join-Path $PWD 'pubspec.yaml'
    $original=[IO.File]::ReadAllText($pubspec)
    try {
        [IO.File]::WriteAllText($pubspec,$original.Replace('build_assets: true','build_assets: false'))
        flutter.bat --no-version-check test --no-pub -r expanded test/monitor_test.dart test/views/navigation_test.dart test/pages/home_test.dart test/widgets/filled_prefix_icons_test.dart test/l10n test/lint/dynamic_message_key_test.dart test/views/profiles_test.dart test/views/tools_test.dart test/views/proxies_list_test.dart test/views/proxies_group_offsets_test.dart test/views/dashboard/scroll_test.dart test/views/dashboard/layout_test.dart test/providers/profiles_action_test.dart test/providers/resource_refresh_test.dart
        if ($LASTEXITCODE -ne 0){throw 'Flutter regression failed'}
        flutter.bat --no-version-check test --no-pub -r expanded --dart-define=MONITOR_CONNECTIVITY=true test/monitor_test.dart
        if ($LASTEXITCODE -ne 0){throw 'Optional system network regression failed'}
    } finally {[IO.File]::WriteAllText($pubspec,$original)}
} finally {Pop-Location}
