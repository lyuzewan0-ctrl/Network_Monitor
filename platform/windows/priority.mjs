import os from 'node:os';

// Task Scheduler priority 7 starts the monitor below normal. Windows passes
// this class on to PM2, collectors and their time-limited PowerShell queries.
// Only adjust the current process, before spawning any of those children.
export function normalizeMonitorPriority(system = os) {
  if (system.platform() !== 'win32') return;
  const {PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL} = os.constants.priority;
  try {
    if (system.getPriority(0) === PRIORITY_BELOW_NORMAL) {
      system.setPriority(0, PRIORITY_NORMAL);
    }
  } catch {
    // A restricted job can forbid priority changes. Keep collecting and
    // require the same physical-route checks even in that case.
    console.warn('MONITOR_PRIORITY_UNAVAILABLE');
  }
}
