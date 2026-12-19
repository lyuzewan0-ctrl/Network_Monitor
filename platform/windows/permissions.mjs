import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
const protect=String.raw`
$ErrorActionPreference='Stop'
$dir=$env:NM_PRIVATE_EXPORT
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach($id in @($sid,$system)){
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
}
function Test-PrivateDirectory {
 $current=[IO.Directory]::GetAccessControl($dir)
 $rules=$current.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
 if(-not $current.AreAccessRulesProtected -or $rules.Count -ne 2){return $false}
 foreach($id in @($sid,$system)){
  $entry=@($rules | Where-Object {$_.IdentityReference.Value -eq $id.Value})
  if($entry.Count -ne 1 -or $entry[0].AccessControlType -ne 'Allow' -or
    $entry[0].FileSystemRights -ne 'FullControl' -or $entry[0].PropagationFlags -ne 'None' -or
    [int]$entry[0].InheritanceFlags -ne 3){return $false}
 }
 return $true
}
if(-not (Test-PrivateDirectory)){
 [IO.Directory]::SetAccessControl($dir,$acl)
 if(-not (Test-PrivateDirectory)){throw 'EXPORT_FILE_PROTECTION_FAILED'}
}
# An existing file can retain old inherited access entries even after the
# parent changes. Check both possible cached exports before reusing either.
foreach($name in @('chain.yaml','concord.yaml')){
 $file=[IO.Path]::Combine($dir,$name)
 if(-not [IO.File]::Exists($file)){continue}
 if([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint){throw 'EXPORT_FILE_PROTECTION_FAILED'}
 $only=[Security.AccessControl.FileSecurity]::new()
 $only.SetAccessRuleProtection($true,$false)
 foreach($id in @($sid,$system)){$only.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','Allow'))}
 $ok=$false
 for($attempt=0;$attempt -lt 2;$attempt++){
  $rules=[IO.File]::GetAccessControl($file).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if($rules.Count -eq 2 -and $rules.IdentityReference.Value -contains $sid.Value -and $rules.IdentityReference.Value -contains $system.Value -and
   @($rules | Where-Object {$_.AccessControlType -ne 'Allow' -or $_.FileSystemRights -ne 'FullControl'}).Count -eq 0){$ok=$true;break}
  [IO.File]::SetAccessControl($file,$only)
 }
 if(-not $ok){throw 'EXPORT_FILE_PROTECTION_FAILED'}
}
`;
export async function protectExports(dir) {
  try{await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',protect],
   {windowsHide:true,timeout:15000,env:{...process.env,NM_PRIVATE_EXPORT:path.resolve(dir)}});}
  catch{throw Error('EXPORT_FILE_PROTECTION_FAILED');}
}
