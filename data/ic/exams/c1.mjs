import { NET, SRV, STO, PON, FC, COL, primaryDomains, siteDomains, vendorDomains } from '../engine/device-domains.mjs';
const c1 = n => `C1-${String(n).padStart(3, '0')}`;

const TERM = 'EntTerminalElement';

const domLabel = {
  [NET]: '网络', [SRV]: '服务器', [STO]: '存储', [PON]: '光接入',
  [COL]: '协作',
};
const domExpr = table => `'${domLabel[table]}'`;
const unionIds = (tables, where = '1') =>
  tables.map(t => `SELECT d.id AS id, d.projectId, d.tenantId FROM ${t} d WHERE ${where}`).join(' UNION ALL ');
const unionDom = (tables, where = '1') =>
  tables.map(t => `SELECT d.id AS id, d.projectId, d.tenantId, ${domExpr(t)} AS dom FROM ${t} d WHERE ${where}`).join(' UNION ALL ');

export default {
  id: 'C1',
  questionCount: 38,
  dependsOn: ['shared-baseline'],

  build(ctx) {
    const { builder, shared } = ctx;
    const otherTenantId = shared.otherTenant.REL_TENANT_ID;

    // 1. 非公司租户下增量新增 C1 专属站点，承载合并语义见证与卷专属反例，不扰动公司统计
    const site = builder.addSite('merge', {
      TENANT_ID: otherTenantId,
      NAME: 'C1-跨域合并站点',
      ALIAS: 'C1-跨域合并站点',
    });
    const place = { tenantId: otherTenantId, projectId: site.SITE_ID };

    // 2. 跨域同名设备对（C1-005）：服务器域与存储域各一台同名实体，考 UNION 去重对计数的影响
    builder.addDevice(SRV, 'twin-srv', { ...place, name: 'C1-同名设备-01', unifiedStatus: '0' });
    builder.addDevice(STO, 'twin-store', { ...place, name: 'C1-同名设备-01', unifiedStatus: '0' });

    // 3. C1 专属宿主与部件，锚定部件级合并见证（C1-009/010/011/012/013）与卷专属反例
    const srvHost = builder.addDevice(SRV, 'srv-host', { ...place, name: 'C1-计算-01', unifiedStatus: '0' });
    const storeHost = builder.addDevice(STO, 'store-host', { ...place, name: 'C1-存储-01', unifiedStatus: '0' });
    const netHost = builder.addDevice(NET, 'net-host', {
      ...place,
      name: 'C1-网络-01',
      classification: 'ne.category.switch',
      typeId: 'Lsw',
      manufacturer: '华为',
      unifiedStatus: '0',
    });

    builder.addComponent('PhysicalServerDisk', srvHost, 'srv-disk', { name: 'C1-服务器盘-01' });
    builder.addComponent('SYS_StorageDisk', storeHost, 'store-disk', { name: 'C1-存储盘-01' });
    builder.addComponent('PhysicalServerPSU', srvHost, 'srv-psu', { name: 'C1-服务器电源-01', unifiedHealthStatus: 1 });
    builder.addComponent('SYS_PowerSupply', storeHost, 'store-psu', { name: 'C1-存储电源-01', unifiedHealthStatus: 1 });
    builder.addComponent('EnterpriseOpticalModule', netHost, 'net-opt', { vendorName: '华为' });
    builder.addComponent('PhysicalServerOpticalModule', srvHost, 'srv-opt', { vendorName: '华为' });
    builder.addComponent('EnterpriseFrame', netHost, 'net-frame', { name: 'C1-网络机框-01' });
    builder.addComponent('SYS_Chassis', storeHost, 'store-chassis', { name: 'C1-存储机框-01' });
  },

  registerWitnesses(w, sql) {
    const { resources, component, network, hq, company, tenant, site, recent, lastDay, end, day, sqlTime, alarm } = sql;
    const todayStart = Date.UTC(new Date(end).getUTCFullYear(), new Date(end).getUTCMonth(), new Date(end).getUTCDate());
    const today = `k.ts >= ${sqlTime(todayStart)} AND k.ts < ${sqlTime(end)}`;
    const offline = "d.unifiedStatus IN ('1','3')";
    const online = "d.unifiedStatus='0'";

    // A 设备级跨域合并（001–008）
    w.add(c1(1), unionIds(primaryDomains), 500);
    w.add(c1(2), `SELECT dom FROM (${unionDom(primaryDomains)}) GROUP BY dom`, primaryDomains.length);
    w.add(c1(3), unionIds(primaryDomains, `${company} AND ${online}`), 40);
    w.add(c1(4), `SELECT projectId FROM (${unionIds(siteDomains)}) GROUP BY projectId`, 10);
    w.add(c1(5), `SELECT name FROM (SELECT name FROM ${SRV} WHERE name='C1-同名设备-01' UNION ALL SELECT name FROM ${STO} WHERE name='C1-同名设备-01')`, 2);
    w.extra(c1(5), `SELECT name FROM (SELECT name FROM ${SRV} WHERE name='C1-同名设备-01' UNION SELECT name FROM ${STO} WHERE name='C1-同名设备-01')`, 1);
    w.add(c1(6), unionIds(primaryDomains, offline), 30);
    w.add(c1(7), `SELECT k.cpuUsage FROM NetworkDeviceKPI k WHERE ${recent(7)}`, 50);
    w.extra(c1(7), `SELECT k.cpuUsage FROM PonDeviceKPI k WHERE ${recent(7)}`, 50);
    w.add(c1(8), `SELECT manufacturer FROM (${vendorDomains.map(t => `SELECT d.manufacturer FROM ${t} d`).join(' UNION ALL ')}) GROUP BY manufacturer`, 6);

    // B 部件级跨域 UNION 与部件反查宿主（009–013）
    const diskHost = `SELECT d.id FROM PhysicalServerDisk c JOIN ${SRV} d ON c.parentResId=d.oriResId UNION ALL SELECT d.id FROM SYS_StorageDisk c JOIN ${STO} d ON c.parentResId=d.id`;
    w.add(c1(9), diskHost, 100);
    w.extra(c1(9), `SELECT d.id FROM PhysicalServerDisk c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE c.name='C1-服务器盘-01' UNION ALL SELECT d.id FROM SYS_StorageDisk c JOIN ${STO} d ON c.parentResId=d.id WHERE c.name='C1-存储盘-01'`, 2);
    const optUnion = `SELECT vendorName FROM EnterpriseOpticalModule UNION ALL SELECT vendorName FROM PhysicalServerOpticalModule`;
    w.add(c1(10), `SELECT vendorName FROM (${optUnion}) GROUP BY vendorName`, 3);
    w.extra(c1(10), `SELECT id FROM EnterpriseOpticalModule WHERE id='EnterpriseOpticalModule-C1-net-opt' UNION ALL SELECT id FROM PhysicalServerOpticalModule WHERE id='PhysicalServerOpticalModule-C1-srv-opt'`, 2);
    w.add(c1(11), `SELECT frameDn AS id FROM EnterpriseFrame UNION ALL SELECT id FROM SYS_Chassis`, 100);
    w.extra(c1(11), `SELECT frameDn AS id FROM EnterpriseFrame WHERE name='C1-网络机框-01' UNION ALL SELECT id FROM SYS_Chassis WHERE name='C1-存储机框-01'`, 2);
    const psuNormal = `SELECT id, name FROM PhysicalServerPSU WHERE unifiedHealthStatus=1 UNION ALL SELECT id, name FROM SYS_PowerSupply WHERE unifiedHealthStatus=1`;
    w.add(c1(12), psuNormal, 50);
    w.extra(c1(12), `SELECT id FROM (${psuNormal}) WHERE name IN ('C1-服务器电源-01','C1-存储电源-01')`, 2);
    w.add(c1(13), `SELECT DISTINCT projectId FROM (SELECT d.projectId FROM PhysicalServerDisk c JOIN ${SRV} d ON c.parentResId=d.oriResId UNION ALL SELECT d.projectId FROM SYS_StorageDisk c JOIN ${STO} d ON c.parentResId=d.id)`, 10);
    w.extra(c1(13), `SELECT d.id FROM PhysicalServerDisk c JOIN ${SRV} d ON c.parentResId=d.oriResId WHERE c.name='C1-服务器盘-01' UNION ALL SELECT d.id FROM SYS_StorageDisk c JOIN ${STO} d ON c.parentResId=d.id WHERE c.name='C1-存储盘-01'`, 2);

    // C 跨域设备台账与分域小计守恒（014–018，不含接入终端）
    w.add(c1(14), primaryDomains.map(t => `SELECT d.id AS id, d.name, d.projectId FROM ${t} d WHERE ${company}`).join(' UNION ALL '), 40);
    w.add(c1(15), `SELECT dom FROM (${unionDom(primaryDomains)}) GROUP BY dom`, primaryDomains.length);
    w.add(c1(16), unionIds(siteDomains, `${hq} AND ${online}`), 10);
    w.add(c1(17), unionIds(primaryDomains, company), 40);
    w.add(c1(18), `SELECT dom, unifiedStatus FROM (${primaryDomains.map(t => `SELECT ${domExpr(t)} AS dom, d.unifiedStatus FROM ${t} d`).join(' UNION ALL ')}) GROUP BY dom, unifiedStatus`, 2 * primaryDomains.length);

    // D 跨域同名 KPI 合并统计/对比（019–023）
    const cpu3 = `SELECT k.resId, k.cpuUsage AS cpu FROM NetworkDeviceKPI k WHERE ${recent(7)} UNION ALL SELECT k.resId, k.cpuUsage FROM ServerDeviceKPI k WHERE ${recent(7)} UNION ALL SELECT k.resId, k.cpuusage FROM StorageDeviceKPI k WHERE ${recent(7)}`;
    w.add(c1(19), `SELECT resId FROM (${cpu3})`, 1000);
    w.extra(c1(19), `SELECT k.resId FROM StorageDeviceKPI k WHERE ${recent(7)}`, 100);
    w.add(c1(20), `SELECT resId FROM (${cpu3}) GROUP BY resId`, 50);
    w.add(c1(21), `SELECT DISTINCT substr(k.ts,1,10) AS d FROM NetworkDeviceKPI k WHERE ${recent(7)}`, 7);
    w.extra(c1(21), `SELECT DISTINCT substr(k.ts,1,10) AS d FROM PonDeviceKPI k WHERE ${recent(7)}`, 7);
    const mem3 = `SELECT k.memUsage AS mem FROM NetworkDeviceKPI k WHERE ${lastDay} UNION ALL SELECT k.memUsage FROM ServerDeviceKPI k WHERE ${lastDay} UNION ALL SELECT k.memoryusage FROM StorageDeviceKPI k WHERE ${lastDay}`;
    w.add(c1(22), `SELECT mem FROM (${mem3})`, 100);
    w.extra(c1(22), `SELECT k.memoryusage FROM StorageDeviceKPI k WHERE ${lastDay}`, 20);
    const cpuHot = `SELECT k.resId FROM NetworkDeviceKPI k WHERE k.cpuUsage>70 AND ${today} UNION ALL SELECT k.resId FROM ServerDeviceKPI k WHERE k.cpuUsage>70 AND ${today} UNION ALL SELECT k.resId FROM StorageDeviceKPI k WHERE k.cpuusage>70 AND ${today}`;
    w.add(c1(23), `SELECT DISTINCT resId FROM (${cpuHot})`, end === todayStart ? 0 : 20);

    // E 告警入口全链路导航（024–027）
    const coreLinkPeer = `SELECT CASE WHEN l.aNeResId=d.id THEN l.zNeResId ELSE l.aNeResId END AS peer, CASE WHEN l.aNeResId=d.id THEN l.zNeName ELSE l.aNeName END AS peerName FROM EnterprisePhysicalLink l JOIN ${network} d ON l.aNeResId=d.id OR l.zNeResId=d.id WHERE d.name='Core-SW-01'`;
    w.add(c1(24), `SELECT peerName FROM (${coreLinkPeer})`, 3);
    w.extra(c1(24), `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${network} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE d.name='Core-SW-01' AND a.ALARMNAME='Route Change'`, 1);
    w.add(c1(25), `SELECT s.NAME FROM (${coreLinkPeer}) p JOIN ${network} n ON p.peer=n.id JOIN V_SITE s ON n.projectId=s.SITE_ID UNION SELECT s.NAME FROM (${coreLinkPeer}) p JOIN ${SRV} n ON p.peer=n.id JOIN V_SITE s ON n.projectId=s.SITE_ID`, 1);
    w.add(c1(26), `SELECT t.TENANT_NAME FROM T_CURRENT_ALARM a JOIN ${network} d ON (a.MEDN=d.id OR a.MEDN=d.sn) JOIN V_TENANT t ON d.tenantId=t.REL_TENANT_ID WHERE d.name='Core-SW-01' AND a.ALARMNAME='Route Change'`, 1);
    const alarmedPeer = `SELECT CASE WHEN l.aNeResId=d.id THEN l.zNeResId ELSE l.aNeResId END AS peer FROM EnterprisePhysicalLink l JOIN ${network} d ON l.aNeResId=d.id OR l.zNeResId=d.id WHERE EXISTS (SELECT 1 FROM T_CURRENT_ALARM a WHERE a.MEDN=d.id OR a.MEDN=d.sn) UNION SELECT CASE WHEN l.aNeResId=d.id THEN l.zNeResId ELSE l.aNeResId END FROM EnterprisePhysicalLink l JOIN ${SRV} d ON l.aNeResId=d.id OR l.zNeResId=d.id WHERE EXISTS (SELECT 1 FROM T_CURRENT_ALARM a WHERE a.MEDN=d.id OR a.MEDN=d.sn)`;
    w.add(c1(27), `SELECT DISTINCT peer FROM (${alarmedPeer})`, 10);
    w.extra(c1(27), `SELECT CASE WHEN l.aNeResId=d.id THEN l.zNeResId ELSE l.aNeResId END AS peer FROM EnterprisePhysicalLink l JOIN ${SRV} d ON l.aNeResId=d.id OR l.zNeResId=d.id WHERE EXISTS (SELECT 1 FROM T_CURRENT_ALARM a WHERE a.MEDN=d.id OR a.MEDN=d.sn)`, 1);

    // F 三跳落点区分与租户反向 HAVING（028–032）
    w.add(c1(28), alarm(SRV, company), 10);
    w.add(c1(29), `SELECT DISTINCT d.id FROM T_CURRENT_ALARM a JOIN ${SRV} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${company}`, 5);
    w.add(c1(30), `SELECT DISTINCT d.id, d.unifiedStatus FROM T_CURRENT_ALARM a JOIN ${SRV} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${company} AND a.CLEARED=1`, 3);
    w.add(c1(31), `SELECT t.REL_TENANT_ID FROM V_TENANT t JOIN T_CURRENT_ALARM a ON t.REL_TENANT_ID=a.TENANTID GROUP BY t.REL_TENANT_ID HAVING count(a.CSN)>1`, 5);
    w.add(c1(32), `SELECT t.REL_TENANT_ID FROM V_TENANT t JOIN T_CURRENT_ALARM a ON t.REL_TENANT_ID=a.TENANTID WHERE a.METYPE='Switch' GROUP BY t.REL_TENANT_ID HAVING count(a.CSN)>1`, 3);

    // G FC/协作归属、同 IP 一致性、交叉矩阵（033–038）
    w.add(c1(33), `SELECT d.id FROM ${FC} d JOIN V_SITE s ON d.projectId=s.SITE_ID JOIN V_TENANT t ON s.TENANT_ID=t.REL_TENANT_ID`, 10);
    w.add(c1(34), `SELECT d.id FROM ${COL} d JOIN V_TENANT t ON d.tenantId=t.REL_TENANT_ID`, 10);
    w.add(c1(35), `SELECT d.tenantId FROM ${TERM} d JOIN V_TENANT t ON d.tenantId=t.REL_TENANT_ID GROUP BY d.tenantId`, 5);
    w.add(c1(36), `SELECT dom FROM (SELECT '服务器' AS dom, d.id FROM ${SRV} d JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE d.ipAddress='192.0.2.1' AND s.NAME='江州总部' UNION ALL SELECT '存储', d.id FROM ${STO} d JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE d.ipAddress='192.0.2.1' AND s.NAME='江州总部' UNION ALL SELECT '光接入', d.id FROM ${PON} d JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE d.ipAddress='192.0.2.1' AND s.NAME='江州总部')`, 3, `协作设备 ${COL} 模型未声明到站点关系，projectId 为项目 ID 非站点外键，归属站点无法确定；服务器/存储/PON 三域确认江州总部，协作如实报未知，结论为无法判定四台全部一致，不得臆断协作 projectId 为站点 ID`);
    w.extra(c1(36), resources(COL, "d.ipAddress='192.0.2.1'"), 1);
    w.add(c1(37), `SELECT projectId, dom FROM (${unionDom(siteDomains)}) GROUP BY projectId, dom`, 10 * siteDomains.length);
    w.add(c1(38), `SELECT tenantId, dom FROM (${unionDom(primaryDomains)}) GROUP BY tenantId, dom`, 5 * primaryDomains.length);
  },

  counterexamples: [
    { questionId: c1(5), checkIndex: 0, sql: `UPDATE ${STO} SET name='C1-已改名-01' WHERE name='C1-同名设备-01'`, sharedFixture: false },
    { questionId: c1(9), checkIndex: 1, sql: "UPDATE PhysicalServerDisk SET parentResId='x' WHERE name='C1-服务器盘-01'", sharedFixture: false },
    { questionId: c1(10), checkIndex: 1, sql: "DELETE FROM EnterpriseOpticalModule WHERE id='EnterpriseOpticalModule-C1-net-opt'", sharedFixture: false },
    { questionId: c1(11), checkIndex: 1, sql: "DELETE FROM SYS_Chassis WHERE name='C1-存储机框-01'", sharedFixture: false },
    { questionId: c1(12), checkIndex: 1, sql: "UPDATE PhysicalServerPSU SET unifiedHealthStatus=0 WHERE name='C1-服务器电源-01'", sharedFixture: false },
    { questionId: c1(13), checkIndex: 1, sql: "UPDATE SYS_StorageDisk SET parentResId='x' WHERE name='C1-存储盘-01'", sharedFixture: false },
    {
      questionId: c1(21),
      checkIndex: 1,
      sql: anchor => `DELETE FROM PonDeviceKPI WHERE ts < '${new Date(Date.parse(anchor) - 3 * 86400000).toISOString()}'`,
      // 破坏「全表 7 天有数据」只能删整表旧样本，D5/D6 的 OLT 指标见证同读该表，属共享夹具
      sharedFixture: true,
    },
  ],
};
