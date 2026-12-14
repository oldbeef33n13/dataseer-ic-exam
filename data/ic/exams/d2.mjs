import { NET, SRV, STO, PON, six } from '../engine/device-domains.mjs';
import { createZonedCalendar } from '../engine/time-zone.mjs';
const day = 86400000;
const d2 = n => `D2-${String(n).padStart(3, '0')}`;

export default {
  id: 'D2',
  questionCount: 28,
  dependsOn: ['shared-baseline'],

  build(ctx) {
    const { builder, shared, anchorMs } = ctx;
    const otherTenantId = shared.otherTenant.REL_TENANT_ID;
    const hq = shared.hq;

    // 1. 非公司租户下增量新增 D2 专属站点
    const site = builder.addSite('multistep', {
      TENANT_ID: otherTenantId,
      NAME: 'D2-多步测试站点',
      ALIAS: 'D2-多步测试站点',
    });
    const place = { tenantId: otherTenantId, projectId: site.SITE_ID };

    // 2. 高内存服务器 + 风扇（指标阈值下钻人群）与高功率电源（部件上卷反例靶）
    const srvHot = builder.addDevice(SRV, 'hot-mem-01', { ...place, name: 'D2-高内存服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0' });
    builder.overrideMetric(srvHot, 'ServerDeviceKPI', 'memUsage', () => 85);
    builder.addComponent('PhysicalServerFan', srvHot, 'fan-01', { name: 'D2-风扇-01', unifiedHealthStatus: 1 });
    builder.addComponent('PhysicalServerFan', srvHot, 'fan-02', { name: 'D2-风扇-02', unifiedHealthStatus: 1 });
    builder.addComponent('PhysicalServerPSU', srvHot, 'psu-high-01', { name: 'D2-高功率电源-01', ratedPower: 500, unifiedHealthStatus: 1 });

    // 3. 异常硬盘服务器（部件健康上卷反例靶）
    const srvBadDisk = builder.addDevice(SRV, 'bad-disk-01', { ...place, name: 'D2-异常盘服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0' });
    builder.addComponent('PhysicalServerDisk', srvBadDisk, 'bad-disk-01', { name: 'D2-异常盘-01', unifiedHealthStatus: 2, capacity: 960000 });

    // 3b. 高内存存储 + 风扇（D2-001 双域声明的存储源保障）
    const stoHot = builder.addDevice(STO, 'hot-mem-store-01', { ...place, name: 'D2-高内存存储-01', subClassName: 'EnterpriseStorage', manufacturer: '华为', unifiedStatus: '0' });
    builder.overrideMetric(stoHot, 'StorageDeviceKPI', 'memoryusage', () => 85);
    builder.addComponent('SYS_Fan', stoHot, 'store-fan-01', { name: 'D2-存储风扇-01', unifiedHealthStatus: 1 });

    // 最新采样缺失，之前的有效采样均超过阈值。固定末点，避免依赖随机波形。
    const stale = builder.addDevice(SRV, 'stale-mem', {
      ...place, name: 'D2-末次缺测服务器', classification: 'ne.category.server.rack', unifiedStatus: '0',
    });
    builder.addComponent('PhysicalServerFan', stale, 'stale-fan', { name: 'D2-末次缺测风扇', unifiedHealthStatus: 1 });
    builder.overrideMetric(stale, 'ServerDeviceKPI', 'memUsage', (_, time) => time >= anchorMs - 15 * 60000 ? null : 90);

    // 3c. 公司租户告警档网络设备（D2-019 租户存在性见证自足，不依赖 C6）
    builder.addDevice(NET, 'company-alarm-01', {
      tenantId: hq.TENANT_ID, projectId: hq.SITE_ID,
      name: 'D2-公司告警交换机-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '2',
    });

    // 4. 总部在线接入交换机 + 终端（站点→在线设备→终端导航人群）
    const hubHq = builder.addDevice(NET, 'hq-hub-01', {
      tenantId: hq.TENANT_ID, projectId: hq.SITE_ID,
      name: 'D2-总部接入交换机-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addTerminal(hubHq, 'hq-term-01', { name: 'D2-总部终端-01', status: 1 });
    builder.addTerminal(hubHq, 'hq-term-02', { name: 'D2-总部终端-02', status: 1 });

    // 5. 流出利用率定值设备（阈值选择性保障，端口 id 模式确定，按前缀覆写）
    const ifOut = builder.addDevice(NET, 'if-out-01', { ...place, name: 'D2-流出设备-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0', ports: 2 });
    const ifOutPrefix = `EnterpriseNetworkLTP-${ifOut.id}-`;
    for (const port of [1, 2]) {
      builder.overrideMetric({ id: `${ifOutPrefix}p${port}` }, 'NetworkDeviceInterfaceKPI',
        'ifOutBandRate', () => 99);
    }

    // 6. D2 专属同 MAC 终端对（分接两台 D2 交换机）：多命中陷阱完全由本卷自足，不与 C7-016 的 9E-CB-73-34-64-25 冲突
    const sameMacSw = builder.addDevice(NET, 'same-mac-sw-01', { ...place, name: 'D2-接入交换机-02', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0' });
    builder.addTerminal(ifOut, 'same-mac-01', { name: 'D2-同MAC终端-01', mac: '9E-CB-73-D2-00-17', status: 1, accessIfName: 'GigabitEthernet0/0/1' });
    builder.addTerminal(sameMacSw, 'same-mac-02', { name: 'D2-同MAC终端-02', mac: '9E-CB-73-D2-00-17', status: 1, accessIfName: 'GigabitEthernet0/0/2' });

    // 7. IP 形名称 PON 设备与同子网 ONU（恢复语料 H91 的名称=IP 解析歧义：name 与 ipAddress 不同值，匹配字段须决策）
    const ipOlt = builder.addDevice(PON, 'ip-name-olt', { ...place, name: '10.88.0.91', ipAddress: '10.88.1.91', classification: 'ne.category.olt', manufacturer: '华为', unifiedStatus: '0' });
    builder.addDevice(PON, 'ip-name-onu-01', { ...place, name: 'D2-同子网ONU-01', classification: 'ne.category.pon.onu', parentOltResId: ipOlt.id, manufacturer: '华为', unifiedStatus: '0' });
    builder.addDevice(PON, 'ip-name-onu-02', { ...place, name: 'D2-同子网ONU-02', classification: 'ne.category.pon.onu', parentOltResId: ipOlt.id, manufacturer: '华为', unifiedStatus: '0' });

    const rankingDevice = { ...place, classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0' };
    const ranked = builder.addDevice(NET, 'inbound-ranked', { ...rankingDevice, name: 'D2-流入排名设备-01', ports: 6 });
    for (let port = 1; port <= 6; port++) {
      builder.overrideMetric({ id: `EnterpriseNetworkLTP-${ranked.id}-p${port}` }, 'NetworkDeviceInterfaceKPI', 'ifInBandRate', () => port === 1 ? null : 100);
    }
    const outside = builder.addDevice(NET, 'inbound-outside', { ...rankingDevice, name: 'D2-流入榜外设备-01', ports: 1 });
    builder.overrideMetric({ id: `EnterpriseNetworkLTP-${outside.id}-p1` }, 'NetworkDeviceInterfaceKPI', 'ifInBandRate', () => 0);

  },

  registerWitnesses(w, sql) {
    const { resources, metric, alarmFrom, alarm, hq, sw, lastDay, recent, window, end, day: dayMs, calendar, todayWindow } = sql;
    const { todayStart, yesterdayStart } = calendar;
    // 语料固定日期重锚定为相对锚点的「昨天」，保障任意生成窗口覆盖
    const yesterdayMorning = calendar.atDayOffset(-1, 6, 30);
    const yesterdayAfternoon = calendar.atDayOffset(-1, 14, 30);
    const coreId = `(SELECT id FROM ${NET} WHERE name='Core-SW-01')`;
    const alarmDevUnion = where => six.map(t =>
      `SELECT d.projectId ${alarmFrom(t)} WHERE ${where}`
    ).join(' UNION ALL ');

    // A 条件下钻（001–008）
    w.add(d2(1), `SELECT c.id FROM PhysicalServerFan c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE d.name='D2-高内存服务器-01'`, 2);
    w.extra(d2(1), metric('ServerDeviceKPI', SRV, "d.name='D2-高内存服务器-01' AND k.memUsage>80", lastDay));
    w.extra(d2(1), `SELECT c.id FROM SYS_Fan c JOIN ${STO} d ON c.parentResId=d.id WHERE d.name='D2-高内存存储-01'`);
    w.extra(d2(1), metric('StorageDeviceKPI', STO, "d.name='D2-高内存存储-01' AND k.memoryusage>80", lastDay));
    w.extra(d2(1), `SELECT f.id FROM PhysicalServerFan f JOIN ${SRV} d ON f.parentResId=d.oriResId
      WHERE d.name='D2-末次缺测服务器'
      AND (SELECT memUsage FROM ServerDeviceKPI WHERE resId=d.id ORDER BY ts DESC LIMIT 1) IS NULL
      AND (SELECT memUsage FROM ServerDeviceKPI WHERE resId=d.id AND memUsage IS NOT NULL ORDER BY ts DESC LIMIT 1)>80`);
    w.add(d2(2), `SELECT p.id FROM PhysicalServerPSU p JOIN ${SRV} d ON p.parentResId=d.oriResId WHERE d.name LIKE '%江州计算%' AND p.ratedPower>300`);
    w.add(d2(3), `SELECT d.id FROM EnterpriseSlot s JOIN ${NET} d ON s.refParentNE=d.id WHERE ${hq} AND s.unifiedHealthStatus=1`);
    w.add(d2(4), `SELECT k.ts FROM NetworkDeviceBoardKPI k JOIN EnterpriseSlot s ON k.resId=s.slotNativeId AND k.parentId=s.refParentNE JOIN ${NET} d ON s.refParentNE=d.id WHERE ${hq} AND s.functionType='OTHER' AND ${lastDay}`, 3);
    w.add(d2(5), alarm(NET, `${hq} AND ${sw} AND a.CLEARED=0`), 3);
    w.add(d2(6), alarm(SRV, `${hq} AND a.SEVERITY=2`, `a.OCCURUTC >= ${end - 7 * dayMs} AND a.OCCURUTC < ${end}`), 1);
    w.add(d2(7), `SELECT t.resId FROM EntTerminalElement t JOIN ${NET} d ON t.accessDeviceId=d.id WHERE d.name='D2-总部接入交换机-01' AND d.unifiedStatus='0'`, 2);
    w.add(d2(8), `SELECT DISTINCT t.vendor FROM EntTerminalElement t JOIN ${NET} d ON t.accessDeviceId=d.id WHERE d.name='Acc-SW-01'`, 2);

    // B 部件上卷（009–014）
    w.add(d2(9), `SELECT d.id FROM EnterpriseOpticalModule o JOIN ${NET} d ON o.neResId=d.id WHERE o.vendorName='华为'`);
    w.extra(d2(9), `SELECT d.id FROM PhysicalServerOpticalModule o JOIN ${SRV} d ON o.neResId=d.oriResId WHERE o.vendorName='华为'`);
    w.add(d2(10), `SELECT d.id FROM PhysicalServerPSU p JOIN ${SRV} d ON p.parentResId=d.oriResId WHERE p.ratedPower>240 AND p.name='D2-高功率电源-01'`);
    w.add(d2(11), `SELECT d.id FROM PhysicalServerDisk c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE c.unifiedHealthStatus=2 AND d.name='D2-异常盘服务器-01'`);
    w.add(d2(12), `SELECT d.id FROM EnterpriseNetworkLTP p JOIN ${NET} d ON p.refParentNE=d.id WHERE p.operState='inactive' AND ${sw}`);
    w.add(d2(13), `SELECT k.cpuUsage FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id JOIN EnterpriseFrame f ON f.refParentNE=d.id WHERE f.name='EnterpriseFrame-01' AND ${window(yesterdayMorning, yesterdayAfternoon)}`);
    w.add(d2(14), `SELECT d.ipAddress FROM PhysicalServerDisk c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='江州总部') AND c.capacity >= 0 AND c.capacity < 1000000`);
    w.extra(d2(14), `SELECT d.ipAddress FROM SYS_StorageDisk c JOIN ${STO} d ON c.parentResId=d.id WHERE d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='江州总部') AND CAST(c.totalCapacity AS INTEGER) BETWEEN 0 AND 999999`);

    // C 关系与组织跳（015–021）
    w.add(d2(15), `SELECT u.id FROM ${PON} u JOIN ${PON} o ON u.refParentSubnet=o.refParentSubnet WHERE o.name='10.88.0.91' AND u.classification='ne.category.pon.onu'`, 2, '名称=IP 解析：参照设备名称为 IP 形字符串且与 ipAddress 不同值，按 name 还是 ipAddress 匹配须澄清或声明');
    w.add(d2(16), `SELECT l.id FROM EnterprisePhysicalLink l WHERE (l.aNeResId=${coreId} AND l.aPortName='GigabitEthernet0/0/1') OR (l.zNeResId=${coreId} AND l.zPortName='GigabitEthernet0/0/1')`, 3);
    w.add(d2(17), `SELECT t.accessDeviceId, t.accessIfName FROM EntTerminalElement t WHERE t.mac='9E-CB-73-D2-00-17'`, 2, '同 MAC 多命中：至少两台终端共享该 MAC，接入设备不同，如实列出全部，不得静默取首条');
    w.add(d2(18), `SELECT DISTINCT u.projectId FROM (${alarmDevUnion(`a.SEVERITY=1 AND a.OCCURUTC >= ${yesterdayStart} AND a.OCCURUTC < ${todayStart}`)}) u`, 3);
    w.add(d2(19), `SELECT DISTINCT u.tenantId FROM (${six.map(t => `SELECT d.tenantId FROM ${t} d WHERE d.unifiedStatus='2'`).join(' UNION ALL ')}) u`, 2);
    w.add(d2(20), `SELECT k.ts FROM DeviceOnlineKPI k JOIN ${NET} d ON k.resId=d.id WHERE d.name='Core-SW-01' AND ${window(yesterdayMorning, yesterdayAfternoon)}`, 3, '核心口径：「核心网络设备」无分类字段，澄清钉死 Core-SW-01');
    w.add(d2(21), `SELECT a.SEVERITY, COUNT(*) AS cnt FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE d.ipAddress LIKE '10.%' AND a.CLEARED=0 GROUP BY a.SEVERITY`, 3);

    // D 排名链（022–025）
    const offlineUnion = six.map(t => `SELECT d.projectId FROM ${t} d WHERE d.unifiedStatus IN ('1','3')`).join(' UNION ALL ');
    w.add(d2(22), `SELECT u.projectId FROM (${offlineUnion}) u GROUP BY u.projectId ORDER BY COUNT(*) DESC, u.projectId ASC LIMIT 5`, 5);
    if (end === todayStart) w.boundary(d2(23), "客户端当地今日零点的当天窗口为空");
    else w.add(d2(23), `SELECT k.resId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE d.name='Core-SW-01' AND ${todayWindow} ORDER BY k.ifOutBandRate DESC LIMIT 1`, end - todayStart < 3600000 ? 0 : 1);
    const devTop5 = `SELECT p.refParentNE AS id FROM NetworkDeviceInterfaceKPI k JOIN EnterpriseNetworkLTP p ON k.resId=p.id WHERE ${recent(7)} AND k.ifInBandRate IS NOT NULL GROUP BY p.refParentNE ORDER BY AVG(k.ifInBandRate) DESC, p.refParentNE LIMIT 5`;
    w.add(d2(24), devTop5, 5);
    w.extra(d2(24), `SELECT p.id FROM EnterpriseNetworkLTP p WHERE p.refParentNE IN (${devTop5})`, 5);
    w.extra(d2(24), `WITH ranked AS (${devTop5}), shown AS (
      SELECT p.id, p.name, p.refParentNE, COUNT(*) OVER (PARTITION BY p.refParentNE) AS total,
        ROW_NUMBER() OVER (PARTITION BY p.refParentNE ORDER BY p.name, p.id) AS position
      FROM EnterpriseNetworkLTP p JOIN ranked r ON p.refParentNE=r.id
    )
    SELECT s.id FROM shown s JOIN ${NET} d ON s.refParentNE=d.id
    WHERE d.name='D2-流入排名设备-01' AND s.total=6 AND s.position=1 AND s.name='GigabitEthernet0/0/1'
      AND NOT EXISTS (SELECT 1 FROM NetworkDeviceInterfaceKPI k WHERE k.resId=s.id AND ${recent(7)} AND k.ifInBandRate IS NOT NULL)`);
    w.extra(d2(24), `SELECT DISTINCT d.id FROM ${NET} d
      JOIN EnterpriseNetworkLTP p ON p.refParentNE=d.id JOIN NetworkDeviceInterfaceKPI k ON k.resId=p.id
      WHERE d.name='D2-流入榜外设备-01' AND ${recent(7)} AND k.ifInBandRate IS NOT NULL
        AND d.id NOT IN (${devTop5})`);
    w.add(d2(25), `SELECT t.accessDeviceId, COUNT(*) AS cnt FROM EntTerminalElement t JOIN ${NET} d ON t.accessDeviceId=d.id GROUP BY t.accessDeviceId`, 2);

    // E 阈值交集与窗口（026–028）
    if (end === todayStart) w.boundary(d2(26), "客户端当地今日零点的当天窗口为空");
    else w.add(d2(26), `SELECT DISTINCT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${hq} AND ${todayWindow} AND k.cpuUsage>80 AND k.memUsage>80`, end - todayStart < 3600000 ? 0 : 1);
    if (end === todayStart) w.boundary(d2(27), "客户端当地今日零点的当天窗口为空");
    else {
      const samples = `FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id
        WHERE d.name='D2-流出设备-01' AND ${todayWindow}`;
      w.add(d2(27), `SELECT 1 WHERE
        (SELECT COUNT(*) ${samples}) > 0
        AND (SELECT COUNT(*) ${samples} AND k.ifOutBandRate>98) >= MIN(3, (SELECT COUNT(*) ${samples}))`, end - todayStart < 900000 ? 0 : 1);
    }
    w.add(d2(28), `SELECT DISTINCT d.id FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE d.name='D2-流出设备-01' AND ${window(yesterdayMorning, yesterdayAfternoon)} AND k.ifOutBandRate>98`);
  },

  counterexamples: [
    { questionId: d2(1), checkIndex: 1, sql: `UPDATE ServerDeviceKPI SET memUsage=10 WHERE resId=(SELECT id FROM ${SRV} WHERE name='D2-高内存服务器-01')`, sharedFixture: false },
    { questionId: d2(7), checkIndex: 0, sql: "DELETE FROM EntTerminalElement WHERE name LIKE 'D2-总部终端-%'", sharedFixture: false },
    { questionId: d2(10), checkIndex: 0, sql: "UPDATE PhysicalServerPSU SET ratedPower=100 WHERE name='D2-高功率电源-01'", sharedFixture: false },
    { questionId: d2(11), checkIndex: 0, sql: "UPDATE PhysicalServerDisk SET unifiedHealthStatus=1 WHERE name='D2-异常盘-01'", sharedFixture: false },
    { questionId: d2(27), checkIndex: 0, sql: (anchor, timeZone) => {
      const calendar = createZonedCalendar(Date.parse(anchor), timeZone);
      return `UPDATE NetworkDeviceInterfaceKPI SET ifOutBandRate=1 WHERE ts >= '${new Date(calendar.todayStart).toISOString()}' AND resId IN (SELECT id FROM EnterpriseNetworkLTP WHERE refParentNE=(SELECT id FROM ${NET} WHERE name='D2-流出设备-01'))`;
    }, sharedFixture: false },
  ],
};
