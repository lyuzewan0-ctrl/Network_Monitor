import test from 'node:test';
import assert from 'node:assert/strict';
import {detectEvents,EVENT_POLICY,eventReport} from '../exclusion-events.mjs';
import {StabilityStore} from '../stability-store.mjs';
const B=300000,base=1800000000000;
function series(source='s',{nodes=5,bad=[3,4,5,6],count=10,failNodes=nodes,kind='timeout'}={}){return Array.from({length:count},(_,bucket)=>Array.from({length:nodes},(_,n)=>[0,1,2].map(i=>({sourceId:source,node_key:source+n,detected_at:base+bucket*B+i*60000,kind:bad.includes(bucket)&&n<failNodes?kind:'success',admitted:1,provenance:'production'})))).flat(2);}
const detect=rows=>detectEvents(rows,{now:base+10*B,sources:{s:{name:'示例来源'},other:{name:'其他来源'}}});
test('collective onset and sustained recovery produce adjustable half-open boundaries',()=>{
 const events=detect(series());assert.equal(events.length,1);const e=events[0];assert.equal(e.startAt,base+3*B);assert.equal(e.endAt,base+7*B);assert.equal(e.recovered,true);assert.equal(e.observedNodes,5);assert.equal(e.peakFailedNodes,5);assert.equal(e.failedSamples,60);assert.deepEqual(e.targets,['s']);
});
test('one noisy node, one bad bucket, too few nodes and unconfirmed samples do not suggest exclusion',()=>{
 for(const rows of [series('s',{failNodes:1}),series('s',{bad:[3]}),series('s',{nodes:2}),series().map(r=>({...r,admitted:0})),series('s',{kind:'collection_error'})])assert.equal(detect(rows).length,0);
});
test('missing observations are not failed samples; reduced coverage does not impersonate a collective failure',()=>{
 const rows=series('s',{nodes:10}).filter(r=>r.detected_at<base+3*B||Number(r.node_key.slice(1))<3);assert.equal(detect(rows).length,0);
 const gap=series().filter(r=>r.detected_at<base+3*B||r.detected_at>=base+7*B);assert.equal(detect(gap).length,0);
});
test('ongoing event remains open; a sampling gap is labeled unknown rather than recovered',()=>{
 const e=detect(series('s',{bad:[3,4,5,6,7,8,9]}))[0];assert.equal(e.endAt,null);assert.equal(e.recovered,false);
 const gap=detect(series().filter(r=>r.detected_at<base+7*B))[0];assert.equal(gap.recovered,false);assert.equal(gap.endAt,base+7*B);
});
test('two sources suggest a shared event without suppressing source-specific choices',()=>{
 const events=detect([...series(),...series('other'),...series('healthy',{bad:[]})]);assert.equal(events.length,3);const global=events.find(e=>e.type==='shared_failure');assert.equal(global.scope,'global');assert.deepEqual(global.targets,[]);assert.equal(global.observedNodes,10);
});
test('chronically failed source without a prior healthy baseline is not invented as a new outage',()=>{assert.equal(detect(series('s',{bad:[0,1,2,3,4,5,6,7,8,9]})).length,0);});
test('partial bucket cannot confirm recovery and source-disabled gap is separately labeled',()=>{
 const rows=series();const e=detectEvents(rows,{now:base+8*B+1000})[0];assert.equal(e.recovered,false);
 const stopped=detectEvents(series('s',{bad:[],count:3}),{now:base+10*B,sources:{s:{name:'示例来源',enabled:false}}});assert.equal(stopped[0].type,'source_paused');assert.equal(stopped[0].failedSamples,0);
});
test('event report is read-only, cached and does not create exclusions',t=>{
 const s=new StabilityStore(':memory:');t.after(()=>s.close());s.start(base);s.meta('sources',{sources:{s:{name:'示例来源'}},nodes:{}});
 for(const [i,r]of series().entries()){const id=s.begin({key:r.node_key,id:'r',sourceId:'s',configVersion:'v'},'p','round'+i,r.detected_at);s.complete(id,{code:r.kind==='success'?'HTTP_204_VERIFIED':'API_HTTP_504',phase:r.kind==='success'?'evidence':'delay',detectedAt:r.detected_at,completedAt:r.detected_at,ping:50});s.confirm('round'+i);}
 const a=eventReport(s,{now:base+10*B}),b=eventReport(s,{now:base+10*B+1});assert.equal(a.events.length,1);assert.equal(a,b);assert.equal(s.meta('manualExclusions'),null);
});
