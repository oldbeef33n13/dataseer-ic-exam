import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { NET, SRV, STO, PON, FC, primaryDomains, siteDomains } from './engine/device-domains.mjs';
import { checkExamCoverage } from './coverage.mjs';
import { openBaseSnapshot } from './engine/base-snapshot.mjs';
import { generateBackground } from './engine/background.mjs';
import { OwnershipConflictError, OwnershipLedger, ScenarioBuilder } from './engine/scenario-builder.mjs';
import {
  createSchemaContext,
  grain,
  hash,
  hash32,
  hashFile,
  iso,
  keyedRandom,
  leaves,
  loadCatalog,
  loadModel,
  quote,
  wire,
  validateOptions,
} from './engine/schema.mjs';
import { resolveVolumes, sharedBaseline } from './exams/registry.mjs';
import { alarmEvent, alarmFamilies, alarmFields, alarmProfile, systemAlarmProfile } from './icloud-alarm-profiles.mjs';
import { createAvailability } from './icloud-availability.mjs';
import { categoryRandom } from './icloud-category-profiles.mjs';
import { createKpiWaves } from './kpi-waveforms.mjs';
import { createPonOptics } from './pon-optics.mjs';
import { hasValidationFailures, validate } from './validate.mjs';

export { loadModel, validate };

const defaultQuestions = fileURLToPath(new URL('../../questions/', import.meta.url));

// Compress exceptional peaks smoothly instead of clipping many samples to 100.
const utilization = value => (value <= 92 ? Math.max(0, value) : 92 + 8 * (1 - Math.exp(-(value - 92) / 8)));

const profiles = {
  ServerDeviceKPI: {
    cpuUsage: [[78, 16], [45, 10], [12, 7]],
    memUsage: [[66, 15], [48, 9], [22, 8]],
    systemPower: [[860, 160], [540, 80], [300, 40]],
    averagePower: [[820, 140], [510, 70], [280, 35]],
    peakPower: [[1180, 190], [760, 95], [420, 50]],
  },
  StorageDeviceKPI: {
    cpuusage: [[86, 10], [40, 10], [10, 6]],
    memoryusage: [[78, 10], [45, 8], [20, 8]],
  },
  StorageHardDriveKPI: {
    utility: [[85, 8], [45, 12], [12, 8]],
    avgreadiosize: [[512, 96], [256, 64], [64, 32]],
    avgwriteiosize: [[410, 80], [200, 48], [48, 24]],
  },
};

const defaultWaves = createKpiWaves(20261031);
const defaultAvailability = createAvailability(20261031);

// 指标分支只随 (table, column) 变化：建列级求值计划一次，正则链的判定顺序
// 与旧 metricValue 的 if 链逐项一致，热路径按 kind 直接分发。
const columnPlans = new Map();
const noisyKinds = new Set(['profile', 'temperature', 'loss', 'ping', 'speed', 'utilization']);
function columnPlan(table, column) {
  const key = `${table}\0${column}`;
  let plan = columnPlans.get(key);
  if (plan) return plan;
  const kind = /effcnt$/i.test(column) ? 'effcnt'
    : profiles[table]?.[column] ? 'profile'
    : /onlineRate/i.test(column) ? 'onlineRate'
    : /optics.*power/i.test(column) ? 'optics'
    : /rssi/i.test(column) ? 'rssi'
    : /noise/i.test(column) ? 'noise'
    : /temperature/i.test(column) ? 'temperature'
    : /loss|retry.*rate|PortPER/i.test(column) ? 'loss'
    : /errors?|BipError/i.test(column) ? 'errors'
    : /jitter/i.test(column) ? 'jitter'
    : /PingRespTime/i.test(column) ? 'ping'
    : /delay/i.test(column) ? 'delay'
    : /^(portCount|adminStatusCount)$/i.test(column) ? 'portTotal'
    : /^(portUsedCount|operStatusCount)$/i.test(column) ? 'portUsed'
    : /count|Terminals/i.test(column) ? 'count'
    : /speed|traffic|octets|bytes|Ethport.*Rate/i.test(column) ? 'speed'
    : /power/i.test(column) ? 'power'
    : 'utilization';
  plan = {
    column, kind, noise: noisyKinds.has(kind), profiles: profiles[table]?.[column],
    rawProfile: /power|iosize/i.test(column), tx: /tx/i.test(column),
    scale: /bytes|octets(?!speed)/i.test(column) ? 100000000 : 100000,
  };
  columnPlans.set(key, plan);
  return plan;
}

// 单元格求值：各分支表达式与旧 metricValue 逐字一致。噪声只在分支用到时才计算——
// keyedRandom 是纯函数（输出完全由键决定），每格按需调用一次与旧的
// 「非 effcnt 列恰好消费一次 random」在取值上等价；ctx.noise 预置时直接使用
// （metricValue 对外契约仍消费调用方传入的 random）。
function cellValue(plan, shape, ctx) {
  if (plan.kind === 'effcnt') return 1;
  const { index, sample, interval, startMs, time, weekday, incident, progress, seed, table, resId, online } = ctx;
  const { daily, load: dayLoad, jitter } = shape.at(startMs + sample * interval);
  const load = dayLoad * (weekday ? 1 : 0.76);
  const variation = jitter * 8;
  const noise = ctx.noise ?? (plan.noise ? (keyedRandom(seed, table, resId, time, plan.column) - 0.5) * 1.2 : 0);
  switch (plan.kind) {
    case 'profile': {
      const profile = plan.profiles[index % 3];
      const trend = progress * [18, -12, 2][index % 3] * shape.trend;
      const number = Math.max(0, profile[0] * shape.baseline + profile[1] * daily + trend * 0.25
        + (index % 7 - 3) * 0.5 + variation + noise + incident * profile[1]);
      return plan.rawProfile ? number : utilization(number);
    }
    case 'onlineRate':
      return (online ?? ((time, span) => defaultAvailability.rate({ id: `${table}:${index}` }, time, span)))(time, interval);
    case 'optics': return (plan.tx ? -4 : -20) + daily * 1.5 - incident * 3;
    case 'rssi': return -65 + daily * 7 - incident * 8;
    case 'noise': return -96 + daily * 3 + incident * 7;
    case 'temperature': return 33 + load * 25 + (index % 5) + incident * 20 + noise;
    case 'loss': return Math.max(0, 0.08 + load * 0.15 + incident * 3 + noise * 0.03);
    case 'errors': return Math.round(load * 2 + incident * (20 + (index % 5)));
    case 'jitter': return 0.3 + load * 2 + incident * 12;
    case 'ping': return Math.max(1, [24, 55, 82][index % 3] * shape.baseline + daily * 8 + variation + incident * 45 + noise);
    case 'delay': return 2 + load * 12 + incident * 80;
    case 'portTotal': return table === 'NetworkDeviceKPI' ? 4 : 48;
    case 'portUsed': return Math.round((table === 'NetworkDeviceKPI' ? 4 : 48) * load);
    case 'count': return Math.round(8 + (20 + (index % 8) * 8) * load + incident * 10);
    case 'speed': return Math.max(0, plan.scale * (1 + (index % 6) * 0.35) * (load + incident * 0.25 + noise * 0.005));
    case 'power': return 150 + index * 10 + daily * 20;
    default: {
      const trend = progress * [18, -12, 2][index % 3] * shape.trend;
      return utilization([68, 45, 18][index % 3] * shape.baseline + daily * 9 + trend
        + (index % 7 - 3) * 0.8 + variation + noise + incident * 18);
    }
  }
}

// 每个采样计算一次的业务时钟量（hour/weekday/incident/progress），写入 ctx 供各列共用
function sampleEnvelope(ctx) {
  const elapsed = ctx.sample * ctx.interval;
  // A synthetic UTC+08 business clock: peaks around afternoon, quiet nights,
  // lower weekends and occasional resource-specific incidents.
  const clock = new Date(ctx.startMs + elapsed + 8 * 3600000);
  const hour = clock.getUTCHours() + clock.getUTCMinutes() / 60;
  ctx.hour = hour;
  ctx.weekday = ![0, 6].includes(clock.getUTCDay());
  ctx.incident = (Math.floor(elapsed / 86400000) + ctx.index) % 11 === 3
    ? Math.exp(-Math.pow((hour - 15) / 1.2, 2)) : 0;
  ctx.progress = ctx.sample / Math.max(1, ctx.samples - 1);
}

export function metricValue(table, column, index, sample, interval, random, samples = 1, startMs = 0, waves = defaultWaves, online = null, sampleTime = startMs + sample * interval) {
  const plan = columnPlan(table, column);
  // 对外旧契约：非 effcnt 列恰好消费一次 random()，即使分支不用噪声
  // （调用方可能传入有状态 RNG，推进状态的次数保持不变）。
  const ctx = {
    index, sample, samples, interval, startMs, time: sampleTime,
    weekday: true, incident: 0, progress: 0, seed: 0, table, resId: '', online,
    noise: plan.kind === 'effcnt' ? 0 : (random() - 0.5) * 1.2,
  };
  sampleEnvelope(ctx);
  return cellValue(plan, waves(table, column, index), ctx);
}

// 仅限 KPI 展开主循环使用的时间戳格式化，输出与 Date#toISOString 一致：
// 日期段按 UTC 日由 Date 换算并缓存，时间段按日内毫秒缓存拼接。
// 缓存上界很小：天数 + 24 × 采样抖动取值数（约千级），键含绝对时刻，跨 generate 调用可复用。
const isoDayCache = new Map();
const isoTimeCache = new Map();
const pad = (value, width) => String(value).padStart(width, '0');
function fastIso(ms) {
  const day = Math.floor(ms / 86400000);
  const remainder = ms - day * 86400000;
  let date = isoDayCache.get(day);
  if (date === undefined) {
    date = new Date(ms).toISOString().slice(0, 10);
    isoDayCache.set(day, date);
  }
  let time = isoTimeCache.get(remainder);
  if (time === undefined) {
    time = `${pad(Math.floor(remainder / 3600000), 2)}:${pad(Math.floor(remainder / 60000) % 60, 2)}:${pad(Math.floor(remainder / 1000) % 60, 2)}.${pad(remainder % 1000, 3)}`;
    isoTimeCache.set(remainder, time);
  }
  return `${date}T${time}Z`;
}

const deviceFamilies = siteDomains;

function buildDeviceLookup(rows) {
  const map = new Map();
  for (const family of deviceFamilies) {
    for (const row of rows.get(family) ?? []) {
      map.set(row.id, { family, row });
    }
  }
  return map;
}

function deriveRelationsAndPorts({ model, schemaCtx, rows, tier0Counts, hooks, ledger, examProfile, waves, samples, interval, startMs }) {
  const { tables, byId } = schemaCtx;
  const groups = new Map();
  const identityField = field => field.is_key || ['oriResId', 'frameDn', 'diskId', 'name', 'slotNativeId', 'sn'].includes(field.column);

  for (const relation of model.relations) {
    if (byId.get(relation.from_dataset).scope.length || byId.get(relation.to_dataset).scope.length) continue;
    for (const pair of leaves(relation.key)) {
      let fromTable = relation.from_table;
      let toTable = relation.to_table;
      let fromColumn = pair.from_column;
      let toColumn = pair.to_column;
      let field = tables.get(fromTable).fields.find(entry => entry.column === fromColumn);
      const targetField = tables.get(toTable).fields.find(entry => entry.column === toColumn);
      if (identityField(field) && !identityField(targetField)) {
        [fromTable, toTable] = [toTable, fromTable];
        [fromColumn, toColumn] = [toColumn, fromColumn];
        field = targetField;
      }
      if (identityField(field) || /tenant_?id/i.test(fromColumn) || ['projectId', 'refParentSubnet', 'parentOltResId'].includes(fromColumn)) continue;
      const key = `${fromTable}.${fromColumn}`;
      if (!groups.has(key)) groups.set(key, { table: fromTable, column: fromColumn, targets: [] });
      const targets = groups.get(key).targets;
      if (!targets.some(target => target.table === toTable && target.column === toColumn)) {
        targets.push({ table: toTable, column: toColumn });
      }
    }
  }

  const isExplicit = (table, row) => hooks.explicitComponents.get(table)?.has(String(row[schemaCtx.primaryKey(table)])) ?? false;
  const isPinned = (table, row, col) => ledger?.isPinned(table, row[schemaCtx.primaryKey(table)], col) ?? false;

  // 多遍解析 Tier-0 通用关系引用，跳过已被卷显式绑定的行与 pinnedFields
  for (let pass = 0; pass < 3; pass++) {
    for (const group of groups.values()) {
      if (examProfile && group.table === 'EnterprisePhysicalLink') continue;
      if (group.table === 'EnterpriseNetworkLTP' && group.column === 'refParentNE') continue;
      const t0Limit = tier0Counts.get(group.table) ?? 0;
      const list = rows.get(group.table);
      for (let index = 0; index < t0Limit && index < list.length; index++) {
        const row = list[index];
        if (isExplicit(group.table, row) || isPinned(group.table, row, group.column)) continue;
        const target = group.targets[index % group.targets.length];
        const candidates = rows.get(target.table);
        row[group.column] = candidates[index % (tier0Counts.get(target.table) || candidates.length)][target.column];
      }
    }
  }

  // 派生以太网口 EnterpriseNetworkLTP（UPS/Printer 在考卷模式下声明 ports=0，不挂载多余以太网口）
  const tier0LtpTemplate = rows.get('EnterpriseNetworkLTP');
  const nextLtp = [];
  const netRows = rows.get(NET);
  const t0NetCount = tier0Counts.get(NET) ?? netRows.length;

  function populatePortFields(portRow, device, portIdx, waveIndex) {
    portRow.refParentNE = device.id;
    portRow.parentResId = device.id;
    portRow.tenantId = device.tenantId;
    if ('projectId' in portRow) portRow.projectId = device.projectId;
    portRow.name = `GigabitEthernet0/0/${portIdx + 1}`;
    portRow.alias = portRow.name;
    portRow.portIndex = String(portIdx + 1);
    portRow.nativeId = portRow.name;
    portRow.bandwidth = portIdx === 3 ? 10000000000 : 1000000000;
    if (Object.hasOwn(portRow, 'interfaceType')) portRow.interfaceType = '2';
    portRow.ifType = 2;
    if (Object.hasOwn(portRow, 'isPort')) portRow.isPort = 1;
    const active = metricValue('NetworkDeviceKPI', 'operStatusCount', waveIndex,
      samples - 1, interval, () => 0.5, samples, startMs, waves);
    portRow.operState = portIdx < active ? 'active' : 'inactive';
    if ('derivedOccupied' in portRow) portRow.derivedOccupied = portRow.operState === 'active' ? 0 : [0, 1, null][portIdx % 3];
  }

  netRows.forEach((device, devIdx) => {
    const isNonEthernet = examProfile && (
      ['ne.category.ups', 'ne.category.printer', 'UPS', 'Printer'].includes(device.classification)
      || ['Ups', 'Printer'].includes(device.typeId)
    );
    const portCount = hooks.devicePorts.has(device.id)
      ? hooks.devicePorts.get(device.id)
      : (isNonEthernet ? 0 : 4);
    const waveIndex = devIdx < t0NetCount ? devIdx : (hash32(device.id) & 0x7fffffff);
    for (let p = 0; p < portCount; p++) {
      let portRow;
      if (devIdx < t0NetCount && p < 4) {
        portRow = tier0LtpTemplate[devIdx * 4 + p];
      } else {
        const idx = nextLtp.length;
        portRow = schemaCtx.createDefaultRow('EnterpriseNetworkLTP', idx, {
          id: `EnterpriseNetworkLTP-${device.id}-p${p + 1}`,
          ipAddress: `10.${200 + (Math.floor(idx / (254 * 256)) % 16)}.${Math.floor(idx / 254) % 256}.${(idx % 254) + 1}`,
        });
      }
      populatePortFields(portRow, device, p, waveIndex);
      nextLtp.push(portRow);
    }
  });
  rows.set('EnterpriseNetworkLTP', nextLtp);

  // 绑定网络光模块（跳过显式绑定的行，并避免同一端口被重复占用引发 Optional/One 基数越界）
  const portsByDevice = Map.groupBy(nextLtp, port => port.refParentNE);
  const usedOpticPorts = new Set();
  for (const row of rows.get('EnterpriseOpticalModule')) {
    if (!isExplicit('EnterpriseOpticalModule', row)) continue;
    const firstPort = portsByDevice.get(row.neResId)?.[0];
    if (firstPort && !row.ifName) row.ifName = firstPort.name;
    usedOpticPorts.add(`${row.neResId}\0${row.ifName}`);
  }
  let opticCursor = 0;
  rows.get('EnterpriseOpticalModule').forEach((row, index) => {
    if (isExplicit('EnterpriseOpticalModule', row)) return;
    let port = nextLtp[(index * 4) % nextLtp.length];
    if (usedOpticPorts.has(`${port.refParentNE}\0${port.name}`)) {
      while (opticCursor < nextLtp.length && usedOpticPorts.has(`${nextLtp[opticCursor].refParentNE}\0${nextLtp[opticCursor].name}`)) {
        opticCursor++;
      }
      if (opticCursor < nextLtp.length) port = nextLtp[opticCursor++];
    }
    usedOpticPorts.add(`${port.refParentNE}\0${port.name}`);
    row.neResId = port.refParentNE;
    row.ifName = port.name;
    row.tenantId = port.tenantId;
    row.projectId = port.projectId;
  });

  // 存储设备 parentResId 默认同步至 projectId，并同步 fcswitch 配对的 FC 扩展行
  const fcById = new Map((rows.get(FC) ?? []).map(row => [row.id, row]));
  for (const storage of rows.get(STO)) {
    if (!isPinned(STO, storage, 'parentResId')) {
      storage.parentResId = storage.projectId;
    }
    if (storage.deviceType === 'fcswitch') {
      const fcRow = fcById.get(storage.id);
      if (fcRow && !isPinned(FC, fcRow, 'parentResId')) {
        fcRow.parentResId = storage.parentResId;
      }
    }
  }

  // 子资源统一继承宿主 tenantId 与 projectId（含 Tier-0、Tier-1、Tier-2）
  const parentColumns = new Set(['parentResId', 'refParentNE', 'neResId', 'cardResId', 'portResId', 'accessDeviceId']);
  const syncChildOwnership = () => {
    for (let pass = 0; pass < 3; pass++) {
      for (const group of groups.values()) {
        if (!parentColumns.has(group.column)) continue;
        if (group.table === STO) continue;
        const pk = schemaCtx.primaryKey(group.table);
        const targetIndex = new Map();
        for (const target of group.targets) {
          for (const candidate of rows.get(target.table)) {
            const key = candidate[target.column];
            if (key !== undefined && key !== null) targetIndex.set(`${target.table}:${key}`, candidate);
          }
        }
        for (const row of rows.get(group.table)) {
          const fkVal = row[group.column];
          if (fkVal === undefined || fkVal === null || fkVal === '') continue;
          let parent = null;
          for (const target of group.targets) {
            parent = targetIndex.get(`${target.table}:${fkVal}`);
            if (parent) break;
          }
          if (!parent) continue;
          const rowKey = row[pk];
          const tenant = parent.tenantId ?? parent.TENANT_ID;
          if (tenant !== undefined && 'tenantId' in row && !ledger?.isPinned(group.table, rowKey, 'tenantId')) {
            row.tenantId = tenant;
          }
          if (parent.projectId !== undefined) {
            for (const col of ['projectId', 'refParentSubnet', 'siteId']) {
              if (col in row && !ledger?.isPinned(group.table, rowKey, col)) {
                row[col] = parent.projectId;
              }
            }
          }
        }
      }
    }
  };
  syncChildOwnership();

  // 构造并校验链路冗余字段与端口字段
  const deviceLookup = buildDeviceLookup(rows);
  const serverPortsByHost = Map.groupBy(rows.get('PhysicalServerPort'), p => p.parentResId);

  function bindLinkEndpoints(linkRow, aDev, zDev, status) {
    Object.assign(linkRow, {
      aNeResId: aDev.id,
      zNeResId: zDev.id,
      aNeName: aDev.name,
      zNeName: zDev.name,
      aNeIp: aDev.ipAddress ?? '',
      zNeIp: zDev.ipAddress ?? '',
      tenantId: aDev.tenantId,
      projectId: aDev.projectId,
      ...(status !== undefined ? { linkStatus: status } : {}),
    });
    const endPorts = [aDev, zDev].map(dev => {
      const ltpList = portsByDevice.get(dev.id);
      if (ltpList?.length) {
        return { kind: 'ltp', port: ltpList[0], bandwidth: ltpList[0].bandwidth };
      }
      if (dev.oriResId) {
        const srvPorts = serverPortsByHost.get(dev.oriResId);
        if (srvPorts?.length) {
          return { kind: 'server', port: srvPorts[0], bandwidth: 10000000000 };
        }
      }
      return { kind: 'none', port: null, bandwidth: null };
    });
    const speeds = endPorts.map(e => e.bandwidth).filter(Boolean);
    linkRow.speed = String((speeds.length ? Math.min(...speeds) : 1000000000) / 1000000);
    for (const [idx, prefix] of ['a', 'z'].entries()) {
      const info = endPorts[idx];
      if (info.kind === 'ltp') {
        Object.assign(linkRow, {
          [`${prefix}PortDn`]: info.port.id,
          [`${prefix}PortName`]: info.port.name,
          [`${prefix}PortAlias`]: info.port.alias,
          [`${prefix}PortIp`]: info.port.ipAddress,
        });
      } else if (info.kind === 'server') {
        Object.assign(linkRow, {
          [`${prefix}PortDn`]: info.port.id,
          [`${prefix}PortName`]: info.port.name,
          [`${prefix}PortAlias`]: '',
          [`${prefix}PortIp`]: '',
        });
      } else {
        Object.assign(linkRow, {
          [`${prefix}PortDn`]: '',
          [`${prefix}PortName`]: '',
          [`${prefix}PortAlias`]: '',
          [`${prefix}PortIp`]: '',
        });
      }
    }
  }

  const linkRows = rows.get('EnterprisePhysicalLink');
  if (examProfile) {
    const eligibleNet = netRows.filter(d => (portsByDevice.get(d.id)?.length ?? 0) > 0);
    const bySite = Map.groupBy(eligibleNet, d => d.projectId);
    const byTenant = Map.groupBy(eligibleNet, d => d.tenantId);
    // 背景链路 source 取同租户设备数 >1 的设备；每 5 条取一条跨站点远端，其余取同站点本端。
    const linkedDevices = eligibleNet.filter(d => (byTenant.get(d.tenantId)?.length ?? 0) > 1);
    for (const [index, row] of linkRows.entries()) {
      const source = linkedDevices[index % linkedDevices.length];
      const peers = byTenant.get(source.tenantId);
      const local = (bySite.get(source.projectId) ?? []).filter(d => d !== source);
      const remote = peers.filter(d => d.projectId !== source.projectId);
      const candidates = (index % 5 === 0 || !local.length) && remote.length ? remote : local;
      const target = candidates[index % candidates.length];
      bindLinkEndpoints(row, source, target, row.linkStatus);
    }
    for (const spec of hooks.addedLinks) {
      const row = schemaCtx.createDefaultRow('EnterprisePhysicalLink', linkRows.length, { id: spec.id, ...spec.props });
      bindLinkEndpoints(row, spec.aHandle, spec.zHandle, spec.props.linkStatus);
      Object.assign(row, spec.props);
      schemaCtx.validateRow('EnterprisePhysicalLink', row);
      linkRows.push(row);
    }
  } else {
    // 非考卷模式保持 5 族多态端点以覆盖全部 model.relations，并同步端点名称/IP/端口冗余字段
    for (const row of linkRows) {
      const a = deviceLookup.get(row.aNeResId)?.row;
      const z = deviceLookup.get(row.zNeResId)?.row;
      if (a && z) {
        bindLinkEndpoints(row, a, z, row.linkStatus);
      }
    }
  }
}

export function generate(options, model = loadModel(options.contract, options.catalog)) {
  return generateDatabase(options, model);
}

function generateDatabase(options, model, buildingBase = false) {
  const { output, seed, resources, days, intervalMinutes, anchor: inputAnchor, storageGapHours = 0, alarmsPerResourcePerDay = 2 } = options;

  // 阶段 1：契约加载与参数校验
  const { anchor, anchorMs, interval, samples, startMs, timeZone } = validateOptions(options);
  const { catalogBytes, catalog } = loadCatalog(options.catalog ?? process.env.IC_SOURCE_CATALOG);
  const schemaCtx = createSchemaContext(model, catalog, { seed, resources, tenants: options.tenants, anchorMs });
  const resolved = options.examProfile ? resolveVolumes(options.volumes) : { includeSharedBaseline: false, volumes: [] };

  const contractPath = options.contract ?? process.env.IC_GENERATION_CONTRACT;
  if (options.baseSnapshot && (resolve(options.baseSnapshot) + sep).startsWith(resolve(output) + sep)) {
    throw Error('Base snapshot directory must be outside the output directory');
  }
  const snapshot = options.baseSnapshot && !buildingBase
    ? openBaseSnapshot(options.baseSnapshot, {
      contract: contractPath ? hashFile(contractPath) : null,
      model: hash(JSON.stringify(model)), catalog: hash(catalogBytes), seed, resources,
      tenants: schemaCtx.tenants.count, days, intervalMinutes, anchor, timeZone, storageGapHours,
      alarmsPerResourcePerDay, examProfile: Boolean(options.examProfile), shared: resolved.includeSharedBaseline,
    }, path => generateDatabase({ ...options, output: path, integrity: 'full' }, model, true))
    : null;
  if (buildingBase) resolved.volumes = [];
  const baseSeries = buildingBase ? {} : null;

  // 阶段 2：生成 Tier-0 背景世界
  const waves = createKpiWaves(seed);
  const availability = createAvailability(seed);
  const bg = generateBackground(schemaCtx, { seed, resources, anchorMs, availability });
  const { rows, tier0Counts, namedSites, namedSiteRefs } = bg;
  // 在共享基座与各卷追加行之前冻结 Tier-0 行集合，供 KPI 序列下标按行身份识别 Tier-0
  const tier0Rows = new Map([...rows].map(([table, list]) => [table, new Set(list)]));

  const ledger = options.examProfile ? new OwnershipLedger() : null;
  const hooks = {
    explicitComponents: new Map(),
    devicePorts: new Map(),
    pinnedStatus: new Set(),
    addedLinks: [],
    addedAlarms: [],
    metricOverrides: [],
    customMetrics: [],
    metricGaps: [],
    extraTimes: [],
  };

  let shared = null;
  if (options.examProfile) {
    // 阶段 3：构建 Tier-1 共享基座并冻结锁定
    if (resolved.includeSharedBaseline) {
      const baselineBuilder = new ScenarioBuilder({
        owner: sharedBaseline.id,
        schemaCtx,
        rows,
        ledger,
        hooks,
        availability,
      });
      shared = sharedBaseline.build({
        builder: baselineBuilder,
        rows,
        anchorMs,
        anchor,
        namedSiteRefs,
        schemaCtx,
        ledger,
        availability,
        options,
      });
      baselineBuilder.syncStorageFcPairs();
      ledger.freezeOwner(sharedBaseline.id);
    }

    // 阶段 4：按拓扑依赖顺序执行各卷 build(ctx)，实施快照防篡改校验
    for (const volume of resolved.volumes) {
      if (!volume.build) continue;
      const before = ledger.snapshotNonOwned(rows, volume.id, schemaCtx.primaryKey);
      const volBuilder = new ScenarioBuilder({
        owner: volume.id,
        schemaCtx,
        rows,
        ledger,
        hooks,
        availability,
      });
      try {
        volume.build({
          builder: volBuilder,
          shared,
          rows,
          anchorMs,
          anchor,
          namedSiteRefs,
          schemaCtx,
          ledger,
          availability,
          options,
        });
        volBuilder.syncStorageFcPairs();
        ledger.assertNoUnauthorizedMutations(rows, volume.id, before, schemaCtx.primaryKey);
      } catch (err) {
        if (err instanceof OwnershipConflictError) throw err;
        err.message = `[volume=${volume.id}, stage=build] ${err.message}`;
        throw err;
      }
    }

    // 根据 availability 收口未显式钉死的网络设备在线状态
    for (const [index, row] of rows.get(NET).entries()) {
      if (hooks.pinnedStatus.has(row.id) || ledger.isPinned(NET, row.id, 'unifiedStatus')) continue;
      const identity = { id: row.id ?? `${NET}:${index}`, classification: row.classification ?? '' };
      row.unifiedStatus = availability.rate(identity, anchorMs - 1, 1) === 0 ? '1' : '0';
    }
  }

  // 阶段 5：统一派生关系、端口、光模块、链路冗余与父子归属
  deriveRelationsAndPorts({
    model,
    schemaCtx,
    rows,
    tier0Counts,
    hooks,
    ledger,
    examProfile: Boolean(options.examProfile),
    waves,
    samples,
    interval,
    startMs,
  });

  // 构建 KPI 序列与稳定 seriesIndex（保证 Tier-0 与他卷下标零漂移）
  const { tables } = schemaCtx;
  const pon = rows.get(PON);
  const kpiSeriesIndex = new Map();
  const ownerTables = {
    NetworkDeviceInterfaceKPI: 'EnterpriseNetworkLTP',
    NetworkDeviceBoardKPI: 'EnterpriseSlot',
    ServerDeviceKPI: SRV,
    StorageDeviceKPI: STO,
    StorageHardDriveKPI: 'SYS_StorageDisk',
  };

  for (const [table, dataset] of tables) {
    if (!dataset.fields.some(field => field.column === 'ts')) continue;
    const ownerTable = ownerTables[table] ?? (table.startsWith('Pon') ? PON : NET);
    const apSeries = { NetworkAPKPI: 1, NetworkApRadioKPI: 2, NetworkApRadioSsidKPI: 3 }[table];
    const ponPorts = table === 'PonDevicePonPortKPI';
    const owners = apSeries
      ? rows.get(NET).filter(row => ['ne.category.fatap', 'AP'].includes(row.classification))
      : ponPorts
        ? pon.filter(row => row.classification === 'ne.category.olt')
        : rows.get(ownerTable);
    if (!owners.length) throw new Error(`No eligible resource owners for ${table}`);

    const t0OwnerCount = tier0Counts.get(ownerTable) ?? 0;
    const ownerTier0Index = new Map(rows.get(ownerTable).map((r, i) => [r, i]));
    const baseTemplate = rows.get(table)[0];
    const seriesIdxMap = new Map();
    kpiSeriesIndex.set(table, seriesIdxMap);

    if (apSeries || ponPorts) {
      const perOwner = apSeries || 4;
      const list = [];
      let apCounter = 0;
      owners.forEach(owner => {
        const rawIdx = ownerTier0Index.get(owner) ?? -1;
        const isTier0 = rawIdx >= 0 && rawIdx < t0OwnerCount;
        const baseSeq = isTier0 ? apCounter++ : (hash32(owner.id) & 0x0fffffff);
        for (let part = 0; part < perOwner; part++) {
          const index = baseSeq * perOwner + part;
          const resId = table === 'NetworkAPKPI' ? owner.id : schemaCtx.id(table, list.length);
          const row = {
            ...baseTemplate,
            resId,
            parentId: owner.id,
            tenantId: owner.tenantId,
            projectId: owner.projectId,
            ...(table === 'NetworkApRadioKPI' ? { radioName: `Radio${part + 1}` } : {}),
            ...(table === 'NetworkApRadioSsidKPI' ? { ssidName: ['Campus-Office', 'Campus-Guest', 'Campus-IoT'][part] } : {}),
            ...(ponPorts ? { portName: `GPON0/0/${part + 1}` } : {}),
          };
          list.push(row);
          seriesIdxMap.set(row, index);
        }
      });
      rows.set(table, list);
      continue;
    }

    if (table === 'PonDeviceOnuKPI') {
      const onus = pon.filter(entry => entry.classification === 'ne.category.pon.onu');
      const t0PonCount = tier0Counts.get(PON) ?? 0;
      const list = onus.map((onu, idx) => {
        const rawIdx = ownerTier0Index.get(onu) ?? -1;
        const stableIdx = rawIdx >= 0 && rawIdx < t0PonCount ? idx : (hash32(onu.id) & 0x7fffffff);
        const row = {
          ...baseTemplate,
          resId: onu.id,
          tenantId: onu.tenantId,
          parentId: onu.parentOltResId,
          ...('projectId' in baseTemplate ? { projectId: onu.projectId } : {}),
        };
        seriesIdxMap.set(row, stableIdx);
        return row;
      });
      rows.set(table, list);
      continue;
    }

    let tier0Seq = 0;
    const combinedOwners = owners.map(o => {
      // Tier-0 成员按行身份判定而非行位置：端口表重建后，Tier-0 的非以太网设备不占端口，
      // 位置与 Tier-0 计数不再对应。Tier-0 序列取其内部序号，其余序列按 id 哈希，
      // 启用的卷不同不影响既有序列的下标
      const isTier0 = tier0Rows.get(ownerTable).has(o);
      const stableIdx = isTier0 ? tier0Seq++ : (hash32(o.id ?? o.resId ?? o.slotNativeId) & 0x7fffffff);
      return { owner: o, stableIdx };
    });

    const baseRows = rows.get(table);
    const list = combinedOwners.map(({ owner, stableIdx }, idx) => {
      const row = { ...(baseRows[idx] ?? baseTemplate) };
      row.resId = (table === 'NetworkDeviceBoardKPI' ? owner.slotNativeId : owner.id)
        ?? owner.resId ?? owner.diskId ?? schemaCtx.id(ownerTable, idx);
      if ('tenantId' in row) row.tenantId = owner.tenantId ?? schemaCtx.id('V_TENANT', schemaCtx.tenants.assignments[idx % resources]);
      if ('parentId' in row) {
        row.parentId = table === 'StorageDeviceKPI'
          ? owner.id
          : owner.refParentNE ?? owner.parentResId ?? owner.id ?? row.resId;
      }
      if ('projectId' in row) row.projectId = owner.projectId ?? row.projectId;
      if ('deviceName' in row) row.deviceName = owner.name;
      if ('interfaceName' in row) row.interfaceName = owner.name;
      if ('classification' in row) row.classification = owner.classification;
      seriesIdxMap.set(row, stableIdx);
      return row;
    });
    rows.set(table, list);
  }

  const seriesGaps = [];
  if (storageGapHours) {
    const storageArrays = rows.get(STO).filter(row => tier0Rows.get(STO).has(row) && row.deviceType !== 'fcswitch');
    const gapIndices = storageArrays.length > 11 ? [2, 11]
      : storageArrays.length > 3 ? [2, storageArrays.length - 1]
      : [1, 2];
    for (const idx of gapIndices) {
      const target = storageArrays[idx];
      if (!target) continue;
      seriesGaps.push({
        table: 'StorageDeviceKPI',
        resId: target.id,
        endExclusive: iso(anchorMs - storageGapHours * 3600000),
      });
    }
  }
  const gapEnds = new Map(seriesGaps.map(gap => [gap.resId, Date.parse(gap.endExclusive)]));

  // 阶段 6：生成告警（Tier-0 背景告警仅遍历 Tier-0 资产集合 + 统一告警工厂物化 Tier-1/Tier-2）
  const identities = new Map();
  for (const family of primaryDomains) {
    for (const row of rows.get(family)) identities.set(row.id, row);
  }
  const availabilityIdentity = (row, table, index) => {
    const owner = identities.get(row.resId ?? row.id) ?? row;
    return { id: owner.id ?? row.resId ?? `${table}:${index}`, classification: owner.classification ?? '' };
  };

  let alarmRngState = (seed ^ 0x5f3759df) >>> 0;
  const alarmRandom = () => {
    alarmRngState = (Math.imul(alarmRngState, 1664525) + 1013904223) >>> 0;
    return alarmRngState / 4294967296;
  };

  const metypeValues = schemaCtx.enums.get('T_CURRENT_ALARM.METYPE') ?? [];
  const ltpRows = rows.get('EnterpriseNetworkLTP');
  const alarmTemplates = rows.get('T_CURRENT_ALARM');
  const alarmAssets = new Map(primaryDomains.map(family => [
    family,
    rows.get(family).slice(0, tier0Counts.get(family)).map(owner => alarmProfile(family, owner, ltpRows, { metypeValues })),
  ]));

  const alarms = [];
  for (let day = Math.floor(startMs / 86400000) * 86400000, dayIndex = 0; day < anchorMs; day += 86400000, dayIndex++) {
    const begin = Math.max(startMs, day);
    const end = Math.min(anchorMs, day + 86400000);
    const weekday = ![0, 6].includes(new Date(day).getUTCDay());
    const volume = resources * alarmsPerResourcePerDay;
    const count = Math.max(primaryDomains.length, Math.round(volume * (weekday ? 1.1 : 0.8)
      * (1 + 0.18 * Math.sin(dayIndex * 0.8) + (dayIndex % 13 === 4 ? 0.35 : 0))));
    for (let slot = 0; slot < count; slot++) {
      const row = { ...alarmTemplates[slot % alarmTemplates.length] };
      const index = (Math.floor(slot / primaryDomains.length) + dayIndex * 5) % resources;
      const eventIndex = alarms.length;
      const family = primaryDomains[slot % primaryDomains.length];
      const owner = rows.get(family)[index];
      const { ports, ...profile } = alarmAssets.get(family)[index];
      Object.assign(row, profile);
      row.STREXT13 = owner.projectId ?? schemaCtx.id('V_SITE', index);
      row.STREXT8 = slot % 2 === 0 ? row.STREXT13 : null;
      row.MENAME = owner.name;
      row.MANUFACTURER = owner.manufacturer ?? '';
      row.PRODUCTNAME = owner.productName ?? owner.productmodel ?? '';
      row.TENANT = rows.get('V_TENANT').find(tenant => tenant.REL_TENANT_ID === owner.tenantId)?.TENANT_NAME ?? '';
      row.CSN = eventIndex + 1;
      const severity = categoryRandom(seed, 'T_CURRENT_ALARM', eventIndex, 'SEVERITY');
      row.SEVERITY = severity < 0.10 ? 1 : severity < 0.28 ? 2 : severity < 0.60 ? 3 : 4;
      const recent = dayIndex >= days - 2;
      row.ACKED = (slot + dayIndex) % 5 === 0 ? 0 : 1;
      row.CLEARED = (slot + dayIndex) % (recent ? 3 : 13) === 0 ? 0 : 1;
      row.LOCATION = owner.projectId ?? owner.name;
      const duration = Math.min(120000, Math.max(0, end - begin - 1));
      const occur = Math.max(startMs, Math.min((gapEnds.get(owner.id) ?? anchorMs) - duration - 1,
        Math.floor(begin + (slot + 0.2 + alarmRandom() * 0.6) / count * Math.max(1, end - begin - duration))));
      const metricTable = {
        [SRV]: 'ServerDeviceKPI',
        [STO]: 'StorageDeviceKPI',
        [PON]: 'PonDeviceKPI',
      }[family] ?? 'NetworkDeviceKPI';
      const load = waves(metricTable, metricTable === 'StorageDeviceKPI' ? 'cpuusage' : 'cpuUsage', index).at(occur).load;
      Object.assign(row, alarmFields(alarmEvent(
        { ...profile, ports },
        load,
        availability.rate(availabilityIdentity(owner, family, index), occur, 60000) < 100,
        categoryRandom(seed, 'T_CURRENT_ALARM', eventIndex, 'event'),
        categoryRandom(seed, 'T_CURRENT_ALARM', eventIndex, 'event-variant'),
      )));
      const port = ports[Math.floor(categoryRandom(seed, 'T_CURRENT_ALARM', eventIndex, 'port') * ports.length)];
      row.MOI = ['链路质量下降', '端口错误率升高'].includes(row.ALARMNAME) ? `Port ID=${port.portIndex}` : '';
      for (const column of ['OCCURUTC', 'OCCURTIME', 'LATESTOCCURUTC', 'LATESTOCCURTIME']) row[column] = occur;
      row.ARRIVEUTC = occur + Math.min(1000, duration);
      row.ACKUTC = row.ACKED ? occur + Math.floor(duration / 2) : 0;
      row.CLEARUTC = row.CLEARED ? occur + duration : 0;
      row.CLEARTIME = row.CLEARUTC;
      row.ENDUTC = row.CLEARUTC;
      row.COMMENTUTC = row.ACKUTC;
      alarms.push(row);
    }
  }

  // Keep device events intact. Use the existing event clock and tenant for
  // one independent system event per published spelling.
  const system = schemaCtx.enumDefinitions.get('T_CURRENT_ALARM.MECATEGORY')?.find(v => v.id === 'System');
  if (alarms.length && system) {
    const source = alarms.at(-1);
    for (const category of system.wires.map(wire)) {
      const { ports, ...profile } = systemAlarmProfile(category);
      alarms.push({ ...source, ...profile, CSN: alarms.length + 1 });
    }
  }

  // 统一告警工厂物化 Tier-1 / Tier-2 增量告警
  const stoById = new Map(rows.get(STO).map(row => [row.id, row]));
  const familyByOwner = new Map();
  for (const family of [...primaryDomains, FC]) {
    for (const owner of rows.get(family)) familyByOwner.set(owner, family);
  }
  const tenantNameById = new Map(rows.get('V_TENANT').map(t => [t.REL_TENANT_ID, t.TENANT_NAME]));
  const siteNameById = new Map(rows.get('V_SITE').map(s => [s.SITE_ID, s.NAME]));
  for (const spec of hooks.addedAlarms) {
    const rawFamily = familyByOwner.get(spec.ownerHandle);
    if (!rawFamily) throw new Error(`[${spec.owner}] Unknown alarm owner handle`);
    const resolvedFamily = rawFamily === FC ? STO : rawFamily;
    const resolvedOwner = rawFamily === FC ? (stoById.get(spec.ownerHandle.id) ?? spec.ownerHandle) : spec.ownerHandle;
    const expectedCategory = alarmFamilies[resolvedFamily];
    const template = alarms.find(a => a.MECATEGORY === expectedCategory) ?? alarmTemplates[0];
    const { ports, ...profile } = alarmProfile(resolvedFamily, resolvedOwner, ltpRows, { metypeValues });
    const occur = anchorMs + spec.occurOffsetMs;
    const clear = spec.cleared ? anchorMs + (spec.clearOffsetMs ?? (spec.occurOffsetMs + 2000)) : 0;
    const acked = spec.acked ?? 1;
    const cleared = spec.cleared ?? 0;
    const row = {
      ...template,
      ...profile,
      CSN: alarms.length + 1,
      ...alarmFields(spec.name),
      SEVERITY: spec.severity ?? 2,
      ACKED: acked,
      CLEARED: cleared,
      STREXT8: null,
      MOI: '',
      OCCURUTC: occur,
      OCCURTIME: occur,
      LATESTOCCURUTC: occur,
      LATESTOCCURTIME: occur,
      ARRIVEUTC: Math.min(anchorMs - 1, occur + 1000),
      ACKUTC: acked ? Math.min(anchorMs - 1, occur + 1000) : 0,
      CLEARUTC: clear,
      CLEARTIME: clear,
      ENDUTC: clear,
      COMMENTUTC: acked ? Math.min(anchorMs - 1, occur + 1000) : 0,
      TENANT: tenantNameById.get(resolvedOwner.tenantId) ?? '',
      LOCATION: siteNameById.get(resolvedOwner.projectId) ?? resolvedOwner.name,
    };
    if (spec.name === 'Route Change') row.PROBABLECAUSE = '路由配置发生变更';
    if (spec.serial) row.MEDN = resolvedOwner.sn;
    if (spec.moi && ports.length) row.MOI = spec.moi;
    alarms.push(row);
  }
  rows.set('T_CURRENT_ALARM', alarms);

  // 阶段 7 & 8：建表、键控哈希 RNG 流式 KPI 展开、校验、覆盖检查与原子发布
  // 覆写索引为 table → column → ownerId 三级 Map，热路径免拼字符串键；
  // customMetrics 仍对每个单元格全量调用，不按表过滤。
  const overrideIndex = new Map();
  for (const ov of hooks.metricOverrides) {
    let byColumn = overrideIndex.get(ov.table);
    if (!byColumn) overrideIndex.set(ov.table, byColumn = new Map());
    let byOwner = byColumn.get(ov.column);
    if (!byOwner) byColumn.set(ov.column, byOwner = new Map());
    byOwner.set(ov.ownerId, ov.fn);
  }
  const customMetrics = hooks.customMetrics;
  const applyMetricHooks = (tableOverrides, table, column, ownerId, time, baseValue) => {
    let val = baseValue;
    for (const custom of customMetrics) {
      val = custom.fn(table, column, ownerId, time, val);
    }
    const fn = tableOverrides?.get(column)?.get(ownerId);
    if (fn) val = fn(ownerId, time, val);
    return val;
  };
  const extraTimesForTable = table => {
    const set = new Set();
    for (const item of hooks.extraTimes) {
      if (item.table === table) {
        for (const t of item.timesFn(anchorMs)) set.add(t);
      }
    }
    return [...set].sort((a, b) => a - b);
  };

  mkdirSync(dirname(output), { recursive: true });
  const staging = mkdtempSync(join(dirname(output), '.icloud-data-'));
  const databasePath = join(staging, 'icloud.sqlite');
  let db;
  try {
    if (snapshot) {
      copyFileSync(join(snapshot.path, 'icloud.sqlite'), databasePath, constants.COPYFILE_FICLONE);
      if (hashFile(databasePath) !== snapshot.manifest.database.sha256) throw Error('Base snapshot checksum mismatch');
    }
    db = new DatabaseSync(databasePath);
    // 增量写只触及私有暂存副本。内存回滚日志避免对共享基座页再做一次磁盘拷贝。
    if (snapshot) db.exec('PRAGMA journal_mode=MEMORY; PRAGMA mmap_size=2147483648; PRAGMA cache_size=-65536');
    // 排序器改用内存临时存储以加快建索引，不改变落盘内容
    db.exec('PRAGMA temp_store=MEMORY; BEGIN');
    const counts = {};
    const indices = new Set();

    for (const [table, dataset] of tables) {
      const columns = dataset.fields.map(field =>
        `${quote(field.column)} ${field.scalar === 'String' ? 'TEXT' : field.scalar === 'Float' ? 'REAL' : 'INTEGER'}${field.nullable ? '' : ' NOT NULL'}`);
      if (!snapshot) db.exec(`CREATE TABLE ${quote(table)} (${columns.join(',')}) STRICT`);
      const insert = db.prepare(`INSERT INTO ${quote(table)} VALUES (${columns.map(() => '?').join(',')})`);
      const metric = dataset.fields.some(field => field.column === 'ts');
      counts[table] = 0;
      const sourceFields = catalog.datasets.find(entry => entry.table === table).fields;
      const metricColumns = new Set(sourceFields.filter(field => field.columnType === 'measure').map(field => field.name));
      const seriesIdxMap = kpiSeriesIndex.get(table);
      // 逐列求值计划与插入位置只在进入表循环前解析一次
      const measurePlans = metric
        ? dataset.fields.map((field, position) => ({ plan: columnPlan(table, field.column), field, position }))
          .filter(entry => metricColumns.has(entry.field.column))
        : [];
      const tsPosition = dataset.fields.findIndex(field => field.column === 'ts');
      const powerFields = table === 'ServerDeviceKPI' ? {
        peak: dataset.fields.findIndex(field => field.column === 'peakPower'),
        average: dataset.fields.findIndex(field => field.column === 'averagePower'),
        system: dataset.fields.findIndex(field => field.column === 'systemPower'),
      } : null;
      const tableOverrides = overrideIndex.get(table);
      const tableMetricGaps = hooks.metricGaps.filter(gap => gap.table === table);
      const applyHooks = Boolean(options.examProfile);

      const reusable = new Set();
      if (metric && (snapshot || buildingBase)) {
        const signatures = Object.create(null);
        const previous = snapshot?.manifest.baseSeries[table] ?? {};
        const hasCustomOverlay = customMetrics.some(hook => hook.owner !== sharedBaseline.id);
        const changedOwners = new Set(hooks.metricOverrides
          .filter(hook => hook.table === table && hook.owner !== sharedBaseline.id).map(hook => hook.ownerId));
        for (const base of rows.get(table)) {
          const resource = availabilityIdentity(base, table, seriesIdxMap.get(base));
          const signature = hash(JSON.stringify([base, seriesIdxMap.get(base), resource,
            availability.scheduledEvents(resource.id), tableMetricGaps.filter(gap => gap.ownerId === base.resId),
            gapEnds.get(base.resId)]));
          signatures[base.resId] = signature;
          if (!hasCustomOverlay && !changedOwners.has(base.resId) && previous[base.resId] === signature) {
            reusable.add(base.resId);
          }
        }
        if (buildingBase) baseSeries[table] = signatures;
        if (snapshot) {
          counts[table] = snapshot.manifest.tables[table];
          const remove = db.prepare(`DELETE FROM ${quote(table)} WHERE resId=?`);
          for (const id of Object.keys(previous)) {
            if (!reusable.has(id)) counts[table] -= Number(remove.run(id).changes);
          }
        }
      } else if (snapshot) {
        db.exec(`DELETE FROM ${quote(table)}`);
      }

      for (const [index, base] of rows.get(table).entries()) {
        if (reusable.has(base.resId)) continue;
        if (!metric) {
          insert.run(...dataset.fields.map(field => base[field.column]));
          counts[table]++;
          continue;
        }
        const seriesIdx = seriesIdxMap?.get(base) ?? index;
        const resource = availabilityIdentity(base, table, seriesIdx);
        const online = (time, span) => availability.rate(resource, time, span);
        const optics = table === 'PonDeviceOnuKPI' ? createPonOptics(seed, base.resId, base.parentId) : null;
        const phase = Math.floor(categoryRandom(seed, table, base.resId ?? index, 'sampling-phase') * 101);
        const missing = 2 + Math.floor(categoryRandom(seed, table, base.resId ?? index, 'sampling-missing') * 7);
        // 波形按（序列, 列）解析一次；行值缓冲按列位置复用，避免每行展开对象
        const cells = measurePlans.map(({ plan, field, position }) =>
          ({ plan, field, position, shape: waves(table, field.column, seriesIdx) }));
        const values = dataset.fields.map(field => base[field.column]);
        const resId = base.resId;
        const resourceGaps = tableMetricGaps.filter(gap => gap.ownerId === resId);
        const ctx = {
          index: seriesIdx, sample: 0, samples, interval, startMs, time: 0,
          hour: 0, weekday: true, incident: 0, progress: 0, seed, table, resId, online,
        };

        for (let sample = 0; sample < samples; sample++) {
          if (table === 'StorageDeviceKPI' && startMs + sample * interval >= (gapEnds.get(resId) ?? anchorMs)) continue;
          if (intervalMinutes < 360 && sample > 0 && sample < samples - 1 && (sample * 37 + phase) % 101 < missing) continue;
          const jitter = sample === 0 || sample === samples - 1 ? 0
            : Math.floor(((sample * 7919 + phase * 104729) % 1009) / 1009 * Math.min(180000, interval * 0.04));
          const sampleTime = startMs + sample * interval + jitter;
          if (resourceGaps.some(gap => sampleTime >= gap.startMs && sampleTime < gap.endMs)) continue;
          values[tsPosition] = fastIso(sampleTime);
          ctx.sample = sample;
          ctx.time = sampleTime;
          sampleEnvelope(ctx);
          const opticalValues = optics?.(sampleTime);
          for (const { plan, field, position, shape } of cells) {
            let number = opticalValues?.[field.column] ?? cellValue(plan, shape, ctx);
            if (applyHooks) number = applyMetricHooks(tableOverrides, table, field.column, resId, sampleTime, number);
            if (number === null && field.nullable) {
              values[position] = null;
              continue;
            }
            if (field.scalar === 'Int') number = Math.round(number);
            if (field.scalar === 'Float') number = Number(number.toFixed(3));
            if (field.scalar === 'Int' || field.scalar === 'Float') values[position] = number;
          }
          if (powerFields) {
            values[powerFields.peak] = Math.max(values[powerFields.peak], Number((Math.max(values[powerFields.average] * 1.12, values[powerFields.system] * 1.05)).toFixed(3)));
          }
          insert.run(...values);
          counts[table]++;
        }
      }

      const identity = grain(dataset);
      if (identity.length) {
        if (!snapshot) db.exec(`CREATE UNIQUE INDEX ${quote(`grain_${table}`)} ON ${quote(table)} (${identity.map(quote)})`);
        indices.add(`${table}:${identity.join(',')}`);
      }

      if (options.examProfile && metric) {
        const extraTimes = extraTimesForTable(table);
        if (extraTimes.length) {
          const existingTimes = new Set(snapshot?.manifest.baseExtraTimes[table]);
          const newTimes = extraTimes.filter(time => !existingTimes.has(time));
          const extraInsert = db.prepare(`INSERT OR IGNORE INTO ${quote(table)} VALUES (${columns.map(() => '?').join(',')})`);
          for (const [ownerIndex, base] of rows.get(table).entries()) {
            const seriesIdx = seriesIdxMap?.get(base) ?? ownerIndex;
            const resource = availabilityIdentity(base, table, seriesIdx);
            const online = (time, span) => availability.rate(resource, time, span);
            const optics = table === 'PonDeviceOnuKPI' ? createPonOptics(seed, base.resId, base.parentId) : null;
            for (const time of reusable.has(base.resId) ? newTimes : extraTimes) {
              if (time < startMs || time >= anchorMs) continue;
              if (tableMetricGaps.some(gap => gap.ownerId === base.resId && time >= gap.startMs && time < gap.endMs)) continue;
              const row = { ...base, ts: iso(time) };
              const opticalValues = optics?.(time);
              for (const field of dataset.fields) {
                if (!metricColumns.has(field.column)) continue;
                const rng = () => keyedRandom(seed, table, base.resId, time, field.column);
                let n = opticalValues?.[field.column] ?? metricValue(
                  table, field.column, seriesIdx, Math.floor((time - startMs) / interval), interval, rng, samples, startMs, waves, online, time,
                );
                n = applyMetricHooks(tableOverrides, table, field.column, row.resId, time, n);
                if (n === null && field.nullable) {
                  row[field.column] = null;
                  continue;
                }
                if (field.scalar === 'Int') row[field.column] = Math.round(n);
                if (field.scalar === 'Float') row[field.column] = Number(n.toFixed(3));
              }
              if (table === 'ServerDeviceKPI') {
                row.peakPower = Math.max(row.peakPower, Number((Math.max(row.averagePower * 1.12, row.systemPower * 1.05)).toFixed(3)));
              }
              counts[table] += Number(extraInsert.run(...dataset.fields.map(f => row[f.column])).changes);
            }
          }
        }
      }
    }

    function index(table, columns) {
      const key = `${table}:${columns.join(',')}`;
      if (indices.has(key)) return;
      indices.add(key);
      if (!snapshot) db.exec(`CREATE INDEX ${quote(`join_${indices.size}`)} ON ${quote(table)} (${columns.map(quote)})`);
    }
    for (const relation of model.relations) {
      for (const pair of leaves(relation.key)) {
        index(relation.from_table, [pair.from_column]);
        index(relation.to_table, [pair.to_column]);
      }
    }
    for (const [table, dataset] of tables) {
      if (dataset.fields.some(field => field.column === 'ts')) {
        index(table, ['ts']);
        for (const owner of ['resId', 'parentId']) {
          if (dataset.fields.some(field => field.column === owner)) index(table, [owner, 'ts']);
        }
      }
    }

    db.exec('COMMIT');
    if (snapshot) db.exec('PRAGMA analysis_limit=1000');
    db.exec('ANALYZE');

    const checks = validate(db, model, counts, {
      anchor,
      start: iso(startMs),
      examProfile: Boolean(options.examProfile),
      anomalies: ledger?.getAnomalies() ?? [],
      integrity: options.integrity ?? 'full',
    });
    if (hasValidationFailures(checks)) {
      throw new Error(`Validation failed: ${JSON.stringify(checks)}`);
    }

    const examCoverage = options.examProfile && !buildingBase
      ? checkExamCoverage(db, options.examQuestions ?? defaultQuestions, { anchor, timeZone, volumes: options.volumes })
      : null;

    const alarmDays = db.prepare("SELECT date(OCCURUTC / 1000,'unixepoch') day, count(*) alarms, sum(SEVERITY='1') critical, sum(CLEARED=0) uncleared FROM T_CURRENT_ALARM GROUP BY day ORDER BY day").all();
    db.close();
    db = undefined;

    const manifest = {
      ...(buildingBase ? { baseSeries, baseExtraTimes: Object.fromEntries([...tables.keys()].map(table => [table, extraTimesForTable(table)])) } : {}),
      ...(snapshot ? { baseSnapshot: { key: snapshot.key, hit: snapshot.hit, sha256: snapshot.manifest.database.sha256 } } : {}),
      format: 'icloud-synthetic-data/v1',
      revision: model.revision,
      options: {
        seed,
        resources,
        tenants: schemaCtx.tenants.count,
        days,
        intervalMinutes,
        anchor: inputAnchor,
        timeZone,
        storageGapHours,
        alarmsPerResourcePerDay,
        ...(!buildingBase && options.volumes?.length ? { volumes: options.volumes } : {}),
      },
      generation: {
        revision: 19,
        examProfile: options.examProfile ? 'ic-exam/v2' : null,
        examVolumes: options.examProfile ? resolved.volumes.map(v => v.id) : [],
        namedSiteProfile: 'named-business-sites/v1',
        namedSites,
        resourceRoleProfile: 'ap-olt-storage-ownership/v1',
        ponOpticsProfile: 'hierarchical-path-loss/v1',
        alarmProfile: 'asset-derived-conditional-events/v3',
        capacityUtilizationProfile: 'conserved-capacity-mb/v2',
        samplingProfile: 'seeded-missing-jitter/v1',
        topologyProfile: 'multi-port-multi-onu/v1',
        availabilityProfile: 'seeded-device-events/v2',
        devicePresentationProfile: 'canonical-device-class/v1',
        waveformProfile: 'business-envelope-seeded-jitter/v2',
        waveformSha256: hash(readFileSync(new URL('./kpi-waveforms.mjs', import.meta.url))),
        categoryProfile: 'seeded-weighted-categories/v1',
        tenantDistribution: { tenants: schemaCtx.tenants.count, tiers: schemaCtx.tenants.tiers },
        alarmSeverityWeights: { critical: 1, major: 1.8, minor: 3.2, warning: 4 },
        profile: 'daily-business-demo',
        seriesGaps,
        anomalies: ledger?.getAnomalies() ?? [],
        scenarioMetricGaps: hooks.metricGaps.map(({ owner, ownerId, table, startMs, endMs }) => ({ owner, ownerId, table, start: iso(startMs), endExclusive: iso(endMs) })),
        alarmDays,
        metricBusinessUtcOffsetHours: 8,
      },
      window: { start: iso(startMs), endExclusive: anchor, samplesPerSeries: samples },
      catalogSha256: hash(catalogBytes),
      modelSha256: hash(JSON.stringify(model)),
      database: { file: 'icloud.sqlite', sha256: hashFile(databasePath) },
      tables: counts,
      columns: [...tables.values()].reduce((sum, dataset) => sum + dataset.fields.length, 0),
      indices: indices.size,
      checks,
      ...(examCoverage ? { examCoverage } : {}),
      assumptions: [
        'All values are synthetic; generic source fields are deterministic placeholders.',
        'Source-only KPI identity is resId + tenantId (when present) + ts; this is a generation assumption.',
        'Polymorphic references select one resource family per row; unmatched alternative relations are reported.',
        'EpochMillis fields use millisecond values; unresolved source semantics remain subject to model TODOs.',
        'Absent alarm acknowledgement/clear times use zero; Local integer times use the same synthetic clock as UTC.',
        'Relationship cardinality exceptions are reported and are not represented as SQLite foreign keys.',
      ],
    };
    writeFileSync(join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(staging, 'model.json'), `${JSON.stringify(model, null, 2)}\n`);
    renameSync(staging, output);
    return manifest;
  } finally {
    db?.close();
    if (existsSync(staging)) rmSync(staging, { recursive: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      output: { type: 'string', default: 'bin/icloud-data' },
      seed: { type: 'string', default: '20260926' },
      resources: { type: 'string', default: '12' },
      days: { type: 'string' },
      tenants: { type: 'string' },
      'interval-minutes': { type: 'string', default: '60' },
      'storage-gap-hours': { type: 'string', default: '0' },
      'alarms-per-resource-per-day': { type: 'string', default: '2' },
      'base-snapshot': { type: 'string' },
      contract: { type: 'string' },
      catalog: { type: 'string' },
      'exam-profile': { type: 'boolean', default: false },
      'exam-questions': { type: 'string' },
      volumes: { type: 'string' },
      'anchor-utc': { type: 'string' },
      'time-zone': { type: 'string', default: 'UTC' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('Usage: node data/ic/generate.mjs --contract FILE --catalog FILE [--output DIR] [--seed N] [--resources N>=6]\n  [--tenants N] [--days N] [--interval-minutes N] [--storage-gap-hours N] [--alarms-per-resource-per-day N]\n  [--anchor-utc YYYY-MM-DDTHH:MM:SSZ] [--time-zone IANA]\n  [--base-snapshot CACHE_DIR] [--exam-profile --exam-questions DIR --volumes C6,C7] (>=120 resources, 31 days)\nRequires Node.js 22.13+; reads the static JSON generation contract. Creates icloud.sqlite, manifest.json and model.json.\nExisting output directories are preserved. Default: 12 resources/table, 32 days, hourly samples, alarms every day.');
  } else {
    const volumesList = values.volumes
      ? values.volumes.split(',').map(s => s.trim()).filter(Boolean)
      : undefined;
    const manifest = generate({
      output: resolve(values.output),
      seed: Number(values.seed),
      resources: Number(values.resources),
      ...(values.tenants === undefined ? {} : { tenants: Number(values.tenants) }),
      days: Number(values.days ?? (values['exam-profile'] ? 31 : 32)),
      intervalMinutes: Number(values['interval-minutes']),
      storageGapHours: Number(values['storage-gap-hours']),
      alarmsPerResourcePerDay: Number(values['alarms-per-resource-per-day']),
      baseSnapshot: values['base-snapshot'],
      contract: values.contract,
      catalog: values.catalog,
      examProfile: values['exam-profile'],
      examQuestions: values['exam-questions'],
      volumes: volumesList,
      anchor: values['anchor-utc'] ?? iso(Math.floor(Date.now() / 60000) * 60000),
      timeZone: values['time-zone'],
    });
    console.log(JSON.stringify({
      output: resolve(values.output),
      tables: Object.keys(manifest.tables).length,
      rows: Object.values(manifest.tables).reduce((sum, count) => sum + count, 0),
      relationsCovered: manifest.checks.relations.filter(relation => relation.pairs > 0).length,
      cardinalityExceptions: manifest.checks.relations.filter(relation => relation.upperBoundExceeded).length,
    }));
  }
}
