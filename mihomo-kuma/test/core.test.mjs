import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inventory, nodeKey, selectNodes, validateEvidence, mapLimit, probe, TEST_URL, OWNER } from '../core.mjs';

test('selects every actual JP/SG/US node without a nine-node cap', () => {
  const proxies = Object.fromEntries(['日本01', '新加坡01', ...Array.from({ length: 10 }, (_, i) => `美国${i}`), '香港01'].map((name, i) => [name, { name, id: String(i), type: 'Vless' }]));
  proxies.JP = { name: '日本组', type: 'Selector', all: ['日本01'] };
  proxies.direct = { name: '日本直连', id: 'direct', type: 'Direct' };
  const selected = selectNodes(inventory({ proxies }));
  assert.equal(selected.length, 12);
  assert.equal(selected.filter(p => p.region === 'US').length, 10);
  assert.ok(selected.every(p => p.type === 'Vless'));
  assert.equal(selectNodes([]).length, 0);
});

test('stable profile/name identities survive runtime restarts and distinguish profiles', () => {
  const node = { name: '日本01', type: 'Vless', provider: '', dialer: '', id: 'random1' };
  assert.equal(nodeKey('a', node), nodeKey('a', { ...node, id: 'random2' }));
  assert.notEqual(nodeKey('a', node), nodeKey('b', node));
});

test('requires fresh URL-specific expected-status evidence, not positive delay/global alive', () => {
  const time = Date.now();
  const before = { id: 'a', extra: {} };
  const after = { id: 'a', alive: true, extra: { [TEST_URL]: { alive: true, history: [{ time: new Date(time).toISOString(), delay: 100 }] } } };
  assert.equal(validateEvidence(before, after, { delay: 100 }, TEST_URL, time, time).up, true);
  const wrong = structuredClone(after); wrong.extra[TEST_URL].alive = false; wrong.extra[TEST_URL].history[0].delay = 0;
  assert.throws(() => validateEvidence(before, wrong, { delay: 100 }, TEST_URL, time, time), /EXPECTED_STATUS_FAILED/);
  assert.throws(() => validateEvidence(before, wrong, {}, TEST_URL, time, time), /EVIDENCE_DELAY_MISMATCH/);
  assert.throws(() => validateEvidence(after, after, { delay: 100 }, TEST_URL, time, time), /EVIDENCE_STALE/);
  assert.throws(() => validateEvidence(before, { ...after, id: 'b' }, { delay: 100 }, TEST_URL, time, time), /NODE_CHANGED/);
  assert.throws(() => validateEvidence(before, { id: 'a' }, { delay: 100 }, TEST_URL, time, time), /EVIDENCE_MISSING/);
  const concurrent = structuredClone(after); concurrent.extra[TEST_URL].history.unshift({ time: 'x', delay: 10 });
  assert.throws(() => validateEvidence(before, concurrent, { delay: 100 }, TEST_URL, time, time), /EVIDENCE_STALE_OR_CONCURRENT/);
});

test('probe sends expected=204 and timeout=8000 and redacts transport errors', async () => {
  const result = await probe(async route => { if (route.includes('/delay?')) { assert.match(route, /expected=204/); assert.match(route, /timeout=8000/); throw new Error('secret-token'); } return { id: 'a' }; }, { name: 'x/#日本', id: 'a' });
  assert.equal(result.up, false); assert.equal(result.ping, null); assert.equal(result.code, 'INTERNAL_ERROR');
  assert.equal(result.phase, 'delay'); assert.ok(result.completedAt >= result.startedAt);
});

test('45-node expansion never exceeds three workers and returns every result', async () => {
  let active = 0; let peak = 0;
  const result = await mapLimit(Array.from({ length: 45 }, (_, i) => i), 3, async n => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 5)); active--; return n; });
  assert.equal(peak, 3); assert.equal(result.length, 45);
});

test('worker failures drain in-flight work before rejection to avoid overlapping rounds', async () => {
  let active = 0; let completed = 0;
  await assert.rejects(mapLimit([0, 1, 2, 3, 4], 3, async n => {
    if (n === 0) throw new Error('failure');
    active++; await new Promise(r => setTimeout(r, 5)); active--; completed++;
  }), /failure/);
  assert.equal(active, 0); assert.equal(completed, 4);
});
