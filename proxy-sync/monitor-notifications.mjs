import {translator} from '../mihomo-kuma/stability-web/i18n.mjs';

export function alertText(settings, name, up, retry = false) {
  const t = translator(settings?.language);
  return {
    title: up ? t('alerts.upTitle') : t('alerts.downTitle'),
    message: t(up ? 'alerts.up' : retry ? 'alerts.retry' : 'alerts.down', {name}),
  };
}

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
      ...alertText(settings, name, false, true),
      priority: 4,
      id: `mon-down-${monitorID}-${Date.now()}`,
    } : {
      monitorID,
      ...alertText(settings, name, true),
      id: `mon-up-${monitorID}-${Date.now()}`,
    });
  };
}
