param([switch]$WithConnectivity, [ValidateSet('en','zh-CN','auto')][string]$Language='auto')
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../..").Path
$dir=Join-Path $root 'flclash/dist/Monitor-3.1.0-preview'
if ($WithConnectivity) { $dir += '-connectivity' }
$exe=Join-Path $dir 'FlClash.exe'
if(Get-Process -Name FlClash -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }){throw 'Preview already open'}
$options=@('--smoke')
if ($Language -ne 'auto') { $options += "--$Language" }
$p=Start-Process -FilePath $exe -ArgumentList $options -WorkingDirectory $dir -WindowStyle Hidden -PassThru
if(!$p.WaitForExit(70000)){
  if($p.Path -eq $exe){$p.Kill()}
  throw 'Read-only test timed out'
}
if($p.ExitCode -ne 0){throw "Preview test failed ($($p.ExitCode))"}
'Verified native preview, local GET API, tabs and dashboard.'
