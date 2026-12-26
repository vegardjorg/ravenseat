// =============================================================
// testRuns.test.mjs: the local test run log (scripts/test-runs.mjs) and the counting reporter's helpers
// (scripts/test-run-reporter.mjs). Every file is in a temp folder; the real log is never touched.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import TestRunReporter, { countTests, fileFilters, fileLineOf, fileText } from '../test-run-reporter.mjs';
import {
  appendFileTimes,
  appendRun,
  enabled,
  fileTimesPath,
  fileTimesRow,
  freeMemorySampler,
  logPath,
  proposeSlow,
  proposeSlowLines,
  readRuns,
  runStats,
  slowDiff,
  slowListText,
  statsLines,
  withPool,
} from '../test-runs.mjs';
import { riskExcludes } from '../test-sequencer.mjs';

let root;
const NO_ENV = {};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-test-runs-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('where and whether', () => {
  it('the log is <dataFolder>/test-runs.jsonl, scripts/.queue by default', () => {
    expect(logPath(root, NO_ENV)).toBe(path.join(root, 'scripts/.queue', 'test-runs.jsonl'));
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ dataFolder: 'data/q' }));
    expect(logPath(root, NO_ENV)).toBe(path.join(root, 'data/q', 'test-runs.jsonl'));
    expect(logPath(root, { RAVENSEAT_TEST_RUNS_LOG: '/x/y.jsonl' })).toBe('/x/y.jsonl');
  });

  // SETTINGS-CUT-B: testRuns.log is retired; only RAVENSEAT_TEST_RUNS=off turns the log off.
  it('on by default; RAVENSEAT_TEST_RUNS=off turns it off; a broken config or a leftover testRuns.log false keeps it on', () => {
    expect(enabled(root, NO_ENV)).toBe(true);
    expect(enabled(root, { RAVENSEAT_TEST_RUNS: 'OFF' })).toBe(false);
    expect(appendRun({ time: 'x' }, { root, env: { RAVENSEAT_TEST_RUNS: 'off' } })).toBe(false);
    expect(fs.existsSync(logPath(root, NO_ENV))).toBe(false);
    fs.writeFileSync(path.join(root, 'queue.config.json'), '{ not json');
    expect(enabled(root, NO_ENV)).toBe(true);
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ testRuns: { log: false } }));
    expect(enabled(root, NO_ENV)).toBe(true);
  });
});

describe('appendRun', () => {
  it('one JSON line per row, without undefined or null fields', () => {
    expect(appendRun({ time: 't1', mode: 'some', list: undefined, tests: null }, { root, env: NO_ENV })).toBe(true);
    appendRun({ time: 't2', mode: 'full' }, { root, env: NO_ENV });
    const file = logPath(root, NO_ENV);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"time":"t1","mode":"some"}\n{"time":"t2","mode":"full"}\n');
    expect(readRuns(file).map((r) => r.time)).toEqual(['t1', 't2']);
  });

  it('past the size cap the file keeps only its newest rows', () => {
    const file = path.join(root, 'cap.jsonl');
    for (let i = 0; i < 30; i++) appendRun({ i, pad: 'x'.repeat(40) }, { root, env: NO_ENV, file, maxBytes: 600, keepLines: 5 });
    const rows = readRuns(file);
    expect(fs.statSync(file).size).toBeLessThanOrEqual(600 + 60);
    expect(rows.length).toBeLessThanOrEqual(12);
    expect(rows.at(-1).i).toBe(29);
  });

  it('a plain vitest run row gets the effective workers and forks from RAVENSEAT_TEST_POOL (TEST-EFF-1)', () => {
    const env = { RAVENSEAT_TEST_POOL: '4/2' };
    expect(withPool({ via: 'vitest', run_s: 3 }, env)).toEqual({ via: 'vitest', run_s: 3, workers: 4, forks: 2 });
    // CI: no forks
    expect(withPool({ via: 'vitest', run_s: 3 }, { RAVENSEAT_TEST_POOL: '2/' })).toEqual({ via: 'vitest', run_s: 3, workers: 2, forks: undefined });
    // test:changed names its own; rows without a run, or without the value, are unchanged
    expect(withPool({ via: 'test:changed', run_s: 3 }, env)).toEqual({ via: 'test:changed', run_s: 3 });
    expect(withPool({ via: 'vitest', run_s: 3, workers: 1, forks: 1 }, env)).toEqual({ via: 'vitest', run_s: 3, workers: 1, forks: 1 });
    expect(withPool({ via: 'vitest' }, env)).toEqual({ via: 'vitest' });
    expect(withPool({ via: 'vitest', run_s: 3 }, { RAVENSEAT_TEST_POOL: 'junk' })).toEqual({ via: 'vitest', run_s: 3 });
    appendRun({ time: 't', via: 'vitest', run_s: 1 }, { root, env });
    expect(readRuns(logPath(root, env))).toEqual([{ time: 't', via: 'vitest', run_s: 1, workers: 4, forks: 2 }]);
  });

  it('a failure to write gives false and never throws', () => {
    // the target's folder is a file, so mkdir fails
    const blocker = path.join(root, 'blocker');
    fs.writeFileSync(blocker, '');
    expect(appendRun({ time: 't' }, { root, env: NO_ENV, file: path.join(blocker, 'log.jsonl') })).toBe(false);
  });

  it('readRuns skips a torn line and gives [] for a missing file', () => {
    const file = path.join(root, 'torn.jsonl');
    fs.writeFileSync(file, '{"a":1}\n{"a":\n\n{"a":3}\n');
    expect(readRuns(file)).toEqual([{ a: 1 }, { a: 3 }]);
    expect(readRuns(path.join(root, 'none.jsonl'))).toEqual([]);
  });
});

describe('runStats and statsLines', () => {
  const now = Date.parse('2026-11-19T12:00:00Z');
  const at = (h) => new Date(now - h * 3_600_000).toISOString();
  const rows = [
    { time: at(1), via: 'test:changed', mode: 'some', picked: 10, total: 400, pick_s: 2, run_s: 60, exit: 0 },
    { time: at(2), via: 'test:changed', mode: 'some', picked: 40, total: 400, pick_s: 3, run_s: 100, exit: 1 },
    { time: at(3), via: 'test:changed', mode: 'full', picked: 400, total: 400, pick_s: 4, run_s: 2400, exit: 0 },
    { time: at(4), via: 'test:changed', mode: 'none', picked: 0, total: 400, pick_s: 2, run_s: 0, exit: 0 },
    { time: at(5), via: 'test:changed', mode: 'some', picked: 5, total: 400, pick_s: 2, list: true },
    { time: at(6), via: 'vitest', mode: 'full', picked: 400, run_s: 2300, exit: 0 },
    { time: at(24 * 20), via: 'vitest', mode: 'full', run_s: 9999, exit: 1 },
    { time: 'not a time', mode: 'full' },
  ];

  it('counts the runs in the window, leaves --list out, and takes medians', () => {
    const s = runStats(rows, { days: 14, now });
    expect(s.runs).toBe(5);
    expect(s.lists).toBe(1);
    expect(s.split).toEqual({ full: 2, some: 2, none: 1 });
    expect(s.via).toEqual({ 'test:changed': 4, vitest: 1 });
    // shares 0.025, 0.1, 1 (full), 0 (none): median (0.025 + 0.1) / 2
    expect(s.medianShare).toBeCloseTo(0.0625);
    expect(s.medianRunSByMode).toEqual({ full: 2350, some: 80 });
    expect(s.medianRunS).toBe(100);
    expect(s.failedRuns).toBe(1);
  });

  it('the read view names the file and the numbers; an empty log says so', () => {
    const lines = statsLines(runStats(rows, { days: 14, now }), '/f.jsonl');
    expect(lines[0]).toBe('Test runs, last 14 days (/f.jsonl):');
    expect(lines.join('\n')).toContain('runs 5: full 2, some 2, none 1 (4 test:changed, 1 vitest); 1 --list picks not counted');
    expect(lines.join('\n')).toContain('median picked share (test:changed, FULL as 100 %): 6 %');
    expect(lines.join('\n')).toContain('full 39.2 min, some 80 s');
    expect(lines.join('\n')).toContain('failed runs: 1');
    expect(statsLines(runStats([], { now }), '/f.jsonl')[1]).toBe('  no runs logged');
  });
});

describe('the reporter helpers', () => {
  it('fileFilters: the non-flag arguments after run', () => {
    expect(fileFilters(['node', 'vitest.mjs', 'run'])).toEqual([]);
    expect(fileFilters(['node', 'vitest.mjs', 'run', 'a.test.ts', '--reporter', 'dot', 'b'])).toEqual(['a.test.ts', 'b']);
    expect(fileFilters(['node', 'vitest.mjs', 'run', '--bail=1', 'x.test.mjs'])).toEqual(['x.test.mjs']);
    expect(fileFilters(['node', 'vitest.mjs'])).toEqual([]);
  });

  it('countTests: every test case and the failed ones', () => {
    const mod = (states) => ({ children: { allTests: () => states.map((s) => ({ result: () => ({ state: s }) })) } });
    expect(countTests([mod(['passed', 'failed']), mod(['passed', 'skipped'])])).toEqual({ tests: 4, failed: 1, modules: 2 });
    expect(countTests(undefined)).toEqual({ tests: 0, failed: 0, modules: 0 });
  });

  // GUARDS-STALL-1: the last line before a silence says which file it stood in.
  it('sayFiles: a line when a test file starts and when it is done, and one for its first red test; off by default', () => {
    const lines = [];
    const file = (name) => ({ moduleId: path.join(root, 'tests', name), errors: () => [] });
    const red = (module) => ({ module, result: () => ({ state: 'failed', errors: [{ message: 'x' }] }) });
    const r = new TestRunReporter({ sayFiles: (text) => (expect(text.endsWith('\n')).toBe(true), lines.push(text.slice(0, -1))) });
    r.onInit({ config: { root } });
    const [a, b] = [file('a.test.ts'), file('b.test.ts')];
    r.onTestModuleQueued(a);
    r.onTestCaseResult(red(a));
    r.onTestCaseResult(red(a));
    r.onTestModuleEnd(a);
    r.onTestModuleQueued(b);
    // Each on a line of its own, also after text without a newline.
    expect(lines).toEqual(['\ntest:guards: file started: tests/a.test.ts', '\ntest:guards: red test in: tests/a.test.ts', '\ntest:guards: file done: tests/a.test.ts', '\ntest:guards: file started: tests/b.test.ts']);
    expect(lines.map((l) => fileLineOf(l.trim()).what)).toEqual(['started', 'red', 'done', 'started']);
    expect(fileLineOf('test:guards: the register tests started')).toBeNull();
    expect(new TestRunReporter().sayFiles).toBeNull();
  });

  it('sayFiles: an unhandled error is a red line while the run is going, not only at its end (a hang never gets there)', () => {
    const said = [];
    const errors = [];
    const ticks = new Set();
    const timers = { setInterval: (fn) => (ticks.add(fn), fn), clearInterval: (fn) => ticks.delete(fn) };
    const r = new TestRunReporter({ sayFiles: (text) => said.push(text), timers });
    r.onInit({ config: { root, watch: true }, state: { getUnhandledErrors: () => errors } });
    r.onTestRunStart([]);
    const tick = () => { for (const fn of ticks) fn(); };
    tick();
    expect(said).toEqual([]);
    errors.push({ message: 'x', VITEST_TEST_PATH: path.join(root, 'tests', 'a.test.ts') }, { message: 'y' });
    tick();
    tick();
    expect(said).toEqual([fileText('red', 'tests/a.test.ts'), fileText('red', 'no file known (unhandled)')]);
    r.onTestRunEnd([], errors);
    expect(ticks.size).toBe(0);
    // Off without sayFiles: no timer in an ordinary run.
    new TestRunReporter({ timers }).onTestRunStart([]);
    expect(ticks.size).toBe(0);
  });
});

// TEST-EFF-3: slow-e2e.json proposed from the median of each file's last 5 representative local full runs.
describe('per-file times and the slow list proposal', () => {
  const f = (rel, ms, state = 'pass') => ({ filepath: path.join(root, rel), result: { state, duration: ms } });
  const row = (time, files, extra = {}) => ({ time, complete: true, overloaded: false, files, ...extra });

  it('fileTimesRow: repo-relative seconds, complete only when every file ended, overloaded under 20 % free', () => {
    const r = fileTimesRow([f('tests/a.test.ts', 31_240), f('tests/b.test.ts', 900, 'fail')], { root, now: new Date('2026-12-12T10:00:00Z'), runS: 40, exit: 1, freePct: [45, 30] });
    expect(r).toMatchObject({ time: '2026-12-12T10:00:00.000Z', complete: true, overloaded: false, min_free_pct: 30, run_s: 40, exit: 1 });
    expect(r.files).toEqual({ 'tests/a.test.ts': 31.2, 'tests/b.test.ts': 0.9 });
    // a file still running when the run stopped: not complete
    expect(fileTimesRow([f('tests/a.test.ts', 10), { filepath: path.join(root, 'tests/c.test.ts'), result: { state: 'run' } }], { root }).complete).toBe(false);
    expect(fileTimesRow([], { root }).complete).toBe(false);
    expect(fileTimesRow([f('tests/a.test.ts', 10)], { root, freePct: [50, 12] }).overloaded).toBe(true);
  });

  it('freeMemorySampler: a dip in the middle of the run marks it overloaded, not only the start and the end (GEMINI-P2-1)', () => {
    const values = [60, 50, 8, 45, 70];
    let tick = null;
    const timers = { setInterval: (fn) => ((tick = fn), { unref() {} }), clearInterval: () => (tick = null) };
    const s = freeMemorySampler({ read: () => values.shift(), timers });
    tick();
    tick();
    tick();
    const freePct = s.stop();
    expect(tick).toBeNull();
    expect(freePct).toEqual([60, 8, 70]);
    expect(s.count()).toBe(5);
    const r = fileTimesRow([f('tests/a.test.ts', 10)], { root, freePct, samples: s.count() });
    expect(r).toMatchObject({ overloaded: true, min_free_pct: 8, free_samples: 5 });
  });

  it('appendFileTimes keeps the newest rows, and writes nothing in CI or when the log is off', () => {
    const file = path.join(root, 'times.jsonl');
    for (let i = 0; i < 5; i++) expect(appendFileTimes(row(`t${i}`, { a: i }), { root, env: NO_ENV, file, keep: 3 })).toBe(true);
    expect(readRuns(file).map((r) => r.time)).toEqual(['t2', 't3', 't4']);
    expect(appendFileTimes(row('t9', {}), { root, env: { CI: 'true' }, file })).toBe(false);
    expect(fileTimesPath(root, NO_ENV)).toBe(path.join(root, 'scripts/.queue', 'test-file-times.jsonl'));
  });

  it('proposeSlow: the median of the last 5 representative runs per file; incomplete and overloaded runs left out', () => {
    const rows = [
      row('2026-12-01', { 'old.test.ts': 100, 'a.test.ts': 10 }),
      ...[40, 42, 38, 300, 41].map((s, i) => row(`2026-12-0${i + 2}`, { 'a.test.ts': s, 'b.test.ts': 20, 'c.test.ts': 35 })),
      row('2026-12-08', { 'a.test.ts': 999, 'b.test.ts': 999 }, { complete: false }),
      row('2026-12-09', { 'a.test.ts': 999, 'b.test.ts': 999 }, { overloaded: true }),
    ];
    const p = proposeSlow(rows, { thresholdSec: 30 });
    // a: last 5 are 40 42 38 300 41 -> median 41 (the first row's 10 is older than the last 5); one slow outlier does not count
    expect(p.files).toEqual([
      { file: 'a.test.ts', medianSec: 41, runs: 5 },
      { file: 'c.test.ts', medianSec: 35, runs: 5 },
    ]);
    expect(p.used).toBe(6);
    expect(p.skipped).toEqual({ incomplete: 1, overloaded: 1, partial: 0 });
    // old.test.ts has one run only (fewer than 3): not proposed however slow
    expect(p.files.some((x) => x.file === 'old.test.ts')).toBe(false);
  });

  it('slowDiff and slowListText: what is added, removed and changed, in the list format the quick gate reads', () => {
    const current = { about: 'x', files: [{ file: 'a.test.ts', medianSec: 30 }, { file: 'gone.test.ts', medianSec: 50 }, { file: 'c.test.ts', medianSec: 34 }] };
    const proposed = [{ file: 'a.test.ts', medianSec: 41 }, { file: 'c.test.ts', medianSec: 35 }, { file: 'new.test.ts', medianSec: 394 }];
    expect(slowDiff(current, proposed)).toEqual({ added: ['new.test.ts'], removed: ['gone.test.ts'], changed: [{ file: 'a.test.ts', from: 30, to: 41 }] });
    const text = slowListText(current, { files: proposed }, { today: '2026-12-12' });
    const d = JSON.parse(text);
    expect(d).toMatchObject({ measured: '2026-12-12', thresholdSec: 45, files: proposed });
    expect(d.about).toMatch(/--propose-slow/);
  });

  it('proposeSlowLines: a deleted test file is not proposed, though its old rows are still in the log (GEMINI-P2-1)', () => {
    const log = path.join(root, 'times.jsonl');
    for (let i = 0; i < 3; i++) appendFileTimes(row(`2026-12-0${i + 1}`, { 'tests/kept.test.ts': 50, 'tests/deleted.test.ts': 60 }), { root, env: NO_ENV, file: log });
    fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tests', 'kept.test.ts'), '');
    const r = proposeSlowLines({ root, env: { RAVENSEAT_TEST_FILE_TIMES_LOG: log } });
    expect(r.proposal.files.map((x) => x.file)).toEqual(['tests/kept.test.ts']);
    expect(r.proposal.gone).toEqual(['tests/deleted.test.ts']);
    expect(r.lines.join('\n')).toMatch(/1 file\(s\) no longer in the repo left out/);
    // Pure: without an `exists` check every measured file counts, as before.
    expect(proposeSlow(readRuns(log)).files.map((x) => x.file)).toEqual(['tests/deleted.test.ts', 'tests/kept.test.ts']);
  });

  it('HEAVY-CI-1 (P1-5): a run that left the heavy files out is never complete, and never drops them from the list', () => {
    const partialRow = fileTimesRow([f('tests/light.test.ts', 2_000)], { root, leftOut: 61 });
    expect(partialRow).toMatchObject({ complete: false, heavy_left_out: 61 });
    expect(fileTimesRow([f('tests/light.test.ts', 2_000)], { root }).heavy_left_out).toBeUndefined();
    // 30 partial local runs (an old row with complete:true but heavy_left_out set counts as partial too)
    const rows = Array.from({ length: 30 }, (_, i) => row(`2026-12-${String(i + 1).padStart(2, '0')}`, { 'tests/light.test.ts': 2 }, { heavy_left_out: 61 }));
    const current = [{ file: 'tests/heavy.test.ts', medianSec: 120 }];
    const p = proposeSlow(rows, { current });
    expect(p.used).toBe(0);
    expect(p.skipped.partial).toBe(30);
    // with full runs beside them: a listed file without a row keeps its median, never removed
    const full = [1, 2, 3].map((i) => row(`2027-01-0${i}`, { 'tests/light.test.ts': 2, 'tests/big.test.ts': 90 }));
    const q = proposeSlow([...rows, ...full], { current });
    expect(q.files).toEqual([
      { file: 'tests/heavy.test.ts', medianSec: 120, runs: 0 },
      { file: 'tests/big.test.ts', medianSec: 90, runs: 3 },
    ]);
    expect(q.kept).toEqual(['tests/heavy.test.ts']);
    expect(slowDiff({ files: current }, q.files).removed).toEqual([]);
  });

  it('OPT-1: a listed file with too few representative rows is kept, also when old complete rows (no heavy_left_out) lack it', () => {
    // The live log on 13.12: 2 complete rows with the heavy files, then 3 old complete:true rows written before
    // heavy_left_out existed that left them out. need = 3, the heavy files have 2 rows: they were dropped from both loops.
    const withHeavy = [1, 2].map((i) => row(`2026-12-0${i}`, { 'tests/heavy.test.ts': 300, 'tests/light.test.ts': 2, 'tests/newslow.test.ts': 50 }));
    const oldRows = [3, 4, 5].map((i) => row(`2026-12-0${i}`, { 'tests/light.test.ts': 2, 'tests/newslow.test.ts': 50 }));
    const current = [{ file: 'tests/heavy.test.ts', medianSec: 305 }];
    const p = proposeSlow([...withHeavy, ...oldRows], { current });
    expect(p.files).toEqual([
      { file: 'tests/heavy.test.ts', medianSec: 305, runs: 2 },
      { file: 'tests/newslow.test.ts', medianSec: 50, runs: 5 },
    ]);
    expect(p.kept).toEqual(['tests/heavy.test.ts']);
    expect(slowDiff({ files: current }, p.files).removed).toEqual([]);
    // a file not on the list still needs `need` rows to be proposed
    const q = proposeSlow([...withHeavy, ...oldRows]);
    expect(q.files.map((x) => x.file)).toEqual(['tests/newslow.test.ts']);
  });

  it('HEAVY-CI-1 (P1-5): the default threshold is 45 s, as HEAVY_E2E_SEC', () => {
    const rows = [1, 2, 3].map((i) => row(`2026-12-0${i}`, { 'a.test.ts': 40, 'b.test.ts': 46 }));
    expect(proposeSlow(rows).files.map((x) => x.file)).toEqual(['b.test.ts']);
    expect(JSON.parse(slowListText(null, { files: [] }, { today: 'x' })).thresholdSec).toBe(45);
  });

  it('proposeSlowLines: no representative run yet proposes nothing', () => {
    const r = proposeSlowLines({ root, env: { RAVENSEAT_TEST_FILE_TIMES_LOG: path.join(root, 'none.jsonl') } });
    expect(r.text).toBeNull();
    expect(r.lines.join('\n')).toMatch(/no representative run yet/);
  });

  // SLOW-LIST-FRESH-1: a heavy file made after the list was measured ran in every local suite for nine days, unseen.
  const slowRepo = (listed) => {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
    for (const n of ['listed', 'missed', 'light']) fs.writeFileSync(path.join(root, 'tests', `${n}.test.ts`), '');
    fs.writeFileSync(path.join(root, 'scripts', 'slow-e2e.json'), listed);
  };
  const LISTED = JSON.stringify({ files: [{ file: 'tests/listed.test.ts', medianSec: 90 }] });
  const TIMES = { 'tests/listed.test.ts': 90, 'tests/missed.test.ts': 130, 'tests/light.test.ts': 2, 'tests/deleted.test.ts': 200 };

  it('a slow list that misses a file measured at or over the threshold gives one warning line naming it, and the row is still written', () => {
    slowRepo(LISTED);
    const file = path.join(root, 'times.jsonl');
    const said = [];
    // Local runs leave the listed heavy files out (complete: false), but the missed file did run in them.
    for (let i = 1; i <= 3; i++) {
      said.length = 0;
      expect(appendFileTimes(row(`2026-12-1${i}`, TIMES, { complete: false, heavy_left_out: 1 }), { root, env: NO_ENV, file, warn: (l) => said.push(l) })).toBe(true);
    }
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^test-runs: warning: scripts\/slow-e2e\.json misses 1 file\(s\) measured at 45 s or more: tests\/missed\.test\.ts \(130 s\)\. /);
    expect(said[0]).not.toMatch(/\n|listed\.test|light\.test|deleted\.test/);
    expect(proposeSlowLines({ root, env: { RAVENSEAT_TEST_FILE_TIMES_LOG: file } }).lines).toContain(said[0]);
  });

  it('no warning when the list has every slow file, on overloaded or stopped runs, or without a readable list; a failing warn never stops the run', () => {
    const file = path.join(root, 'times.jsonl');
    const said = [];
    const add = (extra = {}, warn = (l) => said.push(l)) => appendFileTimes(row('2026-12-11', TIMES, extra), { root, env: NO_ENV, file, warn });
    expect(add()).toBe(true); // no list at all
    slowRepo('{ not json');
    expect(add()).toBe(true);
    slowRepo(JSON.stringify({ files: Object.keys(TIMES).map((f) => ({ file: f, medianSec: 60 })) }));
    expect(add()).toBe(true);
    fs.rmSync(file);
    slowRepo(LISTED);
    expect(add({ overloaded: true })).toBe(true);
    expect(add({ complete: false })).toBe(true);
    expect(said).toEqual([]);
    expect(
      add({}, () => {
        throw new Error('closed pipe');
      }),
    ).toBe(true);
  });

  it('mergeOnce, gateEvidenceRunFiles and receiveGateDeferred are left out of a local standard run, and run in CI and with RAVENSEAT_FULL_E2E=1', () => {
    const files = ['mergeOnce', 'gateEvidenceRunFiles', 'receiveGateDeferred'].map((n) => `tests/orchestrator/__tests__/${n}.test.ts`);
    expect(riskExcludes({ env: {}, argv: [], files })).toEqual({ files, byTier: { low: 0, flow: 0, heavy: 3 } });
    expect(riskExcludes({ env: { CI: 'true' }, argv: [], files }).files).toEqual([]);
    expect(riskExcludes({ env: { RAVENSEAT_FULL_E2E: '1' }, argv: [], files }).files).toEqual([]);
  });

  it('the checked-in slow list has the format the proposal writes', () => {
    const list = JSON.parse(fs.readFileSync(new URL('../slow-e2e.json', import.meta.url), 'utf8'));
    expect(Number.isFinite(list.thresholdSec)).toBe(true);
    for (const x of list.files) expect(x).toEqual({ file: expect.stringMatching(/\.test\.(ts|mjs)$/), medianSec: expect.any(Number) });
  });
});
