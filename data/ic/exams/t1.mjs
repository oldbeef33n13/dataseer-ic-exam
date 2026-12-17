import { SRV, STO } from '../engine/device-domains.mjs';
const t = n => `T1-${String(n).padStart(3, '0')}`;

export default {
  id: 'T1',
  questionCount: 18,
  dependsOn: ['shared-baseline'],

  registerWitnesses(w, sql) {
    const { metric, ports, network, ap, recent, lastDay, end, day } = sql;
    const alarmsRecent = days => `SELECT * FROM T_CURRENT_ALARM a WHERE a.OCCURUTC>=${end - days * day} AND a.OCCURUTC<${end}`;
    w.add(t(1), `SELECT SEVERITY FROM (${alarmsRecent(3)}) GROUP BY SEVERITY`, 4);
    w.add(t(2), metric('NetworkDeviceKPI', network, '1', recent(3)), 5);
    w.add(t(3), `SELECT TENANTID FROM (${alarmsRecent(3)}) WHERE CLEARED=0 GROUP BY TENANTID`, 5);
    w.add(t(4), metric('ServerDeviceKPI', SRV, '1', recent(1)), 5);
    w.add(t(5), ports('1', recent(1)), 5);
    w.add(t(6), `SELECT d.classification,d.tenantId FROM NetworkDeviceKPI k JOIN ${network} d ON d.id=k.resId WHERE ${recent(3)} GROUP BY d.classification,d.tenantId`, 5);
    w.add(t(7), metric('NetworkDeviceKPI', network, 'k.cpuUsage IS NOT NULL', lastDay), 10);
    w.extra(t(7), ports('k.ifInBandRate IS NOT NULL', lastDay), 10);
    w.add(t(8), `SELECT k.parentId FROM PonDeviceOnuKPI k WHERE ${recent(3)} GROUP BY k.parentId`, 10);
    w.add(t(9), alarmsRecent(14));
    w.extra(t(9), sql.resources(network, "d.unifiedStatus IN ('1','3')"));
    w.add(t(10), `SELECT DISTINCT k.resId FROM NetworkApRadioSsidKPI k WHERE ${recent(1)}`, 5);
    w.extra(t(10), metric('NetworkDeviceKPI', network, ap, recent(1)));
    w.add(t(11), `SELECT DISTINCT substr(k.ts,1,10) FROM NetworkDeviceKPI k WHERE ${recent(14)}`, 14);
    w.extra(t(11), `SELECT DISTINCT substr(k.ts,1,10) FROM DeviceOnlineKPI k WHERE ${recent(14)} AND k.onlineRate IS NOT NULL AND k.onlineRateEffcnt>0`, 14);
    w.extra(t(11), metric('NetworkDeviceKPI', network, '1', recent(14)), 10);
    w.add(t(12), `SELECT TENANTID FROM (${alarmsRecent(14)}) WHERE CLEARED=0 GROUP BY TENANTID`, 11);
    w.extra(t(12), `SELECT ALARMNAME FROM (${alarmsRecent(14)}) GROUP BY ALARMNAME`, 20);
    w.extra(t(12), `SELECT MECATEGORY FROM (${alarmsRecent(14)}) GROUP BY MECATEGORY`, 5);
    w.add(t(13), `SELECT k.parentId FROM PonDeviceOnuKPI k WHERE ${recent(3)} GROUP BY k.parentId`, 10);
    w.extra(t(13), `SELECT DISTINCT k.parentId FROM PonDevicePonPortKPI k WHERE ${recent(3)}`, 10);
    w.add(t(14), metric('ServerDeviceKPI', SRV, '1', recent(1)), 10);
    w.extra(t(14), `SELECT DISTINCT unifiedStatus FROM ${SRV}`, 3);
    w.add(t(15), `SELECT DISTINCT tenantId FROM ${STO}`, 10);
    w.add(t(16), `SELECT DISTINCT d.classification FROM NetworkDeviceKPI k JOIN ${network} d ON d.id=k.resId WHERE ${recent(3)}`, 5);
    w.add(t(17), `SELECT SEVERITY FROM (${alarmsRecent(7)}) GROUP BY SEVERITY`, 4);
    w.add(t(18), `SELECT DISTINCT k.resId FROM DeviceOnlineKPI k WHERE ${recent(7)}`, 10);
  },

  counterexamples: [],
};
