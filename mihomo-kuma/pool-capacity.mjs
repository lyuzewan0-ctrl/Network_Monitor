// Legacy defaults remain until the user explicitly saves a new target.
export const DEFAULT_CAPACITY = 45;
export const MAX_CAPACITY = Number.MAX_SAFE_INTEGER;
export const MAX_CHAIN_FRONTS = Number.MAX_SAFE_INTEGER;
export const MAX_CHAIN_TARGETS = Number.MAX_SAFE_INTEGER;
export const NORMAL_PERCENT = 3;
export const rotationCount = (capacity, percent=NORMAL_PERCENT) => capacity<=0?0:Math.max(1, Math.round(capacity*Math.round(percent*10)/1000));
export const ordinaryCapacity = s => s.capacity ?? DEFAULT_CAPACITY;
export const chainFronts = s => s.capacityFronts ?? 9;
export const targetFronts = s => s.settings.frontCount ?? 9;
export const chainCapacity = s => chainFronts(s) * 5;
export function validateCapacity(value, min=0, max=MAX_CAPACITY) {
  if (!Number.isInteger(value) || value < min || value > max) throw Error('INVALID_POOL_CAPACITY');
  return value;
}
