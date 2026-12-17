import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { NET, SRV, STO, PON, FC, COL } from './device-domains.mjs';
import { categoryValue, enumCategoryValue, networkDeviceClass, tenantLayout } from '../icloud-category-profiles.mjs';
import { alarmFamilies } from '../icloud-alarm-profiles.mjs';
import { normalizeUtcMillis } from '../utc-milliseconds.mjs';
import { createZonedCalendar } from './time-zone.mjs';

export const ipv4Fields = new Set(['ip', 'IP', 'ipAddress', 'IP_ADDRESS', 'mgmtIp', 'ipv4Gateway', 'aNeIp', 'zNeIp', 'aPortIp', 'zPortIp']);
export const ipv6Fields = new Set(['ipv6', 'mgmtIpv6', 'ipv6Gateway']);

export const resourceNames = {
  V_TENANT: '企业租户',
  V_SITE: '园区站点',
  [NET]: '园区交换机',
  [SRV]: '业务服务器',
  [STO]: '存储阵列',
  [FC]: '存储交换机',
  [PON]: '光接入设备',
  [COL]: '会议终端',
  EnterpriseNetworkLTP: '网络接口',
  EnterpriseSlot: '设备板卡',
  SYS_StorageDisk: '存储磁盘',
};

export const quote = name => `"${name.replaceAll('"', '""')}"`;
export const iso = ms => new Date(ms).toISOString();
export const hash = data => createHash('sha256').update(data).digest('hex');
export const wire = value => Object.values(value)[0];
export const leaves = key => key.Eq ? [key.Eq] : Object.values(key).flatMap(parts => parts.flatMap(leaves));

export function hashFile(path) {
  const digest = createHash('sha256');
  const fd = openSync(path, 'r');
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (let size; (size = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      digest.update(chunk.subarray(0, size));
    }
    return digest.digest('hex');
  } finally {
    closeSync(fd);
  }
}

/** 32 位 FNV-1a + Murmur3 finalizer，用于零全局状态的键控确定性采样。 */
export function hash32(input) {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function keyedRandom(seed, ...parts) {
  let key = String(seed >>> 0);
  for (let i = 0; i < parts.length; i++) key += `\0${parts[i]}`;
  return hash32(key) / 4294967296;
}

export function loadModel(contractPath = process.env.IC_GENERATION_CONTRACT, catalogPath = process.env.IC_SOURCE_CATALOG) {
  if (!contractPath || !catalogPath) {
    throw Error('Provide --contract and --catalog (API: contract/catalog or IC_GENERATION_CONTRACT/IC_SOURCE_CATALOG)');
  }
  const contract = JSON.parse(readFileSync(contractPath));
  if (contract.format !== 'icloud-generation-contract/v1') throw new Error('Unsupported IC generation contract');
  if (contract.catalogSha256 !== hash(readFileSync(catalogPath))) {
    throw new Error('Stale IC generation contract: update generation-contract.json with source_catalog.json');
  }
  return contract.model;
}

export function loadCatalog(catalogPath = process.env.IC_SOURCE_CATALOG) {
  if (!catalogPath) throw Error('Provide a catalog input');
  const catalogBytes = readFileSync(catalogPath);
  return { catalogBytes, catalog: JSON.parse(catalogBytes) };
}

export function validateOptions(options) {
  const { output, seed, resources, days, intervalMinutes, anchor: inputAnchor, timeZone = 'UTC', storageGapHours = 0, alarmsPerResourcePerDay = 2 } = options;
  const anchor = normalizeUtcMillis(inputAnchor);
  const anchorMs = Date.parse(anchor);
  const calendar = createZonedCalendar(anchorMs, timeZone);
  for (const [name, value] of Object.entries({ seed, resources, days, intervalMinutes, alarmsPerResourcePerDay })) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive safe integer`);
  }
  if (seed > 0xffffffff) throw new Error('seed must fit an unsigned 32-bit integer');
  if (!Number.isSafeInteger(storageGapHours) || storageGapHours < 0 || storageGapHours >= days * 24) {
    throw new Error('storageGapHours must be a nonnegative safe integer smaller than the KPI window in hours');
  }
  if (options.examProfile && days !== 31) throw Error('Exam profile requires a 31-day window (--days 31)');
  if (options.examProfile && resources < 120) throw Error('The complete exam profile requires at least 120 base resources');
  const interval = intervalMinutes * 60000;
  const samples = Math.ceil(days * 86400000 / interval);
  if (resources < 6) throw new Error('resources must be at least 6 to cover PON and polymorphic scenarios');
  if (samples * resources * 18 > 10000000) throw new Error('Requested data exceeds 10 million KPI rows');
  if ((days + 1) * resources * alarmsPerResourcePerDay * 1.6 > 1000000) throw new Error('Requested data exceeds 1 million alarm rows');
  if (existsSync(output)) throw new Error(`Output already exists: ${output}`);
  return { anchor, anchorMs, interval, samples, startMs: anchorMs - days * 86400000, timeZone: calendar.timeZone };
}

export function grain(dataset) {
  if (dataset.dataset?.grain.length) {
    return dataset.dataset.grain.map(name => {
      const field = dataset.fields.find(field => field.name === name);
      if (!field) throw new Error(`Unknown grain field ${dataset.id}.${name}`);
      return field.column;
    });
  }
  // Source-only KPI carriers do not declare a DatasetSpec. This is a synthetic sample identity.
  if (dataset.fields.some(field => field.column === 'ts')) {
    return ['resId', 'tenantId', 'ts'].filter(column => dataset.fields.some(field => field.column === column));
  }
  return dataset.fields.filter(field => field.is_key).map(field => field.column);
}

function isValidTimeValue(encoding, val) {
  if (encoding === 'EpochMillis') return typeof val === 'number' && Number.isSafeInteger(val);
  if (typeof val !== 'string') return false;
  if (encoding === 'DateText') return /^\d{4}-\d{2}-\d{2}$/.test(val) && Number.isFinite(Date.parse(`${val}T00:00:00.000Z`));
  if (encoding === 'Rfc3339Text') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(val)) return false;
    const ms = Date.parse(val);
    return Number.isFinite(ms) && new Date(ms).toISOString() === val;
  }
  return false;
}

export function storageFcCommonColumns(tablesOrModel) {
  const stoFields = tablesOrModel instanceof Map
    ? tablesOrModel.get(STO)?.fields
    : tablesOrModel?.datasets?.find(dataset => dataset.table === STO)?.fields;
  const fcFields = tablesOrModel instanceof Map
    ? tablesOrModel.get(FC)?.fields
    : tablesOrModel?.datasets?.find(dataset => dataset.table === FC)?.fields;
  if (!stoFields || !fcFields) return Object.freeze([]);
  const stoSet = new Set(stoFields.map(field => field.column));
  return Object.freeze(fcFields.map(field => field.column).filter(column => stoSet.has(column)));
}

export function createSchemaContext(model, catalog, { seed, resources, tenants: requestedTenants, anchorMs }) {
  const tables = new Map();
  for (const dataset of model.datasets) {
    if (!tables.has(dataset.table)) tables.set(dataset.table, dataset);
  }
  const byId = new Map(model.datasets.map(dataset => [dataset.id, dataset]));
  const enums = new Map();
  const enumDefinitions = new Map();
  for (const dimension of model.dimensions) {
    const dataset = byId.get(dimension.dataset);
    const key = `${dataset.table}.${dimension.column}`;
    if (dimension.values.length && !dataset.scope.length && !enums.has(key)) {
      enums.set(key, dimension.values.map(value => wire(value.wires[0])));
      enumDefinitions.set(key, dimension.values);
    }
  }
  for (const [table, dataset] of tables) {
    const source = catalog.datasets.find(entry => entry.table === table);
    if (!source || dataset.fields.some(field => !source.fields.some(entry => entry.name === field.column))) {
      throw new Error(`Catalog/model columns differ: ${table}`);
    }
  }
  const tenants = tenantLayout(resources, seed, requestedTenants);
  const id = (table, index) => `${table}-${String(index + 1).padStart(4, '0')}`;
  // 全局递增地址池：同一次 generate 内跨表唯一，避免按 index 推算产生跨表冲突。
  let nextIpv4 = 0;
  let nextIpv6 = 2;
  let nextMac = 0;

  function primaryKey(table) {
    const dataset = tables.get(table);
    if (!dataset) throw new Error(`[schema] Unknown table: ${table}`);
    return dataset.fields.find(f => f.is_key)?.column ?? 'id';
  }

  function defaultValue(dataset, field, index, rng) {
    const column = field.column;
    if (dataset.table === NET && column === 'refParentNE') return null;
    if (field.time) {
      const ms = anchorMs - (45 + index) * 86400000;
      if (field.time.encoding === 'EpochMillis') return ms;
      if (field.time.encoding === 'DateText') return iso(ms).slice(0, 10);
      if (field.time.encoding === 'Rfc3339Text') return iso(ms);
      throw new Error(`Unsupported time encoding ${dataset.table}.${column}`);
    }
    const values = enums.get(`${dataset.table}.${column}`);
    if (dataset.table === NET && column === 'classification') {
      return networkDeviceClass(index, seed, dataset.table, enumDefinitions.get(`${dataset.table}.${column}`));
    }
    if (values) {
      return enumCategoryValue(dataset.table, column, index, seed, enumDefinitions.get(`${dataset.table}.${column}`))
        ?? values[index % values.length];
    }
    const category = categoryValue(dataset.table, column, index, seed);
    if (category !== undefined) return field.scalar === 'String' ? String(category) : category;
    if (dataset.table === 'PhysicalServerProcessor' && column === 'frequency') {
      return [2_400_000_000, 2_800_000_000, 3_200_000_000, -1, null][index % 5];
    }
    if (field.scalar === 'Int') return index + 1;
    if (field.scalar === 'Float') {
      const draw = rng ? rng() : keyedRandom(seed, dataset.table, index, column);
      const number = 10 + draw * 80;
      // Source catalog declares capacity utilization as a 0..1 ratio.
      if (column === 'usedCapacityRate' && dataset.table === STO) {
        return Number((number / 100).toFixed(5));
      }
      return Number(number.toFixed(3));
    }
    if (field.scalar === 'Bool') return index % 2;
    if (field.scalar !== 'String') throw new Error(`Unsupported scalar ${field.scalar}`);
    if (/tenant_?id/i.test(column)) return id('V_TENANT', dataset.table === 'V_TENANT' ? index : tenants.assignments[index % resources]);
    // 协作设备无站点归属（模型未声明协作→站点关系），projectId 填独立项目 ID 而非站点 ID（模型契约该列非空）
    if (dataset.table === COL && column === 'projectId') return id('PROJECT', index);
    if (/^(projectId|refParentSubnet|siteId|SITE_ID|STREXT13|srcSiteId|destSiteId)$/.test(column)) return id('V_SITE', index % resources);
    if (/^(id|resId|CSN|TENANT_ID|oriResId|frameDn)$/i.test(column)) return id(dataset.table, index);
    if (column === 'sn' && Object.hasOwn(alarmFamilies, dataset.table)) return id(`${dataset.table}-SN`, index);
    if (column === 'ipv4Mask') return '255.255.255.0';
    if (column === 'ipv6Mask') return field.nullable ? null : '64';
    if (ipv6Fields.has(column)) {
      if (column === 'ipv6Gateway') return '2001:db8::1';
      return `2001:db8::${(nextIpv6++).toString(16)}`;
    }
    if (ipv4Fields.has(column)) {
      if (column === 'ipv4Gateway') return '192.0.2.254';
      if (dataset.table === 'EnterpriseNetworkLTP') {
        return `10.${200 + (Math.floor(index / (254 * 256)) % 16)}.${Math.floor(index / 254) % 256}.${index % 254 + 1}`;
      }
      if (dataset.table === NET && column === 'ipAddress' && index < 252) {
        return `192.0.2.${index + 2}`;
      }
      if (nextIpv4 >= 2 * 256 * 254) throw Error('Synthetic IPv4 pool exhausted');
      const address = nextIpv4++;
      return `198.${18 + Math.floor(address / (256 * 254))}.${Math.floor(address / 254) % 256}.${address % 254 + 1}`;
    }
    if (/mac/i.test(column)) {
      const suffix = (nextMac++).toString(16).padStart(10, '0');
      return '02:' + suffix.match(/../g).join(':');
    }
    if (/name/i.test(column)) return `${resourceNames[dataset.table] ?? dataset.table}-${String(index + 1).padStart(2, '0')}`;
    return `${column}-${index + 1}`;
  }

  function validateRow(table, row) {
    const dataset = tables.get(table);
    if (!dataset) throw new Error(`[schema] Unknown table: ${table}`);
    for (const field of dataset.fields) {
      const val = row[field.column];
      if ((val === null || val === undefined) && !field.nullable) {
        throw new Error(`[schema] ${table}.${field.column} cannot be null or undefined`);
      }
      if (val !== null && val !== undefined && field.time && !isValidTimeValue(field.time.encoding, val)) {
        throw new Error(`[schema] ${table}.${field.column} invalid ${field.time.encoding}: ${String(val)}`);
      }
    }
    return row;
  }

  function createDefaultRow(table, index, overrides = {}, rng) {
    const dataset = tables.get(table);
    if (!dataset) throw new Error(`[schema] Unknown table: ${table}`);
    const row = Object.fromEntries(dataset.fields.map(field => [field.column, defaultValue(dataset, field, index, rng)]));
    Object.assign(row, overrides);
    return validateRow(table, row);
  }

  const storageFcColumns = storageFcCommonColumns(tables);

  return {
    model,
    catalog,
    seed,
    resources,
    anchorMs,
    tables,
    byId,
    enums,
    enumDefinitions,
    tenants,
    storageFcCommonColumns: storageFcColumns,
    id,
    primaryKey,
    defaultValue,
    validateRow,
    createDefaultRow,
  };
}
