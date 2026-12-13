import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { COL, FC, NET, PON, SRV, STO } from './device-domains.mjs';

export const deviceDomainModule = 'data/ic/engine/device-domains.mjs';

const symbolByLiteral = new Map([
  [COL, 'COL'],
  [FC, 'FC'],
  [NET, 'NET'],
  [PON, 'PON'],
  [SRV, 'SRV'],
  [STO, 'STO'],
]);

const literalsLongestFirst = [...symbolByLiteral.keys()].sort((a, b) => b.length - a.length);

function isIdentChar(char) {
  return char !== undefined && /[A-Za-z0-9_$]/.test(char);
}

function findLiteralSpans(raw) {
  const spans = [];
  const occupied = [];
  for (const literal of literalsLongestFirst) {
    let from = 0;
    while (from <= raw.length - literal.length) {
      const at = raw.indexOf(literal, from);
      if (at < 0) break;
      const before = at === 0 ? '' : raw[at - 1];
      const after = raw[at + literal.length] ?? '';
      const end = at + literal.length;
      const overlaps = occupied.some(span => at < span.end && end > span.start);
      if (!isIdentChar(before) && !isIdentChar(after) && !overlaps) {
        spans.push({ at, end, literal, symbol: symbolByLiteral.get(literal) });
        occupied.push({ start: at, end });
      }
      from = at + literal.length;
    }
  }
  spans.sort((a, b) => a.at - b.at);
  return spans;
}

function positionAt(source, index) {
  let line = 1;
  let column = 1;
  for (let i = 0; i < index; i++) {
    if (source[i] === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function driftMessage(filePath, line, column, literal, symbol) {
  return `${filePath}:${line}:${column}: 从 ${deviceDomainModule} 导入 ${symbol}，替换写死的设备域表名 '${literal}'。六域、站点五域、厂商五域分别使用 six、fiveSite、fiveVendor，告警标识列使用 alarmMednColumns。`;
}

/**
 * 找出源码里写死的设备域表名。注释不计入。
 * 返回的 start/end 指向字面量文本，enclosing 指向包含它的字符串或模板。
 */
export function findDeviceDomainLiteralDrift(source, filePath) {
  const hits = [];
  let index = 0;
  let line = 1;
  let column = 1;

  const advance = count => {
    for (let n = 0; n < count; n++) {
      if (source[index] === '\n') {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      index += 1;
    }
  };

  const pushSpans = (raw, contentStart, enclosing, { soleStatic = false } = {}) => {
    if (soleStatic && symbolByLiteral.has(raw)) {
      const { line: hitLine, column: hitColumn } = positionAt(source, contentStart);
      hits.push({
        file: filePath,
        line: hitLine,
        column: hitColumn,
        literal: raw,
        symbol: symbolByLiteral.get(raw),
        message: driftMessage(filePath, hitLine, hitColumn, raw, symbolByLiteral.get(raw)),
        start: contentStart,
        end: contentStart + raw.length,
        exactContent: true,
        enclosing,
      });
      return;
    }
    for (const span of findLiteralSpans(raw)) {
      const start = contentStart + span.at;
      const { line: hitLine, column: hitColumn } = positionAt(source, start);
      hits.push({
        file: filePath,
        line: hitLine,
        column: hitColumn,
        literal: span.literal,
        symbol: span.symbol,
        message: driftMessage(filePath, hitLine, hitColumn, span.literal, span.symbol),
        start,
        end: contentStart + span.end,
        exactContent: false,
        enclosing,
      });
    }
  };

  const scanCode = stop => {
    let depth = 0;
    while (index < source.length) {
      if (depth === 0 && stop()) return;
      if (source.startsWith('//', index)) {
        while (index < source.length && source[index] !== '\n') advance(1);
        continue;
      }
      if (source.startsWith('/*', index)) {
        advance(2);
        while (index < source.length && !source.startsWith('*/', index)) advance(1);
        if (index < source.length) advance(2);
        continue;
      }
      if (/[A-Za-z_$]/.test(source[index])) {
        const start = index;
        while (isIdentChar(source[index])) advance(1);
        const name = source.slice(start, index);
        if (symbolByLiteral.has(name) && /^\s*:/.test(source.slice(index))) {
          pushSpans(name, start, null, { soleStatic: true });
        }
        continue;
      }
      const quote = source[index];
      if (quote === "'" || quote === '"') {
        const stringStart = index;
        const startLine = line;
        const startColumn = column;
        advance(1);
        const contentStart = index;
        while (index < source.length && source[index] !== quote) {
          if (source[index] === '\\') advance(2);
          else advance(1);
        }
        const contentEnd = index;
        if (index < source.length) advance(1);
        pushSpans(source.slice(contentStart, contentEnd), contentStart, {
          start: stringStart,
          end: index,
          quote,
          contentStart,
          contentEnd,
          line: startLine,
          column: startColumn,
        }, { soleStatic: true });
        continue;
      }
      if (quote === '`') {
        const stringStart = index;
        const startLine = line;
        const startColumn = column;
        advance(1);
        const statics = [];
        let expressionCount = 0;
        let segmentStart = index;
        while (index < source.length) {
          if (source[index] === '\\') {
            advance(2);
            continue;
          }
          if (source[index] === '`') {
            statics.push({ start: segmentStart, end: index });
            advance(1);
            break;
          }
          if (source[index] === '$' && source[index + 1] === '{') {
            statics.push({ start: segmentStart, end: index });
            expressionCount += 1;
            advance(2);
            scanCode(() => source[index] === '}');
            if (source[index] === '}') advance(1);
            segmentStart = index;
            continue;
          }
          advance(1);
        }
        const enclosing = {
          start: stringStart,
          end: index,
          quote: '`',
          contentStart: statics[0]?.start ?? stringStart,
          contentEnd: statics.at(-1)?.end ?? index,
          line: startLine,
          column: startColumn,
        };
        if (expressionCount === 0 && statics.length === 1) {
          pushSpans(source.slice(statics[0].start, statics[0].end), statics[0].start, enclosing, { soleStatic: true });
        } else {
          for (const segment of statics) {
            pushSpans(source.slice(segment.start, segment.end), segment.start, enclosing);
          }
        }
        continue;
      }
      if (source[index] === '{') {
        depth += 1;
        advance(1);
        continue;
      }
      if (source[index] === '}') {
        if (depth === 0) {
          if (stop()) return;
          advance(1);
          continue;
        }
        depth -= 1;
        advance(1);
        continue;
      }
      advance(1);
    }
  };

  scanCode(() => false);
  return hits;
}

export function scanDeviceDomainModules(repoRoot) {
  const examsDir = join(repoRoot, 'data/ic/exams');
  const files = readdirSync(examsDir)
    .filter(name => name.endsWith('.mjs'))
    .map(name => join(examsDir, name));
  for (const name of [
    'engine/sql-helpers', 'engine/schema', 'engine/background', 'engine/scenario-builder',
    'generate', 'validate', 'icloud-category-profiles', 'icloud-alarm-profiles',
  ]) {
    files.push(join(repoRoot, 'data/ic', name + '.mjs'));
  }
  const hits = [];
  for (const file of files.sort()) {
    const path = relative(repoRoot, file).split(sep).join('/');
    const source = readFileSync(file, 'utf8');
    for (const hit of findDeviceDomainLiteralDrift(source, path)) {
      // These values are emitted as MECATEGORY and subClassName in generated records.
      const prefix = source.slice(0, hit.enclosing?.start ?? hit.start);
      if (hit.exactContent && hit.enclosing) {
        if (path === 'data/ic/icloud-alarm-profiles.mjs' && /\[(STO|PON|FC)\]:\s*$/.test(prefix)) continue;
        if (path === 'data/ic/engine/background.mjs' && /row\.subClassName\s*=\s*fc\s*\?\s*$/.test(prefix)) continue;
      }
      hits.push(hit);
    }
  }
  return hits;
}
