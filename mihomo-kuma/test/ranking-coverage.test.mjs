import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyzeNode,rankNodes,snapshot,csv,WINDOWS,RANKING_POLICY} from '../stability-analysis.mjs';
import {StabilityStore} from '../stability-store.mjs';

const now=1800000000000,minute=60000;
const node={key:'n',id:'runtime-n',name:'节点',profile:'p',region:'JP',active:1,first_seen:now-WINDOWS['1week']*2};
const make=(at,kind='success',extra={})=>({id:String(at),detected_at:at,kind,raw_code:kind.toUpperCase(),admitted:1,provenance:'production',latency:100,...extra});
const series=(span,end=now)=>Array.from({length:Math.floor(span/minute)+1},(_,i)=>make(end-span+i*minute));
const analyze=(rows,duration,time=now)=>analyzeNode(node,rows,[],{now:time,duration,producer:{state:'running',heartbeat:time}});
const subset=(rows,count)=>[...rows.slice(0,count-1),rows.at(-1)];

for(const [window,duration] of Object.entries(WINDOWS)){
  test(`${window}: span threshold is inclusive and scales with the selected window`,()=>{
    const rows=series(duration*.9),eligible=analyze(rows,duration);
    assert.equal(eligible.rankingEligible,true);
    assert.equal(eligible.coverage.observedMs,duration*.9);
    const short=analyze([{...rows[0],detected_at:rows[0].detected_at+1},...rows.slice(1)],duration);
    assert.equal(short.rankingEligible,false);
    assert.deepEqual(short.rankingReasons,['history_span']);
    for(const mode of ['weighted','failure','timeout']){
      const r=rankNodes([{...eligible,key:'full'},{...short,key:'short'}],mode);
      assert.deepEqual(r.ranked.map(n=>n.key),['full']);
      assert.deepEqual(r.insufficient.map(n=>n.key),['short']);
    }
  });

  test(`${window}: sparse records cannot qualify through first/last timestamps alone`,()=>{
    // Use a multiple of five expected samples to exercise exactly 90%.
    const span=duration-minute;
    const rows=series(span),count=rows.length*.9;
    const exact=analyze(subset(rows,count),duration);
    assert.equal(exact.coverage.ratio,.9);
    assert.equal(exact.rankingEligible,true);
    const below=analyze(subset(rows,count-1),duration);
    assert.ok(below.coverage.spanRatio>.9);
    assert.deepEqual(below.rankingReasons,['window_coverage']);
    const sparse=analyze(subset(rows,30),duration);
    assert.equal(sparse.insufficient,false);
    assert.equal(sparse.rankingEligible,false);
  });
}

test('short perfect history stays in observation while a sufficiently covered imperfect node ranks',()=>{
  const duration=WINDOWS['1week'];
  const young={...analyze(series(3*3600000),duration),key:'young'};
  const rows=series(6.5*86400000);rows[100]=make(rows[100].detected_at,'timeout');
  const mature={...analyze(rows,duration),key:'mature'};
  const r=rankNodes([young,mature]);
  assert.equal(young.riskScore,0);assert.equal(young.insufficient,false);
  assert.deepEqual(young.rankingReasons,['history_span','window_coverage']);
  assert.equal(mature.riskScore,100*(.4/mature.samples));
  assert.deepEqual(r.ranked.map(n=>n.key),['mature']);
  assert.deepEqual(r.insufficient.map(n=>n.key),['young']);
  assert.equal(rankNodes([young]).ranked.length,0);
});

test('full-window coverage falls as old samples expire during a collection outage',()=>{
  const duration=WINDOWS['24h'],retained=series(duration-minute);
  const before=analyze(retained,duration),after=analyze(retained,duration,now+duration*.11);
  assert.equal(before.rankingEligible,true);
  assert.ok(after.samples<before.samples);
  assert.equal(after.riskScore,before.riskScore);
  assert.deepEqual(after.rankingReasons,['history_span','window_coverage']);
  assert.equal(analyze(retained,duration,now+duration).samples,0);
});

test('exclusions cannot extend history or fill gaps; failures do count as observations',()=>{
  const duration=WINDOWS['24h'];
  const rows=series(duration*.9).map(r=>({...r,kind:'timeout',raw_code:'TIMEOUT'}));
  const failing=analyze(rows,duration);
  assert.equal(failing.rankingEligible,true);
  assert.equal(failing.failures,failing.samples);
  const excluded=rows.map((r,i)=>i%2 ? {...r,admitted:0,exclusion:'UNCONFIRMED'} : r);
  assert.deepEqual(analyze(excluded,duration).rankingReasons,['window_coverage']);
  const recent=series(3600000);
  const ignored=[make(now-duration),make(now+1),
    make(now-duration+1,'acceptance',{provenance:'acceptance'}),
    make(now-duration+2,'collection_error',{admitted:0}),make(now-duration+3,'success',{admitted:0})];
  const actual=analyze([...ignored,...recent],duration);
  assert.equal(actual.firstDetection,recent[0].detected_at);
  assert.equal(actual.samples,recent.length);
  assert.deepEqual(actual.rankingReasons,['history_span','window_coverage']);
  const empty=analyze([],duration);
  assert.equal(empty.coverage.collectionRatio,0);
  assert.deepEqual(empty.rankingReasons,['samples','history_span','window_coverage']);
});

test('strict filtering keeps groups disjoint and preserves observation reasons',()=>{
  const duration=WINDOWS['24h'];
  const young=analyze(series(3600000).map(r=>({...r,kind:'timeout'})),duration);
  const r=rankNodes([young],'weighted',true);
  assert.equal(r.ranked.length,0);assert.equal(r.insufficient.length,0);
  assert.equal(r.unstable.length,1);
  assert.equal(r.unstable[0].rankingEligible,false);
  assert.deepEqual(r.unstable[0].rankingReasons,['history_span','window_coverage']);
});

test('snapshots use admission boundaries and export reproducible eligibility in CSV',()=>{
  const s=new StabilityStore(':memory:');
  try{
    const duration=WINDOWS['24h'];s.start(now-duration);s.syncNodes('p',[node],now-duration);s.touch(now);
    for(const row of series(duration-minute)){
      s.begin(node,'p','round',row.detected_at-1,row.id);
      s.complete(row.id,{code:'HTTP_204_VERIFIED',phase:'evidence',detectedAt:row.detected_at,completedAt:row.detected_at,ping:100});
    }
    s.confirm('round');
    const full=snapshot(s,{window:'24h',now});assert.equal(full.ranked.length,1);
    assert.equal(full.rankingPolicy.version,RANKING_POLICY.version);
    const entry={enteredAt:now-3600000,preserveHistory:false};
    s.meta('rotation',{currentProfile:'p',profiles:{p:{active:{n:entry}}}});
    const r=snapshot(s,{window:'24h',now});
    assert.equal(r.ranked.length,0);assert.equal(r.insufficient.length,1);
    assert.equal(r.insufficient[0].samples,60);
    assert.equal(r.insufficient[0].insufficient,false);
    assert.deepEqual(r.insufficient[0].rankingReasons,['history_span','window_coverage']);
    const [headers,values]=csv(r).trim().split('\r\n').map(line=>line.split(',').map(v=>v.replace(/^"|"$/g,'')));
    const exported=Object.fromEntries(headers.map((h,i)=>[h,values[i]]));
    assert.equal(exported.group,'insufficient');
    assert.equal(exported.rankingEligible,'false');
    assert.equal(exported.rankingReasons,'history_span;window_coverage');
    assert.equal(exported.rankingPolicyVersion,RANKING_POLICY.version);
    assert.equal(Number(exported.minObservedMs),duration*.9);
    assert.equal(Number(exported.collectionRatio),1);
    assert.equal(Number(exported.riskScore),0);
    entry.preserveHistory=true;s.meta('rotation',{currentProfile:'p',profiles:{p:{active:{n:entry}}}});
    assert.equal(snapshot(s,{window:'24h',now}).ranked.length,1);
    assert.equal(snapshot(s,{window:'24h',now,region:'US'}).ranked.length,0);
    s.db.prepare('UPDATE nodes SET active=0').run();
    const paused=snapshot(s,{window:'24h',now});
    assert.equal(paused.paused.length,1);assert.equal(paused.ranked.length,0);assert.equal(paused.insufficient.length,0);
    assert.match(csv(paused),/"paused"/);
  }finally{s.close();}
});
