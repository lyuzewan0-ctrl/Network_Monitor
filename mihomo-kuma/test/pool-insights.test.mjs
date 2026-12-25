import test from 'node:test';
import assert from 'node:assert/strict';
import {compareRows,insight,matches,scoreIndex,speedIndex} from '../stability-web/pool-insights.mjs';
import {emptyFilter} from '../stability-web/node-filter.mjs';
import {QualityStore} from '../quality-store.mjs';
import {poolDownloads,poolHistory,managePool} from '../pool-management.mjs';
import {StabilityStore} from '../stability-store.mjs';
import {ChainStore} from '../chain-store.mjs';
import {Rotation} from '../rotation.mjs';
import {ChainCampaign} from '../chain-campaign.mjs';
import {createReportService} from '../report-runtime.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const front={key:'entry',name:'Entry',configVersion:'one'};
const empty=emptyFilter(),excellent={...empty,conditions:[{key:'failureRate',max:1}]};
const speed={id:'ordinary:entry',configVersion:'one',count:3,tests:3,avg:35,effectiveAvg:25,downloadScore:55};
const active={...front,samples:360,rankingEligible:true,failureRate:.01,p95:220,coverage:{ratio:.98},currentState:'success'};
const row=(extra={},download=speed,opts={})=>insight({scope:'ordinary',key:front.key,id:front.key,front,current:true,
  live:scoreIndex({analysis:{ranked:[{...active,...extra}],unstable:[],insufficient:[],now:123}}),
  speeds:speedIndex({nodes:[download]}),...opts});

test('pool shortcuts use shared percentages, excellence criteria, valid tests and confirmed states',()=>{
  const a=row();
  assert.equal(a.values.availability,99);
  assert.equal(a.values.coverage,98);
  assert.ok(matches(a,'excellent',empty,excellent));
  assert.ok(matches(a,'high',empty,excellent));
  assert.ok(matches(a,'slow',empty,excellent));
  assert.ok(!matches(row({}, {...speed,tests:1}),'slow',empty,excellent));
  assert.ok(matches(row({failureRate:.11}),'poor',empty,excellent));
  assert.ok(!matches(row({failureRate:.11,rankingEligible:false}),'poor',empty,excellent));
  assert.ok(!matches(row({rankingEligible:false}),'excellent',empty,excellent));
  assert.ok(!matches(a,'excellent',empty,{...empty,conditions:[{key:'avg',min:50}]}));
  assert.ok(matches(a,'',{...empty,conditions:[{key:'failureRate',max:1},{key:'avg',min:35}]}));
  for(const currentState of ['missing','service_stop','collection_error','paused',null]){
    const x=row({currentState});
    assert.ok(!matches(x,'offline',empty,excellent));
    assert.equal(x.values.currentFailureStreak,null);
    assert.ok(!matches(x,'',{...empty,conditions:[{key:'online',values:['down']}]}));
  }
  assert.ok(matches(row({currentState:'timeout'}),'offline',empty,excellent));
});

test('missing and historical values never acquire live status or sort ahead of measurements',()=>{
  const prior=row({},{...speed,archived:true},{current:false,past:new Map([['entry',{...active,currentState:undefined,rankingEligible:undefined}]])});
  assert.equal(prior.status,'history');
  assert.equal(prior.values.avg,35);
  assert.ok(!matches(prior,'excellent',empty,excellent));
  const missing=row({configVersion:'two'},{...speed,configVersion:'two'});
  assert.equal(missing.status,'none');
  assert.equal(missing.values.availability,null);
  for(const dir of [-1,1])assert.ok(compareRows(missing,prior,'avg',dir)>0);
  assert.ok(matches(row({samples:0,failureRate:null,rankingEligible:false},{}),'limited',empty,excellent));
  assert.equal(row({failureRate:1},{...speed,avg:0}).values.availability,0);
});
test('same entry on different exits never shares connectivity or download results',()=>{
  const path={...active,key:'link',frontKey:'entry',backKey:'A',configVersion:'pair'};
  const live=scoreIndex({chain:{ranking:{targets:[path]},batch:{id:1},exits:[],now:123}});
  const speeds=speedIndex({nodes:[speed,{...speed,id:'chain:link',configVersion:'pair',avg:12}]});
  const lookup=(key,back)=>insight({scope:'chain',front,id:'entry::'+back,key,current:!!key,live,speeds});
  assert.equal(lookup('link','A').values.avg,12);
  assert.equal(lookup(null,'B').status,'none');
  assert.equal(lookup(null,'B').values.p95,undefined);
});

test('worker only returns confirmed inactive history for the requested group, version and time window',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'monitor-insights-'));
  const stabilityFile=join(dir,'store.sqlite'),chainFile=join(dir,'chain.sqlite');
  const store=new StabilityStore(stabilityFile),chain=new ChainStore(chainFile);
  const reports=createReportService(store,{stabilityFile,chainFile});
  t.after(async()=>{await reports.close();store.close();chain.close();rmSync(dir,{recursive:true,force:true});});
  const nodes=(prefix,n)=>Array.from({length:n},(_,i)=>({key:prefix+i,sourceId:prefix,id:prefix+i,
    name:prefix+i,configVersion:'v1',config:{password:'SENSITIVE'},entryAddress:'HIDDEN'}));
  const fronts=nodes('f',9),backs=nodes('b',2);
  store.start();chain.start();
  const rotation=new Rotation(store);rotation.configure({capacity:5});
  rotation.sync({profile:'local',multiSource:true,nodes:fronts});await rotation.apply();
  store.meta('sources',{version:2,nodes:Object.fromEntries(fronts.map(n=>[n.key,n]))});
  const engine=new ChainCampaign(chain),meta={unified:true,fronts,backs,selected:[]};
  engine.init(meta);engine.updateMetadata(meta);
  const now=Date.now();
  function record(db,node,age,purpose='sample'){
    const at=now-age*3600000,id=db.begin({...node,id:node.key},'demo','round',at);
    db.complete(id,{code:'HTTP_204_VERIFIED',phase:'evidence',detectedAt:at,ping:123});
    if(db===chain)db.db.prepare('INSERT INTO chain_observations VALUES(?,?,?)').run(id,'old',purpose);
  }
  record(store,fronts[0],1);record(store,fronts[7],8);record(store,{...fronts[7],configVersion:'old'},1);
  store.confirm('round');record(store,fronts[6],1);
  const before=managePool(rotation,false);
  assert.equal(poolHistory(rotation,{scope:'ordinary',window:'6h'}).rows.length,0);
  const report=await reports.get('pool-history',{scope:'ordinary',window:'24h'});
  assert.deepEqual(report.rows.map(n=>[n.id,n.p95,n.samples]),[['f7',123,1]]);
  assert.equal(report.basis,before.basis);
  assert.equal(managePool(rotation,false).basis,before.basis);
  const path=engine.pair(meta,'f8','b0');
  record(chain,path,2);record(chain,path,1,'recheck');record(chain,{...path,configVersion:'old'},1);
  chain.confirm('round');
  const get=back=>reports.get('pool-history',{scope:'chain',window:'6h',back});
  const one=await get('b0');
  assert.deepEqual(one.rows.map(n=>[n.id,n.p95,n.samples]),[['f8::b0',123,1]]);
  assert.equal((await get('b1')).rows.length,0);
  await assert.rejects(get('unknown'),/POOL_INVALID/);
  const quality={store:new QualityStore(':memory:'),rules:()=>null};
  t.after(()=>quality.store.close());
  const draft={basis:managePool(engine,true).basis,action:'add',ids:['f8::b0']};
  const {token,at}=managePool(engine,true,draft);
  managePool(engine,true,{...draft,token,at});
  const downloads=poolDownloads(rotation,quality,7,chainFile);
  assert.equal(downloads.nodes.filter(n=>n.kind==='ordinary').length,5);
  assert.ok(downloads.nodes.some(n=>n.id==='chain:'+path.key&&n.configVersion===path.configVersion));
  assert.ok(downloads.nodes.every(n=>!('score' in n)&&!('riskScore' in n)&&!('name' in n)));
  assert.throws(()=>poolDownloads(rotation,quality,0,chainFile),/POOL_INVALID/);
  assert.doesNotMatch(JSON.stringify([report,one,downloads]),/SENSITIVE|HIDDEN|password|entryAddress/);
});
