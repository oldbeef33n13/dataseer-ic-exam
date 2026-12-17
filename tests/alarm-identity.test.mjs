import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { NET, SRV, STO, FC, primaryDomains, alarmMednColumns } from '../data/ic/engine/device-domains.mjs';
import { createSqlHelpers } from '../data/ic/engine/sql-helpers.mjs';
import c2 from '../data/ic/exams/c2.mjs';
import { alarmFamilies } from '../data/ic/icloud-alarm-profiles.mjs';

const anchor = '2026-05-02T00:00:00.000Z';

test('C2 按设备域将告警引用中的设备 ID 和序列号统一到设备 ID', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE T_CURRENT_ALARM (MEDN TEXT, MENAME TEXT, MECATEGORY TEXT, TENANTID TEXT, CLEARED INTEGER, ALARMNAME TEXT, OCCURUTC INTEGER);
    CREATE TABLE V_SITE (SITE_ID TEXT);
    INSERT INTO V_SITE VALUES ('site-hq');
  `);
  const insertAlarm = db.prepare('INSERT INTO T_CURRENT_ALARM VALUES (?, ?, ?, ?, ?, ?, ?)');
  const recent = Date.parse(anchor) - 1000;
  for (const table of primaryDomains) {
    db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, sn TEXT UNIQUE, name TEXT, projectId TEXT, tenantId TEXT)`);
    db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?, ?)`).run(table, 'shared-sn', '同名设备', 'site-hq', 'tenant');

    // 各域共享序列号字符串与设备名称，但每个域均有独立设备 ID。
    for (const reference of alarmMednColumns[table].map(column => column === 'id' ? table : 'shared-sn')) {
      insertAlarm.run(reference, '同名设备', alarmFamilies[table], 'tenant', 0, '对象删除', recent);
    }
  }
  // FC 交换机作为 STO 子集，在 STO 与 FC 共享同一设备 ID 且告警 MECATEGORY 归属 STO
  db.exec(`CREATE TABLE ${FC} (id TEXT PRIMARY KEY, sn TEXT UNIQUE, name TEXT, projectId TEXT, tenantId TEXT)`);
  db.prepare(`INSERT INTO ${STO} VALUES (?, ?, ?, ?, ?)`).run('fc-subset-id', 'fc-subset-sn', '存储交换机-01', 'site-hq', 'tenant');
  db.prepare(`INSERT INTO ${FC} VALUES (?, ?, ?, ?, ?)`).run('fc-subset-id', 'fc-subset-sn', '存储交换机-01', 'site-hq', 'tenant');
  insertAlarm.run('fc-subset-id', '存储交换机-01', alarmFamilies[STO], 'tenant', 0, '对象删除', recent);
  db.prepare(`INSERT INTO ${NET} VALUES (?, ?, ?, ?, ?)`).run('core-id', 'core-sn', 'Core-SW-01', 'site-hq', 'tenant');
  insertAlarm.run('core-sn', 'Core-SW-01', alarmFamilies[NET], 'tenant', 1, 'Route Change', recent);
  for (const reference of [NET, 'shared-sn']) {
    insertAlarm.run(reference, '同名设备', alarmFamilies[NET], 'tenant', 0, 'SNMP 采集超时', recent);
  }
  db.prepare(`INSERT INTO ${SRV} VALUES (?, ?, ?, ?, ?)`).run('srv-id', 'srv-sn', '同名设备', 'site-hq', 'tenant');
  insertAlarm.run('srv-id', '同名设备', alarmFamilies[NET], 'tenant', 0, '对象删除', recent);

  insertAlarm.run('srv-id', '同名设备', alarmFamilies[SRV], 'other-tenant', 0, '对象删除', recent);
  const witnesses = new Map();
  c2.registerWitnesses({
    add(id, sql) { witnesses.set(id, sql); },
    extra() {},
    boundary() {},
  }, createSqlHelpers(anchor));

  const ids = questionId => db.prepare(witnesses.get(questionId)).all().map(row => row.id).sort();
  assert.deepEqual(ids('C2-008'), [NET]);
  assert.deepEqual(ids('C2-017'), [...primaryDomains, 'fc-subset-id'].sort());
  assert.equal(db.prepare(witnesses.get('C2-018')).get().SITE_ID, 'site-hq', 'tenant');
  assert.deepEqual(ids('C2-022'), [...primaryDomains, 'core-id', 'fc-subset-id'].sort());
  assert.deepEqual(ids('C2-030'), [...primaryDomains, 'fc-subset-id'].sort());
});
