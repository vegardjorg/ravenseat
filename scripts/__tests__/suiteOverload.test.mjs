// =============================================================
// suiteOverload.test.mjs: a full run says how many test files run at once and why, leaves a row when it is stopped, and
// stops itself when the machine is overloaded (SUITE-OVERLOAD-1, owner 22.12).
//
// Pure: no process is started here. The run through vitest itself and the killed process are in testLoad.test.mjs.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { overloadLine, overloadWatch, poolFor, poolLine, poolReason, timeLimitOnly } from '../test-load.mjs';
import { phaseCounts, phaseEndLines, phaseOutput, runPhases } from '../test-phases.mjs';
import TestRunReporter from '../test-run-reporter.mjs';
import { appendRun, openRun, readRuns, runStats, statsLines } from '../test-runs.mjs';

const require = createRequire(import.meta.url);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-overload-'));
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));
let n = 0;
const logFile = () => path.join(DIR, `runs-${++n}.jsonl`);
const NO_ENV = {};

const LIMIT = { message: 'Test timed out in 60000ms.\nIf this is a long-running test, pass a timeout value as the last argument.' };
const HOOK_LIMIT = { message: 'Hook timed out in 60000ms.\nIf this is a long-running hook, pass a timeout value.' };
const ASSERT = { name: 'AssertionError', message: "expected 'a' to contain 'b'" };

const freeAt = (pct) => ({ freeMem: pct * 1e8, totalMem: 100e8 });

/** Fake vitest objects: a test case of a file with these errors, and the main process that counts its cancels. */
const testCase = (file, errors, name = 'a test') => ({ fullName: name, module: { moduleId: path.join(DIR, file) }, result: () => ({ state: errors.length ? 'failed' : 'passed', errors }) });
function fakeVitest() {
  const v = { config: { root: DIR }, cancels: 0, cancelCurrentRun: async () => void v.cancels++ };
  return v;
}
const timers = () => {
  const t = { fn: null, setInterval: (fn) => ((t.fn = fn), { unref() {} }), clearInterval: () => (t.fn = null) };
  return t;
};
function reporter(extra = {}) {
  const v = fakeVitest();
  const r = new TestRunReporter({ watchOverload: true, timers: timers(), ...extra });
  r.onInit(v);
  return { r, v };
}

describe('criterion 1: the number of test files at once, and the reason', () => {
  it('names the memory cap: free memory 27 %: 2', () => {
    const pool = poolFor({ argv: [], env: {}, cores: 8, ...freeAt(27) });
    expect(poolReason(pool, { cores: 8 })).toBe('free memory 27 %: 2 e2e forks');
    expect(poolLine(pool, { cores: 8 })).toBe('test-phases: 2 test files at once (free memory 27 %: 2 e2e forks); the unit tests run first, 4 at once');
  });

  it('says why when no memory cap applies: the local limit, few cores, or CI', () => {
    expect(poolReason(poolFor({ argv: [], env: {}, cores: 8, ...freeAt(60) }), { cores: 8 })).toBe('the local limit, no memory cap: 4 e2e forks');
    expect(poolReason(poolFor({ argv: [], env: {}, cores: 2, ...freeAt(60) }), { cores: 2 })).toBe('half of 2 cores: 1 e2e fork');
    expect(poolReason(poolFor({ argv: [], env: { CI: 'true' }, cores: 4, ...freeAt(5) }), { cores: 4 })).toBe("CI: vitest's own count");
    expect(poolLine(poolFor({ argv: [], env: { CI: 'true' }, cores: 4, ...freeAt(5) }), { cores: 4 })).toContain("test files at once: vitest's own count (CI)");
  });

  it('the main suite row in the run log holds the number and the reason (red first)', async () => {
    const rows = [];
    const counts = { modules: 600, tests: 9000, failed: 0, files_done: 600, files_total: 600, pool: { workers: 4, forks: 2, reason: 'free memory 27 %: 2 e2e forks' } };
    const code = await runPhases({ runPhase: async (name) => ({ exit: 0, sec: 1, counts: name === 'main' ? counts : { modules: 4 } }), log: (r) => rows.push(r), say: () => {} });
    expect(code).toBe(0);
    expect(rows.at(-1)).toMatchObject({ phase: 'main', mode: 'full', workers: 4, forks: 2, pool_reason: 'free memory 27 %: 2 e2e forks', files_done: 600, files_total: 600 });
  });
});

describe('criterion 2: a run that is stopped still leaves a row', () => {
  const base = { via: 'test-phases', phase: 'main', mode: 'open', forks: 2, pool_reason: 'free memory 27 %: 2 e2e forks' };

  it('the row is there from the start, follows the files done, and is gone only after a normal end', () => {
    const file = logFile();
    appendRun({ time: 't0', via: 'vitest', mode: 'some' }, { env: NO_ENV, file });
    const run = openRun({ ...base, files_done: 0, files_total: 607, run_s: 0 }, { env: NO_ENV, file });
    expect(readRuns(file).at(-1)).toMatchObject({ mode: 'open', files_done: 0, files_total: 607, run_s: 0 });
    // another run logs its row in between: both stay
    appendRun({ time: 't1', via: 'vitest', mode: 'some' }, { env: NO_ENV, file });
    expect(run.update({ files_done: 431, run_s: 3601.5 })).toBe(true);
    // stopped here (nothing more is written): the row says how far it came
    expect(readRuns(file).map((r) => [r.time?.length === 2 ? r.time : 'open', r.files_done, r.files_total, r.run_s])).toEqual([
      ['t0', undefined, undefined, undefined],
      ['open', 431, 607, 3601.5],
      ['t1', undefined, undefined, undefined],
    ]);
    expect(run.close()).toBe(true);
    expect(readRuns(file).map((r) => r.time)).toEqual(['t0', 't1']);
    // closed is closed: a late timer writes nothing
    expect(run.update({ files_done: 607 })).toBe(false);
    expect(readRuns(file)).toHaveLength(2);
  });

  it('two full runs at once keep a row each', () => {
    const file = logFile();
    const a = openRun({ ...base, files_done: 0, files_total: 10, run_s: 0 }, { env: NO_ENV, file });
    const b = openRun({ ...base, files_done: 0, files_total: 20, run_s: 0 }, { env: NO_ENV, file });
    a.update({ files_done: 3 });
    b.update({ files_done: 5 });
    a.close();
    expect(readRuns(file).map((r) => [r.files_done, r.files_total])).toEqual([[5, 20]]);
  });

  it('the row is written again when the log was cut or removed under the run', () => {
    const file = logFile();
    const run = openRun({ ...base, files_done: 0, files_total: 10, run_s: 0 }, { env: NO_ENV, file });
    fs.rmSync(file);
    expect(run.update({ files_done: 4 })).toBe(true);
    expect(readRuns(file)).toMatchObject([{ files_done: 4, files_total: 10 }]);
  });

  it('a log cut between the read and the write: no other row is written over', () => {
    const file = logFile();
    fs.writeFileSync(file, `${JSON.stringify({ time: 'old' })}\n`);
    const run = openRun({ ...base, files_done: 0, files_total: 10, run_s: 0 }, { env: NO_ENV, file });
    const others = `${Array.from({ length: 20 }, (_, i) => JSON.stringify({ time: `t${i}` })).join('\n')}\n`;
    // The cut lands right before the row is opened for writing (what another run's appendRun does at the size limit).
    const open = fs.openSync;
    fs.openSync = (p, flags, ...rest) => {
      if (p === file && flags === 'r+') fs.writeFileSync(file, others);
      return open(p, flags, ...rest);
    };
    try {
      expect(run.update({ files_done: 4 })).toBe(true);
    } finally {
      fs.openSync = open;
    }
    expect(readRuns(file).map((r) => r.time).slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `t${i}`));
    expect(readRuns(file).at(-1)).toMatchObject({ files_done: 4, files_total: 10 });
  });

  it('nothing is logged in CI or with the log off', () => {
    const file = logFile();
    expect(openRun(base, { env: { CI: 'true' }, file }).update({ files_done: 1 })).toBe(false);
    expect(openRun(base, { env: { RAVENSEAT_TEST_RUNS: 'off' }, file }).close()).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('the reporter opens the row with the total, counts the files that end, and leaves it until finish()', () => {
    const file = logFile();
    let now = 1_000_000;
    const t = timers();
    const { r } = reporter({ openRow: base, log: { env: NO_ENV, file }, now: () => now, timers: t });
    r.onTestRunStart([{}, {}, {}]);
    expect(readRuns(file)).toMatchObject([{ mode: 'open', files_done: 0, files_total: 3 }]);
    now += 65_000;
    r.onTestModuleEnd({ moduleId: 'a' });
    t.fn();
    expect(readRuns(file)).toMatchObject([{ files_done: 1, files_total: 3, run_s: 65 }]);
    r.onTestRunEnd([], []);
    expect(readRuns(file)).toHaveLength(1);
    r.finish();
    expect(readRuns(file)).toEqual([]);
    expect(t.fn).toBe(null);
  });

  // Failure path: the row cannot be written -> the run goes on and its exit code is unchanged.
  it('a log that cannot be written never throws, and the run keeps its exit code', async () => {
    const blocked = path.join(DIR, 'a-file');
    fs.writeFileSync(blocked, '');
    const file = path.join(blocked, 'runs.jsonl');
    const { r, v } = reporter({ openRow: base, log: { env: NO_ENV, file } });
    r.onTestRunStart([{}, {}]);
    r.onTestModuleEnd({ moduleId: 'a' });
    r.finish();
    expect(v.cancels).toBe(0);
    expect(r.progress()).toMatchObject({ files_done: 1, files_total: 2 });
    for (const exit of [0, 1]) {
      const code = await runPhases({ runPhase: async (name) => ({ exit: name === 'main' ? exit : 0, sec: 1, counts: { failed: exit } }), log: (row) => appendRun(row, { env: NO_ENV, file }), say: () => {} });
      expect(code).toBe(exit);
    }
  });

  it('--stats counts it apart: never as a full run, a run time or a failed run', () => {
    const now = Date.parse('2026-12-22T12:00:00Z');
    const time = new Date(now - 3_600_000).toISOString();
    const rows = [
      { time, via: 'test-phases', phase: 'main', mode: 'full', run_s: 600, exit: 0 },
      { ...base, time, run_s: 3600, files_done: 400, files_total: 607 },
      { time, via: 'test-phases', phase: 'main', mode: 'stopped', overloaded: true, run_s: 90, exit: 1 },
    ];
    const s = runStats(rows, { now });
    expect(s).toMatchObject({ runs: 1, unfinished: 2, medianRunS: 600, failedRuns: 0 });
    expect(statsLines(s, 'f').join('\n')).toContain('no end: 2 full run(s) stopped early, stopped from outside or still running');
    expect(statsLines(runStats(rows.slice(1), { now }), 'f').join('\n')).toContain('no end: 2 full run(s)');
  });

  it("merge's own full run time never reads an open or an overloaded row", () => {
    const { runTimes } = require('../../plugin/scripts/orchestrator/lib/batchMerge.js');
    const full = { via: 'test-phases', phase: 'main', mode: 'full', run_s: 600 };
    expect(runTimes([full, { ...base, run_s: 30 }, { ...full, mode: 'stopped', run_s: 90 }]).F).toBe(600);
  });
});

describe('criterion 3: three failed tests that only hit the time limit stop the run', () => {
  it('stops at the third, in two or more files, and says OVERLOADED', () => {
    const said = [];
    const { r, v } = reporter({ onOverload: (o) => said.push(o) });
    r.onTestRunStart([{}, {}, {}, {}]);
    r.onTestCaseResult(testCase('a.test.ts', [LIMIT], 'one'));
    r.onTestCaseResult(testCase('a.test.ts', [HOOK_LIMIT], 'two'));
    r.onTestModuleEnd({ moduleId: 'a' });
    expect(v.cancels).toBe(0);
    r.onTestCaseResult(testCase('b.test.ts', [LIMIT], 'three'));
    expect(v.cancels).toBe(1);
    expect(said).toEqual([{ tests: 3, files: ['a.test.ts', 'b.test.ts'], other: 0 }]);
    // the files the stop leaves out are not files done
    r.onTestModuleEnd({ moduleId: 'c' });
    expect(r.progress()).toMatchObject({ files_done: 1, files_total: 4, overloaded: { tests: 3 } });
  });

  // Review L2: a beforeAll at the time limit fails the suite or the file and leaves its tests skipped.
  it('a suite hook or a file hook that hits the time limit counts too', () => {
    const { r, v } = reporter();
    const suite = (file, errors) => ({ type: 'suite', module: { moduleId: path.join(DIR, file) }, errors: () => errors });
    const module = (file, errors) => ({ type: 'module', moduleId: path.join(DIR, file), errors: () => errors });
    r.onTestRunStart([{}, {}, {}]);
    r.onTestSuiteResult(suite('a.test.ts', [HOOK_LIMIT]));
    r.onTestSuiteResult(suite('a.test.ts', [])); // red only through a test in it: that test counts, not the suite
    r.onTestModuleEnd(module('a.test.ts', []));
    r.onTestModuleEnd(module('b.test.ts', [HOOK_LIMIT]));
    expect(v.cancels).toBe(0);
    r.onTestModuleEnd(module('c.test.ts', [HOOK_LIMIT]));
    expect(v.cancels).toBe(1);
    // the file whose own hook made it the third did end: it is done
    expect(r.progress()).toMatchObject({ files_done: 3, overloaded: { tests: 3, files: ['a.test.ts', 'b.test.ts', 'c.test.ts'], other: 0 } });
  });

  it('a suite or file that failed on something else never counts as a time limit', () => {
    const { r, v } = reporter();
    for (const f of ['a', 'b', 'c']) r.onTestModuleEnd({ moduleId: path.join(DIR, `${f}.test.ts`), errors: () => [{ message: 'Cannot find module x' }] });
    expect(v.cancels).toBe(0);
  });

  it('a file of a later group that vitest starts anyway is stopped too, and it says it once', () => {
    const said = [];
    const { r, v } = reporter({ onOverload: (o) => said.push(o) });
    for (const f of ['a', 'b', 'c']) r.onTestCaseResult(testCase(`${f}.test.ts`, [LIMIT]));
    r.onTestModuleQueued({ moduleId: 'later' });
    expect(v.cancels).toBe(2);
    r.onTestCaseResult(testCase('d.test.ts', [LIMIT]));
    expect(said).toHaveLength(1);
  });

  it('the verdict line replaces the red verdict and the vitest summary, and says it is no verdict on the code', () => {
    const counts = { failed: 3, timeout: 3, files_done: 48, files_total: 607, pool: { forks: 2, reason: 'free memory 27 %: 2 e2e forks' }, overloaded: { tests: 3, files: ['a.test.ts', 'b.test.ts'], other: 0 } };
    const filter = phaseOutput();
    for (const l of [' Test Files  2 failed | 46 passed (607)', '      Tests  3 failed']) filter.line(l);
    const lines = phaseEndLines('main', { exit: 1, sec: 312, counts }, { filter });
    expect(lines.at(-1)).toBe(
      'test-phases: OVERLOADED: 3 failed tests or hooks in 2 files only hit the time limit, so the main suite was stopped early after 312 s (48 of 607 files done; free memory 27 %: 2 e2e forks). This is no verdict on the code: run it again on a calmer machine',
    );
    expect(lines.join('\n')).not.toMatch(/RED in the main suite|Test Files/);
  });

  // The gate reruns only the red files of a red full run and lets a green rerun stand for it. A stopped run never
  // reached the other files, so no reader may give it a list of files.
  it('the gate reads no file list from an overloaded run, so a green file rerun never stands for the whole suite', () => {
    const DC = require('../../plugin/scripts/orchestrator/lib/deltaClass.js');
    const { phaseFailFiles } = require('../../plugin/scripts/orchestrator/lib/outputTrim.js');
    const names = ['tests/a.test.ts > one', 'tests/a.test.ts > two', 'tests/b.test.ts > three'];
    const text = [' ❯ tests/a.test.ts (2 tests | 2 failed) 9ms', ' ❯ tests/b.test.ts (1 test | 1 failed) 9ms', ...names.flatMap((x) => [` FAIL  ${x}`, 'Error: Test timed out in 60000ms.'])];
    const summary = [' Test Files  2 failed (2)', '      Tests  3 failed (3)'];
    const end = (over) => {
      const filter = phaseOutput();
      for (const l of summary) filter.line(l);
      return [...text, ...phaseEndLines('main', { exit: 1, sec: 9, counts: { failed: 3, timeout: 3, unhandled: 0, failedFiles: 0, overloaded: over } }, { filter })].join('\n');
    };
    const readers = (out) => [DC.failingTestFiles(out), DC.cacheFailingFiles({ before: {}, after: { 'h/:tests/a.test.ts': { failed: true }, 'h/:tests/b.test.ts': { failed: true } }, output: out }), phaseFailFiles(out)];
    // the same red without the overload is read, so the null below is the overload's doing
    expect(readers(end(undefined))).toEqual([['tests/a.test.ts', 'tests/b.test.ts'], ['tests/a.test.ts', 'tests/b.test.ts'], ['tests/a.test.ts', 'tests/b.test.ts']]);
    expect(readers(end({ tests: 3, files: ['tests/a.test.ts', 'tests/b.test.ts'], other: 0 }))).toEqual([null, null, null]);
  });

  it('the run exits red, once, and its row is no full run', async () => {
    const rows = [];
    const ran = [];
    const runPhase = async (name) => {
      ran.push(name);
      return { exit: name === 'main' ? 1 : 0, sec: 9, counts: name === 'main' ? { failed: 3, timeout: 3, overloaded: { tests: 3, files: ['a', 'b'], other: 0 } } : {} };
    };
    expect(await runPhases({ runPhase, log: (r) => rows.push(r), say: () => {} })).toBe(1);
    expect(ran).toEqual(['consistency', 'main']);
    expect(rows.at(-1)).toMatchObject({ mode: 'stopped', overloaded: true, exit: 1 });
  });
});

// Review M1: the gate must give no verdict on an overload stop. The rules are pure (cli/gates/overload.mjs); the real
// gates.mjs with its exit code and its evidence is in testLoad.test.mjs.
describe('the gate reads the OVERLOADED line as no verdict', () => {
  const load = () => import('../../plugin/scripts/orchestrator/cli/gates/overload.mjs');
  const LINE = overloadLine({ tests: 3, files: ['a', 'b'], other: 0 }, { sec: 9 });
  const TESTS = 'node scripts/test-phases.mjs';

  it('only the last verdict of test-phases counts, and never one with a vitest summary after it', async () => {
    const { overloadStop } = await load();
    expect(overloadStop(` FAIL  a.test.ts > one\n${LINE}\n`)).toMatch(/^3 failed tests or hooks in 2 files only hit the time limit/);
    expect(overloadStop(`\u001b[31m${LINE}\u001b[39m\r\n(node:1) a late warning\r\n`)).toMatch(/^3 failed/);
    // a test that prints the line itself: the run's own verdict comes after it
    expect(overloadStop(`${LINE}\ntest-phases: RED in the main suite (1 failed tests, 9 s), after a green consistency phase\n Test Files  1 failed (9)`)).toBe(null);
    expect(overloadStop(`${LINE}\n Test Files  1 failed (9)`)).toBe(null);
    expect(overloadStop(`the text ${LINE}`)).toBe(null);
    expect(overloadStop(overloadLine({ tests: 3, files: ['a', 'b'], other: 1 }, { sec: 9 }))).toBe(null);
    expect(overloadStop('')).toBe(null);
    expect(overloadStop(undefined)).toBe(null);
  });

  it('no verdict only when nothing else was red; a red linter before it keeps the run red', async () => {
    const { overloadOnly, overloadClosing } = await load();
    const run = { failedCount: 2, failedGates: [TESTS, 'npm run redteam'], overloadedGates: new Map([[TESTS, '3 failed tests or hooks']]), notStarted: ['npm run redteam'] };
    const text = { gateCount: 3, mode: 'full', total: 9 };
    expect(overloadOnly(run)).toBe(true);
    // the first words are the ones receive and merge look for on an exit 3
    expect(overloadClosing({ ...run, ...text })).toMatch(/^NOT COMPLETED: node scripts\/test-phases\.mjs stopped itself on an overloaded machine \(3 failed tests or hooks\), 1 not started after it; neither green nor red/);
    const red = { ...run, failedCount: 3, failedGates: ['npm run lint', ...run.failedGates] };
    expect(overloadOnly(red)).toBe(false);
    expect(overloadClosing({ ...red, ...text })).toMatch(/^RED: 1 of 3 gate\(s\) --full failed, and node scripts\/test-phases\.mjs stopped itself/);
    expect(overloadOnly({ failedCount: 0, failedGates: [], overloadedGates: new Map(), notStarted: [] })).toBe(false);
  });

  it('receive and merge say what the closing line says, not that a wait ran out', async () => {
    const { overloadClosing } = await import('../../plugin/scripts/orchestrator/cli/gates/overload.mjs');
    const { waitGaveUp } = await import('../../plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs');
    const why = (notStarted) => {
      const line = overloadClosing({
        failedCount: 1 + notStarted.length, failedGates: ['node t.mjs', ...notStarted], overloadedGates: new Map([['node t.mjs', '3 tests at their time limit']]),
        notStarted, gateCount: 2, mode: 'quick', total: 5,
      });
      return waitGaveUp({ record: { exit: 3 }, log: `GATES quick\n${line}\n` });
    };
    expect(why([])).toBe('node t.mjs stopped itself on an overloaded machine (3 tests at their time limit)');
    expect(why(['npm run e2e'])).toBe('node t.mjs stopped itself on an overloaded machine (3 tests at their time limit)');
  });
});

describe('a second overload stop in a row on the same code is red (review round 2, security M1)', () => {
  const load = () => import('../../plugin/scripts/orchestrator/cli/gates/overload.mjs');
  const TESTS = 'node scripts/test-phases.mjs';
  const note = (x = {}) => ({ time: '2026-12-22T08:00:00Z', kind: 'overloaded', overloaded: [TESTS], ok: false, sha: 'aaa', tree: 'ttt', ...x });
  const run = (x = {}) => ({ time: '2026-12-22T08:10:00Z', kind: 'full', ok: false, sha: 'aaa', gates: [TESTS], failed: [TESTS], ...x });

  it('same commit, or another commit with the same tree', async () => {
    const { repeatedOverload } = await load();
    const ask = (entries, x = {}) => repeatedOverload({ commands: [TESTS], entries, sha: 'aaa', tree: 'ttt', ...x });
    expect(ask([])).toBe(null);
    expect(ask([note()])).toBe(TESTS);
    // a batch builds its merge commit anew: another sha, the same tree
    expect(ask([note()], { sha: 'bbb' })).toBe(TESTS);
    expect(ask([note()], { sha: 'bbb', tree: 'uuu' })).toBe(null);
    expect(ask([note({ sha: null, tree: null })], { sha: null, tree: null })).toBe(null);
    expect(ask([note({ overloaded: ['npm run lint'] })])).toBe(null);
  });

  it('a green run of the command in between starts it over; the red second stop does not', async () => {
    const { repeatedOverload } = await load();
    const ask = (...later) => repeatedOverload({ commands: [TESTS], entries: [note(), ...later], sha: 'aaa', tree: 'ttt' });
    expect(ask(run({ ok: true, failed: [] }))).toBe(null);
    // A red run beside it may have stopped before the command ran, and a tampered one proves nothing.
    expect(ask(run({ failed: ['npm run lint'], gates: [TESTS, 'npm run lint'] }))).toBe(TESTS);
    expect(ask(run({ ok: true, failed: [], tampered: true }))).toBe(TESTS);
    expect(ask(run({ ok: true, gates: ['npm run lint'], failed: [] }))).toBe(TESTS);
    expect(ask(run())).toBe(TESTS);
    expect(ask(run({ ok: true, failed: [], sha: 'ccc' }))).toBe(TESTS);
  });
});

describe('criterion 4: a failed assertion is never overload', () => {
  it('assertions alone, or beside two time limits, never stop the run', () => {
    const { r, v } = reporter();
    for (const f of ['a', 'b', 'c', 'd']) r.onTestCaseResult(testCase(`${f}.test.ts`, [ASSERT]));
    r.onTestCaseResult(testCase('e.test.ts', [LIMIT]));
    r.onTestCaseResult(testCase('f.test.ts', [LIMIT]));
    expect(v.cancels).toBe(0);
    expect(r.progress().overloaded).toBeUndefined();
  });

  it('a test with a time limit and an assertion, or an assertion that quotes a time limit, is a real failure', () => {
    expect(timeLimitOnly([LIMIT])).toBe(true);
    expect(timeLimitOnly([LIMIT, ASSERT])).toBe(false);
    expect(timeLimitOnly([{ name: 'AssertionError', message: "expected 'Test timed out in 60000ms.' to be ''" }])).toBe(false);
    expect(timeLimitOnly([{ message: 'spawnSync git ETIMEDOUT' }])).toBe(false);
    expect(timeLimitOnly([])).toBe(false);
    expect(timeLimitOnly(undefined)).toBe(false);
  });

  // Review round 2, M1: a red run must end by itself, so it keeps vitest's summary and names its files.
  it('once a real failure is seen the run is never stopped, however many time limits follow', () => {
    const { r, v } = reporter();
    r.onTestCaseResult(testCase('x.test.ts', [ASSERT]));
    for (const f of ['a', 'b', 'c', 'd', 'e']) r.onTestCaseResult(testCase(`${f}.test.ts`, [LIMIT]));
    expect(v.cancels).toBe(0);
    expect(r.progress().overloaded).toBeUndefined();
    const { r: hook, v: hookVitest } = reporter();
    hook.onTestModuleEnd({ moduleId: path.join(DIR, 'x.test.ts'), errors: () => [{ message: 'Cannot find module x' }] });
    for (const f of ['a', 'b', 'c']) hook.onTestCaseResult(testCase(`${f}.test.ts`, [LIMIT]));
    expect(hookVitest.cancels).toBe(0);
  });

  it('a real failure in a test that was still running at the stop is named, never hidden', () => {
    const w = overloadWatch();
    for (const f of ['a', 'b', 'c']) w.failed(`${f}.test.ts`, [LIMIT]);
    w.failed('x.test.ts', [ASSERT]);
    expect(w.state()).toMatchObject({ tests: 3, other: 1 });
    expect(overloadLine(w.state(), { sec: 9 })).toContain('1 other failure did not only hit the time limit: see its FAIL line above');
  });

  // Review L1: a known real failure must not look like "no verdict" to a reader of the prefix (the gate).
  it('a stopped run with a real failure too ends RED, never OVERLOADED, and the gate reads no file list from it', () => {
    const over = { tests: 3, files: ['a.test.ts', 'b.test.ts'], other: 1 };
    const line = overloadLine(over, { sec: 9 });
    expect(line).toMatch(/^test-phases: RED, stopped early on an overloaded machine: 3 failed tests or hooks in 2 files only hit the time limit/);
    expect(line).not.toMatch(/OVERLOADED|no verdict/);
    const { phaseFailFiles } = require('../../plugin/scripts/orchestrator/lib/outputTrim.js');
    expect(phaseFailFiles(` FAIL  a.test.ts > one\n${line}`)).toBe(null);
    // counted by the phase child alone: a file that failed on its import, or an unhandled error, never reached the watch
    const last = (counts) => phaseEndLines('main', { exit: 1, sec: 9, counts: { overloaded: { ...over, other: 0 }, ...counts } }).at(-1);
    expect(last({})).toMatch(/^test-phases: OVERLOADED: /);
    expect(last({ otherFailed: 1 })).toMatch(/^test-phases: RED, stopped early .* 1 other failure did not/);
    expect(last({ unhandled: 2, rpc: 0 })).toMatch(/^test-phases: RED, stopped early .* 2 other failures did not/);
    expect(last({ unhandled: 2, rpc: 2 })).toMatch(/^test-phases: OVERLOADED: /);
  });

  it('phaseCounts counts every failure that is not only a time limit: tests, suites and files', () => {
    const fail = (type, errors, tasks) => ({ type, result: { state: 'fail', errors }, tasks });
    const files = [
      fail('suite', [], [fail('test', [LIMIT]), fail('test', [LIMIT, ASSERT]), fail('suite', [HOOK_LIMIT], [])]),
      fail('suite', [{ message: 'Cannot find module x' }], []),
      fail('suite', [HOOK_LIMIT], [{ type: 'test', result: undefined }]),
    ];
    expect(phaseCounts({ getFiles: () => files, getUnhandledErrors: () => [] }).otherFailed).toBe(2);
  });

  // Failure path: time-limit failures in only one file -> no early stop.
  it('any number of time limits in one file is one slow file, not an overloaded machine', () => {
    const { r, v } = reporter();
    for (let i = 0; i < 9; i++) r.onTestCaseResult(testCase('a.test.ts', [LIMIT], `t${i}`));
    expect(v.cancels).toBe(0);
    r.onTestCaseResult(testCase('b.test.ts', [LIMIT]));
    expect(v.cancels).toBe(1);
  });

  it('only a full run watches for it: a plain or picked run never stops itself', () => {
    const { r, v } = reporter({ watchOverload: false });
    for (const f of ['a', 'b', 'c', 'd']) r.onTestCaseResult(testCase(`${f}.test.ts`, [LIMIT]));
    expect(v.cancels).toBe(0);
  });
});
