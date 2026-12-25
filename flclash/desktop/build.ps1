param(
  [switch]$Smoke,
  [switch]$Preview,
  [switch]$HostOnly,
  [string]$Official="$env:ProgramFiles\FlClash",
  [string]$Source='diagnostics/flclash-upstream',
  [string]$Sdk='diagnostics/flutter',
  [string]$WebView='diagnostics/webview2'
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../..").Path
Set-Location $root
if ($Smoke -and $Preview) { throw 'Choose one test entry point' }
$mode=if($Smoke){'smoke'}elseif($Preview){'preview'}else{'win-x64'}
$out=Join-Path $root "flclash\dist\Monitor-$mode"
$hostDir=Join-Path $out 'Monitor'
$engine=Join-Path $Sdk 'bin/cache/artifacts/engine/windows-x64-release'
function Confirm-Artifact($file,$expected) {
  if ((Get-FileHash -LiteralPath $file).Hash -ne $expected) { throw "Version mismatch: $file" }
}
function Invoke-CheckedBuild($command, [string[]]$parameters) {
  & $command @parameters
  if ($LASTEXITCODE -ne 0) { throw "Build failed: $command" }
}
Confirm-Artifact "$Official/FlClash.exe" 'D8FA969F619F6D5DEE0EBCFE015AF6ED4FEDCBB0769407675486CC3471D94887'
Confirm-Artifact "$Official/rust_api.dll" 'B285D022529D2D78764D0145F00C6E4329A2EEDC4C7905C1DD890423C1CD15B8'
Confirm-Artifact "$Official/FlClashCore.exe" 'A0ADD8458EB686B73BB5C6A808E010076F57E103D7380CD0179D59C19E7036B8'
Confirm-Artifact "$Official/flutter_windows.dll" (Get-FileHash "$engine/flutter_windows.dll").Hash
New-Item -ItemType Directory -Force -Path $hostDir | Out-Null
$port=node -p "require('./network-monitor.config.cjs').config.ports.web"
if($LASTEXITCODE -ne 0 -or $port -notmatch '^\d+$'){ throw 'Missing monitor port' }
Set-Content "$hostDir/port.txt" $port -Encoding ascii
Copy-Item "$WebView/lib/net462/Microsoft.Web.WebView2.Core.dll","$WebView/lib/net462/Microsoft.Web.WebView2.WinForms.dll","$WebView/runtimes/win-x64/native/WebView2Loader.dll","$WebView/LICENSE.txt","$WebView/NOTICE.txt" $hostDir
$cscArgs=@('/nologo','/optimize+','/target:winexe','/platform:x64','/codepage:65001',
  '/r:System.Web.Extensions.dll',"/r:$hostDir\Microsoft.Web.WebView2.Core.dll",
  "/r:$hostDir\Microsoft.Web.WebView2.WinForms.dll","/out:$hostDir\MonitorHost.exe")
if ($Smoke) { $cscArgs+='/define:SMOKE' }
if ($Preview) { $cscArgs+='/define:PREVIEW' }
Invoke-CheckedBuild "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe" ($cscArgs+"$PSScriptRoot\MonitorHost.cs")
if ($HostOnly) { return }
if ((git -C $Source rev-parse HEAD) -ne 'dc3f620159197a3bfeb99f6d70185266d314de42') {throw 'Expected FlClash v0.9.6'}
Invoke-CheckedBuild node @("$PSScriptRoot/integrate.mjs",$Source)
Copy-Item "$Official/*.dll","$Official/manifest.json","$Official/FlClash.exe","$Official/FlClashCore.exe","$Official/FlClashHelperService.exe","$Official/EnableLoopback.exe" $out
New-Item -ItemType Directory -Force -Path "$out/data" | Out-Null
Copy-Item "$Official/data/icudtl.dat" "$out/data"
if (!(Test-Path "$out/data/flutter_assets")) { Copy-Item "$Official/data/flutter_assets" "$out/data" -Recurse }
Copy-Item "$Source/LICENSE" "$out/FlClash-LICENSE"
$env:FLUTTER_SUPPRESS_ANALYTICS='true'
$env:CI='true'
$env:PUB_CACHE="$root/diagnostics/dart-cache"
$env:PATH="$(Resolve-Path "$Sdk/bin");$env:PATH"
$snapshot=(Resolve-Path "$engine/gen_snapshot.exe").Path
Push-Location $Source
try {
  $entry='lib/main.dart'
  $defines=@('APP_ENV=stable')
  if ($Smoke) {
    $defines=@('SAFE_MODE=true')
    $entry='lib/monitor_smoke.dart'
    Copy-Item "$PSScriptRoot/smoke.dart" $entry
  }
  if ($Preview) {
    $defines=@('SAFE_MODE=true')
    $entry='lib/monitor_preview.dart'
    Copy-Item "$PSScriptRoot/preview.dart" $entry
  }
  $encoded=($defines | ForEach-Object {[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_))}) -join ','
  New-Item -ItemType Directory -Force -Path build | Out-Null
  Invoke-CheckedBuild flutter.bat @('--no-version-check','assemble',"--output=build/monitor-$mode",'-dBuildMode=release','-dTargetPlatform=windows-x64',"-dTargetFile=$entry","-dDartDefines=$encoded",'kernel_snapshot_program')
  $id=(Get-Content -Raw "build/monitor-$mode/.last_build_id").Trim()
  if ($id -notmatch '^[0-9a-f]{32}$'){throw 'Missing build id'}
  $kernel=(Resolve-Path ".dart_tool/flutter_build/$id/app.dill").Path
  Invoke-CheckedBuild $snapshot @('--deterministic','--snapshot_kind=app-aot-elf',"--elf=$out/data/app.so",'--strip',$kernel)
  Get-FileHash "$out/data/app.so" | Format-List Hash,Path
} finally { Pop-Location }
