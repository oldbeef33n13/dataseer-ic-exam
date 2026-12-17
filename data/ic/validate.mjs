import { isIP } from 'node:net';
import { alarmDeviceMatch } from './engine/sql-helpers.mjs';
import { NET, SRV, STO, PON, FC, COL, primaryDomains, siteDomains, alarmMednColumns } from './engine/device-domains.mjs';
import { alarmFields, alarmProfile, systemAlarmProfile } from './icloud-alarm-profiles.mjs';
import { ipv4Fields, ipv6Fields, iso, quote, storageFcCommonColumns, wire } from './engine/schema.mjs';

function scopeSQL(dataset, alias, bindings, model) {
  return dataset.scope.map(predicate => {
    if (predicate.op !== 'Eq') throw new Error(`Unsupported scope: ${dataset.id}`);
    const dimension = model.dimensions.find(entry => entry.dataset === dataset.id && entry.id === predicate.field)
      ?? model.dimensions.find(entry => entry.dataset === dataset.id && !entry.computed &&
        entry.column === dataset.fields.find(field => field.name === predicate.field)?.column);
    const column = dimension?.column ?? dataset.fields.find(field => field.name === predicate.field)?.column;
    if (!column) throw new Error(`Unknown scope field ${dataset.id}.${predicate.field}`);
    const input = wire(predicate.input);
    const canonical = dimension?.values.find(value => value.id === input);
    const values = canonical ? canonical.wires.map(wire) : [input];
    bindings.push(...values);
    return `${alias}.${quote(column)} IN (${values.map(() => '?')})`;
  });
}

function relationSQL(key) {
  if (key.Eq) return `f.${quote(key.Eq.from_column)} = t.${quote(key.Eq.to_column)}`;
  const [operator, parts] = Object.entries(key)[0];
  return `(${parts.map(relationSQL).join(operator === 'And' ? ' AND ' : ' OR ')})`;
}

const deviceFamiliesSQL = siteDomains
  .map(table => `SELECT id, name, ipAddress FROM ${quote(table)}`)
  .join(' UNION ALL ');

const childOwnershipSpecs = [
  ['EnterpriseNetworkLTP', 'refParentNE', NET, 'id'],
  ['EnterpriseOpticalModule', 'neResId', NET, 'id'],
  ['EnterpriseSlot', 'refParentNE', NET, 'id'],
  ['EnterpriseFrame', 'refParentNE', NET, 'id'],
  ['SYS_StorageDisk', 'parentResId', STO, 'id'],
  ['SYS_Fan', 'parentResId', STO, 'id'],
  ['SYS_Controller', 'parentResId', STO, 'id'],
  ['SYS_PowerSupply', 'parentResId', STO, 'id'],
  ['SYS_BackupPower', 'parentResId', STO, 'id'],
  ['SYS_StoragePort', 'parentResId', STO, 'id'],
  ['PhysicalServerPSU', 'parentResId', SRV, 'oriResId'],
  ['PhysicalServerDisk', 'parentResId', SRV, 'oriResId'],
  ['PhysicalServerMemory', 'parentResId', SRV, 'oriResId'],
  ['PhysicalServerProcessor', 'parentResId', SRV, 'oriResId'],
  ['PhysicalServerFan', 'parentResId', SRV, 'oriResId'],
  ['PhysicalServerPort', 'parentResId', SRV, 'oriResId'],
  ['PhysicalServerOpticalModule', 'neResId', SRV, 'oriResId'],
];

const tenantSiteResourceTables = [
  [NET, 'id', 'tenantId', 'projectId'],
  [SRV, 'id', 'tenantId', 'projectId'],
  [PON, 'id', 'tenantId', 'projectId'],
  [STO, 'id', 'tenantId', 'projectId'],
  [FC, 'id', 'tenantId', 'projectId'],
  ['EntTerminalElement', 'resId', 'tenantId', 'siteId'],
];

export function hasValidationFailures(checks) {
  return checks.integrity !== 'ok'
    || checks.emptyTables.length > 0
    || checks.emptyCarriers.length > 0
    || checks.invalidTimes.length > 0
    || checks.invalidEnums.length > 0
    || checks.invalidAddresses.length > 0
    || (checks.duplicateDeviceIdentifiers?.length ?? 0) > 0
    || checks.missingCpuSeries.length > 0
    || checks.alarmsWithoutCpuSamples.length > 0
    || checks.invalidMetricScenarios.length > 0
    || checks.invalidAlarmTimes.length > 0
    || checks.invalidAlarmProfiles.length > 0
    || checks.missingAlarmDays.length > 0
    || checks.invalidResourceRoles.length > 0
    || checks.invalidLinkRedundancy.length > 0
    || checks.invalidChildOwnership.length > 0
    || checks.invalidAlarmClearTimes.length > 0
    || checks.invalidNonEthernetPorts.length > 0
    || (checks.invalidStorageFcSubset?.length ?? 0) > 0;
}

export function validate(db, model, counts, { anchor, start, examProfile = false, anomalies = [], integrity = 'full' } = {}) {
  // 完整性检查档位：'full' 走 PRAGMA integrity_check，'quick' 走 PRAGMA quick_check
  // （矩阵测试夹具用 quick 省时间），其余取值直接抛错。
  const pragma = integrity === 'full' ? 'integrity_check' : integrity === 'quick' ? 'quick_check' : null;
  if (!pragma) throw new Error(`Unsupported integrity mode: ${integrity}`);
  const checks = {
    integrity: db.prepare(`PRAGMA ${pragma}`).get()[pragma],
    emptyTables: [],
    emptyCarriers: [],
    invalidTimes: [],
    invalidEnums: [],
    invalidAddresses: [],
    duplicateDeviceIdentifiers: [],
    relations: [],
    missingCpuSeries: [],
    alarmsWithoutCpuSamples: [],
    unsupportedAlarmCpuResources: [],
    invalidMetricScenarios: [],
    invalidAlarmTimes: [],
    invalidAlarmProfiles: [],
    missingAlarmDays: [],
    invalidResourceRoles: [],
    invalidLinkRedundancy: [],
    invalidChildOwnership: [],
    invalidAlarmClearTimes: [],
    invalidNonEthernetPorts: [],
    invalidStorageFcSubset: [],
  };

  for (const [table, parentTable, key, predicate] of [
    ...['NetworkAPKPI', 'NetworkApRadioKPI', 'NetworkApRadioSsidKPI'].map(table =>
      [table, NET, table === 'NetworkAPKPI' ? 'resId' : 'parentId', "p.classification IN ('ne.category.fatap','AP')"]),
    ['PonDevicePonPortKPI', PON, 'parentId', "p.classification='ne.category.olt'"],
  ]) {
    const invalid = db.prepare(`SELECT count(*) n FROM ${quote(table)} k LEFT JOIN ${quote(parentTable)} p ON k.${quote(key)}=p.id
      WHERE p.id IS NULL OR NOT (${predicate}) OR k.tenantId IS NOT p.tenantId OR k.projectId IS NOT p.projectId`).get().n;
    if (invalid) checks.invalidResourceRoles.push({ table, invalid });
  }

  const addressColumns = new Set();
  for (const dataset of model.datasets) {
    for (const { column } of dataset.fields) {
      const family = ipv4Fields.has(column) ? 4 : ipv6Fields.has(column) ? 6 : 0;
      const key = JSON.stringify([dataset.table, column]);
      if (!family || addressColumns.has(key)) continue;
      addressColumns.add(key);
      const values = db.prepare(`SELECT DISTINCT ${quote(column)} AS value FROM ${quote(dataset.table)}
        WHERE ${quote(column)} IS NOT NULL AND ${quote(column)} <> ''`).all();
      for (const { value } of values) {
        if (isIP(value) !== family) checks.invalidAddresses.push({ table: dataset.table, column, value });
      }
    }
  }

  const metypeDataset = model.datasets.find(d => d.table === 'T_CURRENT_ALARM');
  const metypeDim = metypeDataset ? model.dimensions.find(d => d.dataset === metypeDataset.id && d.column === 'METYPE' && d.values.length) : null;
  const metypeValues = metypeDim ? metypeDim.values.map(v => wire(v.wires[0])) : [];

  const commonCols = storageFcCommonColumns(model);
  const stoFcRows = db.prepare(`SELECT * FROM ${quote(STO)} WHERE deviceType='fcswitch' OR subClassName=?`).all(FC);
  const fcRows = db.prepare(`SELECT * FROM ${quote(FC)}`).all();
  const stoFcById = new Map();
  for (const row of stoFcRows) {
    if (row.deviceType !== 'fcswitch' || row.subClassName !== FC) {
      checks.invalidStorageFcSubset.push({ id: row.id, reason: 'inconsistent-fc-marker' });
    }
    if (stoFcById.has(row.id)) {
      checks.invalidStorageFcSubset.push({ id: row.id, reason: 'duplicate-sto-fc-id' });
    } else {
      stoFcById.set(row.id, row);
    }
  }
  const fcById = new Map();
  for (const row of fcRows) {
    if (fcById.has(row.id)) {
      checks.invalidStorageFcSubset.push({ id: row.id, reason: 'duplicate-fc-id' });
    } else {
      fcById.set(row.id, row);
    }
    if (!stoFcById.has(row.id)) {
      checks.invalidStorageFcSubset.push({ id: row.id, reason: 'orphan-fc-row' });
    }
  }
  const fcCapacityCols = ['totalCapacity', 'totalStoragePoolCapacity', 'usedCapacity', 'unUsedCapacity', 'usedCapacityRate'];
  for (const stoRow of stoFcRows) {
    const fcRow = fcById.get(stoRow.id);
    if (!fcRow) {
      checks.invalidStorageFcSubset.push({ id: stoRow.id, reason: 'missing-fc-row' });
      continue;
    }
    for (const col of commonCols) {
      if (stoRow[col] !== fcRow[col]) {
        checks.invalidStorageFcSubset.push({
          id: stoRow.id,
          reason: 'common-column-mismatch',
          column: col,
          stoValue: stoRow[col],
          fcValue: fcRow[col],
        });
      }
    }
    for (const col of fcCapacityCols) {
      if (stoRow[col] !== null || fcRow[col] !== null) {
        checks.invalidStorageFcSubset.push({
          id: stoRow.id,
          reason: 'non-null-fc-capacity',
          column: col,
          stoValue: stoRow[col],
          fcValue: fcRow[col],
        });
      }
    }
  }

  const ports = db.prepare('SELECT * FROM EnterpriseNetworkLTP').all();
  // FC 扩展记录已逐项核对，只用五张主设备表建立全局索引。
  const assets = new Map();
  for (const family of primaryDomains) {
    for (const owner of db.prepare(`SELECT * FROM ${quote(family)}`).iterate()) {
      const profile = alarmProfile(family, owner, ports, { metypeValues });
      const device = { table: family, id: owner.id, sn: owner.sn };
      for (const identifier of new Set([owner.id, owner.sn])) {
        if (identifier == null || identifier === '') continue;
        if (!assets.has(identifier)) assets.set(identifier, []);
        assets.get(identifier).push({ device, profile });
      }
    }
  }
  for (const [value, matches] of assets) {
    if (matches.length > 1) {
      checks.duplicateDeviceIdentifiers.push({ value, devices: matches.map(({ device }) => device) });
    }
  }
  const systemCategories = model.dimensions.find(d => d.column === 'MECATEGORY' && d.computed)
    ?.values.find(v => v.id === 'System')?.wires.map(wire) ?? [];
  for (const alarm of db.prepare('SELECT * FROM T_CURRENT_ALARM').all()) {
    const matches = assets.get(alarm.MEDN);
    const match = matches?.length === 1 ? matches[0] : undefined;
    let expected;
    if (systemCategories.includes(alarm.MECATEGORY) && alarm.MEDN == null) {
      expected = systemAlarmProfile(alarm.MECATEGORY);
    } else if (match && alarmMednColumns[match.device.table].some(column => match.device[column] === alarm.MEDN)) {
      expected = match.profile;
    }
    if (alarm.EVENTTYPE !== alarmFields(alarm.ALARMNAME).EVENTTYPE || !expected
      || Object.entries(expected).some(([key, value]) => key !== 'ports' && key !== 'MEDN' && value !== undefined && alarm[key] !== value)
      || (alarm.MOI && !expected.ports.some(port => alarm.MOI === `Port ID=${port.portIndex}`))
      || (['链路质量下降', '端口错误率升高'].includes(alarm.ALARMNAME) && !alarm.MOI)) {
      checks.invalidAlarmProfiles.push(alarm.CSN);
    }
  }

  if (start && anchor) {
    const present = new Set(db.prepare("SELECT DISTINCT date(OCCURUTC / 1000,'unixepoch') day FROM T_CURRENT_ALARM").all().map(row => row.day));
    for (let day = Math.floor(Date.parse(start) / 86400000) * 86400000; day < Date.parse(anchor); day += 86400000) {
      if (!present.has(iso(day).slice(0, 10))) checks.missingAlarmDays.push(iso(day).slice(0, 10));
    }
  }

  for (const [table, predicate] of [
    [STO, "deviceType='storage' AND (totalCapacity IS NULL OR totalCapacity <= 0 OR usedCapacity IS NULL OR usedCapacity < 0 OR unUsedCapacity IS NULL OR unUsedCapacity < 0 OR usedCapacityRate IS NULL OR usedCapacityRate < 0 OR usedCapacityRate > 1 OR abs(totalCapacity-usedCapacity-unUsedCapacity)>0.001 OR abs(usedCapacityRate-usedCapacity/totalCapacity)>0.000001)"],
    ['ServerDeviceKPI', 'peakPower < averagePower OR systemPower < 0 OR averagePower < 0'],
    ['StorageHardDriveKPI', 'utility < 0 OR utility > 100 OR avgreadiosize < 0 OR avgwriteiosize < 0'],
    ['StorageDeviceKPI', 'cpuusage < 0 OR cpuusage > 100 OR memoryusage < 0 OR memoryusage > 100'],
    ['NetworkDeviceKPI', 'cpuUsage < 0 OR cpuUsage > 100 OR memUsage < 0 OR memUsage > 100'],
    ['PonDeviceKPI', 'neContrlableRate < 0 OR neContrlableRate > 100'],
  ]) {
    const invalid = db.prepare(`SELECT count(*) n FROM ${quote(table)} WHERE ${predicate}`).get().n;
    if (invalid) checks.invalidMetricScenarios.push({ table, invalid });
  }

  const invalidAlarms = db.prepare(`SELECT CSN FROM T_CURRENT_ALARM WHERE ARRIVEUTC < OCCURUTC
    OR (ACKED=1 AND ACKUTC < OCCURUTC) OR (CLEARED=1 AND CLEARUTC < OCCURUTC)
    OR (ACKED=0 AND ACKUTC != 0) OR (CLEARED=0 AND CLEARUTC != 0)
    ${anchor ? 'OR max(OCCURUTC, ARRIVEUTC, LATESTOCCURUTC, ACKUTC, CLEARUTC) >= ?' : ''}
    ${start ? 'OR OCCURUTC < ?' : ''}`)
    .all(...(anchor ? [Date.parse(anchor)] : []), ...(start ? [Date.parse(start)] : []));
  checks.invalidAlarmTimes.push(...invalidAlarms.map(row => row.CSN));

  // 告警清除时间一致性：CLEARED=1 时 CLEARTIME=CLEARUTC（且表含 ENDUTC 列时 ENDUTC=CLEARUTC）。
  const alarmCols = new Set(db.prepare('PRAGMA table_info("T_CURRENT_ALARM")').all().map(c => c.name));
  const endUtcPredicate = alarmCols.has('ENDUTC')
    ? 'OR (CLEARED=1 AND ENDUTC != CLEARUTC) OR (CLEARED=0 AND ENDUTC != 0)'
    : '';
  const clearMismatch = db.prepare(`SELECT CSN FROM T_CURRENT_ALARM
    WHERE (CLEARED=1 AND CLEARTIME != CLEARUTC) OR (CLEARED=0 AND CLEARTIME != 0) ${endUtcPredicate}`).all();
  checks.invalidAlarmClearTimes.push(...clearMismatch.map(row => row.CSN));

  // 链路冗余字段一致性：aNeName/zNeName/aNeIp/zNeIp 须与两端设备当前值一致。
  const linkMismatch = db.prepare(`SELECT l.id FROM EnterprisePhysicalLink l
    LEFT JOIN (${deviceFamiliesSQL}) a ON l.aNeResId = a.id
    LEFT JOIN (${deviceFamiliesSQL}) z ON l.zNeResId = z.id
    WHERE a.id IS NULL OR z.id IS NULL
      OR l.aNeName IS NOT a.name OR l.zNeName IS NOT z.name
      OR l.aNeIp IS NOT a.ipAddress OR l.zNeIp IS NOT z.ipAddress`).all();
  checks.invalidLinkRedundancy.push(...linkMismatch.map(row => row.id));

  // 父子租户/站点一致性与设备-站点租户一致性（精准放行 allowAnomaly 白名单行）。
  const allowedMismatches = new Set(
    anomalies.filter(item => item.code === 'tenant-site-mismatch').map(item => `${item.table}:${item.rowKey}`),
  );
  const tableColumns = new Map();
  const colsOf = table => {
    if (!tableColumns.has(table)) {
      tableColumns.set(table, new Set(db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(c => c.name)));
    }
    return tableColumns.get(table);
  };
  for (const [childTable, fkCol, parentTable, parentKeyCol] of childOwnershipSpecs) {
    const childCols = colsOf(childTable);
    const parentCols = colsOf(parentTable);
    const checksList = [];
    if (childCols.has('tenantId') && parentCols.has('tenantId')) checksList.push('c.tenantId IS NOT p.tenantId');
    if (childCols.has('projectId') && parentCols.has('projectId')) checksList.push('c.projectId IS NOT p.projectId');
    if (!checksList.length) continue;
    const pkCol = model.datasets.find(d => d.table === childTable)?.fields.find(f => f.is_key)?.column ?? 'id';
    const mismatchRows = db.prepare(`SELECT c.${quote(pkCol)} AS cid FROM ${quote(childTable)} c
      JOIN ${quote(parentTable)} p ON c.${quote(fkCol)} = p.${quote(parentKeyCol)}
      WHERE ${checksList.join(' OR ')}`).all();
    for (const row of mismatchRows) {
      checks.invalidChildOwnership.push({ table: childTable, id: row.cid, reason: 'child-parent-mismatch' });
    }
  }
  for (const [resTable, pkCol, tenantCol, siteCol] of tenantSiteResourceTables) {
    const mismatchRows = db.prepare(`SELECT d.${quote(pkCol)} AS rid FROM ${quote(resTable)} d
      JOIN V_SITE s ON d.${quote(siteCol)} = s.SITE_ID
      WHERE d.${quote(tenantCol)} IS NOT s.TENANT_ID`).all();
    for (const row of mismatchRows) {
      if (allowedMismatches.has(`${resTable}:${row.rid}`)) continue;
      checks.invalidChildOwnership.push({ table: resTable, id: row.rid, reason: 'tenant-site-mismatch' });
    }
  }

  // 非以太网口设备（UPS / Printer）端口语义一致性（考卷模式强制检查）。
  if (examProfile) {
    const badPorts = db.prepare(`SELECT d.id, count(p.id) AS ports FROM ${quote(NET)} d
      JOIN EnterpriseNetworkLTP p ON p.refParentNE = d.id
      WHERE d.classification IN ('ne.category.ups','ne.category.printer','UPS','Printer')
        OR d.typeId IN ('Ups','Printer')
      GROUP BY d.id`).all();
    checks.invalidNonEthernetPorts.push(...badPorts);
  }

  const cpuSources = {
    [NET]: 'NetworkDeviceKPI',
    [SRV]: 'ServerDeviceKPI',
    [STO]: 'StorageDeviceKPI',
    [FC]: 'StorageDeviceKPI',
    [PON]: 'PonDeviceKPI',
  };
  for (const [resource, metric] of Object.entries(cpuSources)) {
    const missing = db.prepare(`SELECT r.id FROM ${quote(resource)} r WHERE NOT EXISTS (SELECT 1 FROM ${quote(metric)} k WHERE k.resId=r.id)`).all();
    checks.missingCpuSeries.push(...missing.map(row => ({ resource, id: row.id, metric })));
    if (resource === FC) continue;
    const missingAlarms = db.prepare(`SELECT a.CSN, a.MEDN FROM T_CURRENT_ALARM a JOIN ${quote(resource)} r ON ${alarmDeviceMatch(resource, 'r')}
      WHERE NOT EXISTS (SELECT 1 FROM ${quote(metric)} k WHERE k.resId=r.id AND k.ts >= strftime('%Y-%m-%dT00:00:00.000Z', a.OCCURUTC / 1000, 'unixepoch')
        AND k.ts < strftime('%Y-%m-%dT00:00:00.000Z', a.OCCURUTC / 1000, 'unixepoch', '+1 day'))`).all();
    checks.alarmsWithoutCpuSamples.push(...missingAlarms.filter(row => assets.get(row.MEDN)?.length === 1)
      .map(row => ({ resource, ...row, metric })));
  }

  checks.unsupportedAlarmCpuResources = db.prepare(`SELECT a.CSN, a.MEDN FROM T_CURRENT_ALARM a JOIN ${quote(COL)} r ON ${alarmDeviceMatch(COL, 'r')}`).all()
    .filter(row => assets.get(row.MEDN)?.length === 1)
    .map(row => ({ resource: COL, ...row, reason: 'No declared CPU sample source' }));

  for (const [table, expected] of Object.entries(counts)) {
    const actual = db.prepare(`SELECT count(*) AS n FROM ${quote(table)}`).get().n;
    if (actual !== expected) throw new Error(`Row count mismatch: ${table}`);
    if (!actual) checks.emptyTables.push(table);
  }

  const byId = new Map(model.datasets.map(dataset => [dataset.id, dataset]));
  for (const dataset of model.datasets) {
    const bindings = [];
    const scope = scopeSQL(dataset, 'f', bindings, model);
    const where = scope.length ? ` WHERE ${scope.join(' AND ')}` : '';
    if (!db.prepare(`SELECT count(*) AS n FROM ${quote(dataset.table)} f${where}`).get(...bindings).n) checks.emptyCarriers.push(dataset.id);
    for (const field of dataset.fields.filter(field => field.time)) {
      const column = quote(field.column);
      const test = field.time.encoding === 'EpochMillis' ? `typeof(${column}) != 'integer'`
        : field.time.encoding === 'DateText' ? `length(${column}) != 10 OR date(${column}) IS NULL`
          : `length(${column}) != 24 OR substr(${column},11,1) != 'T' OR substr(${column},20,1) != '.' OR substr(${column},21,3) GLOB '*[^0-9]*' OR substr(${column},24,1) != 'Z' OR datetime(${column}) IS NULL`;
      const invalid = db.prepare(`SELECT count(*) AS n FROM ${quote(dataset.table)} WHERE ${column} IS NOT NULL AND (${test})`).get().n;
      if (invalid) checks.invalidTimes.push({ table: dataset.table, column: field.column, invalid });
    }
  }

  const checkedEnums = new Set();
  for (const dimension of model.dimensions) {
    const dataset = byId.get(dimension.dataset);
    const key = `${dataset.table}.${dimension.column}`;
    if (!dimension.values.length || dataset.scope.length || checkedEnums.has(key)) continue;
    checkedEnums.add(key);
    const values = dimension.values.flatMap(value => value.wires.map(wire));
    const column = quote(dimension.column);
    const invalid = db.prepare(`SELECT count(*) AS n FROM ${quote(dataset.table)} WHERE ${column} IS NOT NULL AND ${column} NOT IN (${values.map(() => '?')})`).get(...values).n;
    if (invalid) checks.invalidEnums.push({ table: dataset.table, column: dimension.column, invalid });
  }

  for (const relation of model.relations) {
    const bindings = [];
    const fromScope = scopeSQL(byId.get(relation.from_dataset), 'f', bindings, model);
    const toScope = scopeSQL(byId.get(relation.to_dataset), 't', bindings, model);
    const condition = [relationSQL(relation.key), ...fromScope, ...toScope].join(' AND ');
    const pairs = `SELECT f.rowid AS fid, t.rowid AS tid FROM ${quote(relation.from_table)} f JOIN ${quote(relation.to_table)} t ON ${condition}`;
    const summary = db.prepare(`SELECT count(*) AS pairs, count(DISTINCT fid) AS fromMatched, count(DISTINCT tid) AS toMatched FROM (${pairs})`).get(...bindings);
    const maxima = `SELECT (SELECT coalesce(max(n),0) FROM (SELECT count(*) n FROM matches GROUP BY fid)) AS maxToPerFrom,
      (SELECT coalesce(max(n),0) FROM (SELECT count(*) n FROM matches GROUP BY tid)) AS maxFromPerTo
      FROM (SELECT 1)`;
    // CTE avoids materializing large KPI joins in JavaScript.
    const bounds = db.prepare(`WITH matches AS (${pairs}) ${maxima}`).get(...bindings);
    checks.relations.push({
      id: relation.id,
      ...summary,
      ...bounds,
      upperBoundExceeded: (['One', 'Optional'].includes(relation.cardinality.to) && bounds.maxToPerFrom > 1)
        || (['One', 'Optional'].includes(relation.cardinality.from) && bounds.maxFromPerTo > 1),
    });
  }

  return checks;
}
