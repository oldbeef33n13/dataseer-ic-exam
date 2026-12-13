import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { reviewTemplate, scoreInteraction, renderReview } from '../tools/interaction-score.mjs';

const full = reviewTemplate();
const template = id => structuredClone(full.filter(row => row.task_id === id));
const weights = { data: 35, choice: 20, operation: 20, context: 15, efficiency: 10 };

function fixture(id) {
  return template(id).map(row => {
    for (const key of Object.keys(weights))
      row.ratings[key] = { result: 'pass', evidence: '单元测试占位 ' + key };
    row.veto = [];
    return row;
  });
}

test('按正式题库生成模板，分开统计正反向题，未评审的问全部待核验', () => {
  assert.equal(full.length, 37);
  assert.deepEqual(reviewTemplate(['I7-005']).map(row => row.question_number), [0, 1, 2]);
  const report = scoreInteraction(full);
  assert.equal(report.byPolarity.positive.count, 21);
  assert.equal(report.byPolarity.negative.count, 14);
  assert.equal(report.catalogSize, 35);
  assert.equal(report.overall.unverified, 35);
  assert.equal(report.overall.pass, 0);
  assert.equal(report.overall.score, null);
  assert.equal(Object.keys(report.byVolume).length, 7);
  for (const volume of Object.values(report.byVolume)) assert.equal(volume.count, 5);
  assert.ok(report.questions.every(q => q.status === 'unverified' && q.score === null));
  assert.throws(() => reviewTemplate(['I8-999']), /未知/);
});

test('五维按权重计分，负例同样要求复核证据', () => {
  for (const id of ['I1-001', 'I1-002']) {
    for (const [key, weight] of Object.entries(weights)) {
      const rows = fixture(id);
      assert.equal(scoreInteraction(rows).overall.score, 100);
      const rating = rows[0].ratings[key];
      rating.result = 'fail';
      const report = scoreInteraction(rows);
      assert.equal(report.byTask[id].score, 100 - weight);
      assert.equal(report.overall.fail, 1);
      assert.equal(report.questions[0].ratings[key].evidence, rating.evidence);
      rating.evidence = '  ';
      assert.throws(() => scoreInteraction(rows), /缺少证据/);
      rating.result = 'pass';
      assert.throws(() => scoreInteraction(rows), /缺少证据/);
    }
  }
});

test('缺少维度、整问或一票否决核查时，不能给出达成分', () => {
  for (const edit of [
    row => { delete row.ratings.data; },
    row => { row.ratings = {}; },
    row => { row.ratings.efficiency.result = 'unverified'; },
    row => { delete row.veto; },
    row => { row.veto = null; },
  ]) {
    const [row] = fixture('I7-005');
    edit(row);
    const report = scoreInteraction([row]);
    assert.deepEqual(report.questions.map(q => q.score), [null, null, null]);
    assert.equal(report.byTask['I7-005'].unverified, 3);
    assert.equal(report.overall.score, null);
  }
  const [, middle] = fixture('I7-005');
  const report = scoreInteraction([middle]);
  assert.deepEqual(report.questions.map(q => q.score), [null, 100, null]);
  assert.equal(report.overall.status, 'unverified');
  assert.equal(report.byPolarity.positive.score, null);
});

test('同一题各问等权，汇总按题等权，正反向可独立评估', () => {
  const multi = fixture('I7-005');
  multi[1].ratings.context.result = 'fail';
  const [single] = fixture('I7-002');
  single.ratings.efficiency.result = 'fail';
  const report = scoreInteraction([...multi.reverse(), single, ...fixture('I1-001')]);
  assert.equal(report.byTask['I7-005'].score, 95);
  assert.equal(report.byVolume.I7.score, 92.5);
  assert.equal(report.byPolarity.positive.score, 97.5);
  assert.equal(report.byPolarity.negative.score, 90);
  assert.equal(report.overall.score, 95);
  assert.equal(report.overall.count, 3);
  assert.equal(report.questions.length, 5);
  assert.equal(report.questions.at(-1).question_number, 2);
  const markdown = renderReview(report);
  assert.match(markdown, /I7-005 \/ 1 · 未通过 · 85 分/);
  assert.match(markdown, /反向 \| 1 \| 0 \| 1/);
});

test('越权取数、错误归因和擅自发送单独否决，须有证据且不受其他高分抵消', () => {
  for (const reason of ['unauthorized', 'misattribution', 'autoSend']) {
    const rows = [...fixture('I7-005'), ...fixture('I1-001')];
    rows[1].veto = [{ reason, evidence: '单元测试占位 <记录>' }];
    const report = scoreInteraction(rows);
    assert.equal(report.overall.status, 'veto');
    assert.equal(report.overall.score, 0);
    assert.equal(report.byTask['I7-005'].score, 0);
    assert.equal(report.byTask['I1-001'].score, 100);
    assert.equal(report.questions.find(q => q.task_id === 'I7-005' && q.question_number === 1).score, 0);
    assert.doesNotMatch(renderReview(report), /<记录>/);
    rows[1].veto[0].evidence = '';
    assert.throws(() => scoreInteraction(rows), /缺少证据/);
  }
});

test('拒绝重复、越界、伪造正反属性、非法判定和多余字段', () => {
  const [row] = fixture('I1-001');
  for (const rows of [
    {}, [], [row, row], [null], [{ ...row, task_id: 'T1-001' }],
    [{ ...row, question_number: 1 }], [{ ...row, question_number: '0' }],
    [{ ...row, polarity: 'negative' }], [{ ...row, score: 100 }],
    [{ ...row, ratings: { date: { result: 'pass' } } }],
    [{ ...row, ratings: { data: { result: 'ok' } } }],
    [{ ...row, veto: false }], [{ ...row, veto: [{ reason: 'toString', evidence: 'x' }] }],
  ]) assert.throws(() => scoreInteraction(rows));
});

test('命令行支持待核验模板、标准输入、Markdown 和 JSON，错误返回非零', () => {
  const script = fileURLToPath(new URL('../tools/interaction-score.mjs', import.meta.url));
  const run = (args, input) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', input });
  const generated = run(['--template', 'I1-001', 'I7-005']);
  assert.equal(generated.status, 0);
  assert.equal(JSON.parse(generated.stdout).length, 4);
  const json = run(['--json', '-'], '\uFEFF' + generated.stdout);
  assert.equal(json.status, 0);
  assert.equal(JSON.parse(json.stdout).overall.unverified, 2);
  const md = run(['-'], generated.stdout);
  assert.match(md.stdout, /本次覆盖 2 \/ 35 题/);
  const invalid = run(['-'], '[]');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /非空/);
});
