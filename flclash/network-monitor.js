// Network Monitor · 稳线助手 v1.1.0 | FlClash 扩展脚本
// https://github.com/lyuzewan0-ctrl/Network_Monitor/tree/main/flclash
// 改为 false 可关闭附加策略，只保留原策略和手选。
const addAlternative = true;

function main(config) {
  const groups = config?.['proxy-groups'];
  const nodes = config?.proxies;
  if (!Array.isArray(groups) || !Array.isArray(nodes) || !nodes.length ||
      Object.keys(config['proxy-providers'] ?? {}).length) return config;

  const reserved = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'GLOBAL', 'COMPATIBLE']);
  for (const entry of [...nodes, ...groups]) {
    if (typeof entry?.name !== 'string' || !entry.name || reserved.has(entry.name)) return config;
    reserved.add(entry.name);
  }
  const byName = new Map(nodes.map(node => [node.name, node]));
  const master = groups[0];
  let policies;
  const paths = nodes.filter(n => n['dialer-proxy']);
  if (paths.length) {
    // A template need not have a master selector. Require an exact partition
    // of all generated paths into groups, regardless of their display order.
    const remaining = new Set(paths.map(n => n.name));
    policies = groups.filter(g => g.proxies?.some?.(name => byName.get(name)?.['dialer-proxy']));
    for (const group of policies) {
      if (!staticMembers(group) || !oneExit(group, byName)) return config;
      for (const name of group.proxies) if (!remaining.delete(name)) return config;
    }
    if (remaining.size) return config;
  } else {
    if (master?.name !== '节点选择' || master.type !== 'select' || !staticMembers(master)) return config;
    const count = master.proxies.length - nodes.length - 1;
    if (count < 1 || count >= groups.length || master.proxies[master.proxies.length - 1] !== 'DIRECT' ||
        nodes.some((n, i) => master.proxies[count + i] !== n.name)) return config;
    policies = groups.slice(1, count + 1);
    for (const [i, group] of policies.entries()) {
      if (master.proxies[i] !== group.name || !staticMembers(group) ||
          !group.proxies.every(name => byName.has(name)) || !/优选(?:（\d+）)?$/.test(group.name)) return config;
    }
  }

  const labels = new Map([
    ['smart', 'Smart'], ['fallback', '按序容灾'],
    ['url-test', '低延迟'], ['load-balance', '负载均衡']
  ]);
  const choices = [], autos = [];
  for (const group of policies) {
    const label = labels.get(group.type);
    if (!label || group.proxies.length < 2 || !/^https?:\/\//i.test(group.url) ||
        !Number.isInteger(group.interval) || group.interval < 1) {
      choices.push(group);
      continue;
    }

    // Keep the selector's published name so rules and 跟随 FlClash still resolve.
    // Preserve all original options (including Smart weights) on its first child.
    const original = '原策略 · ' + label + '｜' + group.name;
    const useLatency = group.type === 'fallback';
    const alternate = (useLatency ? '低延迟｜' : '按序容灾｜') + group.name;
    if (reserved.has(original) || (addAlternative && reserved.has(alternate))) return config;
    const options = [original];
    autos.push({...group, name: original});
    if (addAlternative) {
      const extra = {
        name: alternate, type: useLatency ? 'url-test' : 'fallback',
        proxies: group.proxies, url: group.url, interval: group.interval, lazy: true
      };
      for (const key of ['timeout', 'expected-status']) {
        if (key in group) extra[key] = group[key];
      }
      if (useLatency) extra.tolerance = 50;
      autos.push(extra);
      options.push(alternate);
    }
    choices.push({name: group.name, type: 'select', proxies: [...options, ...group.proxies]});
  }
  if (!autos.length) return config;
  const replacements = new Map(choices.map(g => [g.name, g]));
  return {...config, 'proxy-groups': [...groups.map(g => replacements.get(g.name) ?? g), ...autos]};
}

function staticMembers(group) {
  return Array.isArray(group.proxies) && group.proxies.length > 0 &&
    !group.use && !group['include-all'] && !group['include-all-proxies'] &&
    !group['include-all-providers'] && !group.filter && !group['exclude-filter'] &&
    !group['exclude-type'] && !group['dialer-proxy'] &&
    new Set(group.proxies).size === group.proxies.length;
}

// All members must be complete paths through independent fronts to copies
// of the same back. Never infer a back from a country or a display name.
function oneExit(group, nodes) {
  const legacy = /^出口｜.+-[a-f0-9]{12}$/.test(group.name);
  let endpoint;
  for (const member of group.proxies) {
    if (!nodes.has(member)) return false;
    const {name, 'dialer-proxy': via, ...back} = nodes.get(member);
    const front = nodes.get(via);
    if (!front || front['dialer-proxy'] || !/^前置｜.+/.test(via) || !back.server || !back.type) return false;
    if (legacy ? !/-[a-f0-9]{12}$/.test(name) : !name.includes(' · ')) return false;
    const current = JSON.stringify(back);
    if (endpoint !== undefined && endpoint !== current) return false;
    endpoint = current;
  }
  return true;
}
