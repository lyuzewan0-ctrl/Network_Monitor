param([string]$Official="$env:ProgramFiles\FlClash",[switch]$Offline)
$ErrorActionPreference='Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..")
$env:CI='true'
$env:FLUTTER_SUPPRESS_ANALYTICS='true'
$env:PUB_CACHE="$PWD\diagnostics\dart-cache"
New-Item -ItemType Directory -Path diagnostics -Force | Out-Null
function Get-VerifiedArchive($url,$file,$hash,$dest) {
    if (!(Test-Path -LiteralPath $file)) {
        curl.exe -fSL --retry 3 -o "$file.part" $url
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash "$file.part").Hash -ne $hash) {throw "Download failed for $file"}
        Rename-Item -LiteralPath "$file.part" -NewName (Split-Path $file -Leaf)
    }
    if ((Get-FileHash $file).Hash -ne $hash) {throw "Unexpected SHA-256 for $file"}
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    tar.exe -xf $file -C $dest
    if ($LASTEXITCODE -ne 0) {throw "Extraction failed for $file"}
}
if (!(Test-Path 'diagnostics/flutter/bin/flutter.bat')) {
    Get-VerifiedArchive 'https://storage.googleapis.com/flutter_infra_release/releases/stable/windows/flutter_windows_3.50.2-stable.zip' 'diagnostics/flutter-3.50.2.zip' '66e36808bef44e7eea605e13cb18e809ff6529d4fbda8bb330a0a1e6603775e8' 'diagnostics'
}
if (!(Test-Path 'diagnostics/webview2/lib/net462/Microsoft.Web.WebView2.Core.dll')) {
    Get-VerifiedArchive 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.3650.58/microsoft.web.webview2.1.0.3650.58.nupkg' 'diagnostics/webview2.zip' '911a472128c82ac8baa0c486c23342cc9dd6e7dc50d754e676726642ca065c60' 'diagnostics/webview2'
}
$env:PATH="$PWD\diagnostics\flutter\bin;$env:PATH"
$src='diagnostics/flclash-upstream'
if (!(Test-Path "$src/.git")) {
    git clone --depth 1 --branch v0.9.6 https://github.com/concord-net/FlClash.git $src
    if ($LASTEXITCODE -ne 0) {throw 'FlClash checkout failed'}
}
if ((git -C $src rev-parse HEAD) -ne 'dc3f620159197a3bfeb99f6d70185266d314de42') {throw 'Unexpected FlClash source'}
if (!(Test-Path "$src/plugins/prism_ui/pubspec.yaml")) {
    git -C $src -c url.https://github.com/.insteadOf=git@github.com: submodule update --init --depth 1 plugins/prism_ui
    if ($LASTEXITCODE -ne 0) {throw 'Prism checkout failed'}
}
if ((git -C "$src/plugins/prism_ui" rev-parse HEAD) -ne 'be311026e8951345a39a9152559aa924fd9dc021') {throw 'Unexpected Prism revision'}
New-Item -ItemType Directory -Force -Path "$src/concord/assets" | Out-Null
Copy-Item "$Official/data/flutter_assets/concord/assets/ca-certificates.crt" "$src/concord/assets/"
node "$PSScriptRoot/integrate.mjs" $src
if ($LASTEXITCODE -ne 0) {throw 'Overlay mismatch'}
Push-Location $src
try {
    flutter.bat --no-version-check --version
    if ($LASTEXITCODE -ne 0) {throw 'Flutter unavailable'}
    if ($Offline) {dart.bat pub get --offline --enforce-lockfile}
    else {dart.bat pub get --enforce-lockfile}
    if ($LASTEXITCODE -ne 0) {throw 'Unable to resolve pinned packages'}
    flutter.bat --no-version-check gen-l10n
    if ($LASTEXITCODE -ne 0) {throw 'Localization generation failed'}
} finally {Pop-Location}
