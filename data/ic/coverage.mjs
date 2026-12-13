import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSqlHelpers } from './engine/sql-helpers.mjs';
import { volumes as defaultVolumes } from './exams/registry.mjs';

/** 结构化覆盖检查失败错误，携带失败项明细数组与完整报告。 */
export class ExamCoverageError extends Error {
  constructor(message, { failures = [], report = null } = {}) {
    super(message);
    this.name = 'ExamCoverageError';
    this.failures = failures;
    this.report = report;
  }
}

function listQuestionFiles(dir) {
  return readdirSync(dir)
    .filter(f => /\.md$/i.test(f) && f.toUpperCase() !== 'README.MD')
    .sort()
    .map(f => join(dir, f));
}

// Witnesses check the conditions in each task, not an expected answer. Counts
// are minimum scenario coverage; ranking and presentation remain exam work.
export function checkExamCoverage(db, directory, {
  anchor,
  timeZone = 'UTC',
  volumes: requestedVolumes,
  registry = defaultVolumes,
  throwOnFailure = true,
  tables: mutatedTables,
} = {}) {
  const sql = createSqlHelpers(anchor, timeZone);

  const activeVolumes = requestedVolumes?.length
    ? requestedVolumes.map(id => {
      const vol = registry.find(v => v.id === id);
      if (!vol) throw new ExamCoverageError(`Unknown exam volume: ${id}`, { failures: [] });
      return vol;
    })
    : [...registry];

  // 全量检查时核对题库目录下不存在未登记在 registry 的考卷目录
  if (!requestedVolumes?.length) {
    const registeredIds = new Set(registry.map(v => v.id));
    const dirEntries = readdirSync(directory, { withFileTypes: true }).filter(x => x.isDirectory());
    const extraDirs = dirEntries
      // R/ 为周回归清单，不是考题卷
      .filter(x => x.name !== 'R' && !registeredIds.has(x.name) && listQuestionFiles(join(directory, x.name)).length > 0)
      .map(x => x.name);
    if (extraDirs.length) {
      throw new ExamCoverageError(
        `Unregistered exam question directories: ${extraDirs.join(', ')}`,
        { failures: extraDirs.map(id => ({ id, volume: id, checkIndex: -1, rows: 0, minimum: 0, sql: '' })) },
      );
    }
  }

  const catalog = new Map();
  const byVolume = new Map();

  for (const volume of activeVolumes) {
    const prefix = `${volume.id}-`;
    const registeredIds = [];
    const assertOwnedId = id => {
      if (!id.startsWith(prefix)) {
        throw new Error(`Volume ${volume.id} cannot register witness ${id} outside prefix ${prefix}`);
      }
      if (catalog.has(id)) {
        throw new Error(`Duplicate exam coverage: ${id}`);
      }
    };
    const w = {
      add(ids, witnessSql, minimum = 1, note) {
        for (const id of ids.split(' ').filter(Boolean)) {
          assertOwnedId(id);
          registeredIds.push(id);
          catalog.set(id, {
            volume: volume.id,
            checks: [{ sql: witnessSql, minimum }],
            ...(note ? { interpretation: note } : {}),
          });
        }
      },
      extra(id, witnessSql, minimum = 1) {
        if (!id.startsWith(prefix)) {
          throw new Error(`Volume ${volume.id} cannot extend witness ${id} outside prefix ${prefix}`);
        }
        const entry = catalog.get(id);
        if (!entry) throw new Error(`Unknown witness ${id} for volume ${volume.id}`);
        entry.checks.push({ sql: witnessSql, minimum });
      },
      boundary(id, boundary) {
        assertOwnedId(id);
        registeredIds.push(id);
        catalog.set(id, { volume: volume.id, checks: [], boundary });
      },
    };
    volume.registerWitnesses(w, sql);
    byVolume.set(volume.id, registeredIds);
  }

  // 反例裁剪选项：传入被改表名集合（数组或 Set）时，只执行 SQL 文本引用了其中至少
  // 一张表的见证，其余如实标为 skipped（不填 rows/passed）且不进入失败清单；未传或
  // 为空时与全量检查完全一致。引用按单词边界、大小写不敏感做保守匹配，宁可多跑。
  const tableNames = mutatedTables ? [...mutatedTables] : null;
  const tablePatterns = tableNames?.length
    ? tableNames.map(t => new RegExp(`(^|[^A-Za-z0-9_])${String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_]|$)`, 'i'))
    : null;

  // 按卷执行三方题量核对：目录 .md 数 === volume.questionCount === 该卷注册见证数
  const results = [];
  const failures = [];

  for (const volume of activeVolumes) {
    const volDir = join(directory, volume.id);
    const files = listQuestionFiles(volDir);
    const registeredIds = byVolume.get(volume.id) ?? [];
    if (files.length !== volume.questionCount || registeredIds.length !== volume.questionCount) {
      throw new ExamCoverageError(
        `Exam inventory mismatch for volume ${volume.id}: files=${files.length}, declared=${volume.questionCount}, witnesses=${registeredIds.length}`,
        {
          failures: [{
            id: `${volume.id}-INVENTORY`,
            volume: volume.id,
            checkIndex: -1,
            rows: files.length,
            minimum: volume.questionCount,
            sql: '',
          }],
        },
      );
    }

    const seenIds = new Set();
    for (const file of files) {
      const id = basename(file).replace(/\.md$/i, '');
      const source = readFileSync(file, 'utf8');
      const spec = catalog.get(id);
      if (!spec || spec.volume !== volume.id) {
        throw new ExamCoverageError(`No data coverage contract for question ${id} in volume ${volume.id}`, {
          failures: [{ id, volume: volume.id, checkIndex: -1, rows: 0, minimum: 1, sql: '' }],
        });
      }
      const task = source.split('## 任务')[1]?.split('## ')[0]?.trim();
      if (!task) throw new Error(`Question ${id} has no task`);
      seenIds.add(id);

      const checks = spec.checks.map((check, checkIndex) => {
        // 裁剪模式下未引用被改表的见证直接跳过，沿用调用方先前的全量检查基线结论
        if (tablePatterns && !tablePatterns.some(re => re.test(check.sql))) {
          return { ...check, skipped: true };
        }
        const rows = db.prepare(`SELECT count(*) n FROM (${check.sql})`).get().n;
        const passed = rows >= check.minimum;
        if (!passed) {
          failures.push({ id, volume: volume.id, checkIndex, rows, minimum: check.minimum, sql: check.sql });
        }
        return { ...check, rows, passed };
      });

      results.push({
        id,
        volume: volume.id,
        task,
        sha256: createHash('sha256').update(source).digest('hex'),
        status: spec.boundary ? 'capability-boundary' : spec.interpretation ? 'requires-interpretation' : 'data-answerable',
        checks,
        ...(spec.interpretation ? { interpretation: spec.interpretation } : {}),
        ...(spec.boundary ? { boundary: spec.boundary } : {}),
      });
    }

    const missing = registeredIds.filter(id => !seenIds.has(id));
    if (missing.length) {
      throw new ExamCoverageError(
        `Exam inventory mismatch for volume ${volume.id}: missing files for ${missing.join(', ')}`,
        { failures: missing.map(id => ({ id, volume: volume.id, checkIndex: -1, rows: 0, minimum: 1, sql: '' })) },
      );
    }
  }

  const report = {
    format: 'ic-exam-coverage/v1',
    anchor: sql.iso(sql.end),
    timeZone: sql.calendar.timeZone,
    questions: results.length,
    volumes: activeVolumes.map(v => v.id),
    passed: failures.length === 0,
    results,
    failures,
  };

  if (failures.length && throwOnFailure) {
    const summary = failures
      .map(f => `${f.id}[#${f.checkIndex}]: ${f.rows}/${f.minimum} witnesses: ${f.sql}`)
      .join('\n');
    throw new ExamCoverageError(`Exam data coverage failed:\n${summary}`, { failures, report });
  }

  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  let volumes;
  let timeZone = 'UTC';
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--volumes' || arg.startsWith('--volumes=')) {
      const raw = arg === '--volumes' ? args[++i] : arg.slice('--volumes='.length);
      if (raw === undefined || raw.startsWith('--')) {
        throw new Error('Missing value for --volumes');
      }
      volumes = raw.split(',').map(s => s.trim()).filter(Boolean);
      if (!volumes.length) {
        throw new Error('--volumes must specify at least one volume');
      }
    } else if (arg === '--time-zone' || arg.startsWith('--time-zone=')) {
      const raw = arg === '--time-zone' ? args[++i] : arg.slice('--time-zone='.length);
      if (raw === undefined || !raw.trim() || raw.startsWith('--')) {
        throw new Error('Missing or empty value for --time-zone');
      }
      timeZone = raw;
    } else {
      positional.push(arg);
    }
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(positional[0], { readOnly: true });
  try {
    console.log(JSON.stringify(checkExamCoverage(db, positional[1], { anchor: positional[2], timeZone, volumes }), null, 2));
  } finally {
    db.close();
  }
}
