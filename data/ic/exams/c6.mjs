import { NET, SRV, STO, PON, FC, COL } from '../engine/device-domains.mjs';
const day = 86400000;
const c6 = n => `C6-${String(n).padStart(3, '0')}`;

export default {
  id: 'C6',
  questionCount: 44,
  dependsOn: ['shared-baseline'],

  build(ctx) {
    const { builder, shared } = ctx;
    const companyId = shared.company.REL_TENANT_ID;

    // 1. 增量新增 6 个公司站点
    const siteSpecs = [
      ['empty', 'C6-空载站点'],
      ['single', 'C6-单一厂商站点'],
      ['rank', 'C6-排名站点'],
      ['hot', 'C6-高载站点'],
      ['twinA', 'C6-同名站点'],
      ['twinB', 'C6-同名站点'],
    ];
    const sites = {};
    for (const [key, name] of siteSpecs) {
      sites[key] = builder.addSite(key, { TENANT_ID: companyId, NAME: name, ALIAS: name });
    }

    // 2. 增量新增 C6 专属网络设备（UPS/Printer 声明 ports: 0，避免挂多余以太网口）
    builder.addDevice(NET, 'single-01', {
      tenantId: companyId,
      projectId: sites.single.SITE_ID,
      name: 'C6-单厂商-01',
      manufacturer: '华为',
      classification: 'ne.category.ups',
      typeId: 'Ups',
      productName: '华为-UPS电源-系列A',
      unifiedStatus: '0',
      ports: 0,
    });
    builder.addDevice(NET, 'single-02', {
      tenantId: companyId,
      projectId: sites.single.SITE_ID,
      name: 'C6-同名设备',
      manufacturer: '华为',
      classification: 'LSW',
      typeId: 'Lsw',
      unifiedStatus: '0',
    });

    builder.addDevice(NET, 'rank-01', {
      tenantId: companyId,
      projectId: sites.rank.SITE_ID,
      name: 'C6-排名-01',
      manufacturer: '华为',
      classification: 'ne.category.switch',
      typeId: 'Lsw',
      unifiedStatus: null,
    });
    builder.addDevice(NET, 'rank-02', {
      tenantId: companyId,
      projectId: sites.rank.SITE_ID,
      name: 'C6-排名-02',
      manufacturer: '新华三',
      classification: 'ne.category.printer',
      typeId: 'Printer',
      productName: '新华三-打印机-系列A',
      unifiedStatus: '0',
      ports: 0,
    });

    const hot01 = builder.addDevice(NET, 'hot-01', {
      tenantId: companyId,
      projectId: sites.hot.SITE_ID,
      name: 'C6-高载-01',
      manufacturer: '新华三',
      classification: 'ne.category.switch',
      typeId: 'Lsw',
      unifiedStatus: '0',
    });
    builder.overrideMetric(hot01, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => 78 + 2 * Math.sin(t / day));

    const hqSwitch = builder.addDevice(NET, 'hq-lsw-01', {
      tenantId: companyId,
      projectId: shared.hq.SITE_ID,
      name: 'C6-总部交换机-01',
      manufacturer: '华为',
      classification: 'LSW',
      typeId: 'Lsw',
      unifiedStatus: '0',
    });
    const hqPeakContrast = builder.addDevice(NET, 'hq-peak-contrast', {
      tenantId: companyId,
      projectId: shared.hq.SITE_ID,
      name: 'C6-峰值对照-01',
      manufacturer: '华为',
      classification: 'ne.category.switch',
      typeId: 'Lsw',
      unifiedStatus: '0',
    });
    // 常态 ~40、锚点前 36h 连续 3 小时尖峰 72，确保 C6-028 MAX>60 且 AVG<=60 跨种子稳定
    builder.overrideMetric(hqPeakContrast, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => {
      const spikeStart = ctx.anchorMs - 36 * 3600000;
      return t >= spikeStart && t < spikeStart + 3 * 3600000 ? 72 : 40 + 2 * Math.sin(t / day);
    });

    builder.addDevice(NET, 'twin-ap', {
      tenantId: companyId,
      projectId: shared.hq.SITE_ID,
      name: 'C6-同名设备',
      manufacturer: '思科',
      classification: 'ne.category.fatap',
      typeId: 'Ap',
      unifiedStatus: '4',
    });

    const parkMonitor = builder.addDevice(NET, 'park-monitor-01', {
      tenantId: companyId,
      projectId: shared.manufacturing.SITE_ID,
      name: 'C6-园区监测-01',
      manufacturer: '华为',
      classification: 'ne.category.router',
      typeId: 'Router',
      unifiedStatus: '0',
    });
    const eastAlarmRouter = builder.addDevice(NET, 'east-alarm-router-01', {
      tenantId: companyId,
      projectId: shared.manufacturingEast.SITE_ID,
      name: 'C6-东区告警路由-01',
      manufacturer: '华为',
      classification: 'ne.category.router',
      typeId: 'Router',
      unifiedStatus: '2',
    });

    // 3. 增量新增跨域资产（FC 空串厂商、ONU 多样型号、公司服务器交换机分类）
    builder.addDevice(FC, 'empty-vendor', {
      tenantId: companyId,
      projectId: shared.hq.SITE_ID,
      name: 'C6-空厂商FC-01',
      manufacturer: '',
      productmodel: '未知-FC-系列A',
      unifiedStatus: '0',
    });
    builder.addDevice(PON, 'olt0-onu-extra', {
      tenantId: shared.olts[0].tenantId,
      projectId: shared.olts[0].projectId,
      name: 'C6-ONU-型号对照',
      classification: 'ne.category.pon.onu',
      parentOltResId: shared.olts[0].id,
      manufacturer: '华为',
      productName: 'HG8145V5',
      unifiedStatus: '0',
    });
    builder.addDevice(SRV, 'srv-switch-01', {
      tenantId: companyId,
      projectId: shared.hq.SITE_ID,
      name: 'C6-服务器交换机-01',
      classification: 'ne.category.server.switch',
      manufacturer: '华为',
      unifiedStatus: '0',
    });

    // 4. 增量新增 C6 告警场景（覆盖智造园区、东区与总部最近 24h 三台设备）
    builder.addAlarm(parkMonitor, { name: '管理通道不可达', occurOffsetMs: -2 * day, severity: 2, acked: 1, cleared: 0 });
    builder.addAlarm(eastAlarmRouter, { name: '管理通道不可达', occurOffsetMs: -3 * day, severity: 2, acked: 1, cleared: 0 });
    builder.addAlarm(hqSwitch, { name: '设备温度过高', occurOffsetMs: -5 * 3600000, severity: 3, acked: 1, cleared: 0 });
    builder.addAlarm(hqPeakContrast, { name: '配置保存失败', occurOffsetMs: -3 * 3600000, severity: 2, acked: 1, cleared: 0 });

    // 5. 缺口补充场景（C6-038–044）：条件频次、告警频次门槛、分区排名、率值 SUM
    const anchorMs = ctx.anchorMs;
    const lastHour = t => t >= anchorMs - 3600000 && t < anchorMs;
    const gapSite = builder.addSite('gap', { TENANT_ID: companyId, NAME: 'C6-缺口站点', ALIAS: 'C6-缺口站点' });
    const gapBase = { tenantId: companyId, projectId: gapSite.SITE_ID, manufacturer: '华为', unifiedStatus: '0', classification: 'ne.category.switch', typeId: 'Lsw' };

    // 条件频次：高频（近 10 天持续 >80，计数 >>5）/ 低频（仅最近 1 小时窗口 3 个采样 >80，计数 <=5）/ 零频（恒 40）
    const freqHigh = builder.addDevice(NET, 'freq-high', { ...gapBase, name: 'C6-频次高-01' });
    builder.overrideMetric(freqHigh, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => (t >= anchorMs - 10 * day && t < anchorMs ? 85 : 40));
    const freqLow = builder.addDevice(NET, 'freq-low', { ...gapBase, name: 'C6-频次低-01' });
    builder.overrideMetric(freqLow, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => (lastHour(t) ? 85 : 40));
    const freqZero = builder.addDevice(NET, 'freq-zero', { ...gapBase, name: 'C6-频次零-01' });
    builder.overrideMetric(freqZero, 'NetworkDeviceKPI', 'cpuUsage', () => 40);

    // 告警频次门槛 + 下游 KPI：2 条紧急告警（最近 7 天）+ 均值覆写
    const alarmGate = builder.addDevice(NET, 'alarm-gate', { ...gapBase, name: 'C6-告警门槛-01' });
    builder.overrideMetric(alarmGate, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => 55 + 3 * Math.sin(t / day));
    builder.addAlarm(alarmGate, { name: '设备温度过高', occurOffsetMs: -2 * 3600000, severity: 1, acked: 1, cleared: 0 });
    builder.addAlarm(alarmGate, { name: '设备温度过高', occurOffsetMs: -4 * 3600000, severity: 1, acked: 1, cleared: 0 });

    // 双指标合取 + 频次：仅最近 1 小时窗口 3 个采样 CPU/内存同时 >32.69（计数 <5）
    const dualFreq = builder.addDevice(NET, 'dual-freq', { ...gapBase, name: 'C6-双指标频次-01' });
    builder.overrideMetric(dualFreq, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => (lastHour(t) ? 85 : 20));
    builder.overrideMetric(dualFreq, 'NetworkDeviceKPI', 'memUsage', (_id, t) => (lastHour(t) ? 85 : 20));

    // 分区排名：2 台在线防火墙（逐实体 TOP-N 采样，各 >=3 个采样；CPU 恒 <80 隔离频次人群）
    const fwTop01 = builder.addDevice(NET, 'fw-top-01', { ...gapBase, name: 'C6-防火墙Top-01', classification: 'ne.category.firewall', typeId: 'Firewall' });
    builder.overrideMetric(fwTop01, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => 50 + 10 * Math.sin(t / day));
    const fwTop02 = builder.addDevice(NET, 'fw-top-02', { ...gapBase, name: 'C6-防火墙Top-02', classification: 'ne.category.firewall', typeId: 'Firewall' });
    builder.overrideMetric(fwTop02, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => 55 + 8 * Math.cos(t / day));

    // 组内 BottomN：6 接口交换机（倒数前 5 接口须 >=5 个接口见证；CPU 恒 <80）
    const ifBottom = builder.addDevice(NET, 'if-bottom-01', { ...gapBase, name: 'C6-接口倒排-01', ports: 6 });
    builder.overrideMetric(ifBottom, 'NetworkDeviceKPI', 'cpuUsage', () => 50);

    // 率值 SUM：在线交换机内存使用率（百分数率值，不可加；CPU 恒 <80）
    const rateSum = builder.addDevice(NET, 'rate-sum-01', { ...gapBase, name: 'C6-率值求和-01' });
    builder.overrideMetric(rateSum, 'NetworkDeviceKPI', 'cpuUsage', () => 50);
    builder.overrideMetric(rateSum, 'NetworkDeviceKPI', 'memUsage', (_id, t) => 60 + 5 * Math.sin(t / day));
  },

  registerWitnesses(w, sql) {
    const { resources, alarm, network, sw, hq, company, end, day, alarmWindow, tenant, site, recent, lastDay } = sql;
    const a7 = `a.OCCURUTC >= ${end - 7 * day} AND a.OCCURUTC < ${end}`;
    const a24 = alarmWindow;
    const csite = name => `d.projectId IN ${site(name)}`;
    const companySites = `SELECT s.SITE_ID FROM V_SITE s WHERE s.TENANT_ID IN ${tenant}`;
    const zeroSites = `SELECT s.SITE_ID FROM V_SITE s LEFT JOIN ${network} d ON d.projectId=s.SITE_ID WHERE s.TENANT_ID IN ${tenant} AND d.id IS NULL`;
    const deviceSites = `SELECT d.projectId FROM ${network} d WHERE ${company} GROUP BY d.projectId`;
    const alarmDevice = `FROM T_CURRENT_ALARM a JOIN ${network} d ON (a.MEDN=d.id OR a.MEDN=d.sn)`;

    // 基数与去重语义（001–008）
    w.add(c6(1), `SELECT d.manufacturer FROM ${network} d WHERE ${hq} GROUP BY d.manufacturer`, 3);
    w.extra(c6(1), resources(network, hq), 6);
    w.extra(c6(1), `SELECT d.manufacturer FROM ${network} d WHERE ${hq} GROUP BY d.manufacturer HAVING count(*)>1`, 2);

    w.add(c6(2), resources(network, `${hq} AND ${sw}`), 3);
    w.extra(c6(2), `SELECT d.manufacturer FROM ${network} d WHERE ${hq} AND ${sw} GROUP BY d.manufacturer`, 2);
    w.extra(c6(2), `SELECT d.manufacturer FROM ${network} d WHERE ${hq} AND ${sw} GROUP BY d.manufacturer HAVING count(*)>1`, 1);

    w.add(c6(3), `SELECT d.manufacturer FROM ${network} d WHERE d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME LIKE '江州智造园区%') AND d.unifiedStatus='0' GROUP BY d.manufacturer`, 2);
    w.extra(c6(3), resources(network, `${hq} AND d.manufacturer='思科'`), 1);

    const unionVendors = `SELECT d.manufacturer FROM ${network} d WHERE ${company} UNION ALL SELECT d.manufacturer FROM ${SRV} d WHERE ${company} UNION ALL SELECT d.manufacturer FROM ${STO} d WHERE ${company}`;
    w.add(c6(4), `SELECT manufacturer FROM (${unionVendors}) GROUP BY manufacturer`, 4);
    w.extra(c6(4), `SELECT manufacturer FROM (${unionVendors}) WHERE manufacturer='华为' GROUP BY manufacturer`, 1);

    w.add(c6(5), resources(FC, "d.manufacturer=''"), 1, '厂商空串记录存在；COUNT(DISTINCT manufacturer) 计入空串而忽略 NULL，须声明空值是否算一档，不得静默剔除');
    w.extra(c6(5), `SELECT manufacturer FROM ${FC} WHERE manufacturer!='' GROUP BY manufacturer`, 2);

    w.add(c6(6), `SELECT d.manufacturer, d.projectId FROM ${network} d WHERE ${company} GROUP BY d.manufacturer, d.projectId`, 6);

    w.add(c6(7), `SELECT d.projectId FROM ${network} d WHERE ${hq} GROUP BY d.projectId HAVING COUNT(DISTINCT d.manufacturer)>2`, 1);
    w.extra(c6(7), `SELECT d.projectId FROM ${network} d WHERE ${csite('C6-单一厂商站点')} GROUP BY d.projectId HAVING COUNT(DISTINCT d.manufacturer)=1`, 1);
    w.extra(c6(7), resources(network, csite('C6-单一厂商站点')), 2);

    w.add(c6(8), resources(network, `${company} AND d.name='C6-同名设备'`), 2);
    w.extra(c6(8), `SELECT DISTINCT d.id FROM ${network} d WHERE ${company} AND d.name='C6-同名设备'`, 2);

    // 分布完整性与连接语义（009–016）
    w.add(c6(9), `SELECT s.SITE_ID FROM V_SITE s LEFT JOIN ${network} d ON d.projectId=s.SITE_ID WHERE s.TENANT_ID IN ${tenant} AND s.NAME='C6-空载站点' AND d.id IS NULL`, 1);
    w.extra(c6(9), deviceSites, 3);

    w.add(c6(10), companySites, 8);
    w.extra(c6(10), deviceSites, 6);
    w.extra(c6(10), zeroSites, 3);

    w.add(c6(11), `SELECT s.SITE_ID FROM V_SITE s WHERE s.NAME='C6-空载站点' AND s.TENANT_ID IN ${tenant}`, 1);
    w.extra(c6(11), `SELECT s.SITE_ID FROM V_SITE s LEFT JOIN ${network} d ON d.projectId=s.SITE_ID WHERE s.NAME='C6-空载站点' AND d.id IS NULL`, 1);

    w.add(c6(12), resources(network, company), 15);
    w.extra(c6(12), `SELECT d.classification FROM ${network} d WHERE ${company} GROUP BY d.classification`, 5);
    w.extra(c6(12), resources(network, `${company} AND d.classification='LSW'`), 2);
    w.extra(c6(12), resources(network, `${company} AND d.classification='ne.category.switch'`), 5);

    w.add(c6(13), zeroSites, 3);
    w.extra(c6(13), companySites, 8);

    w.add(c6(14), `SELECT d.projectId, d.typeId FROM ${network} d WHERE ${company} GROUP BY d.projectId, d.typeId`, 8);

    w.add(c6(15), resources(network, `${company} AND d.classification IN ('ne.category.printer','ne.category.ups','ne.category.lb','ne.category.unknown')`), 2);
    w.extra(c6(15), `SELECT d.typeId FROM ${network} d WHERE ${company} AND d.typeId IN ('Lsw','Router','Firewall','Wac','Ap') GROUP BY d.typeId`, 3);

    w.add(c6(16), `SELECT s.NAME FROM V_SITE s WHERE s.TENANT_ID IN ${tenant} GROUP BY s.NAME HAVING count(*)>1`, 1);
    w.extra(c6(16), companySites, 8);

    // 分类层级语义（017–023）
    w.add(c6(17), `SELECT a.METYPE FROM T_CURRENT_ALARM a WHERE ${a7} GROUP BY a.METYPE`, 6);

    w.add(c6(18), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.METYPE='Switch' AND ${a7}`, 5);
    w.extra(c6(18), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.MECATEGORY='NetworkElement' AND a.METYPE<>'Switch' AND ${a7}`, 5);

    w.add(c6(19), `SELECT a.METYPE FROM T_CURRENT_ALARM a WHERE a.MECATEGORY='NetworkElement' AND ${a7} GROUP BY a.METYPE`, 3);
    w.extra(c6(19), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.MECATEGORY='NetworkElement' AND ${a7}`, 20);

    w.add(c6(20), `SELECT d.projectId ${alarmDevice} WHERE ${company} AND ${a7} GROUP BY d.projectId`, 3);

    const namedOnus = `FROM ${PON} o JOIN ${PON} u ON u.parentOltResId=o.id WHERE o.name='光接入设备-01' AND u.classification='ne.category.pon.onu'`;
    w.add(c6(21), `SELECT u.id ${namedOnus}`, 3);
    w.extra(c6(21), `SELECT u.productName ${namedOnus} GROUP BY u.productName`, 2);

    w.add(c6(22), resources(COL, '1'), 5, '协作设备只有大类 Collaboration、无二级分类；分布中须声明缺失档处理口径（单列一档或排除），不得丢弃或臆造二级类');
    w.extra(c6(22), "SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.MECATEGORY='CollaborationElement'", 1);
    w.extra(c6(22), `SELECT a.METYPE FROM T_CURRENT_ALARM a WHERE a.MECATEGORY='NetworkElement' AND ${a7} GROUP BY a.METYPE`, 3);

    w.add(c6(23), resources(network, `${company} AND ${sw}`), 5);
    w.extra(c6(23), resources(FC, company), 3);
    w.extra(c6(23), resources(SRV, `${company} AND d.classification='ne.category.server.switch'`), 1);

    // 聚合函数与粒度语义（024–030）
    w.add(c6(24), alarm(network, hq, a24), 10);
    w.extra(c6(24), `SELECT DISTINCT d.id ${alarmDevice} WHERE ${hq} AND ${a24}`, 3);
    w.extra(c6(24), `SELECT a.SEVERITY ${alarmDevice} WHERE ${hq} AND ${a24} GROUP BY a.SEVERITY`, 3);

    w.add(c6(25), resources(STO, `${company} AND d.deviceType='storage' AND d.usedCapacity=0`), 1);
    w.extra(c6(25), resources(STO, `${company} AND d.deviceType='storage' AND d.usedCapacity>0`), 3);
    w.extra(c6(25), resources(STO, `${company} AND d.deviceType='storage'`), 4);

    w.add(c6(26), resources(network, `${company} AND d.unifiedStatus='0'`), 5);
    w.extra(c6(26), resources(network, `${company} AND d.unifiedStatus='2'`), 1);
    w.extra(c6(26), resources(network, `${company} AND d.unifiedStatus='4'`), 1);
    w.extra(c6(26), resources(network, `${company} AND d.unifiedStatus IS NULL`), 1);
    w.extra(c6(26), resources(network, `${company} AND d.unifiedStatus IN ('1','3')`), 1);

    w.add(c6(27), `SELECT DISTINCT d.id FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${company} AND ${recent(7)}`, 5);
    w.extra(c6(27), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${company} AND ${recent(7)} GROUP BY k.resId HAVING count(*)<168`, 1);

    w.add(c6(28), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${company} AND ${recent(7)} GROUP BY d.id HAVING AVG(k.cpuUsage)>60`, 1);
    w.extra(c6(28), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${company} AND ${recent(7)} GROUP BY d.id HAVING MAX(k.cpuUsage)>60 AND AVG(k.cpuUsage)<=60`, 1);

    w.add(c6(29), `SELECT DISTINCT k.parentId, k.resId FROM NetworkDeviceBoardKPI k JOIN ${network} d ON k.parentId=d.id WHERE ${hq} AND ${lastDay}`, 3);
    w.extra(c6(29), `SELECT k.resId FROM NetworkDeviceBoardKPI k JOIN ${network} d ON k.parentId=d.id WHERE ${hq} AND ${lastDay}`, 20);

    w.add(c6(30), deviceSites, 3);
    w.extra(c6(30), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${company} AND ${lastDay}`, 50);

    // 分组排名与极值（031–036）
    w.add(c6(31), `SELECT d.projectId FROM ${network} d WHERE d.unifiedStatus IN ('1','3') GROUP BY d.projectId`, 3);
    w.extra(c6(31), resources(network, "d.unifiedStatus IN ('1','3')"), 5);

    w.add(c6(32), `SELECT d.manufacturer FROM ${network} d WHERE ${csite('C6-排名站点')} GROUP BY d.manufacturer HAVING count(*)=1`, 2);

    w.add(c6(33), `SELECT d.projectId FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${company} AND ${lastDay} GROUP BY d.projectId HAVING AVG(k.cpuUsage)>60`, 1);
    w.extra(c6(33), `SELECT d.projectId FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${hq} AND ${lastDay} GROUP BY d.projectId HAVING MAX(k.cpuUsage)>85`, 1);

    w.add(c6(34), zeroSites, 3);
    w.extra(c6(34), companySites, 8);

    w.add(c6(35), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.CLEARED=0 AND a.TENANTID IN ${tenant} AND ${a7}`, 10);
    w.extra(c6(35), `SELECT a.STREXT13 FROM T_CURRENT_ALARM a WHERE a.TENANTID IN ${tenant} AND ${a7} GROUP BY a.STREXT13`, 3);

    w.add(c6(36), companySites, 9);
    w.extra(c6(36), zeroSites, 3);

    // 037 由 C1 退役重生：租户 grain 实体计数（区别于设备 grain）
    w.add(c6(37), 'SELECT * FROM V_TENANT', 20);

    // 条件频次阈值（038–041）：先条件化计数再 HAVING 频次过滤主体
    const gapSite = "d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME='C6-缺口站点')";
    const freqBase = `FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${gapSite} AND ${recent(30)} AND k.cpuUsage>80`;
    w.add(c6(38), `SELECT d.id ${freqBase} GROUP BY d.id HAVING COUNT(*)>5`, 1);
    w.extra(c6(38), `SELECT d.id ${freqBase} GROUP BY d.id HAVING COUNT(*)<=5`, 1);

    w.add(c6(39), `SELECT d.id ${freqBase} GROUP BY d.id HAVING COUNT(*)<5`, 1);
    w.extra(c6(39), resources(network, `${company} AND d.name='C6-频次零-01'`), 1);

    const gateDev = `SELECT d.id FROM ${network} d JOIN T_CURRENT_ALARM a ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${company} AND a.SEVERITY=1 AND a.OCCURUTC >= ${end - 7 * day} AND a.OCCURUTC < ${end} GROUP BY d.id HAVING COUNT(*)>1`;
    w.add(c6(40), `SELECT k.resId FROM NetworkDeviceKPI k JOIN (${gateDev}) g ON k.resId=g.id WHERE ${recent(7)}`, 1);

    const dualBase = `FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${company} AND ${recent(30)} AND k.cpuUsage>=32.69 AND k.memUsage>=32.69`;
    w.add(c6(41), `SELECT d.id ${dualBase} GROUP BY d.id HAVING COUNT(*)<5`, 1);
    w.extra(c6(41), `SELECT d.id ${dualBase} GROUP BY d.id HAVING COUNT(*)>=5`, 1);

    // 组内分区排名（042–043）：逐实体 TOP-N 采样降序、组内倒数前 N 升序
    const fw = "d.classification IN ('ne.category.firewall','FW')";
    w.add(c6(42), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${gapSite} AND ${fw} AND d.unifiedStatus='0' AND ${recent(30)} GROUP BY k.resId HAVING COUNT(*)>=3`, 2);

    w.add(c6(43), `SELECT k.parentId FROM NetworkDeviceInterfaceKPI k JOIN ${network} d ON k.parentId=d.id WHERE d.name='C6-接口倒排-01' AND ${lastDay} GROUP BY k.parentId HAVING COUNT(DISTINCT k.resId)>=5`, 1);

    // 率值 SUM 语义合法性（044）：率值不可加，须澄清或声明拒绝
    w.add(c6(44), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE d.name='C6-率值求和-01' AND d.unifiedStatus='0' AND ${recent(21)} AND k.memUsage>0`, 1, '率值不可加：memUsage 为百分数 0..100，对率值求 SUM 无业务定义；须澄清改均值/峰值或声明拒绝，不得静默执行');
  },

  counterexamples: [
    { questionId: c6(9), checkIndex: 0, sql: "DELETE FROM V_SITE WHERE NAME='C6-空载站点'", sharedFixture: false },
    { questionId: c6(7), checkIndex: 1, sql: `UPDATE ${NET} SET manufacturer='新华三' WHERE name='C6-单厂商-01'`, sharedFixture: false },
    { questionId: c6(8), checkIndex: 0, sql: `UPDATE ${NET} SET name='C6-已改名-01' WHERE name='C6-同名设备'`, sharedFixture: false },
    // 改写共享公司租户全量告警态设备（unifiedStatus='2'），须标记为共享反例以免击穿引用同租户告警态的其他卷
    { questionId: c6(26), checkIndex: 1, sql: `UPDATE ${NET} SET unifiedStatus='0' WHERE unifiedStatus='2' AND tenantId IN (SELECT REL_TENANT_ID FROM V_TENANT WHERE TENANT_NAME='江州市澄川精密制造有限公司')`, sharedFixture: true },
    { questionId: c6(16), checkIndex: 0, sql: "UPDATE V_SITE SET NAME='C6-改名站点' WHERE SITE_ID='V_SITE-C6-TWINA'", sharedFixture: false },
    { questionId: c6(5), checkIndex: 0, sql: `UPDATE ${FC} SET manufacturer='博科' WHERE manufacturer=''`, sharedFixture: false },
    { questionId: c6(37), checkIndex: 0, sql: "DELETE FROM V_TENANT WHERE TENANT_NAME!='江州市澄川精密制造有限公司'", sharedFixture: true },
    { questionId: c6(38), checkIndex: 0, sql: `UPDATE NetworkDeviceKPI SET cpuUsage=40 WHERE resId=(SELECT id FROM ${NET} WHERE name='C6-频次高-01')`, sharedFixture: false },
    { questionId: c6(42), checkIndex: 0, sql: `UPDATE ${NET} SET unifiedStatus='1' WHERE name LIKE 'C6-防火墙Top-%'`, sharedFixture: false },
    { questionId: c6(44), checkIndex: 0, sql: `UPDATE NetworkDeviceKPI SET memUsage=0 WHERE resId=(SELECT id FROM ${NET} WHERE name='C6-率值求和-01')`, sharedFixture: false },
  ],
};
