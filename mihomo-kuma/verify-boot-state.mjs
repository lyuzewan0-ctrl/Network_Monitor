import {WEB_URL} from '../network-monitor.config.cjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
const root=path.dirname(fileURLToPath(import.meta.url)),runtime=path.join(root,'runtime');
const read=async name=>JSON.parse((await fs.readFile(path.join(runtime,name),'utf8')).replace(/^\uFEFF/,''));
const recovery=await read('boot-recovery-verification.json'),startup=await read('background-start.json'),supervisor=await read('background-supervisor.json'),preflight=await read('boot-preflight.json');
const status=await read('status.json');
const pools={};
for(const [name,file]of [['ordinary','stability.sqlite'],['chain','chain.sqlite']]){
 const db=new DatabaseSync(path.join(runtime,file),{readOnly:true});
 try{
  pools[name]=db.prepare("SELECT count(*) samples, count(DISTINCT node_key) nodes, max(detected_at) lastSampleAt FROM records WHERE detected_at>? AND admitted=1 AND provenance='production'").get(recovery.finishedAt);
  if(name==='chain')pools[name].lastRound=JSON.parse(db.prepare('SELECT body FROM chain_rounds ORDER BY completed_at DESC LIMIT 1').get().body);
 }finally{db.close();}
}
const web={};for(const route of ['/','/chain','/chain-export','/api/subscriptions']){const r=await fetch(WEB_URL+route,{signal:AbortSignal.timeout(10000)});web[route]=r.status;await r.arrayBuffer();}
const now=Date.now();
const checks={recovery:recovery.passed,credentials:preflight.ok,supervisorFresh:supervisor.ok&&now-supervisor.at<150000,processCheckFresh:startup.ok&&now-startup.at<150000,ordinaryRoundFresh:status.collection.errors===0&&status.collection.completedAt>recovery.finishedAt,chainRoundFresh:pools.chain.lastRound.completedAt>recovery.finishedAt&&pools.chain.lastRound.collectionErrors===0,bothPoolsSampling:Object.values(pools).every(p=>p.samples>=45&&p.nodes===45),web:Object.values(web).every(code=>code===200)};
const result={at:now,passed:Object.values(checks).every(Boolean),checks,pools,ordinaryCollection:status.collection,web,processes:startup.processes,supervisor,preflight,coldBootTested:false};
await fs.writeFile(path.join(runtime,'boot-final-verification.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result));if(!result.passed)process.exitCode=1;
