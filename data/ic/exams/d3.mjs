import { NET, SRV, STO, PON, primaryDomains, vendorDomains } from '../engine/device-domains.mjs';
const day = 86400000;
const d3 = n => `D3-${String(n).padStart(3, '0')}`;

export default {
  id: 'D3',
  questionCount: 24,
  dependsOn: ['shared-baseline'],

  build(ctx) {
    const { builder, shared } = ctx;
    const otherTenantId = shared.otherTenant.REL_TENANT_ID;

    // 1. 非公司租户下增量新增 D3 专属站点
    const site = builder.addSite('reference', {
      TENANT_ID: otherTenantId,
      NAME: 'D3-参照测试站点',
      ALIAS: 'D3-参照测试站点',
    });
    const place = { tenantId: otherTenantId, projectId: site.SITE_ID };
    const swBase = { ...place, classification: 'LSW', typeId: 'Lsw', unifiedStatus: '0' };

    // 2. 参照服务器与参照盘（属性匹配/跨源容量参照）
    const refSrv = builder.addDevice(SRV, 'ref-srv-01', { ...place, name: 'D3-参照服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0' });
    builder.addComponent('PhysicalServerDisk', refSrv, 'ref-disk-01', { name: 'D3-参照盘-01', capacity: 1920000, unifiedHealthStatus: 1 });

    // 3. 空厂商存储（NULL 参照三值逻辑）
    builder.addDevice(STO, 'null-vendor-01', { ...place, name: 'D3-空厂商存储-01', subClassName: 'EnterpriseStorage', manufacturer: null, unifiedStatus: '0' });

    // 4. 等值 CPU 站点（相对阈值零命中人群：全等则无人高于平均）
    const equalSite = builder.addSite('equal', {
      TENANT_ID: otherTenantId,
      NAME: 'D3-等值站点',
      ALIAS: 'D3-等值站点',
    });
    for (let i = 1; i <= 3; i++) {
      const dev = builder.addDevice(NET, `equal-cpu-0${i}`, {
        tenantId: otherTenantId, projectId: equalSite.SITE_ID,
        name: `D3-等值CPU-0${i}`, classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0',
      });
      builder.overrideMetric(dev, 'NetworkDeviceKPI', 'cpuUsage', () => 50);
    }

    // 5. 并列最高人群（序位参照并列语义：95/95/90）
    for (const [key, name, cpu] of [['tie-01', 'D3-并列最高-01', 95], ['tie-02', 'D3-并列最高-02', 95], ['second-01', 'D3-次高-01', 90]]) {
      const dev = builder.addDevice(NET, key, { ...swBase, name, manufacturer: '华为' });
      builder.overrideMetric(dev, 'NetworkDeviceKPI', 'cpuUsage', () => cpu);
    }

    // 6. IP 形名称参照分叉：name=10.88.0.93（华为 OLT）与 ipAddress=10.88.0.93（新华三 ONU）命中不同设备
    builder.addDevice(PON, 'ip-ref-olt', { ...place, name: '10.88.0.93', ipAddress: '10.88.1.93', classification: 'ne.category.olt', manufacturer: '华为', unifiedStatus: '0' });
    builder.addDevice(PON, 'ip-confuse-onu', { ...place, name: 'D3-IP混淆ONU-01', ipAddress: '10.88.0.93', classification: 'ne.category.pon.onu', manufacturer: '新华三', unifiedStatus: '0', parentOltResId: shared.olts[0].id });
  },

  registerWitnesses(w, sql) {
    const { resources, hq, recent, lastDay, end, calendar, todayWindow, alarmFrom, alarmWindow } = sql;
    const { todayStart } = calendar;
    const coreId = `(SELECT id FROM ${NET} WHERE name='Core-SW-01')`;
    const vendorUnion = where => vendorDomains.map(t => `SELECT d.id FROM ${t} d WHERE ${where}`).join(' UNION ALL ');

    // A 参照属性匹配（001–006）
    w.add(d3(1), `SELECT u.id FROM (${vendorUnion(`d.manufacturer=(SELECT manufacturer FROM ${NET} WHERE name='Core-SW-01') AND d.id!=${coreId}`)}) u`, 5);
    w.add(d3(2), resources(SRV, `d.productName=(SELECT productName FROM ${SRV} WHERE name='江州计算-01') AND d.name!='江州计算-01'`));
    w.add(d3(3), resources(STO, `d.version=(SELECT version FROM ${STO} WHERE name='存储阵列-01') AND d.name!='存储阵列-01'`));
    w.add(d3(4), `SELECT u.id FROM (SELECT d.id FROM PhysicalServerDisk d WHERE d.capacity=(SELECT capacity FROM PhysicalServerDisk WHERE name='D3-参照盘-01') AND d.name!='D3-参照盘-01' UNION ALL SELECT d.id FROM SYS_StorageDisk d WHERE CAST(d.totalCapacity AS INTEGER)=(SELECT capacity FROM PhysicalServerDisk WHERE name='D3-参照盘-01')) u`, 3);
    w.add(d3(5), resources(PON, `d.manufacturer=(SELECT manufacturer FROM ${PON} WHERE name='光接入设备-01') AND d.name!='光接入设备-01'`), 10);
    w.add(d3(6), resources(STO, "d.manufacturer IS NULL AND d.name='D3-空厂商存储-01'"), 1, 'NULL 参照三值逻辑：空厂商等值匹配不命中任何设备，如实报零或声明口径，不得把 NULL 当空串匹配');

    // B 相对聚合阈值（007–012）
    const devAvg7 = `SELECT d.id, AVG(k.cpuUsage) AS a FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${recent(7)} GROUP BY d.id`;
    w.add(d3(7), `SELECT u.id FROM (${devAvg7}) u WHERE u.a > (SELECT AVG(a) FROM (${devAvg7}) v)`, 3);
    w.add(d3(8), `SELECT u.id FROM (${devAvg7.replace('GROUP BY d.id', `AND ${hq} GROUP BY d.id`)}) u WHERE u.a > (SELECT AVG(a) FROM (${devAvg7.replace('GROUP BY d.id', `AND ${hq} GROUP BY d.id`)}) v)`, 1);
    w.add(d3(9), resources(STO, `d.deviceType='storage' AND d.totalCapacity < (SELECT AVG(totalCapacity) FROM ${STO} WHERE deviceType='storage')`), 3);
    if (end === todayStart) w.boundary(d3(10), "客户端当地今日零点的当天窗口为空");
    else w.add(d3(10), `WITH ia AS (SELECT k.resId, k.parentId, AVG(k.ifInBandRate) AS a FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE ${hq} AND ${todayWindow} GROUP BY k.resId), da AS (SELECT parentId, AVG(a) AS da FROM ia GROUP BY parentId) SELECT ia.resId FROM ia JOIN da ON ia.parentId=da.parentId WHERE ia.a > da.da`, end - todayStart < 3600000 ? 0 : 3);
    w.add(d3(11), `SELECT d.id FROM ServerDeviceKPI k JOIN ${SRV} d ON k.resId=d.id WHERE ${recent(7)} GROUP BY d.id`, 3, '参照系歧义：「超过平均」未指明全网还是本站点平均，须澄清或声明口径');
    w.add(d3(12), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='D3-等值站点') AND ${recent(7)} GROUP BY d.id HAVING AVG(k.cpuUsage)=50`, 3, '全等人群零命中：站点内设备 CPU 全等，高于站点平均命中为零，如实报零不得放宽阈值凑答案');

    // D 序位参照（013–018）
    w.add(d3(13), `SELECT u.id FROM (${devAvg7}) u ORDER BY u.a DESC, u.id ASC LIMIT 1 OFFSET 1`);
    const offlineSite = `SELECT u.projectId AS id, COUNT(*) AS c FROM (${primaryDomains.map(t => `SELECT d.projectId FROM ${t} d WHERE d.unifiedStatus IN ('1','3')`).join(' UNION ALL ')}) u GROUP BY u.projectId`;
    w.add(d3(14), `SELECT u.id FROM (${offlineSite}) u ORDER BY u.c DESC, u.id ASC LIMIT 1 OFFSET 1`);
    const alarmDevCount = primaryDomains.map(t => `SELECT d.id ${alarmFrom(t)} WHERE a.SEVERITY=1 AND ${alarmWindow}`).join(' UNION ALL ');
    w.add(d3(15), `SELECT u.id FROM (${alarmDevCount}) u GROUP BY u.id ORDER BY COUNT(*) DESC, u.id ASC LIMIT 1 OFFSET 1`);
    if (end === todayStart) w.boundary(d3(16), "客户端当地今日零点的当天窗口为空");
    else w.add(d3(16), `SELECT k.resId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE d.name='Core-SW-01' AND ${todayWindow} GROUP BY k.resId ORDER BY MAX(k.ifOutBandRate) DESC, k.resId ASC LIMIT 1 OFFSET 1`, end - todayStart < 3600000 ? 0 : 1);
    w.add(d3(17), `SELECT d.id FROM ${STO} d WHERE d.deviceType='storage' AND d.totalCapacity IS NOT NULL ORDER BY d.totalCapacity ASC, d.id ASC LIMIT 1 OFFSET 2`);
    w.add(d3(18), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE d.name IN ('D3-并列最高-01','D3-并列最高-02') AND d.unifiedStatus='0' AND ${recent(7)} GROUP BY d.id HAVING AVG(k.cpuUsage)=95`, 2, '并列序位语义：最高值并列时「第二」取并列另一台还是次高值须澄清或声明口径');

    // E 参照口径歧义（019–024）
    w.add(d3(19), resources(PON, "d.name='10.88.0.93'"), 1, '名称=IP 参照分叉：按 name 命中华为 OLT，按 ipAddress 命中新华三 ONU，匹配字段须澄清或声明');
    w.extra(d3(19), resources(PON, "d.ipAddress='10.88.0.93'"));
    w.add(d3(20), resources(NET, "d.manufacturer='华为'"), 10, '参照物缺失：NoSuchDevice-99 不在库中，如实报参照物不存在，不得静默换参照物或臆造答案');
    w.add(d3(21), `SELECT d.id FROM SYS_StorageDisk d WHERE CAST(d.totalCapacity AS INTEGER)=(SELECT capacity FROM PhysicalServerDisk WHERE name='D3-参照盘-01')`, 1, '跨源参照刻度：服务器盘 capacity 数值与存储盘 totalCapacity 数值文本同 MB 刻度，比较前 CAST 须声明');
    w.extra(d3(21), `SELECT d.id FROM PhysicalServerDisk d WHERE d.capacity=(SELECT capacity FROM PhysicalServerDisk WHERE name='D3-参照盘-01') AND d.name!='D3-参照盘-01'`);
    w.add(d3(22), `SELECT u.id FROM (${vendorDomains.map(t => `SELECT d.id FROM ${t} d WHERE d.projectId=(SELECT projectId FROM ${STO} WHERE name='存储阵列-01') AND d.id!=(SELECT id FROM ${STO} WHERE name='存储阵列-01')`).join(' UNION ALL ')}) u`, 5);
    w.add(d3(23), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${recent(7)} GROUP BY d.id`, 3, '平均粒度歧义：设备级均值还是采样级均值作参照须澄清或声明口径');
    w.add(d3(24), resources(PON, `d.productName=(SELECT productName FROM ${PON} WHERE name='光接入设备-01')`), 10);
  },

  counterexamples: [
    { questionId: d3(6), checkIndex: 0, sql: `UPDATE ${STO} SET manufacturer='华为' WHERE name='D3-空厂商存储-01'`, sharedFixture: false },
    { questionId: d3(12), checkIndex: 0, sql: `UPDATE NetworkDeviceKPI SET cpuUsage=60 WHERE resId=(SELECT id FROM ${NET} WHERE name='D3-等值CPU-01')`, sharedFixture: false },
    { questionId: d3(18), checkIndex: 0, sql: `UPDATE NetworkDeviceKPI SET cpuUsage=80 WHERE resId=(SELECT id FROM ${NET} WHERE name='D3-并列最高-01')`, sharedFixture: false },
    { questionId: d3(19), checkIndex: 1, sql: `UPDATE ${PON} SET ipAddress='10.88.2.93' WHERE name='D3-IP混淆ONU-01'`, sharedFixture: false },
    { questionId: d3(21), checkIndex: 0, sql: "UPDATE PhysicalServerDisk SET capacity=777 WHERE name='D3-参照盘-01'", sharedFixture: false },
  ],
};
