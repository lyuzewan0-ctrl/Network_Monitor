import {platform} from '../platform/index.mjs';
import { config } from '../network-monitor.config.cjs';
import { fail } from './core.mjs';

export function selectInterface(rows, requested = 'auto') {
  const eligible = rows.filter(row => requested === 'auto' || row.name.toLowerCase() === requested.toLowerCase());
  eligible.sort((a, b) => Number(b.ipv4) - Number(a.ipv4) || a.cost - b.cost);
  const best = eligible[0];
  if (!best) throw fail('PROBE_INTERFACE_UNAVAILABLE');
  if (eligible.some(row => row.index !== best.index && row.ipv4 === best.ipv4 && row.cost === best.cost)) {
    throw fail('PROBE_INTERFACE_AMBIGUOUS');
  }
  return { name: best.name, key: JSON.stringify([best.guid, best.index, best.name, best.ipv4]) };
}

export async function readProbeInterface(adapter = platform, requested = config.probeNetwork.interfaceName, onRoutes) {
  let rows;
  try { rows = await adapter.listRoutes(); }
  catch { throw fail('PROBE_INTERFACE_UNAVAILABLE'); }
  if (!Array.isArray(rows) || !rows.every(row => row && typeof row.name === 'string' && row.name &&
      typeof row.guid === 'string' && row.guid && Number.isInteger(row.index) &&
      typeof row.ipv4 === 'boolean' && Number.isFinite(row.cost))) throw fail('PROBE_INTERFACE_UNAVAILABLE');
  onRoutes?.(rows.length>0);
  return selectInterface(rows, requested);
}

export async function confirmProbeInterface(expected, read = readProbeInterface) {
  if ((await read()).key !== expected.key) throw fail('PROBE_INTERFACE_CHANGED');
}
