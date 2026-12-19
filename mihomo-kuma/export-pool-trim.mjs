// Only current, selectable monitored paths participate. A missing path (for
// example, one manually excluded) is not a measurement against its endpoint.
function chooseEndpoint(paths, axis, partner, pinned, evidence) {
  const rows = new Map();
  for (const path of paths) {
    if (!rows.has(path[axis])) rows.set(path[axis], new Map());
    rows.get(path[axis]).set(path[partner], evidence.get(path.id));
  }
  if (rows.size < 2) return null;
  const groups = [...rows.values()];
  const common = [...groups[0].keys()].filter(key => groups.every(row => row.has(key)));
  if (!common.length) return null;

  const summaries = [...rows].map(([key, row]) => ({
    key,
    ready: common.filter(p => Number.isFinite(row.get(p)?.score)).length,
    sampled: common.filter(p => row.get(p)?.sampled).length
  }));
  const removable = summaries.filter(row => !pinned.has(row.key));
  if (!removable.length) return null;
  removable.sort((a, b) => a.ready - b.ready || a.sampled - b.sampled || a.key.localeCompare(b.key));
  const least = removable[0];
  if (summaries.some(row => row.ready > least.ready || row.ready === least.ready && row.sampled > least.sampled)) {
    return {key: least.key, reason: '有效样本或覆盖不足', qualified: least.ready, partners: common.length};
  }

  // A newly admitted partner can lack evidence for every endpoint on this
  // side. Compare risks over the same qualified partners for everyone.
  const qualified = common.filter(key => groups.every(row => Number.isFinite(row.get(key)?.score)));
  if (!qualified.length) return null;
  const mean = key => qualified.reduce((sum, p) => sum + rows.get(key).get(p).score, 0) / qualified.length;
  const scored = removable.map(row => ({key: row.key, score: mean(row.key)}))
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  const worst = scored[0], best = Math.min(...summaries.map(row => mean(row.key)));
  if (worst.score - best <= Number.EPSILON * Math.max(1, worst.score) * qualified.length) return null;
  return {...worst, reason: '可裁剪节点中平均风险分最高', partners: qualified.length};
}

export function poolTrimPlans(candidates, batch, settings, evidence) {
  const original = {cuts: [], frontLimit: settings.frontLimit, backLimit: settings.backLimit};
  if (settings.mode !== 'follow' || settings.scope === 'manual' ||
      !batch?.fronts?.length || !batch.backs?.length) return [original];

  const current = candidates.filter(path => path.pairMonitored);
  const pinnedFronts = new Set(settings.pinFronts), pinnedBacks = new Set(settings.pinBacks);
  for (const path of candidates) {
    if (settings.pinPairs.includes(path.id)) {
      pinnedFronts.add(path.frontKey);
      pinnedBacks.add(path.backKey);
    }
  }
  const plans = [];
  const plan = (front, back) => ({
    cuts: [...(front ? [{...front, axis: 'frontKey'}] : []), ...(back ? [{...back, axis: 'backKey'}] : [])],
    frontLimit: Math.min(settings.frontLimit, Math.max(pinnedFronts.size, batch.fronts.length - Number(!!front))),
    backLimit: Math.min(settings.backLimit, Math.max(pinnedBacks.size, batch.backs.length - Number(!!back)))
  });

  const front = chooseEndpoint(current, 'frontKey', 'backKey', pinnedFronts, evidence);
  const backFor = paths => chooseEndpoint(paths, 'backKey', 'frontKey', pinnedBacks, evidence);
  const back = backFor(front ? current.filter(path => path.frontKey !== front.key) : current);
  plans.push(plan(front, back));
  // Sparse paths or a pair quota can make a pin depend on an otherwise
  // removable partner. Try less pruning only if allocation cannot fit pins.
  if (pinnedFronts.size || pinnedBacks.size) {
    if (front && back) plans.push(plan(front, null));
    if (front) plans.push(plan(null, backFor(current)));
    plans.push(plan(null, null), original);
  }
  return plans;
}
