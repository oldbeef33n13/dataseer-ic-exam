import { NET, SRV, STO, PON, FC, COL, six } from '../engine/device-domains.mjs';

/** R 周回归收口后的场景钉与升格题见证（原 r20261207）。 */
const hour = 3600000;
export const PROMOTED_FROM_R20261207 = {
  "6": "D1-031",
  "15": "D1-032",
  "16": "D5-035",
  "17": "D1-033",
  "18": "D1-034",
  "19": "D1-035",
  "21": "D1-036",
  "22": "D4-034",
  "23": "D5-036",
  "24": "D1-037",
  "25": "D1-038",
  "26": "D5-037",
  "27": "D1-039",
  "28": "D1-040",
  "29": "D4-035",
  "30": "D1-041",
  "31": "D5-038",
  "32": "D6-017",
  "33": "D1-042",
  "34": "D1-043",
  "35": "D5-039",
  "36": "D1-044",
  "37": "D4-036",
  "38": "D5-040",
  "40": "D4-037",
  "41": "D5-041",
  "42": "D6-018",
  "43": "D5-042",
  "44": "D5-043",
  "45": "D5-044",
  "47": "D6-019",
  "48": "D5-045",
  "49": "D4-038"
};

export function buildRWeekFixtures(ctx) {

    const { builder, shared, anchorMs } = ctx;
    const place = {
      tenantId: shared.company.REL_TENANT_ID,
      projectId: shared.hq.SITE_ID,
    };

    for (const [name, latest, earlier] of [['R-Power-Above', 780, 740], ['R-Power-Below', 750, 790]]) {
      const server = builder.addDevice(SRV, name, { ...place, name });
      builder.overrideMetric(server, 'ServerDeviceKPI', 'averagePower',
        (_id, t) => t >= anchorMs - hour ? latest : earlier);
    }
    const clearedOlt = builder.addDevice(PON, 'cleared-olt', {
      ...place, name: 'R-已清除紧急告警OLT', classification: 'ne.category.olt',
    });
    for (const hours of [25, 26]) {
      builder.addAlarm(clearedOlt, {
        name: '光模块故障', severity: 1, cleared: 1, occurOffsetMs: -hours * hour,
      });
    }
    builder.overrideMetric(clearedOlt, 'PonDeviceKPI', 'neContrlableRate', () => 12);

    // 015/016：线上站点（shared 钉 SITE_TYPE=Online）下 V3.2 网络设备 + linkStatus=0 链路
    const v32a = builder.addDevice(NET, 'v32-a', {
      ...place,
      name: 'R-V32-SW-01',
      classification: 'LSW',
      typeId: 'Lsw',
      manufacturer: '华为',
      version: 'V3.2',
      neOsVersion: 'V3.2',
      unifiedStatus: '0',
      ports: 2,
    });
    const v32b = builder.addDevice(NET, 'v32-b', {
      ...place,
      name: 'R-V32-SW-02',
      classification: 'LSW',
      typeId: 'Lsw',
      manufacturer: '华为',
      version: 'V3.2',
      neOsVersion: 'V3.2',
      unifiedStatus: '0',
      ports: 2,
    });
    builder.addLink(v32a, v32b, 'v32-link', { linkStatus: 0 });
    builder.addComponent('EnterpriseOpticalModule', v32a, 'opt-01', {
      vendorName: '华为',
      ifName: 'GigabitEthernet0/0/1',
    });

    // 017/018/026：10.136.% 机架服务器 + CPU + 光模块 + 告警
    const rack = builder.addDevice(SRV, 'rack-136', {
      ...place,
      name: 'R-机架服务器-136',
      classification: 'ne.category.server.rack',
      manufacturer: '华为',
      ipAddress: '10.136.80.10',
      unifiedStatus: '0',
    });
    builder.addComponent('PhysicalServerProcessor', rack, 'cpu-01', {
      name: 'R-CPU-01',
      manufacturer: 'Intel',
    });
    builder.addComponent('PhysicalServerOpticalModule', rack, 'opt-01', {
      vendorName: '华为',
    });
    builder.addAlarm(rack, {
      name: 'CPU 利用率过高',
      severity: 2,
      acked: 1,
      cleared: 0,
      occurOffsetMs: -2 * hour,
    });

    // 019：江州总部跨域风扇（网络 FAN 挂 Acc-SW-01，避免与 D5-029 的 Core-SW-01 FAN 反例叠车）
    builder.addComponent('EnterpriseSlot', shared.access, 'r-fan-01', {
      name: 'R-风扇插槽-01',
      slotNativeId: 'R-FAN-SLOT-01',
      functionType: 'FAN',
      unifiedHealthStatus: 1,
    });
    builder.addComponent('PhysicalServerFan', shared.servers[0], 'r-fan-01', {
      name: 'R-服务器风扇-01',
      unifiedHealthStatus: 1,
    });

    // 021：异常电源 → 父设备（网络 PWR + 服务器 PSU；健康非 0/1，样例种离线 8）
    builder.addComponent('EnterpriseSlot', v32a, 'r-pwr-01', {
      name: 'R-异常电源插槽-01',
      slotNativeId: 'R-PWR-SLOT-01',
      functionType: 'PWR',
      unifiedHealthStatus: 8,
    });
    builder.addComponent('PhysicalServerPSU', rack, 'r-psu-fault', {
      name: 'R-异常电源-01',
      ratedPower: 500,
      unifiedHealthStatus: 8,
    });

    // 022：今天「配置变更未保存」网络告警列表
    builder.addAlarm(v32a, {
      name: '配置变更未保存',
      severity: 3,
      acked: 1,
      cleared: 0,
      occurOffsetMs: -30 * 60000,
    });

    // 024：提示告警 SEVERITY=4 → 交换机列表（当前未清除）
    builder.addAlarm(v32b, {
      name: '设备温度过高',
      severity: 4,
      acked: 1,
      cleared: 0,
      occurOffsetMs: -20 * 60000,
    });

    // 027：澄川防火墙 + 接口 IP（ports 派生 EnterpriseNetworkLTP）
    builder.addDevice(NET, 'fw-01', {
      ...place,
      name: 'R-澄川防火墙-01',
      classification: 'ne.category.firewall',
      typeId: 'Firewall',
      manufacturer: '华为',
      unifiedStatus: '0',
      ports: 2,
    });

    // 030：状态异常交换机 + 服务器及其告警
    const abnSw = builder.addDevice(NET, 'abn-sw', {
      ...place,
      name: 'R-状态异常交换机-01',
      classification: 'LSW',
      typeId: 'Lsw',
      manufacturer: '华为',
      unifiedStatus: '2',
    });
    builder.addAlarm(abnSw, {
      name: '设备离线',
      severity: 2,
      acked: 1,
      cleared: 0,
      occurOffsetMs: -4 * hour,
    });
    const abnSrv = builder.addDevice(SRV, 'abn-srv', {
      ...place,
      name: 'R-状态异常服务器-01',
      classification: 'ne.category.server.rack',
      manufacturer: '华为',
      unifiedStatus: '2',
    });
    builder.addAlarm(abnSrv, {
      name: '服务器不可用',
      severity: 2,
      acked: 1,
      cleared: 0,
      occurOffsetMs: -3 * hour,
    });

    // 032：最近 30 天紧急告警 Top5 钉人群（每台至少 1 条紧急）
    for (let i = 1; i <= 5; i++) {
      const crit = builder.addDevice(NET, `crit-top-${i}`, {
        ...place,
        name: `R-紧急Top设备-0${i}`,
        classification: 'LSW',
        typeId: 'Lsw',
        manufacturer: '华为',
        unifiedStatus: '0',
      });
      for (let k = 0; k < i; k++) {
        builder.addAlarm(crit, {
          name: '光模块故障',
          severity: 1,
          acked: 1,
          cleared: k % 2,
          occurOffsetMs: -(k + 1) * 2 * 24 * hour - i * hour,
        });
      }
    }

    // 033：江州总部机框名称 + 运行状态
    builder.addComponent('EnterpriseFrame', v32a, 'r-frame-01', {
      name: 'R-江州总部机框-01',
      unifiedRunningStatus: 1,
    });

    // 035：未清除网络严重告警（SEVERITY=2）钉一条，避免背景波动
    builder.addAlarm(v32a, {
      name: 'CPU 利用率过高',
      severity: 2,
      acked: 1,
      cleared: 0,
      occurOffsetMs: -90 * 60000,
    });

    // 040：近 3 天多次 neContrlableRate>=99 的 OLT（近 7 天仍保持高值）
    const rate99 = builder.addDevice(PON, 'rate99-olt', {
      ...place,
      name: 'R-不可达99-OLT',
      classification: 'ne.category.olt',
      productName: 'MA5800',
      version: 'V3.2',
      neOsVersion: 'V3.2',
    });
    builder.overrideMetric(rate99, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => {
      if (t >= anchorMs - 3 * 24 * hour) return 99.5;
      if (t >= anchorMs - 7 * 24 * hour) return 88;
      return 12;
    });

    // 041：澄川客户下三告警名同时命中的服务器
    const triple = builder.addDevice(SRV, 'triple-alarm', {
      ...place,
      name: 'R-三告警服务器-01',
      classification: 'ne.category.server.rack',
      manufacturer: '华为',
      unifiedStatus: '0',
    });
    for (const [name, hours] of [
      ['虚拟化服务异常', 5],
      ['系统盘空间不足', 6],
      ['设备温度过高', 7],
    ]) {
      builder.addAlarm(triple, {
        name,
        severity: 2,
        acked: 1,
        cleared: 0,
        occurOffsetMs: -hours * hour,
      });
    }

    // 043：当前离线设备（网络域钉一台，保证离线快照非空）
    builder.addDevice(NET, 'offline-sw', {
      ...place,
      name: 'R-离线交换机-01',
      classification: 'LSW',
      typeId: 'Lsw',
      manufacturer: '华为',
      unifiedStatus: '1',
    });

    // 045：确保 Acc-SW-01（Core-SW-01 邻居）上有可计数告警
    builder.addAlarm(shared.access, {
      name: '管理通道不可达',
      severity: 2,
      acked: 1,
      cleared: 0,
      occurOffsetMs: -2 * hour,
    });
}

export function registerPromotedRWitnesses(w, sql, volId) {
  const promoted = PROMOTED_FROM_R20261207;
  const q = n => {
    const id = promoted[n];
    if (!id || !id.startsWith(`${volId}-`)) return null;
    return id;
  };
  const add = (n, ...args) => { const id = q(n); if (id) w.add(id, ...args); };
  const extra = (n, ...args) => { const id = q(n); if (id) w.extra(id, ...args); };
  const boundary = (n, ...args) => { const id = q(n); if (id) w.boundary(id, ...args); };


    const {
      component, hq, company, lastDay, recent, window, calendar, localDay, sqlTime, alarmFrom, sw, end,
    } = sql;
    const { todayStart, yesterdayStart } = calendar;
    const yesterdayMorning = calendar.atDayOffset(-1, 6, 30);
    const yesterdayAfternoon = calendar.atDayOffset(-1, 14, 30);
    const olt = "d.classification='ne.category.olt'";
    const unreachable = `FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id AND ${olt}`;
    const otherTenant = "d.tenantId IN (SELECT REL_TENANT_ID FROM V_TENANT WHERE TENANT_NAME='江南云栖数字科技有限公司')";
    const day = 24 * hour;
    const dailyRates = (start, where) => {
      const date = localDay('k.ts', start, end);
      return `SELECT d.id, ${date} AS date, AVG(k.neContrlableRate) AS rate
        ${unreachable} WHERE (${where}) AND ${window(start, end)} AND k.neContrlableRate IS NOT NULL
        GROUP BY d.id, ${date}`;
    };
    // 线上站点：契约枚举 Online 的库内线值为 Text "1"/"2"/…；shared 钉江州总部为 '1'
    const onlineSite = "s.SITE_TYPE IN ('1','2','4','8','16','32')";
    const v32 = "d.version='V3.2'";
    const osV32 = "d.neOsVersion='V3.2'";
    const rack136 = "d.classification='ne.category.server.rack' AND d.ipAddress LIKE '10.136.%'";
    const fw = "d.classification IN ('ne.category.firewall','FW')";

    // ref: D2-014 — 江州总部硬盘 <1T → IP
    add(1, `SELECT d.ipAddress FROM PhysicalServerDisk c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='江州总部') AND c.capacity >= 0 AND c.capacity < 1000000`);
    extra(1, `SELECT d.ipAddress FROM SYS_StorageDisk c JOIN ${STO} d ON c.parentResId=d.id WHERE d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='江州总部') AND CAST(c.totalCapacity AS INTEGER) BETWEEN 0 AND 999999`);

    add(2, `SELECT id, AVG(rate) AS rate FROM (${dailyRates(end - 7 * day, otherTenant)})
      GROUP BY id ORDER BY rate DESC, id LIMIT 5`, 5);

    const declining = `SELECT id, rate - LAST_VALUE(rate) OVER trend AS decline,
      ROW_NUMBER() OVER (PARTITION BY id ORDER BY date) AS first
      FROM (${dailyRates(end - 3 * day, "d.ipAddress LIKE '10.99.%'")})
      WINDOW trend AS (PARTITION BY id ORDER BY date ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)`;
    add(3, `SELECT id FROM (${declining}) WHERE first=1 AND decline>0 ORDER BY decline DESC, id LIMIT 5`);

    const completeHour = Math.floor(end / hour) * hour;
    const rxSamples = `SELECT k.resId, substr(k.ts, 1, 13) AS hour, k.ifHCInOctetsSpeed AS rate
      FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id
      WHERE ${hq} AND ${window(completeHour - day, completeHour)} AND k.ifHCInOctetsSpeed IS NOT NULL`;
    add(4, `WITH samples AS (${rxSamples}),
      ranked AS (SELECT resId, AVG(rate) AS mean FROM samples GROUP BY resId ORDER BY mean DESC, resId LIMIT 4)
      SELECT s.resId, s.hour, AVG(s.rate) FROM samples s JOIN ranked r USING (resId) GROUP BY s.resId, s.hour
      HAVING COUNT(s.rate)>0`, 24);
    extra(4, `SELECT resId FROM (${rxSamples}) GROUP BY resId`, 5);

    // ref: D2-018 — 昨天紧急告警 → 站点
    const alarmDevUnion = where => six.map(t =>
      `SELECT d.projectId ${alarmFrom(t)} WHERE ${where}`
    ).join(' UNION ALL ');
    add(5, `SELECT DISTINCT u.projectId FROM (${alarmDevUnion(`a.SEVERITY=1 AND a.OCCURUTC >= ${yesterdayStart} AND a.OCCURUTC < ${todayStart}`)}) u`, 3, 'ref: D2-018');

    const typeUnion = [
      [NET, '网络'], [SRV, '服务器'], [STO, '存储'], [FC, '存储'], [PON, 'PON'], [COL, '协作'],
    ].map(([table, type]) => `SELECT id, '${type}' AS type FROM ${table}
      ${table === PON ? "WHERE classification IN ('ne.category.olt','ne.category.onu')" : ''}`).join(' UNION ALL ');
    add(6, `SELECT type, COUNT(DISTINCT id) FROM (${typeUnion}) GROUP BY type`, 5);

    add(7, dailyRates(end - 7 * day, "d.nePatchVersion='SPH003'"), 2);

    const managementAlarm = `SELECT DISTINCT d.id ${alarmFrom(PON)} WHERE a.ALARMNAME='OLT 管理通道异常'`;
    add(8, `SELECT id, MAX(rate) FROM (${dailyRates(end - 30 * day, `d.id IN (${managementAlarm})`)})
      GROUP BY id`, 2);

    const modelRates = dailyRates(end - 30 * day, "d.productName='MA5800'");
    const topDays = `SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY rate DESC, date) AS rank FROM (${modelRates})
    ) WHERE rank<=3`;
    add(9, `SELECT id FROM (${topDays}) GROUP BY id HAVING COUNT(*)=3`, 4);

    const critical = `SELECT d.id ${alarmFrom(PON)} WHERE a.SEVERITY=1
      AND a.OCCURUTC >= ${calendar.atDayOffset(-6)} AND a.OCCURUTC < ${end}`;
    const selectedOlts = `${critical} GROUP BY d.id HAVING COUNT(DISTINCT a.CSN)>1`;
    add(10, dailyRates(calendar.atDayOffset(-2), `d.id IN (${selectedOlts})`), 2);
    extra(10, `SELECT id FROM (${selectedOlts}) WHERE id IN (
      SELECT id FROM ${PON} WHERE name='R-已清除紧急告警OLT')`);
    extra(10, `SELECT id FROM (${critical} GROUP BY d.id HAVING COUNT(DISTINCT a.CSN)=1)
      WHERE id IN (SELECT id FROM ${PON} WHERE name='D4-单紧急OLT-01')`);

    const latestPower = `WITH ranked AS (
      SELECT d.name, k.averagePower AS power, ROW_NUMBER() OVER (PARTITION BY k.resId ORDER BY k.ts DESC) AS rank
      FROM ServerDeviceKPI k JOIN ${SRV} d ON d.id=k.resId WHERE k.ts < ${sqlTime(end)}
    ) SELECT name, power FROM ranked WHERE rank=1`;
    add(11, `SELECT name FROM (${latestPower}) WHERE power>760`);
    extra(11, `SELECT name FROM (${latestPower}) WHERE name='R-Power-Above' AND power>760 AND power<800`);
    extra(11, `SELECT name FROM (${latestPower}) WHERE name='R-Power-Below' AND power<=760`);

    // ref: D6-015 — 最近 1 天功率最高 Top3（主见证：均值降序 LIMIT 3；空答/错列反例在 D6-015）
    const powerNames = `d.name IN ('D6-功率高-01','D6-功率中高-01','D6-功率中-01','D6-功率低-01')`;
    const powerAvg = `SELECT d.id AS id, d.name AS nm, AVG(k.systemPower) AS av FROM ServerDeviceKPI k JOIN ${SRV} d ON k.resId=d.id WHERE ${powerNames} AND ${lastDay} GROUP BY d.id`;
    add(12, `SELECT a.id FROM (${powerAvg}) a WHERE a.av IS NOT NULL ORDER BY a.av DESC, a.id ASC LIMIT 3`, 3, 'ref: D6-015');
    extra(12, `SELECT a.nm FROM (${powerAvg}) a WHERE a.av IS NOT NULL ORDER BY a.av DESC, a.id ASC LIMIT 3`);
    extra(12, `SELECT a.id FROM (${powerAvg}) a WHERE a.nm='D6-功率高-01' AND a.av > 920 AND a.av < 980`, 1, '错列对照：锁 systemPower 均值带');

    // ref: C3-021 — 异常链路设备去重（故障 2/3 ∪ 离线 4）
    add(13, 'SELECT x FROM (SELECT aNeResId x FROM EnterprisePhysicalLink WHERE linkStatus IN (2,3,4) UNION SELECT zNeResId FROM EnterprisePhysicalLink WHERE linkStatus IN (2,3,4))', 4, 'ref: C3-021');

    // ref: D2-013 — EnterpriseFrame-01 窗口 CPU max
    add(14, `SELECT k.cpuUsage FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id JOIN EnterpriseFrame f ON f.refParentNE=d.id WHERE f.name='EnterpriseFrame-01' AND ${window(yesterdayMorning, yesterdayAfternoon)}`);

    // 015 — 线上站点 + V3.2 网络设备上的链路（#12-4）
    add(15, `SELECT DISTINCT l.id FROM EnterprisePhysicalLink l JOIN ${NET} d ON l.aNeResId=d.id OR l.zNeResId=d.id JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE ${onlineSite} AND ${v32}`, 1, '#12-4');
    extra(15, `SELECT d.id FROM ${NET} d JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE ${onlineSite} AND ${v32} AND d.name LIKE 'R-V32-SW-%'`, 2);

    // 016 — 澄川 + V3.2 + linkStatus=0（#12-5；钉 R-V32 人群，避免背景 V3.2 正常链路使 CE 虚空通过）
    add(16, `SELECT DISTINCT l.id FROM EnterprisePhysicalLink l JOIN ${NET} d ON l.aNeResId=d.id OR l.zNeResId=d.id WHERE ${company} AND ${osV32} AND d.name LIKE 'R-V32-SW-%' AND l.linkStatus=0`, 1, '#12-5');

    // 017 — 10.136.% 机架服务器 CPU（#12-10）
    add(17, `SELECT c.id FROM PhysicalServerProcessor c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE ${rack136}`, 1, '#12-10');

    // 018 — 10.% 在线设备光模块（网络 + 服务器分列）
    add(18, `SELECT o.id FROM EnterpriseOpticalModule o JOIN ${NET} d ON o.neResId=d.id WHERE d.ipAddress LIKE '10.%' AND d.unifiedStatus='0'`, 1);
    extra(18, `SELECT o.id FROM PhysicalServerOpticalModule o JOIN ${SRV} d ON o.neResId=d.oriResId WHERE d.ipAddress LIKE '10.%' AND d.unifiedStatus='0'`, 1);

    // 019 — 江州总部风扇名称/状态（网络 FAN 插槽 + 服务器/存储风扇）
    add(19, `SELECT s.name, s.unifiedHealthStatus FROM EnterpriseSlot s JOIN ${NET} d ON s.refParentNE=d.id WHERE ${hq} AND s.functionType='FAN'`, 1);
    extra(19, `SELECT f.name, f.unifiedHealthStatus FROM PhysicalServerFan f JOIN ${SRV} d ON f.parentResId=d.oriResId WHERE ${hq}`, 1);
    extra(19, `SELECT f.name, f.runningStatus FROM SYS_Fan f JOIN ${STO} d ON f.parentResId=d.id WHERE ${hq}`, 1);

    // 020 — ref: C3-033 江州总部存储端口
    add(20, component('SYS_StoragePort', STO, 'id', hq), 1, 'ref: C3-033');

    // 021 — 异常电源所在设备列表（健康 NOT IN (0,1)；存储另或 runningStatus=28）
    const faultPsu = [
      `SELECT DISTINCT d.id FROM PhysicalServerPSU c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE c.unifiedHealthStatus NOT IN (0,1)`,
      `SELECT DISTINCT d.id FROM SYS_PowerSupply c JOIN ${STO} d ON c.parentResId=d.id WHERE c.runningStatus='28' OR c.unifiedHealthStatus NOT IN (0,1)`,
      `SELECT DISTINCT d.id FROM EnterpriseSlot c JOIN ${NET} d ON c.refParentNE=d.id WHERE c.functionType='PWR' AND c.unifiedHealthStatus NOT IN (0,1)`,
    ].join(' UNION ');
    add(21, faultPsu, 2);

    // 022 — 今天网络设备「配置变更未保存」告警列表
    if (end === todayStart) boundary(22, '客户端当地零点的当天窗口为空');
    else {
      add(22, `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE a.ALARMNAME='配置变更未保存' AND a.OCCURUTC >= ${todayStart} AND a.OCCURUTC < ${end}`, end - todayStart < hour ? 0 : 1);
    }

    // 023 — 澄川设备分类统计（题面无「在线」，不默认收窄）
    const companyTypes = [
      `SELECT d.classification AS type FROM ${NET} d WHERE ${company} AND d.classification IS NOT NULL`,
      `SELECT d.classification AS type FROM ${SRV} d WHERE ${company} AND d.classification IS NOT NULL`,
      `SELECT d.subClassName AS type FROM ${STO} d WHERE ${company} AND d.subClassName IS NOT NULL`,
      `SELECT d.classification AS type FROM ${PON} d WHERE ${company} AND d.classification IS NOT NULL`,
      `SELECT 'FcSwitch' AS type FROM ${FC} d WHERE ${company}`,
      `SELECT d.classification AS type FROM ${COL} d WHERE ${company} AND d.classification IS NOT NULL`,
    ].join(' UNION ALL ');
    add(23, `SELECT u.type FROM (${companyTypes}) u GROUP BY u.type`, 4, '#14 分类统计，是否仅在线须声明');

    // 024 — 当前提示告警 SEVERITY=4 的交换机列表
    add(24, `SELECT DISTINCT d.id FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE a.SEVERITY=4 AND a.CLEARED=0 AND ${sw}`, 1);

    // 025 — sn='1111111111112'：网络域单域命中；他域空命中对照（不声称六域合并已考满）
    add(25, `SELECT d.id, d.name, d.sn, d.ipAddress FROM ${NET} d WHERE d.sn='1111111111112'`);
    extra(25, `SELECT d.id FROM ${NET} d WHERE d.name='Acc-SW-01' AND d.sn='1111111111112'`);
    extra(25, `SELECT 1 WHERE (SELECT COUNT(*) FROM ${SRV} WHERE sn='1111111111112')=0 AND (SELECT COUNT(*) FROM ${STO} WHERE sn='1111111111112')=0`);

    // 026 — 10.136.% 机架服务器告警数量
    add(26, `SELECT a.CSN ${alarmFrom(SRV)} WHERE ${rack136}`, 1);

    // 027 — 澄川防火墙接口 IP
    add(27, `SELECT p.ipAddress FROM EnterpriseNetworkLTP p JOIN ${NET} d ON p.refParentNE=d.id WHERE ${company} AND ${fw} AND p.ipAddress IS NOT NULL AND p.ipAddress!=''`, 1);

    // 028 — 江州总部设备有界清单（ORDER BY + LIMIT）
    const hqInventory = [
      `SELECT d.name AS name, d.ipAddress AS ip, d.classification AS cls FROM ${NET} d WHERE ${hq}`,
      `SELECT d.name, d.ipAddress, d.classification FROM ${SRV} d WHERE ${hq}`,
      `SELECT d.name, d.ipAddress, d.subClassName FROM ${STO} d WHERE ${hq}`,
      `SELECT d.name, d.ipAddress, d.classification FROM ${PON} d WHERE ${hq}`,
      `SELECT d.name, d.ipAddress, 'FcSwitch' FROM ${FC} d WHERE ${hq}`,
      `SELECT d.name, d.ipAddress, d.classification FROM ${COL} d WHERE ${hq}`,
    ].join(' UNION ALL ');
    add(28, `SELECT 1 FROM (SELECT COUNT(*) AS n FROM (${hqInventory})) WHERE n BETWEEN 10 AND 500`);

    // 029 — 在线网络设备接口接收速率趋势（#21-1；当前在线，不钉站点）
    const rxOnline = `SELECT k.resId, substr(k.ts, 1, 13) AS hour, k.ifHCInOctetsSpeed AS rate
      FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id
      WHERE d.unifiedStatus='0' AND ${window(completeHour - day, completeHour)} AND k.ifHCInOctetsSpeed IS NOT NULL`;
    add(29, `WITH samples AS (${rxOnline}),
      ranked AS (SELECT resId, AVG(rate) AS mean FROM samples GROUP BY resId ORDER BY mean DESC, resId LIMIT 4)
      SELECT s.resId, s.hour, AVG(s.rate) FROM samples s JOIN ranked r USING (resId) GROUP BY s.resId, s.hour
      HAVING COUNT(s.rate)>0`, 24, '#21-1');
    extra(29, `SELECT resId FROM (${rxOnline}) GROUP BY resId`, 5);

    // 030 — 状态异常交换机∪服务器的告警列表（#21-2）
    const abnSw = `${sw} AND d.unifiedStatus='2'`;
    const abnSrv = "d.unifiedStatus='2'";
    add(30, `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${abnSw}`, 1, '#21-2');
    extra(30, `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${SRV} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${abnSrv}`, 1);

    // 031 — 网络设备正常电源数量（#21-3）
    add(31, `SELECT c.id FROM EnterpriseSlot c WHERE c.functionType='PWR' AND c.unifiedHealthStatus=1`, 1, '#21-3');

    // 032 — 最近 30 天紧急告警 Top5（#21-6）
    const crit30 = six.map(t =>
      `SELECT d.id AS id, COUNT(DISTINCT a.CSN) AS cnt ${alarmFrom(t)}
        WHERE a.SEVERITY=1 AND a.OCCURUTC >= ${end - 30 * day} AND a.OCCURUTC < ${end}
        GROUP BY d.id`
    ).join(' UNION ALL ');
    add(32, `SELECT id FROM (${crit30}) ORDER BY cnt DESC, id ASC LIMIT 5`, 5, '#21-6');
    extra(32, `SELECT id FROM (${crit30}) WHERE id IN (SELECT id FROM ${NET} WHERE name LIKE 'R-紧急Top设备-%')`, 5);

    // 033 — 江州总部机框名称与运行状态（#21-11）
    add(33, `SELECT f.name, f.unifiedRunningStatus FROM EnterpriseFrame f JOIN ${NET} d ON f.refParentNE=d.id WHERE ${hq} AND f.name IS NOT NULL`, 1, '#21-11');
    extra(33, `SELECT f.name FROM EnterpriseFrame f WHERE f.name='R-江州总部机框-01' AND f.unifiedRunningStatus=1`);

    // 034 — 澄川客户网络设备告警列表（#21-14）
    add(34, `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${company}`, 1, '#21-14');

    // 035 — 当前未清除网络设备严重告警数量（#21-16）
    add(35, `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE a.SEVERITY=2 AND a.CLEARED=0`, 1, '#21-16');

    // 036 — 闪存存储设备列表（#21-21）
    add(36, `SELECT d.id FROM ${STO} d WHERE d.subClassName='EnterpriseStorage'`, 1, '#21-21');

    // 037 — 最近 7 天产生的严重告警列表（#21-23；含已清除）
    add(37, `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.SEVERITY=2 AND a.OCCURUTC >= ${end - 7 * day} AND a.OCCURUTC < ${end}`, 3, '#21-23');
    extra(37, `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.SEVERITY=2 AND a.CLEARED=1 AND a.OCCURUTC >= ${end - 7 * day} AND a.OCCURUTC < ${end}`, 1);

    // 038 — #21-25 口语「10网段设备」；本卷声明网络设备（近 D2-021，不绑同文）
    add(38, `SELECT a.SEVERITY, COUNT(*) AS cnt FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE d.ipAddress LIKE '10.%' AND a.CLEARED=0 GROUP BY a.SEVERITY`, 3, '#21-25 口语设备；声明网络域');

    // 039 — ref: D6-013 清除类别 HAVING COUNT(*)>2
    add(39, `SELECT a.CLEARCATEGORY FROM T_CURRENT_ALARM a GROUP BY a.CLEARCATEGORY HAVING COUNT(*)>2`, 2, 'ref: D6-013');

    // 040 — 近 3 天 rate>=99 次数>1 的 OLT → 近 7 天 MAX(rate)
    const rateHits = `SELECT d.id ${unreachable} WHERE k.neContrlableRate >= 99 AND ${window(end - 3 * day, end)} GROUP BY d.id HAVING COUNT(*)>1`;
    add(40, `SELECT d.id, MAX(k.neContrlableRate) AS mx ${unreachable} WHERE d.id IN (${rateHits}) AND ${window(end - 7 * day, end)} GROUP BY d.id`, 1, '#24-9');
    extra(40, `SELECT d.id FROM ${PON} d WHERE d.name='R-不可达99-OLT' AND d.id IN (${rateHits})`);

    // 041 — 澄川客户三告警名交集设备台数
    const alarmNames = "('虚拟化服务异常','系统盘空间不足','设备温度过高')";
    const tripleIds = `SELECT a.MEDN AS id FROM T_CURRENT_ALARM a
      WHERE a.ALARMNAME IN ${alarmNames} AND a.TENANTID IN (SELECT REL_TENANT_ID FROM V_TENANT WHERE TENANT_NAME='江州市澄川精密制造有限公司')
      GROUP BY a.MEDN HAVING COUNT(DISTINCT a.ALARMNAME)=3`;
    add(41, `SELECT id FROM (${tripleIds})`, 1, '#24-10');
    extra(41, `SELECT d.id FROM ${SRV} d WHERE d.name='R-三告警服务器-01' AND d.id IN (${tripleIds})`);

    // 042 — 近 30 天不可达比率最大的 OLT → version
    add(42, `SELECT d.version FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id
      WHERE ${olt} AND k.neContrlableRate IS NOT NULL AND ${window(end - 30 * day, end)}
      ORDER BY k.neContrlableRate DESC, d.id ASC LIMIT 1`, 1, '#24-13');

    // 043 — 当前离线设备台数（本卷声明六域；离线档 1/3）
    const offlineUnion = six.map(t =>
      `SELECT d.id FROM ${t} d WHERE d.unifiedStatus IN ('1','3')`
    ).join(' UNION ALL ');
    add(43, `SELECT id FROM (${offlineUnion})`, 1, '#24-21 声明六域');
    extra(43, `SELECT d.id FROM ${NET} d WHERE d.name='R-离线交换机-01' AND d.unifiedStatus='1'`);

    // 044 — 厂商华为 × 当前未清除告警条数（协作域无 manufacturer，声明 NET/SRV/STO/PON/FC）
    const huaweiAlarms = [NET, SRV, STO, PON, FC].map(t =>
      `SELECT a.CSN ${alarmFrom(t)} WHERE d.manufacturer='华为' AND a.CLEARED=0`
    ).join(' UNION ALL ');
    add(44, `SELECT CSN FROM (${huaweiAlarms})`, 1, '#24-22 五域；协作无 manufacturer');

    // 045 — 与 Core-SW-01 相连的交换机上的告警
    const corePeers = `SELECT CASE WHEN l.aNeResId=c.id THEN l.zNeResId ELSE l.aNeResId END AS peer
      FROM EnterprisePhysicalLink l JOIN ${NET} c ON c.name='Core-SW-01' AND (l.aNeResId=c.id OR l.zNeResId=c.id)`;
    add(45, `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn)
      WHERE d.typeId='Lsw' AND d.id IN (${corePeers})`, 1, '#24-23');
    extra(45, `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn)
      WHERE d.name='Acc-SW-01' AND d.id IN (${corePeers})`, 1);

    // 046 — ref: D1-027 硬盘健康正常存储 × 昨天告警
    add(46, `SELECT a.CSN ${alarmFrom(STO)} JOIN SYS_StorageDisk c ON c.parentResId=d.id WHERE c.unifiedHealthStatus=1 AND d.name='D1-存储-01' AND a.OCCURUTC >= ${yesterdayStart} AND a.OCCURUTC < ${todayStart}`, 1, 'ref: D1-027');

    // 047 — 昨天 06:30–14:30 平均 CPU Top1 网络设备
    add(47, `SELECT d.id, AVG(k.cpuUsage) AS avgcpu FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id
      WHERE k.cpuUsage IS NOT NULL AND ${window(yesterdayMorning, yesterdayAfternoon)}
      GROUP BY d.id ORDER BY avgcpu DESC, d.id ASC LIMIT 1`, 1, '#24-26');

    // 048 — 服务器数量 + 存储数量
    add(48, `SELECT (SELECT COUNT(*) FROM ${SRV}) + (SELECT COUNT(*) FROM ${STO}) AS n`, 1, '#24-27 存储不含 FC');

    // 049 — 最近 30 天 Core-SW-01 CPU 利用率趋势
    add(49, `SELECT k.ts, k.cpuUsage FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id
      WHERE d.name='Core-SW-01' AND k.cpuUsage IS NOT NULL AND ${window(end - 30 * day, end)}`, 24, '#24-28');

    // 050 — ref: D5-016 交换机当前告警零填充
    add(50, `SELECT d.id FROM ${NET} d WHERE d.name='D5-零告警交换机-01' AND ${sw} AND NOT EXISTS (SELECT 1 FROM T_CURRENT_ALARM a WHERE (a.MEDN=d.id OR a.MEDN=d.sn) AND a.CLEARED=0)`, 1, 'ref: D5-016');
    extra(50, `SELECT d.id FROM ${NET} d JOIN T_CURRENT_ALARM a ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE d.name='D5-有告警交换机-01' AND a.CLEARED=0 GROUP BY d.id`);
    extra(50, `SELECT d.id FROM ${NET} d JOIN T_CURRENT_ALARM a ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${sw} AND a.CLEARED=0 GROUP BY d.id`);

    // 051 — ref: D5-032 异常物理链路按站点计数
    const linkEnds = `(SELECT id, projectId FROM ${NET} UNION ALL SELECT id, projectId FROM ${SRV} UNION ALL SELECT id, projectId FROM ${STO} UNION ALL SELECT id, projectId FROM ${PON} UNION ALL SELECT id, projectId FROM ${FC})`;
    add(51, `SELECT s.NAME, COUNT(DISTINCT l.id) AS n FROM EnterprisePhysicalLink l JOIN ${linkEnds} d ON (l.aNeResId=d.id OR l.zNeResId=d.id) JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE l.linkStatus IN (2,3,4) GROUP BY s.SITE_ID, s.NAME`, 1, 'ref: D5-032');

    // 052 — ref: D4-033 Core-SW-01 GigabitEthernet0/0/1 近 7 天 ifOutBandRate
    add(52, `SELECT k.ts, k.ifOutBandRate FROM NetworkDeviceInterfaceKPI k JOIN EnterpriseNetworkLTP p ON k.resId=p.id JOIN ${NET} d ON p.refParentNE=d.id WHERE d.name='Core-SW-01' AND p.name='GigabitEthernet0/0/1' AND k.ifOutBandRate IS NOT NULL AND ${window(end - 7 * day, end)}`, 24, 'ref: D4-033');

    // 053 — 昨天 06:30–14:30 接收速率 Top10 端口
    add(53, `SELECT k.resId, AVG(k.ifHCInOctetsSpeed) AS rx FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE k.ifHCInOctetsSpeed IS NOT NULL AND ${window(yesterdayMorning, yesterdayAfternoon)} GROUP BY k.resId ORDER BY rx DESC, k.resId ASC LIMIT 10`, 10, 'ref: D6-008');

    // 054 — ref: D6-016 昨天窗口各网络设备在线率降序
    add(54, `SELECT d.id, AVG(k.onlineRate) AS rate FROM DeviceOnlineKPI k JOIN ${NET} d ON k.resId=d.id WHERE k.onlineRate IS NOT NULL AND ${window(yesterdayMorning, yesterdayAfternoon)} GROUP BY d.id ORDER BY rate DESC, d.id ASC`, 5, 'ref: D6-016');
    extra(54, `SELECT d.id FROM ${NET} d WHERE NOT EXISTS (SELECT 1 FROM DeviceOnlineKPI k WHERE k.resId=d.id AND k.onlineRate IS NOT NULL AND ${window(yesterdayMorning, yesterdayAfternoon)})`, 1);

    // 055 — ref: D5-033 两客户有告警网络交换机只报台数
    const twoTenantAlarmLsw = `SELECT d.id FROM ${NET} d JOIN V_TENANT t ON d.tenantId=t.REL_TENANT_ID
      WHERE t.TENANT_NAME IN ('江州市澄川精密制造有限公司','江南云栖数字科技有限公司')
        AND ${sw}
        AND EXISTS (SELECT 1 FROM T_CURRENT_ALARM a WHERE (a.MEDN=d.id OR a.MEDN=d.sn) AND a.CLEARED=0)`;
    add(55, twoTenantAlarmLsw, 2, 'ref: D5-033');
    extra(55, `SELECT d.id FROM ${NET} d WHERE d.name='D5-有告警交换机-云栖-01' AND ${sw}
      AND EXISTS (SELECT 1 FROM T_CURRENT_ALARM a WHERE (a.MEDN=d.id OR a.MEDN=d.sn) AND a.CLEARED=0)`, 1);

    // 056 — ref: D5-034 江州总部跨域设备台数
    const hqDeviceUnion = [
      `SELECT d.id FROM ${NET} d WHERE ${hq}`,
      `SELECT d.id FROM ${SRV} d WHERE ${hq}`,
      `SELECT d.id FROM ${STO} d WHERE ${hq}`,
      `SELECT d.id FROM ${FC} d WHERE ${hq}`,
      `SELECT d.id FROM ${PON} d WHERE ${hq}`,
    ].join(' UNION ALL ');
    add(56, `SELECT u.id FROM (${hqDeviceUnion}) u`, 5, 'ref: D5-034');
}

export const promotedRCounterexamples = [
  {
    questionId: 'D5-035',
    checkIndex: 0,
    sql: `UPDATE EnterprisePhysicalLink SET linkStatus=1 WHERE aNeName LIKE 'R-V32-SW-%' OR zNeName LIKE 'R-V32-SW-%'`,
    sharedFixture: false,
  },
  {
    questionId: 'D1-038',
    checkIndex: 0,
    sql: `UPDATE ${NET} SET sn='R-SN-GONE' WHERE sn='1111111111112'`,
    sharedFixture: true,
  },
];
