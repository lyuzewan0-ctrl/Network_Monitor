import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {SourceVault} from '../source-vault.mjs';
const ps=command=>promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:15000});
test('machine vault roundtrips and rewrites with only owner/SYSTEM access, while retaining legacy reads',{skip:process.platform!=='win32'},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'boot-vault-test-'));
 try{
  const vault=new SourceVault(dir),value={credential:'synthetic-isolated-test-value',revision:1};
  await vault.write(value);assert.deepEqual(await vault.read(),value);
  const encrypted=await fs.readFile(vault.file);
  assert.ok(encrypted.subarray(0,20).toString().startsWith('NM-DPAPI-MACHINE-V1\n'));
  assert.equal(encrypted.includes(Buffer.from(value.credential)),false);
  await vault.write({...value,revision:2});assert.equal((await vault.read()).revision,2);
  const escaped=vault.file.replaceAll("'","''");
  const {stdout:acl}=await ps(`$ErrorActionPreference='Stop'; $a=[IO.File]::GetAccessControl('${escaped}'); $s=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; [pscustomobject]@{protected=$a.AreAccessRulesProtected;unexpected=@($a.Access | Where-Object {$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($s,'S-1-5-18')}).Count} | ConvertTo-Json -Compress`);
  assert.deepEqual(JSON.parse(acl),{protected:true,unexpected:0});
  const {stdout:legacy}=await ps(`Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes('{"legacy":true}'); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`);
  await fs.writeFile(vault.file,Buffer.from(legacy.trim(),'base64'));assert.deepEqual(await vault.read(),{legacy:true});
 }finally{
  assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('boot-vault-test-'));
  await fs.rm(dir,{recursive:true,force:true});
 }
});
