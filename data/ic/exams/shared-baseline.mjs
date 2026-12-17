import { networkDevicePresentation } from '../icloud-category-profiles.mjs';
import { NET, SRV, STO, PON, FC, COL } from '../engine/device-domains.mjs';
import { buildRWeekFixtures } from './r-week-fixtures.mjs';

const day = 86400000;

/** Tier-1 共享基座：构造跨卷共享的具名租户、站点、设备、组件、链路、告警与指标，并在构建后冻结锁定。 */
export default {
  id: 'shared-baseline',

  build(ctx) {
    const { builder, rows, anchorMs, namedSiteRefs, schemaCtx } = ctx;
    const networkClasses = schemaCtx.enumDefinitions.get(`${NET}.classification`);

    // 1. 认领并锁定公司租户与参考非公司租户、四个具名业务站点
    const company = builder.claim('V_TENANT', namedSiteRefs.company, 'shared company tenant');
    const otherTenant = builder.claim('V_TENANT', namedSiteRefs.otherTenant, 'shared non-company tenant');
    const hq = builder.claim('V_SITE', namedSiteRefs.headquarters, 'shared headquarters site');
    const manufacturing = builder.claim('V_SITE', namedSiteRefs.manufacturing, 'shared manufacturing park site');
    const manufacturingEast = builder.claim('V_SITE', namedSiteRefs.manufacturingEast, 'shared manufacturing east site');
    const hightech = builder.claim('V_SITE', namedSiteRefs.hightech, 'shared hightech park site');
    // R20261207-015：线上站点口径钉死 SiteType::Online 的库内线值（契约 wires Text "1"）
    hq.SITE_TYPE = '1';

    const network = rows.get(NET);
    const reservedParkIds = new Set([manufacturing.SITE_ID, manufacturingEast.SITE_ID]);
    const allReservedIds = new Set([hq.SITE_ID, manufacturing.SITE_ID, manufacturingEast.SITE_ID, hightech.SITE_ID]);

    // 2. 认领并规范园区站点设备（智造园区/东区不含思科、覆盖华为与新华三且保持在线）
    const parkDevices = network.filter(r => reservedParkIds.has(r.projectId));
    parkDevices.forEach((row, index) => {
      builder.claim(NET, row, 'shared manufacturing park device');
      const mfg = index === 1 ? '新华三' : '华为';
      const idx = network.indexOf(row);
      const pres = networkDevicePresentation(row.classification, networkClasses, mfg, idx, row.productName);
      Object.assign(row, {
        manufacturer: mfg,
        productName: pres.productName,
        unifiedStatus: '0',
      });
      builder.pinStatus(row);
    });

    // 认领高新园区保留设备（保障 B2-003 10 网段在线率场景）
    const hightechDevices = network.filter(r => r.projectId === hightech.SITE_ID);
    for (const row of hightechDevices) {
      builder.claim(NET, row, 'shared hightech park device');
    }

    // 3. 认领总部具名网络设备（5 台交换机 + AC + AP），直接归属江州总部，不挪动其他背景行
    const isSwitch = r => ['LSW', 'ne.category.switch'].includes(r.classification);
    const isAc = r => ['WAC', 'AC', 'ne.category.ac'].includes(r.classification);
    const isAp = r => ['AP', 'ne.category.fatap'].includes(r.classification);

    const placeInHq = (row) => {
      row.tenantId = hq.TENANT_ID;
      row.projectId = hq.SITE_ID;
      if ('refParentSubnet' in row) row.refParentSubnet = hq.SITE_ID;
      if ('parentResId' in row) row.parentResId = hq.SITE_ID;
      if ('siteId' in row) row.siteId = hq.SITE_ID;
    };

    const switches = [];
    for (let i = 0; i < 5; i++) {
      const sw = builder.claim(
        NET,
        r => isSwitch(r) && !allReservedIds.has(r.projectId),
        `shared headquarters switch #${i + 1}`,
      );
      placeInHq(sw);
      switches.push(sw);
    }
    const [core, access, ipSwitch, extra0, extra1] = switches;

    const assignNetworkIdentity = (row, fields) => {
      Object.assign(row, fields);
      const mfg = row.manufacturer;
      const idx = network.indexOf(row);
      const pres = networkDevicePresentation(row.classification, networkClasses, mfg, idx, row.productName);
      row.productName = pres.productName;
    };

    assignNetworkIdentity(core, {
      name: 'Core-SW-01',
      alias: 'Core-SW-01',
      sn: 'JZ-NET-000001',
      // 避让生产终端-01 的 MAC 9E-CB-73-34-64-25，消除跨域意外同 MAC。
      mac: '9E-CB-73-34-64-24',
      ipAddress: '10.136.253.11',
      manufacturer: '华为',
      unifiedStatus: '0',
    });
    assignNetworkIdentity(access, {
      name: 'Acc-SW-01',
      alias: 'Acc-SW-01',
      sn: '1111111111112',
      mac: '9E-CB-73-34-64-26',
      ipAddress: '10.136.253.12',
      manufacturer: '华为',
      unifiedStatus: '3',
    });
    assignNetworkIdentity(ipSwitch, {
      name: '10.137.171.74',
      alias: '10.137.171.74',
      ipAddress: '10.137.171.74',
      manufacturer: '新华三',
      unifiedStatus: '0',
    });
    assignNetworkIdentity(extra0, { manufacturer: '华为', unifiedStatus: '0' });
    assignNetworkIdentity(extra1, { manufacturer: '新华三', unifiedStatus: '0' });
    for (const sw of switches) builder.pinStatus(sw);

    const controller = builder.claim(
      NET,
      r => isAc(r) && !allReservedIds.has(r.projectId),
      'shared headquarters AC',
    );
    placeInHq(controller);
    assignNetworkIdentity(controller, {
      name: '江州园区AC-01',
      alias: '江州园区AC-01',
      sn: '121516516546',
      manufacturer: '锐捷',
      unifiedStatus: '0',
    });
    builder.pinStatus(controller);

    const ap = builder.claim(
      NET,
      r => isAp(r) && !allReservedIds.has(r.projectId),
      'shared headquarters AP',
    );
    placeInHq(ap);
    assignNetworkIdentity(ap, {
      manufacturer: '思科',
      unifiedStatus: '1',
    });
    builder.pinStatus(ap);

    builder.scheduleOutage(ap, anchorMs - 30 * 60000, anchorMs + 30 * 60000);
    builder.scheduleOutage(access, anchorMs - 60 * 60000, anchorMs + 60 * 60000);

    // 认领 3 台非公司租户在线背景网络设备，保证告警/未注册/未知状态五档齐全
    for (const status of ['2', '4', null]) {
      const bg = builder.claim(
        NET,
        r => r.tenantId !== company.REL_TENANT_ID && !allReservedIds.has(r.projectId) && r.unifiedStatus === '0',
        `shared status=${String(status)} witness`,
      );
      bg.unifiedStatus = status;
      builder.pinStatus(bg);
    }

    // 认领 3 台分属不同站点的非公司背景网络设备置离线，确保 C4-026/C5-022/C6-031/C8-042 跨种子与锚点稳定
    const offlineSites = new Set([hq.SITE_ID]);
    for (let i = 0; i < 3; i++) {
      const offDev = builder.claim(
        NET,
        r => r.tenantId !== company.REL_TENANT_ID
          && !allReservedIds.has(r.projectId)
          && !offlineSites.has(r.projectId)
          && r.unifiedStatus === '0',
        `shared offline site witness #${i + 1}`,
      );
      offlineSites.add(offDev.projectId);
      builder.scheduleOutage(offDev, anchorMs - 60 * 60000, anchorMs + 60 * 60000);
      offDev.unifiedStatus = '1';
      builder.pinStatus(offDev);
    }

    // 4. 认领并配置服务器见证
    const servers = [];
    for (let i = 0; i < 4; i++) {
      const srv = builder.claim(SRV, rows.get(SRV)[i], `shared server #${i + 1}`);
      placeInHq(srv);
      srv.productName = srv.productName.replace(srv.manufacturer, '华为');
      srv.manufacturer = '华为';
      servers.push(srv);
    }
    Object.assign(servers[0], {
      name: '江州计算-01',
      sn: 'JZ-SRV-000001',
      classification: 'ne.category.server.rack',
      unifiedStatus: '0',
    });
    Object.assign(servers[1], { name: '江州计算-02', unifiedStatus: '1' });
    Object.assign(servers[2], { unifiedStatus: '0' });

    // 保障至少 1 台非总部服务器处于未注册状态 ('4') 以支撑 C5-023
    const serverStatus4 = builder.claim(
      SRV,
      r => r.projectId !== hq.SITE_ID,
      'shared server status=4 witness',
    );
    serverStatus4.unifiedStatus = '4';

    // 5. 认领并配置存储与 FC 交换机见证
    const storageRows = rows.get(STO);
    const flash = [];
    for (let i = 0; i < 4; i++) {
      const candidate = builder.claim(
        STO,
        r => r.subClassName === 'EnterpriseStorage',
        `shared flash storage #${i + 1}`,
      );
      placeInHq(candidate);
      flash.push(candidate);
    }
    flash[0].version = 'OceanStor 1.1.0.SPH8';
    flash[0].unifiedStatus = '1';
    flash[1].version = 'OceanStor 1.1.0.SPH8.P1';
    flash[2].version = 'OceanStor 1.1.0.SPH7';

    const distributed = [
      builder.claim(STO, r => r.subClassName === 'FusionStorageDevice', 'shared distributed storage'),
    ];
    placeInHq(distributed[0]);
    distributed[0].version = 'OceanStor 1.1.0.SPH8';
    Object.assign(distributed[0], {
      usedCapacity: 0,
      unUsedCapacity: distributed[0].totalCapacity,
      usedCapacityRate: 0,
    });

    const fc0 = builder.claim(FC, rows.get(FC)[0], 'shared FC switch without IP');
    fc0.ipAddress = '';
    for (let i = 0; i < 2; i++) {
      const hqFc = builder.claim(
        FC,
        r => r !== fc0 && r.unifiedStatus === '0',
        `shared headquarters FC switch #${i + 1}`,
      );
      placeInHq(hqFc);
    }

    // 6. 认领并配置 PON 见证（保留前 12 台 OLT 与前 24 台 ONU 的共享语义，避免后续卷修改）
    const pon = rows.get(PON);
    const olts = pon.filter(r => r.classification === 'ne.category.olt');
    const onus = pon.filter(r => r.classification === 'ne.category.pon.onu');
    if (olts.length < 12 || onus.length < 24) {
      throw new Error('shared-baseline requires at least 12 OLTs and 24 ONUs');
    }

    olts.slice(0, 12).forEach((r, i) => {
      builder.claim(PON, r, `shared OLT #${i}`);
      Object.assign(r, {
        manufacturer: '华为',
        productName: 'MA5800',
        unifiedStatus: '0',
      });
    });
    // 其余 OLT 保持 MA5600（不全部锁定，只更新未认领部分默认型号或直接声明前 12 台后由后续卷按需增量新增）
    for (const r of olts.slice(12)) {
      r.manufacturer = '华为';
      r.productName = 'MA5600';
      r.unifiedStatus = '0';
    }
    // 两台当前离线 OLT（状态码 1/3）：支撑 C5-030 的离线清单与 D6-005 的「当前状态 vs 历史采样」分离，
    // 并保留历史不可达比率实际采样。认领已在上方循环完成，这里只改写身份、状态与指标。
    const offlineOlts = [[olts[10], '1', 'Shared-离线OLT-01', (_id, t) => 8 + 3 * Math.sin(t / day)],
      [olts[11], '3', 'Shared-离线OLT-02', (_id, t) => 8 + 4 * Math.cos(t / day)]];
    for (const [r, status, name, rate] of offlineOlts) {
      Object.assign(r, { name, alias: name, unifiedStatus: status });
      builder.overrideMetric(r, 'PonDeviceKPI', 'neContrlableRate', rate);
    }
    placeInHq(olts[0]);
    for (const r of pon) {
      if (r.parentOltResId === olts[0].id) {
        builder.claim(PON, r, 'shared child of 光接入设备-01');
        placeInHq(r);
      }
    }
    // C5-001/C1-036 依赖同一 IP 跨四个设备域命中；唯一 IP 池下 index0 不再天然同址，显式钉死。
    const collab0 = builder.claim(COL, rows.get(COL)[0], 'shared cross-domain same-IP witness');
    for (const device of [servers[0], storageRows[0], olts[0], collab0]) {
      device.ipAddress = '192.0.2.1';
    }
    onus.slice(0, 24).forEach((r, i) => {
      if (!ctx.ledger.getEntry(PON, r.id)) {
        builder.claim(PON, r, `shared ONU #${i}`);
      }
      Object.assign(r, {
        manufacturer: '华为',
        productName: 'HG8245H',
        unifiedStatus: i < 8 ? '1' : r.unifiedStatus,
      });
    });
    for (const r of onus.slice(24)) {
      r.manufacturer = '华为';
      r.productName = 'HG8145V5';
    }

    // 7. 认领并显式绑定共享基座子部件与终端
    const frame0 = builder.claim('EnterpriseFrame', rows.get('EnterpriseFrame')[0], 'shared core frame');
    Object.assign(frame0, { refParentNE: core.id, tenantId: core.tenantId, projectId: core.projectId });
    builder.markExplicitComponent('EnterpriseFrame', frame0);

    const slot0 = builder.claim('EnterpriseSlot', rows.get('EnterpriseSlot')[0], 'shared core slot #0');
    Object.assign(slot0, {
      refParentNE: core.id,
      tenantId: core.tenantId,
      projectId: core.projectId,
      hardVersion: 'CEM48S4QP01 VER C',
      softVersion: 'V200R022C00SPC100',
      // 钉非 FAN，避免背景档偶发 FAN 撑住 D5-029 反例后的下限
      functionType: 'OTHER',
      unifiedHealthStatus: 1,
      frameNativeId: frame0.frameDn,
    });
    builder.markExplicitComponent('EnterpriseSlot', slot0);

    for (const [slotIdx, host] of [[1, core], [2, ipSwitch]]) {
      const s = builder.claim('EnterpriseSlot', rows.get('EnterpriseSlot')[slotIdx], `shared hq slot #${slotIdx}`);
      Object.assign(s, {
        refParentNE: host.id,
        tenantId: host.tenantId,
        projectId: host.projectId,
        frameNativeId: frame0.frameDn,
      });
      builder.markExplicitComponent('EnterpriseSlot', s);
    }

    const psus = [0, 1, 2, 3].map(i =>
      builder.claim('PhysicalServerPSU', rows.get('PhysicalServerPSU')[i], `shared server PSU #${i}`),
    );
    Object.assign(psus[0], {
      parentResId: servers[0].oriResId, tenantId: servers[0].tenantId, projectId: servers[0].projectId,
      ratedPower: 1200, unifiedHealthStatus: 8,
    });
    Object.assign(psus[1], {
      parentResId: servers[1].oriResId, tenantId: servers[1].tenantId, projectId: servers[1].projectId,
      ratedPower: 600, unifiedHealthStatus: 0,
    });
    Object.assign(psus[2], {
      parentResId: servers[0].oriResId, tenantId: servers[0].tenantId, projectId: servers[0].projectId,
      unifiedHealthStatus: 8,
    });
    Object.assign(psus[3], {
      parentResId: servers[2].oriResId, tenantId: servers[2].tenantId, projectId: servers[2].projectId,
      unifiedHealthStatus: 3,
    });
    for (const p of psus) builder.markExplicitComponent('PhysicalServerPSU', p);

    const disk0 = builder.claim('PhysicalServerDisk', rows.get('PhysicalServerDisk')[0], 'shared server disk #0');
    Object.assign(disk0, {
      parentResId: servers[0].oriResId,
      tenantId: servers[0].tenantId,
      projectId: servers[0].projectId,
      unifiedHealthStatus: 0,
    });
    builder.markExplicitComponent('PhysicalServerDisk', disk0);

    const disk1 = builder.claim('PhysicalServerDisk', rows.get('PhysicalServerDisk')[1], 'shared server disk #1');
    Object.assign(disk1, {
      parentResId: servers[1].oriResId,
      tenantId: servers[1].tenantId,
      projectId: servers[1].projectId,
      unifiedHealthStatus: null,
    });
    builder.markExplicitComponent('PhysicalServerDisk', disk1);

    const storageDisk0 = builder.claim('SYS_StorageDisk', rows.get('SYS_StorageDisk')[0], 'shared storage disk #0');
    Object.assign(storageDisk0, {
      parentResId: flash[0].id,
      tenantId: flash[0].tenantId,
      projectId: flash[0].projectId,
      totalCapacity: String(disk0.capacity),
    });
    builder.markExplicitComponent('SYS_StorageDisk', storageDisk0);

    // 保障 C3-003 (3 种角色控制器)、C3-004 (故障备电)、C3-010 (定速在线风扇) 跨种子稳定
    const bbu0 = builder.claim('SYS_BackupPower', rows.get('SYS_BackupPower')[0], 'shared fault BBU');
    Object.assign(bbu0, {
      parentResId: flash[0].id,
      tenantId: flash[0].tenantId,
      projectId: flash[0].projectId,
      healthStatus: '2',
    });
    builder.markExplicitComponent('SYS_BackupPower', bbu0);

    ['0', '1', '2'].forEach((role, idx) => {
      const ctrl = builder.claim('SYS_Controller', rows.get('SYS_Controller')[idx], `shared controller role=${role}`);
      Object.assign(ctrl, {
        parentResId: flash[0].id,
        tenantId: flash[0].tenantId,
        role,
      });
      builder.markExplicitComponent('SYS_Controller', ctrl);
    });

    const fan0 = builder.claim('SYS_Fan', rows.get('SYS_Fan')[0], 'shared fixed-speed fan');
    Object.assign(fan0, {
      parentResId: flash[0].id,
      tenantId: flash[0].tenantId,
      projectId: flash[0].projectId,
      type: '定速风扇',
      runningStatus: '1',
    });
    builder.markExplicitComponent('SYS_Fan', fan0);

    // 保障 C7-013 / C3-011 华为光模块跨种子稳定
    const netOpt = builder.claim('EnterpriseOpticalModule', rows.get('EnterpriseOpticalModule')[0], 'shared net optical module');
    Object.assign(netOpt, {
      neResId: core.id,
      tenantId: core.tenantId,
      projectId: core.projectId,
      ifName: 'GigabitEthernet0/0/1',
      vendorName: '华为',
    });
    builder.markExplicitComponent('EnterpriseOpticalModule', netOpt);

    const srvOpt = builder.claim('PhysicalServerOpticalModule', rows.get('PhysicalServerOpticalModule')[0], 'shared server optical module');
    Object.assign(srvOpt, {
      neResId: servers[0].oriResId,
      tenantId: servers[0].tenantId,
      projectId: servers[0].projectId,
      vendorName: '华为',
    });
    builder.markExplicitComponent('PhysicalServerOpticalModule', srvOpt);

    // 认领并绑定 4 台共享终端至 Acc-SW-01（生产终端与接入导航仍挂在这台上）。
    const terminals = rows.get('EntTerminalElement');
    for (let i = 0; i < 4; i++) {
      const t = builder.claim('EntTerminalElement', terminals[i], `shared terminal #${i}`);
      Object.assign(t, {
        accessDeviceId: access.id,
        tenantId: access.tenantId,
        siteId: access.projectId,
        projectId: access.projectId,
        vendor: i < 2 ? '联想' : '戴尔',
        status: i === 0 ? -1 : 0,
        ...(i === 0 ? { name: '生产终端-01', mac: '9E-CB-73-34-64-25', blockStatus: 1 } : {}),
      });
      builder.markExplicitComponent('EntTerminalElement', t);
    }
    // C5-025 额外检查要求至少 10 台 status=0（健康偏置下该档稀缺）。
    // 只改状态，不改 accessDeviceId，避免 Acc-SW-01 终端数抢走 D1-025 的 MAX。
    for (let i = 4; i < 14; i++) {
      const t = builder.claim('EntTerminalElement', terminals[i], `shared status-0 terminal #${i}`);
      Object.assign(t, { status: 0 });
      builder.markExplicitComponent('EntTerminalElement', t);
    }

    // 8. 声明 4 条共享基座链路（阶段 5 在端口生成后统一补全冗余与端口字段）
    // linkType 显式钉死，避免默认枚举抽到 1（LLDP）后与 D1-045 计数叠车
    builder.addLink(core, access, 'core-access', { linkStatus: 2, linkType: 2 });
    builder.addLink(core, ipSwitch, 'core-ipswitch', { linkStatus: 0, linkType: 2 });
    builder.addLink(controller, core, 'controller-core', { linkStatus: 2, linkType: 2 });
    builder.addLink(core, servers[0], 'core-server0', { linkStatus: 0, linkType: 2 });

    // 9. 声明共享基座告警（全部相对 anchorMs）
    for (let i = 0; i < 25; i++) {
      builder.addAlarm(access, {
        name: 'SNMP 采集超时',
        occurOffsetMs: -(i + 1) * 3600000,
        acked: 0,
        cleared: 0,
        severity: (i % 4) + 1,
        serial: i % 2 === 0,
      });
    }
    builder.addAlarm(core, { name: 'Route Change', occurOffsetMs: -12 * 3600000, severity: 1, acked: 1, cleared: 0 });
    builder.addAlarm(core, { name: '对象删除', occurOffsetMs: -day, severity: 3, acked: 1, cleared: 0 });
    builder.addAlarm(servers[0], {
      name: 'OS用户SSH免密指纹文件内容格式错误告警',
      occurOffsetMs: -2 * day,
      severity: 2,
      acked: 1,
      cleared: 0,
      serial: true,
    });
    builder.addAlarm(servers[1], { name: '服务器管理接口不可达', occurOffsetMs: -day, severity: 2, acked: 1, cleared: 0 });
    builder.addAlarm(flash[0], {
      name: '存储缓存使用率过高',
      occurOffsetMs: -day,
      severity: 3,
      acked: 1,
      cleared: 0,
      serial: true,
    });
    // 为 A2-004 与 C3-030 额外保留 id 形态告警，确保跨种子稳定
    builder.addAlarm(flash[0], {
      name: '存储缓存使用率过高',
      occurOffsetMs: -12 * 3600000,
      severity: 3,
      acked: 1,
      cleared: 0,
      serial: false,
    });
    builder.addAlarm(flash[0], {
      name: '存储池容量不足',
      occurOffsetMs: -6 * 3600000,
      severity: 1,
      acked: 1,
      cleared: 0,
      serial: false,
    });
    builder.addAlarm(flash[1], {
      name: '存储池容量不足',
      occurOffsetMs: -8 * 3600000,
      severity: 1,
      acked: 1,
      cleared: 0,
      serial: false,
    });
    builder.addAlarm(olts[0], { name: 'OLT 管理通道异常', occurOffsetMs: -day, severity: 1, acked: 1, cleared: 0 });
    // 为 A2-003 与 C2-013 补充智造园区交换机未清除告警
    const parkSwitch = parkDevices.find(d => isSwitch(d));
    if (parkSwitch) {
      builder.addAlarm(parkSwitch, {
        name: '管理通道不可达',
        occurOffsetMs: -2 * day,
        severity: 2,
        acked: 1,
        cleared: 0,
      });
    }

    // 10. 注册共享 KPI 覆写与额外采样时刻
    builder.overrideMetric(servers[0], 'ServerDeviceKPI', 'cpuUsage', (_id, t) => 80 + 3 * Math.sin(t / day));
    builder.overrideMetric(servers[0], 'ServerDeviceKPI', 'memUsage', (_id, t) => 76 + 4 * Math.cos(t / day));
    builder.overrideMetric(servers[2], 'ServerDeviceKPI', 'cpuUsage', (_id, t) => 35 + 5 * Math.sin(t / day));
    // core 与 ipSwitch 的 CPU/内存基线区分，支撑双设备对比场景。
    builder.overrideMetric(core, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => 88 + 3 * Math.sin(t / day));
    builder.overrideMetric(core, 'NetworkDeviceKPI', 'memUsage', (_id, t) => 86 + 4 * Math.cos(t / day));
    builder.overrideMetric(ipSwitch, 'NetworkDeviceKPI', 'cpuUsage', (_id, t) => 82 + 3 * Math.sin(t / day));
    builder.overrideMetric(ipSwitch, 'NetworkDeviceKPI', 'memUsage', (_id, t) => 80 + 4 * Math.cos(t / day));
    // 50 小时纯 UTC 绝对缺口：在任意 IANA 时区（含 DST 25h 日）均完整覆盖至少 1 个当地日以支撑按设备-日统计的考卷，且严格早于近 3 天、不干扰其他卷场景。
    builder.addMetricGap(ipSwitch, 'DeviceOnlineKPI', anchorMs - 6 * day, anchorMs - 4 * day + 2 * 3600000);
    builder.overrideMetric(flash[0], 'StorageDeviceKPI', 'memoryusage', (_id, t) => 65 + 8 * Math.sin(t / day));
    builder.overrideMetric(olts[0], 'PonDeviceKPI', 'memUsage', (_id, t) => 70 + 6 * Math.cos(t / day));
    builder.overrideMetric(ap, 'NetworkAPKPI', 'hwAPUpPortPER', (_id, t, val) => (
      t >= anchorMs - 6 * 3600000 && t < anchorMs - 3 * 3600000 ? 2.4 : val
    ));

    for (const table of [...schemaCtx.tables.keys()].filter(t => schemaCtx.tables.get(t).fields.some(f => f.column === 'ts'))) {
      builder.addExtraTimes(table, ms => [15, 45, 90].map(m => ms - m * 60000));
    }

    const sharedOut = Object.freeze({
      company,
      otherTenant,
      hq,
      manufacturing,
      manufacturingEast,
      hightech,
      core,
      access,
      ipSwitch,
      controller,
      ap,
      servers,
      flash,
      distributed,
      olts,
      onus,
    });
    // 周回归升格题场景钉依赖 shared；在返回前挂上再构建
    ctx.shared = sharedOut;
    buildRWeekFixtures(ctx);
    return sharedOut;
  },
};
