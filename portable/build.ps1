#requires -Version 7.2
param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$StageDesktop)
$ErrorActionPreference='Stop'
$out=[IO.Path]::GetFullPath($OutputDirectory,$PWD.Path)
if(Test-Path -LiteralPath $out){throw 'Use a new output directory'}
$root=Join-Path $out 'Network Monitor'
$app=Join-Path $root app
$version='1.0.0'
$zip=Join-Path $out "Network-Monitor-v$version-win-x64.zip"
$node=(Get-Command node.exe).Source
function Assert-Hash($file,$expected){
    if((Get-FileHash -LiteralPath $file).Hash -ne $expected){throw "Unexpected digest for $file"}
}
Assert-Hash $node '9a4eb5f1c29c6a2e93852ead46b999e284a6a5ca8bab4d4e241d587d025a52de'
[void][IO.Directory]::CreateDirectory($app)
Push-Location "$PSScriptRoot\.."
try {
    # Copy only tracked application sources. Never recurse through a live installation.
    $files=git ls-files -- 'platform' 'shared' 'mihomo-kuma'
    if($LASTEXITCODE){throw 'Cannot enumerate tracked files'}
    foreach($file in $files){
        if($file -notmatch '^((platform(/windows)?|shared|mihomo-kuma)/[\w-]+\.mjs|mihomo-kuma/stability-web/[\w.-]+\.(mjs|html|js|css))$'){continue}
        if($file -match '/(background-start|boot-preflight|migrate-boot-vaults|verify-boot-state|verify-dual-export|inspect|stability-cli|kernel-compare)\.mjs$'){continue}
        $dest=Join-Path $app $file
        [void][IO.Directory]::CreateDirectory((Split-Path $dest -Parent))
        Copy-Item -LiteralPath $file -Destination $dest
    }
    [void][IO.Directory]::CreateDirectory("$app\portable")
    Copy-Item -LiteralPath portable/launcher.mjs,portable/control.cjs -Destination "$app\portable"
    Copy-Item -LiteralPath package.json,package-lock.json,network-monitor.config.cjs,doctor.mjs -Destination $app
    Copy-Item -LiteralPath THIRD_PARTY_NOTICES.md -Destination $root
    Copy-Item -LiteralPath portable/START.txt -Destination $root
    Copy-Item -LiteralPath $node -Destination "$app\node.exe"
    $license=Join-Path $root NODE-LICENSE.txt
    Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/nodejs/node/v24.18.0/LICENSE' -OutFile $license -TimeoutSec 60
    Assert-Hash $license '148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5'
    npm.cmd ci --prefix $app --ignore-scripts --omit=dev --no-audit --no-fund --prefer-offline
    if($LASTEXITCODE){throw 'Dependency installation failed'}
    Copy-Item -LiteralPath portable/QR-LICENSE.txt -Destination $root

    Add-Type -AssemblyName System.Drawing
    $bmp=[Drawing.Bitmap]::new(64,64)
    $g=[Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode='AntiAlias'
    $g.FillEllipse([Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(15,99,184)),1,1,62,62)
    $pen=[Drawing.Pen]::new([Drawing.Color]::White,5)
    $pen.LineJoin='Round'
    $g.DrawLines($pen,[Drawing.Point[]]@('8,34','20,34','27,16','36,48','43,28','47,34','56,34'))
    $ico=[Drawing.Icon]::FromHandle($bmp.GetHicon())
    $stream=[IO.File]::Create("$out\monitor.ico")
    try{$ico.Save($stream)}finally{$stream.Dispose();$g.Dispose();$bmp.Dispose();$ico.Dispose()}
    if($StageDesktop){return}
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll "/win32icon:$out\monitor.ico" "/out:$root\Network Monitor.exe" "$PSScriptRoot\Tray.cs"
    if($LASTEXITCODE){throw 'Launcher build failed'}
    foreach($f in Get-ChildItem -LiteralPath $root -Force -Recurse){
        if(($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $f.Name -match '^(runtime|logs|\.env.*|network-monitor.local.json|publication-network.json)$|\.(sqlite.*|db|dpapi|yaml|pem|key|log|tmp)$'){throw "Unexpected file $($f.Name)"}
        if($f.Extension -eq '.exe' -and $f.FullName -notin "$app\node.exe","$root\Network Monitor.exe"){throw 'Unexpected executable'}
    }
    [IO.Compression.ZipFile]::CreateFromDirectory($root,$zip,[IO.Compression.CompressionLevel]::Optimal,$true)
    ((Get-FileHash $zip).Hash.ToLowerInvariant()+'  '+[IO.Path]::GetFileName($zip)) | Set-Content "$out\SHA256SUMS.txt" -Encoding ascii
    Get-Content "$out\SHA256SUMS.txt"
} finally { Pop-Location }
