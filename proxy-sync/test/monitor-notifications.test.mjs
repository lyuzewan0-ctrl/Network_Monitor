import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canNotify, createHeartbeatHandler } from '../monitor-notifications.mjs';

const settings = { language: "zh-CN", enabled: true, monitorStatus: true, monitorIds: [1], serviceEvents: false };

test('only original Google monitor reaches notifier; node/service/future IDs remain silent', () => {
  const messages = [];
  const handler = createHeartbeatHandler({ settings, notify: m => messages.push(m), monitorName: id => id === 1 ? 'Google' : 'Other' });
  for (const monitorID of [1, 3, ...Array.from({ length: 45 }, (_, i) => i + 4), 99999]) {
    for (const status of [1, 2, 0, 0, 1, 1]) handler({ monitorID, status });
  }
  assert.deepEqual(messages.map(m => [m.monitorID, m.title]), [[1, '监控站点宕机'], [1, '监控站点恢复']]);
  assert.ok(messages.every(m => m.message.startsWith('Google')));
});

test('non-monitor service prompts are suppressed and allowlist cannot silently become all monitors', () => {
  assert.equal(canNotify(settings), false);
  assert.equal(canNotify(settings, 1), true);
  assert.equal(canNotify(settings, 3), false);
  assert.equal(canNotify({ ...settings, monitorIds: undefined }, 1), false);
  assert.equal(canNotify({ ...settings, monitorIds: [] }, 1), false);
  assert.equal(canNotify({ ...settings, monitorIds: 'all' }, 48), false);
  assert.equal(canNotify({ ...settings, enabled: false }, 1), false);
  assert.equal(canNotify({ ...settings, monitorStatus: false }, 1), false);
  for (const invalid of [true, [1], {}, '', 'unknown', -1, 0]) assert.equal(canNotify(settings, invalid), false);
});

test('Google string/numeric IDs share deduplication; pending/maintenance do not notify', () => {
  const messages = [];
  const handler = createHeartbeatHandler({ settings, notify: m => messages.push(m), monitorName: () => 'Google' });
  for (const bean of [undefined, {}, { monitorID: null, status: 1 }, { monitorID: 1, status: 1 },
    { monitorID: '1', status: 2 }, { monitorID: 1, status: 3 }, { monitorID: '1', status: 0 },
    { monitorID: 1, status: 0 }, { monitorID: '1', status: 1 }]) handler(bean);
  assert.deepEqual(messages.map(m => m.title), ['监控站点宕机', '监控站点恢复']);
});
