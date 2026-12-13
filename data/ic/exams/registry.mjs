import sharedBaseline from './shared-baseline.mjs';
import a1 from './a1.mjs';
import a2 from './a2.mjs';
import a3 from './a3.mjs';
import b1 from './b1.mjs';
import b2 from './b2.mjs';
import b3 from './b3.mjs';
import c1 from './c1.mjs';
import c2 from './c2.mjs';
import c3 from './c3.mjs';
import c4 from './c4.mjs';
import c5 from './c5.mjs';
import c6 from './c6.mjs';
import c7 from './c7.mjs';
import c8 from './c8.mjs';
import d1 from './d1.mjs';
import d2 from './d2.mjs';
import d3 from './d3.mjs';
import d4 from './d4.mjs';
import d5 from './d5.mjs';
import d6 from './d6.mjs';
import { interactionVolumes } from './interaction.mjs';
import t1 from './t1.mjs';

export { sharedBaseline };

/** 单一真相源：全部已注册考卷（按声明顺序冻结）。 */
export const volumes = Object.freeze([
  a1, a2, a3,
  b1, b2, b3,
  c1, c2, c3, c4, c5, c6, c7, c8,
  d1,
  d2,
  d3,
  d4,
  d5,
  d6,
  ...interactionVolumes,
  t1,
]);

export const volumeById = new Map(volumes.map(v => [v.id, v]));

/** 校验注册表完整性（无重复 ID、无未知依赖、无依赖环）。 */
export function validateRegistry(list = volumes, baseline = sharedBaseline) {
  const map = new Map();
  if (baseline) map.set(baseline.id, baseline);
  for (const vol of list) {
    if (!vol?.id) throw new Error('Exam volume missing id');
    if (map.has(vol.id)) throw new Error(`Duplicate exam volume in registry: ${vol.id}`);
    if (!Number.isSafeInteger(vol.questionCount) || vol.questionCount <= 0) {
      throw new Error(`Invalid questionCount for volume ${vol.id}`);
    }
    map.set(vol.id, vol);
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`Cyclic dependency detected in exam registry involving ${id}`);
    const node = map.get(id);
    if (!node) throw new Error(`Unknown dependency in exam registry: ${id}`);
    visiting.add(id);
    for (const dep of node.dependsOn ?? []) {
      if (!map.has(dep)) throw new Error(`Volume ${id} depends on unknown module ${dep}`);
      visit(dep);
    }
    visiting.delete(id);
    visited.add(id);
  }
  for (const vol of list) visit(vol.id);
  return true;
}

validateRegistry();

/**
 * 解析并拓扑排序需要启用的考卷列表（自动拉起 shared-baseline 与传递依赖）。
 * @param {string[]|undefined} requestedIds 未传或空数组表示全部已注册卷
 */
export function resolveVolumes(requestedIds, list = volumes, baseline = sharedBaseline) {
  validateRegistry(list, baseline);
  const map = new Map(list.map(v => [v.id, v]));
  const targets = requestedIds?.length
    ? requestedIds.map(id => {
      const vol = map.get(id);
      if (!vol) throw new Error(`Unknown exam volume: ${id}`);
      return vol;
    })
    : [...list];

  const needed = new Set();
  const ordered = [];
  const visiting = new Set();

  function addWithDeps(id) {
    if (needed.has(id)) return;
    if (visiting.has(id)) throw new Error(`Cyclic dependency detected: ${id}`);
    visiting.add(id);
    const node = id === baseline?.id ? baseline : map.get(id);
    if (!node) throw new Error(`Unknown dependency: ${id}`);
    for (const dep of node.dependsOn ?? []) addWithDeps(dep);
    visiting.delete(id);
    needed.add(id);
    if (id !== baseline?.id) ordered.push(node);
  }

  for (const vol of targets) addWithDeps(vol.id);
  const needsBaseline = baseline && (targets.length > 0 && (
    targets.some(v => (v.dependsOn ?? []).includes(baseline.id))
    || needed.has(baseline.id)
  ));
  return {
    includeSharedBaseline: Boolean(needsBaseline),
    volumes: ordered,
  };
}
