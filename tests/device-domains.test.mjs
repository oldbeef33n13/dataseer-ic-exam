import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  COL,
  FC,
  NET,
  PON,
  SRV,
  STO,
  primaryDomains,
  siteDomains,
  vendorDomains,
  alarmMednColumns,
} from '../data/ic/engine/device-domains.mjs';
import {
  deviceDomainModule,
  findDeviceDomainLiteralDrift,
  scanDeviceDomainModules,
} from '../data/ic/engine/device-domain-guard.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const pastD3 = `
const NET = 'EntNetworkElementView';
const SRV = 'PhysicalServerView';
const STO = 'HuaweiStorageDevice';
const PON = 'EntPonElement';
const fiveVendor = [NET, SRV, STO, PON, 'FCSwitchDevice'];
const six = [...fiveVendor, 'EntCollaborationElement'];
`;

const pastSqlHelpers = `
  const network = 'EntNetworkElementView';
  const alarm = owner => \`SELECT a.CSN FROM T_CURRENT_ALARM a JOIN \${owner} d ON (a.MEDN=d.id \${[network, 'PhysicalServerView', 'HuaweiStorageDevice'].includes(owner) ? 'OR a.MEDN=d.sn' : ''})\`;
`;

test('device domain tables are one frozen set', () => {
  assert.deepEqual(primaryDomains, [NET, SRV, STO, PON, COL]);
  assert.equal(Object.isFrozen(primaryDomains), true);
  assert.equal(primaryDomains.includes('EntTerminalElement'), false);
  assert.equal(primaryDomains.includes(FC), false);
  assert.equal(vendorDomains, siteDomains);
  assert.equal(Object.isFrozen(siteDomains), true);
  assert.deepEqual([...siteDomains], [NET, SRV, STO, PON]);
  assert.equal(siteDomains.includes(COL), false);
  assert.equal(siteDomains.includes(FC), false);
  assert.equal(Object.isFrozen(alarmMednColumns), true);
  for (const domain of [...primaryDomains, FC]) {
    assert.equal(Object.isFrozen(alarmMednColumns[domain]), true);
    assert.deepEqual(alarmMednColumns[domain], ({ [COL]: ['sn'], [PON]: ['id'], [FC]: ['id'] })[domain] ?? ['id', 'sn']);
  }
});

test('guard rejects the old d3 concatenation of a collaboration domain string', () => {
  const hits = findDeviceDomainLiteralDrift(pastD3, 'data/ic/exams/d3.mjs');
  const collaboration = hits.find(hit => hit.literal === 'EntCollaborationElement');
  const fibre = hits.find(hit => hit.literal === 'FCSwitchDevice');
  assert.ok(collaboration, hits.map(hit => hit.message).join('\n'));
  assert.equal(collaboration.symbol, 'COL');
  assert.equal(collaboration.line, 7);
  assert.match(collaboration.message, new RegExp(deviceDomainModule.replaceAll('.', '\\.')));
  assert.match(collaboration.message, /导入 COL/);
  assert.match(collaboration.message, /primaryDomains/);
  assert.equal(fibre.symbol, 'FC');
  assert.match(fibre.message, /导入 FC/);
});

test('guard rejects the old sql-helpers network copy and its sn-table strings', () => {
  const hits = findDeviceDomainLiteralDrift(pastSqlHelpers, 'data/ic/engine/sql-helpers.mjs');
  assert.deepEqual(hits.map(hit => hit.symbol), ['NET', 'SRV', 'STO']);
  for (const hit of hits) {
    assert.match(hit.message, new RegExp(deviceDomainModule.replaceAll('.', '\\.')));
    assert.match(hit.message, /alarmMednColumns/);
  }
});

test('guard ignores comments and imported identifiers', () => {
  const source = `
import { NET, primaryDomains, alarmMednColumns } from '../engine/device-domains.mjs';
// 在线率仅覆盖网络域 EntNetworkElementView。
const network = NET;
const q = \`SELECT id FROM \${NET} WHERE name='\${primaryDomains[0]}'\`;
const columns = alarmMednColumns[network];
`;
  assert.deepEqual(findDeviceDomainLiteralDrift(source, 'data/ic/exams/example.mjs'), []);
});

test('guard detects device table names used as bare object keys', () => {
  const hits = findDeviceDomainLiteralDrift("const names = { EntNetworkElementView: '园区交换机' };", 'engine/schema.mjs');
  assert.deepEqual(hits.map(hit => hit.symbol), ['NET']);
});

test('exam, generation and validation modules import device domain table names', () => {
  const hits = scanDeviceDomainModules(repoRoot);
  assert.deepEqual(hits.map(hit => hit.message), []);
});
