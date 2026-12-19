import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {rm} from 'node:fs/promises';
import path from 'node:path';
// Concord run reads <home>/config.yaml. Hold it only through preflight and
// startup. Windows deletes it even if the guardian dies and stdin closes.
// Apply the private DACL before writing any configuration bytes.
const holdProfile=String.raw`
$ErrorActionPreference='Stop'
$dir=$env:NM_CONCORD_HOME
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
foreach ($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
}
[IO.Directory]::SetAccessControl($dir,$acl)
$actual=[IO.Directory]::GetAccessControl($dir)
$rules=$actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
if(-not $actual.AreAccessRulesProtected -or $rules.Count -ne 2){throw 'CONCORD_PROFILE_FAILED'}
foreach($id in @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18')){
 $entry=@($rules | Where-Object {$_.IdentityReference.Value -eq $id})
 if($entry.Count -ne 1 -or $entry[0].AccessControlType -ne 'Allow' -or $entry[0].FileSystemRights -ne 'FullControl' -or
    $entry[0].PropagationFlags -ne 'None' -or [int]$entry[0].InheritanceFlags -ne 3){throw 'CONCORD_PROFILE_FAILED'}
}
$file=[IO.FileStream]::new([IO.Path]::Combine($dir,'config.yaml'),[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]'Read, Delete',4096,[IO.FileOptions]::DeleteOnClose)
try {
  $bytes=[Convert]::FromBase64String([Console]::In.ReadLine())
  $file.Write($bytes,0,$bytes.Length)
  $file.Flush()
  [Console]::WriteLine('ready')
  [void][Console]::In.ReadLine()
} finally { $file.Dispose() }
`;

export async function holdConcordProfile(home,raw,env,timeout){
  const writer=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',holdProfile],
    {env:{...env,NM_CONCORD_HOME:home},windowsHide:true,stdio:['pipe','pipe','ignore']});
  const timer=setTimeout(()=>writer.kill(),timeout+6000);
  const done=new Promise(resolve=>{
    writer.once('error',()=>resolve(false));
    writer.once('close',code=>{clearTimeout(timer);resolve(code===0);});
  });
  writer.stdin.on('error',()=>{});
  const release=async()=>{
    writer.stdin.end();
    const ok=await done;
    await rm(path.join(home,'config.yaml'),{force:true});
    if(!ok)throw Error('CONCORD_PROFILE_FAILED');
  };
  try{
    writer.stdin.write(raw.toString('base64')+'\n');
    const ready=await Promise.race([once(writer.stdout,'data'),done]);
    if(!Array.isArray(ready)||ready[0].toString().trim()!=='ready')throw Error('CONCORD_PROFILE_FAILED');
    return release;
  }catch{
    await release().catch(()=>{});
    throw Error('CONCORD_PROFILE_FAILED');
  }
}
