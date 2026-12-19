// Legacy defaults remain until the user explicitly saves a new target.
export const MAX_CAPACITY = 45;
export const ORDINARY_BATCH = 5;
export const ordinaryCapacity = s => s.capacity ?? MAX_CAPACITY;
export const chainFronts = s => s.capacityFronts ?? 9;
export const targetFronts = s => s.settings.frontCount ?? 9;
export const chainCapacity = s => chainFronts(s) * 5;
export function validateCapacity(value, min=5, max=MAX_CAPACITY) {
  if (!Number.isInteger(value) || value < min || value > max) throw Error('INVALID_POOL_CAPACITY');
  return value;
}
