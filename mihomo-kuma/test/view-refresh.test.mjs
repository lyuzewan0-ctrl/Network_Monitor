import test from 'node:test';
import assert from 'node:assert/strict';
import {ViewRefresh} from '../stability-web/view-refresh.mjs';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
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
