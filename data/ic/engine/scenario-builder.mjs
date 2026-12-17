import { NET, SRV, STO, PON, FC } from './device-domains.mjs';
import { networkDevicePresentation } from '../icloud-category-profiles.mjs';

const BUILDER_AUTHORITY = Symbol('ScenarioBuilder');

/** 运行时所有权冲突错误，携带卷、表、主键与原归属信息。 */
export class OwnershipConflictError extends Error {
  constructor(message, { volume, table, rowKey, existingOwner, reason } = {}) {
    super(message);
    this.name = 'OwnershipConflictError';
    this.volume = volume;
    this.table = table;
    this.rowKey = rowKey;
    this.existingOwner = existingOwner;
    this.reason = reason;
  }
}

/** 运行时所有权账本，追踪行级归属、认领锁定、冻结状态与允许异常白名单。 */
export class OwnershipLedger {
  constructor() {
    this.entries = new Map();
    this.frozenOwners = new Set();
    this.anomalies = [];
    this.pinnedByRow = new Map();
    this.storageFcSnapshots = new Map();
  }

  getStorageFcSnapshot(rowId) {
    return this.storageFcSnapshots.get(String(rowId)) ?? null;
  }

  setStorageFcSnapshot(rowId, snapshot) {
    this.storageFcSnapshots.set(String(rowId), { ...snapshot });
  }

  #key(table, rowKey) {
    return `${table}\0${String(rowKey)}`;
  }

  getEntry(table, rowKey) {
    return this.entries.get(this.#key(table, rowKey)) ?? null;
  }

  register(table, rowKey, owner, mode = 'added', reason = '', authority = null) {
    const key = this.#key(table, rowKey);
    const existing = this.entries.get(key);
    if (existing && existing.owner !== owner) {
      throw new OwnershipConflictError(
        `[${owner}] cannot write ${table}.${rowKey}: already owned by [${existing.owner}] (${existing.mode})`,
        { volume: owner, table, rowKey, existingOwner: existing.owner, reason },
      );
    }
    this.entries.set(key, { owner, mode, reason, issuedByBuilder: authority === BUILDER_AUTHORITY });
  }

  claim(table, rowKey, owner, reason = '') {
    const key = this.#key(table, rowKey);
    const existing = this.entries.get(key);
    if (existing) {
      throw new OwnershipConflictError(
        `[${owner}] cannot claim ${table}.${rowKey}: already owned by [${existing.owner}] (${existing.mode})`,
        { volume: owner, table, rowKey, existingOwner: existing.owner, reason },
      );
    }
    this.entries.set(key, { owner, mode: 'claimed', reason });
  }

  freezeOwner(owner) {
    this.frozenOwners.add(owner);
  }

  allowAnomaly(code, table, rowKey, owner, { pinnedFields = [], reason = '' } = {}) {
    const entry = { code, table, rowKey: String(rowKey), owner, pinnedFields: [...pinnedFields], reason };
    this.anomalies.push(entry);
    const key = this.#key(table, rowKey);
    const set = this.pinnedByRow.get(key) ?? new Set();
    for (const field of pinnedFields) set.add(field);
    this.pinnedByRow.set(key, set);
    return entry;
  }

  pinFields(table, rowKey, fields) {
    const key = this.#key(table, rowKey);
    const set = this.pinnedByRow.get(key) ?? new Set();
    for (const field of fields) set.add(field);
    this.pinnedByRow.set(key, set);
  }

  isPinned(table, rowKey, field) {
    return this.pinnedByRow.get(this.#key(table, rowKey))?.has(field) ?? false;
  }

  getAnomalies(code) {
    return code ? this.anomalies.filter(item => item.code === code) : [...this.anomalies];
  }

  snapshotNonOwned(rows, currentOwner, primaryKeyFn) {
    const snapshot = new Map();
    for (const [table, list] of rows) {
      const pk = primaryKeyFn(table);
      const tableSnap = new Map();
      for (const row of list) {
        const rowKey = row[pk];
        const entry = this.getEntry(table, rowKey);
        if (!entry || entry.owner !== currentOwner) {
          tableSnap.set(String(rowKey), JSON.stringify(row));
        }
      }
      snapshot.set(table, tableSnap);
    }
    return snapshot;
  }

  assertNoUnauthorizedMutations(rows, currentOwner, beforeSnapshot, primaryKeyFn) {
    for (const [table, tableSnap] of beforeSnapshot) {
      const pk = primaryKeyFn(table);
      const currentByKey = new Map();
      for (const row of rows.get(table) ?? []) {
        const key = String(row[pk]);
        currentByKey.set(key, row);
        const entry = this.getEntry(table, key);
        if (!tableSnap.has(key) && !(entry?.issuedByBuilder && entry.owner === currentOwner)) {
          const hint = table === 'V_TENANT'
            ? 'use ScenarioBuilder.addTenant'
            : 'add rows through ScenarioBuilder';
          throw new OwnershipConflictError(
            `[${currentOwner}] inserted row ${table}.${key} bypassing ScenarioBuilder; ${hint}`,
            { volume: currentOwner, table, rowKey: key, existingOwner: entry?.owner ?? null },
          );
        }
      }
      for (const [key, beforeJson] of tableSnap) {
        const entry = this.getEntry(table, key);
        // 当前卷在本轮合法 claim 的 Tier-0 行允许在本轮修改。
        if (entry && entry.owner === currentOwner) continue;
        const currentRow = currentByKey.get(key);
        if (!currentRow || JSON.stringify(currentRow) !== beforeJson) {
          throw new OwnershipConflictError(
            `[${currentOwner}] modified or deleted non-owned row ${table}.${key} (owner=${entry?.owner ?? 'unclaimed-tier0'})`,
            { volume: currentOwner, table, rowKey: key, existingOwner: entry?.owner ?? 'unclaimed-tier0' },
          );
        }
      }
    }
  }
}

const day = 86400000;

/** Schema 感知的增量场景构造工厂。 */
export class ScenarioBuilder {
  constructor({ owner, schemaCtx, rows, ledger, hooks, availability }) {
    this.owner = owner;
    this.schemaCtx = schemaCtx;
    this.rows = rows;
    this.ledger = ledger;
    this.hooks = hooks;
    this.availability = availability;
  }

  // 增量行即将占据的真实行位：默认值工厂按行位取 index，保证跨卷增量行的
  // 按 index 推算网络设备的 ipAddress，使其避开 Tier-0 并保持彼此唯一。
  #nextIndex(table) {
    return this.rows.get(table)?.length ?? 0;
  }

  #issue(table, rowKey, reason = '') {
    this.ledger.register(table, rowKey, this.owner, 'added', reason, BUILDER_AUTHORITY);
  }

  #normalizeKey(key) {
    return String(key).replaceAll(/[^A-Za-z0-9_-]/g, '-');
  }

  #markExplicit(table, row) {
    const pk = this.schemaCtx.primaryKey(table);
    let set = this.hooks.explicitComponents.get(table);
    if (!set) {
      set = new Set();
      this.hooks.explicitComponents.set(table, set);
    }
    set.add(String(row[pk]));
  }

  markExplicitComponent(table, row) {
    this.#markExplicit(table, row);
  }

  claim(table, predicateOrRow, reason = '') {
    const list = this.rows.get(table);
    if (!list) throw new Error(`[${this.owner}] Unknown table in claim: ${table}`);
    const pk = this.schemaCtx.primaryKey(table);
    const isFcPairRow = row => table === FC || (table === STO && (row?.deviceType === 'fcswitch' || row?.subClassName === FC));
    const peerTable = table === FC ? STO : FC;
    let target;
    if (typeof predicateOrRow === 'function') {
      target = list.find(row => !this.ledger.getEntry(table, row[pk])
        && (!isFcPairRow(row) || !this.ledger.getEntry(peerTable, row[pk]))
        && predicateOrRow(row));
      if (!target) {
        // 若存在满足谓词但已被占用的行，给出精确的所有权冲突错误。
        const occupied = list.find(predicateOrRow);
        if (occupied) {
          const existing = this.ledger.getEntry(table, occupied[pk])
            ?? (isFcPairRow(occupied) ? this.ledger.getEntry(peerTable, occupied[pk]) : null);
          throw new OwnershipConflictError(
            `[${this.owner}] cannot claim ${table}.${occupied[pk]} (${reason}): already owned by [${existing.owner}]`,
            { volume: this.owner, table, rowKey: occupied[pk], existingOwner: existing.owner, reason },
          );
        }
        throw new OwnershipConflictError(
          `[${this.owner}] claim found no candidate in ${table} (${reason})`,
          { volume: this.owner, table, rowKey: null, existingOwner: null, reason },
        );
      }
    } else {
      target = predicateOrRow;
      if (!target || !list.includes(target)) {
        throw new OwnershipConflictError(
          `[${this.owner}] claim target is not in ${table} (${reason})`,
          { volume: this.owner, table, rowKey: target?.[pk] ?? null, existingOwner: null, reason },
        );
      }
    }
    this.ledger.claim(table, target[pk], this.owner, reason);
    if (isFcPairRow(target)) {
      const peerRow = this.rows.get(peerTable)?.find(row => row.id === target.id);
      if (!peerRow) {
        throw new Error(`[${this.owner}] Missing paired ${peerTable} row for ${table}.${target.id}`);
      }
      this.ledger.claim(peerTable, peerRow.id, this.owner, reason);
      const commonCols = this.schemaCtx.storageFcCommonColumns ?? [];
      const stoRow = table === STO ? target : peerRow;
      this.ledger.setStorageFcSnapshot(target.id, Object.fromEntries(commonCols.map(col => [col, stoRow[col]])));
    }
    return target;
  }

  addSite(key, props = {}) {
    const table = 'V_SITE';
    const siteId = props.SITE_ID ?? `V_SITE-${this.owner}-${String(key).toUpperCase()}`;
    const name = props.NAME ?? `${this.owner}-${key}`;
    const row = this.schemaCtx.createDefaultRow(table, this.#nextIndex(table), {
      SITE_ID: siteId,
      NAME: name,
      ALIAS: props.ALIAS ?? name,
      CREATE_TIME: props.CREATE_TIME ?? (this.schemaCtx.anchorMs - 120 * day),
      REF_PARENT_SUBNET: props.REF_PARENT_SUBNET ?? null,
      ...props,
    });
    this.#issue(table, row.SITE_ID);
    this.rows.get(table).push(row);
    return row;
  }

  addTenant(key, props = {}) {
    const table = 'V_TENANT';
    const pk = this.schemaCtx.primaryKey(table);
    const tenantId = props[pk] ?? props.REL_TENANT_ID ?? `V_TENANT-${this.owner}-${String(key).toUpperCase()}`;
    const name = props.TENANT_NAME ?? `${this.owner}-${key}`;
    const row = this.schemaCtx.createDefaultRow(table, this.#nextIndex(table), {
      REL_TENANT_ID: props.REL_TENANT_ID ?? tenantId,
      [pk]: tenantId,
      TENANT_NAME: name,
      MAIN_TENANT_ID: props.MAIN_TENANT_ID ?? tenantId,
      ...props,
    });
    this.#issue(table, row[pk]);
    this.rows.get(table).push(row);
    return row;
  }

  addDevice(table, key, props = {}) {
    const { ports, pinStatus = false, ...rest } = props;
    const normKey = this.#normalizeKey(key);
    const id = rest.id ?? `${table}-${this.owner}-${normKey}`;
    const overrides = { id, ...rest };
    if (rest.name && rest.alias === undefined && this.schemaCtx.tables.get(table)?.fields.some(f => f.column === 'alias')) {
      overrides.alias = rest.name;
    }

    if (table === NET) {
      const networkClasses = this.schemaCtx.enumDefinitions.get(`${NET}.classification`);
      const cls = overrides.classification ?? 'ne.category.switch';
      const idx = this.#nextIndex(table);
      const base = this.schemaCtx.createDefaultRow(table, idx, {
        classification: cls,
        manufacturer: overrides.manufacturer ?? '华为',
        createTime: overrides.createTime ?? (this.schemaCtx.anchorMs - 60 * day),
        refParentSubnet: overrides.refParentSubnet ?? overrides.projectId,
      });
      const pres = networkDevicePresentation(cls, networkClasses, overrides.manufacturer ?? base.manufacturer, idx, base.productName);
      Object.assign(base, pres, overrides);
      if (!overrides.productName) {
        base.productName = networkDevicePresentation(cls, networkClasses, base.manufacturer, idx, base.productName).productName;
      }
      if (!overrides.typeId) base.typeId = pres.typeId;
      if (overrides.projectId && !overrides.refParentSubnet) base.refParentSubnet = overrides.projectId;
      if (overrides.name && !overrides.alias) base.alias = overrides.name;
      this.schemaCtx.validateRow(table, base);
      this.#issue(table, base.id);
      this.rows.get(table).push(base);
      const defaultPorts = ['ne.category.ups', 'ne.category.printer', 'UPS', 'Printer'].includes(base.classification)
        || ['Ups', 'Printer'].includes(base.typeId) ? 0 : 4;
      const portCount = ports ?? defaultPorts;
      this.hooks.devicePorts.set(base.id, portCount);
      if (pinStatus || Object.hasOwn(rest, 'unifiedStatus')) {
        this.hooks.pinnedStatus.add(base.id);
      }
      return base;
    }

    if (table === SRV) {
      overrides.oriResId = overrides.oriResId ?? id;
      if (overrides.projectId && !overrides.refParentSubnet) overrides.refParentSubnet = overrides.projectId;
    } else if (table === PON) {
      if (overrides.projectId && !overrides.refParentSubnet) overrides.refParentSubnet = overrides.projectId;
      if (overrides.classification === 'ne.category.olt' && overrides.parentOltResId === undefined) {
        overrides.parentOltResId = '';
      }
    } else if (table === FC || (table === STO && (overrides.deviceType === 'fcswitch' || overrides.subClassName === FC))) {
      const capacityCols = ['totalCapacity', 'totalStoragePoolCapacity', 'usedCapacity', 'unUsedCapacity', 'usedCapacityRate'];
      const stoOverrides = { ...overrides, deviceType: 'fcswitch', subClassName: FC };
      for (const col of capacityCols) {
        stoOverrides[col] = Object.hasOwn(rest, col) ? rest[col] : null;
      }
      if (!stoOverrides.productmodel && stoOverrides.manufacturer !== undefined) {
        const mfg = stoOverrides.manufacturer || '华为';
        stoOverrides.productmodel = `${mfg}-FC-系列A`;
      }
      const stoRow = this.schemaCtx.createDefaultRow(STO, this.#nextIndex(STO), stoOverrides);
      if (overrides.parentResId === undefined) stoRow.parentResId = stoRow.projectId;
      const commonCols = this.schemaCtx.storageFcCommonColumns ?? [];
      const commonOverrides = Object.fromEntries(commonCols.map(col => [col, stoRow[col]]));
      const fcOnlyRest = { ...rest };
      delete fcOnlyRest.deviceType;
      delete fcOnlyRest.subClassName;
      const fcRow = this.schemaCtx.createDefaultRow(FC, this.#nextIndex(FC), { ...fcOnlyRest, ...commonOverrides });
      this.#issue(STO, stoRow.id);
      this.#issue(FC, fcRow.id);
      this.ledger.setStorageFcSnapshot(stoRow.id, commonOverrides);
      this.rows.get(STO).push(stoRow);
      this.rows.get(FC).push(fcRow);
      return table === FC ? fcRow : stoRow;
    } else if (table === STO) {
      const total = overrides.totalCapacity ?? 20000000;
      const used = overrides.usedCapacity ?? Math.round(total * 0.4);
      const unUsed = overrides.unUsedCapacity ?? (total - used);
      overrides.totalCapacity = total;
      overrides.totalStoragePoolCapacity = overrides.totalStoragePoolCapacity ?? total;
      overrides.usedCapacity = used;
      overrides.unUsedCapacity = unUsed;
      overrides.usedCapacityRate = overrides.usedCapacityRate ?? (used / total);
      overrides.deviceType = overrides.deviceType ?? 'storage';
      overrides.subClassName = overrides.subClassName ?? 'EnterpriseStorage';
      if (!overrides.productmodel && overrides.manufacturer !== undefined) {
        const mfg = overrides.manufacturer || '华为';
        overrides.productmodel = `${mfg}-存储-系列A`;
      }
      const row = this.schemaCtx.createDefaultRow(STO, this.#nextIndex(STO), overrides);
      if (overrides.parentResId === undefined) row.parentResId = row.projectId;
      this.#issue(STO, row.id);
      this.rows.get(STO).push(row);
      return row;
    }

    const row = this.schemaCtx.createDefaultRow(table, this.#nextIndex(table), overrides);
    this.#issue(table, row[this.schemaCtx.primaryKey(table)]);
    this.rows.get(table).push(row);
    return row;
  }

  syncStorageFcPairs() {
    const commonCols = this.schemaCtx.storageFcCommonColumns ?? [];
    if (!commonCols.length) return;
    const stoRows = this.rows.get(STO) ?? [];
    const fcRows = this.rows.get(FC) ?? [];
    const fcById = new Map(fcRows.map(row => [row.id, row]));
    for (const stoRow of stoRows) {
      if (stoRow.deviceType !== 'fcswitch' && stoRow.subClassName !== FC) continue;
      const stoEntry = this.ledger.getEntry(STO, stoRow.id);
      const fcEntry = this.ledger.getEntry(FC, stoRow.id);
      if (stoEntry?.owner !== this.owner && fcEntry?.owner !== this.owner) continue;
      if (stoEntry?.owner !== this.owner || fcEntry?.owner !== this.owner) {
        throw new OwnershipConflictError(
          `[${this.owner}] mismatched ownership for Storage/FC pair ${stoRow.id}`,
          { volume: this.owner, table: STO, rowKey: stoRow.id, existingOwner: stoEntry?.owner ?? fcEntry?.owner },
        );
      }
      const fcRow = fcById.get(stoRow.id);
      if (!fcRow) {
        throw new Error(`[${this.owner}] Missing FC extension row for ${stoRow.id}`);
      }
      let snap = this.ledger.getStorageFcSnapshot(stoRow.id);
      if (!snap) {
        snap = Object.fromEntries(commonCols.map(col => [col, stoRow[col]]));
        this.ledger.setStorageFcSnapshot(stoRow.id, snap);
      }
      for (const col of commonCols) {
        const stoVal = stoRow[col];
        const fcVal = fcRow[col];
        const prevVal = snap[col];
        if (stoVal === fcVal) {
          snap[col] = stoVal;
          continue;
        }
        const stoChanged = stoVal !== prevVal;
        const fcChanged = fcVal !== prevVal;
        if (stoChanged && fcChanged) {
          throw new Error(
            `[${this.owner}] Conflicting mutations on ${stoRow.id}.${col}: STO=${String(stoVal)}, FC=${String(fcVal)}`,
          );
        }
        const nextVal = stoChanged ? stoVal : fcVal;
        stoRow[col] = nextVal;
        fcRow[col] = nextVal;
        snap[col] = nextVal;
      }
    }
  }

  addComponent(table, hostHandle, key, props = {}) {
    const normKey = this.#normalizeKey(key);
    const pk = this.schemaCtx.primaryKey(table);
    const overrides = {
      [pk]: props[pk] ?? `${table}-${this.owner}-${normKey}`,
      ...props,
    };
    const hostTenant = hostHandle.tenantId ?? hostHandle.TENANT_ID;
    const hostSite = hostHandle.projectId ?? hostHandle.SITE_ID;
    if (hostTenant !== undefined && overrides.tenantId === undefined) overrides.tenantId = hostTenant;
    if (hostSite !== undefined && overrides.projectId === undefined) overrides.projectId = hostSite;

    if (table.startsWith('PhysicalServer')) {
      const hostKey = hostHandle.oriResId ?? hostHandle.id;
      if (table === 'PhysicalServerOpticalModule') {
        overrides.neResId = overrides.neResId ?? hostKey;
      } else {
        overrides.parentResId = overrides.parentResId ?? hostKey;
      }
    } else if (table.startsWith('SYS_')) {
      overrides.parentResId = overrides.parentResId ?? hostHandle.id;
    } else if (table === 'EnterpriseOpticalModule') {
      overrides.neResId = overrides.neResId ?? hostHandle.id;
    } else if (['EnterpriseFrame', 'EnterpriseSlot', 'EnterpriseNetworkLTP'].includes(table)) {
      overrides.refParentNE = overrides.refParentNE ?? hostHandle.id;
      if (table === 'EnterpriseNetworkLTP') {
        overrides.parentResId = overrides.parentResId ?? hostHandle.id;
      }
    }

    const row = this.schemaCtx.createDefaultRow(table, this.#nextIndex(table), overrides);
    this.#issue(table, row[pk]);
    this.rows.get(table).push(row);
    this.#markExplicit(table, row);
    return row;
  }

  addTerminal(accessHandle, key, props = {}) {
    const table = 'EntTerminalElement';
    const normKey = this.#normalizeKey(key);
    const resId = props.resId ?? `${table}-${this.owner}-${normKey}`;
    const hostSite = accessHandle.projectId ?? accessHandle.SITE_ID;
    const overrides = {
      resId,
      accessDeviceId: accessHandle.id,
      tenantId: props.tenantId ?? accessHandle.tenantId,
      projectId: props.projectId ?? hostSite,
      siteId: props.siteId ?? hostSite,
      ...props,
    };
    const row = this.schemaCtx.createDefaultRow(table, this.#nextIndex(table), overrides);
    this.#issue(table, row.resId);
    this.rows.get(table).push(row);
    this.#markExplicit(table, row);
    return row;
  }

  addLink(aHandle, zHandle, key, props = {}) {
    const id = props.id ?? `EnterprisePhysicalLink-${this.owner}-${this.#normalizeKey(key)}`;
    const linkSpec = {
      owner: this.owner,
      id,
      aHandle,
      zHandle,
      props: { ...props },
    };
    this.#issue('EnterprisePhysicalLink', id);
    this.hooks.addedLinks.push(linkSpec);
    return linkSpec;
  }

  addAlarm(ownerHandle, spec) {
    const { occurOffsetMs, clearOffsetMs, cleared = 0 } = spec;
    if (typeof occurOffsetMs !== 'number' || !Number.isFinite(occurOffsetMs) || occurOffsetMs >= 0) {
      throw new Error(`[${this.owner}] addAlarm requires finite negative occurOffsetMs (got ${occurOffsetMs})`);
    }
    if (cleared) {
      const effectiveClear = clearOffsetMs ?? (occurOffsetMs + 2000);
      if (typeof effectiveClear !== 'number' || !Number.isFinite(effectiveClear) || effectiveClear < occurOffsetMs || effectiveClear >= 0) {
        throw new Error(`[${this.owner}] addAlarm requires valid clearOffsetMs in [occurOffsetMs, 0) (got ${effectiveClear})`);
      }
    }
    const alarmSpec = {
      owner: this.owner,
      ownerHandle,
      ...spec,
    };
    this.hooks.addedAlarms.push(alarmSpec);
    return alarmSpec;
  }

  overrideMetric(ownerHandle, table, column, fn) {
    const ownerId = ownerHandle.id ?? ownerHandle.resId ?? ownerHandle.slotNativeId;
    this.hooks.metricOverrides.push({ owner: this.owner, ownerId, table, column, fn });
  }

  addCustomMetric(fn) {
    this.hooks.customMetrics.push({ owner: this.owner, fn });
  }

  addExtraTimes(table, timesFn) {
    this.hooks.extraTimes.push({ owner: this.owner, table, timesFn });
  }

  addMetricGap(ownerHandle, table, startMs, endMs) {
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs <= startMs) {
      throw new Error(`[${this.owner}] addMetricGap requires an ordered millisecond window`);
    }
    const ownerId = ownerHandle?.id ?? ownerHandle?.resId ?? ownerHandle?.slotNativeId;
    if (
      ownerId === undefined
      || ownerId === null
      || (typeof ownerId === 'string' && !ownerId.trim())
      || (typeof ownerId !== 'string' && !Number.isSafeInteger(ownerId))
    ) {
      throw new Error(`[${this.owner}] addMetricGap requires a valid ownerHandle identifier`);
    }
    if (this.schemaCtx?.tables) {
      const dataset = this.schemaCtx.tables.get(table);
      if (!dataset || !dataset.fields.some(f => f.column === 'ts')) {
        throw new Error(`[${this.owner}] addMetricGap requires a time-series KPI table (got ${String(table)})`);
      }
    }
    if (this.ledger && this.rows) {
      let ownerTable = null;
      for (const [candidateTable, list] of this.rows) {
        if (Array.isArray(list) && list.includes(ownerHandle)) {
          ownerTable = candidateTable;
          break;
        }
      }
      if (!ownerTable) {
        throw new OwnershipConflictError(
          `[${this.owner}] addMetricGap ownerHandle (${ownerId}) is not a registered row`,
          { volume: this.owner, table, rowKey: ownerId, existingOwner: null, reason: 'addMetricGap' },
        );
      }
      const pk = this.schemaCtx?.primaryKey ? this.schemaCtx.primaryKey(ownerTable) : 'id';
      const rowKey = ownerHandle[pk] ?? ownerId;
      const entry = this.ledger.getEntry(ownerTable, rowKey);
      if (!entry || entry.owner !== this.owner) {
        throw new OwnershipConflictError(
          `[${this.owner}] cannot add metric gap on ${ownerTable}.${rowKey}: owned by [${entry?.owner ?? 'unclaimed-tier0'}]`,
          { volume: this.owner, table: ownerTable, rowKey, existingOwner: entry?.owner ?? 'unclaimed-tier0', reason: 'addMetricGap' },
        );
      }
    }
    this.hooks.metricGaps.push({ owner: this.owner, ownerId, table, startMs, endMs });
  }

  scheduleOutage(handle, startMs, endMs) {
    this.availability.schedule(handle, startMs, endMs);
  }

  pinStatus(handle) {
    this.hooks.pinnedStatus.add(handle.id);
  }

  allowAnomaly(code, handle, opts = {}) {
    const table = opts.table ?? (handle.SITE_ID ? 'V_SITE' : handle.resId ? 'EntTerminalElement' : NET);
    const pk = this.schemaCtx.primaryKey(table);
    return this.ledger.allowAnomaly(code, table, handle[pk], this.owner, opts);
  }
}
