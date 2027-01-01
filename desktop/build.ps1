#requires -Version 7.2
param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$WebView,
    [Parameter(Mandatory)][string]$Bootstrapper,
    [Parameter(Mandatory)][string]$Nsis
)
$ErrorActionPreference='Stop'
$stage=[IO.Path]::GetFullPath($OutputDirectory,$PWD.Path)
$sdk=(Resolve-Path $WebView).Path
$bootstrap=(Resolve-Path $Bootstrapper).Path
$compiler=(Resolve-Path $Nsis).Path
$signature=Get-AuthenticodeSignature $bootstrap
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*'){throw 'Untrusted WebView2 installer'}
$root=Join-Path $stage 'Network Monitor'
$app=Join-Path $root app
Push-Location "$PSScriptRoot\.."
try {
    & .\portable\build.ps1 -OutputDirectory $stage -StageDesktop
    Remove-Item -LiteralPath "$root\START.txt"
    Copy-Item -LiteralPath desktop/snapshots.mjs -Destination "$app\portable"
    [void][IO.Directory]::CreateDirectory("$app\proxy-sync")
    foreach($name in 'proxy-sync.mjs','monitor.mjs','monitor-store.mjs','monitor-notifications.mjs','system-proxy.mjs','http-check.mjs','package.json','package-lock.json'){
        Copy-Item -LiteralPath "proxy-sync\$name" -Destination "$app\proxy-sync"
    }
    foreach($prefix in "$app\proxy-sync","$PSScriptRoot"){
        npm.cmd ci --prefix $prefix --ignore-scripts --no-audit --no-fund --prefer-offline
        if($LASTEXITCODE){throw 'Dependency install failed'}
    }
    foreach($module in 'socks','smart-buffer'){
        $style="$app\proxy-sync\node_modules\$module\.prettierrc.yaml"
        if(Test-Path -LiteralPath $style){Remove-Item -LiteralPath $style}
    }
    Copy-Item -LiteralPath desktop/welcome.html,desktop/welcome.js,desktop/node_modules/darkreader/darkreader.js -Destination $root
    Copy-Item -LiteralPath desktop/node_modules/darkreader/LICENSE -Destination "$root\DarkReader-LICENSE.txt"
    $files=@{
        'lib\net462\Microsoft.Web.WebView2.Core.dll'='2B999D1775004E98B32F281F4518F3952DF650970748527EF5B54FA9979D6C9C'
        'lib\net462\Microsoft.Web.WebView2.WinForms.dll'='BBC50575B6A191FD433DF854227921937F256E91A81B47C697D95EA8ED027FF6'
        'runtimes\win-x64\native\WebView2Loader.dll'='8427B1FC58EC707813E5C0A51EB5D69397BB333250A7B891BE4D3B123F1E0F1C'
    }
    foreach($f in $files.Keys){
        if((Get-FileHash -LiteralPath "$sdk\$f").Hash -ne $files[$f]){throw 'WebView2 SDK mismatch'}
        Copy-Item -LiteralPath "$sdk\$f" -Destination $root
    }
    Copy-Item -LiteralPath "$sdk\LICENSE.txt","$sdk\NOTICE.txt" -Destination $root
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.Web.Extensions.dll /r:System.Management.dll "/r:$root\Microsoft.Web.WebView2.Core.dll" "/r:$root\Microsoft.Web.WebView2.WinForms.dll" "/win32icon:$stage\monitor.ico" "/out:$root\Network Monitor.exe" "$PSScriptRoot\Desktop.cs" "$PSScriptRoot\Services.cs"
    if($LASTEXITCODE){throw 'Desktop compilation failed'}
    $entries=Get-ChildItem -LiteralPath $root -Force -Recurse
    $cleanup=foreach($f in $entries){
        if(($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $f.Name -match '^(runtime|logs|\.env.*|network-monitor.local.json|publication-network.json|monitor.config.json)$|\.(sqlite.*|db|dpapi|yaml|pem|key|log|tmp)$'){throw "Unexpected file $($f.Name)"}
        if($f.Extension -eq '.exe' -and $f.FullName -notin "$app\node.exe","$root\Network Monitor.exe"){throw 'Unexpected executable'}
        if(!$f.PSIsContainer){'Delete "$INSTDIR\'+[IO.Path]::GetRelativePath($root,$f.FullName)+'"'}
    }
    $cleanup+=foreach($f in $entries | Where-Object PSIsContainer | Sort-Object FullName -Descending){
        'RMDir "$INSTDIR\'+[IO.Path]::GetRelativePath($root,$f.FullName)+'"'
    }
    $cleanup | Set-Content "$stage\cleanup.nsh" -Encoding utf8BOM
    $name='Network-Monitor-v1.0.1-win-x64-Setup.exe'
    & $compiler /INPUTCHARSET UTF8 /V2 "/DSTAGE=$stage" "/DSETUP=$name" "/DBOOT=$bootstrap" "$PSScriptRoot\installer.nsi"
    if($LASTEXITCODE){throw 'Installer compilation failed'}
    ((Get-FileHash -LiteralPath "$stage\$name").Hash.ToLowerInvariant()+'  '+$name) | Set-Content "$stage\SHA256SUMS.txt" -Encoding ascii
    Get-Content "$stage\SHA256SUMS.txt"
} finally {Pop-Location}
