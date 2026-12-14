import assert from 'node:assert/strict';
import {writeFileSync,rmSync} from 'node:fs';
import { makeTempDir } from './support/temp-dir.mjs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {loadModel} from '../data/ic/generate.mjs';
const contract=process.env.IC_GENERATION_CONTRACT,catalog=process.env.IC_SOURCE_CATALOG;
assert(contract&&catalog,'Provide IC_GENERATION_CONTRACT and IC_SOURCE_CATALOG');
const temporary=makeTempDir('exam-contract-');
try {
 const {datasets} = loadModel(contract,catalog);
 assert.equal(datasets.length,48);
 for (const [id,variant] of [['network_fan','Fan'],['network_power','Pwr']]) {
  const item = datasets.find(dataset => dataset.id === id);
  assert.equal(item?.table,'EnterpriseSlot',id);
  assert.deepEqual(item.scope,[{field:'function_type',index:0,input:{Text:variant},op:'Eq'}],id);
 }
 const tables = new Set(datasets.map(dataset => dataset.table));
 assert.equal(tables.size,44);
 for (const table of ['DeviceOnlineKPI','PonDeviceKPI','EntTerminalElement']) assert(tables.has(table), table);
 const ponDeviceKpi=datasets.find(dataset=>dataset.table==='PonDeviceKPI');
 assert.ok(ponDeviceKpi.fields.some(field=>field.column==='neContrlableRate'),'PonDeviceKPI.neContrlableRate');
 for (const table of ['LinkOnlineKPI','TBL_TERMINAL_INFO']) assert(!tables.has(table), table);
 assert.throws(()=>loadModel('',''),/Provide --contract and --catalog/);
 const invalid=join(temporary,'catalog.json');writeFileSync(invalid,'{}\n');
 assert.throws(()=>loadModel(contract,invalid),/Stale IC generation contract/);
 const result=spawnSync(process.execPath,[fileURLToPath(new URL('../data/ic/generate.mjs',import.meta.url)),'--output',join(temporary,'output')],{cwd:temporary,encoding:'utf8',env:{...process.env,IC_GENERATION_CONTRACT:'',IC_SOURCE_CATALOG:''}});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Provide --contract and --catalog/);
 console.log('Contract inputs: explicit paths, catalog digest and missing-input rejection passed');
} finally {rmSync(temporary,{recursive:true,force:true});}
