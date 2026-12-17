import { NET, SRV, STO, PON, FC, COL } from '../engine/device-domains.mjs';
export default {
  id: 'B2',
  questionCount: 4,
  dependsOn: ['shared-baseline'],

  registerWitnesses(w, sql) {
    const { alarm, metric, network, recent, end, day } = sql;
    w.add('B2-001', `SELECT id FROM ${NET}`);
    for (const table of [SRV, STO, COL]) {
      w.extra('B2-001', `SELECT id FROM ${table}`);
    }
    w.extra('B2-001', `SELECT id FROM ${PON} WHERE classification IN ('ne.category.olt', 'ne.category.pon.onu')`);
    w.add('B2-002', alarm(SRV, "a.ALARMNAME='OS用户SSH免密指纹文件内容格式错误告警'", `a.OCCURUTC >= ${end - 21 * day} AND a.OCCURUTC < ${end}`));
    w.add('B2-003', metric('DeviceOnlineKPI', network, "d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='江州高新园区') AND d.ipAddress LIKE '10.%'", recent(30)), 2);
    const topCpu = (table, owner, column, filter = '1') => `SELECT d.id, AVG(k.${column}) AS avg_cpu
      FROM ${table} k JOIN ${owner} d ON k.resId=d.id
      WHERE ${recent(1)} AND ${filter} AND k.${column} IS NOT NULL
      GROUP BY d.id ORDER BY avg_cpu DESC, d.id ASC LIMIT 3`;
    w.add('B2-004', topCpu('NetworkDeviceKPI', network, 'cpuUsage'), 3);
    w.extra('B2-004', topCpu('ServerDeviceKPI', SRV, 'cpuUsage'), 3);
    w.extra('B2-004', topCpu('StorageDeviceKPI', STO, 'cpuusage', "d.deviceType='storage'"), 3);
    w.extra('B2-004', topCpu('StorageDeviceKPI', FC, 'cpuusage'), 3);
    w.extra('B2-004', topCpu('PonDeviceKPI', PON, 'cpuUsage', "d.classification='ne.category.olt'"), 3);
    w.extra('B2-004', topCpu('PonDeviceOnuKPI', PON, 'cpuUsage', "d.classification='ne.category.pon.onu'"), 3);
  },

  counterexamples: [],
};
