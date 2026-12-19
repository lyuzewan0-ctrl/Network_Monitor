import { isIP } from 'node:net';
import { isDeepStrictEqual as equal } from 'node:util';
import YAML from 'yaml';

export class SyncError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function check(ok, code) { if (!ok) throw new SyncError(code); }
export function parse(raw) {
  try {
    const doc = YAML.parseDocument(raw.toString(), { uniqueKeys: true, prettyErrors: false });
    check(!doc.errors.length && !doc.warnings.length, 'YAML_INVALID');
    return doc.toJS({ maxAliasCount: 100 });
  } catch { throw new SyncError('YAML_INVALID'); }
}

export function subscriptionUrl(raw) {
  const urls = [...new Set(raw.toString().match(/https?:\/\/[^\s<>"`]+/g) || [])]
    .map(s => s.replace(/\)$/, ''));
  check(urls.length === 1, 'SUBSCRIPTION_URL');
  let url;
  try { url = new URL(urls[0]); } catch { throw new SyncError('SUBSCRIPTION_URL'); }
  check(url.protocol === 'https:' && url.hostname === 'proxy.webshare.io' &&
    url.pathname.startsWith('/api/v2/proxy/list/download/') && !url.username && !url.password,
  'SUBSCRIPTION_URL');
  return url;
}

export function parseSubscription(body) {
  const records = new Map();
  for (const line of body.toString().replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    // Existing Webshare download is IPv4:port:user:password. A colon in a
    // password is valid; ambiguous duplicate IP allocations are rejected.
    const match = /^(\d+\.\d+\.\d+\.\d+):(\d+):([^:\s]+):(.+)$/.exec(line);
    check(match && isIP(match[1]) === 4 && !/[\x00-\x1f\x7f]/.test(match[4]), 'SUBSCRIPTION_RECORD');
    const [, server, p, username, password] = match;
    const port = Number(p);
    check(Number.isInteger(port) && port > 0 && port <= 65535, 'SUBSCRIPTION_RECORD');
    const record = { server, port, username, password };
    check(!records.has(server) || equal(records.get(server), record), 'SUBSCRIPTION_DUPLICATE_IP');
    records.set(server, record);
  }
  check(records.size > 0, 'SUBSCRIPTION_EMPTY');
  return [...records.values()];
}


export function checkedURL(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('INVALID_SUBSCRIPTION_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || value.length > 8192) {
    throw Error('INVALID_SUBSCRIPTION_URL');
  }
  return url;
}
