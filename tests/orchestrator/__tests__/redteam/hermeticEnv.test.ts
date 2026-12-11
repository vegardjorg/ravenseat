// =============================================================
// hermeticEnv.test.ts: tests never hand the parent's GIT_*, HOME or RAVENSEAT_* to a child process (HE-1).
//
// Prevents: a test whose child inherits the parent's environment reads the wrong repo or track. fu1 hit it with GIT_*
// (fixed by hand in gates.mjs and lib/gitFacts.js); PL-FINDING-2 hit it with RAVENSEAT_TRACK: lib/__tests__/
// processGuard.test.ts "a real guard run" was red inside CIW-1's gate run, which tags every child with its track.
// Idea from an external review (plans/ext-review-hormesis-workspace-2026-12-07.md, idea 3); no code copied.
//
// How: a static scan of every file in a __tests__ folder under plugin/scripts/orchestrator that uses child_process.
// Each call to spawn, spawnSync, execFile, execFileSync, execSync, exec or fork is a hit when
//   (a) it has no `env` option (the child inherits process.env whole), or
//   (b) its env expression names process.env directly ({ ...process.env }, process.env, wrap({ ...process.env })), or
//   (c) its env is a plain variable whose declaration copies process.env and the file never deletes a key from it.
// An env built by a helper (env: hermeticEnv(), env: p.env) or a variable with `delete x.KEY` counts as hermetic.
// A deliberate pass-through carries a comment `hermetic-env: <reason>` on the call or on one of the 2 lines above it.
// Calls inside strings and comments (node -e scripts, prose) are not counted.
//
// hermeticEnv.baseline.json holds today's hits per file, so the test is green now and red on a new one: a file over
// its count fails with the lines. A file under its count passes (lower it when you touch the file).
// Rewrite the baseline on purpose only: HERMETIC_ENV_BASELINE=write npx vitest run <this file>.
// Remove when: the baseline is empty and all tests spawn through one shared helper that always sets a scrubbed env.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// The orchestrator's tests, outside plugin/ since 11.12 (tests/orchestrator mirrors plugin/scripts/orchestrator, so
// the baseline's keys such as lib/__tests__/x.test.ts are the same).
const ORCH = path.resolve(__dirname, '..', '..');
const BASELINE = path.join(__dirname, 'hermeticEnv.baseline.json');
const CALL_NAMES = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync', 'exec', 'fork'];
// `x.exec(` is nearly always RegExp#exec and `x.fork(` is never child_process here; the others count as member calls too.
const MEMBER_OK = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync']);

type Hit = { line: number; name: string; why: string };

/** The source with strings, template text, comments and regex literals blanked to spaces (newlines kept, same length). */
function blank(src: string): string {
  const out = src.split('');
  const put = (i: number) => {
    if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  // A stack of open template literals; each holds the brace depth of its current ${...} (-1: in the template text).
  const tpl: number[] = [];
  let i = 0;
  let prev = ''; // the last code character that was not white space
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const inTplText = tpl.length > 0 && tpl[tpl.length - 1] === -1;
    if (inTplText) {
      if (c === '\\') {
        put(i);
        put(i + 1);
        i += 2;
        continue;
      }
      if (c === '`') {
        tpl.pop();
        i++;
        prev = '`';
        continue;
      }
      if (c === '$' && src[i + 1] === '{') {
        tpl[tpl.length - 1] = 0;
        i += 2;
        prev = '{';
        continue;
      }
      put(i);
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') put(i++);
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      while (i < stop) put(i++);
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') put(i++);
        put(i++);
      }
      i++;
      prev = c;
      continue;
    }
    if (c === '`') {
      tpl.push(-1);
      i++;
      continue;
    }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      // A regex literal: blank to the closing slash, honouring escapes and character classes.
      i++;
      let cls = false;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') {
          put(i++);
          put(i++);
          continue;
        }
        if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        else if (src[i] === '/' && !cls) break;
        put(i++);
      }
      i++;
      prev = '/';
      continue;
    }
    if (tpl.length > 0) {
      if (c === '{') tpl[tpl.length - 1]++;
      else if (c === '}') {
        if (tpl[tpl.length - 1] === 0) {
          tpl[tpl.length - 1] = -1;
          i++;
          continue;
        }
        tpl[tpl.length - 1]--;
      }
    }
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'w' : c;
    i++;
  }
  return out.join('');
}

/** The index of the bracket that closes the one at `open` (in blanked code), or the end of the text. */
function closeOf(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length - 1;
}

/** The env expression of a call (blanked call text), '' for none. Shorthand `{ env }` gives 'env'. */
function envExpr(call: string): string {
  const m = /(^|[{,\s])env\s*(:|,|\})/.exec(call);
  if (!m) return '';
  if (m[2] !== ':') return 'env';
  let depth = 0;
  const from = m.index + m[0].length;
  for (let i = from; i < call.length; i++) {
    const c = call[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return call.slice(from, i).trim();
      depth--;
    } else if (c === ',' && depth === 0) return call.slice(from, i).trim();
  }
  return call.slice(from).trim();
}

/** The hits in one file's source (only files that use child_process have any). */
function scan(src: string): Hit[] {
  if (!/child_process/.test(src)) return [];
  const code = blank(src);
  const lines = src.split('\n');
  const lineOf = (idx: number) => code.slice(0, idx).split('\n').length;
  const hits: Hit[] = [];
  const re = new RegExp(`(^|[^\\w$])(${CALL_NAMES.join('|')})\\s*\\(`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const name = m[2];
    const at = m.index + m[1].length;
    const before = code.slice(Math.max(0, at - 20), at);
    if (/function\s+$/.test(before)) continue; // a declaration, not a call
    if (m[1] === '.' && !MEMBER_OK.has(name)) continue;
    const open = code.indexOf('(', at);
    const close = closeOf(code, open);
    const line = lineOf(at);
    const marked = lines.slice(Math.max(0, line - 3), lineOf(close)).some((l) => /hermetic-env:\s*\S/.test(l));
    if (marked) continue;
    const call = code.slice(open, close + 1);
    const expr = envExpr(call);
    let why = '';
    if (!expr) why = 'no env option: inherits process.env';
    else if (/process\.env\b/.test(expr)) why = `env passes process.env through: ${expr.replace(/\s+/g, ' ').slice(0, 60)}`;
    else {
      const id = /^([A-Za-z_$][\w$]*)(\s+as\s+[\w.<>[\]\s|,]+)?$/.exec(expr)?.[1];
      if (id && id !== 'undefined') {
        const decl = new RegExp(`(?:const|let|var)\\s+${id}\\b[^=;]*=([^;]*)`).exec(code);
        const deletes = new RegExp(`delete\\s+${id}\\s*[.[]`).test(code);
        if (decl && /process\.env\b/.test(decl[1]) && !deletes) why = `env variable ${id} copies process.env and drops nothing`;
      }
    }
    if (why) hits.push({ line, name, why });
  }
  return hits;
}

/** Every file under a __tests__ folder in plugin/scripts/orchestrator, as posix paths relative to it. */
function testFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string, inTests: boolean) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, inTests || e.name === '__tests__');
      else if (inTests && /\.(ts|mts|cts|js|mjs|cjs)$/.test(e.name)) found.push(path.relative(ORCH, full).split(path.sep).join('/'));
    }
  };
  walk(ORCH, false);
  return found.sort();
}

const scanAll = (): Record<string, Hit[]> => {
  const all: Record<string, Hit[]> = {};
  for (const f of testFiles()) {
    const hits = scan(fs.readFileSync(path.join(ORCH, f), 'utf8'));
    if (hits.length) all[f] = hits;
  }
  return all;
};

describe('the scanner', () => {
  const imp = "import { spawnSync, execSync, spawn, fork } from 'node:child_process';\n";
  const one = (body: string) => scan(imp + body);

  it('flags a call without env, with process.env, or with a spread of process.env', () => {
    expect(one("spawnSync('git', ['status']);")).toHaveLength(1);
    expect(one("spawnSync('git', ['status'], { encoding: 'utf8', env: process.env });")[0].why).toContain('process.env');
    expect(one("execSync('git status', { env: { ...process.env, X: '1' } });")).toHaveLength(1);
    expect(one('fork(script, [], { stdio: "ignore" });')).toHaveLength(1);
  });
  it('flags the PL-FINDING-2 shape: a guard env built from the whole parent environment', () => {
    expect(one("spawnSync(node, [tr], { encoding: 'utf8', env: PG.withMeta({ ...process.env }, meta), timeout: 1 });")).toHaveLength(1);
  });
  it('passes a helper-built env, a variable that drops keys, and a scrubbed env', () => {
    expect(one("spawnSync('git', [], { env: hermeticEnv() });")).toEqual([]);
    expect(one("spawnSync('git', [], { env: p.env });")).toEqual([]);
    expect(one("const env = { ...process.env };\ndelete env.GIT_DIR;\nspawnSync('git', [], { env });")).toEqual([]);
    expect(one("const e = { ...process.env };\nfor (const k of K) delete e[k];\nspawnSync('git', [], { env: e });")).toEqual([]);
    expect(one("spawnSync('git', [], { env: { PATH: process.env.PATH } });")).toHaveLength(1); // conservative: names process.env
  });
  it('flags a variable that copies process.env and never drops a key', () => {
    expect(one("const env = { ...process.env, A: '1' };\nspawnSync('git', [], { env });")[0].why).toContain('drops nothing');
  });
  it('a hermetic-env comment marks a deliberate pass-through', () => {
    expect(one("// hermetic-env: the child must see the developer's PATH and HOME\nspawnSync('git', ['--version']);")).toEqual([]);
    expect(one("// hermetic-env:\nspawnSync('git', ['--version']);")).toHaveLength(1); // a reason is required
  });
  it('ignores RegExp#exec, declarations, strings, comments and files without child_process', () => {
    expect(one('const m = /x/.exec(s); const n = re.exec(s);')).toEqual([]);
    expect(one('function spawnSync(a) { return a; }')).toEqual([]);
    expect(one("const s = \"require('child_process').spawnSync('git', [])\";\n// spawnSync('git')\nconst t = `${a} spawn(x)`;")).toEqual([]);
    expect(scan("spawnSync('git', []);")).toEqual([]);
  });
  it('reads past regex literals and template interpolations with quotes', () => {
    expect(one("const q = /[\"'`]/g;\nspawnSync('git', []);")).toHaveLength(1);
    expect(one("const t = `a ${f('}')} b`;\nspawnSync('git', [], { env: clean() });")).toEqual([]);
  });
  it('names the line of each hit', () => {
    expect(one("\n\nspawnSync('git', []);").map((h) => h.line)).toEqual([4]);
  });
});

describe('the tests under tests/orchestrator', () => {
  it('pass no new GIT_*, HOME or RAVENSEAT_* through to a child process (baseline: today\'s hits per file)', () => {
    const all = scanAll();
    if (process.env.HERMETIC_ENV_BASELINE === 'write') {
      const files = Object.fromEntries(Object.entries(all).map(([f, h]) => [f, h.length]));
      fs.writeFileSync(BASELINE, `${JSON.stringify({ about: 'HE-1: hits per test file that pass the parent env to a child; see hermeticEnv.test.ts. Only shrinks.', files }, null, 2)}\n`);
    }
    const base = (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { files: Record<string, number> }).files;
    const over: string[] = [];
    for (const [f, hits] of Object.entries(all)) {
      const allowed = base[f] ?? 0;
      if (hits.length > allowed) {
        over.push(`${f}: ${hits.length} hits, baseline ${allowed}`);
        for (const h of hits) over.push(`  ${f}:${h.line} ${h.name}: ${h.why}`);
      }
    }
    // A new hit: give the child an explicit env without GIT_*, HOME and RAVENSEAT_* (see processGuard.test.ts hermeticEnv),
    // or mark a deliberate pass-through with `// hermetic-env: <reason>`.
    expect(over).toEqual([]);
  });
  it('processGuard.test.ts is hermetic and has no baseline entry (PL-FINDING-2)', () => {
    const f = 'lib/__tests__/processGuard.test.ts';
    expect(scan(fs.readFileSync(path.join(ORCH, f), 'utf8'))).toEqual([]);
    const base = (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { files: Record<string, number> }).files;
    expect(base[f]).toBeUndefined();
  });
});
