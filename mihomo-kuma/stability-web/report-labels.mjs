import {locale, msg} from './i18n.mjs';
import zh from './zh-CN.mjs';

// Older collectors expose display-only fields without identifiers. Decode only
// those fields at the presentation boundary. Never run this over user data.
const aliases = new Map(Object.keys(zh).map(key => [zh[key],key]));
// Anchored legacy server messages. Capture user fields verbatim and translate
// only enumerated reasons. Do not run interpolation over a node name twice.
const patterns = Object.entries(zh).filter(([key]) => key.startsWith('response.')).map(([key, template]) => {
  const source = template.split(/(\{\{\w+\}\})/g).map((part, i) => {
    if (!(i % 2)) return part.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
    const name = part.slice(2,-2);
    return '(?<' + name + '>' + (['count','limit'].includes(name) ? '[0-9]+' : '.+?') + ')';
  }).join('');
  return [key, new RegExp('^' + source + '$', 'u')];
});
export function reportLabel(value) {
  if(value==='pool_manual')return msg('pool.manual');
  if(value==='pool_edit'||value==='pool_sync')return msg('pool.updated');
  if (locale === 'zh-CN' || typeof value !== 'string') return value;
  const exact = aliases.get(value);
  if (exact) return msg(exact);
  const advisory = 'api.theTwoHopCheckGroupDefaultsTo';
  if (value.endsWith(zh[advisory])) return reportLabel(value.slice(0,-zh[advisory].length)) + ' ' + msg(advisory);
  for (const [key, pattern] of patterns) {
    const fields = pattern.exec(value)?.groups;
    if (!fields) continue;
    if (fields.reason) fields.reason = aliases.has(fields.reason) ? msg(aliases.get(fields.reason)) : fields.reason;
    if (fields.target === zh['export.rejectConnections']) fields.target = msg('export.rejectConnections');
    if (fields.role) {
      const [protocol, role] = fields.role.split(' ');
      fields.role = protocol + ' ' + reportLabel(role);
    }
    if (fields.changes) fields.changes = fields.changes.split(zh['punctuation.list']).map(reportLabel).join(msg('punctuation.list'));
    return msg(key, {...fields});
  }
  return value;
}

export function sourceLabel(row) {
  if (!row.statusCode || !Object.hasOwn(zh, 'source.' + row.statusCode)) return reportLabel(row.status);
  const suffix = row.status?.match(/ · HTTP \d{3}$/)?.[0] ?? '';
  return msg('source.' + row.statusCode) + suffix;
}

export function localizeSchema(schema) {
  const labels = {};
  for (const section of ['fields','actions','triggers','defaults']) {
    labels[section] = {};
    for (const [id, original] of Object.entries(schema[section])) {
      const key = 'policy.' + section + '.' + id;
      const title = Object.hasOwn(zh,key) ? msg(key) : section==='defaults' ? original[0] : original;
      labels[section][id] = section==='defaults' ? [title,...original.slice(1)] : title;
    }
  }
  const system = schema.system.map((row,i) => row.map((original,j) => {
    const key = 'policy.system.' + i + '.' + j;
    return Object.hasOwn(zh,key) ? msg(key) : original;
  }));
  return {...schema,...labels,system};
}

export const planName = plan => plan.id === 'default' && plan.name === zh['policy.default']
  ? msg('policy.default') : plan.name;
export const importName = ordinary => zh[ordinary?'workspace.singleHop':'workspace.chain'];
export const profileTitle = profile => profile.id ? profile.name : msg('export.defaultSubscription');
export const weekdays = Array.from({length:7}, (_,day) =>
  new Intl.DateTimeFormat(locale, {weekday:'short', timeZone:'UTC'}).format(Date.UTC(2023,0,1+day)));
