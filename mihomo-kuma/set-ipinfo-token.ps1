$ErrorActionPreference = 'Stop'
# Start-Process may inherit a PowerShell 7 PSModulePath in Windows PowerShell
# 5.1. Import the host's own module before asking for the secret.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
# DPAPI LocalMachine plus owner/SYSTEM ACL supports passwordless boot tasks.
# AppData may be redirected into a packaged app's private LocalCache, which
# an external PM2 daemon cannot see. Keep the encrypted file in the profile.
$geoDirectory = Join-Path $env:USERPROFILE '.mihomo-kuma'
New-Item -ItemType Directory -Force -Path $geoDirectory | Out-Null
$geoIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls.exe $geoDirectory /inheritance:r /grant:r "${geoIdentity}:(OI)(CI)F" 'SYSTEM:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot protect backend token directory' }
$geoToken = Read-Host 'IPinfo Lite Token (hidden)' -AsSecureString
try {
    if ($geoToken.Length -eq 0) { throw 'Token cannot be empty. Existing configuration was preserved.' }
    # Complete encryption before opening the destination so an encryption
    # failure cannot truncate an existing working token.
    Add-Type -AssemblyName System.Security
    $geoPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($geoToken)
    try {
        $geoBytes = [Text.Encoding]::UTF8.GetBytes([Runtime.InteropServices.Marshal]::PtrToStringBSTR($geoPointer))
        $geoEncrypted = [Security.Cryptography.ProtectedData]::Protect($geoBytes,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)
        $geoHeader = [Text.Encoding]::ASCII.GetBytes("NM-DPAPI-MACHINE-V1`n")
        $geoTemporary = Join-Path $geoDirectory ('ipinfo-token.' + $PID + '.tmp')
        [IO.File]::WriteAllBytes($geoTemporary, [byte[]]($geoHeader + $geoEncrypted))
        Move-Item -LiteralPath $geoTemporary -Destination (Join-Path $geoDirectory 'ipinfo-token.dpapi') -Force
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($geoPointer)
        if ($geoBytes) { [Array]::Clear($geoBytes,0,$geoBytes.Length) }
    }
} finally {
    $geoToken.Dispose()
}
Write-Output 'Backend token saved. Enable verification in the local stability Web.'
