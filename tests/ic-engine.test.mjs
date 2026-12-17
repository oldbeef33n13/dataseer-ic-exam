import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { makeTempDir } from './support/temp-dir.mjs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkExamCoverage, ExamCoverageError } from '../data/ic/coverage.mjs';
import { alarmMednColumns, COL, FC, NET, PON, STO, primaryDomains } from '../data/ic/engine/device-domains.mjs';
import { OwnershipConflictError, OwnershipLedger, ScenarioBuilder } from '../data/ic/engine/scenario-builder.mjs';
import { keyedRandom } from '../data/ic/engine/schema.mjs';
import { createSqlHelpers } from '../data/ic/engine/sql-helpers.mjs';
import d2 from '../data/ic/exams/d2.mjs';
import { resolveVolumes, validateRegistry } from '../data/ic/exams/registry.mjs';
import { alarmFamilies } from '../data/ic/icloud-alarm-profiles.mjs';
import { assertCounterexamples, mutationTargetTables } from './support/exam-checks.mjs';

const questionsDir = fileURLToPath(new URL('../questions/', import.meta.url));

function makeMockHooks() {
  return {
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
}

function makeMockSchemaCtx() {
  return {
    anchorMs: 1700000000000,
    tables: new Map([
      ['EntNetworkElementView', { fields: [{ column: 'id', is_key: true }, { column: 'name' }] }],
      ['V_SITE', { fields: [{ column: 'SITE_ID', is_key: true }, { column: 'NAME' }] }],
    ]),
    primaryKey(table) {
      return table === 'V_SITE' ? 'SITE_ID' : 'id';
    },
    createDefaultRow(table, _index, overrides) {
      return { ...overrides };
    },
    validateRow(_table, row) {
      return row;
    },
  };
}

test('keyedRandom is stateless, deterministic and bounded in [0, 1)', () => {
  const a = keyedRandom(20260926, 'NetworkDeviceKPI', 'dev-1', 1700000000000, 'cpuUsage');
  const b = keyedRandom(20260926, 'NetworkDeviceKPI', 'dev-1', 1700000000000, 'cpuUsage');
  const c = keyedRandom(20260926, 'NetworkDeviceKPI', 'dev-2', 1700000000000, 'cpuUsage');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(a >= 0 && a < 1);
  assert.ok(c >= 0 && c < 1);
});

test('OwnershipLedger blocks cross-volume claims and unauthorized mutations', () => {
  const ledger = new OwnershipLedger();
  const schemaCtx = makeMockSchemaCtx();
  const rows = new Map([
    ['EntNetworkElementView', [{ id: 'dev-t0', name: 'Tier0' }, { id: 'dev-shared', name: 'Shared' }]],
    ['V_SITE', [{ SITE_ID: 'site-1', NAME: 'HQ' }]],
  ]);
  const hooks = makeMockHooks();

  const sharedBuilder = new ScenarioBuilder({ owner: 'shared-baseline', schemaCtx, rows, ledger, hooks });
  const claimed = sharedBuilder.claim('EntNetworkElementView', r => r.id === 'dev-shared', 'shared');
  assert.equal(claimed.id, 'dev-shared');
  ledger.freezeOwner('shared-baseline');

  const c6Builder = new ScenarioBuilder({ owner: 'C6', schemaCtx, rows, ledger, hooks });
  assert.throws(
    () => c6Builder.claim('EntNetworkElementView', r => r.id === 'dev-shared', 'steal'),
    err => err instanceof OwnershipConflictError && err.existingOwner === 'shared-baseline' && err.volume === 'C6',
  );

  // 绕过 builder 直接修改 shared-baseline 行应被快照守卫拦截
  const before = ledger.snapshotNonOwned(rows, 'C6', schemaCtx.primaryKey);
  rows.get('EntNetworkElementView')[1].name = 'Tampered';
  assert.throws(
    () => ledger.assertNoUnauthorizedMutations(rows, 'C6', before, schemaCtx.primaryKey),
    err => err instanceof OwnershipConflictError && err.existingOwner === 'shared-baseline',
  );
  rows.get('EntNetworkElementView')[1].name = 'Shared';

  // 绕过 builder 直接修改未认领 Tier-0 行应被拦截
  const beforeT0 = ledger.snapshotNonOwned(rows, 'C6', schemaCtx.primaryKey);
  rows.get('EntNetworkElementView')[0].name = 'TamperedTier0';
  assert.throws(
    () => ledger.assertNoUnauthorizedMutations(rows, 'C6', beforeT0, schemaCtx.primaryKey),
    err => err instanceof OwnershipConflictError && err.existingOwner === 'unclaimed-tier0',
  );
  rows.get('EntNetworkElementView')[0].name = 'Tier0';

  // 绕过 builder 直接向 rows.push 新行应被拦截
  const beforePush = ledger.snapshotNonOwned(rows, 'C6', schemaCtx.primaryKey);
  rows.get('EntNetworkElementView').push({ id: 'rogue', name: 'Rogue' });
  assert.throws(
    () => ledger.assertNoUnauthorizedMutations(rows, 'C6', beforePush, schemaCtx.primaryKey),
    OwnershipConflictError,
  );
});

test('hand-registered V_TENANT insert is rejected; use ScenarioBuilder.addTenant', () => {
  // 复现 d5.mjs 在引入 addTenant 之前的写法：createDefaultRow + ledger.register + rows.push。
  // register 把行标成当前卷所有，旧守卫因此放行。
  const ledger = new OwnershipLedger();
  const schemaCtx = {
    ...makeMockSchemaCtx(),
    primaryKey(table) {
      if (table === 'V_SITE') return 'SITE_ID';
      if (table === 'V_TENANT') return 'REL_TENANT_ID';
      return 'id';
    },
  };
  const rows = new Map([
    ['V_TENANT', [{ REL_TENANT_ID: 'V_TENANT-0', TENANT_NAME: '背景租户' }]],
    ['V_SITE', []],
  ]);
  const before = ledger.snapshotNonOwned(rows, 'D5', schemaCtx.primaryKey);
  const emptyTenant = schemaCtx.createDefaultRow('V_TENANT', rows.get('V_TENANT').length, {
    REL_TENANT_ID: 'V_TENANT-D5-EMPTY',
    TENANT_NAME: 'D5-空载租户',
    MAIN_TENANT_ID: 'V_TENANT-D5-EMPTY',
  });
  ledger.register('V_TENANT', emptyTenant.REL_TENANT_ID, 'D5', 'added');
  rows.get('V_TENANT').push(emptyTenant);
  assert.throws(
    () => ledger.assertNoUnauthorizedMutations(rows, 'D5', before, schemaCtx.primaryKey),
    err => err instanceof OwnershipConflictError
      && /bypassing ScenarioBuilder; use ScenarioBuilder\.addTenant/.test(err.message)
      && err.table === 'V_TENANT'
      && err.rowKey === 'V_TENANT-D5-EMPTY',
  );
});

test('ScenarioBuilder.addTenant issues the next tenant row and passes the ownership guard', () => {
  const ledger = new OwnershipLedger();
  const seen = [];
  const schemaCtx = {
    ...makeMockSchemaCtx(),
    anchorMs: 1700000000000,
    primaryKey(table) {
      if (table === 'V_SITE') return 'SITE_ID';
      if (table === 'V_TENANT') return 'REL_TENANT_ID';
      return 'id';
    },
    createDefaultRow(table, index, overrides) {
      seen.push({ table, index, overrides });
      return { ...overrides };
    },
  };
  const rows = new Map([
    ['V_TENANT', [{ REL_TENANT_ID: 'V_TENANT-0', TENANT_NAME: '背景租户' }]],
    ['V_SITE', []],
  ]);
  const hooks = makeMockHooks();
  const builder = new ScenarioBuilder({ owner: 'D5', schemaCtx, rows, ledger, hooks });
  const before = ledger.snapshotNonOwned(rows, 'D5', schemaCtx.primaryKey);
  const added = builder.addTenant('empty', {
    REL_TENANT_ID: 'V_TENANT-D5-EMPTY',
    TENANT_NAME: 'D5-空载租户',
    MAIN_TENANT_ID: 'V_TENANT-D5-EMPTY',
  });
  assert.deepEqual(added, {
    REL_TENANT_ID: 'V_TENANT-D5-EMPTY',
    TENANT_NAME: 'D5-空载租户',
    MAIN_TENANT_ID: 'V_TENANT-D5-EMPTY',
  });
  assert.equal(seen[0].table, 'V_TENANT');
  assert.equal(seen[0].index, 1);
  assert.equal(rows.get('V_TENANT').at(-1), added);
  assert.doesNotThrow(() => ledger.assertNoUnauthorizedMutations(rows, 'D5', before, schemaCtx.primaryKey));

  const bare = builder.addTenant('spare');
  assert.equal(bare.REL_TENANT_ID, 'V_TENANT-D5-SPARE');
  assert.equal(bare.TENANT_NAME, 'D5-spare');
  assert.equal(bare.MAIN_TENANT_ID, 'V_TENANT-D5-SPARE');
  assert.equal(seen[1].index, 2);
});

test('ScenarioBuilder.addAlarm enforces relative negative offsets', () => {
  const ledger = new OwnershipLedger();
  const schemaCtx = makeMockSchemaCtx();
  const rows = new Map([['EntNetworkElementView', []], ['V_SITE', []]]);
  const hooks = makeMockHooks();
  const builder = new ScenarioBuilder({ owner: 'C8', schemaCtx, rows, ledger, hooks });
  const owner = { id: 'dev-1' };

  assert.throws(() => builder.addAlarm(owner, { name: 'Route Change', occurOffsetMs: 1000 }), /occurOffsetMs/);
  assert.throws(() => builder.addAlarm(owner, { name: 'Route Change', occurOffsetMs: Date.UTC(2026, 10, 24) }), /occurOffsetMs/);
  assert.throws(() => builder.addAlarm(owner, { name: 'Route Change', occurOffsetMs: -5000, cleared: 1, clearOffsetMs: 100 }), /clearOffsetMs/);
  builder.addAlarm(owner, { name: 'Route Change', occurOffsetMs: -5000, cleared: 1, clearOffsetMs: -1000 });
  assert.equal(hooks.addedAlarms.length, 1);
});

test('ScenarioBuilder.addMetricGap validates KPI tables, windows, identifiers and ownership', () => {
  const ledger = new OwnershipLedger();
  const baseSchema = makeMockSchemaCtx();
  const schemaCtx = {
    ...baseSchema,
    tables: new Map([
      ...baseSchema.tables,
      ['NetworkDeviceKPI', { fields: [{ column: 'resId' }, { column: 'ts' }, { column: 'cpuUsage' }] }],
    ]),
  };
  const owned = { id: 'dev-owned', name: 'Owned' };
  const otherOwned = { id: 'dev-other', name: 'Other' };
  const unclaimed = { id: 'dev-unclaimed', name: 'Unclaimed' };
  const rows = new Map([
    ['EntNetworkElementView', [owned, otherOwned, unclaimed]],
    ['V_SITE', []],
  ]);
  const hooks = makeMockHooks();
  const otherBuilder = new ScenarioBuilder({ owner: 'C7', schemaCtx, rows, ledger, hooks });
  otherBuilder.claim('EntNetworkElementView', r => r.id === 'dev-other', 'other');

  const builder = new ScenarioBuilder({ owner: 'C6', schemaCtx, rows, ledger, hooks });
  builder.claim('EntNetworkElementView', r => r.id === 'dev-owned', 'owned');

  builder.addMetricGap(owned, 'NetworkDeviceKPI', 1000, 2000);
  assert.deepEqual(hooks.metricGaps, [
    { owner: 'C6', ownerId: 'dev-owned', table: 'NetworkDeviceKPI', startMs: 1000, endMs: 2000 },
  ]);

  assert.throws(() => builder.addMetricGap(owned, 'NetworkDeviceKPI', 2000, 2000), /ordered millisecond window/);
  assert.throws(() => builder.addMetricGap(owned, 'NetworkDeviceKPI', 2000, 1000), /ordered millisecond window/);
  assert.throws(() => builder.addMetricGap(owned, 'NetworkDeviceKPI', 1000.5, 2000), /ordered millisecond window/);
  assert.throws(() => builder.addMetricGap(owned, 'NetworkDeviceKPI', '1000', 2000), /ordered millisecond window/);

  assert.throws(() => builder.addMetricGap({}, 'NetworkDeviceKPI', 1000, 2000), /valid ownerHandle identifier/);
  assert.throws(() => builder.addMetricGap({ id: '   ' }, 'NetworkDeviceKPI', 1000, 2000), /valid ownerHandle identifier/);
  assert.throws(() => builder.addMetricGap(null, 'NetworkDeviceKPI', 1000, 2000), /valid ownerHandle identifier/);

  assert.throws(() => builder.addMetricGap(owned, 'MissingKPI', 1000, 2000), /time-series KPI table/);
  assert.throws(() => builder.addMetricGap(owned, 'EntNetworkElementView', 1000, 2000), /time-series KPI table/);

  assert.throws(() => builder.addMetricGap(otherOwned, 'NetworkDeviceKPI', 1000, 2000), OwnershipConflictError);
  assert.throws(() => builder.addMetricGap(unclaimed, 'NetworkDeviceKPI', 1000, 2000), OwnershipConflictError);
  assert.throws(() => builder.addMetricGap({ id: 'dev-unregistered' }, 'NetworkDeviceKPI', 1000, 2000), OwnershipConflictError);
});

test('assertCounterexamples skips valid zero-minimum/boundary entries and rejects missing targets', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());

  const skipped = assertCounterexamples(
    db,
    questionsDir,
    '2026-11-25T00:00:00Z',
    [{
      id: 'C2',
      counterexamples: [
        { questionId: 'C2-010', checkIndex: 0, sql: 'INVALID SQL' },
        { questionId: 'C2-028', checkIndex: 0, sql: 'INVALID SQL' },
      ],
    }],
    ['C2'],
  );
  assert.equal(skipped, 0);

  assert.throws(
    () => assertCounterexamples(
      db,
      questionsDir,
      '2026-11-25T00:00:00Z',
      [{ id: 'C2', counterexamples: [{ questionId: 'C2-999', checkIndex: 0, sql: 'SELECT 1' }] }],
      ['C2'],
    ),
    /C2-999: missing coverage result for counterexample/,
  );

  assert.throws(
    () => assertCounterexamples(
      db,
      questionsDir,
      '2026-11-25T00:00:00Z',
      [{ id: 'C2', counterexamples: [{ questionId: 'C2-001', checkIndex: 99, sql: 'SELECT 1' }] }],
      ['C2'],
    ),
    /C2-001\[#99\]: missing witness check for counterexample/,
  );
});

test('registry validates dependencies, cycles, duplicates and topological resolution', () => {
  const baseline = { id: 'shared-baseline' };
  const vA = { id: 'A1', questionCount: 1, dependsOn: ['shared-baseline'] };
  const vB = { id: 'B1', questionCount: 1, dependsOn: ['A1'] };

  assert.equal(validateRegistry([vA, vB], baseline), true);
  assert.throws(() => validateRegistry([vA, vA], baseline), /Duplicate/);
  assert.throws(() => validateRegistry([{ id: 'X', questionCount: 1, dependsOn: ['MISSING'] }], baseline), /unknown module/);
  assert.throws(() => validateRegistry([
    { id: 'X', questionCount: 1, dependsOn: ['Y'] },
    { id: 'Y', questionCount: 1, dependsOn: ['X'] },
  ], baseline), /Cyclic dependency/);

  const resolved = resolveVolumes(['C6']);
  assert.equal(resolved.includeSharedBaseline, true);
  assert.deepEqual(resolved.volumes.map(v => v.id), ['C6']);
  assert.throws(() => resolveVolumes(['NONEXISTENT']), /Unknown exam volume/);
});

test('cross-domain exam witnesses resolve IDs and serials and rank the correct device', t => {
  const sql = createSqlHelpers('2026-11-25T02:00:00Z');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE T_CURRENT_ALARM (CSN INTEGER PRIMARY KEY, MEDN TEXT, MECATEGORY TEXT, TENANTID TEXT, SEVERITY INTEGER, OCCURUTC INTEGER)');
  const insert = db.prepare("INSERT INTO T_CURRENT_ALARM (MEDN, MECATEGORY, TENANTID, SEVERITY, OCCURUTC) VALUES (?,?,'tenant',?,?)");
  const withinYesterday = sql.end - sql.day;
  for (const domain of primaryDomains) {
    db.exec(`CREATE TABLE ${domain} (id TEXT PRIMARY KEY, projectId TEXT, sn TEXT UNIQUE, tenantId TEXT)`);
    db.prepare(`INSERT INTO ${domain} VALUES (?,?,?,?)`).run(domain, `${domain}-site`, `${domain}-sn`, 'tenant');
    insert.run(domain, alarmFamilies[domain], 1, withinYesterday);
    insert.run(`${domain}-sn`, alarmFamilies[domain], 1, withinYesterday);
    assert.equal(db.prepare(sql.alarm(domain)).all().length, alarmMednColumns[domain].length === 2 ? 2 : 1);
  }
  insert.run(NET, alarmFamilies[NET], 1, withinYesterday);
  insert.run(`${NET}-sn`, alarmFamilies[NET], 1, withinYesterday);
  insert.run(`${COL}-sn`, alarmFamilies[COL], 1, withinYesterday);
  for (let i = 0; i < 3; i++) {
    insert.run(PON, alarmFamilies[PON], 2, withinYesterday);
    insert.run(PON, alarmFamilies[PON], 1, sql.end);
    insert.run(PON, alarmFamilies[PON], 1, withinYesterday - 1);
  }

  const checks = new Map();
  for (const volume of resolveVolumes(['D2', 'D3', 'D4']).volumes) {
    volume.registerWitnesses({ add: (id, query) => checks.set(id, query), extra() {}, boundary() {} }, sql);
  }
  assert.deepEqual(db.prepare(checks.get('D3-015')).all().map(row => row.id), [COL]);
  assert.deepEqual(db.prepare(checks.get('D2-018')).all().map(row => row.projectId).sort(), primaryDomains.map(domain => `${domain}-site`).sort());
  assert.deepEqual(db.prepare(checks.get('D4-001')).all().map(row => row.id).sort(), [...primaryDomains].sort());
});

test('ScenarioBuilder synchronizes Storage/FC pairs on addDevice, claim and syncStorageFcPairs', () => {
  const ledger = new OwnershipLedger();
  const hooks = makeMockHooks();
  const commonCols = ['id', 'sn', 'name', 'ipAddress', 'tenantId', 'projectId', 'parentResId', 'totalCapacity'];
  const schemaCtx = {
    anchorMs: 1700000000000,
    storageFcCommonColumns: commonCols,
    tables: new Map([
      [STO, { fields: [...commonCols, 'deviceType', 'subClassName'].map(column => ({ column, is_key: column === 'id' })) }],
      [FC, { fields: [...commonCols, 'wwn'].map(column => ({ column, is_key: column === 'id' })) }],
    ]),
    primaryKey: () => 'id',
    createDefaultRow(table, index, overrides) {
      const base = {
        id: `${table}-${index + 1}`,
        sn: `${table}-SN-${index + 1}`,
        name: `${table}-name-${index + 1}`,
        ipAddress: `198.18.0.${index + 1}`,
        tenantId: 'T-0',
        projectId: 'S-0',
        parentResId: 'S-0',
        totalCapacity: 100,
      };
      if (table === FC) base.wwn = `wwn-${index + 1}`;
      return { ...base, ...overrides };
    },
    validateRow: (_t, r) => r,
  };
  const tier0Sto = {
    id: 'STO-T0-FC', sn: 'STO-SN-T0-FC', name: '存储交换机-01', ipAddress: '198.18.0.10',
    tenantId: 'T-0', projectId: 'S-0', parentResId: 'S-0', totalCapacity: null,
    deviceType: 'fcswitch', subClassName: FC,
  };
  const tier0Fc = {
    id: 'STO-T0-FC', sn: 'STO-SN-T0-FC', name: '存储交换机-01', ipAddress: '198.18.0.10',
    tenantId: 'T-0', projectId: 'S-0', parentResId: 'S-0', totalCapacity: null,
    wwn: 'wwn-t0',
  };
  const rows = new Map([[STO, [tier0Sto]], [FC, [tier0Fc]]]);

  const sharedBuilder = new ScenarioBuilder({ owner: 'shared-baseline', schemaCtx, rows, ledger, hooks });
  const beforeShared = ledger.snapshotNonOwned(rows, 'shared-baseline', schemaCtx.primaryKey);
  const claimedFc = sharedBuilder.claim(FC, tier0Fc, 'shared fc');
  claimedFc.ipAddress = '';
  sharedBuilder.syncStorageFcPairs();
  ledger.assertNoUnauthorizedMutations(rows, 'shared-baseline', beforeShared, schemaCtx.primaryKey);
  assert.equal(tier0Sto.ipAddress, '');
  assert.equal(ledger.getEntry(STO, 'STO-T0-FC')?.owner, 'shared-baseline');
  ledger.freezeOwner('shared-baseline');

  const c6Builder = new ScenarioBuilder({ owner: 'C6', schemaCtx, rows, ledger, hooks });
  assert.throws(() => c6Builder.claim(STO, r => r.id === 'STO-T0-FC', 'steal'), OwnershipConflictError);
  const beforeC6 = ledger.snapshotNonOwned(rows, 'C6', schemaCtx.primaryKey);
  const addedFc = c6Builder.addDevice(FC, 'new-fc', { tenantId: 'T-1', projectId: 'S-1', manufacturer: '' });
  assert.equal(addedFc.totalCapacity, null);
  assert.equal('deviceType' in addedFc, false);
  const pairedSto = rows.get(STO).find(r => r.id === addedFc.id);
  assert.equal(pairedSto.deviceType, 'fcswitch');
  assert.equal(pairedSto.subClassName, FC);
  assert.equal(pairedSto.sn, addedFc.sn);
  assert.equal(pairedSto.parentResId, 'S-1');
  addedFc.name = 'C6-改名FC';
  c6Builder.syncStorageFcPairs();
  ledger.assertNoUnauthorizedMutations(rows, 'C6', beforeC6, schemaCtx.primaryKey);
  assert.equal(pairedSto.name, 'C6-改名FC');

  addedFc.name = 'FC侧冲突';
  pairedSto.name = 'STO侧冲突';
  assert.throws(() => c6Builder.syncStorageFcPairs(), /Conflicting mutations/);
});

test('coverage.mjs enforces three-way inventory guard, prefix isolation and structured errors', () => {
  const tmpDir = makeTempDir('ic-cov-unit-');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE items (id TEXT PRIMARY KEY)');
    db.exec("INSERT INTO items VALUES ('a')");

    mkdirSync(join(tmpDir, 'V1'), { recursive: true });
    writeFileSync(join(tmpDir, 'V1', 'V1-001.md'), '## 任务\n检查项 1\n');

    const v1 = {
      id: 'V1',
      questionCount: 1,
      registerWitnesses(w) {
        w.add('V1-001', 'SELECT id FROM items');
      },
    };
    const ok = checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [v1] });
    assert.equal(ok.passed, true);
    assert.equal(ok.questions, 1);

    // 1. 新增未登记 .md 文件触发三方题量守卫失败
    writeFileSync(join(tmpDir, 'V1', 'V1-002.md'), '## 任务\n多余题\n');
    assert.throws(
      () => checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [v1] }),
      err => err instanceof ExamCoverageError && /inventory mismatch/i.test(err.message),
    );
    rmSync(join(tmpDir, 'V1', 'V1-002.md'));

    // 2. 题库下存在未登记在 registry 的目录触发失败
    mkdirSync(join(tmpDir, 'V2'), { recursive: true });
    writeFileSync(join(tmpDir, 'V2', 'V2-001.md'), '## 任务\n未登记卷\n');
    assert.throws(
      () => checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [v1] }),
      err => err instanceof ExamCoverageError && /Unregistered/.test(err.message),
    );
    rmSync(join(tmpDir, 'V2'), { recursive: true, force: true });

    // 3. 跨卷前缀注册被拦截
    const badPrefix = {
      id: 'V1',
      questionCount: 1,
      registerWitnesses(w) {
        w.add('V2-001', 'SELECT id FROM items');
      },
    };
    assert.throws(
      () => checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [badPrefix] }),
      /cannot register witness V2-001 outside prefix V1-/,
    );

    // 4. 结构化失败数组携带精确 id / checkIndex / rows / minimum
    const failing = {
      id: 'V1',
      questionCount: 1,
      registerWitnesses(w) {
        w.add('V1-001', 'SELECT id FROM items', 5);
      },
    };
    assert.throws(
      () => checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [failing] }),
      err => err instanceof ExamCoverageError
        && err.failures.length === 1
        && err.failures[0].id === 'V1-001'
        && err.failures[0].checkIndex === 0
        && err.failures[0].rows === 1
        && err.failures[0].minimum === 5,
    );
  } finally {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('coverage.mjs tables option runs only witnesses referencing the mutated tables', () => {
  const tmpDir = makeTempDir('ic-cov-tables-');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE items (id TEXT PRIMARY KEY)');
    db.exec("INSERT INTO items VALUES ('a')");
    db.exec('CREATE TABLE items_backup (id TEXT PRIMARY KEY)');
    db.exec("INSERT INTO items_backup VALUES ('b')");
    db.exec('CREATE TABLE other (id TEXT PRIMARY KEY)');

    mkdirSync(join(tmpDir, 'V1'), { recursive: true });
    writeFileSync(join(tmpDir, 'V1', 'V1-001.md'), '## 任务\n检查项 1\n');

    const v1 = {
      id: 'V1',
      questionCount: 1,
      registerWitnesses(w) {
        w.add('V1-001', 'SELECT id FROM ITEMS');          // check 0: 大小写不敏感命中 items
        w.extra('V1-001', 'SELECT id FROM items_backup'); // check 1: 词边界不把 items_backup 当 items
        w.extra('V1-001', 'SELECT id FROM other', 5);     // check 2: 不命中；other 为空，全量检查本会失败
      },
    };

    const pruned = checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [v1], tables: ['items'] });
    assert.equal(pruned.passed, true);
    const checks = pruned.results[0].checks;
    assert.equal(checks.length, 3);
    assert.equal(checks[0].rows, 1);
    assert.equal(checks[0].passed, true);
    assert.ok(!('skipped' in checks[0]));
    assert.equal(checks[1].skipped, true);
    assert.ok(!('rows' in checks[1]) && !('passed' in checks[1]));
    assert.equal(checks[2].skipped, true);

    // 不传 tables 时行为与全量检查一致：check 2 因 other 为空且 minimum=5 失败
    assert.throws(
      () => checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [v1] }),
      err => err instanceof ExamCoverageError
        && err.failures.length === 1
        && err.failures[0].id === 'V1-001'
        && err.failures[0].checkIndex === 2
        && err.failures[0].rows === 0
        && err.failures[0].minimum === 5,
    );

    // 空表集合视同未裁剪：零表名不构成跳过依据
    assert.throws(
      () => checkExamCoverage(db, tmpDir, { anchor: '2026-11-25T00:00:00Z', registry: [v1], tables: [] }),
      err => err instanceof ExamCoverageError && err.failures.some(f => f.checkIndex === 2),
    );
  } finally {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('mutationTargetTables parses write targets and bails out conservatively', () => {
  const setOf = sql => [...mutationTargetTables(sql)];

  // 各语句形态
  assert.deepEqual(setOf("UPDATE EntNetworkElementView SET sn='x' WHERE sn='y'"), ['EntNetworkElementView']);
  assert.deepEqual(setOf('DELETE FROM ServerDeviceKPI WHERE ts < 1'), ['ServerDeviceKPI']);
  assert.deepEqual(setOf('INSERT INTO V_SITE (SITE_ID, NAME) VALUES (1, 2)'), ['V_SITE']);
  assert.deepEqual(setOf('INSERT OR REPLACE INTO V_SITE VALUES (1, 2)'), ['V_SITE']);
  assert.deepEqual(setOf('INSERT OR IGNORE INTO V_SITE VALUES (1, 2)'), ['V_SITE']);
  assert.deepEqual(setOf('REPLACE INTO V_SITE VALUES (1, 2)'), ['V_SITE']);
  assert.deepEqual(setOf('UPDATE OR FAIL T_CURRENT_ALARM SET CLEARED=0'), ['T_CURRENT_ALARM']);
  assert.deepEqual(setOf('UPDATE or abort EntNetworkElementView SET sn=1'), ['EntNetworkElementView']);

  // 引号表名、引号转义与 schema 限定名
  assert.deepEqual(setOf('UPDATE "My Table" SET x=1'), ['My Table']);
  assert.deepEqual(setOf('UPDATE "We""ird" SET x=1'), ['We"ird']);
  assert.deepEqual(setOf('DELETE FROM [T 2]'), ['T 2']);
  assert.deepEqual(setOf('DELETE FROM `tick``quote`'), ['tick`quote']);
  assert.deepEqual(setOf('DELETE FROM main.T_CURRENT_ALARM'), ['T_CURRENT_ALARM']);

  // 多语句、字符串与注释中的内容不参与解析、结尾分号
  assert.deepEqual(
    setOf("UPDATE HuaweiStorageDevice SET a=1; UPDATE EntPonElement SET b=2 WHERE c='DELETE FROM T_CURRENT_ALARM' -- DELETE FROM V_SITE\n"),
    ['HuaweiStorageDevice', 'EntPonElement'],
  );
  assert.deepEqual(setOf('UPDATE T_CURRENT_ALARM SET a=1;'), ['T_CURRENT_ALARM']);

  // 应当返回空集合：未识别写操作、形态没把握
  for (const sql of [
    '',
    '   ',
    'CREATE TABLE t (x)',
    'DROP TABLE T_CURRENT_ALARM',
    'ALTER TABLE T_CURRENT_ALARM ADD COLUMN c',
    'PRAGMA journal_mode=DELETE',
    "ATTACH DATABASE 'x.sqlite' AS x",
    'SELECT id FROM T_CURRENT_ALARM',
    'BEGIN; UPDATE T_CURRENT_ALARM SET a=1; COMMIT',
    'TRUNCATE TABLE T_CURRENT_ALARM',
    'UPDATE /* 未闭合注释',
    "UPDATE T_CURRENT_ALARM SET a='未闭合",
  ]) {
    assert.equal(mutationTargetTables(sql).size, 0, `expected empty target set for: ${sql}`);
  }
});

test('D2-027 witness is not vacuously true just after local midnight and fails under its counterexample once sampled', t => {
  const db = new DatabaseSync(':memory:');
  const tmpDir = makeTempDir('ic-d2-027-');
  t.after(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  db.exec(`
    CREATE TABLE "${NET}" (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE EnterpriseNetworkLTP (id TEXT PRIMARY KEY, refParentNE TEXT);
    CREATE TABLE NetworkDeviceInterfaceKPI (resId TEXT, parentId TEXT, ts TEXT, ifOutBandRate REAL);
    INSERT INTO "${NET}" VALUES ('dev-d2-out', 'D2-流出设备-01');
    INSERT INTO EnterpriseNetworkLTP VALUES ('port-1', 'dev-d2-out'), ('port-2', 'dev-d2-out');
    INSERT INTO NetworkDeviceInterfaceKPI VALUES
      ('port-1', 'dev-d2-out', '2026-11-24T10:00:00.000Z', 99),
      ('port-2', 'dev-d2-out', '2026-11-24T10:00:00.000Z', 99),
      ('port-1', 'dev-d2-out', '2026-11-24T16:15:00.000Z', 99),
      ('port-2', 'dev-d2-out', '2026-11-24T16:15:00.000Z', 99);
  `);

  mkdirSync(join(tmpDir, 'D2'), { recursive: true });
  writeFileSync(join(tmpDir, 'D2', 'D2-027.md'), '## 任务\nD2-027\n');

  const ce27 = d2.counterexamples.find(c => c.questionId === 'D2-027');
  assert.ok(ce27, 'Expected D2-027 counterexample');

  function makeSingleD2Registry(anchor, timeZone) {
    let captured;
    const collector = {
      add(ids, sql, minimum = 1, note) {
        if (ids.split(' ').includes('D2-027')) captured = { kind: 'add', sql, minimum, note };
      },
      extra() {},
      boundary(id, reason) {
        if (id === 'D2-027') captured = { kind: 'boundary', reason };
      },
    };
    d2.registerWitnesses(collector, createSqlHelpers(anchor, timeZone));
    assert.ok(captured, 'Expected D2-027 witness registration');
    return [{
      id: 'D2',
      questionCount: 1,
      registerWitnesses(w) {
        if (captured.kind === 'boundary') w.boundary('D2-027', captured.reason);
        else w.add('D2-027', captured.sql, captured.minimum, captured.note);
      },
      counterexamples: [ce27],
    }];
  }

  // 当地 00:00：边界态，真实 D2 卷在 assertCounterexamples 中跳过 D2-027
  const atMidnight = makeSingleD2Registry('2026-11-24T16:00:00Z', 'Asia/Shanghai');
  const midnightReport = checkExamCoverage(db, tmpDir, { anchor: '2026-11-24T16:00:00Z', timeZone: 'Asia/Shanghai', registry: atMidnight });
  assert.equal(midnightReport.results[0].status, 'capability-boundary');
  assert.equal(assertCounterexamples(db, questionsDir, '2026-11-24T16:00:00Z', [{ id: 'D2', counterexamples: [ce27] }], ['D2'], 'Asia/Shanghai'), 0);

  // 当地 00:05（刚过零点且窗口内无采样）：见证返回 0 行（不再恒真），minimum=0，真实 D2 卷在 assertCounterexamples 中跳过 D2-027
  const justPast = makeSingleD2Registry('2026-11-24T16:05:00Z', 'Asia/Shanghai');
  const justPastReport = checkExamCoverage(db, tmpDir, { anchor: '2026-11-24T16:05:00Z', timeZone: 'Asia/Shanghai', registry: justPast });
  assert.equal(justPastReport.passed, true);
  assert.equal(justPastReport.results[0].checks[0].rows, 0);
  assert.equal(justPastReport.results[0].checks[0].minimum, 0);
  assert.equal(assertCounterexamples(db, questionsDir, '2026-11-24T16:05:00Z', [{ id: 'D2', counterexamples: [ce27] }], ['D2'], 'Asia/Shanghai'), 0);

  // 当地 00:30（窗口内已有 16:15Z 采样）：见证返回 1 行，minimum=1，且执行 D2-027 反例后必推倒见证
  const afterSample = makeSingleD2Registry('2026-11-24T16:30:00Z', 'Asia/Shanghai');
  const afterReport = checkExamCoverage(db, tmpDir, { anchor: '2026-11-24T16:30:00Z', timeZone: 'Asia/Shanghai', registry: afterSample });
  assert.equal(afterReport.passed, true);
  assert.equal(afterReport.results[0].checks[0].rows, 1);
  assert.equal(afterReport.results[0].checks[0].minimum, 1);
  db.exec(ce27.sql('2026-11-24T16:30:00Z', 'Asia/Shanghai'));
  assert.throws(
    () => checkExamCoverage(db, tmpDir, { anchor: '2026-11-24T16:30:00Z', timeZone: 'Asia/Shanghai', registry: afterSample }),
    err => err instanceof ExamCoverageError && err.failures.some(f => f.id === 'D2-027' && f.checkIndex === 0 && f.rows === 0 && f.minimum === 1),
  );
});
