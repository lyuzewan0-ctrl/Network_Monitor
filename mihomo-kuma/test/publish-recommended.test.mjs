import test from 'node:test';
import assert from 'node:assert/strict';
import {ExportManager,recommendedSchedule} from '../export-manager.mjs';
import {fixture,now} from './export-fixture.mjs';
import {ExportProfiles} from '../export-profiles.mjs';

test('only new profiles use the new policy, concurrent edits block publication and schedule changes commit atomically',async()=>{
 const {data,evidence}=fixture();
 evidence.ordinary=data.sources.s.nodes.map((n,i)=>({key:n.key,active:true,configVersion:n.configVersion,
  rankingEligible:i===0,samples:i===0?1440:0,riskScore:i,p95:100,effectiveRegion:'US'}));
 let disk={},reject=false,time=now;
 const vault={read:async()=>structuredClone(disk),write:async value=>{
  if(reject)throw Error('unavailable');
  disk=structuredClone(value);
 }};
 const open=()=>new ExportManager('.',{target:'stash',ordinary:true,profileId:'a'.repeat(24),clock:()=>++time,
  library:()=>data,evidence:()=>evidence,vault,publish:async()=>{}}).init();
 const manager=await open();
 assert.equal(manager.current().policy.type,'fallback');
 const old=await manager.draft({settings:{policy:{type:'select'},window:'6h'}});
 const m=await open();
 assert.equal(m.current().policy.type,'select');
 assert.equal(m.current().window,'6h');
 await m.draft({settings:{window:'24h'}});
 const p=(await m.prepare()).public,token=p.token;
 assert.equal(p.counts.nodes,1);
 assert.deepEqual(p.errors,[]);
 const options={editVersion:m.editVersion(),automation:recommendedSchedule};
 await assert.rejects(m.generate(token,token,{...options,editVersion:old.editVersion}),/PREVIEW_CHANGED/);
 await assert.rejects(m.generate(token,token,{...options,automation:{enabled:true,intervalMinutes:0}}),/INVALID_SETTINGS/);
 await assert.rejects(m.generate(token,null,options),/CONFIRM_REQUIRED/);
 reject=true;
 await assert.rejects(m.generate(token,token,options),/PUBLICATION_FAILED/);
 assert.equal(m.publishedLast,null);
 assert.equal(m.automation().enabled,false);
 reject=false;
 const preview=(await m.prepare()).public;
 await m.generate(preview.token,preview.token,options);
 const restored=await open();
 assert.equal(restored.automation().intervalMinutes,60);
 assert.equal(restored.automation().enabled,true);
 assert.equal(restored.current().policy.type,'select');
 await assert.rejects(m.generate(preview.token,preview.token,options),/PREVIEW_CHANGED/);
 const index=new ExportProfiles('.',{publications:{stash:{exporter:restored,target:'stash',links:{local:'forbidden'}}}}).index();
 assert.equal(index.items[0].count,1);
 assert.doesNotMatch(JSON.stringify(index),/forbidden|fixture-private|token|password|127\.0\.0\.1/);
});
