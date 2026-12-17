import { NET, SRV, STO, PON, primaryDomains } from '../engine/device-domains.mjs';
import { createZonedCalendar } from '../engine/time-zone.mjs';
const day = 86400000;
const d2 = n => `D2-${String(n).padStart(3, '0')}`;

export default {
  id: 'D2',
  questionCount: 34,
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

    // 8. #40-6：故障电源 ∩ 在线华为 → 接口流量总和；离线故障、在线警告与非华为在线故障作对照
    const trafficHost = builder.addDevice(NET, 'fault-psu-traffic-01', {
      ...place, name: 'D2-故障电源流量-01', classification: 'LSW', typeId: 'Lsw',
      manufacturer: '华为', unifiedStatus: '0', ports: 2,
    });
    builder.addComponent('EnterpriseSlot', trafficHost, 'fault-pwr-01', {
      name: 'D2-故障电源插槽-01', slotNativeId: 'D2-PWR-FAULT-01',
      functionType: 'PWR', unifiedHealthStatus: 2,
    });
    const trafficPrefix = `EnterpriseNetworkLTP-${trafficHost.id}-`;
    for (const port of [1, 2]) {
      builder.overrideMetric({ id: `${trafficPrefix}p${port}` }, 'NetworkDeviceInterfaceKPI',
        'ifHCInOctetsSpeed', () => 100000);
      builder.overrideMetric({ id: `${trafficPrefix}p${port}` }, 'NetworkDeviceInterfaceKPI',
        'ifHCOutOctetsSpeed', () => 200000);
    }
    const offlineFault = builder.addDevice(NET, 'fault-psu-offline-01', {
      ...place, name: 'D2-故障电源离线-01', classification: 'LSW', typeId: 'Lsw',
      manufacturer: '华为', unifiedStatus: '3', ports: 1,
    });
    builder.addComponent('EnterpriseSlot', offlineFault, 'fault-pwr-off', {
      name: 'D2-故障电源离线插槽-01', slotNativeId: 'D2-PWR-OFF-01',
      functionType: 'PWR', unifiedHealthStatus: 2,
    });
    const warnOnline = builder.addDevice(NET, 'warn-psu-online-01', {
      ...place, name: 'D2-警告电源在线-01', classification: 'LSW', typeId: 'Lsw',
      manufacturer: '华为', unifiedStatus: '0', ports: 1,
    });
    builder.addComponent('EnterpriseSlot', warnOnline, 'warn-pwr-01', {
      name: 'D2-警告电源插槽-01', slotNativeId: 'D2-PWR-WARN-01',
      functionType: 'PWR', unifiedHealthStatus: 3,
    });
    const nonHuaweiFault = builder.addDevice(NET, 'fault-psu-nonhw-01', {
      ...place, name: 'D2-故障电源非华为-01', classification: 'LSW', typeId: 'Lsw',
      manufacturer: '新华三', unifiedStatus: '0', ports: 1,
    });
    builder.addComponent('EnterpriseSlot', nonHuaweiFault, 'fault-pwr-nonhw', {
      name: 'D2-故障电源非华为插槽-01', slotNativeId: 'D2-PWR-NONHW-01',
      functionType: 'PWR', unifiedHealthStatus: 2,
    });

    // 9. #43-4：澄川客户非总部站点（智造园区）在线/离线接入交换机与终端，使全租户命中严格大于总部
    const mfgPlace = { tenantId: shared.manufacturing.TENANT_ID, projectId: shared.manufacturing.SITE_ID };
    const mfgOnlineSw = builder.addDevice(NET, 'mfg-hub-01', {
      ...mfgPlace, name: 'D2-智造接入交换机-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addTerminal(mfgOnlineSw, 'mfg-term-01', { name: 'D2-智造终端-01', status: 1 });
    builder.addTerminal(mfgOnlineSw, 'mfg-term-02', { name: 'D2-智造终端-02', status: 1 });
    const mfgOfflineSw = builder.addDevice(NET, 'mfg-off-hub-01', {
      ...mfgPlace, name: 'D2-智造离线交换机-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '1',
    });
    builder.addTerminal(mfgOfflineSw, 'mfg-off-term-01', { name: 'D2-智造离线终端-01', status: 1 });

    // 10. #43-13：澄川租户下专属网络设备与服务器未清除告警，另配已清除告警对照设备
    const companyAlarmNet = builder.addDevice(NET, 'company-uncleared-net-01', {
      ...mfgPlace, name: 'D2-澄川未清除网络-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addAlarm(companyAlarmNet, { name: '设备重启', severity: 3, acked: 1, cleared: 0, occurOffsetMs: -3 * day });
    const companyAlarmSrv = builder.addDevice(SRV, 'company-uncleared-srv-01', {
      ...mfgPlace, name: 'D2-澄川未清除服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addAlarm(companyAlarmSrv, { name: '系统负载过高', severity: 3, acked: 1, cleared: 0, occurOffsetMs: -3 * day });
    const companyClearedSrv = builder.addDevice(SRV, 'company-cleared-srv-01', {
      ...mfgPlace, name: 'D2-澄川已清除对照-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addAlarm(companyClearedSrv, { name: '系统负载过高', severity: 3, acked: 1, cleared: 1, occurOffsetMs: -3 * day });

    // 11. #43-19：指定创建时间（UTC 2026-06-15 07:13:44）站点 + MAC 交换机 + 不同 linkType 链路
    const createTimeSite = builder.addSite('create-time-site', {
      TENANT_ID: otherTenantId,
      NAME: 'D2-创建时间测试站点',
      ALIAS: 'D2-创建时间测试站点',
      CREATE_TIME: Date.parse('2026-06-15T07:13:44.000Z'),
    });
    const ctPlace = { tenantId: otherTenantId, projectId: createTimeSite.SITE_ID };
    const swMac32 = builder.addDevice(NET, 'mac32-sw-01', {
      ...ctPlace, name: 'D2-MAC链路交换机-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0', mac: '9E-CB-73-D2-00-32',
    });
    const swMacPeer = builder.addDevice(NET, 'mac32-peer-01', {
      ...ctPlace, name: 'D2-MAC链路对端-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0', mac: '9E-CB-73-D2-00-33',
    });
    builder.addLink(swMac32, swMacPeer, 'mac32-lldp', { name: 'D2-MAC32-LLDP链路', linkStatus: 0, linkType: 1 });
    builder.addLink(swMacPeer, swMac32, 'mac32-sbs', { name: 'D2-MAC32-SBS链路', linkStatus: 0, linkType: 2 });

    // 12. #43-21：江州总部 172.16.37.2 交换机上的双向与单向对照物理链路
    const hqPlace = { tenantId: hq.TENANT_ID, projectId: hq.SITE_ID };
    const dirSwA = builder.addDevice(NET, 'bidir-sw-a', {
      ...hqPlace, name: 'D2-双向链路交换机-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0', ipAddress: '172.16.37.2',
    });
    const dirSwZ = builder.addDevice(NET, 'bidir-sw-z', {
      ...hqPlace, name: 'D2-双向链路对端-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0', ipAddress: '172.16.37.3',
    });
    builder.addLink(dirSwA, dirSwZ, 'dir-bidir', { name: 'D2-双向链路-01', linkStatus: 0, linkType: 2, direction: 'bidirectional' });
    builder.addLink(dirSwA, dirSwZ, 'dir-unidir', { name: 'D2-单向对照链路-01', linkStatus: 0, linkType: 2, direction: 'unidirectional' });

    // 13. #43-23：江州总部三告警析取交换机（occurOffsetMs 设为 -3 天，避开 D4-034 今天配置变更未保存反例）
    const orSwMgmt = builder.addDevice(NET, 'or-alarm-mgmt-01', {
      ...hqPlace, name: 'D2-析取告警交换机-01', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addAlarm(orSwMgmt, { name: '管理通道不可达', severity: 3, acked: 1, cleared: 0, occurOffsetMs: -3 * day });
    const orSwCfg = builder.addDevice(NET, 'or-alarm-cfg-01', {
      ...hqPlace, name: 'D2-析取告警交换机-02', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addAlarm(orSwCfg, { name: '配置变更未保存', severity: 3, acked: 1, cleared: 0, occurOffsetMs: -3 * day });
    const orSwCtrl = builder.addDevice(NET, 'or-alarm-ctrl-01', {
      ...hqPlace, name: 'D2-析取对照交换机-03', classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.addAlarm(orSwCtrl, { name: '设备重启', severity: 3, acked: 1, cleared: 0, occurOffsetMs: -3 * day });
  },

  registerWitnesses(w, sql) {
    const { resources, metric, alarmFrom, alarm, hq, sw, lastDay, recent, window, end, day: dayMs, calendar, todayWindow } = sql;
    const { todayStart, yesterdayStart } = calendar;
    // 语料固定日期重锚定为相对锚点的「昨天」，保障任意生成窗口覆盖
    const yesterdayMorning = calendar.atDayOffset(-1, 6, 30);
    const yesterdayAfternoon = calendar.atDayOffset(-1, 14, 30);
    const coreId = `(SELECT id FROM ${NET} WHERE name='Core-SW-01')`;
    const alarmDevUnion = where => primaryDomains.map(t =>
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
    w.add(d2(19), `SELECT DISTINCT u.tenantId FROM (${primaryDomains.map(t => `SELECT d.tenantId FROM ${t} d WHERE d.unifiedStatus='2'`).join(' UNION ALL ')}) u`, 2);
    w.add(d2(20), `SELECT k.ts FROM DeviceOnlineKPI k JOIN ${NET} d ON k.resId=d.id WHERE d.name='Core-SW-01' AND ${window(yesterdayMorning, yesterdayAfternoon)}`, 3, '核心口径：「核心网络设备」无分类字段，澄清钉死 Core-SW-01');
    w.add(d2(21), `SELECT a.SEVERITY, COUNT(*) AS cnt FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE d.ipAddress LIKE '10.%' AND a.CLEARED=0 GROUP BY a.SEVERITY`, 3);

    // D 排名链（022–025）
    const offlineUnion = primaryDomains.map(t => `SELECT d.projectId FROM ${t} d WHERE d.unifiedStatus IN ('1','3')`).join(' UNION ALL ');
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

    // 029：故障电源 ∩ 在线华为 → 接口流量总和（#40-6）
    w.add(d2(29), `SELECT d.id FROM EnterpriseSlot s JOIN ${NET} d ON s.refParentNE=d.id
      WHERE s.name='D2-故障电源插槽-01' AND s.functionType='PWR' AND s.unifiedHealthStatus=2
        AND d.unifiedStatus='0' AND d.manufacturer='华为' AND d.name='D2-故障电源流量-01'`, 1,
      '故障档 unifiedHealthStatus=2 ∩ 在线 ∩ 华为后再加总接口最新接收+发送速率');
    w.extra(d2(29), `SELECT p.id FROM EnterpriseNetworkLTP p JOIN ${NET} d ON p.refParentNE=d.id WHERE d.name='D2-故障电源流量-01'`, 2);
    w.extra(d2(29), `SELECT DISTINCT k.resId FROM NetworkDeviceInterfaceKPI k
      JOIN EnterpriseNetworkLTP p ON k.resId=p.id JOIN ${NET} d ON p.refParentNE=d.id
      WHERE d.name='D2-故障电源流量-01' AND k.ifHCInOctetsSpeed=100000 AND k.ifHCOutOctetsSpeed=200000`, 2);
    w.extra(d2(29), `SELECT d.id FROM EnterpriseSlot s JOIN ${NET} d ON s.refParentNE=d.id
      WHERE s.name='D2-故障电源离线插槽-01' AND d.unifiedStatus='3'`);
    w.extra(d2(29), `SELECT d.id FROM EnterpriseSlot s JOIN ${NET} d ON s.refParentNE=d.id
      WHERE s.name='D2-警告电源插槽-01' AND s.unifiedHealthStatus=3 AND d.unifiedStatus='0'`);
    w.extra(d2(29), `SELECT d.id FROM EnterpriseSlot s JOIN ${NET} d ON s.refParentNE=d.id
      WHERE s.name='D2-故障电源非华为插槽-01' AND s.functionType='PWR' AND s.unifiedHealthStatus=2
        AND d.unifiedStatus='0' AND d.manufacturer='新华三'`);

    // 030：澄川客户下接入在线设备的终端列表（#43-4，覆盖非总部站点，且租户命中 > 总部）
    const onlineDevUnion = `SELECT id, tenantId, projectId, unifiedStatus, name FROM ${NET} UNION ALL SELECT id, tenantId, projectId, unifiedStatus, name FROM ${PON}`;
    w.add(d2(30), `SELECT t.resId FROM EntTerminalElement t JOIN (${onlineDevUnion}) d ON t.accessDeviceId=d.id
      JOIN V_TENANT vt ON d.tenantId=vt.REL_TENANT_ID
      WHERE vt.TENANT_NAME='江州市澄川精密制造有限公司' AND d.unifiedStatus='0' AND d.name='D2-智造接入交换机-01'`, 2);
    w.extra(d2(30), `SELECT 1 WHERE
      (SELECT COUNT(*) FROM EntTerminalElement t JOIN (${onlineDevUnion}) d ON t.accessDeviceId=d.id JOIN V_TENANT vt ON d.tenantId=vt.REL_TENANT_ID
       WHERE vt.TENANT_NAME='江州市澄川精密制造有限公司' AND d.unifiedStatus='0') >
      (SELECT COUNT(*) FROM EntTerminalElement t JOIN (${onlineDevUnion}) d ON t.accessDeviceId=d.id JOIN V_SITE s ON d.projectId=s.SITE_ID
       WHERE s.NAME='江州总部' AND d.unifiedStatus='0')`);
    w.extra(d2(30), `SELECT t.resId FROM EntTerminalElement t JOIN ${NET} d ON t.accessDeviceId=d.id WHERE d.name='D2-智造离线交换机-01' AND d.unifiedStatus='1'`, 1);

    // 031：澄川租户下当前有未清除告警的设备列表（#43-13，跨域去重上卷）
    const companyUnclearedUnion = primaryDomains.map(t =>
      `SELECT d.id, d.name ${alarmFrom(t)} JOIN V_TENANT vt ON d.tenantId=vt.REL_TENANT_ID
       WHERE vt.TENANT_NAME='江州市澄川精密制造有限公司' AND a.CLEARED=0`
    ).join(' UNION ALL ');
    w.add(d2(31), `SELECT DISTINCT id FROM (${companyUnclearedUnion}) WHERE name IN ('D2-澄川未清除网络-01','D2-澄川未清除服务器-01')`, 2);
    w.extra(d2(31), `SELECT DISTINCT id FROM (${companyUnclearedUnion})`, 2);
    w.extra(d2(31), `SELECT d.id FROM ${SRV} d WHERE d.name='D2-澄川已清除对照-01'
      AND NOT EXISTS (SELECT 1 FROM T_CURRENT_ALARM a WHERE (a.MEDN=d.id OR a.MEDN=d.sn) AND a.CLEARED=0)`);

    // 032：站点创建时间 + MAC 匹配交换机 + 物理链路来源 linkType（#43-19）
    const siteCreateMs = Date.parse('2026-06-15T07:13:44.000Z');
    w.add(d2(32), `SELECT DISTINCT l.linkType FROM EnterprisePhysicalLink l
      JOIN ${NET} d ON (l.aNeResId=d.id OR l.zNeResId=d.id)
      JOIN V_SITE s ON d.projectId=s.SITE_ID
      WHERE s.CREATE_TIME=${siteCreateMs} AND d.mac='9E-CB-73-D2-00-32' AND ${sw}`, 2);
    w.extra(d2(32), `SELECT l.id FROM EnterprisePhysicalLink l JOIN ${NET} d ON (l.aNeResId=d.id OR l.zNeResId=d.id)
      JOIN V_SITE s ON d.projectId=s.SITE_ID
      WHERE s.CREATE_TIME=${siteCreateMs} AND d.mac='9E-CB-73-D2-00-32' AND ${sw} AND l.linkType IN (1,2)`, 2);

    // 033：江州总部 172.16.37.2 交换机上 bidirectional 链路 Z 端网元 IP（#43-21）
    w.add(d2(33), `SELECT l.zNeIp FROM EnterprisePhysicalLink l JOIN ${NET} d ON l.aNeResId=d.id
      WHERE ${hq} AND d.ipAddress='172.16.37.2' AND ${sw} AND l.direction='bidirectional' AND l.zNeIp='172.16.37.3'`, 1);
    w.extra(d2(33), `SELECT l.id FROM EnterprisePhysicalLink l JOIN ${NET} d ON l.aNeResId=d.id
      WHERE ${hq} AND d.ipAddress='172.16.37.2' AND ${sw} AND l.direction='unidirectional'`, 1);

    // 034：江州总部三告警析取（管理通道不可达 OR 链路质量下降 OR 配置变更未保存）命中的 LSW（#43-23）
    w.add(d2(34), `SELECT DISTINCT d.id FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn)
      WHERE ${hq} AND ${sw} AND a.CLEARED=0
        AND a.ALARMNAME IN ('管理通道不可达','链路质量下降','配置变更未保存')
        AND d.name IN ('D2-析取告警交换机-01','D2-析取告警交换机-02')`, 2);
    w.extra(d2(34), `SELECT d.id FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn)
      WHERE ${hq} AND ${sw} AND a.CLEARED=0 AND d.name='D2-析取对照交换机-03' AND a.ALARMNAME='设备重启'`, 1);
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
    { questionId: d2(29), checkIndex: 0, sql: "UPDATE EnterpriseSlot SET unifiedHealthStatus=1 WHERE name='D2-故障电源插槽-01'", sharedFixture: false },
    { questionId: d2(30), checkIndex: 0, sql: `UPDATE ${NET} SET unifiedStatus='1' WHERE name='D2-智造接入交换机-01'`, sharedFixture: false },
    { questionId: d2(31), checkIndex: 0, sql: "UPDATE T_CURRENT_ALARM SET CLEARED=1, CLEARUTC=OCCURUTC+1000, CLEARTIME=OCCURUTC+1000 WHERE MENAME IN ('D2-澄川未清除网络-01','D2-澄川未清除服务器-01') AND CLEARED=0", sharedFixture: false },
    { questionId: d2(32), checkIndex: 0, sql: "UPDATE V_SITE SET CREATE_TIME=1781507625000 WHERE NAME='D2-创建时间测试站点'", sharedFixture: false },
    { questionId: d2(33), checkIndex: 0, sql: "UPDATE EnterprisePhysicalLink SET direction='unidirectional' WHERE name='D2-双向链路-01'", sharedFixture: false },
    { questionId: d2(34), checkIndex: 0, sql: "UPDATE T_CURRENT_ALARM SET CLEARED=1, CLEARUTC=OCCURUTC+1000, CLEARTIME=OCCURUTC+1000 WHERE MENAME IN ('D2-析取告警交换机-01','D2-析取告警交换机-02') AND CLEARED=0", sharedFixture: false },
  ],
};
