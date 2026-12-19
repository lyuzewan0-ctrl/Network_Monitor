// Memory-only capacity check; no production data or network calls.
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
if(!process.argv.includes('--run'))throw new Error('USE_EXPLICIT_RUN_FLAG');
const directory=process.argv.includes('--disk')?mkdtempSync(path.join(os.tmpdir(),'rotation-bench-')):null;
const store=new StabilityStore(directory?path.join(directory,'fixture.sqlite'):':memory:');const now=Date.now(),start=now-8*86400000;store.start(start);
const r=new Rotation(store);r.configure({period:'1week'},start);
const nodes=Array.from({length:50},(_,i)=>({key:'benchmark-'+i,name:'benchmark '+i,region:'OTHER',id:'runtime-'+i}));
r.sync({profile:'fixture',nodes},[],start);
await r.apply(()=>{},()=>start);
const insert=store.db.prepare(`INSERT INTO records(id,node_key,profile,session,round_id,started_at,detected_at,kind,raw_code,latency,admitted,recorded_at) VALUES(?,?,'fixture','fixture','fixture',?,?,'success','HTTP_204_VERIFIED',100,1,?)`);
store.transaction(()=>{for(const n of nodes.slice(0,45))for(let i=0;i<10080;i++){const at=now-(10080-i)*60000+1;insert.run(n.key+'-'+i,n.key,at,at,at);}});
store.touch(now);const s=r.state();s.lastRoundAt=now;r.save(s);
const before=performance.now(),report=r.report(now),ms=performance.now()-before;
assert.equal(report.active.length,45);assert.ok(report.active.every(n=>n.samples===10080));assert.equal(report.preview.count,5);
console.log(JSON.stringify({passed:true,records:45*10080,analysisMs:Math.round(ms),rssMiB:Math.round(process.memoryUsage().rss/1048576),heapMiB:Math.round(process.memoryUsage().heapUsed/1048576),isolated:true,storage:directory?'temporary-file':'memory'}));
store.close();
if(directory){assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('rotation-bench-'));rmSync(directory,{recursive:true});}
