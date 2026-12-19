import {WEB_URL} from '../../network-monitor.config.cjs';
// Read-only live validation, except re-saving the exact existing draft in --verify.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {ReportService} from '../report-service.mjs';
const root=fileURLToPath(new URL('..',import.meta.url)),base=WEB_URL+'/api/subscriptions/';
const hash=v=>createHash('sha256').update(v).digest('hex');
async function api(route,input){const start=Date.now(),r=await fetch(base+route,input===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Rotation-Control':'1'},body:JSON.stringify(input)});const p=await r.json();if(!r.ok)throw Error(route+': '+p.error);return {ms:Date.now()-start,p};}
async function identity(){
 const {p:s}=await api('export-state'),boot=JSON.parse(await fs.readFile(path.join(root,'runtime/background-start.json'),'utf8'));
 const binding=JSON.parse(await fs.readFile(path.join(root,'../clash-chain.binding.json'),'utf8'));
 const daily={};for(const name of ['profiles.yaml','clash-verge.yaml'])daily[name]=hash(await fs.readFile(path.join(binding.app_data_directory,name)));
 return {settings:hash(JSON.stringify(s.settings)),lastAt:s.lastAt,generated:hash(await fs.readFile(path.join(root,'runtime/generated/selected/chain.yaml'))),daily,collectors:boot.processes.filter(p=>['mihomo-kuma','mihomo-chain'].includes(p.name)).map(({name,pid})=>({name,pid}))};
}
if(process.argv.includes('--benchmark')){
 const service=new ReportService({files:{root},ttl:0,workerURL:new URL('../export-evidence-worker.mjs',import.meta.url)});
 try{for(const window of ['24h','1week']){const start=Date.now(),p=await service.get('export',{window});console.log(JSON.stringify({window,ms:Date.now()-start,ordinary:p.ordinary.length,chain:p.chain.ranking?.targets.length}));}}finally{await service.close();}
}else if(process.argv.includes('--baseline')){
 await fs.writeFile(path.join(root,'runtime/export-preview-baseline.json'),JSON.stringify(await identity(),null,2));console.log('BASELINE_SAVED');
}else if(process.argv.includes('--verify')){
 const before=JSON.parse(await fs.readFile(path.join(root,'runtime/export-preview-baseline.json'),'utf8'));
 const {p:state}=await api('export-state');await api('export-draft',{settings:state.settings});
 const previews=[api('export-preview',{}),api('export-preview',{})];
 await new Promise(r=>setTimeout(r,1000));
 const status=await api('export-state');
 const results=await Promise.all(previews),after=await identity();
 const checks={stateResponsive:status.ms<2000,previewsSucceeded:results.every(r=>!r.p.errors.length),settingsUnchanged:before.settings===after.settings,lastPublicationUnchanged:before.lastAt===after.lastAt&&before.generated===after.generated,dailyUnchanged:JSON.stringify(before.daily)===JSON.stringify(after.daily),collectorsUnchanged:JSON.stringify(before.collectors)===JSON.stringify(after.collectors)};
 const report={at:new Date().toISOString(),checks,statusMs:status.ms,previews:results.map(r=>({ms:r.ms,counts:r.p.counts,errors:r.p.errors}))};
 await fs.writeFile(path.join(root,'runtime/export-preview-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 if(Object.values(checks).some(v=>!v))process.exitCode=1;
}else throw Error('MODE_REQUIRED');
