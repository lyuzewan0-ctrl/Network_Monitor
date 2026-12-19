import test from 'node:test';
import assert from 'node:assert/strict';
import {ViewRefresh,loadOrdinary,WindowPreview} from '../stability-web/view-refresh.mjs';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
test('window changes reuse only a recent rotation with matching active keys and versions',async()=>{
 const n={key:'one',configVersion:'v1'},analysis={ranked:[],insufficient:[n],unstable:[]},calls=[];
 const read=async url=>{calls.push(url);return url.startsWith('/api/analysis')?analysis:'fresh';};
 const plan={now:1000,active:[n]};
 assert.equal((await loadOrdinary(read,'1week',plan,1500)).rotation,plan);
 assert.deepEqual(calls,['/api/analysis?window=1week&view=table']);
 for(const other of [undefined,{...plan,now:0},{...plan,active:[]},{...plan,active:[{...n,key:'two'}]},{...plan,active:[{...n,configVersion:'v2'}]}]){
  assert.equal((await loadOrdinary(read,'6h',other,10000)).rotation,'fresh');
  assert.equal(calls.at(-1),'/api/rotation?view=table');
 }
});
test('window previews hand off matching work, discard superseded reads and stop on pause',async()=>{
 const requests=[],saved=[];
 const preview=new WindowPreview((key,signal)=>{const r=deferred();requests.push({...r,key,signal});return r.promise;});
 const first=preview.start('ordinary/6h',v=>saved.push(v)),controller=new AbortController();
 const taken=preview.take('ordinary/6h',controller.signal);
 requests[0].resolve(1);assert.equal(await taken,1);await first;
 const second=preview.start('ordinary/1week',v=>saved.push(v));
 assert.equal(preview.take('chain/1week',controller.signal),undefined);assert.ok(requests[1].signal.aborted);
 requests[1].resolve(2);await second;
 const third=preview.start('chain/1week',v=>saved.push(v));preview.stop();requests[2].resolve(3);await third;
 const last=preview.start('chain/6h',v=>saved.push(v));requests[3].resolve(4);await last;
 assert.deepEqual(saved,[4]);
});
function timers(){const pending=new Map();let id=0;return {pending,setTimeout(fn){pending.set(++id,fn);return id;},clearTimeout(key){pending.delete(key);}};}
test('a slow old page cannot replace a newer view even if transport ignores abort',async()=>{
  const old=deferred(),next=deferred(),applied=[],signals=[],clock=timers();let call=0;
  const loop=new ViewRefresh({load:signal=>{signals.push(signal);return (++call===1?old:next).promise;},apply:v=>applied.push(v),timers:clock});
  const first=loop.refresh(),second=loop.refresh();assert.equal(signals[0].aborted,true);
  next.resolve('subscriptions');await second;old.resolve('ordinary');await first;
  assert.deepEqual(applied,['subscriptions']);assert.equal(clock.pending.size,1);loop.cancel();
});
test('polling waits for completion, does not queue while slow, and pauses when hidden',async()=>{
  const request=deferred(),clock=timers();let enabled=true;
  const loop=new ViewRefresh({load:()=>request.promise,apply:()=>{},enabled:()=>enabled,timers:clock});
  const running=loop.refresh();assert.equal(clock.pending.size,0);
  enabled=false;loop.pause();request.resolve('done');await running;assert.equal(clock.pending.size,0);
  enabled=true;await loop.refresh();assert.equal(clock.pending.size,1);loop.pause();assert.equal(clock.pending.size,0);
});
test('current errors are surfaced and retry is scheduled, cancelled failures are ignored',async()=>{
  const errors=[],clock=timers(),pending=deferred();
  const loop=new ViewRefresh({load:()=>pending.promise,apply:()=>{},onError:e=>errors.push(e.message),timers:clock});
  const running=loop.refresh();pending.reject(Error('offline'));await running;
  assert.deepEqual(errors,['offline']);assert.equal(clock.pending.size,1);loop.cancel();
});
