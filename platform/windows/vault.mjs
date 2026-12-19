import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {statSync} from 'node:fs';
import {readFile,writeFile,mkdir,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
// Versioned DPAPI LocalMachine permits passwordless boot tasks. The ciphertext
// and temporary files must be accessible only to the owner and SYSTEM.
// Plain configuration is passed only on stdin/IPC; never argv or logs.
const machineHeader=Buffer.from('NM-DPAPI-MACHINE-V1\n');
function crypt(bytes,decrypt=false,scope='CurrentUser'){return new Promise((resolve,reject)=>{
 const command="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $o=[Security.Cryptography.ProtectedData]::"+(decrypt?'Unprotect':'Protect')+"($b,$null,[Security.Cryptography.DataProtectionScope]::"+scope+"); [Console]::Write([Convert]::ToBase64String($o))";
 const p=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 let out='';const timer=setTimeout(()=>p.kill(),15000);p.stdout.on('data',b=>out+=b);p.on('error',()=>reject(new Error('VAULT_UNAVAILABLE')));
 p.stdin.on('error',()=>reject(Error('VAULT_UNAVAILABLE')));
 p.on('close',code=>{clearTimeout(timer);code===0?resolve(Buffer.from(out,'base64')):reject(new Error('VAULT_UNAVAILABLE'));});p.stdin.end(Buffer.from(bytes).toString('base64'));
});}
export async function decryptVault(bytes){const machine=bytes.subarray(0,machineHeader.length).equals(machineHeader);return crypt(machine?bytes.subarray(machineHeader.length):bytes,true,machine?'LocalMachine':'CurrentUser');}
export async function writeVault(file,bytes){
 const ciphertext=Buffer.concat([machineHeader,await crypt(bytes,false,'LocalMachine')]);
 await mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+process.pid+'.tmp';
 try{
  // Empty file first; apply a fresh protected DACL before writing ciphertext.
  await writeFile(temp,'',{flag:'wx'});
  await new Promise((resolve,reject)=>{
   const command=String.raw`
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=[Security.AccessControl.FileSecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach($id in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','Allow'))
}
[IO.File]::SetAccessControl($env:MONITOR_VAULT_FILE,$acl)
$actual=[IO.File]::GetAccessControl($env:MONITOR_VAULT_FILE)
$rules=$actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
if(-not $actual.AreAccessRulesProtected -or $rules.Count -ne 2){throw 'VAULT_ACL_FAILED'}
foreach($id in @($sid.Value,'S-1-5-18')){
 $entry=@($rules | Where-Object {$_.IdentityReference.Value -eq $id})
 if($entry.Count -ne 1 -or $entry[0].AccessControlType -ne 'Allow' -or $entry[0].FileSystemRights -ne 'FullControl'){throw 'VAULT_ACL_FAILED'}
}
`;
   const p=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,stdio:'ignore',env:{...process.env,MONITOR_VAULT_FILE:temp}});
   const timer=setTimeout(()=>p.kill(),15000);p.once('error',()=>{clearTimeout(timer);reject(Error('VAULT_ACL_FAILED'));});p.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error('VAULT_ACL_FAILED'));});
  });
  await writeFile(temp,ciphertext);await rename(temp,file);
 }finally{await unlink(temp).catch(()=>{});}
}
const tokenFile=()=>{
  // AppData can be virtualized for packaged desktop apps, hiding the setup
  // file from a separately started PM2 daemon. USERPROFILE is shared by both.
  const candidates=[process.env.USERPROFILE&&path.join(process.env.USERPROFILE,'.mihomo-kuma','ipinfo-token.dpapi'),
    process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'mihomo-kuma','ipinfo-token.dpapi')];
  for(const file of candidates.filter(Boolean)){
    try{const stat=statSync(file);if(stat.isFile()&&stat.size>0)return file;}catch{}
  }
  return null;
};
export const tokenConfigured=()=>Boolean(tokenFile());
export async function loadToken(){
  const file=tokenFile();if(!file)return null;
  try{
    const bytes=await readFile(file);
    if(bytes.subarray(0,20).toString().startsWith('NM-DPAPI-MACHINE-V1\n')){
      const token=(await decryptVault(bytes)).toString();
      return /^[A-Za-z0-9_.-]{6,200}$/.test(token)?token:null;
    }
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; Import-Module (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop; $geoSecret=(Get-Content -LiteralPath $env:MIHOMO_IPINFO_TOKEN_FILE -Raw).Trim() | ConvertTo-SecureString; $geoPtr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($geoSecret); try { [Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($geoPtr)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($geoPtr); $geoSecret.Dispose() }"],
      {windowsHide:true,timeout:10000,maxBuffer:4096,env:{...process.env,MIHOMO_IPINFO_TOKEN_FILE:file}});
    return /^[A-Za-z0-9_.-]{6,200}$/.test(stdout)?stdout:null;
  }catch{return null;}
}
