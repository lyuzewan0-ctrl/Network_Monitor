import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,mkdirSync,unlinkSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadToken,tokenConfigured} from '../geo-transport.mjs';

test('Windows DPAPI setup uses shared profile, handles incompatible modules and retains legacy compatibility; no real token access', {skip:process.platform!=='win32'}, async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'token-setup-test-'));
  const originalLocal=process.env.LOCALAPPDATA,originalProfile=process.env.USERPROFILE,originalModules=process.env.PSModulePath;
  const incompatible=path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/Modules');
  try{
    process.env.LOCALAPPDATA=dir;
    process.env.USERPROFILE=dir;
    if(existsSync(incompatible))process.env.PSModulePath=incompatible+';'+(originalModules??'');
    assert.equal(tokenConfigured(),false);assert.equal(await loadToken(),null);
    const {stdout,stderr}=await promisify(execFile)(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',fileURLToPath(new URL('./token-setup-fixture.ps1',import.meta.url)),
        '-SetupScript',fileURLToPath(new URL('../set-ipinfo-token.ps1',import.meta.url))],{windowsHide:true,timeout:15000});
    assert.match(stdout,/Backend token saved/);assert.equal(stderr,'');
    assert.ok(!stdout.includes('isolated-test-token-123'));
    const file=path.join(dir,'.mihomo-kuma/ipinfo-token.dpapi'),encrypted=readFileSync(file);
    assert.equal(existsSync(path.join(dir,'mihomo-kuma/ipinfo-token.dpapi')),false);
    assert.ok(encrypted.subarray(0,20).toString().startsWith('NM-DPAPI-MACHINE-V1\n'));assert.ok(!encrypted.includes('isolated-test-token-123'));
    assert.equal(tokenConfigured(),true);assert.equal(await loadToken(),'isolated-test-token-123');
    writeFileSync(file,'');assert.equal(tokenConfigured(),false);assert.equal(await loadToken(),null);
    writeFileSync(file,'invalid-ciphertext');assert.equal(await loadToken(),null);
    // The new file takes precedence. Older non-packaged installations remain
    // readable, and decryption receives the exact path chosen by the backend.
    const legacy=path.join(dir,'mihomo-kuma/ipinfo-token.dpapi');
    mkdirSync(path.dirname(legacy));writeFileSync(legacy,encrypted);
    assert.equal(await loadToken(),null);
    unlinkSync(file);assert.equal(tokenConfigured(),true);assert.equal(await loadToken(),'isolated-test-token-123');
    writeFileSync(file,encrypted);process.env.LOCALAPPDATA=path.join(dir,'unavailable-appdata');
    assert.equal(tokenConfigured(),true);assert.equal(await loadToken(),'isolated-test-token-123');
  }finally{
    if(originalLocal===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=originalLocal;
    if(originalProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=originalProfile;
    if(originalModules===undefined)delete process.env.PSModulePath;else process.env.PSModulePath=originalModules;
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('token-setup-test-'));
    rmSync(dir,{recursive:true,force:true});
  }
});
