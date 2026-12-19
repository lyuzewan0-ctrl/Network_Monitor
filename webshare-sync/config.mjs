import { isIP } from 'node:net';
import { isDeepStrictEqual as equal } from 'node:util';
import YAML from 'yaml';

export const FRONT = '前置节点';
export const FINAL = '链式代理节点（最终）';
import {SyncError,check,parse} from '../shared/subscriptions.mjs';
export {SyncError,check,parse,subscriptionUrl,parseSubscription} from '../shared/subscriptions.mjs';

// Splice only the requested top-level fields. Rules, DNS, comments and all
// other original fields retain their exact bytes (including BOM/CRLF).
export function replaceFields(raw, fields) {
  const text = raw.toString();
  const doc = YAML.parseDocument(text, { prettyErrors: false });
  parse(raw);
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const edits = Object.entries(fields).map(([key, value]) => {
    const pair = doc.contents.items.find(p => p.key.value === key);
    check(pair?.value?.range, 'TEMPLATE_STRUCTURE');
    const replacement = YAML.stringify({ [key]: value }, { lineWidth: 0 }).replace(/\n/g, newline);
    return [pair.key.range[0], pair.value.range[2], replacement];
  });
  let result = text;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) {
    result = result.slice(0, start) + replacement + result.slice(end);
  }
  check(equal(parse(result), { ...parse(raw), ...fields }), 'SERIALIZE_MISMATCH');
  return Buffer.from(result);
}

export const managed = doc => (doc.proxies || []).filter(p => p['dialer-proxy'] === FRONT);
const nameParts = name => /^(.*-静态)([2-9]\d*|1\d+)?$/.exec(name);

export function seedState(old, saved) {
  const state = saved ? structuredClone(saved) : { version: 1, nodes: [], locations: {} };
  check(state.version === 1 && Array.isArray(state.nodes) && state.locations &&
    typeof state.locations === 'object', 'STATE_INVALID');
  const ips = new Set(), names = new Set();
  for (const node of state.nodes) {
    check(isIP(node.ip) === 4 && nameParts(node.name) && !ips.has(node.ip) && !names.has(node.name), 'STATE_INVALID');
    ips.add(node.ip); names.add(node.name);
  }
  const seen = new Set();
  for (const p of managed(old)) {
    check(isIP(p.server) === 4 && !seen.has(p.server) && nameParts(p.name), 'EXISTING_NODE_INVALID');
    seen.add(p.server);
    const entry = state.nodes.find(n => n.ip === p.server);
    if (entry) check(entry.name === p.name, 'STATE_NAME_CONFLICT');
    else {
      check(!names.has(p.name), 'STATE_NAME_CONFLICT');
      state.nodes.push({ ip: p.server, name: p.name }); names.add(p.name);
    }
    state.locations[p.server] ??= { base: nameParts(p.name)[1], source: 'existing-name' };
  }
  return state;
}

export function locationBase(info) {
  check(info.success === true && /^[A-Z]{2}$/.test(info.country_code) &&
    typeof info.country === 'string' && info.country && typeof info.city === 'string' && info.city,
  'GEO_INVALID');
  const cities = { '三藩市': '旧金山', '圣弗朗西斯科': '旧金山', '华盛顿哥伦比亚特区': '华盛顿',
    '华盛顿特区': '华盛顿', '法兰克福市': '法兰克福', '美因河畔法兰克福': '法兰克福' };
  const country = new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(info.country_code);
  const city = cities[info.city] || info.city;
  const base = `${country}${info.country_code}${info.country_code === 'SG' ? '' : `-${city}`}-静态`;
  check(base.length < 120 && !/[\x00-\x1f\x7f]/.test(base), 'GEO_INVALID');
  return base;
}

export async function buildCandidate(templateRaw, oldRaw, saved, records, locate) {
  const template = parse(templateRaw), old = parse(oldRaw);
  check(Array.isArray(template.proxies) && Array.isArray(template['proxy-groups']) &&
    Array.isArray(template.rules) && !managed(template).length, 'TEMPLATE_STRUCTURE');
  const state = seedState(old, saved);
  const reserved = new Set([...template.proxies, ...template['proxy-groups'], ...state.nodes].map(p => p.name));
  check(!reserved.has(FRONT) && !reserved.has(FINAL), 'TEMPLATE_STRUCTURE');
  for (const record of [...records].sort((a, b) => a.server.localeCompare(b.server, 'en', { numeric: true }))) {
    if (state.nodes.some(n => n.ip === record.server)) continue;
    const cached = state.locations[record.server];
    const base = cached?.base || locationBase(await locate(record.server));
    check(nameParts(base)?.[1] === base, 'STATE_INVALID');
    state.locations[record.server] = { base, source: cached?.source || 'ipwho.is' };
    let number = 1;
    for (const n of state.nodes) {
      const match = nameParts(n.name);
      if (match[1] === base) number = Math.max(number, Number(match[2] || 1) + 1);
    }
    let name = base + (number === 1 ? '' : number);
    while (reserved.has(name)) name = base + ++number;
    state.nodes.push({ ip: record.server, name }); reserved.add(name);
  }
  const byIp = new Map(records.map(r => [r.server, r]));
  const nodes = state.nodes.filter(n => byIp.has(n.ip)).map(n => ({
    name: n.name, type: 'socks5', ...byIp.get(n.ip), udp: false, 'dialer-proxy': FRONT,
  }));
  const groups = structuredClone(template['proxy-groups']);
  const index = groups.findIndex(g => g.name === '节点选择');
  check(index === 0 && groups[index].type === 'select' && Array.isArray(groups[index].proxies), 'TEMPLATE_STRUCTURE');
  groups[index].proxies.push(FRONT, FINAL);
  groups.splice(index + 1, 0,
    { name: FRONT, type: 'select', proxies: template.proxies.map(p => p.name) },
    { name: FINAL, type: 'select', proxies: nodes.map(p => p.name) });
  const expected = { ...template, proxies: [...template.proxies, ...nodes], 'proxy-groups': groups };
  check(new Set([...expected.proxies, ...groups].map(p => p.name)).size === expected.proxies.length + groups.length, 'NAME_COLLISION');
  const raw = equal(old, expected) ? Buffer.from(oldRaw) : replaceFields(templateRaw, {
    proxies: expected.proxies, 'proxy-groups': groups,
  });
  const previous = new Map(managed(old).map(p => [p.server, p]));
  const counts = { total: nodes.length, added: 0, removed: 0, changed: 0 };
  for (const n of nodes) {
    const p = previous.get(n.server);
    if (!p) counts.added++;
    else if (['port', 'username', 'password'].some(k => p[k] !== n[k])) counts.changed++;
  }
  counts.removed = [...previous.keys()].filter(ip => !byIp.has(ip)).length;
  return { raw, doc: expected, state, counts };
}
