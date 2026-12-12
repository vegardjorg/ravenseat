// =============================================================
// waitBounds.test.ts: the standing guard "no wait without a bound, no child process without a timeout, no lock without
// stale detection" (LH-T5, plans/lock-hang-audit-2026-12-07.md section 4).
//
// A static scan of the orchestrator's code (SCAN_DIR, never the test folders) with four rules:
//   loop     a `for (;;)` / `while (true)` loop whose body sleeps, pauses or polls, in a function with no deadline
//            identifier (deadline, maxWait, waitMs, until, timeoutMs/timeoutSec, cap)
//   spawn    a spawnSync/execFileSync of process.execPath, gates.mjs, queue.mjs or with a shell, with no `timeout` option
//   acquire  a call to acquire/acquireWait with no waitMs/maxWaitMs, when the called function has no wait bound of its own
//   holder   a lock holder record (holder.json, owner-*.json, *.pid) written without `started` and a beat or cap field
// Every hit that exists today has an entry in wait-bounds.json (rule, file, a piece of the hit's line, reason and the
// task that removes it). The test fails on a hit without an entry (new code added an unbounded wait), and on an entry
// that matches no hit (the code was fixed: take the entry out, so it cannot cover a new hit later).
//
// It is a heuristic, not a parser: comments and string contents are blanked before the rules look at the code, braces are
// counted on that text. A false hit gets an allowlist entry with the reason; it is not a reason to weaken a rule.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/** The repo root: found from here by looking for the orchestrator, so the scan holds when this file moves (TST-1). */
function repoRoot(from: string): string {
  let dir = from;
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, 'plugin', 'scripts', 'orchestrator', 'gates.mjs'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  throw new Error(`waitBounds: no repo root above ${from}`);
}

/** The scan root and the allowlist, relative to the repo root. Constants: a move of the tests does not change them. */
const SCAN_DIR = 'plugin/scripts/orchestrator';
const ALLOWLIST = 'plugin/scripts/orchestrator/wait-bounds.json';
const SKIP_DIRS = new Set(['__tests__', 'tests', 'node_modules', 'fixtures', 'demo-data']);
const CODE_EXT = /\.(?:js|mjs|cjs)$/;

type Rule = 'loop' | 'spawn' | 'acquire' | 'holder';
type Hit = { rule: Rule; file: string; line: number; text: string };
type Entry = { rule: Rule; file: string; match: string; count?: number; reason: string; task: string };

// ---------- masking: comments (and optionally string contents) become spaces, offsets and lines stay ----------

function mask(src: string, { strings }: { strings: boolean }): string {
  const out = src.split('');
  const n = src.length;
  const blank = (a: number, b: number) => {
    for (let k = a; k < Math.min(b, n); k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const blankStr = (a: number, b: number) => {
    if (strings) blank(a, b);
  };
  const REGEX_BEFORE = '(,=:[!&|?{};+-*%<>~^';
  function code(start: number, inTemplate: boolean): number {
    let i = start;
    let depth = 0;
    let prev = '';
    while (i < n) {
      const c = src[i];
      const d = src[i + 1];
      if (c === '/' && d === '/') {
        let j = src.indexOf('\n', i);
        if (j < 0) j = n;
        blank(i, j);
        i = j;
        continue;
      }
      if (c === '/' && d === '*') {
        let j = src.indexOf('*/', i + 2);
        j = j < 0 ? n : j + 2;
        blank(i, j);
        i = j;
        continue;
      }
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
        blankStr(i + 1, j);
        i = j + 1;
        prev = 'a';
        continue;
      }
      if (c === '`') {
        i = template(i + 1);
        prev = 'a';
        continue;
      }
      if (c === '/') {
        const before = src.slice(Math.max(0, i - 12), i);
        if (prev === '' || REGEX_BEFORE.includes(prev) || /\b(?:return|typeof|case|void|in|of)\s*$/.test(before)) {
          let j = i + 1;
          let inClass = false;
          while (j < n && src[j] !== '\n') {
            if (src[j] === '\\') {
              j += 2;
              continue;
            }
            if (src[j] === '[') inClass = true;
            else if (src[j] === ']') inClass = false;
            else if (src[j] === '/' && !inClass) break;
            j++;
          }
          blankStr(i + 1, j);
          i = j + 1;
          prev = 'a';
          continue;
        }
      }
      if (c === '{') depth++;
      if (c === '}') {
        if (inTemplate && depth === 0) return i + 1;
        depth--;
      }
      if (!/\s/.test(c)) prev = /[\w$)\]]/.test(c) ? 'a' : c;
      i++;
    }
    return n;
  }
  function template(start: number): number {
    let i = start;
    while (i < n) {
      if (src[i] === '\\') {
        blankStr(i, i + 2);
        i += 2;
        continue;
      }
      if (src[i] === '`') return i + 1;
      if (src[i] === '$' && src[i + 1] === '{') {
        i = code(i + 2, true);
        continue;
      }
      blankStr(i, i + 1);
      i++;
    }
    return n;
  }
  code(0, false);
  return out.join('');
}

const OPEN: Record<string, string> = { '(': ')', '{': '}', '[': ']' };

/** The index of the bracket that closes the one at `at` (masked text), or the end of the text. */
function closeOf(m: string, at: number): number {
  const open = m[at];
  const close = OPEN[open];
  let depth = 0;
  for (let k = at; k < m.length; k++) {
    if (m[k] === open) depth++;
    else if (m[k] === close && --depth === 0) return k;
  }
  return m.length - 1;
}

/** The index of the bracket that opens the one closing at `at` (masked text), or -1. */
function openOf(m: string, at: number): number {
  const close = m[at];
  const open = close === ')' ? '(' : close === '}' ? '{' : '[';
  let depth = 0;
  for (let k = at; k >= 0; k--) {
    if (m[k] === close) depth++;
    else if (m[k] === open && --depth === 0) return k;
  }
  return -1;
}

const lineAt = (src: string, at: number) => src.slice(0, at).split('\n').length;
const lineText = (src: string, line: number) => (src.split('\n')[line - 1] ?? '').trim();

/** [start, end] of the function around `at` (from its parameter list to its closing brace); the whole file at top level. */
function scopeOf(m: string, at: number): [number, number] {
  let p = at;
  for (;;) {
    let depth = 0;
    let k = p - 1;
    for (; k >= 0; k--) {
      if (m[k] === '}') depth++;
      else if (m[k] === '{') {
        if (depth === 0) break;
        depth--;
      }
    }
    if (k < 0) return [0, m.length];
    const head = m.slice(0, k).trimEnd();
    if (head.endsWith('=>')) {
      const arrow = head.slice(0, -2).trimEnd();
      const start = arrow.endsWith(')') ? openOf(m, arrow.length - 1) : Math.max(0, arrow.length - 40);
      return [Math.max(0, start), closeOf(m, k)];
    }
    if (head.endsWith(')')) {
      const paren = openOf(m, head.length - 1);
      const word = /([\w$]+)\s*$/.exec(m.slice(0, Math.max(0, paren)))?.[1] ?? '';
      if (paren >= 0 && !['if', 'for', 'while', 'switch', 'catch', 'with'].includes(word)) return [paren, closeOf(m, k)];
    }
    p = k;
  }
}

/** All declarations of `name` in the file (comment-masked text): `const name = ...;` statements and `function name(...)`. */
function declsOf(src: string, m: string, name: string): string[] {
  const out: string[] = [];
  const esc = name.replace(/[$]/g, '\\$');
  for (const r of m.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${esc}\\s*=`, 'g'))) {
    let k = r.index! + r[0].length;
    let depth = 0;
    for (; k < m.length; k++) {
      const c = m[k];
      if (c in OPEN) depth++;
      else if (c === ')' || c === '}' || c === ']') depth--;
      if (depth < 0 || (depth === 0 && (c === ';' || c === '\n'))) break;
    }
    out.push(src.slice(r.index!, k));
  }
  for (const r of m.matchAll(new RegExp(`\\bfunction\\s*\\*?\\s*${esc}\\s*\\(`, 'g'))) {
    const paren = r.index! + r[0].length - 1;
    const brace = m.indexOf('{', closeOf(m, paren));
    if (brace >= 0) out.push(src.slice(r.index!, closeOf(m, brace) + 1));
  }
  return out;
}

const NOT_NAMES = new Set(['const', 'let', 'var', 'new', 'return', 'function', 'JSON', 'String', 'Date', 'process', 'true', 'false', 'null', 'path', 'fs']);

/**
 * `text` plus the declarations of the names in it, `depth` levels deep (a cheap stand-in for following the values). A
 * name declared inside `scope` (the function around the use) is taken from there only; otherwise from the whole file.
 * `a.b` follows only the `b:` lines of a's declarations, so one property of a paths object does not stand for all.
 */
function resolved(src: string, m: string, text: string, depth: number, scope: [number, number] = [0, m.length]): string {
  const local = (name: string) => {
    const inner = declsOf(src.slice(scope[0], scope[1] + 1), m.slice(scope[0], scope[1] + 1), name);
    return inner.length ? inner : declsOf(src, m, name);
  };
  const member = /^\s*([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*$/.exec(text);
  if (member) {
    const props = local(member[1])
      .map((d) => resolved(src, m, d, 1))
      .join('\n')
      .split('\n')
      .filter((l) => new RegExp(`\\b${member[2].replace(/[$]/g, '\\$')}\\s*:`).test(l));
    return `${text}\n${props.join('\n')}`;
  }
  let all = text;
  let frontier = text;
  const seen = new Set<string>();
  for (let d = 0; d < depth; d++) {
    let next = '';
    for (const [name] of frontier.matchAll(/\b[A-Za-z_$][\w$]*\b/g)) {
      if (seen.has(name) || NOT_NAMES.has(name)) continue;
      seen.add(name);
      for (const decl of d === 0 ? local(name) : declsOf(src, m, name)) next += `\n${decl}`;
    }
    all += next;
    frontier = next;
  }
  return all;
}

// ---------- the four rules ----------

const LOOP_RE = /\bfor\s*\(\s*;\s*;\s*\)|\bwhile\s*\(\s*(?:true|1)\s*\)/g;
const SLEEP_RE = /\b\w*(?:sleep|Sleep|pause|Pause|poll|Poll|delay|Delay)\w*\b|\bAtomics\s*\.\s*wait\b|\bsetTimeout\b/;
const DEADLINE_RE =
  /\b\w*(?:[dD]eadline|DEADLINE|[mM]axWait|MAX_WAIT|[wW]aitMs|WAIT_MS|[uU]ntil|UNTIL|[tT]imeoutMs|[tT]imeoutSec|TIMEOUT_MS|TIMEOUT_SEC)\w*\b|\b\w*(?:cap|Cap|CAP)(?:Ms|Sec|_MS|_SEC)?\b/;
const SPAWN_RE = /\b(?:spawnSync|execFileSync)\s*\(/g;
const CHILD_RE = /process\.execPath|gates\.mjs|queue\.mjs/;
const SHELL_RE = /\bshell\s*(?::(?!\s*false\b)|[,}])/;
const ACQUIRE_RE = /\b(?:([\w$]+)\s*\.\s*)?(acquire|acquireWait)\s*\(/g;
const WAIT_ARG_RE = /\b(?:waitMs|maxWaitMs)\b/;
const WRITE_RE = /\b(?:writeFileSync|writeFile|appendFileSync|writeJson\w*)\s*\(/g;
const HOLDER_PATH_RE = /holder\.json|owner-[^'"`\s]*\.json|\.pid(?=['"`])|\bpidFile\b|\bPID_FILE\b/;
const STARTED_RE = /\bstarted\w*\b/;
const BEAT_RE = /\b\w*(?:beat|Beat|BEAT)\w*\b|\b\w*(?:cap|Cap|CAP)(?:Ms|Sec|_MS|_SEC)?\b|\bhardSec\b|\bmaxHeld\w*|\bexpires\w*/;

/** The module a local alias points to (`const X = require('./a')`, `import * as X from './a'`), as an absolute file. */
function aliasFile(file: string, src: string, alias: string): string | null {
  const esc = alias.replace(/[$]/g, '\\$');
  const r =
    new RegExp(`\\b(?:const|let|var)\\s+${esc}\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]`).exec(src) ??
    new RegExp(`\\bimport\\s+(?:\\*\\s+as\\s+)?${esc}\\s+from\\s+['"]([^'"]+)['"]`).exec(src);
  if (!r || !r[1].startsWith('.')) return null;
  // A createRequire() bound to another folder (cli/merge/lock.mjs requires './lib/...' from the orchestrator folder):
  // the file's own folder first, then the folders above it.
  let dir = path.dirname(file);
  for (let up = 0; up < 6; up++) {
    const base = path.resolve(dir, r[1]);
    for (const f of [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`]) if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** True when the function `name` in `file` has a wait bound of its own (a waitMs/maxWaitMs parameter or option it passes). */
function calleeBounded(file: string, name: string): boolean {
  let src: string;
  try {
    src = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  const m = mask(src, { strings: true });
  return declsOf(src, m, name).some((d) => WAIT_ARG_RE.test(mask(d, { strings: true })));
}

function scanFile(abs: string, rel: string): Hit[] {
  const src = fs.readFileSync(abs, 'utf8');
  const m = mask(src, { strings: true });
  const mc = mask(src, { strings: false });
  const hits: Hit[] = [];
  const hit = (rule: Rule, at: number) => {
    const line = lineAt(src, at);
    hits.push({ rule, file: rel, line, text: lineText(src, line) });
  };

  for (const r of m.matchAll(LOOP_RE)) {
    const after = r.index! + r[0].length;
    const brace = after + (/^\s*/.exec(m.slice(after))?.[0].length ?? 0);
    if (m[brace] !== '{') continue;
    const body = m.slice(brace, closeOf(m, brace) + 1);
    if (!SLEEP_RE.test(body)) continue;
    const [a, b] = scopeOf(m, r.index!);
    if (!DEADLINE_RE.test(m.slice(a, b + 1))) hit('loop', r.index!);
  }

  const childNames = [...mc.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]*)/g)]
    .filter((d) => /gates\.mjs|queue\.mjs/.test(d[2]))
    .map((d) => d[1]);
  for (const r of m.matchAll(SPAWN_RE)) {
    const open = r.index! + r[0].length - 1;
    const call = mc.slice(open, closeOf(m, open) + 1);
    const named = childNames.some((nm) => new RegExp(`\\b${nm.replace(/[$]/g, '\\$')}\\b`).test(call));
    if (!CHILD_RE.test(call) && !SHELL_RE.test(call) && !named) continue;
    if (/\btimeout\b/.test(call)) continue;
    // Options handed in as a variable: a `timeout:` in the same function counts.
    if (/(?:,\s*([\w$.]+)\s*\)$)|\.\.\.[\w$]+/.test(call.replace(/\s+/g, ' ')) && /\btimeout\s*:/.test(mc.slice(...scopeOf(m, open)))) continue;
    hit('spawn', r.index!);
  }

  for (const r of m.matchAll(ACQUIRE_RE)) {
    const open = r.index! + r[0].length - 1;
    const close = closeOf(m, open);
    const before = m.slice(Math.max(0, r.index! - 12), r.index!);
    const tail = m.slice(close + 1, close + 6).trimStart();
    if (/\bfunction\s*\*?\s*$/.test(before) || tail.startsWith('{') || tail.startsWith('=>')) continue; // a definition
    if (WAIT_ARG_RE.test(m.slice(open, close + 1))) continue;
    const target = r[1] ? aliasFile(abs, src, r[1]) : abs;
    if (target && calleeBounded(target, r[2])) continue;
    hit('acquire', r.index!);
  }

  for (const r of m.matchAll(WRITE_RE)) {
    const open = r.index! + r[0].length - 1;
    const close = closeOf(m, open);
    let comma = -1;
    let depth = 0;
    for (let k = open + 1; k < close; k++) {
      if (m[k] in OPEN) depth++;
      else if (m[k] === ')' || m[k] === '}' || m[k] === ']') depth--;
      else if (m[k] === ',' && depth === 0) {
        comma = k;
        break;
      }
    }
    if (comma < 0) continue;
    const scope = scopeOf(m, open);
    const where = resolved(src, mc, mc.slice(open + 1, comma), 3, scope);
    if (!HOLDER_PATH_RE.test(where)) continue;
    const record = mask(resolved(src, mc, mc.slice(comma + 1, close), 3, scope), { strings: true });
    if (!STARTED_RE.test(record) || !BEAT_RE.test(record)) hit('holder', r.index!);
  }
  return hits;
}

/** Every hit under `root` (the test folders and node_modules left out), files relative to `root` with forward slashes. */
function scan(root: string): Hit[] {
  const hits: Hit[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(abs);
      } else if (CODE_EXT.test(e.name)) {
        hits.push(...scanFile(abs, path.relative(root, abs).split(path.sep).join('/')));
      }
    }
  };
  walk(root);
  return hits;
}

const TASK_RE = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;

/** What is wrong between the hits and the allowlist; [] when every hit is listed and every entry still matches. */
function check(hits: Hit[], entries: Entry[]): string[] {
  const problems: string[] = [];
  const used = new Set<Hit>();
  for (const e of entries) {
    const label = `${e.rule} ${e.file} "${e.match}"`;
    if (!e.reason?.trim()) problems.push(`entry ${label}: no reason`);
    if (!TASK_RE.test(e.task ?? '')) problems.push(`entry ${label}: task "${e.task}" is not a task id (the task that removes the hit)`);
    if (!e.match?.trim()) problems.push(`entry ${label}: empty match`);
    const mine = hits.filter((h) => h.rule === e.rule && h.file === e.file && e.match && h.text.includes(e.match));
    const want = e.count ?? 1;
    if (!mine.length) problems.push(`STALE entry ${label} (${e.task}): no hit any more; the code was fixed, take the entry out of ${ALLOWLIST}`);
    else if (mine.length !== want) problems.push(`entry ${label}: matches ${mine.length} hits, expected ${want} (${mine.map((h) => `${h.file}:${h.line}`).join(', ')})`);
    for (const h of mine) used.add(h);
  }
  for (const h of hits) {
    if (used.has(h)) continue;
    const why = {
      loop: 'a for(;;)/while(true) loop that sleeps or polls, with no deadline in its function',
      spawn: 'a child process (node, gates.mjs, queue.mjs or a shell) with no timeout option',
      acquire: 'acquire/acquireWait with no waitMs/maxWaitMs, and the called function has no bound of its own',
      holder: 'a lock holder record without `started` and a beat or cap field',
    }[h.rule];
    problems.push(`UNBOUNDED ${h.rule} at ${h.file}:${h.line}: ${why}: ${h.text}`);
  }
  return problems;
}

// ---------- tests ----------

const REPO = repoRoot(__dirname);
const temps: string[] = [];
afterAll(() => {
  for (const t of temps) fs.rmSync(t, { recursive: true, force: true });
});

function plant(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-bounds-'));
  temps.push(dir);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const VIOLATIONS = {
  'lib/slot.js': [
    "const GQ = require('./gq');",
    'async function waitForSlot(root) {',
    '  for (;;) {',
    '    if (tryIt(root)) return true;',
    '    await sleep(500); // poll',
    '  }',
    '}',
    'async function other() {',
    '  return GQ.acquireWait({ root: "x", slots: 1 });',
    '}',
    'function writeHolder(dir) {',
    "  const holder = { pid: process.pid, host: 'h' };",
    "  fs.writeFileSync(path.join(dir, 'holder.json'), JSON.stringify(holder));",
    '}',
  ].join('\n'),
  'lib/gq.js': 'async function acquireWait({ root, slots, pollMs = 50 }) {\n  return root;\n}\nmodule.exports = { acquireWait };\n',
  'cli/run.mjs': "export const go = () => spawnSync(process.execPath, [path.join(HERE, 'gates.mjs'), '--full'], { stdio: 'inherit' });\n",
};

const FIXED = {
  'lib/slot.js': [
    "const GQ = require('./gq');",
    'async function waitForSlot(root, { maxWaitMs = 60_000 } = {}) {',
    '  const deadline = Date.now() + maxWaitMs;',
    '  for (;;) {',
    '    if (tryIt(root) || Date.now() > deadline) return true;',
    '    await sleep(500);',
    '  }',
    '}',
    'async function other() {',
    '  return GQ.acquireWait({ root: "x", slots: 1 });',
    '}',
    'function writeHolder(dir) {',
    "  const holder = { pid: process.pid, started: new Date().toISOString(), beatAt: null };",
    "  fs.writeFileSync(path.join(dir, 'holder.json'), JSON.stringify(holder));",
    '}',
  ].join('\n'),
  'lib/gq.js': 'async function acquireWait({ root, slots, pollMs = 50, maxWaitMs = 1000 }) {\n  return root;\n}\nmodule.exports = { acquireWait };\n',
  'cli/run.mjs': "export const go = () => spawnSync(process.execPath, [path.join(HERE, 'gates.mjs'), '--full'], { stdio: 'inherit', timeout: 600_000 });\n",
};

const ENTRIES: Entry[] = [
  { rule: 'loop', file: 'lib/slot.js', match: 'for (;;)', reason: 'planted', task: 'LH-T2' },
  { rule: 'acquire', file: 'lib/slot.js', match: 'GQ.acquireWait', reason: 'planted', task: 'GQ-1' },
  { rule: 'holder', file: 'lib/slot.js', match: 'holder.json', reason: 'planted', task: 'LH-T2' },
  { rule: 'spawn', file: 'cli/run.mjs', match: "'gates.mjs'", reason: 'planted', task: 'LH-T3' },
];

describe('waitBounds scanner (red first on planted code)', () => {
  it('flags each of the four rules in planted code with no allowlist', () => {
    const hits = scan(plant(VIOLATIONS));
    expect(hits.map((h) => `${h.rule} ${h.file}:${h.line}`).sort()).toEqual(
      ['acquire lib/slot.js:9', 'holder lib/slot.js:13', 'loop lib/slot.js:3', 'spawn cli/run.mjs:1'].sort(),
    );
    const problems = check(hits, []);
    expect(problems).toHaveLength(4);
    expect(problems.every((p) => p.startsWith('UNBOUNDED'))).toBe(true);
  });

  it('passes when every hit has an allowlist entry with a reason and a task', () => {
    expect(check(scan(plant(VIOLATIONS)), ENTRIES)).toEqual([]);
  });

  it('fails on a stale entry once the code is fixed', () => {
    const fixed = scan(plant(FIXED));
    expect(fixed).toEqual([]);
    const problems = check(fixed, ENTRIES);
    expect(problems).toHaveLength(4);
    expect(problems.every((p) => p.startsWith('STALE'))).toBe(true);
  });

  it('refuses an entry without a reason or a task id, and one that covers more hits than it says', () => {
    const dir = plant({ 'a.js': 'function a() { spawnSync(process.execPath, ["x"]); spawnSync(process.execPath, ["y"]); }\n' });
    const hits = scan(dir);
    expect(hits).toHaveLength(2);
    const problems = check(hits, [{ rule: 'spawn', file: 'a.js', match: 'spawnSync', reason: ' ', task: 'later' }]);
    expect(problems.some((p) => p.includes('no reason'))).toBe(true);
    expect(problems.some((p) => p.includes('not a task id'))).toBe(true);
    expect(problems.some((p) => p.includes('matches 2 hits, expected 1'))).toBe(true);
  });

  it('does not read comments or strings as code, and skips the test folders', () => {
    const dir = plant({
      'ok.js': [
        '// for (;;) { sleep(1) }',
        "const s = 'while (true) { pause() }';",
        'const r = /for\\(;;\\)/;',
        'function f(timeoutMs) { for (;;) { if (Date.now() > timeoutMs) break; sleep(5); } }',
        "function g() { return spawnSync('git', ['status']); }",
        "function h() { return spawnSync(process.execPath, ['x'], { timeout: 1000 }); }",
        "function k() { return spawnSync(cmd, args, { shell: false }); }",
      ].join('\n'),
      '__tests__/bad.test.js': 'for (;;) { sleep(1) }\n',
    });
    expect(scan(dir)).toEqual([]);
  });
});

describe('waitBounds on the orchestrator', () => {
  const root = path.join(REPO, SCAN_DIR);
  const hits = scan(root);
  const entries: Entry[] = JSON.parse(fs.readFileSync(path.join(REPO, ALLOWLIST), 'utf8')).entries;

  it("finds the audit's known unbounded places (the scan works on the real code)", () => {
    const at = (rule: Rule, file: string, text: string) => hits.some((h) => h.rule === rule && h.file === file && h.text.includes(text));
    // lib/gateQueue.js's slot wait loop got its deadline in GQ-1 (the merge of main), so it is no longer a hit
    // LH-T3 bounded the merge steps, machine --measure and receive's child
    // LH-T6 bounded the CLI's own children; these two stay exempt by design (wait-bounds.json)
    expect(at('spawn', 'cloud-go.mjs', "'cloud-start.mjs'")).toBe(true);
    expect(at('spawn', 'ravenseat.mjs', 'spawnSync(process.execPath, [file')).toBe(true);
    expect(at('spawn', 'cli/cloud.mjs', 'spawnSync(process.execPath')).toBe(false);
    expect(at('spawn', 'cli/decide.mjs', 'execFileSync(process.execPath')).toBe(false);
  });

  it('every unbounded wait, child or lock holder has an allowlist entry, and no entry is stale', () => {
    expect(check(hits, entries)).toEqual([]);
  });
});
