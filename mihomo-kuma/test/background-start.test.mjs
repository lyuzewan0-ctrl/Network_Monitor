import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureBackground,validateSaved,isolatedCheck} from '../background-start.mjs';
import {EventEmitter} from 'node:events';
const expected={alpha:'C:/monitor/alpha.mjs',beta:'C:/monitor/beta.mjs'};
const row=(name,status='online')=>({name,pid:name==='alpha'?101:102,pm2_env:{status,autorestart:true,pm_exec_path:expected[name]}});
test('watchdog terminates a stuck PM2 client even if its reconnect socket stays alive',async()=>{
 const child=new EventEmitter();let killed=false;child.kill=()=>{killed=true;};
 const result=await isolatedCheck({timeoutMs:20,spawnChild:()=>child});
 assert.equal(killed,true);assert.equal(result.ok,false);assert.equal(result.timedOut,true);
});
test('each watchdog pass creates a new client and retries after a failed pass',async()=>{
 let calls=0;
 const spawnChild=()=>{const child=new EventEmitter();calls++;queueMicrotask(()=>child.emit('exit',calls===1?1:0));return child;};
 assert.equal((await isolatedCheck({spawnChild})).ok,false);
 assert.equal((await isolatedCheck({spawnChild})).ok,true);assert.equal(calls,2);
});
test('login launch is idempotent and does not restart existing samplers',async()=>{
 const calls=[],pm=async op=>{calls.push(op);if(op==='list')return [row('alpha'),row('beta')];throw Error('unexpected mutation');};
 const r=await ensureBackground(pm,{expected});assert.ok(r.ok);assert.deepEqual(r.processes.map(p=>p.pid),[101,102]);assert.ok(calls.every(op=>op==='list'));
});
test('login restores missing daemon processes then restarts only errored members',async()=>{
 let rows=[],calls=[];const pm=async(op,name)=>{calls.push([op,name]);if(op==='list')return rows;if(op==='resurrect')rows=[row('alpha'),row('beta','errored')];if(op==='restart')rows=rows.map(p=>p.name===name?row(name):p);};
 assert.ok((await ensureBackground(pm,{expected})).ok);assert.equal(calls.filter(([op])=>op==='resurrect').length,1);assert.deepEqual(calls.filter(([op])=>op==='restart'),[['restart','beta']]);
});
test('status inspection is read-only and startup refuses wrong or duplicate process identities',async()=>{
 const calls=[];assert.equal((await ensureBackground(async op=>{calls.push(op);return [];},{expected,checkOnly:true})).ok,false);assert.deepEqual(calls,['list']);
 await assert.rejects(()=>ensureBackground(async()=>[row('alpha'),row('alpha')],{expected}),/IDENTITY_MISMATCH/);
 await assert.rejects(()=>ensureBackground(async()=>[{...row('alpha'),pm2_env:{pm_exec_path:'C:/other/app.mjs'}}],{expected}),/IDENTITY_MISMATCH/);
 const dump=Object.entries(expected).map(([name,pm_exec_path])=>({name,pm_exec_path,autorestart:true,status:'online'}));assert.doesNotThrow(()=>validateSaved(dump,expected));assert.throws(()=>validateSaved(dump.slice(0,1),expected),/INVALID/);
});
