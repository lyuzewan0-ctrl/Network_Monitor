import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { check, parse, replaceFields } from './config.mjs';

export function safeProfileFile(directory, file) {
  check(typeof file === 'string' && file && !/[\\/:]/.test(file) && file !== '.' && file !== '..', 'BINDING_INVALID');
  return path.join(directory, 'profiles', file);
}

export function boundProfile(binding, profiles) {
  check(binding.schema_version === 1 && binding.controller_transport === 'named-pipe' &&
    binding.controller_pipe === '\\\\.\\pipe\\verge-mihomo' && Array.isArray(profiles.items), 'BINDING_INVALID');
  const matches = profiles.items.filter(p => p.uid === binding.profile_uid);
  check(matches.length === 1 && matches[0].type === 'local' &&
    matches[0].file === binding.profile_file, 'BINDING_INVALID');
  return matches[0];
}

export function identityScript(raw) {
  // Deliberately accept only the shipped identity function. Do not execute
  // arbitrary client JavaScript in Node or infer safety from one sample run.
  const code = raw.toString().replace(/^\uFEFF/, '').replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '').trim();
  return /^function\s+main\s*\(\s*([A-Za-z_$][\w$]*)\s*(?:,\s*[A-Za-z_$][\w$]*\s*)?\)\s*\{\s*return\s+\1\s*;?\s*\}\s*;?$/.test(code);
}

export async function checkExtensions(binding, profiles, item, read) {
  const references = new Map([['Merge', 'merge'], ['Script', 'script']]);
  const types = new Set(['merge', 'script', 'rules', 'proxies', 'groups']);
  for (const [type, uid] of Object.entries(item.option || {})) {
    check(types.has(type) && typeof uid === 'string', 'EXTENSION_UNSUPPORTED');
    references.set(uid, type);
  }
  check(!profiles.chain?.length && !item.chain?.length, 'EXTENSION_UNSUPPORTED');
  for (const [uid, type] of references) {
    const ext = profiles.items.find(p => p.uid === uid);
    if (!ext && ['Merge', 'Script'].includes(uid)) continue;
    check(ext?.type === type, 'EXTENSION_INVALID');
    const raw = await read(safeProfileFile(binding.app_data_directory, ext.file));
    if (type === 'script') check(identityScript(raw), 'EXTENSION_SCRIPT');
    else {
      const data = parse(raw) || {};
      if (type === 'merge') {
        // Non-topology overrides (DNS, TUN, ports, etc.) remain in runtime.
        check(Object.keys(data).every(k => !/proxies|proxy-groups|proxy-providers|rules|rule-providers/i.test(k)), 'EXTENSION_TOPOLOGY');
      } else {
        check(Object.entries(data).every(([k, v]) => ['prepend', 'append', 'delete'].includes(k) &&
          Array.isArray(v) && v.length === 0), 'EXTENSION_TOPOLOGY');
      }
    }
  }
}

export function runtimeCandidate(raw, persistentOld, candidate, pipe) {
  const runtime = parse(raw);
  check(runtime['external-controller-pipe'] === pipe, 'PIPE_BINDING');
  check(equal(runtime.proxies, persistentOld.proxies) &&
    equal(runtime['proxy-groups'], persistentOld['proxy-groups']), 'RUNTIME_TRANSFORM');
  // We can safely preserve runtime overrides only while the source's other
  // fields have not changed. A template edit there needs client regeneration.
  const omit = obj => Object.fromEntries(Object.entries(obj).filter(([k]) => !['proxies', 'proxy-groups'].includes(k)));
  check(equal(omit(persistentOld), omit(candidate)), 'TEMPLATE_RUNTIME_DRIFT');
  return replaceFields(raw, { proxies: candidate.proxies, 'proxy-groups': candidate['proxy-groups'] });
}

export function ruleDefinitions(response) {
  check(Array.isArray(response?.rules), 'API_SHAPE');
  return response.rules.map(r => ({ type: r.type, payload: r.payload, proxy: r.proxy }));
}

export function verifyRuntimeSettings(runtime, live) {
  check(live && typeof live === 'object', 'API_SHAPE');
  // API defaults need not appear in YAML. Check only explicit YAML values
  // also exposed by GET /configs; never reload stale on-disk UI settings.
  const sharedEqual = (expected, actual) => {
    if (expected && actual && typeof expected === 'object' && !Array.isArray(expected)) {
      return Object.keys(expected).every(k => !Object.hasOwn(actual, k) || sharedEqual(expected[k], actual[k]));
    }
    return equal(expected, actual);
  };
  check(Object.keys(runtime).every(k => !Object.hasOwn(live, k) || sharedEqual(runtime[k], live[k])), 'RUNTIME_SETTINGS_DRIFT');
}

export function selections(response) {
  check(response?.proxies && typeof response.proxies === 'object', 'API_SHAPE');
  return Object.fromEntries(Object.entries(response.proxies)
    .filter(([, p]) => p.type === 'Selector' && typeof p.now === 'string' ||
      ['URLTest', 'Fallback'].includes(p.type) && typeof p.fixed === 'string' && p.fixed)
    .map(([name, p]) => [name, p.type === 'Selector' ? p.now : p.fixed]));
}

export function verifyTopology(response, doc, oldDoc) {
  const live = response?.proxies;
  check(live, 'API_SHAPE');
  for (const p of doc.proxies) check(live[p.name], 'RUNTIME_VERIFY');
  const names = new Set(doc.proxies.map(p => p.name));
  for (const p of oldDoc.proxies) if (!names.has(p.name)) check(!live[p.name], 'RUNTIME_VERIFY');
  for (const group of doc['proxy-groups']) check(equal(live[group.name]?.all, group.proxies), 'RUNTIME_VERIFY');
}

export async function restoreSelections(api, saved, guard = async () => {}) {
  const live = await api('GET', '/proxies');
  const valid = Object.entries(saved).filter(([name, choice]) => live.proxies[name]?.all?.includes(choice));
  for (const [name, choice] of valid) {
    const group = live.proxies[name];
    if ((group.type === 'Selector' ? group.now : group.fixed) === choice) continue;
    await guard();
    await api('PUT', '/proxies/' + encodeURIComponent(name), { name: choice });
  }
  const after = await api('GET', '/proxies');
  check(valid.every(([name, choice]) => {
    const group = after.proxies[name];
    return (group?.type === 'Selector' ? group.now : group?.fixed) === choice;
  }), 'SELECTION_VERIFY');
  return saved ? Object.keys(saved).length - valid.length : 0;
}
