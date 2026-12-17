import assert from 'node:assert/strict';
import { readFileSync, rmSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { generate, loadModel, validate } from '../data/ic/generate.mjs';
import { COL, FC, NET, PON, SRV, STO, alarmMednColumns, primaryDomains } from '../data/ic/engine/device-domains.mjs';
import { storageFcCommonColumns } from '../data/ic/engine/schema.mjs';
import { networkDeviceCategory, tenantPresentation } from '../data/ic/icloud-category-profiles.mjs';
import { createAvailability } from '../data/ic/icloud-availability.mjs';
import { hasValidationFailures } from '../data/ic/validate.mjs';
import { makeTempDir } from './support/temp-dir.mjs';

const model = loadModel();
let directory;
let first;
let db;

function assertRelationCoverage(manifest) {
  assert.ok(manifest.checks.relations.every(relation => relation.pairs > 0));
  assert.deepEqual(manifest.checks.relations.filter(relation=>relation.upperBoundExceeded), []);
}
const options = { seed: 20260926, resources: 12, days: 2, intervalMinutes: 60, anchor: '2026-10-03T12:00:00Z' };

before(() => {
  directory = makeTempDir('icloud-data-test-');
  first = generate({ ...options, output: join(directory, 'first') }, model);
  db = new DatabaseSync(join(directory, 'first/icloud.sqlite'));
});
after(() => {
  db?.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
});
beforeEach(() => db.exec('SAVEPOINT data_case'));
afterEach(() => db.exec('ROLLBACK TO data_case; RELEASE data_case'));

test('相同输入重现 manifest 和 SQLite 文件', () => {
  const second = generate({ ...options, output: join(directory, 'second') }, model);
  assert.deepEqual(first, second, 'Fixed inputs must reproduce the manifest and database hash');
  assert.deepEqual(readFileSync(join(directory, 'first/icloud.sqlite')), readFileSync(join(directory, 'second/icloud.sqlite')));
});

test('物理表、字段和关联符合源目录', () => {
  assert.equal(first.checks.relations.length, model.relations.length);
  assertRelationCoverage(first);
  assert.deepEqual(first.checks.emptyCarriers, []);
  assert.deepEqual(first.checks.invalidEnums, []);
  assert.deepEqual(first.checks.missingCpuSeries, []);
  assert.deepEqual(first.checks.alarmsWithoutCpuSamples, []);
  assert.ok(first.checks.unsupportedAlarmCpuResources.length > 2);
  assert.deepEqual(first.checks.missingAlarmDays, []);
  assert.deepEqual(first.checks.invalidAlarmProfiles, []);
  assert.deepEqual(first.checks.invalidResourceRoles, []);
  assert.equal(first.generation.alarmDays.length, 3, 'Both partial UTC boundary days need alarms');
  assert.ok(first.generation.alarmDays.every(day => day.alarms >= 6));
  assert.ok(first.tables.T_CURRENT_ALARM > options.resources * options.days);
  const catalog = JSON.parse(readFileSync(process.env.IC_SOURCE_CATALOG));
  assert.equal(first.columns, catalog.datasets.reduce((sum, dataset) => sum + dataset.fields.length, 0));
  const physicalTables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name")
    .all().map(row => row.name);
  assert.deepEqual(physicalTables, catalog.datasets.map(dataset => dataset.table).sort());
  assert.deepEqual(physicalTables, Object.keys(first.tables).sort());
  for (const dataset of catalog.datasets) {
    assert.deepEqual(db.prepare(`PRAGMA table_info("${dataset.table}")`).all().map(field => field.name).sort(), dataset.fields.map(field => field.name).sort());
  }
});

test('命名站点、地址与设备角色', () => {
  assert.equal(first.generation.namedSiteProfile,'named-business-sites/v1');
  const named=first.generation.namedSites;
  assert.equal(named.tenant.name,'江州市澄川精密制造有限公司');
  assert.deepEqual(named.sites.map(s=>s.name),['江州总部','江州智造园区','江州智造园区东区','江州高新园区']);
  const companySites=db.prepare(`SELECT s.NAME FROM V_SITE s JOIN V_TENANT t ON s.TENANT_ID=t.REL_TENANT_ID
    WHERE t.TENANT_NAME=? AND s.NAME='江州总部'`).all(named.tenant.name);
  assert.equal(companySites.length,1);
  const routerSites=db.prepare(`SELECT s.NAME,count(DISTINCT d.id) n FROM EntNetworkElementView d JOIN V_SITE s ON d.projectId=s.SITE_ID
    WHERE s.NAME LIKE '江州智造园区%' AND d.classification IN ('ne.category.router','AR') GROUP BY s.NAME`).all();
  assert.equal(routerSites.length,2,'Prefix grouping must contain two router populations');
  assert(db.prepare(`SELECT count(*) n FROM T_CURRENT_ALARM a JOIN EntNetworkElementView d ON a.MEDN=d.id
    JOIN V_SITE s ON s.SITE_ID=d.projectId WHERE s.NAME='江州智造园区' AND d.classification IN ('ne.category.switch','LSW')`).get().n>0);
  const hightech=db.prepare(`SELECT sum(d.ipAddress LIKE '10.%') matching,sum(d.ipAddress NOT LIKE '10.%') contrast FROM EntNetworkElementView d
    JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE s.NAME='江州高新园区'`).get();
  assert(hightech.matching>0 && hightech.contrast>0,'The subnet filter must distinguish devices within the named site');
  assert(db.prepare(`SELECT count(*) n FROM EntNetworkElementView d JOIN V_SITE s ON d.projectId=s.SITE_ID
    WHERE s.NAME!='江州高新园区' AND d.ipAddress LIKE '10.%'`).get().n>0,'The site filter must distinguish devices in the same subnet');
  assert(db.prepare(`SELECT count(*) n FROM NetworkDeviceKPI k JOIN EntNetworkElementView d ON k.resId=d.id
    JOIN V_SITE s ON d.projectId=s.SITE_ID WHERE s.NAME='江州高新园区' AND d.ipAddress LIKE '10.%'`).get().n>1);
  const ping=db.prepare('SELECT min(nePingRespTime) lo,max(nePingRespTime) hi,count(DISTINCT nePingRespTime) n FROM PonDeviceKPI').get();
  assert(ping.lo>0 && ping.hi>ping.lo+30 && ping.n>10,'Ping samples vary across resources and time');
  const apStations=db.prepare('SELECT min(hwCurrAssStationCount) lo,max(hwCurrAssStationCount) hi FROM NetworkAPKPI').get();
  assert(apStations.lo>=0 && apStations.hi-apStations.lo>5);
  assert.equal(db.prepare(`SELECT count(*) n FROM EnterpriseOpticalModule m LEFT JOIN V_TENANT t ON m.tenantId=t.REL_TENANT_ID WHERE m.id IS NULL OR t.REL_TENANT_ID IS NULL`).get().n,0);
  assert.equal(db.prepare(`SELECT count(*) n FROM StorageHardDriveKPI k LEFT JOIN SYS_StorageDisk d ON k.resId=d.id WHERE d.id IS NULL`).get().n,0);
  const frequency=db.prepare('SELECT sum(frequency=-1) sentinel,sum(frequency IS NULL) missing,sum(frequency>0) valid FROM PhysicalServerProcessor').get();
  assert(frequency.sentinel>0 && frequency.missing>0 && frequency.valid>0);
  assert.deepEqual(db.prepare('PRAGMA index_info("grain_PonDeviceOnuKPI")').all().map(x=>x.name),['resId','tenantId','ts']);
  const apCount = db.prepare("SELECT count(*) n FROM EntNetworkElementView WHERE classification IN ('ne.category.fatap','AP')").get().n;
  for (const [table, perAp] of [['NetworkAPKPI', 1], ['NetworkApRadioKPI', 2], ['NetworkApRadioSsidKPI', 3]]) {
    assert.equal(db.prepare(`SELECT count(DISTINCT resId) n FROM ${table}`).get().n, apCount * perAp);
  }
  const oltCount = db.prepare("SELECT count(*) n FROM EntPonElement WHERE classification='ne.category.olt'").get().n;
  assert.equal(db.prepare('SELECT count(DISTINCT resId) n FROM PonDevicePonPortKPI').get().n, oltCount * 4);
});

test('OLT 不可达比率具有独立的小时采样', () => {
  const samples = db.prepare(`SELECT count(*) total,count(k.neContrlableRate) nonNull,
    count(DISTINCT k.resId) devices,count(DISTINCT k.neContrlableRate) valueCount,count(DISTINCT k.ts) timestampCount,
    min(k.neContrlableRate) lo,max(k.neContrlableRate) hi
    FROM PonDeviceKPI k JOIN EntPonElement d ON k.resId=d.id
    WHERE d.classification='ne.category.olt'`).get();
  assert.ok(samples.nonNull>0,'OLT unreachable-rate samples must be populated');
  assert.ok(samples.valueCount>=2 && samples.timestampCount>=2,
    'OLT unreachable-rate samples must have distinct values across hourly samples');
  assert.ok(samples.lo>=0 && samples.hi<=100,'OLT unreachable rate uses a 0..100 percentage scale');
});

test('校验器识别越界指标与错误归属', () => {
  const metricTables = ['NetworkDeviceKPI', 'StorageDeviceKPI', 'PonDeviceKPI'];
  db.exec('UPDATE NetworkDeviceKPI SET cpuUsage=101 WHERE rowid=1');
  db.exec('UPDATE StorageDeviceKPI SET memoryusage=101 WHERE rowid=1');
  db.exec('UPDATE PonDeviceKPI SET neContrlableRate=101 WHERE rowid=1');
  const roleMutations = [
    ['NetworkApRadioSsidKPI', "parentId=(SELECT id FROM EntNetworkElementView WHERE classification NOT IN ('ne.category.fatap','AP') LIMIT 1)"],
    ['NetworkApRadioKPI', "tenantId='unrelated-tenant'"],
    ['NetworkAPKPI', "resId=(SELECT id FROM EntNetworkElementView WHERE classification NOT IN ('ne.category.fatap','AP') LIMIT 1)"],
    ['PonDevicePonPortKPI', "parentId=(SELECT id FROM EntPonElement WHERE classification='ne.category.pon.spl' LIMIT 1)"],
  ];
  for (const [table, mutation] of roleMutations) {
    db.exec(`UPDATE ${table} SET ${mutation} WHERE rowid=1`);
  }

  const checks = validate(db, model, first.tables);
  for (const table of metricTables) {
    assert.ok(checks.invalidMetricScenarios.some(item => item.table === table), table);
  }
  for (const [table] of roleMutations) {
    assert.ok(checks.invalidResourceRoles.some(item => item.table === table), table);
  }
});

test('存储容量、FC 子集双射与告警字段一致', () => {
  const storageArraysCount = db.prepare(`SELECT count(*) n FROM "${STO}" WHERE deviceType='storage'`).get().n;
  const range = db.prepare(`SELECT min(usedCapacityRate) lo, max(usedCapacityRate) hi,
    count(DISTINCT usedCapacityRate) n FROM "${STO}" WHERE deviceType='storage'`).get();
  assert.ok(range.lo >= 0.1 && range.hi <= 0.9, `${STO}: capacity utilization is a fraction`);
  assert.equal(range.n, storageArraysCount);
  assert.equal(db.prepare(`SELECT count(*) n FROM "${STO}" WHERE deviceType='storage' AND (totalCapacity IS NULL OR totalCapacity<=0
    OR usedCapacity IS NULL OR usedCapacity<0 OR unUsedCapacity IS NULL OR unUsedCapacity<0
    OR abs(totalCapacity-usedCapacity-unUsedCapacity)>0.001
    OR usedCapacity>totalStoragePoolCapacity OR abs(usedCapacityRate-usedCapacity/totalCapacity)>0.000001)`).get().n, 0);

  db.exec('SAVEPOINT invalid_capacity_ratio');
  try {
    db.exec(`UPDATE "${STO}" SET usedCapacityRate=50 WHERE deviceType='storage' AND rowid=(SELECT min(rowid) FROM "${STO}" WHERE deviceType='storage')`);
    const checks = validate(db, model, first.tables);
    assert.ok(checks.invalidMetricScenarios.some(item => item.table === STO && item.invalid === 1),
      `${STO}: validator rejects percentage-scale capacity utilization`);
  } finally {
    db.exec('ROLLBACK TO invalid_capacity_ratio; RELEASE invalid_capacity_ratio');
  }

  // STO[fcswitch] 与 FC 1:1 双射、24 个公共列一致且 5 个容量列均为 NULL
  const commonCols = storageFcCommonColumns(model);
  assert.equal(commonCols.length, 24);
  const stoFcRows = db.prepare(`SELECT * FROM "${STO}" WHERE deviceType='fcswitch' ORDER BY id`).all();
  const fcRows = db.prepare(`SELECT * FROM "${FC}" ORDER BY id`).all();
  assert.ok(fcRows.length >= 3 && fcRows.length < options.resources);
  assert.deepEqual(fcRows.map(r => r.id), stoFcRows.map(r => r.id));
  const capacityCols = ['totalCapacity', 'totalStoragePoolCapacity', 'usedCapacity', 'unUsedCapacity', 'usedCapacityRate'];
  for (let i = 0; i < fcRows.length; i++) {
    assert.equal(stoFcRows[i].subClassName, FC);
    assert.equal('deviceType' in fcRows[i], false);
    assert.equal('subClassName' in fcRows[i], false);
    for (const col of commonCols) {
      assert.equal(fcRows[i][col], stoFcRows[i][col], `Common column mismatch on ${fcRows[i].id}.${col}`);
    }
    for (const col of capacityCols) {
      assert.equal(stoFcRows[i][col], null);
      assert.equal(fcRows[i][col], null);
    }
  }

  // FC 交换机告警归属 HuaweiStorageDevice，且绝不触发存储池告警
  const fcAlarms = db.prepare(`SELECT a.CSN, a.MECATEGORY, a.METYPE, a.ALARMNAME
    FROM T_CURRENT_ALARM a JOIN "${FC}" f ON a.MEDN=f.id`).all();
  assert.ok(fcAlarms.length > 0, 'Small fixture must still generate FC switch alarms');
  assert.ok(fcAlarms.every(a => a.MECATEGORY === 'HuaweiStorageDevice' && ['FcSwitch', FC].includes(a.METYPE)));
  assert.equal(fcAlarms.some(a => a.ALARMNAME.startsWith('存储')), false);

  // 破坏公共列一致性或制造孤立行时 validate.mjs 能精确拦截
  db.exec('SAVEPOINT invalid_fc_subset_mismatch');
  try {
    db.exec(`UPDATE "${FC}" SET name='Tampered-FC' WHERE rowid=1`);
    const checks = validate(db, model, first.tables);
    assert.ok(checks.invalidStorageFcSubset.some(item => item.reason === 'common-column-mismatch' && item.column === 'name'));
    assert.equal(hasValidationFailures(checks), true);
  } finally {
    db.exec('ROLLBACK TO invalid_fc_subset_mismatch; RELEASE invalid_fc_subset_mismatch');
  }

  db.exec('SAVEPOINT invalid_fc_subset_orphan');
  try {
    const fcId = fcRows[0].id;
    db.prepare(`DELETE FROM "${STO}" WHERE id=?`).run(fcId);
    const modifiedCounts = { ...first.tables, [STO]: first.tables[STO] - 1 };
    const checks = validate(db, model, modifiedCounts);
    assert.ok(checks.invalidStorageFcSubset.some(item => item.id === fcId && item.reason === 'orphan-fc-row'));
    assert.equal(hasValidationFailures(checks), true);
  } finally {
    db.exec('ROLLBACK TO invalid_fc_subset_orphan; RELEASE invalid_fc_subset_orphan');
  }

  assert.equal(db.prepare("SELECT count(DISTINCT SEVERITY) n FROM T_CURRENT_ALARM").get().n, 4);
  assert.ok(db.prepare("SELECT count(*) n FROM T_CURRENT_ALARM WHERE ALARMNAME='CPU 利用率过高'").get().n > 0);
  assert.equal(db.prepare("SELECT count(*) n FROM T_CURRENT_ALARM WHERE METYPE LIKE 'METYPE-%' OR MOI LIKE 'MOI-%'").get().n, 0);
  assert.equal(db.prepare(`SELECT count(*) n FROM T_CURRENT_ALARM a WHERE a.MOI!=''
    AND NOT EXISTS (SELECT 1 FROM EnterpriseNetworkLTP p WHERE p.refParentNE=a.MEDN AND a.MOI='Port ID='||p.portIndex)`).get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM T_CURRENT_ALARM WHERE (METYPE IN ('Printer','UPS') OR MECATEGORY='CollaborationElement') AND ALARMNAME IN ('CPU 利用率过高','内存使用率过高')").get().n, 0);
  db.exec('SAVEPOINT invalid_alarm_profile');
  try {
    db.exec("UPDATE T_CURRENT_ALARM SET METYPE='METYPE-1', MOI='Port ID=999' WHERE CSN=1");
    assert.ok(validate(db, model, first.tables).invalidAlarmProfiles.includes(1));
  } finally {
    db.exec('ROLLBACK TO invalid_alarm_profile; RELEASE invalid_alarm_profile');
  }
});

test('设备展示、在线状态与 KPI 波形', () => {
  const classes = model.dimensions.find(d=>d.dataset==='network_device'&&d.id==='device_class').values;
  for (const member of classes) for (const wire of member.wires) assert.equal(networkDeviceCategory(Object.values(wire)[0],classes).id,member.id);
  const devices = db.prepare('SELECT id,name,alias,manufacturer,productName,typeId,classification FROM EntNetworkElementView').all();
  const availability = createAvailability(options.seed);
  for (const row of db.prepare(`SELECT k.resId,k.ts,k.onlineRate,d.classification
    FROM DeviceOnlineKPI k JOIN EntNetworkElementView d ON d.id=k.resId`).all()) {
    const expected = availability.rate({id:row.resId,classification:row.classification},Date.parse(row.ts),options.intervalMinutes*60000);
    assert.equal(row.onlineRate,Number(expected.toFixed(3)), 'KPI uses actual timestamp and physical device events');
  }
  for (const row of db.prepare('SELECT id,classification,unifiedStatus FROM EntNetworkElementView').all()) {
    assert.equal(row.unifiedStatus,availability.rate(row,Date.parse(options.anchor)-1,1)===0?'1':'0', 'Current state shares KPI outage events');
  }

  for (const device of devices) {
    const cls=networkDeviceCategory(device.classification,classes);
    assert.ok(device.name.startsWith(cls.label+'-'));
    assert.equal(device.alias,device.name);
    assert.equal(device.typeId,cls.id);
    assert.ok(device.productName.startsWith(device.manufacturer+'-'+cls.label+'-'));
  }
  // NetworkDeviceKPI 仅反规范化 deviceName（classification 列已移除）；DeviceOnlineKPI 无名称/分类反规范化列
  assert.equal(db.prepare(`SELECT count(*) n FROM NetworkDeviceKPI k JOIN EntNetworkElementView d ON k.resId=d.id WHERE k.deviceName!=d.name`).get().n,0);
  assert.equal(db.prepare(`SELECT count(*) n FROM T_CURRENT_ALARM a JOIN EntNetworkElementView d ON a.MEDN=d.id
    WHERE a.MENAME!=d.name OR a.MECATEGORY!='NetworkElement' OR a.PRODUCTNAME!=d.productName`).get().n,0);
  const traffic = db.prepare(`SELECT avg(CASE WHEN substr(ts,12,2)='06' THEN ifHCInOctetsSpeed END) busy,
    avg(CASE WHEN substr(ts,12,2)='18' THEN ifHCInOctetsSpeed END) quiet FROM NetworkDeviceInterfaceKPI`).get();
  assert.ok(traffic.busy > traffic.quiet * 1.5, 'Business-hour traffic should exceed night traffic');
});

test('采样窗口、粒度与跨表资源关联', () => {
  const sampleCount = db.prepare('SELECT count(*) n FROM NetworkDeviceKPI WHERE ts >= ? AND ts < ?').get(first.window.start, first.window.endExclusive).n;
  assert.ok(sampleCount > 12 * 48 * 0.9 && sampleCount < 12 * 48);
  assert.ok(db.prepare('SELECT DISTINCT count(*) n FROM NetworkDeviceKPI GROUP BY resId').all().length > 1);
  assert.ok(db.prepare("SELECT count(*) n FROM NetworkDeviceKPI WHERE substr(ts,15,9)!='00:00.000'").get().n > 0);
  assert.equal(db.prepare('SELECT count(*) n FROM NetworkDeviceKPI WHERE cpuUsage=100').get().n, 0);
  const ports = db.prepare('SELECT refParentNE,count(*) n FROM EnterpriseNetworkLTP GROUP BY refParentNE').all();
  assert.equal(ports.length, options.resources);
  assert.ok(ports.every(row=>row.n===4));
  assert.equal(db.prepare(`SELECT count(*) n FROM NetworkDeviceInterfaceKPI k JOIN EnterpriseNetworkLTP p ON k.resId=p.id
    WHERE k.parentId!=p.refParentNE OR k.interfaceName!=p.name OR k.tenantId!=p.tenantId`).get().n, 0);
  assert.ok(db.prepare(`SELECT count(*) n FROM EntPonElement WHERE classification='ne.category.pon.onu'`).get().n
    > db.prepare(`SELECT count(*) n FROM EntPonElement WHERE classification='ne.category.olt'`).get().n);
  const assetUnion = primaryDomains
    .flatMap(t => [`SELECT id FROM "${t}"`, `SELECT sn FROM "${t}"`]).join(' UNION ALL ');
  assert.equal(db.prepare(`SELECT count(*) n FROM T_CURRENT_ALARM a WHERE a.MEDN IS NOT NULL AND NOT EXISTS (SELECT 1 FROM (${assetUnion}) d WHERE d.id=a.MEDN)`).get().n, 0);
  assert.equal(db.prepare('SELECT max(ts) t FROM NetworkDeviceKPI').get().t, '2026-10-03T11:00:00.000Z');
  const fcCount = db.prepare(`SELECT count(*) n FROM "${FC}"`).get().n;
  for (const [family, expectedCount] of [[STO, options.resources], [FC, fcCount]]) {
    const populations = db.prepare(`SELECT d.id, count(k.ts) n FROM "${family}" d LEFT JOIN StorageDeviceKPI k ON k.resId=d.id GROUP BY d.id`).all();
    assert.equal(populations.length, expectedCount);
    assert.ok(populations.every(row => row.n >= 43 && row.n <= 48), `${family}: every resource needs a populated series with bounded missing observations`);
  }
  assert.ok(db.prepare('SELECT avg(cpuUsage) value FROM NetworkDeviceKPI WHERE resId=? AND ts<?').get('EntNetworkElementView-0001', '2026-10-02T12:00:00.000Z').value
    < db.prepare('SELECT avg(cpuUsage) value FROM NetworkDeviceKPI WHERE resId=? AND ts>=?').get('EntNetworkElementView-0001', '2026-10-02T12:00:00.000Z').value);
  assert.throws(() => db.exec('INSERT INTO NetworkDeviceKPI SELECT * FROM NetworkDeviceKPI LIMIT 1'), /UNIQUE/);
  const server = db.prepare('SELECT min(peakPower-averagePower) gap, max(systemPower) peak FROM ServerDeviceKPI').get();
  assert.ok(server.gap > 0 && server.peak > 1000);
  assert.ok(db.prepare('SELECT max(avgreadiosize) peak FROM StorageHardDriveKPI').get().peak > 500);
  assert.ok(db.prepare('SELECT max(cpuusage) peak FROM StorageDeviceKPI').get().peak > 90);
  assert.equal(db.prepare('SELECT count(*) n FROM T_CURRENT_ALARM WHERE ARRIVEUTC>=? OR ACKUTC>=? OR CLEARUTC>=?').get(...Array(3).fill(Date.parse(options.anchor))).n, 0);
  const indexes = db.prepare("SELECT name FROM pragma_index_list('StorageDeviceKPI')").all();
  assert.ok(indexes.some(({ name }) => db.prepare(`PRAGMA index_info("${name}")`).all().map(row => row.name).join(',') === 'resId,ts'));
});

test('拒绝非法请求并回收失败产物', () => {
  assert.throws(() => generate({ ...options, output: join(directory, 'first') }, model), /already exists/);
  assert.throws(() => generate({ ...options, anchor: '2026-02-30T12:00:00Z', output: join(directory, 'bad') }, model), /valid UTC/);
  assert.equal(existsSync(join(directory, 'bad')), false);
  assert.throws(() => generate({ ...options, timeZone: 'Not/A_Time_Zone', output: join(directory, 'bad-tz') }, model), /Invalid IANA time zone/);
  assert.equal(existsSync(join(directory, 'bad-tz')), false);
  const broken = structuredClone(model);
  broken.datasets.find(dataset => dataset.table === 'NetworkDeviceKPI').dataset = {grain:['ts']};
  assert.throws(() => generate({ ...options, output: join(directory, 'failed') }, broken), /UNIQUE/);
  assert.equal(existsSync(join(directory, 'failed')), false, 'Failed build must not publish output');
  assert.throws(() => generate({ ...options, storageGapHours: 48, output: join(directory, 'invalid-gap') }, model), /storageGapHours/);
  assert.throws(() => generate({ ...options, alarmsPerResourcePerDay: 0, output: join(directory, 'invalid-alarm-rate') }, model), /alarmsPerResourcePerDay/);
});

test('存储缺口与毫秒锚点', () => {
  const gaps = generate({ ...options, anchor: '2026-10-03T12:00:00.123Z', storageGapHours: 5, output: join(directory, 'gaps') }, model);
  assert.equal(gaps.generation.seriesGaps.length, 2);
  const gapDb = new DatabaseSync(join(directory, 'gaps/icloud.sqlite'));
  try {
    const timestamps = gapDb.prepare('SELECT ts FROM NetworkDeviceKPI ORDER BY ts').all().map(row => row.ts);
    assert.ok(timestamps.every(ts => /\.\d{3}Z$/.test(ts)), 'KPI timestamps have millisecond precision');
    assert.ok(timestamps.some(ts => ts.endsWith('.123Z')), 'Sampling preserves the fractional anchor');
    assert.deepEqual(timestamps, [...timestamps].sort((a, b) => Date.parse(a) - Date.parse(b)));
    for (const gap of gaps.generation.seriesGaps) {
      assert.equal(gapDb.prepare('SELECT count(*) n FROM StorageDeviceKPI WHERE resId=? AND ts>=?').get(gap.resId, gap.endExclusive).n, 0);
      assert.ok(gapDb.prepare('SELECT count(*) n FROM StorageDeviceKPI WHERE resId=?').get(gap.resId).n <= 43);
    }
    assert.deepEqual(gaps.checks.missingCpuSeries, []);
    assert.deepEqual(gaps.checks.alarmsWithoutCpuSamples, []);
  } finally { gapDb.close(); }
});

test('月度样本的租户、光路和告警分布', () => {
  const categorized = generate({ ...options, resources: 36, days: 30, intervalMinutes: 1440, anchor: '2026-10-03T00:00:00Z', output: join(directory, 'categories') }, model);
  const categoryDb = new DatabaseSync(join(directory, 'categories/icloud.sqlite'));
  try {
    for (const [table, column, maximum] of [
      ['EntNetworkElementView','manufacturer',4],
      ['EntNetworkElementView','version',3], ['EntNetworkElementView','language',2],
      ['EntNetworkElementView','timeZone',1], ['EntNetworkElementView','location',4],
      ['PhysicalServerView','manufacturer',3], ['PhysicalServerView','assetManager',3],
      ['PhysicalServerView','biosVersion',3], ['EntTerminalElement','vendor',4],
      ['EntTerminalElement','model',12], ['EntTerminalElement','osName',4],
      ['EntTerminalElement','vlanId',4],
    ]) {
      const stats = categoryDb.prepare(`SELECT count(DISTINCT "${column}") n FROM "${table}"`).get();
      assert.ok(stats.n <= maximum, `${table}.${column}: bounded category population`);
      assert.equal(categoryDb.prepare(`SELECT count(*) n FROM "${table}" WHERE "${column}" GLOB ?`).get(`${column}-[0-9]*`).n,0);
    }
    const tenantRows = categoryDb.prepare('SELECT REL_TENANT_ID FROM V_TENANT ORDER BY REL_TENANT_ID').all();
    const opticalGroups = categoryDb.prepare(`SELECT p.parentOltResId olt, avg(k.onuHwOpticsRxPower) rx,
      avg(k.onuHwOpticsTxPower) tx, count(DISTINCT k.resId) onus
      FROM PonDeviceOnuKPI k JOIN EntPonElement p ON p.id=k.resId GROUP BY p.parentOltResId`).all();
    assert.equal(opticalGroups.length,4);
    assert.ok(Math.max(...opticalGroups.map(g=>g.rx))-Math.min(...opticalGroups.map(g=>g.rx))>2,
      'Stable OLT differences survive ONU and time aggregation');
    assert.ok(Math.max(...opticalGroups.map(g=>g.tx))-Math.min(...opticalGroups.map(g=>g.tx))<1,
      'Transmit power is not shifted by receive-path attenuation');
    assert.ok(opticalGroups.every(g=>g.onus>1));
    const opticalRange=categoryDb.prepare(`SELECT min(onuHwOpticsRxPower) lo,max(onuHwOpticsRxPower) hi,
      min(onuHwOpticsTxPower) txLo,max(onuHwOpticsTxPower) txHi FROM PonDeviceOnuKPI`).get();
    assert.ok(opticalRange.lo>-32 && opticalRange.hi<-10 && opticalRange.txLo>0 && opticalRange.txHi<4);
    const withinOlt=categoryDb.prepare(`SELECT parentId, max(rx)-min(rx) spread FROM
      (SELECT parentId,resId,avg(onuHwOpticsRxPower) rx FROM PonDeviceOnuKPI GROUP BY parentId,resId)
      GROUP BY parentId`).all();
    assert.ok(withinOlt.every(g=>g.spread>0.2),'ONUs retain individual differences inside each OLT');
    assert.equal(tenantRows.length,12);
    for (const [index, tenant] of categoryDb.prepare('SELECT TENANT_NAME FROM V_TENANT ORDER BY REL_TENANT_ID').all().entries()) {
      assert.deepEqual({...tenant},{TENANT_NAME:tenantPresentation(index).name});
    }
    assert.ok(categoryDb.prepare('SELECT count(DISTINCT ALARMNAME) n FROM T_CURRENT_ALARM').get().n > 50,
      'A month of alarms covers dozens of meaningful scenarios');
    const totals = categorized.generation.tenantDistribution.tiers.map(tier => {
      const ids = tenantRows.slice(tier.tenantStart,tier.tenantStart+tier.tenants).map(row=>row.REL_TENANT_ID);
      return categoryDb.prepare(`SELECT count(*) n FROM EntNetworkElementView WHERE tenantId IN (${ids.map(()=>'?').join(',')})`).get(...ids).n;
    });
    assert.deepEqual(totals,[22,11,3]);
    for (const [table,tenantCol,siteCol] of [
      ['EntNetworkElementView','tenantId','projectId'], ['PhysicalServerView','tenantId','projectId'],
      ['EntPonElement','tenantId','projectId'], ['EntTerminalElement','tenantId','siteId'],
    ]) {
      assert.equal(categoryDb.prepare(`SELECT count(*) n FROM "${table}" d LEFT JOIN V_TENANT t ON t.REL_TENANT_ID=d."${tenantCol}" WHERE t.REL_TENANT_ID IS NULL`).get().n,0);
      assert.equal(categoryDb.prepare(`SELECT count(*) n FROM "${table}" d JOIN V_SITE s ON s.SITE_ID=d."${siteCol}" WHERE d."${tenantCol}"!=s.TENANT_ID`).get().n,0);
    }
    for (const [child,parent,key] of [['PhysicalServerFan','PhysicalServerView','parentResId'],['EnterpriseNetworkLTP','EntNetworkElementView','refParentNE']]) {
      assert.equal(categoryDb.prepare(`SELECT count(*) n FROM "${child}" c JOIN "${parent}" p ON c."${key}"=p.id WHERE c.tenantId!=p.tenantId`).get().n,0);
    }
    assert.equal(categoryDb.prepare(`SELECT count(*) n FROM T_CURRENT_ALARM a JOIN PhysicalServerView d ON a.MEDN=d.id WHERE a.TENANTID!=d.tenantId`).get().n,0);
    assert.equal(categoryDb.prepare(`SELECT count(*) n FROM ServerDeviceKPI k JOIN PhysicalServerView d ON k.resId=d.id WHERE k.tenantId!=d.tenantId`).get().n,0);
    const severityCounts = categoryDb.prepare('SELECT SEVERITY level,count(*) n FROM T_CURRENT_ALARM GROUP BY SEVERITY ORDER BY SEVERITY').all();
    const totalAlarms = severityCounts.reduce((sum,row)=>sum+row.n,0);
    assert.equal(severityCounts.length,4);
    for (const {level,n} of severityCounts) assert.ok(Math.abs(n/totalAlarms-[0.10,0.18,0.32,0.40][level-1])<0.03,
      `Severity ${level} follows the configured population weight`);
    assert.equal(categoryDb.prepare('SELECT count(DISTINCT id) n FROM EntNetworkElementView').get().n,36);
    assert.equal(categoryDb.prepare('SELECT count(DISTINCT sn) n FROM EntNetworkElementView').get().n,36);
    assert.equal(categoryDb.prepare("SELECT count(*) n FROM PhysicalServerView WHERE productName NOT LIKE manufacturer || '-%'").get().n,0);
    assert.equal(categoryDb.prepare(`SELECT count(*) n FROM T_CURRENT_ALARM a JOIN PhysicalServerView d ON a.MEDN=d.id
      WHERE a.PRODUCTNAME!=d.productName`).get().n,0);
    const vendorCounts = categoryDb.prepare('SELECT count(*) n FROM EntNetworkElementView GROUP BY manufacturer').all().map(x=>x.n);
    assert.ok(Math.max(...vendorCounts) > Math.min(...vendorCounts)*2, 'Vendors have a common population and a long tail');
    assert.ok(categoryDb.prepare("SELECT count(*) n FROM EntNetworkElementView WHERE unifiedStatus='0'").get().n >= 25, 'Most devices are online');
    assert.ok(categoryDb.prepare('SELECT count(DISTINCT version) n FROM EntNetworkElementView GROUP BY manufacturer HAVING n>1').all().length>0,
      'Manufacturers do not determine firmware version one-to-one');
    assertRelationCoverage(categorized);
  } finally { categoryDb.close(); }
});

test('缺失告警日期能定位到具体日期', () => {
  const deletedDay = first.generation.alarmDays[0].day;
  db.prepare("DELETE FROM T_CURRENT_ALARM WHERE date(OCCURUTC/1000,'unixepoch')=?").run(deletedDay);
  const dayCounts = {...first.tables, T_CURRENT_ALARM: db.prepare('SELECT count(*) n FROM T_CURRENT_ALARM').get().n};
  const missingDay = validate(db, model, dayCounts, { anchor: options.anchor, start: first.window.start });
  assert.deepEqual(missingDay.missingAlarmDays, [deletedDay]);
});

test('校验器识别时间格式和非法枚举', () => {
  db.exec("UPDATE NetworkDeviceKPI SET ts='2026-10-01 12:00:00' WHERE rowid=1; UPDATE EntNetworkElementView SET classification='invalid' WHERE rowid=1");
  const invalid = validate(db, model, first.tables);
  assert.ok(invalid.invalidTimes.length > 0);
  assert.ok(invalid.invalidEnums.length > 0);
});

test('告警仅能用模型定义的设备标识关联', () => {
  const updateMedn = db.prepare('UPDATE T_CURRENT_ALARM SET MEDN=? WHERE CSN=?');
  const rejected = new Map();
  for (const table of primaryDomains) {
    const [defaultColumn, fallback] = alarmMednColumns[table];
    const alternateColumn = defaultColumn === 'id' ? 'sn' : 'id';
    const alarm = db.prepare(`SELECT a.CSN, a.MEDN AS original, d."${alternateColumn}" AS alternate
      FROM T_CURRENT_ALARM a JOIN "${table}" d ON a.MEDN=d."${defaultColumn}"
      WHERE d.id <> d.sn LIMIT 1`).get();
    assert.ok(alarm, table);
    updateMedn.run(alarm.alternate, alarm.CSN);
    if (!fallback) rejected.set(alarm.CSN, alarm.original);
  }
  const checks = validate(db, model, first.tables);
  assert.deepEqual(checks.invalidAlarmProfiles.sort(), [...rejected.keys()].sort());
  assert.deepEqual(checks.alarmsWithoutCpuSamples, []);
  for (const [csn, original] of rejected) updateMedn.run(original, csn);
});

test('同一设备的 ID 与序列号可以相等', () => {
  const targetId = db.prepare(`SELECT id FROM "${FC}" WHERE rowid=1`).get().id;
  db.prepare(`UPDATE "${STO}" SET sn=id WHERE id=?`).run(targetId);
  db.prepare(`UPDATE "${FC}" SET sn=id WHERE id=?`).run(targetId);
  const checks = validate(db, model, first.tables);
  assert.deepEqual(checks.duplicateDeviceIdentifiers, []);
  assert.deepEqual(checks.invalidAlarmProfiles, []);
  assert.deepEqual(checks.invalidStorageFcSubset, []);
  assert.equal(hasValidationFailures(checks), false);
});

test('重复 ID、重复序列号及 ID 与序列号冲突均定位到设备', () => {
  const network = db.prepare(`SELECT id, sn FROM "${NET}" WHERE rowid=1`).get();
  const fcAlarm = db.prepare(`SELECT d.id, a.CSN FROM "${FC}" d JOIN T_CURRENT_ALARM a ON a.MEDN=d.id LIMIT 1`).get();
  db.prepare(`UPDATE "${SRV}" SET sn=? WHERE rowid=1`).run(network.sn);
  db.prepare(`UPDATE "${PON}" SET id=? WHERE rowid=1`).run(network.id);
  db.prepare(`UPDATE "${COL}" SET sn=? WHERE rowid=1`).run(fcAlarm.id);

  const checks = validate(db, model, first.tables);
  assert.deepEqual(Object.fromEntries(checks.duplicateDeviceIdentifiers.map(({ value, devices }) =>
    [value, devices.map(device => device.table)])), {
    [network.id]: [NET, PON],
    [network.sn]: [NET, SRV],
    [fcAlarm.id]: [STO, COL],
  });
  assert.ok(checks.invalidAlarmProfiles.includes(fcAlarm.CSN));
  assert.equal(hasValidationFailures({ ...first.checks, duplicateDeviceIdentifiers: checks.duplicateDeviceIdentifiers }), true);
});

test('系统告警按契约覆盖两种来源编码，均无主设备', () => {
  const rows = db.prepare(`SELECT MECATEGORY, MEDN, METYPE FROM T_CURRENT_ALARM WHERE MEDN IS NULL ORDER BY MECATEGORY`).all();
  assert.deepEqual(rows.map(row => row.MECATEGORY), ['SystemService','system']);
  assert.ok(rows.every(row => row.METYPE === null));
  const {CSN} = db.prepare(`UPDATE T_CURRENT_ALARM SET MEDN='fake' WHERE MECATEGORY='system' RETURNING CSN`).get();
  assert.ok(validate(db, model, first.tables).invalidAlarmProfiles.includes(CSN));
});

test('校验器定位 FC 设备与站点的租户差异', () => {
  const row = db.prepare(`SELECT d.id, s.TENANT_ID AS otherTenant FROM "${FC}" d
    CROSS JOIN V_SITE s WHERE s.TENANT_ID <> d.tenantId LIMIT 1`).get();
  db.prepare(`UPDATE "${FC}" SET tenantId=? WHERE id=?`).run(row.otherTenant, row.id);
  const checks = validate(db, model, first.tables);
  assert.ok(checks.invalidChildOwnership.some(item =>
    item.table === FC && item.id === row.id && item.reason === 'tenant-site-mismatch'));
  assert.equal(hasValidationFailures(checks), true);
});

test('缺失存储设备指标时定位关联告警', () => {
  const fcAlarm = db.prepare('SELECT d.id, d.sn, a.CSN FROM T_CURRENT_ALARM a JOIN FCSwitchDevice d ON a.MEDN=d.id LIMIT 1').get();
  db.prepare("UPDATE StorageDeviceKPI SET resId='missing-owner' WHERE resId=?").run(fcAlarm.id);
  const missing = validate(db, model, first.tables);
  assert.ok(missing.missingCpuSeries.some(row => row.id === fcAlarm.id));
  const matches = missing.alarmsWithoutCpuSamples.filter(row => row.CSN === fcAlarm.CSN && row.MEDN === fcAlarm.id);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].resource, STO);
});

test('校验器识别功耗与告警时序异常', () => {
  db.exec('UPDATE ServerDeviceKPI SET peakPower=0 WHERE rowid=1; UPDATE T_CURRENT_ALARM SET ACKED=1, ACKUTC=OCCURUTC-1 WHERE rowid=1');
  const scenarios = validate(db, model, first.tables, { anchor: options.anchor });
  assert.ok(scenarios.invalidMetricScenarios.some(row => row.table === 'ServerDeviceKPI'));
  assert.ok(scenarios.invalidAlarmTimes.length > 0);
});

test('基座缓存复用固定输入并隔离缺口与告警率', () => {
  const baseSnapshot = join(directory, 'snapshots');
  function build(name, changes = {}) {
    return generate({ ...options, ...changes, baseSnapshot, output: join(directory, name) }, model);
  }
  const initial = build('cache-miss');
  const warm = build('cache-hit');
  assert.equal(initial.baseSnapshot.hit, false);
  assert.deepEqual(warm.baseSnapshot, { ...initial.baseSnapshot, hit: true });
  assert.deepEqual(warm.tables, first.tables);
  assert.deepEqual(warm.checks, first.checks);
  assert.equal(warm.database.sha256, initial.database.sha256);

  const comparison = new DatabaseSync(join(directory, 'cache-hit', 'icloud.sqlite'), { readOnly: true });
  try {
    comparison.prepare('ATTACH DATABASE ? AS cold').run(join(directory, 'first', 'icloud.sqlite'));
    for (const table of Object.keys(first.tables)) {
      const name = '"' + table.replaceAll('"', '""') + '"';
      const difference = comparison.prepare(`SELECT * FROM main.${name} EXCEPT SELECT * FROM cold.${name} LIMIT 1`).get();
      assert.equal(difference, undefined, table);
    }
  } finally {
    comparison.close();
  }
  for (const changes of [{ storageGapHours: 1 }, { alarmsPerResourcePerDay: 3 }]) {
    const changed = build('miss-' + Object.keys(changes)[0], changes);
    assert.equal(changed.baseSnapshot.hit, false);
    assert.notEqual(changed.baseSnapshot.key, initial.baseSnapshot.key);
    assert.notEqual(changed.baseSnapshot.sha256, initial.baseSnapshot.sha256);
  }

  const baseDatabase = join(baseSnapshot, initial.baseSnapshot.key, 'icloud.sqlite');
  appendFileSync(baseDatabase, 'corrupt');
  assert.throws(() => build('damaged-base'), /Base snapshot checksum mismatch/);
  assert.equal(existsSync(join(directory, 'damaged-base')), false);
});

test('平移时间保留指标值、毫秒精度和未清除告警标记', async () => {
  const { shiftTime } = await import('../data/ic/shift-time.mjs');
  const source = join(directory, 'shift-source');
  generate({ ...options, output: source }, model);
  const output = join(directory, 'shifted');
  const anchor = '2026-10-02T11:59:59.937Z';
  const delta = Date.parse(anchor) - Date.parse(options.anchor);
  const shifted = shiftTime({ source, output, anchor });
  assert.equal(shifted.timeShift.deltaMs, delta);
  assert.deepEqual(shifted.tables, first.tables);
  assert.equal(shifted.window.endExclusive, anchor);
  const copy = new DatabaseSync(join(output, 'icloud.sqlite'), { readOnly: true });
  try {
    const sample = 'SELECT resId, cpuUsage, ts FROM ServerDeviceKPI ORDER BY rowid';
    const original = db.prepare(sample).all();
    assert.deepEqual(copy.prepare(sample).all(), original.map(row => Object.assign(row, {
      ts: new Date(Date.parse(row.ts) + delta).toISOString(),
    })));
    const alarm = 'SELECT OCCURUTC, CLEARUTC, ACKUTC FROM T_CURRENT_ALARM ORDER BY CSN';
    const expected = db.prepare(alarm).all().map(row => {
      for (const key of Object.keys(row)) if (row[key] !== 0) row[key] += delta;
      return row;
    });
    assert.deepEqual(copy.prepare(alarm).all(), expected);
    assert.throws(() => shiftTime({ source, output, anchor }), /already exists/);
  } finally {
    copy.close();
  }
});
