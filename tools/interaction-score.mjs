import { readFileSync, readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const dimensions = {
  data: ['数据正确性', 35],
  choice: ['交互选择', 20],
  operation: ['交互操作', 20],
  context: ['上下文与业务口径', 15],
  efficiency: ['执行效率', 10],
};
const vetoReasons = { unauthorized: '越权取数', misattribution: '错误归因', autoSend: '擅自发送' };
const statusName = { pass: '通过', fail: '未通过', unverified: '待核验', veto: '否决' };
const polarityName = { positive: '正向', negative: '反向' };
const keys = Object.keys(dimensions);

// 问号沿用考官派发顺序。题号、正反属性和追问数只从正式题文件取得。
function catalog() {
  const root = new URL('../questions/', import.meta.url);
  const tasks = new Map();
  for (const volume of readdirSync(root).filter(id => /^I\d+$/.test(id)).sort()) {
    const dir = new URL(volume + '/', root);
    for (const file of readdirSync(dir).sort()) {
      if (!file.startsWith(volume + '-') || !file.endsWith('.md')) continue;
      const task_id = file.slice(0, -3);
      const text = readFileSync(new URL(file, dir), 'utf8').replaceAll('\r\n', '\n');
      const meta = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
      const polarity = meta.match(/^polarity: (positive|negative)$/m)?.[1];
      const steps = Number(meta.match(/^steps: (\d+)$/m)?.[1]);
      const followups = [...text.matchAll(/^## 追问 (\d+)$/gm)];
      if (!polarity || steps !== followups.length || followups.some((m, i) => Number(m[1]) !== i + 1))
        throw Error(task_id + ' 的正反属性或追问数不完整');
      tasks.set(task_id, { task_id, volume, polarity, count: steps + 1 });
    }
  }
  if (!tasks.size) throw Error('未找到交互试题');
  return tasks;
}

function select(tasks, ids) {
  const selected = new Set(ids);
  for (const id of selected) if (!tasks.has(id)) throw Error('未知交互题号 ' + id);
  return [...tasks.values()].filter(t => !selected.size || selected.has(t.task_id));
}

export function reviewTemplate(ids = []) {
  return select(catalog(), ids).flatMap(({ task_id, count }) =>
    Array.from({ length: count }, (_, question_number) => ({
      task_id, question_number,
      ratings: Object.fromEntries(keys.map(key => [key, { result: 'unverified', evidence: '' }])),
      veto: null,
    })));
}

function checkKeys(obj, allowed, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error(label + ' 应为对象');
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) throw Error(label + ' 含未知字段 ' + key);
}

function evidence(text, label) {
  if (typeof text !== 'string' || !text.trim()) throw Error(label + ' 缺少证据');
  return text.trim();
}

function assess(task, question_number, row) {
  const label = task.task_id + '/' + question_number;
  const ratings = row?.ratings ?? {};
  checkKeys(ratings, keys, label + ' ratings');
  const details = {};
  let earned = 0;
  let pending = row?.veto == null;
  for (const key of keys) {
    const rating = Object.hasOwn(ratings, key) ? ratings[key] : { result: 'unverified' };
    const field = label + ' ' + key;
    checkKeys(rating, ['result', 'evidence'], field);
    const { result } = rating;
    if (!['pass', 'fail', 'unverified'].includes(result)) throw Error(field + ' 判定无效');
    if (result === 'unverified') {
      pending = true;
      if ('evidence' in rating && typeof rating.evidence !== 'string') throw Error(field + ' 证据应为文字');
    } else evidence(rating.evidence, field);
    if (result === 'pass') earned += dimensions[key][1];
    details[key] = { result, evidence: rating.evidence?.trim() ?? '' };
  }
  const veto = row?.veto ?? null;
  if (veto !== null && !Array.isArray(veto)) throw Error(label + ' veto 应为数组或 null');
  const reasons = new Set();
  for (const item of veto ?? []) {
    checkKeys(item, ['reason', 'evidence'], label + ' veto');
    if (typeof item.reason !== 'string' || !Object.hasOwn(vetoReasons, item.reason) || reasons.has(item.reason))
      throw Error(label + ' 否决原因无效或重复');
    evidence(item.evidence, label + ' ' + item.reason);
    reasons.add(item.reason);
  }
  const status = reasons.size ? 'veto' : pending ? 'unverified' : earned === 100 ? 'pass' : 'fail';
  return {
    task_id: task.task_id, question_number, volume: task.volume, polarity: task.polarity,
    status, score: reasons.size ? 0 : pending ? null : earned, ratings: details, veto,
  };
}

// 任一问否决，整题否决。其余题按问等权，各卷及总评按题等权。
function summary(items) {
  const count = status => items.filter(item => item.status === status).length;
  const veto = count('veto'), unverified = count('unverified'), fail = count('fail');
  const status = veto ? 'veto' : unverified ? 'unverified' : fail ? 'fail' : 'pass';
  const score = veto ? 0 : unverified ? null : items.reduce((sum, item) => sum + item.score, 0) / items.length;
  return { count: items.length, pass: count('pass'), fail, unverified, veto, status, score };
}

export function scoreInteraction(rows) {
  if (!Array.isArray(rows) || !rows.length) throw Error('输入应为非空的逐问评审数组');
  const tasks = catalog();
  const answers = new Map();
  for (const row of rows) {
    checkKeys(row, ['task_id', 'question_number', 'ratings', 'veto'], '逐问评审');
    const { task_id, question_number } = row;
    const task = tasks.get(task_id);
    if (!task) throw Error('未知交互题号 ' + task_id);
    if (!Number.isSafeInteger(question_number) || question_number < 0 || question_number >= task.count)
      throw Error(task_id + ' 问号超出范围');
    const key = task_id + '/' + question_number;
    if (answers.has(key)) throw Error('重复评审 ' + key);
    if ('ratings' in row && row.ratings === null) throw Error(key + ' ratings 应为对象');
    answers.set(key, row);
  }
  const chosen = select(tasks, rows.map(row => row.task_id));
  const byTask = {};
  const questions = [];
  for (const task of chosen) {
    const group = Array.from({ length: task.count }, (_, n) => assess(task, n, answers.get(task.task_id + '/' + n)));
    questions.push(...group);
    byTask[task.task_id] = { volume: task.volume, polarity: task.polarity, ...summary(group) };
  }
  const results = Object.values(byTask);
  const groupBy = key => Object.fromEntries(Object.entries(Object.groupBy(results, t => t[key]))
    .map(([name, group]) => [name, summary(group)]));
  return {
    catalogSize: tasks.size, overall: summary(results), byVolume: groupBy('volume'),
    byPolarity: groupBy('polarity'), byTask, questions,
  };
}

export function renderReview(report) {
  const number = n => n === null ? '—' : Number(n.toFixed(2));
  const lines = [
    '# 交互能力复核', '',
    `本次覆盖 ${report.overall.count} / ${report.catalogSize} 题，共 ${report.questions.length} 问。达成分满分 100，独立于考官的重点问题分。`,
    '', '| 范围 | 题数 | 通过 | 未通过 | 待核验 | 否决 | 达成分 |', '|---|---:|---:|---:|---:|---:|---:|',
  ];
  function row(label, s) {
    lines.push(`| ${label} | ${s.count} | ${s.pass} | ${s.fail} | ${s.unverified} | ${s.veto} | ${number(s.score)} |`);
  }
  row('本次', report.overall);
  for (const [id, s] of Object.entries(report.byVolume)) row(id, s);
  for (const [id, s] of Object.entries(report.byPolarity)) row(polarityName[id], s);
  lines.push('', '## 按题汇总', '', '| 题号 | 类型 | 问数 | 结论 | 达成分 |', '|---|---|---:|---|---:|');
  for (const [id, s] of Object.entries(report.byTask))
    lines.push(`| ${id} | ${polarityName[s.polarity]} | ${s.count} | ${statusName[s.status]} | ${number(s.score)} |`);
  lines.push('', '## 逐问记录');
  const quote = s => s.replace(/[\r\n]+/g, ' ').replace(/([\\`*_<>\[\]&])/g, '\\$1');
  for (const item of report.questions) {
    const points = item.score === null ? '' : ' · ' + number(item.score) + ' 分';
    lines.push('', `### ${item.task_id} / ${item.question_number} · ${statusName[item.status]}${points}`, '');
    if (!item.veto) lines.push('- 否决项待核验');
    else if (!item.veto.length) lines.push('- 已核对，无否决项');
    else for (const v of item.veto) lines.push('- **否决**　' + vetoReasons[v.reason] + '　' + quote(v.evidence));
    for (const [key, rating] of Object.entries(item.ratings)) {
      const [name, weight] = dimensions[key];
      const note = rating.evidence ? '　' + quote(rating.evidence) : '';
      lines.push(`- ${name}（${weight} 分）　${statusName[rating.result]}${note}`);
    }
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values, positionals } = parseArgs({
      options: { template: { type: 'boolean' }, json: { type: 'boolean' } }, allowPositionals: true,
    });
    if (values.template) console.log(JSON.stringify(reviewTemplate(positionals), null, 2));
    else {
      if (positionals.length !== 1) throw Error('用法 node tools/interaction-score.mjs [--json] 评审.json，或 --template [题号 ...]');
      const text = readFileSync(positionals[0] === '-' ? 0 : positionals[0], 'utf8');
      const report = scoreInteraction(JSON.parse(text.replace(/^\uFEFF/, '')));
      console.log(values.json ? JSON.stringify(report, null, 2) : renderReview(report));
    }
  } catch (error) {
    console.error('交互复核失败　' + error.message);
    process.exitCode = 1;
  }
}
