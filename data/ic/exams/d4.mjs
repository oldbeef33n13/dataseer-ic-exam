import { NET, SRV, STO, PON, primaryDomains } from '../engine/device-domains.mjs';
import { createZonedCalendar } from '../engine/time-zone.mjs';
import { registerPromotedRWitnesses } from './r-week-fixtures.mjs';
const day = 86400000;
const hour = 3600000;
const d4 = n => `D4-${String(n).padStart(3, '0')}`;

export default {
  id: 'D4',
  questionCount: 40,
  dependsOn: ['shared-baseline'],

  build(ctx) {
    const { builder, shared, anchorMs, options, schemaCtx } = ctx;
    const windowDays = options.days;
    const otherTenantId = shared.otherTenant.REL_TENANT_ID;

    // 1. 非公司租户下增量新增 D4 专属站点，承载 OLT 不可达比率人群与卷专属告警/反例
    const site = builder.addSite('window', {
      TENANT_ID: otherTenantId,
      NAME: 'D4-窗口测试站点',
      ALIAS: 'D4-窗口测试站点',
    });
    const place = { tenantId: otherTenantId, projectId: site.SITE_ID };

    // 2. 当日不可达比率人群：6 台 OLT，10.99 网段，MA5800（4 台）/MA5600（2 台）。
    // 直接覆写 PonDeviceKPI.ne_unreachable_rate 的实际采样，使最大值、平均值、最小值和趋势均有区分度。
    for (let i = 0; i < 6; i++) {
      const dev = builder.addDevice(PON, `unreachable-0${i + 1}`, {
        ...place,
        name: `D4-不可达率OLT-0${i + 1}`,
        classification: 'ne.category.olt',
        manufacturer: '华为',
        productName: i < 4 ? 'MA5800' : 'MA5600',
        ipAddress: `10.99.0.${i + 1}`,
        unifiedStatus: '0',
      });
      // 相对锚点随年龄升高，近 3 个当地日均值递减（R20261207-003）；
      // 升幅按考卷窗口天数归一，全窗采样落在 0..100。
      builder.overrideMetric(dev, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => {
        const ageDays = Math.max(0, (anchorMs - t) / day);
        const base = 5 + i * 5;
        const rise = 45 + i * 4;
        return base + rise * (ageDays / windowDays);
      });
    }

    // 2b. 补丁版本 SPH003 人群（D4-031）：2 台 SPH003 + 1 台 SPH002 对照，近 7 天不可达比率有区分度。
    for (let i = 1; i <= 2; i++) {
      const patch = builder.addDevice(PON, `patch-sph003-0${i}`, {
        ...place,
        name: `D4-补丁SPH003-0${i}`,
        classification: 'ne.category.olt',
        manufacturer: '华为',
        productName: 'MA5800',
        nePatchVersion: 'SPH003',
        version: 'V3.2',
        neOsVersion: 'V2.8',
        unifiedStatus: '0',
      });
      builder.overrideMetric(patch, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => (
        10 + i * 4 + (2 + i) * (1 + Math.sin(t / day))
      ));
    }
    builder.addDevice(PON, 'patch-sph002-01', {
      ...place,
      name: 'D4-补丁SPH002-01',
      classification: 'ne.category.olt',
      manufacturer: '华为',
      productName: 'MA5800',
      nePatchVersion: 'SPH002',
      version: 'V3.2',
      neOsVersion: 'V2.8',
      unifiedStatus: '0',
    });

    // 2c. 紧急告警频次人群（D4-032）：>1 条紧急告警的 OLT 与恰好 1 条对照，均带近 3 天不可达采样。
    const multiCrit = builder.addDevice(PON, 'multi-crit-01', {
      ...place,
      name: 'D4-多紧急OLT-01',
      classification: 'ne.category.olt',
      manufacturer: '华为',
      productName: 'MA5800',
      unifiedStatus: '0',
    });
    builder.addAlarm(multiCrit, { name: 'OLT 管理通道异常', severity: 1, acked: 1, cleared: 0, occurOffsetMs: -2 * hour });
    builder.addAlarm(multiCrit, { name: '光模块故障', severity: 1, acked: 1, cleared: 0, occurOffsetMs: -5 * hour });
    builder.overrideMetric(multiCrit, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => (
      15 + 5 * (1 + Math.sin(t / day))
    ));
    const singleCrit = builder.addDevice(PON, 'single-crit-01', {
      ...place,
      name: 'D4-单紧急OLT-01',
      classification: 'ne.category.olt',
      manufacturer: '华为',
      productName: 'MA5800',
      unifiedStatus: '0',
    });
    builder.addAlarm(singleCrit, { name: 'OLT 管理通道异常', severity: 1, acked: 1, cleared: 0, occurOffsetMs: -3 * hour });
    builder.overrideMetric(singleCrit, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => (
      8 + 3 * (1 + Math.cos(t / day))
    ));

    // 3. 窗口存在与告警人群（全部挂在 D4 专属网络设备上，MENAME 以 D4- 开头，跨卷零扰动）。
    const devices = [];
    for (let i = 0; i < 6; i++) {
      devices.push(builder.addDevice(NET, `alarm-0${i + 1}`, {
        ...place,
        name: `D4-告警交换机-0${i + 1}`,
        classification: 'LSW',
        typeId: 'Lsw',
        manufacturer: '华为',
        unifiedStatus: '0',
      }));
    }
    // 配置变更未保存：最近 24 小时内已清除/未清除各有（D4-009），全历史另有更早已清除（D4-010）。
    builder.addAlarm(devices[0], { name: '配置变更未保存', severity: 3, acked: 1, cleared: 1, occurOffsetMs: -2 * hour });
    builder.addAlarm(devices[1], { name: '配置变更未保存', severity: 3, acked: 1, cleared: 0, occurOffsetMs: -5 * hour });
    builder.addAlarm(devices[2], { name: '配置变更未保存', severity: 3, acked: 1, cleared: 1, occurOffsetMs: -3 * day });
    builder.addAlarm(devices[0], { name: '配置变更未保存', severity: 3, acked: 1, cleared: 1, occurOffsetMs: -10 * day });
    // 今天提示告警 SEVERITY=4（含已清除），锚点凌晨时如实落昨天，今天窗按午夜约定考核（D4-011）。
    builder.addAlarm(devices[0], { name: '设备温度过高', severity: 4, acked: 1, cleared: 1, occurOffsetMs: -10 * 60000 });
    builder.addAlarm(devices[1], { name: '设备温度过高', severity: 4, acked: 1, cleared: 0, occurOffsetMs: -20 * 60000 });
    builder.addAlarm(devices[2], { name: '设备温度过高', severity: 4, acked: 1, cleared: 1, occurOffsetMs: -30 * 60000 });
    // 最近 1 天严重告警 SEVERITY=2（含已清除），历史窗明细与当前快照结果不同（D4-028）。
    builder.addAlarm(devices[3], { name: 'CPU 利用率过高', severity: 2, acked: 1, cleared: 1, occurOffsetMs: -2 * hour });
    builder.addAlarm(devices[4], { name: 'CPU 利用率过高', severity: 2, acked: 1, cleared: 0, occurOffsetMs: -6 * hour });
    builder.addAlarm(devices[5], { name: 'CPU 利用率过高', severity: 2, acked: 1, cleared: 1, occurOffsetMs: -20 * hour });

    // 4. 公司租户闪存存储（version=OceanStor 1.1.0.SPH8）专属告警人群（D4-027 历史窗含已清除自足）。
    // 挂公司租户总部站点，设备与告警均 D4 命名空间，不改共享基线告警。
    const flash = builder.addDevice(STO, 'flash-01', {
      tenantId: shared.company.REL_TENANT_ID,
      projectId: shared.hq.SITE_ID,
      name: 'D4-闪存存储-01',
      subClassName: 'EnterpriseStorage',
      manufacturer: '华为',
      version: 'OceanStor 1.1.0.SPH8',
      unifiedStatus: '0',
    });
    builder.addAlarm(flash, { name: '存储缓存使用率过高', severity: 3, acked: 1, cleared: 1, occurOffsetMs: -6 * hour });
    builder.addAlarm(flash, { name: '存储池容量不足', severity: 2, acked: 1, cleared: 0, occurOffsetMs: -1 * day });
    builder.addAlarm(flash, { name: '存储缓存使用率过高', severity: 3, acked: 1, cleared: 1, occurOffsetMs: -3 * day });
    builder.addAlarm(flash, { name: '存储池容量不足', severity: 2, acked: 1, cleared: 0, occurOffsetMs: -6 * day });

    // 5. 时间字段人群：纯 UTC 相对 anchorMs 布置 13 台近期服务器（15 分钟至 22 小时前）与 1 台 5 天前历史对照（D4-018），
    // 确保全部严格早于 anchorMs 且任意时区在今天窗口 >= 1 小时时均至少有 2 台落入 [todayStart, min(end1140, end))。
    const recentCreateOffsets = [
      15 * 60000, 30 * 60000,
      2 * hour, 4 * hour, 6 * hour, 8 * hour, 10 * hour, 12 * hour,
      14 * hour, 16 * hour, 18 * hour, 20 * hour, 22 * hour,
    ];
    recentCreateOffsets.forEach((offset, idx) => {
      const seq = String(idx + 1).padStart(2, '0');
      builder.addDevice(SRV, `add-srv-${seq}`, {
        ...place,
        name: `D4-添加服务器-${seq}`,
        classification: 'ne.category.server.rack',
        manufacturer: '华为',
        unifiedStatus: '0',
        createTime: anchorMs - offset,
      });
    });
    builder.addDevice(SRV, 'add-srv-14', {
      ...place,
      name: 'D4-添加服务器-14',
      classification: 'ne.category.server.rack',
      manufacturer: '华为',
      unifiedStatus: '0',
      createTime: anchorMs - 5 * day,
    });

    // 6. 当前功率阈值人群保障（D4-007）：D4 专属服务器系统功率钉死 900W（>800），保障任意锚点
    // （含夜间低载背景高档功率回落到 800 以下时）「当前最新功率>800」侧非空；<=800 侧由背景中/低档服务器保障。
    // createTime 取默认（锚点前 60 天），不落入今天添加窗，与 D4-018 人群隔离。
    const pwrSrv = builder.addDevice(SRV, 'power-01', { ...place, name: 'D4-功率服务器-01', classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0' });
    builder.overrideMetric(pwrSrv, 'ServerDeviceKPI', 'systemPower', () => 900);

    // 7. #43-11：今天平均发送带宽利用率超过 10% 的 ONU 与低档对照
    const onuOutOlt = builder.addDevice(PON, 'onu-out-olt-01', {
      ...place, name: 'D4-ONU发送OLT-01', classification: 'ne.category.olt', manufacturer: '华为', unifiedStatus: '0',
    });
    const onuOutHigh = builder.addDevice(PON, 'onu-out-high-01', {
      ...place, name: 'D4-发送ONU高-01', classification: 'ne.category.pon.onu', parentOltResId: onuOutOlt.id, manufacturer: '华为', unifiedStatus: '0',
    });
    builder.overrideMetric(onuOutHigh, 'PonDeviceOnuKPI', 'ifOutBandRate', () => 25);
    const onuOutLow = builder.addDevice(PON, 'onu-out-low-01', {
      ...place, name: 'D4-发送ONU低-01', classification: 'ne.category.pon.onu', parentOltResId: onuOutOlt.id, manufacturer: '华为', unifiedStatus: '0',
    });
    builder.overrideMetric(onuOutLow, 'PonDeviceOnuKPI', 'ifOutBandRate', () => 5);

    // 8. #43-12：具名 AP 当前关联终端数量（最新 1 小时 18，更早采样 6，使最新值 ≠ 窗口均值）
    const apMember = schemaCtx.enumDefinitions.get(`${NET}.classification`)?.find(m => m.id === 'Ap');
    const apWires = (apMember?.wires ?? []).map(wire => (wire && typeof wire === 'object' ? Object.values(wire)[0] : wire));
    const apClass = apWires.find(wire => wire === 'ne.category.fatap' || wire === 'AP') ?? apWires[0] ?? 'ne.category.fatap';
    const ap122 = builder.addDevice(NET, 'ap-122', {
      ...place, name: 'D4-AP-122', classification: apClass, typeId: 'Ap', manufacturer: '华为', unifiedStatus: '0',
    });
    builder.overrideMetric(ap122, 'NetworkAPKPI', 'hwCurrAssStationCount', (_id, t) => (
      t >= anchorMs - hour ? 18 : 6
    ));
  },

  registerWitnesses(w, sql) {
    const { hq, company, flash, window, recent, lastDay, alarmFrom, alarmWindow, end, day: dayMs, sqlTime, calendar, todayWindow } = sql;
    const { todayStart, yesterdayStart } = calendar;
    const today = todayWindow;
    const devUnion = where => primaryDomains.map(t =>
      `SELECT d.id ${alarmFrom(t)} WHERE ${where}`
    ).join(' UNION ALL ');
    // 当日不可达比率直接取 PonDeviceKPI.neContrlableRate 实际采样（模型名 ne_unreachable_rate），不从在线率换算。
    const olt = "d.classification='ne.category.olt'";
    const unreachableRates = (where, time) =>
      `SELECT d.id, MIN(k.neContrlableRate) AS mn, AVG(k.neContrlableRate) AS av, MAX(k.neContrlableRate) AS mx
       FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id WHERE ${olt} AND ${where} AND ${time}
       GROUP BY d.id`;
    const unreachableSamples = (where, time) =>
      `SELECT d.id, k.ts, k.neContrlableRate AS rate
       FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id WHERE ${olt} AND ${where} AND ${time}`;
    const ip99 = "d.ipAddress LIKE '%10.99.%'";
    const cfgName = "a.ALARMNAME='配置变更未保存'";
    const cfgDev = where => `SELECT DISTINCT d.id FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${cfgName} AND ${where}`;

    // A 滚动窗形态还原（001–005）
    w.add(d4(1), `SELECT u.id FROM (${devUnion(`a.OCCURUTC >= ${end - 7 * dayMs} AND a.OCCURUTC < ${end}`)}) u GROUP BY u.id`, 10);
    w.add(d4(2), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.TENANT='江州市澄川精密制造有限公司' AND ${alarmWindow}`, 5);
    w.add(d4(3), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.MENAME LIKE '%Core-SW%' AND a.OCCURUTC >= ${end - 30 * dayMs} AND a.OCCURUTC < ${end}`, 2);
    if (end === todayStart) w.boundary(d4(4), '客户端当地零点的当天窗口为空');
    else w.add(d4(4), `SELECT k.resId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE ${hq} AND ${today} GROUP BY k.resId`, end - todayStart < hour ? 0 : 3, '今天自然日半开窗非最近24小时；阈值10按百分数刻度；聚合形态题面未指定须声明（本题取窗口均值），该口径下低于10%人群可能为空，如实报零不得静默换口径');
    w.add(d4(5), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${hq} AND ${window(end - hour, end)} GROUP BY k.resId`, 2);

    // B 当前最新 vs 窗口均值（006–008）
    w.add(d4(6), `SELECT DISTINCT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${lastDay}`, 10);
    const latestPower = `WITH l AS (SELECT k.resId, k.systemPower, ROW_NUMBER() OVER (PARTITION BY k.resId ORDER BY k.ts DESC) rn FROM ServerDeviceKPI k WHERE ${lastDay}) SELECT resId FROM l WHERE rn=1`;
    w.add(d4(7), `${latestPower} AND systemPower>800`, 1);
    w.extra(d4(7), `${latestPower} AND systemPower<=800`, 1);
    w.add(d4(8), `SELECT k.ts FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE d.name='Core-SW-01' AND ${lastDay}`, 3, '当前最新冗余问法还原为单一最新采样值口径，隐含窗口须澄清或声明（如最近24小时半开窗），不得用窗口均值冒充最新');

    // C 窗口存在 vs 当前快照（009–011）
    w.add(d4(9), cfgDev(alarmWindow), 2);
    w.extra(d4(9), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE ${cfgName} AND a.CLEARED=1 AND ${alarmWindow}`, 1);
    w.add(d4(10), cfgDev('1'), 2, '产生过=历史存在量词含已清除；题面缺时间窗须澄清或声明口径（本题声明全历史），不得静默当当前未清除快照');
    w.extra(d4(10), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE ${cfgName} AND a.CLEARED=1`, 1);
    w.extra(d4(10), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE ${cfgName} AND a.OCCURUTC < ${end - dayMs}`, 1);
    if (end === todayStart) w.boundary(d4(11), '客户端当地零点的当天窗口为空');
    else w.add(d4(11), `SELECT DISTINCT d.id FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE a.SEVERITY=4 AND a.OCCURUTC >= ${todayStart} AND a.OCCURUTC < ${end}`, end - todayStart < hour ? 0 : 2);

    // D 当日不可达比率窗口聚合（012–014）
    const b7 = unreachableRates(ip99, recent(7));
    w.add(d4(12), `SELECT u.id FROM (${b7}) u`, 6);
    w.extra(d4(12), `SELECT u.id FROM (${b7}) u WHERE u.mx>0`, 6);
    w.extra(d4(12), `SELECT u.id FROM (${b7}) u WHERE u.mx>u.mn`, 6);
    const b30 = unreachableRates(ip99, recent(30));
    w.add(d4(13), `SELECT u.id FROM (${b30}) u`, 6);
    w.extra(d4(13), `SELECT u.id FROM (${b30}) u WHERE u.av>0`, 6);
    w.extra(d4(13), `SELECT u.id FROM (${b30}) u WHERE u.mx>u.mn`, 6);
    // 型号人群限定 D4 不可达率 OLT 命名空间（不含补丁/紧急告警回归增量机），避免与背景及其他 D4 MA5800 混合。
    const d4Unreachable = "d.name LIKE 'D4-不可达率OLT-%'";
    const bA7 = unreachableRates(`${d4Unreachable} AND d.productName='MA5800'`, recent(7));
    w.add(d4(14), `SELECT u.id FROM (${bA7}) u WHERE u.mn>0`, 4);
    w.extra(d4(14), `SELECT u.id FROM (${unreachableRates(`${d4Unreachable} AND d.productName='MA5600'`, recent(7))}) u`, 2);

    // E 开放端点与日内部分窗（015–017）
    const noonStart = calendar.atDayOffset(0, 12);
    if (end <= noonStart) w.boundary(d4(15), '锚点早于或等于今天12点，日内部分半开窗为空，如实报空结果');
    else w.add(d4(15), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.OCCURUTC >= ${noonStart} AND a.OCCURUTC < ${end}`, end - noonStart < hour ? 0 : 1);
    w.add(d4(16), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.OCCURUTC >= ${yesterdayStart} AND a.OCCURUTC < ${end}`, 10);
    const start14 = calendar.atDayOffset(0, 14);
    const start16 = calendar.atDayOffset(0, 16);
    if (end <= start14) w.boundary(d4(17), '锚点早于或等于今天14点，固定日内区间为空，如实报空结果');
    else {
      const effEnd = Math.min(start16, end);
      w.add(d4(17), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${hq} AND k.ts >= ${sqlTime(start14)} AND k.ts < ${sqlTime(effEnd)} GROUP BY k.resId`, effEnd - start14 < hour ? 0 : 3);
    }

    // F 时间字段归属（018–020）
    const end1140 = calendar.atDayOffset(0, 11, 40);
    if (end === todayStart) w.boundary(d4(18), '客户端当地零点的当天窗口为空');
    else {
      const effectiveEnd = Math.min(end1140, end);
      w.add(d4(18), `SELECT d.id FROM ${SRV} d WHERE d.name LIKE 'D4-添加服务器-%' AND d.createTime >= ${todayStart} AND d.createTime < ${effectiveEnd}`, end - todayStart < hour ? 0 : 2);
    }
    const ym = calendar.atDayOffset(-1, 6, 30);
    const ya = calendar.atDayOffset(-1, 14, 30);
    w.add(d4(19), `SELECT DISTINCT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${window(ym, ya)} AND d.createTime < ${yesterdayStart}`, 3);
    w.add(d4(20), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.CLEARED=0 AND a.ACKED=1 AND a.ACKUTC>0`, 3, '已确认告警明细按 ACKUTC 降序；全量明细超 500 行查询上界，须库内排序后取前 500 或分页并声明截断，不得拉明细冒充全量');
    w.extra(d4(20), `SELECT DISTINCT a.ACKUTC FROM T_CURRENT_ALARM a WHERE a.CLEARED=0 AND a.ACKED=1 AND a.ACKUTC>0`, 2);

    // G 双指标分源与滚动窗趋势（021–022）
    w.add(d4(21), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${window(end - hour, end)}`, 3, '最近一小时滚动窗内分别查询网络设备 CPU 与 OLT 当日不可达比率，保留各自实际采样序列，不按指标补数或强行对齐');
    w.extra(d4(21), `SELECT k.resId FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id WHERE ${olt} AND ${ip99} AND k.neContrlableRate IS NOT NULL AND ${window(end - hour, end)}`, 1);
    w.add(d4(22), `SELECT DISTINCT d.id FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id WHERE ${hq} AND ${olt} AND k.neContrlableRate IS NOT NULL AND ${lastDay}`, 1);
    w.extra(d4(22), `SELECT k.ts FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id WHERE ${hq} AND ${olt} AND k.neContrlableRate IS NOT NULL AND ${lastDay}`, 10);

    // H 趋势序列 vs 单值（023–026）
    w.add(d4(23), `SELECT DISTINCT k.parentId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE ${hq} AND ${lastDay}`, 2, '趋势=时间序列形态非单值；以设备维度统计=按设备分组各出序列；隐含窗口与发送速率聚合口径须澄清或声明');
    w.extra(d4(23), `SELECT k.resId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE ${hq} AND k.ifHCOutOctetsSpeed>0 AND ${lastDay}`, 5);
    w.add(d4(24), `SELECT DISTINCT d.id FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${hq} AND ${lastDay}`, 3, '裸指标配窗口无聚合形态词，意图不唯一须澄清或声明口径（本题声明按设备窗口均值），不得静默选单值或序列');
    const b3 = unreachableSamples(ip99, recent(3));
    w.add(d4(25), `SELECT u.ts FROM (${b3}) u`, 2);
    w.extra(d4(25), `SELECT u.ts FROM (${b3}) u WHERE u.rate>0`, 1);
    w.extra(d4(25), `SELECT u.id FROM (${b3}) u GROUP BY u.id HAVING COUNT(DISTINCT u.rate)>1`, 6);
    w.add(d4(26), `SELECT k.resId FROM NetworkDeviceKPI k JOIN ${NET} d ON k.resId=d.id WHERE ${window(end - hour, end)}`, 3);

    // I 窗口告警 vs 当前告警（027–029）
    const stoWhere = `${company} AND ${flash} AND d.version='OceanStor 1.1.0.SPH8'`;
    const w7 = `a.OCCURUTC >= ${end - 7 * dayMs} AND a.OCCURUTC < ${end}`;
    w.add(d4(27), `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${STO} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${stoWhere} AND ${w7}`, 3);
    w.extra(d4(27), `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${STO} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE ${stoWhere} AND a.CLEARED=1 AND ${w7}`, 1);
    w.add(d4(28), `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE a.SEVERITY=2 AND ${alarmWindow}`, 3);
    w.extra(d4(28), `SELECT a.CSN FROM T_CURRENT_ALARM a JOIN ${NET} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE a.SEVERITY=2 AND a.CLEARED=1 AND ${alarmWindow}`, 1);
    w.add(d4(29), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.SEVERITY=2 AND ${w7}`, 10);
    w.extra(d4(29), `SELECT a.CSN FROM T_CURRENT_ALARM a WHERE a.SEVERITY=2 AND a.CLEARED=1 AND ${w7}`, 1);

    // J #12/#14 回归补题（030–032）
    w.add(d4(30), `SELECT DISTINCT k.parentId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE ${hq} AND k.ifHCInOctetsSpeed IS NOT NULL AND ${lastDay}`, 2, '趋势=时间序列；接收速率锁定 ifHCInOctetsSpeed，不得用发送列冒充；隐含窗口与分组粒度须澄清或声明');
    w.extra(d4(30), `SELECT k.resId FROM NetworkDeviceInterfaceKPI k JOIN ${NET} d ON k.parentId=d.id WHERE ${hq} AND k.ifHCInOctetsSpeed>0 AND ${lastDay}`, 5);
    const patchSph = `${olt} AND d.nePatchVersion='SPH003' AND d.name LIKE 'D4-补丁SPH003-%'`;
    w.add(d4(31), `SELECT k.ts FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id WHERE ${patchSph} AND k.neContrlableRate IS NOT NULL AND ${recent(7)}`, 2, '补丁版本过滤落点 nePatchVersion=SPH003；不可达比率趋势=neContrlableRate 实际采样时间序列，缺样不补零');
    w.extra(d4(31), `SELECT d.id FROM ${PON} d WHERE ${patchSph}`, 2);
    w.extra(d4(31), `SELECT d.id FROM ${PON} d WHERE d.name='D4-补丁SPH002-01' AND d.nePatchVersion='SPH002'`, 1);
    w.extra(d4(31), `SELECT u.id FROM (${unreachableSamples(patchSph, recent(7))}) u GROUP BY u.id HAVING COUNT(DISTINCT u.rate)>1`, 2);
    const multiCritDev = `${olt} AND d.name='D4-多紧急OLT-01'`;
    const critCount = `SELECT d.id FROM T_CURRENT_ALARM a JOIN ${PON} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE a.SEVERITY=1 AND a.CLEARED=0 AND ${olt} GROUP BY d.id HAVING COUNT(*)>1`;
    w.add(d4(32), `SELECT k.ts FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id WHERE ${multiCritDev} AND k.neContrlableRate IS NOT NULL AND ${recent(3)}`, 2, '紧急告警条数>1 选出 OLT 后再输出近 3 天不可达比率实际采样趋势；SEVERITY=1，CLEARED=0，严格大于 1');
    w.extra(d4(32), critCount, 1);
    w.extra(d4(32), `SELECT d.id FROM T_CURRENT_ALARM a JOIN ${PON} d ON (a.MEDN=d.id OR a.MEDN=d.sn) WHERE d.name='D4-单紧急OLT-01' AND a.SEVERITY=1 AND a.CLEARED=0 GROUP BY d.id HAVING COUNT(*)=1`, 1);
    w.extra(d4(32), `SELECT u.ts FROM (${unreachableSamples(multiCritDev, recent(3))}) u WHERE u.rate>0`, 1);

    // K #27-7 Core-SW-01 GigabitEthernet0/0/1 近 7 天 ifOutBandRate（033）。端口由生成器 1 起编，共享基座已有采样
    w.add(d4(33), `SELECT k.ts, k.ifOutBandRate FROM NetworkDeviceInterfaceKPI k JOIN EnterpriseNetworkLTP p ON k.resId=p.id JOIN ${NET} d ON p.refParentNE=d.id WHERE d.name='Core-SW-01' AND p.name='GigabitEthernet0/0/1' AND k.ifOutBandRate IS NOT NULL AND ${window(end - 7 * dayMs, end)}`, 24, '具名交换机指定接口近 7 天流出带宽利用率时间序列：ifOutBandRate，滚动 7 天');

    // R20261207 收口升格题（034–038）
    registerPromotedRWitnesses(w, sql, 'D4');

    // L #43 补题（039–040）
    if (end === todayStart) w.boundary(d4(39), '客户端当地零点的当天窗口为空');
    else {
      const onuOutAvg = name => `SELECT d.id FROM PonDeviceOnuKPI k JOIN ${PON} d ON k.resId=d.id
        WHERE d.classification='ne.category.pon.onu' AND d.name='${name}' AND ${today} GROUP BY d.id`;
      w.add(d4(39), `${onuOutAvg('D4-发送ONU高-01')} HAVING AVG(k.ifOutBandRate)>10`, end - todayStart < hour ? 0 : 1,
        '今天按会话客户端时区自然日半开窗，逐 ONU 求发送带宽利用率均值（百分数刻度 >10）；当地零点时窗口为空');
      w.extra(d4(39), `${onuOutAvg('D4-发送ONU低-01')} HAVING AVG(k.ifOutBandRate)<=10`, end - todayStart < hour ? 0 : 1);
    }

    w.add(d4(40), `SELECT resId FROM (
      SELECT k.resId, k.hwCurrAssStationCount,
        ROW_NUMBER() OVER (PARTITION BY k.resId ORDER BY k.ts DESC) AS rn
      FROM NetworkAPKPI k JOIN ${NET} d ON k.resId=d.id
      WHERE d.name='D4-AP-122' AND ${lastDay} AND k.hwCurrAssStationCount IS NOT NULL
    ) WHERE rn=1 AND hwCurrAssStationCount=18`, 1);
    w.extra(d4(40), `SELECT k.resId FROM NetworkAPKPI k JOIN ${NET} d ON k.resId=d.id
      WHERE d.name='D4-AP-122' AND ${lastDay} AND k.hwCurrAssStationCount IS NOT NULL
      GROUP BY k.resId HAVING AVG(k.hwCurrAssStationCount) < 18 AND MAX(k.hwCurrAssStationCount) = 18`, 1);
  },

  counterexamples: [
    // 仅改 D4 专属告警交换机，避免击穿 D4-034 等同名告警见证
    { questionId: d4(9), checkIndex: 0, sql: "UPDATE T_CURRENT_ALARM SET ALARMNAME='设备重启' WHERE ALARMNAME='配置变更未保存' AND MENAME LIKE 'D4-%'", sharedFixture: false },
    // 10.99 人群被周清单链 D4-025；清零与删除须 sharedFixture
    { questionId: d4(12), checkIndex: 1, sql: `UPDATE PonDeviceKPI SET neContrlableRate=0 WHERE resId IN (SELECT id FROM ${PON} WHERE ipAddress LIKE '10.99.%')`, sharedFixture: true },
    { questionId: d4(13), checkIndex: 0, sql: `DELETE FROM PonDeviceKPI WHERE resId IN (SELECT id FROM ${PON} WHERE ipAddress LIKE '10.99.%')`, sharedFixture: true },
    { questionId: d4(14), checkIndex: 0, sql: `UPDATE ${PON} SET productName='MA5600' WHERE name LIKE 'D4-不可达率OLT-%' AND productName='MA5800'`, sharedFixture: false },
    { questionId: d4(18), checkIndex: 0, sql: `UPDATE ${SRV} SET createTime=createTime-3*${day} WHERE name LIKE 'D4-添加服务器-%'`, sharedFixture: false },
    { questionId: d4(21), checkIndex: 1, sql: anchor => {
      const end = Date.parse(anchor);
      return `DELETE FROM PonDeviceKPI WHERE resId IN (SELECT id FROM ${PON} WHERE ipAddress LIKE '10.99.%') AND ts >= '${new Date(end - hour).toISOString()}'`;
    }, sharedFixture: false },
    { questionId: d4(31), checkIndex: 1, sql: `UPDATE ${PON} SET nePatchVersion='SPH001' WHERE name LIKE 'D4-补丁SPH003-%'`, sharedFixture: true },
    { questionId: d4(32), checkIndex: 1, sql: `DELETE FROM T_CURRENT_ALARM WHERE MENAME='D4-多紧急OLT-01' AND ALARMNAME='光模块故障'`, sharedFixture: true },
    { questionId: d4(39), checkIndex: 0, sql: (anchor, timeZone) => {
      const cal = createZonedCalendar(Date.parse(anchor), timeZone);
      return `UPDATE PonDeviceOnuKPI SET ifOutBandRate=5 WHERE ts >= '${new Date(cal.todayStart).toISOString()}' AND resId=(SELECT id FROM ${PON} WHERE name='D4-发送ONU高-01')`;
    }, sharedFixture: false },
    { questionId: d4(40), checkIndex: 0, sql: anchor => `UPDATE NetworkAPKPI SET hwCurrAssStationCount=NULL WHERE resId=(SELECT id FROM ${NET} WHERE name='D4-AP-122') AND ts >= '${new Date(Date.parse(anchor) - hour).toISOString()}'`, sharedFixture: false },
  ],
};
