import {StabilityStore} from './stability-store.mjs';
import {createReportService} from './report-runtime.mjs';
import {QualityStore,QUALITY_DB} from './quality-store.mjs';
import {QualityService} from './quality-service.mjs';
import {loadCandidates} from './quality-probe.mjs';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {readSettings} from './quality-data.mjs';
import {defaults} from './quality-model.mjs';

// Explicit, bounded acceptance only. Never expose node names, endpoints or keys.
if(process.argv.length!==3||process.argv[2]!=='--once')throw Error('USE_--once');
const source=new StabilityStore(undefined,{readOnly:true}),reports=createReportService(source);
const db=new QualityStore(':memory:'),service=new QualityService(db,reports);
try{
  let c=defaults();
  if(existsSync(QUALITY_DB)){
    const live=new DatabaseSync(QUALITY_DB,{readOnly:true});
    try{c=readSettings(live).config;}finally{live.close();}
  }
  Object.assign(c,{tasks:defaults().tasks,sampleMiB:1,dailyMiB:2,perRun:1});
  db.save(c,0);
  db.register(Object.values(source.meta('sources')?.sources??{}).map(s=>({...s,kind:'front'})),Date.now());
  c=db.settings().config;
  for(const kind of ['ordinary','chain']){
    const nodes=await loadCandidates(reports,kind);
    const online=nodes.filter(n=>n.online&&!n.excluded&&n.p95!=null&&n.configVersion).sort((a,b)=>a.p95-b.p95);
    console.log(JSON.stringify({kind,available:nodes.length,online:online.length}));
    if(!online.length){process.exitCode=1;continue;}
    const task=c.tasks[0];
    Object.assign(task,{scope:kind,targets:[online[0].id],steps:[{type:'online'},{type:'speed',min:0}]});
    await service.run(task,c);
    const last=db.latest(task.id);
    const sample=db.db.prepare('SELECT bytes,elapsed,mbps,reason FROM samples WHERE run=?').get(last.id);
    console.log(JSON.stringify({kind,status:last.status,passed:last.passed.length,sample}));
    if(last.passed.length!==1||!sample?.mbps||sample.bytes>1048576)process.exitCode=1;
  }
}finally{await service.close();await reports.close();source.close();}
