// =============================================================
// taskFieldContract.test.ts: every task field the orchestrator reads has a writer (GATE-FIELDS-1).
//
// Why: lib/stuckSweep.js read o.round / o.rounds on a task, and nothing ever wrote either (the round is in attempts,
// lib/logic/attempt.js), so the silent key never changed between rounds and nobody saw it (audit 11.12, fixed in
// 50f85472). A lint rule sees one file; the writer of a task field is in another, so this contract test reads them all.
//
// How (static, plain text, no parser):
//   * Writers: (1) the fields an author sets in a task file (taskFields.AUTHOR); (2) every member assignment in
//     plugin/scripts/orchestrator (`x.field =`, `??=`, `||=`, `+=`, `++`, `x['field'] =`), which covers setStatus,
//     pick, receive and the other lib/logic writers; (3) a field the registry lists as written by the queue
//     (taskFields.WRITTEN) when the code also has it as an assignment or an object literal key (the object literals
//     passed to edit/Object.assign/spread into a task). A registry entry alone is not a writer.
//   * Reads: `o.<field>` and `task.<field>` (also `?.`) where that name is bound to a task: a callback on a task list
//     (`tasks.find((o) => ...)`, `queue.tasks.filter(o => ...)`), `for (const o of ...tasks...)`, or
//     `const o = tasks.find(...)` / `taskOf(...)` / `perId.get(...)` to the end of its block. Comments and string text
//     are blanked first (template `${}` parts stay code). `o` bound to anything else (options, results) is not read.
//   * A read field with no writer fails, unless ALLOW names that file and field with a reason (computed or legacy
//     fields, and known dead reads reported as findings). An ALLOW entry that no longer matches a read fails too.
//
// Red first: the fixture below is the read of 50f85472^ lib/stuckSweep.js (key of the silent state) and is caught.
// Pure: reads files only, starts no process.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const F = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js');
const TF_SRC = fs.readFileSync(
  path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'taskFields.js'),
  'utf8',
);
const ROOT = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

/** A field read on a task that has no writer, allowed with the reason (key: `<file relative to ROOT>|<field>`). */
const ALLOW: Record<string, string> = {
  'lib/logic/explain.js|cancelled':
    'fallback after o.done in the explain text; setStatus never writes o.cancelled (finding filed, harmless: o.changed follows)',
  'lib/tidy.js|worktree':
    'activeTaskFor matches o.worktree, which no writer sets (finding filed; the branch match carries the check)',
};

type Read = { file: string; line: number; field: string };

/** The source with comments, string and regex text blanked (same length, same lines); template `${}` stays code. */
function strip(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  const tpl: number[] = []; // brace depth inside each open `${`
  let last = '';
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      const e = src.indexOf('\n', i);
      const end = e < 0 ? n : e;
      out += blank(src.slice(i, end));
      i = end;
      continue;
    }
    if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      out += blank(src.slice(i, end));
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      out += c;
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += ' ';
        i++;
      }
      out += src[i] ?? '';
      i++;
      last = 'x';
      continue;
    }
    if (c === '`' || (c === '}' && tpl.length && tpl[tpl.length - 1] === 0)) {
      if (c === '}') tpl.pop();
      out += c;
      i++;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        if (src[i] === '$' && src[i + 1] === '{') {
          out += '${';
          i += 2;
          tpl.push(0);
          break;
        }
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (src[i] === '`') {
        out += '`';
        i++;
        last = 'x';
      }
      continue;
    }
    if (c === '/' && (last === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || /\breturn\s*$/.test(out.slice(-8)))) {
      out += '/';
      i++;
      let cls = false;
      while (i < n && src[i] !== '\n') {
        const ch = src[i];
        if (ch === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        if (ch === '[') cls = true;
        else if (ch === ']') cls = false;
        else if (ch === '/' && !cls) break;
        out += ' ';
        i++;
      }
      out += '/';
      i++;
      last = 'x';
      continue;
    }
    if (tpl.length && c === '{') tpl[tpl.length - 1]++;
    if (tpl.length && c === '}') tpl[tpl.length - 1]--;
    out += c;
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out;
}

/** Where a scope that starts at `pos` ends: a `{...}` block, or an expression up to `,` `;` or the closing bracket. */
function scopeEnd(code: string, pos: number): number {
  let i = pos;
  while (/\s/.test(code[i] ?? '')) i++;
  const block = code[i] === '{';
  let depth = 0;
  for (; i < code.length; i++) {
    const c = code[i];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (block && depth === 0) return i + 1;
      if (depth < 0) return i;
    } else if (!block && depth === 0 && (c === ',' || c === ';')) return i;
  }
  return code.length;
}

/** The end of the block around `pos`. */
function blockEnd(code: string, pos: number): number {
  let depth = 0;
  for (let i = pos; i < code.length; i++) {
    const c = code[i];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (depth < 0) return i;
    }
  }
  return code.length;
}

const LIST_OF_TASKS = /\btasks\b|\btaskOf\b|\bfindTask\b/;
const ONE_TASK = /\btasks\??\.find(?:Last)?\(|\btaskOf\(|\bfindTask\(|\b(?:perId|byId)\.get\(/;
const LIST_CALLBACK =
  /\btasks\??\.(?:find|findLast|findIndex|filter|map|flatMap|some|every|forEach|sort|reduce)\(\s*(?:\(\s*(?:[\w$]+\s*,\s*)?(o|task)\s*(?:,[^)]*)?\)|(o|task))\s*=>/g;

/** The ranges of `code` where `o` or `task` names a task: [start, end, name]. */
function taskRanges(code: string): [number, number, string][] {
  const out: [number, number, string][] = [];
  for (const m of code.matchAll(LIST_CALLBACK)) {
    const start = (m.index ?? 0) + m[0].length;
    out.push([start, scopeEnd(code, start), m[1] ?? m[2]]);
  }
  for (const m of code.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+(o|task)\s+of\s+([^)]*)\)/g)) {
    if (!LIST_OF_TASKS.test(m[2])) continue;
    const start = (m.index ?? 0) + m[0].length;
    out.push([start, scopeEnd(code, start), m[1]]);
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s+(o|task)\s*=\s*([^;\n]*)/g)) {
    if (!ONE_TASK.test(m[2])) continue;
    const start = m.index ?? 0;
    out.push([start, blockEnd(code, start + m[0].length - m[2].length), m[1]]);
  }
  return out;
}

const ASSIGN = /\.\s*([A-Za-z_$][\w$]*)\s*(?:=(?![=>])|\?\?=|\|\|=|&&=|\+=|-=|\+\+|--)/g;
const ASSIGN_QUOTED = /\[\s*['"]([A-Za-z_$][\w$]*)['"]\s*\]\s*(?:=(?![=>])|\?\?=|\|\|=|&&=)/g;
const CONST_NAME = /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*['"]([A-Za-z_$][\w$]*)['"]\s*;/g;
const ASSIGN_NAMED = /\[\s*([A-Z][A-Z0-9_]*)\s*\]\s*(?:=(?![=>])|\?\?=|\|\|=|&&=|:)/g;
const KEY =/[{,]\s*([A-Za-z_$][\w$]*)\s*(?::|(?=\s*[,}]))/g;
const READ =
  /(?<![\w$.])(o|task)\??\.([A-Za-z_$][\w$]*)(?![\w$])(?!\s*(?:\(|=(?![=>])|\?\?=|\|\|=|&&=|\+=|-=|\+\+|--))/g;

/** Writers and task reads of a set of sources (`name` is the path relative to ROOT). */
function scan(sources: { name: string; src: string }[]) {
  const assigned = new Set<string>();
  const keys = new Set<string>();
  const reads: Read[] = [];
  for (const { name, src } of sources) {
    const raw = strip(src);
    // Quoted keys and `['x'] =` need the string text, so they are read from the source with only comments blanked.
    for (const m of src.matchAll(ASSIGN_QUOTED)) assigned.add(m[1]);
    // A field name in a constant (`const FOLDED_INTO = 'folded_into'`, then `item[FOLDED_INTO] = hostId`).
    const named = new Map([...src.matchAll(CONST_NAME)].map((m) => [m[1], m[2]] as [string, string]));
    for (const m of src.matchAll(ASSIGN_NAMED)) if (named.has(m[1])) assigned.add(named.get(m[1]) as string);
    for (const m of raw.matchAll(ASSIGN)) assigned.add(m[1]);
    for (const m of raw.matchAll(KEY)) keys.add(m[1]);
    const ranges = taskRanges(raw);
    const lineStarts = [0];
    for (let i = 0; i < raw.length; i++) if (raw[i] === '\n') lineStarts.push(i + 1);
    const lineOf = (pos: number) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    };
    for (const m of raw.matchAll(READ)) {
      const at = m.index ?? 0;
      if (/\bdelete\s+$/.test(raw.slice(Math.max(0, at - 10), at))) continue;
      if (!ranges.some(([a, b, v]) => v === m[1] && at >= a && at < b)) continue;
      reads.push({ file: name, line: lineOf(at), field: m[2] });
    }
  }
  return { assigned, keys, reads };
}

/** The lists AUTHOR and WRITTEN of lib/taskFields.js (only KNOWN is exported). */
function registry(src: string, name: string): string[] {
  const m = src.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
  if (!m) throw new Error(`taskFields.js: no ${name} list`);
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
}
const AUTHOR = registry(TF_SRC, 'AUTHOR');
const WRITTEN = registry(TF_SRC, 'WRITTEN');

/** The task reads of `sources` that no writer sets. */
function unwritten(sources: { name: string; src: string }[]): Read[] {
  const { assigned, keys, reads } = scan(sources);
  const writers = new Set<string>([...AUTHOR, ...assigned, ...WRITTEN.filter((k) => assigned.has(k) || keys.has(k))]);
  return reads.filter((r) => !writers.has(r.field));
}

function orchestratorSources(): { name: string; src: string }[] {
  const out: { name: string; src: string }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(?:c?js|mjs)$/.test(e.name))
        out.push({ name: path.relative(ROOT, p).split(path.sep).join('/'), src: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(ROOT);
  return out;
}

describe('task field contract: a task field read in plugin/scripts/orchestrator has a writer', () => {
  it('reads the registry lists of lib/taskFields.js', () => {
    expect(AUTHOR).toContain('owned_files');
    expect(WRITTEN).toContain('attempts');
    expect(new Set([...AUTHOR, ...WRITTEN])).toEqual(new Set(F.KNOWN));
  });

  it('red first: catches the o.round / o.rounds read of 50f85472^ lib/stuckSweep.js (no writer)', () => {
    const old = [
      'function detect(tasks, silent) {',
      '  for (const s of silent) {',
      '    const o = tasks.find((x) => x.id === s.id);',
      "    out.push({ key: `silent:${s.id}:${o?.started ?? ''}:${o?.round ?? o?.rounds?.length ?? ''}` });",
      '  }',
      '}',
      'function start(o) { o.started = now(); o.attempts = []; o.resumed = []; }',
    ].join('\n');
    const found = unwritten([{ name: 'lib/stuckSweep.js', src: old }]);
    expect(found.map((r) => `${r.file}:${r.line} ${r.field}`)).toEqual([
      'lib/stuckSweep.js:4 round',
      'lib/stuckSweep.js:4 rounds',
    ]);
    // The fix (50f85472): the round comes from attempts / resumed, both registered writers.
    const fixed = old.replace('o?.round ?? o?.rounds?.length', 'o.attempts?.length ?? o.resumed?.length');
    expect(unwritten([{ name: 'lib/stuckSweep.js', src: fixed }])).toEqual([]);
  });

  it('counts an assignment anywhere as a writer, and skips comments, strings, deletes and a non-task o', () => {
    const src = [
      '// o.ghost in a comment is no read',
      "const msg = 'o.ghost in a string is no read';",
      'function opts(o) { return o.ghost; }',
      'for (const o of queue.tasks) { if (o.flag && o.named) delete o.gone; o.ttl += 1; }',
      "const NAMED = 'named';",
      'function set(t) { t.flag = true; t[NAMED] = 1; }',
      'queue.tasks.filter((o) => o.missing).map((o) => o.id);',
    ].join('\n');
    expect(unwritten([{ name: 'x.js', src }]).map((r) => `${r.line} ${r.field}`)).toEqual(['7 missing']);
  });

  it('a registry entry alone is no writer: the code must also write it', () => {
    const src = 'const o = tasks.find((x) => x.id === id);\nconsole.log(o.review_at);';
    expect(unwritten([{ name: 'y.js', src }]).map((r) => r.field)).toEqual(['review_at']);
    const withWriter = `${src}\nconst rec = { review_at: now };`;
    expect(unwritten([{ name: 'y.js', src: withWriter }])).toEqual([]);
  });

  const sources = orchestratorSources();
  const found = unwritten(sources);

  it('finds no task field read without a writer (outside ALLOW)', () => {
    // A sanity floor: the scan sees the task reads, so an empty result means something.
    expect(scan(sources).reads.length).toBeGreaterThan(500);
    const open = found.filter((r) => !ALLOW[`${r.file}|${r.field}`]).map((r) => `${r.file}:${r.line} ${r.field}`);
    expect(
      open,
      'a task field is read that nothing writes: write it, read the field that is written (attempts, resumed, ...), ' +
        'register an author field in lib/taskFields.js, or add the file and field to ALLOW with the reason',
    ).toEqual([]);
  });

  it('every ALLOW entry still matches a read (no stale entries)', () => {
    const seen = new Set(found.map((r) => `${r.file}|${r.field}`));
    expect(Object.keys(ALLOW).filter((k) => !seen.has(k))).toEqual([]);
  });
});
