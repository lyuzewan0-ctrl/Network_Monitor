import test from 'node:test';
import assert from 'node:assert/strict';
import {ExportManager} from '../export-manager.mjs';
import {digest} from '../core.mjs';
import {selectExport} from '../export-selection.mjs';
import {fixture,now} from './export-fixture.mjs';

// f4 remains outside the matrix to exercise pool-first supplementation.
function matrix(scores) {
  const {data,evidence} = fixture();
  const fronts = scores.map((_, i) => 'f' + (i + 1));
  const backs = scores[0].map((_, i) => 'b' + (i + 1));
  const targets = [], ranks = [];
  scores.forEach((row, i) => row.forEach((score, j) => {
    const frontKey = fronts[i], backKey = backs[j];
    const target = {frontKey, backKey, key: digest(['chain-link-v1','s',frontKey,'b',backKey]),
      configVersion: digest(['v1','v1'])};
    targets.push(target);
    ranks.push({...target, riskScore: score ?? 0, rankingEligible: score !== null,
      samples: score === null ? 4 : 1400, coverage: {ratio: score === null ? 0.01 : 1}});
  }));
  evidence.chain.batch = {targets, fronts, backs};
  evidence.chain.ranking.targets = ranks;
  return {data,evidence, preview: (settings = {}) => selectExport(data,evidence,settings,now)};
}

test('cut the worst front first and recompute back risk across survivors; keep fallback outside both cuts', () => {
  const {preview} = matrix([[0,2,1],[0,2,1],[100,0,0]]);
  for (const scope of ['pool','pool-first']) {
    const result = preview({scope});
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.trimmed.map(c => c.key), ['f3','b2']);
    assert.deepEqual(result.selected.map(p => p.id).sort(), ['f1::b1','f1::b3','f2::b1','f2::b3']);
    assert.deepEqual(result.limits, {fronts:2, backs:2, pairs:4});
    assert.deepEqual(result.shortfall, {fronts:0, backs:0, pairs:0});
  }
  const limited = preview({frontLimit:1,pairLimit:1});
  assert.equal(limited.counts.pairs, 1);
  assert.equal(limited.limits.fronts, 1);
});

test('after removing a bad front, keep equally stable backs; retain one-member axes and all-equal matrices', () => {
  assert.deepEqual(matrix([[0,0],[0,0],[90,0]]).preview().trimmed.map(c => c.key), ['f3']);
  assert.deepEqual(matrix([[1,1],[1,1]]).preview().limits, {fronts:2,backs:2,pairs:4});
  assert.deepEqual(matrix([[1,1],[1,1]]).preview().trimmed, []);
  assert.deepEqual(matrix([[1,3]]).preview().trimmed.map(c => c.key), ['b2']);
  assert.equal(matrix([[1]]).preview().counts.pairs, 1);
});

test('insufficient new paths take precedence over risk and do not contaminate the opposite comparison', () => {
  const {preview,evidence} = matrix([[0,null,2],[1,null,3],[null,null,null]]);
  const r = preview();
  assert.deepEqual(r.trimmed.map(c => [c.key,c.qualified]), [['f3',0],['b2',0]]);
  for (const row of evidence.chain.ranking.targets) row.rankingEligible = false;
  assert.deepEqual(preview().trimmed.map(c => c.key), ['f3','b2']);
  assert.deepEqual(matrix([[null,null],[null,null]]).preview().trimmed, []);
});

test('pins protect endpoints, frozen and manual choices survive, and user conflicts remain visible', () => {
  const {preview} = matrix([[0,2,1],[0,2,1],[100,2,1]]);
  for (const pins of [{pinPairs:['f3::b2']},{pinFronts:['f3'],pinBacks:['b2']}]) {
    const result = preview(pins);
    assert.deepEqual(result.errors, []);
    assert.ok(result.selected.some(p => p.id === 'f3::b2'));
    assert.ok(result.trimmed.every(c => !['f3','b2'].includes(c.key)));
  }
  assert.deepEqual(preview({pinFronts:['f1','f2','f3'],pinBacks:['b1','b2','b3']}).trimmed, []);
  for (const settings of [{scope:'manual',pinPairs:['f3::b2']},{mode:'fixed',fixedPairs:['f3::b2']}]) {
    assert.deepEqual(preview(settings).selected.map(p => p.id), ['f3::b2']);
    assert.deepEqual(preview(settings).trimmed, []);
  }
  assert.ok(preview({pinPairs:['f3::b2'],excludePairs:['f3::b2']}).errors.length);
});

test('keep a pinned out-of-pool endpoint’s only permitted partner and honor strict verification', () => {
  const {preview} = matrix([[0,1],[0,5]]);
  const result = preview({pinFronts:['f4'],excludePairs:['f4::b1','f4::b3']});
  assert.deepEqual(result.errors, []);
  assert.ok(result.selected.some(p => p.id === 'f4::b2'));
  assert.deepEqual(result.trimmed.map(c => c.key), ['f2']);
  const verified = preview({verifiedOnly:true});
  assert.deepEqual(verified.selected.map(p => p.id), ['f1::b1']);
  assert.deepEqual(verified.trimmed, []);
});

test('generate the reviewed trimmed matrix after a score change; freeze the newly previewed matrix', async () => {
  const {data,evidence} = matrix([[0,2,1],[0,2,1],[100,0,0]]);
  const manager = await new ExportManager('', {
    vault:{read:async () => ({}), write:async () => {}}, library:() => data,
    evidence:() => evidence, clock:() => now, validate:async () => {}, publish:async () => {}
  }).init();
  await manager.draft({settings:{guided:false,routingMode:'fixed-paths'}});
  const preview = (await manager.prepare()).public;
  assert.equal(preview.errors.length, 0);
  assert.equal(preview.counts.pairs, 4);
  for (const row of evidence.chain.ranking.targets) row.riskScore = 0;
  await manager.generate(preview.token);
  assert.deepEqual(manager.state.last.selected.map(p => p.id), preview.selected.map(p => p.id));
  await manager.draft({action:'freeze'});
  assert.equal(manager.current().fixedPairs.length, 9);
  for (const row of evidence.chain.ranking.targets) row.riskScore = row.frontKey === 'f1' ? 10 : 1;
  assert.equal((await manager.prepare()).public.counts.pairs, 9);
});
