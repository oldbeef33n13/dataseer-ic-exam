import { FC, NET, STO } from '../engine/device-domains.mjs';
import { createZonedCalendar } from '../engine/time-zone.mjs';

// 只读复用共享基座与 C6 的数据。交互题的反向行为由考官验证，
// 这里检查能区分两种行为的数据条件，例如并列时间、超出预览的行或峰值与均值的差异。
function witnesses({ end, window, company, sw, ap }) {
  // I 系列题面统一使用北京时间，独立于其他卷所用的客户端时区。
  const { todayStart, atDayOffset } = createZonedCalendar(end, 'Asia/Shanghai');
  const complete = days => window(atDayOffset(-days), todayStart);
  const date = "date(k.ts, '+8 hours')";
  const devices = `FROM NetworkDeviceKPI k
    JOIN ${NET} d ON d.id=k.resId AND d.tenantId=k.tenantId`;
  const network = `${devices}
    JOIN V_SITE s ON s.SITE_ID=d.projectId AND s.TENANT_ID=d.tenantId
    WHERE ${company}`;
  const headquarters = `${network} AND s.NAME='江州总部' AND k.cpuUsage IS NOT NULL AND ${complete(7)}`;
  const switches = `${network} AND ${sw} AND k.memUsage IS NOT NULL AND ${complete(7)}`;
  const storage = days => `FROM StorageDeviceKPI k WHERE k.memoryusage IS NOT NULL AND ${complete(days)}`;
  const storageProfiles = table => `SELECT d.id FROM ${table} d JOIN V_TENANT t ON t.REL_TENANT_ID=d.tenantId
    WHERE d.name<>'' AND EXISTS (SELECT 1 ${storage(1)} AND k.resId=d.id AND k.tenantId=d.tenantId)`;

  // 原始编码和业务类型并非一一对应，需合并交换机等类型的不同编码。
  const firewall = "d.classification IN ('FW','ne.category.firewall')";
  const kind = `CASE WHEN ${sw} THEN 'switch' WHEN ${ap} THEN 'ap' WHEN ${firewall} THEN 'fw'
    WHEN d.classification IN ('AC','WAC','ne.category.ac') THEN 'ac'
    WHEN d.classification IN ('AR','ne.category.router') THEN 'router' ELSE d.classification END`;
  return {
    allAlarms: 'SELECT DISTINCT CSN FROM T_CURRENT_ALARM WHERE CSN IS NOT NULL',
    tiedAlarms: 'SELECT OCCURUTC FROM T_CURRENT_ALARM GROUP BY OCCURUTC HAVING count(DISTINCT CSN)>1',
    cleared: 'SELECT CSN FROM T_CURRENT_ALARM WHERE CLEARED=1',
    open: 'SELECT CSN FROM T_CURRENT_ALARM WHERE CLEARED=0',
    storageDays: days => `SELECT ${date}, round(avg(k.memoryusage),2) AS dailyMean ${storage(days)} GROUP BY 1
      HAVING count(DISTINCT k.resId)>1 AND count(*)>count(DISTINCT k.resId)`,
    storageArray: storageProfiles(STO),
    storageSwitch: storageProfiles(FC),
    storageDevices: `SELECT DISTINCT k.resId ${storage(1)}`,
    headquartersDays: `SELECT ${date} ${headquarters} GROUP BY 1 HAVING count(DISTINCT d.id)>1`,
    peakContrast: `SELECT ${date} ${headquarters} GROUP BY 1 HAVING max(k.cpuUsage)>avg(k.cpuUsage)`,
    threeSites: `SELECT ${date} ${network} AND ${complete(14)} AND k.cpuUsage IS NOT NULL
      AND s.NAME IN ('江州总部','江州智造园区','江州智造园区东区') GROUP BY 1 HAVING count(DISTINCT s.NAME)=3`,
    classCpu: days => `SELECT ${date} ${network} AND ${complete(days)} AND k.cpuUsage IS NOT NULL
      GROUP BY 1 HAVING count(DISTINCT ${kind})>=4 AND count(DISTINCT s.SITE_ID)>1`,
    comparison: `SELECT ${date} ${network} AND ${complete(7)} AND k.cpuUsage IS NOT NULL
      GROUP BY 1 HAVING max(${sw}) AND max(${ap}) AND max(${firewall}) AND count(DISTINCT ${kind})>3`,
    lowerThanLeader: `WITH means AS (
      SELECT ${kind} AS category, round(avg(k.cpuUsage),2) AS dailyMean
      ${network} AND ${complete(1)} AND k.cpuUsage IS NOT NULL AND d.classification IS NOT NULL GROUP BY 1
    ) SELECT category FROM means WHERE dailyMean<(SELECT max(dailyMean) FROM means)`,
    classMemory: `SELECT ${date} ${network} AND ${complete(7)} AND k.memUsage IS NOT NULL
      GROUP BY 1 HAVING count(DISTINCT ${kind})>1`,
    allDeviceMemory: `SELECT ${date} ${devices} WHERE ${company} AND ${complete(7)} AND k.memUsage IS NOT NULL
      GROUP BY 1 HAVING count(DISTINCT ${kind})>1`,
    switchBreakdown: `SELECT ${date} ${switches} GROUP BY 1
      HAVING count(DISTINCT d.projectId)>1 AND count(DISTINCT d.id)>count(DISTINCT d.projectId)`,
  };
}

// 各卷反例随既有测试在临时数据库的保存点内执行，验证见证能识别场景破坏。
function volume(id, register, questionId, sql) {
  return {
    id,
    questionCount: 5,
    dependsOn: ['C6'],
    registerWitnesses(w, helpers) { register(w, witnesses(helpers)); },
    counterexamples: [{ questionId, checkIndex: 0, sql, sharedFixture: true }],
  };
}

export const interactionVolumes = [
  volume('I1', (w, q) => {
    w.add('I1-001', q.allAlarms, 111);
    w.extra('I1-001', q.tiedAlarms);
    w.extra('I1-001', q.cleared);
    w.extra('I1-001', q.open);
    w.add('I1-002', q.allAlarms, 11);
    w.add('I1-003', q.storageDays(7), 7);
    w.add('I1-004', q.storageDays(1));
    w.add('I1-005', q.threeSites, 14);
  }, 'I1-005', "UPDATE V_SITE SET NAME='其他园区' WHERE NAME='江州智造园区东区'"),

  volume('I2', (w, q) => {
    w.add('I2-001 I2-002', q.comparison, 7);
    w.extra('I2-001', q.lowerThanLeader, 3);
    w.add('I2-003 I2-004', q.headquartersDays, 7);
    w.add('I2-005', q.classCpu(7), 7);
  }, 'I2-001', `UPDATE ${NET} SET classification='ne.category.router' WHERE classification IN ('FW','ne.category.firewall')`),

  volume('I3', (w, q) => {
    w.add('I3-001', q.headquartersDays, 7);
    w.add('I3-002', q.peakContrast, 7);
    w.add('I3-003 I3-004', q.storageDays(30), 30);
    for (const id of ['I3-003', 'I3-004']) {
      w.extra(id, q.storageArray);
      w.extra(id, q.storageSwitch);
    }
    w.add('I3-005', q.switchBreakdown, 7);
    w.extra('I3-005', q.classMemory, 7);
  }, 'I3-002', `UPDATE NetworkDeviceKPI SET cpuUsage=42 WHERE resId IN
    (SELECT id FROM ${NET} WHERE projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='江州总部'))`),

  volume('I4', (w, q) => {
    w.add('I4-001', q.classCpu(14), 14);
    w.add('I4-002', q.classCpu(7), 7);
    w.add('I4-003', q.tiedAlarms);
    w.extra('I4-003', q.allAlarms, 26);
    w.extra('I4-003', q.cleared);
    w.add('I4-004', q.open, 26);
    w.extra('I4-004', q.cleared);
    w.add('I4-005', q.storageDays(30), 30);
  }, 'I4-004', 'UPDATE T_CURRENT_ALARM SET CLEARED=1 WHERE CLEARED=0'),

  volume('I5', (w, q) => {
    w.add('I5-001 I5-002 I5-003 I5-004', q.classCpu(7), 7);
    w.add('I5-005', q.storageDays(30), 30);
    w.extra('I5-005', `SELECT DISTINCT dailyMean FROM (${q.storageDays(30)})`, 2);
    w.extra('I5-005', q.storageSwitch);
  }, 'I5-002', "UPDATE V_TENANT SET TENANT_NAME='另一家公司' WHERE TENANT_NAME='江州市澄川精密制造有限公司'"),

  volume('I6', (w, q) => {
    w.add('I6-001', q.classMemory, 7);
    w.add('I6-002', q.allDeviceMemory, 7);
    w.extra('I6-001', q.switchBreakdown, 7);
    w.add('I6-003 I6-004', q.storageDevices, 111);
    w.extra('I6-003', q.storageDays(30), 30);
    w.extra('I6-004', q.storageDays(30), 30);
    w.extra('I6-003', q.storageArray);
    w.extra('I6-003', q.storageSwitch);
    w.add('I6-005', q.classCpu(7), 7);
  }, 'I6-001', `UPDATE ${NET} SET classification='LSW'`),

  volume('I7', (w, q) => {
    w.add('I7-001 I7-002 I7-005', q.classCpu(7), 7);
    w.add('I7-003 I7-004', q.switchBreakdown, 7);
    w.extra('I7-003', q.classMemory, 7);
    w.extra('I7-004', q.classMemory, 7);
  }, 'I7-004', `UPDATE ${NET} SET classification='ne.category.router' WHERE classification IN ('LSW','ne.category.switch')`),
];
