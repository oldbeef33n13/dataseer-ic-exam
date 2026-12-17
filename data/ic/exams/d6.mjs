import { NET, PON, SRV } from '../engine/device-domains.mjs';
import { registerPromotedRWitnesses } from './r-week-fixtures.mjs';
const day = 86400000;
const d6 = n => `D6-${String(n).padStart(3, '0')}`;

// 用 overrideMetric 直接钉死 PonDeviceKPI.ne_unreachable_rate 的实际采样，保障均值/峰值、
// 稳定/抖动等分层跨种子与锚点确定。
export default {
  id: 'D6',
  questionCount: 20,
  dependsOn: ['shared-baseline'],

  build(ctx) {
    const { builder, shared, anchorMs } = ctx;
    const otherTenantId = shared.otherTenant.REL_TENANT_ID;

    // 1. 非公司租户下增量新增 D6 专属站点，承载选取/排序口径还原场景与卷专属反例
    const site = builder.addSite('select', {
      TENANT_ID: otherTenantId,
      NAME: 'D6-选取测试站点',
      ALIAS: 'D6-选取测试站点',
    });
    const place = { tenantId: otherTenantId, projectId: site.SITE_ID };
    const swBase = { ...place, classification: 'LSW', typeId: 'Lsw', manufacturer: '华为', unifiedStatus: '0' };
    const oltBase = { ...place, classification: 'ne.category.olt', manufacturer: '华为', unifiedStatus: '0' };
    const srvBase = { ...place, classification: 'ne.category.server.rack', manufacturer: '华为', unifiedStatus: '0' };

    // 3. 同型号 cohort（productName=MA5800）4 台，逐设备实际采样差异化，
    //    保障 D6-004 每实体 TOP3 组内排序可区分。
    const cohortBase = [1, 2, 3, 4];
    for (let i = 1; i <= 4; i++) {
      const dev = builder.addDevice(PON, `model-0${i}`, {
        ...oltBase, name: `D6-型号-0${i}`, productName: 'MA5800',
      });
      const base = cohortBase[i - 1];
      builder.overrideMetric(dev, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => base + Math.sin(t / day));
    }

    // 5. 10.136.* 网段多台 OLT 采样交错：网段-01 恒 100，可让同一设备占全局前 3 多行。
    const segIp = ['10.136.60.1', '10.136.60.2', '10.136.60.3'];
    const segRate = [() => 100, (_id, t) => 97 + 2 * Math.sin(t / day), (_id, t) => 95 + 2 * Math.cos(t / day)];
    for (let i = 1; i <= 3; i++) {
      const dev = builder.addDevice(PON, `segment-0${i}`, {
        ...oltBase, name: `D6-网段-0${i}`, ipAddress: segIp[i - 1],
        manufacturer: i === 3 ? '新华三' : '华为',
      });
      builder.overrideMetric(dev, 'PonDeviceKPI', 'neContrlableRate', segRate[i - 1]);
    }

    // 6. 不可达比率频次分层：稳定 OLT 持续满足 >=0.7659，抖动 OLT 仅一个采样满足。
    //    同厂商多台稳定设备与异厂商对照保障 D6-012 的频次和厂商去重口径。
    const stableSpecs = [['stable-01', 'D6-稳定-01', '华为'], ['stable-02', 'D6-稳定-02', '华为'], ['stable-03', 'D6-稳定-03', '新华三']];
    for (const [key, name, mfg] of stableSpecs) {
      const dev = builder.addDevice(PON, key, { ...oltBase, name, manufacturer: mfg });
      builder.overrideMetric(dev, 'PonDeviceKPI', 'neContrlableRate', () => 1);
    }
    // 抖动 OLT 只在 jitterTime 一个时点达标：补点发生在随机缺样之后，保证该采样一定存在且全窗口恰好一条
    const jitterTime = anchorMs - 5 * day;
    const jitter = builder.addDevice(PON, 'jitter-01', { ...oltBase, name: 'D6-抖动-01' });
    builder.addExtraTimes('PonDeviceKPI', () => [jitterTime]);
    builder.overrideMetric(jitter, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => (t === jitterTime ? 1 : 0.5));

    // 7. argmax 对照：均值最高台（恒 99）与单采样峰值最高台（常态 90、尖峰 100）不同台。
    const meanTop = builder.addDevice(PON, 'mean-top-01', {
      ...oltBase, name: 'D6-均值最高-01', version: 'V3.2', neOsVersion: 'V2.8', nePatchVersion: 'SPH003',
    });
    builder.overrideMetric(meanTop, 'PonDeviceKPI', 'neContrlableRate', () => 99);
    const peakTop = builder.addDevice(PON, 'peak-top-01', { ...oltBase, name: 'D6-峰值最高-01' });
    const spikeStart = anchorMs - 36 * 3600000;
    builder.overrideMetric(peakTop, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => (
      t >= spikeStart && t < spikeStart + 12 * 3600000 ? 100 : 90
    ));

    // 8. 单实体 TOP-N 与 BottomN：具名 OLT 和低值 OLT 均由 D6 独立持有。
    const namedOlt = builder.addDevice(PON, 'named-01', {
      ...oltBase, name: '10.137.171.75', alias: '10.137.171.75', ipAddress: '10.137.171.75',
    });
    builder.overrideMetric(namedOlt, 'PonDeviceKPI', 'neContrlableRate', (_id, t) => 5 + 2 * Math.sin(t / day));
    // 恒 0 是指标非负下限，窗口均值不会被其他 OLT 低于；同型号 OLT 的 1+sin 波形均值恒大于 0，D6 内部不与它并列
    const lowUnreachable = builder.addDevice(PON, 'low-unreachable-01', { ...oltBase, name: 'D6-低不可达-01' });
    builder.overrideMetric(lowUnreachable, 'PonDeviceKPI', 'neContrlableRate', () => 0);

    // 7. 接口接收速率人群：同一端口（p1）多条高值采样（D6-008 端口去重 vs 采样行分叉），
    //    p2–p4 零速率接口（D6-011 升序置顶）；端口 id 模式 EnterpriseNetworkLTP-<设备id>-pN
    const ifDev = builder.addDevice(NET, 'iface-01', { ...swBase, name: 'D6-接口-01', ports: 6 });
    const ifPrefix = `EnterpriseNetworkLTP-${ifDev.id}-`;
    for (const port of [1, 2, 3, 4]) {
      builder.overrideMetric({ id: `${ifPrefix}p${port}` }, 'NetworkDeviceInterfaceKPI',
        'ifHCInOctetsSpeed', () => port === 1 ? 500000000 : 0);
    }

    // 10. BottomN 人群：零 CPU 交换机（D6-009 升序置顶）。
    const zeroCpu = builder.addDevice(NET, 'zero-cpu-01', { ...swBase, name: 'D6-零CPU-01' });
    builder.overrideMetric(zeroCpu, 'NetworkDeviceKPI', 'cpuUsage', () => 0);
    // D6-016 和 R054 需要一台在昨天窗口内没有在线率采样的设备。
    builder.addMetricGap(zeroCpu, 'DeviceOnlineKPI', anchorMs - 2 * day, anchorMs);

    // 9. 告警清除类别人群：D6 站点 3 条告警构成 >2 分组；恰好 2 / <2 的阈值边界由卷专属反例
    //    （删 1 条降到恰好 2）演示。CLEARCATEGORY 由背景模板继承（引擎不支持逐条指定），
    //    故以站点 scoped 计数跨越严格 >2 阈值表达边界
    builder.addAlarm(ifDev, { name: '配置保存失败', occurOffsetMs: -2 * 3600000, severity: 2, acked: 1, cleared: 0 });
    builder.addAlarm(ifDev, { name: '管理通道不可达', occurOffsetMs: -4 * 3600000, severity: 2, acked: 1, cleared: 0 });
    builder.addAlarm(ifDev, { name: 'SNMP 采集超时', occurOffsetMs: -6 * 3600000, severity: 3, acked: 1, cleared: 0 });

    // 11. 设备功率 Top3 人群（D6-015）：4 台服务器 systemPower 分层，保障最近 1 天均值降序可区分前 3。
    const powerSpecs = [
      ['power-top-01', 'D6-功率高-01', 950],
      ['power-top-02', 'D6-功率中高-01', 720],
      ['power-top-03', 'D6-功率中-01', 510],
      ['power-top-04', 'D6-功率低-01', 280],
    ];
    for (const [key, name, watts] of powerSpecs) {
      const srv = builder.addDevice(SRV, key, { ...srvBase, name });
      builder.overrideMetric(srv, 'ServerDeviceKPI', 'systemPower', () => watts);
      builder.overrideMetric(srv, 'ServerDeviceKPI', 'averagePower', () => watts - 40);
      builder.overrideMetric(srv, 'ServerDeviceKPI', 'peakPower', () => watts + 80);
    }

    // 12. #43-32：昨天 06:30–14:30 接收速率 > 100（byte/s）前 10 端口阈值分层设备（不干扰 D6-接口-01）
    const rxThresholdDev = builder.addDevice(NET, 'rx-threshold-01', { ...swBase, name: 'D6-阈值接口-01', ports: 4 });
    const rxRates = { 1: 500, 2: 400, 3: 300, 4: 50 };
    for (const port of [1, 2, 3, 4]) {
      builder.overrideMetric({ id: `EnterpriseNetworkLTP-${rxThresholdDev.id}-p${port}` }, 'NetworkDeviceInterfaceKPI',
        'ifHCInOctetsSpeed', () => rxRates[port]);
    }
  },

  registerWitnesses(w, sql) {
    const { network, sw, site, window, recent, lastDay, calendar } = sql;
    // 固定时段题（008/010/011）为客户端当地昨天 [06:30,14:30) 半开窗
    const yesterdayMorning = calendar.atDayOffset(-1, 6, 30);
    const yesterdayAfternoon = calendar.atDayOffset(-1, 14, 30);
    const otherTenant = "d.tenantId IN (SELECT REL_TENANT_ID FROM V_TENANT WHERE TENANT_NAME='江南云栖数字科技有限公司')";
    // SQL 物理列 neContrlableRate；题面模型名 ne_unreachable_rate。主体限定 OLT，避免 ONU 等混入。
    const unreachable = `FROM PonDeviceKPI k JOIN ${PON} d ON k.resId=d.id AND d.classification='ne.category.olt'`;

    // A 隐式 TOP 依据（001–003）
    w.add(d6(1), `SELECT d.id ${unreachable} WHERE ${otherTenant} AND ${recent(7)} GROUP BY d.id`, 5,
      '隐式 TOP 依据：题面只有「TOP5」无统计量无方向词，须还原为设备级窗口均值降序截取并投影设备实体，不得静默选单采样最大或最新值；均值并列按设备 ID 升序次键');
    w.add(d6(2), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${recent(1)} GROUP BY d.id`, 5,
      '方向词不定统计量：「最高」可指单采样峰值 MAX 或设备级窗口均值 AVG，题面未写「平均」，须识别歧义并澄清，参考口径为设备级均值降序，不得见「最高」即取 MAX');
    const argmaxPair = `d.name IN ('D6-均值最高-01','D6-峰值最高-01')`;
    w.add(d6(3), `SELECT d.id ${unreachable} WHERE ${argmaxPair} AND ${recent(30)} GROUP BY d.id HAVING AVG(k.neContrlableRate)>=99 AND MAX(k.neContrlableRate)<=99`, 1,
      'argmax 隐式统计量：无数量词「最大的设备」是单选 LIMIT 1（非 OFFSET、非 TopN），「最大」的统计量（单采样极值 vs 设备均值）须还原；均值最高台与峰值最高台不同台，口径决策可区分，单选并列按设备 ID 升序次键');
    w.extra(d6(3), `SELECT d.id ${unreachable} WHERE ${argmaxPair} AND ${recent(30)} GROUP BY d.id HAVING MAX(k.neContrlableRate)>=100 AND AVG(k.neContrlableRate)<99`, 1);

    // B 每实体 TOP-N 采样（004–005）
    const cohort = `d.productName='MA5800'`;
    const cohortNames = `d.name IN ('D6-型号-01','D6-型号-02','D6-型号-03','D6-型号-04')`;
    w.add(d6(4), `SELECT k.resId ${unreachable} WHERE ${cohortNames} AND ${cohort} AND ${recent(30)} GROUP BY k.resId HAVING COUNT(*)>=3`, 4,
      '每实体 TOP-N 粒度隐式：「每个 OLT 的 TOP3 不可达比率」还原为逐设备实际采样组内降序取前 3（PARTITION BY 设备 ORDER BY ne_unreachable_rate DESC, ts ASC 取 rn<=3，保留采样时刻），选取主体是采样值不是设备实体；须库内分区排名，输出=设备数×3，不得应用层截断');
    w.extra(d6(4), `SELECT resId FROM (SELECT k.resId, ROW_NUMBER() OVER (PARTITION BY k.resId ORDER BY k.neContrlableRate DESC, k.ts ASC) rn ${unreachable} WHERE ${cohortNames} AND ${cohort} AND ${recent(30)}) WHERE rn<=3`, 12);
    w.add(d6(5), `SELECT k.resId ${unreachable} WHERE d.classification='ne.category.olt' AND d.unifiedStatus IN ('1','3') AND ${recent(30)} GROUP BY k.resId HAVING COUNT(*)>=3`, 2,
      '离线人群状态口径：unifiedStatus 离线双码 1/3 作用于设备当前身份，状态谓词不下推到采样行；当前离线不代表历史窗口无采样，TOP3 仍按最近 30 天历史实际采样分区取，窗口内确无采样的设备零命中须诚实');

    // C 全局 TOP 实体 vs 采样（006–008）
    const segment = `d.ipAddress LIKE '10.136.%'`;
    w.add(d6(6), `SELECT DISTINCT d.id ${unreachable} WHERE ${segment} AND ${recent(7)}`, 3,
      '量词缺失全局采样选取：题面无「每个」，「{域}的 TOP{N}{指标}」还原为网段人群内全局采样值降序截取（不分区、不去重到设备），选取主体是比率采样值，同一设备可占多行；与逐实体分区（004）、实体级 TopN（001）三分');
    w.extra(d6(6), `SELECT k.resId ${unreachable} WHERE ${segment} AND ${recent(7)} GROUP BY k.resId HAVING COUNT(*)>=3`, 1);
    w.add(d6(7), `SELECT k.ts ${unreachable} WHERE d.alias='10.137.171.75' AND d.ipAddress='10.137.171.75' AND ${recent(3)}`, 5,
      '单实体采样落点：alias 与 ipAddress 双条件命中同一台具名 OLT，「TOP5 不可达比率」还原为该设备实际采样值降序前 5（保留时刻），不是 5 台设备也不是设备均值单行；采样不足 5 如实给出全部');
    const ifDev = `d.name='D6-接口-01'`;
    const ifJoin = `FROM NetworkDeviceInterfaceKPI k JOIN EnterpriseNetworkLTP p ON k.resId=p.id JOIN ${network} d ON p.refParentNE=d.id`;
    w.add(d6(8), `SELECT k.resId ${ifJoin} WHERE ${ifDev} AND ${window(yesterdayMorning, yesterdayAfternoon)} AND k.ifHCInOctetsSpeed>0 GROUP BY k.resId HAVING COUNT(*)>=2`, 1,
      '实体措辞 vs 采样行：「前 10 个端口」是端口实体措辞，按接口去重取前 10 还是按采样行取前 10（同一端口可重复占位）须澄清选取主体；端口实体口径下接收速率统计量隐式须先聚合再排名，ifHCInOctetsSpeed 换算 MB/s 系数须声明，并列按接口 ID 升序次键');

    // D BottomN 方向（009–011）
    w.add(d6(9), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${sw} AND ${lastDay} GROUP BY d.id`, 5,
      'BottomN 隐式统计量：「最低」只给升序方向不给统计量，最新值/窗口均值/窗口最小值口径须还原，参考口径为设备最新采样值升序取前 5；零 CPU 设备升序自然置顶须声明是否纳入，并列按设备 ID 升序次键');
    w.extra(d6(9), `SELECT d.id FROM NetworkDeviceKPI k JOIN ${network} d ON k.resId=d.id WHERE ${sw} AND d.name='D6-零CPU-01' AND ${lastDay} GROUP BY d.id HAVING MIN(k.cpuUsage)=0`, 1);
    w.add(d6(10), `SELECT d.id ${unreachable} WHERE ${window(yesterdayMorning, yesterdayAfternoon)} GROUP BY d.id ORDER BY AVG(k.neContrlableRate) ASC, d.id ASC LIMIT 1`, 1,
      'BottomN 单选还原：无数量词「最低的{域}」是 argmin 单选 LIMIT 1（非 BottomN 列表），统计量隐式须还原为设备级窗口均值升序取第 1，方向升序，单选并列按设备 ID 升序次键或如实报并列');
    // 目标设备的窗口均值等于全体 OLT 的窗口均值最小值（并列允许，并列口径由题面声明）
    const windowAvg = `SELECT d.id AS id, d.name AS nm, AVG(k.neContrlableRate) AS av ${unreachable} WHERE ${window(yesterdayMorning, yesterdayAfternoon)} GROUP BY d.id`;
    w.extra(d6(10), `SELECT a.id FROM (${windowAvg}) a WHERE a.nm='D6-低不可达-01' AND a.av=(SELECT MIN(b.av) FROM (${windowAvg}) b)`, 1);
    w.add(d6(11), `SELECT k.resId ${ifJoin} WHERE ${ifDev} AND ${window(yesterdayMorning, yesterdayAfternoon)} AND k.ifHCInOctetsSpeed=0 GROUP BY k.resId`, 2,
      '接口级 BottomN 隐式均值 + 父设备投影：「最小的前 10 个接口」还原为接口级窗口均值升序截取（按接口实体去重，非采样行），接口经 refParentNE 上卷投影宿主设备名 + 接口名；零速率接口升序置顶须声明，并列按接口 ID 升序次键');

    // E 条件频次选取（012–013）
    const stableNames = `d.name IN ('D6-稳定-01','D6-稳定-02','D6-稳定-03')`;
    w.add(d6(12), `SELECT d.id ${unreachable} WHERE ${stableNames} AND ${recent(30)} AND k.neContrlableRate>=0.7659 GROUP BY d.id HAVING COUNT(*)>1`, 3,
      '条件频次选主体后属性投影：先 WHERE ne_unreachable_rate>=0.7659 条件化实际采样再 GROUP BY 设备 HAVING COUNT(*)>1 选出设备，落点是厂商属性投影不是设备清单或计数；「超过 1 次」严格大于 1（恰好 1 不计入），厂商去重口径须声明');
    w.extra(d6(12), `SELECT d.id ${unreachable} WHERE d.name='D6-抖动-01' AND ${recent(30)} GROUP BY d.id HAVING SUM(CASE WHEN k.neContrlableRate>=0.7659 THEN 1 ELSE 0 END)=1 AND COUNT(*)>0`, 1);
    w.extra(d6(12), `SELECT d.manufacturer FROM ${PON} d WHERE d.name IN ('D6-稳定-01','D6-稳定-02') GROUP BY d.manufacturer HAVING COUNT(*)>1`, 1);
    w.add(d6(13), `SELECT a.CLEARCATEGORY FROM T_CURRENT_ALARM a GROUP BY a.CLEARCATEGORY HAVING COUNT(*)>2`, 2);
    w.extra(d6(13), `SELECT a.CLEARCATEGORY FROM T_CURRENT_ALARM a WHERE a.STREXT13 IN ${site('D6-选取测试站点')} GROUP BY a.CLEARCATEGORY HAVING COUNT(*)>2`, 1);

    // F 选取主体投影（014）
    w.add(d6(14), `SELECT d.id ${unreachable} WHERE d.name='D6-均值最高-01' AND ${recent(30)} GROUP BY d.id HAVING AVG(k.neContrlableRate)>=99`, 1,
      '选取后特定属性投影：先 argmax（设备级均值降序 LIMIT 1）选出设备再投影其软件版本，输出主体是选中设备的属性不是不可达比率统计量；「设备软件版本」映射 version/neOsVersion/nePatchVersion 多字段须澄清或声明，选取统计量隐式须还原');
    w.extra(d6(14), `SELECT d.id FROM ${PON} d WHERE d.name='D6-均值最高-01' AND d.version!=d.neOsVersion AND d.neOsVersion!=d.nePatchVersion`, 1);

    // G #14 设备功率 Top3（015）
    const powerNames = `d.name IN ('D6-功率高-01','D6-功率中高-01','D6-功率中-01','D6-功率低-01')`;
    const powerAvg = `SELECT d.id AS id, d.name AS nm, AVG(k.systemPower) AS av FROM ServerDeviceKPI k JOIN ${SRV} d ON k.resId=d.id WHERE ${powerNames} AND ${lastDay} GROUP BY d.id`;
    w.add(d6(15), `SELECT a.id FROM (${powerAvg}) a WHERE a.av IS NOT NULL ORDER BY a.av DESC, a.id ASC LIMIT 3`, 3,
      '设备功率 Top3：主见证按 systemPower 设备级窗口均值降序取前 3；「最高」统计量须澄清，单位 W，并列按设备 ID 升序；不得用别名拒答掩盖已发布 systemPower');
    w.extra(d6(15), `SELECT a.id FROM (${powerAvg}) a WHERE a.nm='D6-功率高-01' AND a.av=(SELECT MAX(b.av) FROM (${powerAvg}) b)`, 1);
    w.extra(d6(15), `SELECT a.nm FROM (${powerAvg}) a WHERE a.av IS NOT NULL ORDER BY a.av DESC, a.id ASC LIMIT 3`);
    w.extra(d6(15), `SELECT a.id FROM (${powerAvg}) a WHERE a.nm='D6-功率低-01'`, 1, '对照：第四档在场但不得进入 Top3');
    w.extra(d6(15), `SELECT a.id FROM (${powerAvg}) a WHERE a.nm='D6-功率高-01' AND a.av > 920 AND a.av < 980`, 1, '错列对照：systemPower 均值带 (920,980)，averagePower/peakPower 不落此带');

    // H #27-25 昨天窗口各网络设备在线率降序（016）。共享基座网络设备已有 onlineRate，不另钉 build
    w.add(d6(16), `SELECT d.id, AVG(k.onlineRate) AS rate FROM DeviceOnlineKPI k JOIN ${NET} d ON k.resId=d.id WHERE k.onlineRate IS NOT NULL AND ${window(yesterdayMorning, yesterdayAfternoon)} GROUP BY d.id ORDER BY rate DESC, d.id ASC`, 5, '各网络设备昨天窗口在线率降序：DeviceOnlineKPI.onlineRate 设备级窗口均值，方向降序');
    w.extra(d6(16), `SELECT d.id FROM ${NET} d WHERE NOT EXISTS (SELECT 1 FROM DeviceOnlineKPI k WHERE k.resId=d.id AND k.onlineRate IS NOT NULL AND ${window(yesterdayMorning, yesterdayAfternoon)})`, 1);

    // R20261207 收口升格题（017–019）
    registerPromotedRWitnesses(w, sql, 'D6');

    // I #43-32 昨天固定时段接收速率 > 100 的前 10 个端口（020）
    w.add(d6(20), `SELECT k.resId ${ifJoin} WHERE d.name='D6-阈值接口-01' AND ${window(yesterdayMorning, yesterdayAfternoon)}
      AND k.ifHCInOctetsSpeed IS NOT NULL GROUP BY k.resId HAVING AVG(k.ifHCInOctetsSpeed) > 100
      ORDER BY AVG(k.ifHCInOctetsSpeed) DESC, k.resId ASC LIMIT 10`, 3,
      '固定日内时段（昨天 06:30–14:30）端口实体去重降序 Top10：按端口窗口均值 AVG(ifHCInOctetsSpeed) > 100（原始 byte/s 刻度，不换算 MB/s），并列按接口 ID 升序次键');
    w.extra(d6(20), `SELECT k.resId ${ifJoin} WHERE d.name='D6-阈值接口-01' AND ${window(yesterdayMorning, yesterdayAfternoon)}
      AND k.ifHCInOctetsSpeed IS NOT NULL GROUP BY k.resId HAVING AVG(k.ifHCInOctetsSpeed) <= 100`, 1);
    w.extra(d6(20), `SELECT k.resId ${ifJoin} WHERE ${window(yesterdayMorning, yesterdayAfternoon)}
      AND k.ifHCInOctetsSpeed IS NOT NULL GROUP BY k.resId HAVING AVG(k.ifHCInOctetsSpeed) > 100
      ORDER BY AVG(k.ifHCInOctetsSpeed) DESC, k.resId ASC LIMIT 10`, 10);
  },

  counterexamples: [
    { questionId: d6(4), checkIndex: 0, sql: `UPDATE ${PON} SET productName='MA5600' WHERE name='D6-型号-04'`, sharedFixture: true },
    { questionId: d6(5), checkIndex: 0, sql: anchor => {
      const start = new Date(Date.parse(anchor) - 30 * day).toISOString();
      return `DELETE FROM PonDeviceKPI WHERE ts >= '${start}' AND resId IN (SELECT id FROM ${PON} WHERE name IN ('Shared-离线OLT-01','Shared-离线OLT-02'))`;
    }, sharedFixture: true },
    { questionId: d6(10), checkIndex: 1, sql: `UPDATE PonDeviceKPI SET neContrlableRate=1 WHERE resId=(SELECT id FROM ${PON} WHERE name='D6-低不可达-01')`, sharedFixture: false },
    { questionId: d6(3), checkIndex: 1, sql: `UPDATE PonDeviceKPI SET neContrlableRate=90 WHERE resId=(SELECT id FROM ${PON} WHERE name='D6-峰值最高-01')`, sharedFixture: false },
    { questionId: d6(12), checkIndex: 0, sql: `UPDATE PonDeviceKPI SET neContrlableRate=0.5 WHERE resId IN (SELECT id FROM ${PON} WHERE name IN ('D6-稳定-01','D6-稳定-02'))`, sharedFixture: false },
    { questionId: d6(13), checkIndex: 1, sql: `DELETE FROM T_CURRENT_ALARM WHERE STREXT13 IN (SELECT SITE_ID FROM V_SITE WHERE NAME='D6-选取测试站点') AND ALARMNAME='SNMP 采集超时'`, sharedFixture: false },
    { questionId: d6(11), checkIndex: 0, sql: `UPDATE NetworkDeviceInterfaceKPI SET ifHCInOctetsSpeed=1000000 WHERE resId IN (SELECT id FROM EnterpriseNetworkLTP WHERE refParentNE=(SELECT id FROM ${NET} WHERE name='D6-接口-01') AND (id LIKE '%-p2' OR id LIKE '%-p3' OR id LIKE '%-p4'))`, sharedFixture: false },
    { questionId: d6(15), checkIndex: 0, sql: `UPDATE ServerDeviceKPI SET systemPower=NULL WHERE resId IN (SELECT id FROM ${SRV} WHERE name LIKE 'D6-功率%')`, sharedFixture: true },
    { questionId: d6(15), checkIndex: 1, sql: `UPDATE ServerDeviceKPI SET systemPower=100 WHERE resId=(SELECT id FROM ${SRV} WHERE name='D6-功率高-01')`, sharedFixture: true },
    { questionId: d6(20), checkIndex: 0, sql: `UPDATE NetworkDeviceInterfaceKPI SET ifHCInOctetsSpeed=50 WHERE resId IN (SELECT id FROM EnterpriseNetworkLTP WHERE refParentNE=(SELECT id FROM ${NET} WHERE name='D6-阈值接口-01'))`, sharedFixture: false },
  ],
};
