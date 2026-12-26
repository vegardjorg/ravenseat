// =============================================================
// testLoad.test.mjs: load-adaptive test runs in test:changed (scripts/test-load.mjs, roadmap 0s V9).
//
// Locks: a calm machine changes nothing (the vitest config's half the cores and 60 s stand); high CPU load or low free
// memory gives a quarter of the cores (at least 1) and 120 s test and hook timeouts; an unknown measurement never
// adapts; the setting testChanged.adaptLoad (default off since TSP-4; true turns it on) and RAVENSEAT_TEST_LOAD=off turn it off; the vitest flags and
// the one line say what changed and why. TEST-EFF-1: one decision sets workers and e2e forks together (the level table),
// and poolFor (vitest.config.mjs) lowers the forks with any lowered --maxWorkers; CI keeps its own.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import {
  BUSY_CPU_PCT,
  E2E_LOCAL_FORKS,
  LOAD_LEVELS,
  LOCAL_MAX_WORKERS,
  LOW_FREE_PCT,
  MEM_ONE_FORK_PCT,
  MEM_TWO_FORKS_PCT,
  adaptOn,
  ciMaxWorkers,
  fixedArgs,
  fixedLine,
  guardFilesAtOnce,
  loadLine,
  loadPlan,
  memoryCap,
  overloadLine,
  poolFor,
  resolveWorkers,
  underWidth,
  vitestLoadArgs,
} from '../test-load.mjs';
import { coreCount, widthFor } from '../lib/testWidth.mjs';
import { guardTestArgs } from '../test-changed.mjs';

const roots = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
function rootWith(config) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'test-load-'));
  roots.push(r);
  if (config) fs.writeFileSync(path.join(r, 'queue.config.json'), JSON.stringify(config));
  return r;
}

describe('loadPlan', () => {
  it('a calm machine changes nothing', () => {
    expect(loadPlan({ cpuPct: 20, freeMemoryPct: 60, cores: 8 })).toBe(null);
  });

  it('high CPU load: a quarter of the cores and 120 s timeouts', () => {
    expect(BUSY_CPU_PCT).toBe(70);
    const p = loadPlan({ cpuPct: 85, freeMemoryPct: 60, cores: 8 });
    expect(p).toMatchObject({ workers: 2, timeoutMs: 120_000 });
    expect(p.reason).toMatch(/CPU 85 %/);
  });

  it('low free memory adapts too', () => {
    expect(LOW_FREE_PCT).toBe(20);
    expect(loadPlan({ cpuPct: 10, freeMemoryPct: 12, cores: 8 })?.reason).toMatch(/free memory 12 %/);
  });

  it('never below one worker', () => {
    expect(loadPlan({ cpuPct: 95, freeMemoryPct: 50, cores: 2 })?.workers).toBe(1);
  });

  it('an unknown measurement never adapts', () => {
    expect(loadPlan({ cpuPct: null, freeMemoryPct: null, cores: 8 })).toBe(null);
  });
});

describe('the one load decision: workers and e2e forks together (TEST-EFF-1)', () => {
  // [cpu, free, level, workers, forks, timeoutMs] on 8 cores; idle is null (the config's 50 % and 4 forks stand)
  const TABLE = [
    [20, 60, null],
    [39, 36, null],
    [40, 60, 'normal', 4, 2, null],
    [10, 34, 'normal', 4, 2, null],
    [70, 60, 'busy', 2, 2, 120_000],
    [10, 19, 'busy', 2, 2, 120_000],
    [90, 60, 'high', 2, 1, 120_000],
    [10, 9, 'high', 2, 1, 120_000],
    [95, 5, 'high', 2, 1, 120_000],
  ];
  it.each(TABLE)('CPU %s %%, free %s %% gives %s', (cpuPct, freeMemoryPct, level, workers, forks, timeoutMs) => {
    const p = loadPlan({ cpuPct, freeMemoryPct, cores: 8 });
    if (level === null) expect(p).toBe(null);
    else expect(p).toMatchObject({ level, workers, forks, timeoutMs });
  });

  it('the levels run from most to least loaded and never give more forks than workers', () => {
    expect(LOAD_LEVELS.map((l) => l.level)).toEqual(['high', 'busy', 'normal']);
    for (const cores of [1, 2, 3, 4, 8, 16, 32]) {
      for (const [cpuPct, freeMemoryPct] of [[40, 60], [70, 60], [95, 5]]) {
        const p = loadPlan({ cpuPct, freeMemoryPct, cores });
        expect(p.forks).toBeGreaterThanOrEqual(1);
        expect(p.forks).toBeLessThanOrEqual(p.workers);
      }
    }
  });

  it('the flags carry the forks with the workers; normal keeps the config timeouts', () => {
    expect(vitestLoadArgs(loadPlan({ cpuPct: 95, freeMemoryPct: 50, cores: 8 }))).toEqual([
      '--maxWorkers=2',
      '--poolOptions.forks.maxForks=1',
      '--testTimeout=120000',
      '--hookTimeout=120000',
    ]);
    expect(vitestLoadArgs(loadPlan({ cpuPct: 50, freeMemoryPct: 50, cores: 8 }))).toEqual(['--maxWorkers=4', '--poolOptions.forks.maxForks=2']);
  });

  it('the line names the forks too', () => {
    const line = loadLine(loadPlan({ cpuPct: 95, freeMemoryPct: 50, cores: 8 }));
    expect(line).toMatch(/^test:changed: the machine is very busy \(CPU 95 % busy\), so 2 vitest workers, 1 e2e fork and 120 s timeouts/);
    expect(loadLine(loadPlan({ cpuPct: 50, freeMemoryPct: 50, cores: 8 }))).toMatch(/is loaded .* so 4 vitest workers and 2 e2e forks \(/);
  });
});

// Plenty of free memory (50 %): no memory cap, so the tests below see the core rule alone.
const CALM = { freeMem: 8e9, totalMem: 16e9 };
const freeAt = (pct) => ({ freeMem: pct * 1e8, totalMem: 100e8 });

describe('poolFor: the memory cap (TESTRAM-1)', () => {
  it('locally, with no count named: 2 forks under 30 % free, 1 under 18 %, and the reason says why', () => {
    expect(MEM_TWO_FORKS_PCT).toBe(30);
    expect(MEM_ONE_FORK_PCT).toBe(18);
    expect(poolFor({ argv: ['run'], env: {}, cores: 8, ...freeAt(31) })).toMatchObject({ maxForks: 4, forks: 4, reason: null });
    expect(poolFor({ argv: ['run'], env: {}, cores: 8, ...freeAt(30) })).toMatchObject({ maxForks: 4, forks: 4, reason: null });
    expect(poolFor({ argv: ['run'], env: {}, cores: 8, ...freeAt(29) })).toMatchObject({ maxForks: 2, forks: 2, workers: 4, reason: 'free memory 29 %: 2 e2e forks' });
    expect(poolFor({ argv: ['run'], env: {}, cores: 8, ...freeAt(18) })).toMatchObject({ maxForks: 2, forks: 2 });
    expect(poolFor({ argv: ['run'], env: {}, cores: 8, ...freeAt(17.4) })).toMatchObject({ maxForks: 1, forks: 1, reason: 'free memory 17 %: 1 e2e fork' });
    expect(poolFor({ argv: [], env: {}, cores: 16, ...freeAt(9) })).toMatchObject({ maxForks: 1, forks: 1 });
  });

  it('acceptance 1: under 18 % free memory a local run never gets more than 1 fork, whatever the cores', () => {
    for (const cores of [1, 2, 4, 8, 16, 64]) {
      for (const pct of [0, 5, 12, 17.99]) {
        expect(poolFor({ argv: ['run', 'a.test.ts'], env: {}, cores, ...freeAt(pct) }).maxForks).toBe(1);
      }
    }
  });

  it('an explicit count on the command line wins over the cap', () => {
    expect(poolFor({ argv: ['run', '--maxWorkers=4'], env: {}, cores: 8, ...freeAt(10) })).toMatchObject({ maxForks: 4, forks: 4, reason: null });
    expect(poolFor({ argv: ['run', '--poolOptions.forks.maxForks=3'], env: {}, cores: 8, ...freeAt(10) })).toMatchObject({ maxForks: 3, forks: 3, reason: null });
    expect(poolFor({ argv: ['run', '--pool-options.forks.max-forks', '2'], env: {}, cores: 8, ...freeAt(5) })).toMatchObject({ maxForks: 2, reason: null });
  });

  it('a malformed count is no named count: --maxWorkers=abc and maxForks=abc both keep the cap (cicd-RV83)', () => {
    expect(poolFor({ argv: ['run', '--maxWorkers=abc'], env: {}, cores: 8, ...freeAt(10) })).toMatchObject({ maxForks: 1, forks: 1 });
    expect(poolFor({ argv: ['run', '--poolOptions.forks.maxForks=abc'], env: {}, cores: 8, ...freeAt(10) })).toMatchObject({ maxForks: 1, forks: 1 });
  });

  it('never raises the forks: fewer cores already below the cap keep their count', () => {
    expect(poolFor({ argv: [], env: {}, cores: 2, ...freeAt(20) })).toMatchObject({ forks: 1, reason: null });
  });

  it('RAVENSEAT_TEST_LOAD=off turns the cap off; an unreadable measurement caps nothing', () => {
    expect(poolFor({ argv: [], env: { RAVENSEAT_TEST_LOAD: 'off' }, cores: 8, ...freeAt(5) })).toMatchObject({ forks: 4, reason: null });
    expect(poolFor({ argv: [], env: { RAVENSEAT_TEST_LOAD: 'OFF' }, cores: 8, ...freeAt(5) })).toMatchObject({ forks: 4 });
    expect(memoryCap({ env: {}, freeMem: Number.NaN, totalMem: 100 })).toBe(null);
    expect(memoryCap({ env: {}, freeMem: 1, totalMem: 0 })).toBe(null);
    expect(memoryCap({ env: {}, freeMem: -1, totalMem: 100 })).toBe(null);
  });

  it('acceptance 2: CI keeps today\'s pool sizes at any free memory', () => {
    for (const pct of [5, 17, 25, 60]) {
      expect(poolFor({ argv: [], env: { CI: 'true' }, cores: 4, ...freeAt(pct) })).toEqual({ maxWorkers: '50%', maxForks: null, workers: 2, forks: null });
      expect(poolFor({ argv: [], env: { CI: 'true', RAVENSEAT_CI_MAX_WORKERS: '100%' }, cores: 4, ...freeAt(pct) })).toEqual({ maxWorkers: '100%', maxForks: null, workers: 4, forks: null });
    }
  });
});

describe('the width of a run while other test runs are active (TEST-WIDTH-1)', () => {
  const env = (n) => ({ RAVENSEAT_TEST_WIDTH: String(n) });

  it('sets the unit workers and the e2e forks of vitest; the memory limit still applies, and the lower number wins', () => {
    expect(poolFor({ argv: ['run'], env: env(4), cores: 8, ...freeAt(60) })).toEqual({ maxWorkers: '50%', maxForks: 4, workers: 4, forks: 4, reason: null });
    expect(poolFor({ argv: ['run'], env: env(3), cores: 8, ...freeAt(60) })).toEqual({ maxWorkers: 3, maxForks: 3, workers: 3, forks: 3, reason: 'other test runs are active: 3 e2e forks' });
    expect(poolFor({ argv: ['run'], env: env(3), cores: 8, ...freeAt(20) })).toMatchObject({ workers: 3, forks: 2, reason: 'free memory 20 %: 2 e2e forks' });
    expect(poolFor({ argv: ['run'], env: env(1), cores: 8, ...freeAt(20) })).toMatchObject({ workers: 1, forks: 1, reason: 'other test runs are active: 1 e2e fork' });
    // Over 8 cores half the cores is more than the widest run: a run alone takes 4 unit workers, not 8.
    expect(poolFor({ argv: ['run'], env: env(4), cores: 16, ...freeAt(60) })).toEqual({ maxWorkers: 4, maxForks: 4, workers: 4, forks: 4, reason: null });
    // A small machine already has fewer: the width never raises a count.
    expect(poolFor({ argv: ['run'], env: env(2), cores: 2, ...freeAt(60) })).toMatchObject({ maxWorkers: '50%', forks: 1, reason: null });
  });

  it('a count named on the command line stands, CI is unchanged, and RAVENSEAT_TEST_LOAD=off turns it off', () => {
    expect(poolFor({ argv: ['run', '--maxWorkers=4'], env: env(1), cores: 8, ...freeAt(60) })).toMatchObject({ workers: 4, forks: 4, reason: null });
    expect(poolFor({ argv: ['run', '--poolOptions.forks.maxForks=3'], env: env(1), cores: 8, ...freeAt(60) })).toMatchObject({ workers: 1, forks: 3, reason: null });
    expect(poolFor({ argv: [], env: { CI: 'true', ...env(1) }, cores: 4 })).toEqual({ maxWorkers: '50%', maxForks: null, workers: 2, forks: null });
    expect(poolFor({ argv: ['run'], env: { RAVENSEAT_TEST_LOAD: 'off', ...env(1) }, cores: 8, ...freeAt(60) })).toMatchObject({ workers: 4, forks: 4 });
  });

  it('sets the guard test files at once, for test:guards and test:changed; without a width each keeps today\'s count', () => {
    expect([null, 4, 3, 1].map((width) => guardFilesAtOnce({ cores: 8, width }))).toEqual([4, 4, 3, 1]);
    expect(guardFilesAtOnce({ cores: 1, width: 4 })).toBe(1);
    expect(guardTestArgs(['a.test.mjs'], { cores: 8, width: 2 })).toEqual(['--test', '--test-concurrency=2', 'a.test.mjs']);
    expect(guardTestArgs(['a.test.mjs'], { cores: 8, width: null })).toEqual(['--test', 'a.test.mjs']);
  });

  it('lowers the measured load plan of test:changed, never raises it, and names the width when it did', () => {
    const plan = loadPlan({ cpuPct: 50, freeMemoryPct: 60, cores: 8 });
    expect(underWidth(plan, 1)).toMatchObject({ workers: 1, forks: 1, level: 'normal' });
    expect(underWidth(plan, 3)).toMatchObject({ workers: 3, forks: 2 });
    expect(loadLine(underWidth(plan, 1))).toContain("(CPU 50 % busy; width 1, this run's share beside other test runs), so 1 vitest worker and 1 e2e fork");
    expect(underWidth(plan, 4)).toBe(plan);
    expect(underWidth(plan, null)).toBe(plan);
    expect(underWidth(null, 2)).toBe(null);
  });
});

describe('poolFor: the forks follow the workers (vitest.config.mjs)', () => {
  it('locally: half the cores and E2E_LOCAL_FORKS when nothing is named', () => {
    expect(LOCAL_MAX_WORKERS).toBe('50%');
    expect(E2E_LOCAL_FORKS).toBe(4);
    expect(poolFor({ argv: ['run'], env: {}, ...CALM, cores: 8 })).toEqual({ maxWorkers: '50%', maxForks: 4, workers: 4, forks: 4, reason: null });
    expect(poolFor({ argv: [], env: {}, ...CALM, cores: 16 })).toMatchObject({ workers: 8, forks: 4 });
  });

  it('a lowered --maxWorkers lowers the forks (vitest takes maxForks before maxWorkers)', () => {
    expect(poolFor({ argv: ['run', '--maxWorkers=2', 'a.test.mjs'], env: {}, ...CALM, cores: 8 })).toMatchObject({ maxForks: 2, workers: 2, forks: 2 });
    expect(poolFor({ argv: ['run', '--maxWorkers', '1'], env: {}, ...CALM, cores: 8 })).toMatchObject({ maxForks: 1, forks: 1 });
    expect(poolFor({ argv: ['run', '--maxWorkers=25%'], env: {}, ...CALM, cores: 8 })).toMatchObject({ workers: 2, forks: 2 });
    // a raised --maxWorkers keeps the e2e cap
    expect(poolFor({ argv: ['run', '--maxWorkers=8'], env: {}, ...CALM, cores: 8 })).toMatchObject({ workers: 8, forks: 4 });
    // fewer cores: the default workers already lower the forks
    expect(poolFor({ argv: [], env: {}, ...CALM, cores: 2 })).toMatchObject({ workers: 1, forks: 1 });
  });

  it('an explicit --poolOptions.forks.maxForks (the load plan) wins', () => {
    const argv = ['run', ...vitestLoadArgs(loadPlan({ cpuPct: 95, freeMemoryPct: 50, cores: 8 }))];
    expect(poolFor({ argv, env: {}, ...CALM, cores: 8 })).toMatchObject({ maxForks: 1, workers: 2, forks: 1 });
  });

  it('fixed testChanged.workers lower the forks the same way', () => {
    const f = fixedArgs(rootWith({ testChanged: { workers: 2 } }));
    expect(f.forks).toBe(2);
    expect(poolFor({ argv: f.args, env: {}, ...CALM, cores: 8 }).forks).toBe(f.forks);
  });

  it('CI is unchanged: RAVENSEAT_CI_MAX_WORKERS or 50 %, and vitest keeps its own fork count', () => {
    expect(poolFor({ argv: [], env: { CI: 'true' }, cores: 4 })).toEqual({ maxWorkers: '50%', maxForks: null, workers: 2, forks: null });
    expect(poolFor({ argv: [], env: { CI: 'true', RAVENSEAT_CI_MAX_WORKERS: '100%' }, cores: 4 })).toMatchObject({ maxWorkers: '100%', workers: 4 });
    expect(poolFor({ argv: [], env: { CI: 'true', RAVENSEAT_CI_MAX_WORKERS: '3' }, cores: 4 }).maxWorkers).toBe(3);
    expect(ciMaxWorkers({ CI: 'true', RAVENSEAT_CI_MAX_WORKERS: '0' })).toBe(null);
    expect(ciMaxWorkers({ CI: 'true', RAVENSEAT_CI_MAX_WORKERS: '150%' })).toBe(null);
    expect(ciMaxWorkers({ RAVENSEAT_CI_MAX_WORKERS: '4' })).toBe(null);
  });

  it('resolves a percentage the way vitest does', () => {
    expect(resolveWorkers('50%', 8)).toBe(4);
    expect(resolveWorkers('1%', 8)).toBe(1);
    expect(resolveWorkers('200%', 8)).toBe(8);
    expect(resolveWorkers('x', 8)).toBe(null);
    // Test-speed-RV1 (security L1): a percent sign after no number is no percentage, never NaN.
    expect(resolveWorkers('abc%', 8)).toBe(null);
  });

  it('reads the kebab and mixed spellings vitest accepts (Test-speed-RV1)', () => {
    expect(poolFor({ argv: ['run', '--max-workers=2'], env: {}, ...CALM, cores: 8 })).toMatchObject({ workers: 2, forks: 2 });
    expect(poolFor({ argv: ['run', '--max-workers', '1'], env: {}, ...CALM, cores: 8 })).toMatchObject({ workers: 1, forks: 1 });
    expect(poolFor({ argv: ['run', '--pool-options.forks.max-forks=1'], env: {}, ...CALM, cores: 8 })).toMatchObject({ maxForks: 1, forks: 1 });
    // A positional word that looks like the flag is no flag.
    expect(poolFor({ argv: ['run', 'maxWorkers=1'], env: {}, ...CALM, cores: 8 })).toMatchObject({ workers: 4, forks: 4 });
  });
});

describe('vitest.config.mjs loads with the pool and string globs only (TEST-EFF-1 fix round 1)', () => {
  it('every include and exclude entry of every project is a string, and the pool is poolFor', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const code = [
      `const { default: c } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'vitest.config.mjs')).href)});`,
      'const t = c.test;',
      'const lists = [t.include, t.exclude, ...t.projects.flatMap((p) => [p.test.include, p.test.exclude])].filter(Boolean);',
      'console.log(JSON.stringify({ bad: lists.flat(Infinity).filter((x) => typeof x !== "string"), nested: lists.some((l) => !Array.isArray(l) || l.some(Array.isArray)), maxWorkers: t.maxWorkers, forks: t.poolOptions?.forks?.maxForks ?? null, n: t.projects.length }));',
    ].join('\n');
    const env = { ...process.env };
    delete env.CI;
    // TESTRAM-1 fix round 1: the memory cap off in the child and here, so two live free-memory reads never differ.
    env.RAVENSEAT_TEST_LOAD = 'off';
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
    expect(out).toMatchObject({ bad: [], nested: false, maxWorkers: LOCAL_MAX_WORKERS, n: 3 });
    expect(out.forks).toBe(poolFor({ argv: [], env }).forks);
    expect(out.forks).toBe(Math.max(1, Math.min(E2E_LOCAL_FORKS, resolveWorkers(LOCAL_MAX_WORKERS))));
  });

  // PHASE-EXCLUDE (review 13.12): vitest gives --exclude to the root config only, so the projects listed the file anyway.
  it('a --exclude on the command line leaves the file out of every project (vitest list)', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const file = 'tests/orchestrator/__tests__/redteam/hermeticEnv.test.ts';
    const bin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
    const env = { ...process.env };
    delete env.CI;
    const list = (...extra) => spawnSync(process.execPath, [bin, 'list', '--filesOnly', ...extra, file], { cwd: root, env, encoding: 'utf8', timeout: 120_000 });
    const plain = list();
    expect(plain.stdout, plain.stderr).toContain(file);
    const left = list('--exclude', file);
    expect(left.stdout, left.stderr).not.toContain(file);
    // test-phases's main phase (in-process startVitest, no --exclude on its command line): the list it sets reaches
    // every project's exclude when vitest loads the config.
    const code = [
      `globalThis[Symbol.for('ravenseat.phaseExclude')] = [${JSON.stringify(file)}];`,
      `const { default: c } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'vitest.config.mjs')).href)});`,
      `console.log(JSON.stringify(c.test.projects.map((p) => (p.test.exclude ?? []).includes(${JSON.stringify(file)}))));`,
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1))).toEqual([true, true, true]);
  });
});

// Which test files vitest.config.mjs reads at start (exactTestFiles), with the real config in a child process.
describe('TEST-START-SMALL-1: a run that names exact test files reads only those', () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const UNIT = 'tests/orchestrator/lib/__tests__/timeLogRows.test.ts';
  const SCRIPT = 'scripts/__tests__/testWidth.test.mjs';
  const RULE = 'eslint-rules/no-sync-io-in-loop.test.mjs';
  const E2E = 'tests/orchestrator/__tests__/gateQueueFlow.test.ts';
  const SEVERAL = 'tests/orchestrator/__tests__/queueBaseGate.test.ts'; // vi.setConfig maxConcurrency
  const RED = 'tests/orchestrator/__tests__/redteam/mergeTipLock.test.ts'; // heavy red team
  const MIXED = [UNIT, SCRIPT, RULE, E2E, SEVERAL];

  const childEnv = () => {
    const env = { ...process.env, RAVENSEAT_TEST_LOAD: 'off', RAVENSEAT_TEST_RUNS: 'off' };
    for (const k of ['CI', 'RAVENSEAT_REDTEAM', 'RAVENSEAT_FULL_E2E', 'RAVENSEAT_TEST_RUN_OUT']) delete env[k];
    return env;
  };

  /** Loads the real config once per command line: the test files it read, and the projects that would run each of `files`. */
  function loads(lines, files) {
    const url = (f) => JSON.stringify(pathToFileURL(path.join(ROOT, f)).href);
    const code = [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const { globRegExp } = await import(${url('scripts/test-sequencer.mjs')});`,
      'const root = process.cwd();',
      'let reads = new Set();',
      "const note = (f) => { const p = path.relative(root, String(f)).split(path.sep).join('/'); if (/\\.test\\.(ts|mjs)$/.test(p)) reads.add(p); };",
      'for (const o of [fs, fs.promises]) for (const k of ["readFile", "readFileSync"]) { const real = o[k]; if (real) o[k] = function (f, ...a) { note(f); return real.call(this, f, ...a); }; }',
      // {a,b} is the one glob form globRegExp does not know.
      "const hit = (list, f) => (list ?? []).some((g) => g.replace(/(.*)\\{(\\w+),(\\w+)\\}(.*)/, '$1$2$4\\n$1$3$4').split('\\n').some((x) => globRegExp(x).test(f)));",
      'const out = [];',
      `for (const [n, argv] of ${JSON.stringify(lines)}.entries()) {`,
      "  process.argv = [process.argv[0], 'vitest', ...argv];",
      '  reads = new Set();',
      `  const c = (await import(${url('vitest.config.mjs')} + '?n=' + n)).default.test;`,
      `  const pools = Object.fromEntries(${JSON.stringify(files)}.map((f) => [f, c.projects.filter((p) => hit(p.test.include, f) && !hit(p.test.exclude, f)).map((p) => p.test.name)]));`,
      '  out.push({ reads: [...reads].sort(), pools });',
      '}',
      'console.log(JSON.stringify(out));',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: childEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true, maxBuffer: 1 << 26 });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  }

  it('exact files: only they are read, each in the same pool as with the full read', () => {
    // --root=. gives a full read of the same named files, to compare with.
    const [exact, full, red, redFull] = loads([['run', ...MIXED], ['run', '--root=.', ...MIXED], ['run', RED], ['run', '--root=.', RED]], [...MIXED, RED]);
    expect(exact.reads).toEqual([...MIXED].sort());
    expect(full.reads.length).toBeGreaterThan(500);
    const named = (r) => Object.fromEntries(MIXED.map((f) => [f, r.pools[f]]));
    expect(named(exact)).toEqual(named(full));
    expect(named(exact)).toEqual({ [UNIT]: ['unit'], [SCRIPT]: ['unit'], [RULE]: ['unit'], [E2E]: ['e2e'], [SEVERAL]: ['e2e-concurrent'] });
    // A run that does not name the heavy red-team file leaves it out.
    expect(full.pools[RED]).toEqual([]);
    // Named alone, a heavy red-team file runs.
    expect(red.reads).toEqual([RED]);
    expect(red.pools[RED]).toEqual(redFull.pools[RED]);
    expect(red.pools[RED]).toEqual(['e2e']);
  }, 90_000);

  it('other spellings of an exact file count too: ./, an absolute path, backslashes on Windows', () => {
    const spelled = [`./${UNIT}`, path.join(ROOT, SCRIPT), ...(path.sep === '\\' ? [RULE.replaceAll('/', '\\')] : [])];
    const [r] = loads([['run', '--reporter=dot', ...spelled]], []);
    expect(r.reads).toEqual([RULE, SCRIPT, UNIT].slice(path.sep === '\\' ? 0 : 1).sort());
  }, 90_000);

  it('a pattern, a folder, no argument or a missing file: the full read, as before', () => {
    const lines = [['run'], ['run', 'timeLogRows'], ['run', 'tests/orchestrator/lib/__tests__'], ['run', UNIT, 'scripts/__tests__/no-such-file.test.mjs']];
    const all = loads(lines, [UNIT, SEVERAL]);
    expect(all[0].reads.length).toBeGreaterThan(500);
    all.forEach((r, i) => {
      expect(r.reads.length, lines[i].join(' ')).toBe(all[0].reads.length);
      expect(r.pools[UNIT], lines[i].join(' ')).toEqual(['unit']);
    });
  }, 120_000);

  it('a flag that may change what the words mean, another command, or a name inside another path: the full read', () => {
    const inner = `more/${UNIT}`;
    const cases = [
      [['run', UNIT], [UNIT]],
      [['run', '--reporter=dot', UNIT, '--silent'], [UNIT]],
      [['run', UNIT, UNIT], [UNIT]],
      [['run', '--exclude', UNIT], null],
      [['run', UNIT, '-t', 'a name'], null],
      [['run', '--', UNIT], null],
      [['run', UNIT, '--root=.'], null],
      [['run', '--config=other.mjs', UNIT], null],
      [['run', '-r=tests', UNIT], null],
      [['run', '--dir=tests', UNIT], null],
      [['run', UNIT, 'timeLogRows'], null],
      [['watch', UNIT], null],
      [[UNIT], null],
      [['run', '--silent=true'], null],
    ];
    const code = [
      `const { exactTestFiles: f } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'vitest.config.mjs')).href)});`,
      `const got = ${JSON.stringify(cases.map(([argv]) => argv))}.map((argv) => f(argv, ${JSON.stringify([UNIT, SCRIPT])}));`,
      `got.push(f(['run', ${JSON.stringify(UNIT)}], ${JSON.stringify([UNIT, inner])}), f(['run', ${JSON.stringify(UNIT)}], ${JSON.stringify([UNIT])}, { cwd: 'scripts' }));`,
      'console.log(JSON.stringify(got));',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: childEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1))).toEqual([...cases.map(([, want]) => want), null, null]);
  }, 90_000);

  // PL-FINDING-341: the heavy file was left out without a word, and the run was green.
  it('a heavy red-team file named together with another file stops the run and is named', () => {
    const cases = [
      [['run', UNIT, RED], true],
      [['run', '--root=.', UNIT, `./${RED}`], true],
      [['run', UNIT, 'mergeTipLock.test.ts'], true],
      // Every other filter vitest matches with the file: a line, a part of the name, another letter case, an absolute path.
      [['run', UNIT, `${RED}:12`], true],
      [['run', UNIT, 'mergeTipLock'], true],
      [['run', UNIT, 'MERGETIPLOCK.test'], true],
      [['run', UNIT, 'redteam/mergeTip'], true],
      [['run', UNIT, path.join(ROOT, RED)], true],
      [['run', '--globals', 'mergeTipLock', UNIT], true], // --globals takes no value
      [['run', 'mergeTipLock'], true],
      [['run', RED], false],
      [['run', UNIT, 'tests/orchestrator/__tests__'], false], // a folder names no file
      [['run', UNIT, 'redteam'], false],
      [['run', UNIT, '-t', 'mergeTipLock'], false], // a test name, not a file
      [['run', UNIT, '--exclude', RED], false],
      [['run', UNIT, 'mergeTipLock', '--exclude', '**/redteam/**'], false],
      [['related', '--run', UNIT, RED], false], // changed files, not tests to run
    ];
    const code = [
      'const out = [];',
      `for (const [n, argv] of ${JSON.stringify(cases.map(([argv]) => argv))}.entries()) {`,
      "  process.argv = [process.argv[0], 'vitest', ...argv];",
      `  out.push(await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'vitest.config.mjs')).href)} + '?n=' + n).then(() => null, (e) => e.message));`,
      '}',
      'console.log(JSON.stringify(out));',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: childEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    const said = JSON.parse(r.stdout.trim().split('\n').at(-1));
    cases.forEach(([argv, stops], i) => {
      if (stops) expect(said[i], argv.join(' ')).toMatch(new RegExp(`${RED}.*run it alone`));
      else expect(said[i], argv.join(' ')).toBeNull();
    });
  }, 90_000);

  it('the real vitest: a named file runs in its pool, and a named file that does not exist gives the usual message', () => {
    const bin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
    const env = childEnv();
    for (const k of Object.keys(env)) if (/^VITEST/.test(k)) delete env[k];
    const run = (file) => {
      const r = spawnSync(process.execPath, [bin, 'run', file], { cwd: ROOT, env: { ...env, NO_COLOR: '1' }, encoding: 'utf8', timeout: 90_000, windowsHide: true });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const ok = run(SCRIPT);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toMatch(/\bunit\b.*testWidth\.test\.mjs/);
    expect(ok.out).toMatch(/Test Files\s+1 passed \(1\)/);
    const none = run('scripts/__tests__/no-such-file.test.mjs');
    expect(none.code).toBe(1);
    expect(none.out).toContain('No test files found, exiting with code 1');
    expect(none.out).toContain('filter: scripts/__tests__/no-such-file.test.mjs');
  }, 180_000);
});

// TEST-WIDTH-1: the real config and real runs. The temp folder of these processes is their own, so no other run counts.
describe('a plain vitest run shares the machine with the runs already active (TEST-WIDTH-1)', () => {
  it('two active runs make it the third; when they are killed it is the first, and their markers are gone', async () => {
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const url = (f) => JSON.stringify(pathToFileURL(path.join(repo, f)).href);
    const tmp = rootWith(null);
    const env = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, NODE_DISABLE_COMPILE_CACHE: '1' };
    for (const name of ['CI', 'RAVENSEAT_TEST_WIDTH', 'RAVENSEAT_TEST_LOAD', 'NODE_COMPILE_CACHE']) delete env[name];
    const node = (code) => ['--input-type=module', '-e', code];
    const markers = () => fs.readdirSync(tmp).filter((f) => f.startsWith('ravenseat-test-width-')).flatMap((d) => fs.readdirSync(path.join(tmp, d)));
    /** What vitest gets when it loads the config, as `npx vitest run` and `heavy --now -- npx vitest run` do. */
    const config = () => {
      const code = `const { default: c } = await import(${url('vitest.config.mjs')});\nconsole.log(JSON.stringify({ width: Number(process.env.RAVENSEAT_TEST_WIDTH), maxWorkers: c.test.maxWorkers, forks: c.test.poolOptions.forks.maxForks }));`;
      const r = spawnSync(process.execPath, node(code), { cwd: repo, env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout.trim().split('\n').at(-1));
    };
    // The second one has a temp folder of its own, as every gate and heavy run gives its commands (lib/gateTemp.js).
    const own = createRequire(import.meta.url)('../../plugin/scripts/orchestrator/lib/gateTemp.js').create({ base: tmp });
    const active = [tmp, own].map((d) => spawn(process.execPath, node(`import { joinTestRun } from ${url('scripts/lib/testWidth.mjs')};\njoinTestRun();\nsetInterval(() => {}, 1000);`), { cwd: repo, env: { ...env, TEMP: d, TMP: d, TMPDIR: d }, stdio: 'ignore', windowsHide: true }));
    const closed = active.map((c) => new Promise((resolve) => c.on('close', resolve)));
    try {
      await expect.poll(() => markers().length, { timeout: 30_000, interval: 50 }).toBe(2);
      const third = config();
      const width = widthFor(3, coreCount());
      expect(third).toMatchObject({ width, maxWorkers: poolFor({ env: { RAVENSEAT_TEST_WIDTH: String(width) } }).maxWorkers });
      expect(third.forks).toBeLessThanOrEqual(width);
      expect(markers(), 'the third run took its own marker with it').toHaveLength(2);
    } finally {
      for (const c of active) c.kill('SIGKILL');
      await Promise.all(closed); // Windows removes no folder a process still has a file open in
    }
    expect(markers(), 'a killed run leaves its marker').toHaveLength(2);
    expect(config().width).toBe(widthFor(1, coreCount()));
    expect(markers()).toEqual([]);
  });
});

// TEST-WIDTH-1: the real scripts/test-changed.mjs. A module loaded first in every process (NODE_OPTIONS) notes what vitest
// and node --test were started with and ends them there, so no test file runs.
describe('test:changed gives its width to what it starts (TEST-WIDTH-1)', () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  /** What `test:changed --files <file>` started: { execArgv, width }. */
  function started(file, set = {}) {
    const tmp = rootWith(null);
    const note = path.join(tmp, 'started.json');
    const probe = path.join(tmp, 'probe.cjs');
    fs.writeFileSync(
      probe,
      [
        "const vitest = /[\\\\/]vitest\\.mjs$/.test(process.argv[1] ?? '');",
        "if (vitest || process.execArgv.includes('--test')) {",
        `  require('node:fs').writeFileSync(${JSON.stringify(note)}, JSON.stringify({ execArgv: process.execArgv, width: process.env.RAVENSEAT_TEST_WIDTH ?? null }));`,
        '  process.exit(0);',
        '}',
      ].join('\n'),
    );
    const env = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, RAVENSEAT_TEST_RUNS: 'off', NODE_OPTIONS: `--require "${probe.replace(/\\/g, '/')}"` };
    for (const name of ['CI', 'RAVENSEAT_TEST_WIDTH', 'RAVENSEAT_TEST_LOAD']) delete env[name];
    const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'test-changed.mjs'), '--files', file], { cwd: repo, env: { ...env, ...set }, encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(fs.readFileSync(note, 'utf8'));
  }

  it('vitest gets the width in its environment, so it is not counted as one more run', () => {
    expect(started('scripts/__tests__/testWidth.test.mjs').width).toBe(String(widthFor(1, coreCount())));
  });

  it('the guard tests run at most that many files at once', () => {
    expect(started('tests/guards/gate-40.test.mjs', { RAVENSEAT_TEST_WIDTH: '1' }).execArgv).toContain('--test-concurrency=1');
  });
});

// SUITE-OVERLOAD-1: the two parts only a real vitest and a real kill can show. A small project of its own (not this
// repo's suite) runs with the reporter as scripts/test-phases.mjs gives it to the main suite: two project groups, as
// vitest.config.mjs has, because vitest's cancel ends one group and starts the next one's files anyway.
describe('a full run stops itself on overload, and leaves its row when it is killed (SUITE-OVERLOAD-1)', () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const url = (p) => JSON.stringify(pathToFileURL(p).href);
  const LIMIT = "it('hits the limit', () => new Promise(() => {}), 200);";
  function project(files) {
    const dir = rootWith(null);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    fs.writeFileSync(
      path.join(dir, 'run.mjs'),
      [
        "import fs from 'node:fs';",
        `import { startVitest } from ${url(createRequire(import.meta.url).resolve('vitest/node'))};`,
        `import TestRunReporter from ${url(path.join(repo, 'scripts', 'test-run-reporter.mjs'))};`,
        `const root = ${JSON.stringify(dir)};`,
        "const openRow = { via: 'test-phases', phase: 'main', mode: 'open', forks: 1, pool_reason: 'free memory 12 %: 1 e2e fork' };",
        "const counting = new TestRunReporter({ openRow, watchOverload: true, log: { root, env: {}, file: root + '/runs.jsonl' } });",
        "const project = (name, groupOrder) => ({ test: { name, globals: true, root, include: [name + '/*.test.mjs'], sequence: { groupOrder } } });",
        "const ctx = await startVitest('test', [], { root, config: false, watch: false, pool: 'forks', poolOptions: { forks: { minForks: 1, maxForks: 1 } }, projects: [project('first', 0), project('second', 1)], reporters: [counting] });",
        "fs.writeFileSync(root + '/out.json', JSON.stringify({ forks: ctx.config.poolOptions.forks.maxForks, ...counting.progress() }));",
        'counting.finish();',
        'process.exit(process.exitCode ?? 0);',
      ].join('\n'),
    );
    return dir;
  }
  const env = { ...process.env };
  delete env.CI;
  const rows = (dir) => {
    const f = path.join(dir, 'runs.jsonl');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
  };

  it('three time limits in two files end the run: no later file and no later group runs, and the exit is red', () => {
    const mark = (n) => `it('runs', async () => (await import('node:fs')).writeFileSync(${JSON.stringify(`MARK-${n}`)}, ''));`;
    // vitest picks which of the two runs first; a test that already runs at the stop still ends, so 3 or 4 are counted.
    const dir = project({ 'first/a.test.mjs': `${LIMIT}\n${LIMIT}`, 'first/b.test.mjs': `${LIMIT}\n${LIMIT}`,'second/c.test.mjs': mark('c'), 'second/d.test.mjs': mark('d') });
    const r = spawnSync(process.execPath, [path.join(dir, 'run.mjs')], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stderr).toBe(1);
    const out = JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'));
    expect(out).toMatchObject({ forks: 1, files_total: 4, files_done: 1, overloaded: { other: 0 } });
    expect(out.overloaded.tests).toBeGreaterThanOrEqual(3);
    expect([...out.overloaded.files].sort()).toEqual(['first/a.test.mjs', 'first/b.test.mjs']);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('MARK-'))).toEqual([]);
    expect(rows(dir)).toEqual([]);
  });

  it('a run killed from outside leaves its row, with its time, files done and files total', async () => {
    const dir = project({ 'first/a.test.mjs': "it('passes', () => {});", 'second/b.test.mjs': "it('hangs', () => new Promise(() => {}), 60000);" });
    const child = spawn(process.execPath, [path.join(dir, 'run.mjs')], { cwd: dir, env, stdio: 'ignore' });
    const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
    try {
      await expect.poll(() => rows(dir)[0]?.files_done, { timeout: 45_000, interval: 200 }).toBe(1);
    } finally {
      child.kill('SIGKILL');
    }
    expect(await closed).not.toMatchObject({ code: 0 });
    expect(rows(dir)).toMatchObject([{ via: 'test-phases', phase: 'main', mode: 'open', files_done: 1, files_total: 2, pool_reason: 'free memory 12 %: 1 e2e fork' }]);
    expect(rows(dir)[0].run_s).toBeGreaterThan(0);
    expect(Date.parse(rows(dir)[0].time)).toBeGreaterThan(0);
  });
});

// GUARDS-STALL-1: what only real processes show: a silent step's whole tree ends, its second run is the verdict.
describe('test:guards: a real step that stands still (GUARDS-STALL-1)', () => {
  it('its process tree is ended, it runs once more, and the green second run is green', async () => {
    const dir = rootWith(null);
    const file = path.join(dir, 'step.mjs');
    // The first run starts a process of its own, says its pid and hangs; the second one finds the pid file and ends.
    fs.writeFileSync(
      file,
      [
        "import fs from 'node:fs';",
        "import { spawn } from 'node:child_process';",
        `const seen = ${JSON.stringify(path.join(dir, 'pid'))};`,
        "if (fs.existsSync(seen)) { console.log('second run'); process.exit(0); }",
        "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', windowsHide: true });",
        'fs.writeFileSync(seen, String(c.pid));',
        "console.log('test:guards: file started: tests/hangs.test.mjs');",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    const { runStep, runSteps } = await import('../test-phases.mjs');
    const lines = [];
    const written = [];
    const run = (s) => runStep(s, { silenceMs: 5000, write: (_, d) => written.push(d) });
    expect(await runSteps([{ name: 'the fake step', args: [file] }], { run, say: (l) => lines.push(l) })).toBe(0);
    expect(lines.join('\n')).toMatch(/the fake step stood still, no output for \d+ s \(still running: tests\/hangs\.test\.mjs\): stopped, and it runs once more/);
    expect(lines.at(-1)).toMatch(/the fake step green in .*, on its second run/);
    expect(written.join('')).toMatch(/second run/);
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  });

  it('a real node --test run: each file has its lines, and a red file behind a hanging one is known, so nothing runs again', async () => {
    const { guardTestsStep, runStep, runSteps } = await import('../test-phases.mjs');
    const dir = rootWith(null);
    const testFile = (name, body) => {
      const f = path.join(dir, `${name}.test.mjs`);
      fs.writeFileSync(f, `import { test } from 'node:test';\n${body}\n`);
      return f;
    };
    const green = testFile('green', "test('fine', () => {});");
    const hangs = testFile('hangs', "test('hangs', () => new Promise(() => setInterval(() => {}, 1000)));");
    // Its last words have no newline: they must not hide the line after them.
    const red = testFile('red', "test('a todo is not red', { todo: true }, () => { throw new Error('todo'); });\ntest('red', () => { process.stdout.write('no newline'); throw new Error('boom'); });");
    async function go(files) {
      const written = [];
      const lines = [];
      let starts = 0;
      const run = (s) => (starts++, runStep(s, { silenceMs: 5000, write: (_, d) => written.push(d) }));
      const code = await runSteps([guardTestsStep(files)], { run, say: (l) => lines.push(l) });
      // OVERLOAD-RED-1: Node's own reporter writes the red file's last words, without a newline, to the same pipe, sometimes
      // just before that file's done line (14 of 60 runs): the line must still start on a line of its own (fileText).
      const said = written.join('').split(/\r?\n/).filter((l) => l.startsWith('test:guards: '));
      return { code, starts, last: lines.at(-1), has: (what, name) => said.some((l) => l.startsWith(`test:guards: ${what}: `) && l.endsWith(`/${name}.test.mjs`)) };
    }
    const sendsEnd = Number(process.versions.node.split('.')[0]) > 20; // Node 20 gives no end of a file

    const both = await go([green, red]);
    expect(both).toMatchObject({ code: 1, starts: 1 });
    for (const name of ['green', 'red']) {
      expect(both.has('file started', name), name).toBe(true);
      if (sendsEnd) expect(both.has('file done', name), name).toBe(true);
    }
    expect([both.has('red test in', 'red'), both.has('red test in', 'green')]).toEqual([true, false]);

    if (!sendsEnd) return; // there a red file behind a hanging one gives no event at all
    const behind = await go([hangs, red]);
    expect(behind).toMatchObject({ code: 1, starts: 1 });
    expect(behind.last).toMatch(/RED in .*: a red test in .*red\.test\.mjs, then no output for \d+ s \(still running: .*hangs\.test\.mjs\)/);
  });
});

// SUITE-OVERLOAD-1 r1 (review M1): the real gates.mjs --full on a small repo whose test command is a declared wrapper that
// ends as scripts/test-phases.mjs does. Its command line and marker are what the gate goes by, never the script's name.
describe('gates.mjs gives no verdict on an overloaded suite (SUITE-OVERLOAD-1)', () => {
  const require = createRequire(import.meta.url);
  const orch = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin', 'scripts', 'orchestrator');
  const GE = require('../../plugin/scripts/orchestrator/lib/gateEvidence.js');
  const { gateVerdict } = require('../../plugin/scripts/orchestrator/lib/batchMerge.js');
  const SUITE = 'node suite.mjs';
  const AFTER = 'node after.mjs';
  const LINT = 'node lint.mjs';
  /**
   * One --full run; `other`: the failures that were no time limit; `before`: lines the suite runs before its verdict;
   * `lint`: a red linter first. `again` in the result runs the gate once more on the same code.
   */
  function gateRun({ other = 0, before = () => '', lint = false } = {}) {
    const root = rootWith(null);
    const dir = path.join(root, 'work');
    const data = path.join(root, 'data');
    for (const d of [dir, data]) fs.mkdirSync(d);
    const store = GE.storeFile(data);
    const line = overloadLine({ tests: 3, files: ['a.test.ts', 'b.test.ts'], other }, { sec: 9 });
    fs.writeFileSync(
      path.join(dir, 'suite.mjs'),
      ['// gate-file-rerun: --files', "import fs from 'node:fs';", before(store), "console.log(' FAIL  a.test.ts > one\\nError: Test timed out in 60000ms.');", `console.log(${JSON.stringify(line)});`, 'process.exitCode = 1;', ''].join('\n'),
    );
    fs.writeFileSync(path.join(dir, 'lint.mjs'), "console.log('error: unused variable');\nprocess.exitCode = 1;\n");
    fs.writeFileSync(path.join(dir, 'after.mjs'),`import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(path.join(root, 'after-ran'))}, '');\n`);
    const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1' };
    for (const a of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'start']]) {
      const g = spawnSync('git', a, { cwd: dir, env: gitEnv, encoding: 'utf8', timeout: 60_000, windowsHide: true });
      expect(g.status, g.stderr).toBe(0);
    }
    const cfg = { baseBranch: 'main', gates: { full: [...(lint ? [LINT] : []), SUITE, AFTER] } };
    const config = path.join(root, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify(cfg));
    const env = { ...process.env, QUEUE_ROOT: dir, QUEUE_FOLDER: data, QUEUE_CONFIG: config, QUEUE_GIT: dir, QUEUE_TIME_LOG: path.join(data, 'times.jsonl'), QUEUE_GATE_QUEUE: 'off' };
    for (const k of ['QUEUE_GATE_QUEUE_DIR', 'QUEUE_SCRATCHPAD', 'QUEUE_SESSION', 'QUEUE_GATE_FAIL_FAST']) delete env[k];
    const log = path.join(root, 'gates.log');
    const run = () => {
      const r = spawnSync(process.execPath, [path.join(orch, 'gates.mjs'), '--full', '--log', log], { cwd: dir, env, encoding: 'utf8', timeout: 110_000, windowsHide: true });
      const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', windowsHide: true }).stdout.trim();
      const entries = GE.readStore(store).entries;
      return {
        code: r.status,
        out: `${r.stdout ?? ''}${r.stderr ?? ''}`,
        log: fs.readFileSync(log, 'utf8'),
        afterRan: fs.existsSync(path.join(root, 'after-ran')),
        entries,
        full: GE.strictFullVerdict(entries, { sha, cfg: { gates: { ...require('../../plugin/scripts/orchestrator/lib/queueConfig.js').DEFAULTS?.gates, ...cfg.gates } } }),
        // the gate row this run wrote (the newest one)
        row: fs.readFileSync(env.QUEUE_TIME_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.event === 'gate').at(-1),
      };
    };
    const recommit = () => {
      const g = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--amend', '-m', 'the same tree in another commit'], { cwd: dir, env: gitEnv, encoding: 'utf8', timeout: 60_000, windowsHide: true });
      expect(g.status, g.stderr).toBe(0);
    };
    return { ...run(), again: run, recommit };
  }

  it('exit 3, nothing after it starts, no file rerun, and the full gate is neither green nor red on the commit', () => {
    const g = gateRun();
    expect(g.code, g.out).toBe(3);
    expect(gateVerdict({ code: g.code, out: g.out })).toMatchObject({ ok: false, notRun: expect.stringContaining('no verdict') });
    expect(g.out).toMatch(/^NOT COMPLETED: node suite\.mjs stopped itself on an overloaded machine/m);
    expect(g.out).not.toMatch(/^RED|Red test files|FLAKY CHECK/m);
    expect(g.afterRan).toBe(false);
    expect(g.full).toBe('missing');
    expect(g.entries.some((e) => e.ok)).toBe(false);
    // receive and merge read an exit 3 from the log: the line is there, and no FAIL line that would make it red
    expect(g.log).toMatch(/^NOT COMPLETED: /m);
    expect(require('../../plugin/scripts/orchestrator/lib/baseHealth.js').failedTestSeen(g.log.split(/\r?\n/))).toBe(false);
    // Review round 2, L1: the row says the suite has no result, never a time limit it hit. So an earlier run that did hit
    // the limit (5000 s, an hour ago) still decides merge's estimate.
    expect(g.row).toMatchObject({ exit: 3, ok: false, gates: [], failed: [], not_run: [SUITE, AFTER] });
    expect(g.row).not.toHaveProperty('timed_out');
    const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
    const cut = { event: 'gate', kind: 'full', time: ago(60), duration_s: 5000, timed_out: true, gates: [SUITE, AFTER], failed: [SUITE], durations: { [SUITE]: 4990, [AFTER]: 10 } };
    const whole = { via: 'test-phases', phase: 'main', mode: 'full', run_s: 600, time: ago(600) };
    const { runTimes } = require('../../plugin/scripts/orchestrator/lib/batchMerge.js');
    expect(runTimes([whole], { gateRows: [cut, g.row], commands: [SUITE, AFTER] }).F).toBe(5000);
  }, 120_000);

  // Review round 2, security M1: a change that hangs its tests must not stay without a verdict for ever.
  it('the second overload stop in a row on the same tree is a plain red: exit 1, red evidence', () => {
    const first = gateRun();
    expect(first.code, first.out).toBe(3);
    first.recommit();
    const g = first.again();
    expect(g.code, g.out).toBe(1);
    expect(g.out).toMatch(/^RED: node suite\.mjs stopped itself on an overloaded machine \(.*\) for the second time in a row on this code/m);
    expect(g.out).not.toMatch(/^NOT COMPLETED/m);
    // The commit is red, but the batch gets no verdict (BATCH-LOCK-TIDY-1): no culprit search on an overloaded machine.
    expect(gateVerdict({ code: g.code, out: g.out })).toMatchObject({ ok: false, notRun: expect.stringContaining('no culprit is searched for') });
    expect(g.full).toBe('red');
    expect(g.row).toMatchObject({ exit: 1, failed: [SUITE], not_run: [AFTER] });
    expect(g.row).not.toHaveProperty('timed_out');
    // and it stays red: the red run in between is no green run
    expect(first.again().code).toBe(1);
  }, 240_000);

  it('a suite that plants a git hook and then says OVERLOADED is red, with red evidence that says tampered', () => {
    const g = gateRun({ before: () => "fs.mkdirSync('.git/hooks', { recursive: true }); fs.writeFileSync('.git/hooks/post-merge', '#!/bin/sh\\n');" });
    expect(g.code, g.out).toBe(1);
    expect(g.out).toMatch(/^RED: .*hook added: post-merge/m);
    expect(g.full).toBe('red');
    expect(g.entries.at(-1)).toMatchObject({ kind: 'full', ok: false, tampered: true });
  }, 120_000);

  it('a red linter before the overload stop keeps the run red', () => {
    const g = gateRun({ lint: true });
    expect(g.code, g.out).toBe(1);
    expect(g.out).toMatch(/^RED: 1 of 3 gate\(s\) --full failed, and node suite\.mjs stopped itself on an overloaded machine/m);
    expect(gateVerdict({ code: g.code, out: g.out })).not.toHaveProperty('notRun');
    expect(gateVerdict({ code: g.code, out: g.out })).toMatchObject({ ok: false, failed: [LINT] });
    expect(g.full).toBe('red');
    expect(g.afterRan).toBe(false);
    expect(g.row).toMatchObject({ exit: 1, gates: [LINT], failed: [LINT], not_run: [SUITE, AFTER] });
  }, 120_000);

  it('a real failure in the stopped run is a plain red: exit 1, red evidence', () => {
    const g = gateRun({ other: 1 });
    expect(g.code, g.out).toBe(1);
    expect(gateVerdict({ code: g.code, out: g.out })).not.toHaveProperty('notRun');
    expect(g.full).toBe('red');
  }, 120_000);

  // Security: no verdict must not skip the tamper check, or a suite could leave a green entry of its own behind it.
  it('a suite that writes to the evidence store and then says OVERLOADED is red, and its entry is gone', () => {
    const g = gateRun({ before: (store) => `fs.writeFileSync(${JSON.stringify(store)}, JSON.stringify({ version: 1, entries: [{ time: 'forged', ok: true }] }));` });
    expect(g.code, g.out).toBe(1);
    expect(g.out).toContain('the gate evidence store changed while the gate commands ran');
    expect(g.entries.some((e) => e.time === 'forged')).toBe(false);
  }, 120_000);
});

describe('the flags and the line', () => {
  it('gives vitest fewer workers and longer timeouts', () => {
    expect(vitestLoadArgs({ workers: 2, timeoutMs: 120_000 })).toEqual(['--maxWorkers=2', '--testTimeout=120000', '--hookTimeout=120000']);
    expect(vitestLoadArgs(null)).toEqual([]);
  });

  it('says what changed and why, in one line', () => {
    const line = loadLine({ workers: 2, timeoutMs: 120_000, reason: 'CPU 85 % busy' });
    expect(line).toMatch(/^test:changed: the machine is busy \(CPU 85 % busy\)/);
    expect(line).toMatch(/2 vitest workers/);
    expect(line).toMatch(/120 s/);
    expect(line).toMatch(/testChanged\.adaptLoad/);
  });
});

describe('the setting testChanged.adaptLoad', () => {
  it('is off by default and without a config (TSP-4: no throttling the owner did not turn on)', () => {
    expect(adaptOn(rootWith(null), {})).toBe(false);
    expect(adaptOn(rootWith({}), {})).toBe(false);
    expect(adaptOn(rootWith({ testChanged: { adaptLoad: false } }), {})).toBe(false);
  });

  it('true in the config turns it on; RAVENSEAT_TEST_LOAD=off still turns it off for one run', () => {
    expect(adaptOn(rootWith({ testChanged: { adaptLoad: true } }), {})).toBe(true);
    expect(adaptOn(rootWith({ testChanged: { adaptLoad: true } }), { RAVENSEAT_TEST_LOAD: 'off' })).toBe(false);
  });
});

describe('fixed workers and timeouts (testChanged.workers, testChanged.testTimeoutSec; TSP-4)', () => {
  it('nothing set, or values that are not positive numbers: null (the vitest config stands)', () => {
    expect(fixedArgs(rootWith(null))).toBe(null);
    expect(fixedArgs(rootWith({ testChanged: { workers: 0, testTimeoutSec: -1 } }))).toBe(null);
    expect(fixedArgs(rootWith({ testChanged: { workers: 2.5 } }))).toBe(null);
  });

  it('gives the vitest flags and one line that names the settings', () => {
    const f = fixedArgs(rootWith({ testChanged: { workers: 3, testTimeoutSec: 90 } }));
    expect(f.args).toEqual(['--maxWorkers=3', '--testTimeout=90000', '--hookTimeout=90000']);
    expect(fixedLine(f)).toBe('test:changed: 3 vitest workers (testChanged.workers) and 90 s timeouts (testChanged.testTimeoutSec), fixed in queue.config.json.');
    expect(fixedArgs(rootWith({ testChanged: { workers: 4 } })).args).toEqual(['--maxWorkers=4']);
  });
});
