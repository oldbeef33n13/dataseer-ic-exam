import { NET, STO, PON, FC } from './device-domains.mjs';
import { categoryRandom, networkDevicePresentation } from '../icloud-category-profiles.mjs';
import { wire } from './schema.mjs';

/** 生成 Tier-0 背景总体与 named-business-sites/v1 初始放置。 */
export function generateBackground(schemaCtx, { seed, resources, anchorMs, availability }) {
  const { tables, enumDefinitions, tenants, id, createDefaultRow } = schemaCtx;
  let state = seed >>> 0;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }

  const rows = new Map();
  const rowsPerDevice = { EnterpriseNetworkLTP: 4, PhysicalServerDisk: 4, PhysicalServerMemory: 4, PhysicalServerPSU: 2 };
  for (const [table] of tables) {
    if (table === FC) continue;
    const count = table === 'V_TENANT' ? tenants.count : resources * (rowsPerDevice[table] ?? 1);
    rows.set(table, Array.from({ length: count }, (_, index) => createDefaultRow(table, index, {}, random)));
  }

  const identities = new Map();
  for (const entries of rows.values()) {
    for (const row of entries) {
      if (row.id) identities.set(row.id, row);
    }
  }
  const availabilityIdentity = (row, table, index) => {
    const owner = identities.get(row.resId ?? row.id) ?? row;
    return { id: owner.id ?? row.resId ?? `${table}:${index}`, classification: owner.classification ?? '' };
  };

  const networkClasses = enumDefinitions.get(`${NET}.classification`);
  const sites = rows.get('V_SITE');
  const company = rows.get('V_TENANT')[0];
  const otherTenant = rows.get('V_TENANT').find(t => t.REL_TENANT_ID !== company.REL_TENANT_ID);
  const companySites = sites.filter(site => site.TENANT_ID === company.REL_TENANT_ID);
  const selectedSites = [];
  function location(name, preferred) {
    const site = preferred?.find(site => !selectedSites.includes(site))
      ?? sites.find(site => !selectedSites.includes(site));
    site.NAME = name;
    site.ALIAS = name;
    selectedSites.push(site);
    return site;
  }

  const headquarters = location('江州总部', companySites);
  const manufacturing = location('江州智造园区', companySites);
  const manufacturingEast = location('江州智造园区东区', companySites);

  const network = rows.get(NET);
  const routerCodes = networkClasses.find(member => member.id === 'Router').wires.map(wire);
  if (network.filter(row => routerCodes.includes(row.classification)).length < 2 && resources > networkClasses.length) {
    network[networkClasses.length].classification = routerCodes[0];
  }
  const switches = network.filter(row => ['ne.category.switch', 'LSW'].includes(row.classification));
  const routers = network.filter(row => routerCodes.includes(row.classification));
  const placements = [[switches[0], manufacturing], [routers[0], manufacturing], [routers[1], manufacturingEast]]
    .filter(([row]) => row);
  const reserved = new Set(placements.map(([row]) => row));
  for (const [row, site] of placements) {
    if (row.tenantId !== site.TENANT_ID) {
      const donor = network.find(other => !reserved.has(other) && other.tenantId === site.TENANT_ID);
      if (!donor) continue;
      [row.tenantId, donor.tenantId] = [donor.tenantId, row.tenantId];
    }
    row.projectId = site.SITE_ID;
    row.refParentSubnet = site.SITE_ID;
  }
  for (const row of network) {
    const current = sites.find(site => site.SITE_ID === row.projectId);
    if (current?.TENANT_ID !== row.tenantId) {
      const ownSite = sites.find(site => site.TENANT_ID === row.tenantId);
      row.projectId = ownSite.SITE_ID;
      row.refParentSubnet = ownSite.SITE_ID;
    }
  }

  const headquartersDevice = network.find(row => !reserved.has(row) && row.tenantId === headquarters.TENANT_ID);
  if (headquartersDevice) {
    reserved.add(headquartersDevice);
    headquartersDevice.projectId = headquarters.SITE_ID;
    headquartersDevice.refParentSubnet = headquarters.SITE_ID;
    const idx = network.indexOf(headquartersDevice);
    headquartersDevice.ipAddress = `10.136.${Math.floor(idx / 254) % 256}.${idx % 254 + 1}`;
  }

  const remainingByTenant = new Map();
  for (const row of network) {
    if (!reserved.has(row)) {
      remainingByTenant.set(row.tenantId, (remainingByTenant.get(row.tenantId) ?? 0) + 1);
    }
  }
  const hightechCandidates = sites.filter(site => !selectedSites.includes(site))
    .sort((a, b) => (remainingByTenant.get(b.TENANT_ID) ?? 0) - (remainingByTenant.get(a.TENANT_ID) ?? 0));
  const hightech = location('江州高新园区', hightechCandidates);
  const hightechDevices = network.filter(row => !reserved.has(row) && row.tenantId === hightech.TENANT_ID).slice(0, 4);
  hightechDevices.forEach((row, index) => {
    row.projectId = hightech.SITE_ID;
    row.refParentSubnet = hightech.SITE_ID;
    if (index % 2 === 0) {
      const idx = network.indexOf(row);
      row.ipAddress = `10.136.${Math.floor(idx / 254) % 256}.${idx % 254 + 1}`;
    }
  });

  const namedSites = {
    tenant: { id: company.REL_TENANT_ID, name: company.TENANT_NAME },
    sites: [headquarters, manufacturing, manufacturingEast, hightech].map(site => ({
      id: site.SITE_ID,
      name: site.NAME,
      tenantId: site.TENANT_ID,
    })),
  };

  network.forEach((row, index) => Object.assign(row,
    networkDevicePresentation(row.classification, networkClasses, row.manufacturer, index, row.productName),
    { unifiedStatus: availability.rate(availabilityIdentity(row, NET, index), anchorMs - 1, 1) === 0 ? '1' : '0' }));

  const pon = rows.get(PON);
  const oltCount = Math.max(1, Math.floor(resources / 8));
  const splitterCount = Math.max(1, Math.floor(resources / 4));
  for (let i = 0; i < pon.length; i++) {
    const parent = i < oltCount ? i : (i - oltCount) % oltCount;
    pon[i].classification = i < oltCount ? 'ne.category.olt'
      : i < oltCount + splitterCount ? 'ne.category.pon.spl' : 'ne.category.pon.onu';
    pon[i].parentOltResId = i < oltCount ? '' : pon[parent].id;
    for (const column of ['tenantId', 'projectId', 'refParentSubnet']) pon[i][column] = pon[parent][column];
  }

  const fcCount = Math.min(Math.max(3, Math.round(resources * 0.15)), resources - 3);
  const fcIndices = new Set([3]);
  if (fcCount > 1) {
    const span = resources - 4;
    for (let k = 1; k < fcCount; k++) {
      fcIndices.add(4 + Math.floor((k - 1) * span / (fcCount - 1)));
    }
    for (let idx = 4; fcIndices.size < fcCount && idx < resources; idx++) {
      fcIndices.add(idx);
    }
  }

  let storageIndex = 0;
  let huaweiIndex = 0;
  let thirdPartyIndex = 0;
  let fcIndex = 0;
  const fcRows = [];
  for (const [index, row] of rows.get(STO).entries()) {
    row.unifiedStatus = index % 9 === 0 ? '1' : '0';
    row.parentResId = row.projectId;
    if (fcIndices.has(index)) {
      const seq = fcIndex++;
      row.deviceType = 'fcswitch';
      row.subClassName = FC;
      row.manufacturer = seq % 3 ? '博科' : '思科';
      row.name = `存储交换机-${String(seq + 1).padStart(2, '0')}`;
      row.productmodel = `${row.manufacturer}-FC-系列${['A', 'B', 'C'][seq % 3]}`;
      row.totalCapacity = null;
      row.totalStoragePoolCapacity = null;
      row.usedCapacity = null;
      row.unUsedCapacity = null;
      row.usedCapacityRate = null;
      const commonOverrides = {};
      for (const column of schemaCtx.storageFcCommonColumns) {
        commonOverrides[column] = row[column];
      }
      fcRows.push(createDefaultRow(FC, seq, commonOverrides, random));
      continue;
    }

    const stoSeq = storageIndex++;
    const draw = categoryRandom(seed, STO, index, 'storage-family');
    const classification = stoSeq === 0 ? 'HuaweiStorage'
      : stoSeq === 1 ? 'ThirdPartyStorage'
      : (draw < 0.7 ? 'HuaweiStorage' : 'ThirdPartyStorage');
    row.deviceType = 'storage';
    if (classification === 'HuaweiStorage') {
      const hSeq = huaweiIndex++;
      row.subClassName = ['EnterpriseStorage', 'FusionStorageDevice', 'HuaweiSmisStorageDevice'][hSeq % 3];
      row.manufacturer = '华为';
    } else {
      const tSeq = thirdPartyIndex++;
      row.subClassName = ['SmisStorageDevice', 'HPEStorageDevice', 'VSPStorageDevice'][tSeq % 3];
      row.manufacturer = { SmisStorageDevice: '联想', HPEStorageDevice: 'HPE', VSPStorageDevice: '日立' }[row.subClassName];
    }
    row.name = `存储阵列-${String(stoSeq + 1).padStart(2, '0')}`;
    row.productmodel = `${row.manufacturer}-存储-系列${['A', 'B', 'C'][stoSeq % 3]}`;
    const total = Math.round((2 + categoryRandom(seed, STO, index, 'capacity-total') * 62) * 1000000);
    const ratio = 0.1 + categoryRandom(seed, STO, index, 'capacity-used') * 0.8;
    row.totalCapacity = total;
    row.totalStoragePoolCapacity = total;
    row.usedCapacity = Math.round(total * ratio);
    row.unUsedCapacity = total - row.usedCapacity;
    row.usedCapacityRate = row.usedCapacity / total;
  }
  rows.set(FC, fcRows);

  // 背景站点按租户共享：非具名网络设备每 6 台归入该租户的一个非具名站点，具名场景保持原 placement。
  const namedSiteIds = new Set(selectedSites.map(site => site.SITE_ID));
  const backgroundByTenant = Map.groupBy(network.filter(row => !namedSiteIds.has(row.projectId)), row => row.tenantId);
  for (const [tenant, devices] of backgroundByTenant) {
    const locations = sites.filter(site => site.TENANT_ID === tenant && !namedSiteIds.has(site.SITE_ID));
    if (!locations.length) continue;
    for (const [index, device] of devices.entries()) {
      const site = locations[Math.floor(index / 6) % locations.length];
      device.projectId = site.SITE_ID;
      device.refParentSubnet = site.SITE_ID;
    }
  }

  // 在 Tier-0 收口阶段清空最后一个背景机框 remark，避免后续覆盖 Tier-1/Tier-2 新增机框。
  if (rows.get('EnterpriseFrame')?.length) {
    rows.get('EnterpriseFrame').at(-1).remark = null;
  }

  const tier0Counts = new Map([...rows].map(([table, list]) => [table, list.length]));
  const parkDevices = placements.map(([row]) => row);
  return {
    rows,
    tier0Counts,
    namedSites,
    namedSiteRefs: {
      company,
      otherTenant,
      headquarters,
      manufacturing,
      manufacturingEast,
      hightech,
      parkDevices,
      headquartersDevice,
      hightechDevices,
    },
    id,
  };
}
