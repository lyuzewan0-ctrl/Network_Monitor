// One shared budget across all ordinary sources. A decision applies for an entire round.
const LEVELS = [8, 12, 16];
export const FIXED_CONCURRENCY = LEVELS[0];
export const thresholds = {slowMs:45000, slowRounds:2, fastMs:25000, fastRounds:5};

export function concurrencyPlan(settings, last, session, now) {
  const adaptive = settings?.adaptiveConcurrency !== false;
  const generation = settings?.concurrencyGeneration ?? 0;
  const prior = last?.concurrency;
  const resume = adaptive && prior?.adaptive && generation === prior.generation &&
    session === last.session && now >= last.completedAt && now - last.completedAt <= 90000 &&
    LEVELS.includes(prior.nextLimit);
  return {adaptive, generation, limit:resume ? prior.nextLimit : FIXED_CONCURRENCY,
    slowRounds:resume ? prior.slowRounds : 0, fastRounds:resume ? prior.fastRounds : 0};
}

export function finishConcurrency(plan, durationMs, peak, healthy) {
  const {adaptive, limit} = plan;
  const index = LEVELS.indexOf(limit);
  let nextLimit = adaptive && healthy ? limit : FIXED_CONCURRENCY;
  let slowRounds = 0, fastRounds = 0;
  if (adaptive && healthy) {
    if (durationMs >= thresholds.slowMs && index < LEVELS.length-1) slowRounds = plan.slowRounds+1;
    if (durationMs <= thresholds.fastMs && index > 0) fastRounds = plan.fastRounds+1;
    if (slowRounds >= thresholds.slowRounds) { nextLimit = LEVELS[index+1]; slowRounds = 0; }
    if (fastRounds >= thresholds.fastRounds) { nextLimit = LEVELS[index-1]; fastRounds = 0; }
  }
  return {...plan, durationMs, peak, nextLimit, slowRounds, fastRounds};
}
