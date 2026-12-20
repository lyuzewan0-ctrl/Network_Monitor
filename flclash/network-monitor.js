// Network Monitor · 稳线助手 v1.0.0 | FlClash 扩展脚本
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
  const ordinary = master?.name === '节点选择';
  const chain = /^链式出口(?:（\d+）)?$/.test(master?.name);
  if ((!ordinary && !chain) || master.type !== 'select' || !staticMembers(master)) return config;

  // buildExport emits the master, its policy groups, then any business groups.
  // Ordinary exports also list all nodes in definition order, followed by DIRECT.
  let count = master.proxies.length;
  if (ordinary) {
    count -= nodes.length + 1;
    if (master.proxies[master.proxies.length - 1] !== 'DIRECT' ||
        nodes.some((n, i) => n['dialer-proxy'] || master.proxies[count + i] !== n.name)) return config;
  }
  if (count < 1 || count >= groups.length) return config;
  const policies = groups.slice(1, count + 1);
  for (const [i, group] of policies.entries()) {
    if (master.proxies[i] !== group.name || !staticMembers(group) ||
        !group.proxies.every(name => byName.has(name))) return config;
    if (ordinary ? !/优选(?:（\d+）)?$/.test(group.name) : !oneExit(group, byName)) return config;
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
  return {...config, 'proxy-groups': [master, ...choices, ...groups.slice(count + 1), ...autos]};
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
  if (!/^出口｜.+-[a-f0-9]{12}$/.test(group.name)) return false;
  let endpoint;
  for (const member of group.proxies) {
    const {name, 'dialer-proxy': via, ...back} = nodes.get(member);
    const front = nodes.get(via);
    if (!/-[a-f0-9]{12}$/.test(name) || !front || front['dialer-proxy'] ||
        !/^前置｜.+-[a-f0-9]{12}$/.test(via) || !back.server || !back.type) return false;
    const current = JSON.stringify(back);
    if (endpoint !== undefined && endpoint !== current) return false;
    endpoint = current;
  }
  return true;
}
