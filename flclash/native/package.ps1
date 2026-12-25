param([switch]$Preview,[switch]$WithConnectivity)
$ErrorActionPreference='Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..")
$dist=(Resolve-Path 'flclash/dist').Path
$suffix=if($WithConnectivity){'-connectivity'}else{''}
$mode=if($Preview){'preview'}else{'win-x64'}
$platform=if($Preview){'preview-x64'}else{'windows-x64'}
$client=Join-Path $dist "Monitor-3.2.0-$mode$suffix"
$archive=Join-Path $dist "FlClash-Monitor-3.2.0-$platform$suffix.zip"
if (Test-Path -LiteralPath $archive){throw 'Archive already exists. Preserve it before repackaging.'}
$feature=node -e "const b=require('node:fs').readFileSync(process.argv[1]); console.log(b.includes('connectivity?id=')?'enabled':'disabled')" "$client/data/app.so"
if ($LASTEXITCODE -ne 0 -or (($feature -eq 'enabled') -ne [bool]$WithConnectivity)) {
    throw 'Unexpected connectivity feature in AOT snapshot'
}
Copy-Item -LiteralPath "$PSScriptRoot/README.md" -Destination "$client/README.md"
$files=@('FlClash.exe','FlClashCore.exe','FlClashHelperService.exe','EnableLoopback.exe','manifest.json',
    'FlClash-LICENSE','README.md','concord_tsnet.dll','concrt140.dll','dartjni.dll','dynamic_color_plugin.dll',
    'file_selector_windows_plugin.dll','flutter_windows.dll','msvcp140.dll','msvcp140_1.dll','msvcp140_2.dll',
    'msvcp140_atomic_wait.dll','msvcp140_codecvt_ids.dll','rust_api.dll','sqlite3.dll','url_launcher_windows_plugin.dll',
    'vcruntime140.dll','vcruntime140_1.dll','data/icudtl.dat','data/app.so','Monitor/port.txt','Monitor/publication.txt')
$assets=(Resolve-Path "$env:ProgramFiles/FlClash/data/flutter_assets").Path
foreach ($item in Get-ChildItem -LiteralPath $assets -File -Recurse) {
    $relative = 'data/flutter_assets/' + [IO.Path]::GetRelativePath($assets,$item.FullName).Replace('\','/')
    if ((Get-FileHash -LiteralPath $item.FullName).Hash -ne (Get-FileHash -LiteralPath "$client/$relative").Hash) {
        throw 'Assets differ from the installed version'
    }
    $files += $relative
}
$zip=[IO.Compression.ZipFile]::Open($archive,'Create')
try {
    foreach ($name in $files) {
        $file=Get-Item -LiteralPath "$client/$name"
        if ($file.LinkType -or $file.Length -eq 0){throw "Invalid file $name"}
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file.FullName,"FlClash-Monitor/$name") | Out-Null
    }
} finally {$zip.Dispose()}
$zip=[IO.Compression.ZipFile]::OpenRead($archive)
try {
    if ($zip.Entries.Count -ne $files.Count){ throw 'Incorrect file count' }
    foreach ($item in $zip.Entries) {
        $file=Join-Path $client $item.FullName.Substring('FlClash-Monitor/'.Length)
        $stream=$item.Open()
        try {
            if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $file).Hash) {throw "Mismatch for $file"}
        } finally {$stream.Dispose()}
    }
    "$($zip.Entries.Count) files verified"
} finally {$zip.Dispose()}
$hash=(Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$archive.sha256" -Value "$hash  $(Split-Path $archive -Leaf)" -Encoding ascii
Get-Content -LiteralPath "$archive.sha256"
