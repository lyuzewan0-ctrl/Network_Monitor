// Notification routing only. This module never changes a Kuma monitor or proxy.
export function canNotify(settings = {}, monitorID = null) {
  if (settings?.enabled === false) return false;
  if (monitorID === null || monitorID === undefined) return settings?.serviceEvents !== false;
  if (settings?.monitorStatus === false) return false;
  if (typeof monitorID !== 'number' && (typeof monitorID !== 'string' || !/^\d+$/.test(monitorID))) return false;
  const id = Number(monitorID);
  return Number.isSafeInteger(id) && id > 0 && Array.isArray(settings?.monitorIds) && settings.monitorIds.includes(id);
}

export function createHeartbeatHandler({ settings, notify, monitorName }) {
  const lastStatus = new Map();
  return bean => {
    if (!bean || bean.monitorID === undefined || bean.monitorID === null) return;
    if (!canNotify(settings, bean.monitorID)) return;
    const monitorID = Number(bean.monitorID);
    const { status } = bean;
    if (status !== 0 && status !== 1) return;
    const previous = lastStatus.get(monitorID);
    lastStatus.set(monitorID, status);
    if (previous === undefined || previous === status) return;
    const name = monitorName(monitorID) || `#${monitorID}`;
    notify(status === 0 ? {
      monitorID,
      title: "监控站点宕机",
      message: `${name} 连接失败，正在重试。`,
      priority: 4,
      id: `mon-down-${monitorID}-${Date.now()}`,
    } : {
      monitorID,
      title: "监控站点恢复",
      message: `${name} 已恢复正常。`,
      id: `mon-up-${monitorID}-${Date.now()}`,
    });
  };
}
