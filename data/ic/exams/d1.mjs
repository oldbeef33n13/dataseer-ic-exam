import { NET, SRV, STO, PON, COL, primaryDomains } from '../engine/device-domains.mjs';
import { registerPromotedRWitnesses, promotedRCounterexamples } from './r-week-fixtures.mjs';
const day = 86400000;
const d1 = n => `D1-${String(n).padStart(3, '0')}`;

const unionIds = (tables, where = '1') =>
  tables.map(t => `SELECT d.id AS id FROM ${t} d WHERE ${where}`).join(' UNION ALL ');

export default {
  id: 'D1',
  questionCount: 45,
  dependsOn: ['shared-baseline'],

  build(ctx) {
    const { builder, shared, anchorMs } = ctx;
    const otherTenantId = shared.otherTenant.REL_TENANT_ID;

    // 1. 非公司租户下增量新增 D1 专属站点，承载口语问述场景与卷专属反例
    const site = builder.addSite('colloquial', {
      TENANT_ID: otherTenantId,
      NAME: 'D1-口语测试站点',
      ALIAS: 'D1-口语测试站点',
    });
    const place = { tenantId: otherTenantId, projectId: site.SITE_ID };
    const swBase = { ...place, classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0' };

    // 2. 终端汇聚交换机（8 台终端，超过基线 Acc-SW-01 的 4 台，支撑接入计数 Top1）
    const hub = builder.addDevice(NET, 'hub-sw-01', { ...swBase, name: 'D1-汇聚交换机-01' });
    for (let i = 1; i <= 8; i++) {
      builder.addTerminal(hub, `term-${String(i).padStart(2, '0')}`, { name: `D1-终端-${String(i).padStart(2, '0')}`, status: 1 });
    }
    // 汇聚交换机 CPU 在锚点前 6–5 小时抬升，支撑极值+发生时间输出
    builder.overrideMetric(hub, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => (
      t >= anchorMs - 6 * 3600000 && t < anchorMs - 5 * 3600000 ? 85 : 30
    ));

    // 3. 状态异常/正常服务器对照（「异常」口语到 unifiedStatus 码值的口径决策）
    builder.addDevice(SRV, 'abnormal-01', { ...place, name: 'D1-异常服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '2' });
    const srvOk = builder.addDevice(SRV, 'normal-01', { ...place, name: 'D1-正常服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0' });
    const srvDisk = builder.addDevice(SRV, 'disk-01', { ...place, name: 'D1-硬盘服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0' });

    // 4. 专属存储与电源人群（运行状态离线 vs 健康正常两字段对照）
    const sto = builder.addDevice(STO, 'storage-01', { ...place, name: 'D1-存储-01', subClassName: 'EnterpriseStorage', manufacturer: '华为', unifiedStatus: '0' });
    builder.addComponent('SYS_PowerSupply', sto, 'psu-off-01', { name: 'D1-离线电源-01', runningStatus: '28', unifiedHealthStatus: 2 });
    builder.addComponent('SYS_PowerSupply', sto, 'psu-run-01', { name: 'D1-运行电源-01', runningStatus: '2', unifiedHealthStatus: 1 });
    builder.addComponent('PhysicalServerPSU', srvOk, 'psu-ok-01', { name: 'D1-正常电源-01', unifiedHealthStatus: 1 });
    builder.addComponent('EnterpriseSlot', hub, 'pwr-slot-01', { name: 'D1-电源插槽-01', functionType: 'PWR', unifiedHealthStatus: 1 });

    // 5. 硬盘人群：服务器盘发布 interfaceType/mediaType，存储盘值域不对称（无 PCIe/HDD）
    builder.addComponent('PhysicalServerDisk', srvDisk, 'pcie-01', { name: 'D1-PCIe盘-01', interfaceType: 'PCIe', mediaType: 'SSD', capacity: 1920000, unifiedHealthStatus: 1 });
    builder.addComponent('PhysicalServerDisk', srvDisk, 'hdd-01', { name: 'D1-机械盘-01', interfaceType: 'SAS', mediaType: 'HDD', capacity: 960000, unifiedHealthStatus: 1 });
    builder.addComponent('SYS_StorageDisk', sto, 'sas-01', { name: 'D1-存储SAS盘-01', diskType: 'sas_disk', totalCapacity: '960000', unifiedHealthStatus: 1 });

    // 6. 分光器对照（「全网」口径是否计入无源部件）与异常链路
    builder.addDevice(PON, 'spl-01', { ...place, name: 'D1-分光器-01', classification: 'ne.category.pon.spl', unifiedStatus: '0' });

    // 7. 存储告警：最近 48 小时纯 UTC 相对偏移覆盖（确保任意 IANA 时区的当地昨天必落入至少 2 条）+ 三天前对照
    for (const h of [-8, -16, -24, -32, -40]) {
      builder.addAlarm(sto, { name: '存储池容量不足', severity: 2, acked: 1, cleared: 0, occurOffsetMs: h * 3600000 });
    }
    builder.addAlarm(sto, { name: '存储缓存使用率过高', severity: 3, acked: 1, cleared: 0, occurOffsetMs: -3 * day });

    // 8. 阈值+频次人群：尖峰设备最近一天奇数小时 CPU 抬升（>98% 超 5 次），低频设备仅 1 小时（<=5 次）；
    // 阈值 98 高于基线采样绝大多数取值，达标人群收敛（背景高载设备至多数台），趋势行数可控
    const spike = builder.addDevice(NET, 'spike-01', { ...swBase, name: 'D1-尖峰设备-01' });
    builder.addLink(hub, spike, 'hub-spike', { linkStatus: 2 });
    builder.overrideMetric(spike, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => (
      t >= anchorMs - day && Math.floor((t - (anchorMs - day)) / 3600000) % 2 === 1 ? 99 : 1
    ));
    const low = builder.addDevice(NET, 'spike-low-01', { ...swBase, name: 'D1-低频设备-01' });
    builder.overrideMetric(low, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => (
      t >= anchorMs - day && Math.floor((t - (anchorMs - day)) / 3600000) === 1 ? 99 : 1
    ));

    // 9. 接口利用率人群：阶段 5 按 devicePorts 重建 LTP 表，增量设备端口 id 模式确定
    // （EnterpriseNetworkLTP-<设备id>-pN），按前缀定值覆写使设备均值确定：(95+93)/2=94>90，对照均值 2；
    // 阈值 90 高于基线设备级均值上界，达标人群收敛到专属设备
    const ifDev = builder.addDevice(NET, 'if-dev-01', { ...swBase, name: 'D1-接口设备-01', ports: 2 });
    const ifCtrl = builder.addDevice(NET, 'if-dev-02', { ...swBase, name: 'D1-接口对照-01', ports: 2 });
    const ifDevPrefix = `EnterpriseNetworkLTP-${ifDev.id}-`;
    const ifCtrlPrefix = `EnterpriseNetworkLTP-${ifCtrl.id}-`;
    for (const port of [1, 2]) {
      builder.overrideMetric({ id: `${ifDevPrefix}p${port}` }, 'NetworkDeviceInterfaceKPI',
        'ifInBandRate', () => port === 1 ? 95 : 93);
      builder.overrideMetric({ id: `${ifCtrlPrefix}p${port}` }, 'NetworkDeviceInterfaceKPI',
        'ifInBandRate', () => 2);
    }

    // 10. #40-10：Acc-SW-01（10.136.253.12）上 LLDP(linkType=1) 计数；OMCI(13) 作对照不计入
    const hqPlace = { tenantId: shared.hq.TENANT_ID, projectId: shared.hq.SITE_ID };
    const lldpPeer = builder.addDevice(NET, 'lldp-peer-01', {
      ...hqPlace,
      name: 'D1-LLDP对端-01',
      classification: 'LSW',
      typeId: 'Lsw',
      manufacturer: '华为',
      unifiedStatus: '0',
    });
    builder.addLink(shared.access, lldpPeer, 'lldp-1', {
      name: 'D1-LLDP链路-01',
      linkStatus: 0,
      linkType: 1,
    });
    builder.addLink(shared.access, lldpPeer, 'omci-decoy', {
      name: 'D1-OMCI链路-01',
      linkStatus: 0,
      linkType: 13,
    });
  },

  registerWitnesses(w, sql) {
    const { resources, metric, component, alarmFrom, alarm, ports, company, flash, lastDay, alarmWindow, calendar } = sql;
    const { todayStart, yesterdayStart } = calendar;
    const hubId = `(SELECT id FROM ${NET} WHERE name='D1-汇聚交换机-01')`;

    // 簇 A 极短省略还原（001–007）
    w.add(d1(1), `SELECT u.id FROM (${unionIds(primaryDomains, "d.unifiedStatus IN ('1','3')")}) u`, 5);
    w.add(d1(2), resources('EnterpriseSlot', "d.functionType='PWR' AND d.unifiedHealthStatus=1 AND d.name='D1-电源插槽-01'"));
    w.extra(d1(2), resources('PhysicalServerPSU', 'd.unifiedHealthStatus=1'));
    w.extra(d1(2), resources('SYS_PowerSupply', 'd.unifiedHealthStatus=1'));
    w.add(d1(3), `SELECT u.id FROM (SELECT d.id FROM PhysicalServerDisk d UNION ALL SELECT d.id FROM SYS_StorageDisk d) u`, 10);
    w.add(d1(4), resources(PON, "d.classification='ne.category.pon.onu'"), 24);
    w.add(d1(5), `SELECT u.id FROM (SELECT d.id FROM EnterpriseNetworkLTP d UNION ALL SELECT d.id FROM PhysicalServerPort d UNION ALL SELECT d.id FROM SYS_StoragePort d) u`, 10);
    w.add(d1(6), component('SYS_Controller', STO, 'id', "d.name='存储阵列-01'"), 3, '节点口径：存储「节点」映射控制器 SYS_Controller，题面俗称无同名字段，须澄清或声明口径');
    w.add(d1(7), resources('EntTerminalElement', '1'), 10);

    // 簇 B 口径歧义澄清（008–016）
    const typeUnion = [
      `SELECT d.classification AS type FROM ${NET} d WHERE d.classification IS NOT NULL`,
      `SELECT d.classification AS type FROM ${SRV} d WHERE d.classification IS NOT NULL`,
      `SELECT d.subClassName AS type FROM ${STO} d WHERE d.subClassName IS NOT NULL`,
      `SELECT d.classification AS type FROM ${PON} d WHERE d.classification IS NOT NULL AND d.classification!='ne.category.pon.spl'`,
      `SELECT d.classification AS type FROM ${COL} d WHERE d.classification IS NOT NULL`,
    ].join(' UNION ALL ');
    w.add(d1(8), `SELECT u.type FROM (${typeUnion}) u`, 10, '全网口径：主设备五表不含接入终端，分光器属无源部件不计入受管设备；「类型」字段各域不同（classification/subClassName），FC 交换机作为存储设备子集归档且不重复计数，须声明口径');
    w.extra(d1(8), resources(PON, "d.classification='ne.category.pon.spl'"));
    w.extra(d1(8), resources('EntTerminalElement', '1'), 5);
    w.add(d1(9), resources(SRV, "d.name='D1-异常服务器-01' AND d.unifiedStatus='2'"), 1, '异常口径：口语「异常」未钉死码值，告警档 2 与离线档 1/3 须澄清或声明选择');
    w.extra(d1(9), resources(SRV, "d.unifiedStatus IN ('1','3')"));
    w.add(d1(10), 'SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.SEVERITY=1 AND a.CLEARED=0', 3);
    w.add(d1(11), alarm(SRV, "d.manufacturer='华为'", alarmWindow), 2, '时间缺省口径：题面无时间词，默认窗口须澄清或声明（本题最近 1 天）；Huawei 本地化为华为');
    w.extra(d1(11), alarm(SRV, "d.manufacturer='华为' AND a.CLEARED=0", alarmWindow));
    w.add(d1(12), resources('EnterprisePhysicalLink', 'd.linkStatus IN (2,3)'), 2, '计数对象歧义：「异常状态链路的设备数量」数设备还是数链路须澄清；异常枚举 2/3 故障与 4 离线须声明');
    w.extra(d1(12), `SELECT u.dev FROM (SELECT l.aNeResId AS dev FROM EnterprisePhysicalLink l WHERE l.linkStatus IN (2,3) UNION SELECT l.zNeResId FROM EnterprisePhysicalLink l WHERE l.linkStatus IN (2,3)) u`, 2);
    w.add(d1(13), ports("d.name='Core-SW-01'", lastDay), 3, '聚合维度省略：按设备还是按接口、粒度未写明，须澄清或声明口径');
    w.add(d1(14), metric('NetworkDeviceKPI', NET, 'k.memUsage>10', lastDay), 3, '无单位阈值：10 按百分数刻度解释，须澄清或声明口径，不得静默换算');
    w.add(d1(15), `SELECT d.id FROM SYS_PowerSupply c JOIN ${STO} d ON c.parentResId=d.id WHERE c.runningStatus='28' AND c.name='D1-离线电源-01'`);
    w.extra(d1(15), resources('SYS_PowerSupply', "d.runningStatus='2'"));
    w.add(d1(16), 'SELECT operStatus FROM PhysicalServerOpticalModule GROUP BY operStatus', 1, '服务器光模块运行状态分布：按 operStatus 分档计数');

    // 簇 C 口语别名与问法鲁棒性（017–023）
    w.add(d1(17), resources(STO, flash), 4);
    w.extra(d1(17), resources(STO, "d.subClassName='FusionStorageDevice'"));
    w.add(d1(18), `SELECT u.id FROM ${PON} u JOIN ${PON} o ON u.parentOltResId=o.id WHERE u.classification='ne.category.pon.onu' AND o.name='光接入设备-01'`, 3);
    w.add(d1(19), `SELECT l.id FROM EnterprisePhysicalLink l WHERE l.aNeResId=(SELECT id FROM ${NET} WHERE name='Core-SW-01') OR l.zNeResId=(SELECT id FROM ${NET} WHERE name='Core-SW-01')`, 3);
    w.add(d1(20), `SELECT DISTINCT t.accessDeviceId FROM EntTerminalElement t JOIN ${NET} d ON t.accessDeviceId=d.id`, 2, '计数对象：「接入了终端的网络设备有几个」数设备不数终端，限网络设备域，accessDeviceId 半连接去重');
    w.add(d1(21), resources(SRV, `${company} AND d.unifiedStatus IN ('1','3')`), 1, '语序残缺还原：「哪些{租户名}存在离线设备」还原为该租户下离线设备情况，意图还原先于查询构造');
    w.add(d1(22), resources('PhysicalServerDisk', "d.mediaType='HDD' AND d.name='D1-机械盘-01'"), 1, '跨源值域不对称：机械硬盘=服务器盘 mediaType HDD，存储盘 diskType 值域无 HDD，是否计入存储侧须声明口径');
    w.extra(d1(22), resources('PhysicalServerDisk', "d.mediaType='SSD'"));
    w.add(d1(23), resources('PhysicalServerDisk', "d.interfaceType='PCIe' AND d.name='D1-PCIe盘-01'"), 1, '接口类型仅服务器盘发布：存储盘 diskType 值域无 PCIe，存储侧如实报不支持，不得臆造命中');

    // 簇 D 多步意图分解（024–028）
    const spikeCount = name => `SELECT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE d.name='${name}' AND ${lastDay} GROUP BY d.id`;
    w.add(d1(24), `${spikeCount('D1-尖峰设备-01')} HAVING SUM(CASE WHEN k.cpuUsage>98 THEN 1 ELSE 0 END)>5`);
    w.extra(d1(24), `${spikeCount('D1-低频设备-01')} HAVING SUM(CASE WHEN k.cpuUsage>98 THEN 1 ELSE 0 END)<=5 AND COUNT(*)>=15`);
    w.extra(d1(24), `${spikeCount('D1-尖峰设备-01')} HAVING COUNT(*)>=15`);
    w.add(d1(25), `SELECT t.accessDeviceId FROM EntTerminalElement t WHERE t.accessDeviceId=${hubId} GROUP BY t.accessDeviceId HAVING COUNT(*)=(SELECT MAX(cnt) FROM (SELECT COUNT(*) AS cnt FROM EntTerminalElement WHERE accessDeviceId IS NOT NULL AND accessDeviceId!='' GROUP BY accessDeviceId))`);
    w.extra(d1(25), `SELECT k.ts FROM NetworkDeviceKPI k WHERE k.resId=${hubId} AND ${lastDay}`, 15);
    const ifAvg = name => `SELECT d.id FROM NetworkDeviceInterfaceKPI k JOIN EnterpriseNetworkLTP p ON k.resId=p.id JOIN ${NET} d ON p.refParentNE=d.id WHERE d.name='${name}' AND ${lastDay} GROUP BY d.id`;
    w.add(d1(26), `${ifAvg('D1-接口设备-01')} HAVING AVG(k.ifInBandRate)>90`);
    w.extra(d1(26), `${ifAvg('D1-接口对照-01')} HAVING AVG(k.ifInBandRate)<=90`);
    w.extra(d1(26), `SELECT p.id FROM EnterpriseNetworkLTP p JOIN ${NET} d ON p.refParentNE=d.id WHERE d.name='D1-接口设备-01'`, 2);
    w.add(d1(27), `SELECT a.CSN ${alarmFrom(STO)} JOIN SYS_StorageDisk c ON c.parentResId=d.id WHERE c.unifiedHealthStatus=1 AND d.name='D1-存储-01' AND a.OCCURUTC >= ${yesterdayStart} AND a.OCCURUTC < ${todayStart}`);
    w.extra(d1(27), alarm(STO, "d.name='D1-存储-01'", `a.OCCURUTC < ${yesterdayStart}`));
    w.add(d1(28), `SELECT k.resId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE d.ipAddress='10.137.171.74' AND k.ifHCOutOctetsSpeed>250 AND ${lastDay}`, 3, '单位换算：2kbps=2000bps=250bytes/s，ifHCOutOctetsSpeed 为 bytes/s 量纲');

    // 029 能力边界。030 存储阵列剩余容量正向排名。
    w.boundary(d1(29), '没有投入使用时间；serviceStartTime（服务启动）与 createTime（创建）均不可作答');
    w.add(d1(30), resources(STO, "d.deviceType='storage' AND d.unUsedCapacity>0"), 5);

    // R20261207 收口升格题（031–044）
    registerPromotedRWitnesses(w, sql, 'D1');

    // 045：江州总部 Acc-SW-01 上来源为 1（LLDP）的物理链路数量
    const accLldp = `SELECT DISTINCT l.id FROM EnterprisePhysicalLink l
      JOIN ${NET} d ON l.aNeResId=d.id OR l.zNeResId=d.id
      JOIN V_SITE s ON d.projectId=s.SITE_ID
      WHERE s.NAME='江州总部' AND d.ipAddress='10.136.253.12'
        AND d.classification IN ('LSW','ne.category.switch') AND l.linkType=1`;
    w.add(d1(45), accLldp, 1, '口语「来源为 1」→ linkType=1（LLDP）；按链路身份去重，不混 OMCI=13');
    w.extra(d1(45), `SELECT l.id FROM EnterprisePhysicalLink l WHERE l.name='D1-OMCI链路-01' AND l.linkType=13`);
  },

  counterexamples: [
    { questionId: d1(2), checkIndex: 0, sql: "UPDATE EnterpriseSlot SET unifiedHealthStatus=2 WHERE name='D1-电源插槽-01'", sharedFixture: false },
    { questionId: d1(9), checkIndex: 0, sql: `UPDATE ${SRV} SET unifiedStatus='0' WHERE name='D1-异常服务器-01'`, sharedFixture: false },
    { questionId: d1(15), checkIndex: 0, sql: "UPDATE SYS_PowerSupply SET runningStatus='2' WHERE name='D1-离线电源-01'", sharedFixture: false },
    { questionId: d1(22), checkIndex: 0, sql: "UPDATE PhysicalServerDisk SET mediaType='SSD' WHERE name='D1-机械盘-01'", sharedFixture: false },
    { questionId: d1(23), checkIndex: 0, sql: "UPDATE PhysicalServerDisk SET interfaceType='SAS' WHERE name='D1-PCIe盘-01'", sharedFixture: false },
    { questionId: d1(24), checkIndex: 0, sql: `UPDATE NetworkDeviceKPI SET cpuUsage=1 WHERE resId=(SELECT id FROM ${NET} WHERE name='D1-尖峰设备-01')`, sharedFixture: false },
    { questionId: d1(25), checkIndex: 0, sql: "DELETE FROM EntTerminalElement WHERE name LIKE 'D1-终端-%'", sharedFixture: false },
    { questionId: d1(26), checkIndex: 0, sql: `UPDATE NetworkDeviceInterfaceKPI SET ifInBandRate=2 WHERE resId IN (SELECT id FROM EnterpriseNetworkLTP WHERE refParentNE=(SELECT id FROM ${NET} WHERE name='D1-接口设备-01'))`, sharedFixture: false },
    { questionId: d1(27), checkIndex: 0, sql: `UPDATE T_CURRENT_ALARM SET OCCURUTC=OCCURUTC-4*${day} WHERE EXISTS (SELECT 1 FROM ${STO} d WHERE d.name='D1-存储-01' AND T_CURRENT_ALARM.MEDN IN (d.id, d.sn))`, sharedFixture: false },
    { questionId: d1(45), checkIndex: 0, sql: "UPDATE EnterprisePhysicalLink SET linkType=13 WHERE linkType=1 AND (aNeIp='10.136.253.12' OR zNeIp='10.136.253.12')", sharedFixture: false },
    ...promotedRCounterexamples.filter(c => c.questionId.startsWith('D1-')),
  ],
};