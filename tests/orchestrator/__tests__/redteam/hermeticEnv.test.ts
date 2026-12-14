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

import { scanHermetic } from '../../../../scripts/lib/repoGuardScans.mjs';

// The scanner lives in scripts/lib/repoGuardScans.mjs so `ravenseat gates --precheck` runs the same scan on the changed
// test files (PRECHECK-GUARDS-1); the rules above are unchanged.
type Hit = { line: number; name: string; why: string };
const scan = (src: string): Hit[] => scanHermetic(src);

// The orchestrator's tests, outside plugin/ since 11.12 (tests/orchestrator mirrors plugin/scripts/orchestrator, so
// the baseline's keys such as lib/__tests__/x.test.ts are the same).
const ORCH = path.resolve(__dirname, '..', '..');
const BASELINE = path.join(__dirname, 'hermeticEnv.baseline.json');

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
