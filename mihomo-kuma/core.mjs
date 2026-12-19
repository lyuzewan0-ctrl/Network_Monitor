import http from 'node:http';
import { createHash } from 'node:crypto';

export const TARGET = 'https://www.google.com/generate_204';
// HTTP never sends fragments. A fixed private key avoids both health-check races
// on the public URL and an unbounded Mihomo extra-history map from per-round URLs.
export const TEST_URL = TARGET + '#uptime-kuma-mihomo-v1';
export const PERIOD = 60_000;
export const TIMEOUT = 8000;
export const OWNER = 'mihomo-kuma:v1:';
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
export const fail = code => Object.assign(new Error(code), { safeCode: code });
export const safeError = error => error?.safeCode || 'INTERNAL_ERROR';

// GET only by construction. No selector updates, reloads or system proxy writes.
export function pipeGet(pipe) {
  return (route, timeout = 4000) => new Promise((resolve, reject) => {
    const req = http.get({ socketPath: pipe, path: route, agent: false,
      headers: { Host: 'localhost', Connection: 'close' } }, res => {
      let raw = ''; let bytes = 0;
      res.on('data', part => {
        bytes += part.length;
        if (bytes > 16 * 1024 * 1024) req.destroy(fail('API_TOO_LARGE'));
        else raw += part;
      });
      res.on('error', () => reject(fail('API_IO')));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(fail(`API_HTTP_${res.statusCode}`));
        try { resolve(JSON.parse(raw)); } catch { reject(fail('API_JSON')); }
      });
    });
    const timer = setTimeout(() => req.destroy(fail('API_TIMEOUT')), timeout);
    req.on('close', () => clearTimeout(timer));
    req.on('error', e => reject(e.safeCode ? e : fail('API_UNAVAILABLE')));
  });
}

const excluded = new Set(['Direct', 'Reject', 'RejectDrop', 'Pass', 'PassRule', 'Compatible',
  'Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay']);
export function region(name) {
  if (/日本|东京|大阪|🇯🇵|\b(jp|japan|tokyo|osaka)\b/i.test(name)) return 'JP';
  if (/新加坡|狮城|🇸🇬|\b(sg|singapore)\b/i.test(name)) return 'SG';
  if (/美国|洛杉矶|圣何塞|西雅图|纽约|🇺🇸|\b(us|usa|united states|los angeles|seattle)\b/i.test(name)) return 'US';
  for (const [code,pattern] of [['HK',/香港|🇭🇰|hong.?kong/i],['TW',/台湾|🇹🇼|taiwan/i],
    ['KR',/韩国|首尔|🇰🇷|korea/i],['GB',/英国|伦敦|🇬🇧|united kingdom|\buk\b/i],
    ['DE',/德国|🇩🇪|germany/i],['FR',/法国|🇫🇷|france/i],['CA',/加拿大|🇨🇦|canada/i],
    ['AU',/澳大利亚|澳洲|🇦🇺|australia/i],['IN',/印度|🇮🇳|india/i]])if(pattern.test(name))return code;
  return 'OTHER';
}
export function inventory(response) {
  if (!response?.proxies || typeof response.proxies !== 'object' || Array.isArray(response.proxies)) throw fail('API_SHAPE');
  return Object.values(response.proxies).filter(p => p && typeof p.name === 'string' &&
    typeof p.id === 'string' && !excluded.has(p.type) && !Array.isArray(p.all) &&
    !/剩余|到期|流量|重置|套餐|traffic|expire/i.test(p.name)).map(p => ({
    name: p.name, type: p.type, id: p.id, provider: p['provider-name'] || '',
    dialer: p['dialer-proxy'] || '', region: region(p.name),
  }));
}
// Runtime IDs are random on core restarts; use them for in-flight checks only.
// The client profile UID namespaces stable monitor identities across profiles.
export const nodeKey = (profile, p) => digest([profile, p.provider, p.name, p.type, p.dialer]);
export function selectNodes(nodes, previous = []) {
  const rank = p => (/家庭|宽带|[2-9][xX]|10[xX]/.test(p.name) ? 10 : 0) + (/^lite-/i.test(p.name) ? 0 : 1);
  const pools = ['JP', 'SG', 'US'].map(r => nodes.filter(p => p.region === r).sort((a, b) =>
    (previous.includes(a.key) ? 0 : 1) - (previous.includes(b.key) ? 0 : 1) ||
    rank(a) - rank(b) || a.name.localeCompare(b.name, 'en', { numeric: true })));
  return pools.flat();
}

export async function mapLimit(items, limit, worker) {
  let next = 0;
  const results = new Array(items.length);
  const errors = [];
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { results[i] = await worker(items[i], i); } catch (error) { errors.push(error); }
    }
  }));
  // Drain every worker before a caller begins recovery or another round.
  if (errors.length) throw errors[0];
  return results;
}

export function validateEvidence(before, after, response, url, started, ended) {
  if (!before?.id || before.id !== after?.id) throw fail('NODE_CHANGED');
  const history = after.extra?.[url]?.history;
  const oldHistory = before.extra?.[url]?.history || [];
  if (!Array.isArray(history) || !history.length) throw fail('EVIDENCE_MISSING');
  const last = history.at(-1);
  const timestamp = Date.parse(last.time);
  // Require exactly our appended record, including the rolling 10-entry case.
  const expectedPrefix = oldHistory.slice(-9);
  if (JSON.stringify(history.slice(0, -1)) !== JSON.stringify(expectedPrefix) ||
      last.time === oldHistory.at(-1)?.time || !Number.isFinite(timestamp) ||
      timestamp < started - 1000 || timestamp > ended + 1000) throw fail('EVIDENCE_STALE_OR_CONCURRENT');
  if (!Number.isFinite(response?.delay) || response.delay <= 0 || response.delay > TIMEOUT) throw fail('EVIDENCE_DELAY_MISMATCH');
  if (after.extra[url].alive === false && last.delay === 0) throw Object.assign(fail('EXPECTED_STATUS_FAILED'), { evidenceTime: last.time });
  if (after.extra[url].alive !== true || last.delay !== response.delay) throw fail('EVIDENCE_DELAY_MISMATCH');
  return { up: true, ping: response.delay, code: 'HTTP_204_VERIFIED', evidenceTime: last.time };
}

export async function probe(get, node, { expected = 204, url = TEST_URL, timeout = TIMEOUT } = {}) {
  let response;
  let phase = 'before';
  let startedAt = Date.now();
  let detectedAt;
  try {
    const route = '/proxies/' + encodeURIComponent(node.name);
    const before = await get(route, 2000);
    if (before.id !== node.id) throw fail('NODE_CHANGED');
    const started = Date.now();
    startedAt = started;
    phase = 'delay';
    response = await get(route + '/delay?' + new URLSearchParams({ url, timeout: String(timeout), expected: String(expected) }), timeout + 1000);
    detectedAt = Date.now();
    phase = 'after';
    const after = await get(route, 2000);
    phase = 'evidence';
    const result = validateEvidence(before, after, response, url, started, Date.now());
    return { ...result, code: `HTTP_${expected}_VERIFIED`, phase, startedAt,
      detectedAt: Date.parse(result.evidenceTime), completedAt: Date.now() };
  } catch (e) {
    return { up: false, ping: Number.isFinite(response?.delay) ? response.delay : null, code: safeError(e),
      phase, startedAt, detectedAt: e.evidenceTime ? Date.parse(e.evidenceTime) : (detectedAt ?? Date.now()),
      completedAt: Date.now(), ...(e.evidenceTime ? { evidenceTime: e.evidenceTime } : {}) };
  }
}
