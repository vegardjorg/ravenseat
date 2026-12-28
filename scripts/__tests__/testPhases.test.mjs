// CONSIST-PHASE-1: `npm test` in two phases (scripts/test-phases.mjs). The consistency phase runs THE one list of
// CONSIST-QUICK first and stops the run before the main suite when it is red; the main suite never bails and starts the
// longest files first; the output and the test run log say which phase was red.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ORCH, readScripts, storeRegisterOnce } from '../lib/storeRegisterScan.mjs';
import { CHANGED_FLAG, checkStoreRegister, REGISTER_CASES_FLAG, REGISTER_TESTS, STORE_REGISTER_FLAG } from '../precheck-guards.mjs';
import { groupOf, main as shardTimesMain, measure, repoPath, splitShards } from '../shard-times.mjs';
import { CONSISTENCY_TESTS, readSlow, SLOW_LIST, slowSkips } from '../test-changed.mjs';
import guardFileLines, { CONSISTENCY_LABEL, consistencyFiles, endTree, guardExtraSteps, guardTestsStep, longestFirst, measuredTime, phaseCounts, phaseOutput, redCauseText, redteamScriptFiles, runPhases, runStep, runSteps, SILENCE_MS, slowTimes, STALLED_EXIT, verdictLine } from '../test-phases.mjs';
import { LIB_TESTS, RULE_TESTS, SIGN_DIRS } from '../test-pools.mjs';
import { fileLine, fileText } from '../test-run-reporter.mjs';
import { e2eCandidates, parseShardTimes, SHARD_TIMES, sequencerClass, shardEstimate, shardTime } from '../test-sequencer.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'test-phases.mjs'), 'utf8');

/** A fake phase runner: the exits per phase, and the phases it was asked for, in order. */
function fakeRunner(exits) {
  const ran = [];
  return {
    ran,
    async runPhase(name) {
      ran.push(name);
      return { exit: exits[name], sec: 1.5, counts: { modules: 2, tests: 10, failed: exits[name] ? 1 : 0 } };
    },
  };
}

describe('runPhases: fail fast between the phases', () => {
  it('a red consistency phase stops the run: the main suite is never started (red first)', async () => {
    const r = fakeRunner({ consistency: 1, main: 0 });
    const rows = [];
    const lines = [];
    const code = await runPhases({ runPhase: r.runPhase, log: (row) => rows.push(row), say: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(r.ran).toEqual(['consistency']);
    expect(lines.join('\n')).not.toMatch(/phase 2 of 2/);
    // the run log: one row, the consistency phase, never a full-suite row
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ via: 'test-phases', phase: 'consistency', mode: 'some', exit: 1, failed: 1 });
  });

  it('a green consistency phase starts the main suite, and its exit is the run exit', async () => {
    const r = fakeRunner({ consistency: 0, main: 1 });
    const rows = [];
    const lines = [];
    const code = await runPhases({ runPhase: r.runPhase, log: (row) => rows.push(row), say: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(r.ran).toEqual(['consistency', 'main']);
    expect(rows.map((x) => [x.phase, x.mode, x.exit])).toEqual([
      ['consistency', 'some', 0],
      ['main', 'full', 1],
    ]);
    expect(lines.at(-1)).toMatch(/phase 2 of 2, the main suite \(never bails/);
  });

  it('--consistency-only: phase 1 alone, never the main suite', async () => {
    const r = fakeRunner({ consistency: 0, main: 1 });
    expect(await runPhases({ runPhase: r.runPhase, say: () => {}, consistencyOnly: true })).toBe(0);
    expect(r.ran).toEqual(['consistency']);
  });

  it('both green: exit 0', async () => {
    const r = fakeRunner({ consistency: 0, main: 0 });
    expect(await runPhases({ runPhase: r.runPhase, say: () => {} })).toBe(0);
  });
});

describe('the consistency phase uses the one list of CONSIST-QUICK', () => {
  it('the files are the keys of CONSISTENCY_TESTS that exist, no second list', () => {
    expect(consistencyFiles(ROOT)).toEqual(Object.keys(CONSISTENCY_TESTS).filter((f) => fs.existsSync(path.join(ROOT, f))));
    expect(consistencyFiles(ROOT, { 'no/such.test.mjs': 'x', 'scripts/__tests__/testPhases.test.mjs': 'y' })).toEqual(['scripts/__tests__/testPhases.test.mjs']);
    // One import line from test-changed.mjs (cicd-RV3), with CONSISTENCY_TESTS among its names.
    expect(SRC).toMatch(/import \{[^}]*\bCONSISTENCY_TESTS\b[^}]*\} from '\.\/test-changed\.mjs'/);
    expect(SRC).not.toMatch(/const CONSISTENCY_TESTS\b/);
  });

  it('vitest.config.mjs imports the sequencer from a module without an entry block, never from this script (PHASE-RECURSE-1)', () => {
    const config = fs.readFileSync(path.join(ROOT, 'vitest.config.mjs'), 'utf8');
    expect(config).toMatch(/from '\.\/scripts\/test-sequencer\.mjs'/);
    expect(config).not.toMatch(/from '\.\/scripts\/test-phases\.mjs'/);
    const seq = fs.readFileSync(path.join(ROOT, 'scripts', 'test-sequencer.mjs'), 'utf8');
    expect(seq).not.toMatch(/process\.argv\[1\]/);
    expect(SRC).toMatch(/!globalThis\.__ravenseatTestPhasesMain/);
  });

  it('the consistency phase is labelled, the main suite excludes it, never bails and sorts longest first', () => {
    expect(CONSISTENCY_LABEL).toBe('consistency-phase');
    expect(SRC).toMatch(/name: CONSISTENCY_LABEL/);
    expect(SRC).toMatch(/bail: 0, cliExclude: \[\.\.\.consistency, \.\.\.redteam\], sequence: \{ sequencer: LongestFirst \}/);
  });

  it('npm test runs this script', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts.test).toBe('node scripts/test-phases.mjs');
  });
});

describe('npm run test:guards also runs the register tests and the repo guards (TEST-P0-1)', () => {
  const steps = guardExtraSteps({ root: ROOT });

  it('one step: precheck-guards on the changed files, with the store register and the cases of the four register tests, and no vitest start', () => {
    expect(steps).toEqual([
      { name: 'the repo guards (scripts/precheck-guards.mjs)', args: [path.join(ROOT, 'scripts', 'precheck-guards.mjs'), STORE_REGISTER_FLAG, REGISTER_CASES_FLAG, CHANGED_FLAG] },
    ]);
    // TESTRAM-2: a SKILL.md over budget broke main after a green precheck (82bf52722), so skillSize runs here too.
    expect(REGISTER_TESTS.map((f) => path.basename(f))).toEqual(['sinkRegister.test.ts', 'settingsRegistry.test.ts', 'ownInstructionBudget.test.ts', 'skillSize.test.ts']);
    const main = fs.readFileSync(path.join(ROOT, 'scripts', 'precheck-guards.mjs'), 'utf8');
    expect(main).toMatch(/if \(args\.includes\(REGISTER_CASES_FLAG\)\) await checkRegisterCases\(REGISTER_TESTS, REPO,/);
  });

  it('the full run and CI still run the four files in vitest: three in the consistency phase, skillSize once in the main suite', () => {
    for (const f of REGISTER_TESTS) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    const main = REGISTER_TESTS.filter((f) => !consistencyFiles(ROOT).includes(f));
    expect(main.map((f) => path.basename(f))).toEqual(['skillSize.test.ts']);
    // Nothing leaves it out of the main suite, and CI runs npm test, whole and in shards.
    for (const f of ['vitest.config.mjs', 'scripts/test-pools.mjs', 'scripts/test-sequencer.mjs']) expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).not.toContain('skillSize');
    expect(redteamScriptFiles().some((f) => f.includes('skillSize'))).toBe(false);
    expect(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')).toMatch(/- run: npm test\s/);
  });

  it('a red guard step makes test:guards red, is never run again, and each step says its start and its time', async () => {
    const lines = [];
    let t = 0;
    let starts = 0;
    const say = (l) => lines.push(l);
    expect(await runSteps(steps, { run: async () => (starts++, { code: 1, stalled: null }), now: () => (t += 2500), say })).toBe(1);
    expect(starts).toBe(1);
    expect(lines).toEqual(['test:guards: the repo guards (scripts/precheck-guards.mjs) started', 'test:guards: the repo guards (scripts/precheck-guards.mjs) RED in 2.5 s']);
    lines.length = 0;
    expect(await runSteps(steps, { run: async () => ({ code: 0, stalled: null }), now: () => (t += 1000), say })).toBe(0);
    expect(lines.at(-1)).toBe('test:guards: the repo guards (scripts/precheck-guards.mjs) green in 1.0 s');
  });

  it('--guards runs it after the node --test guard tests; the full run keeps runGuards alone (no double run)', () => {
    expect(SRC).toMatch(/argv\[0\] === '--guards'\) \{\s*const g = await runGuards\(\);\s*if \(g !== 0\) return g;\s*return runSteps\(guardExtraSteps\(/);
    // Both go through the silence limit (GUARDS-STALL-1): every step is started by runStep.
    expect(SRC).toMatch(/return runSteps\(guardExtraSteps\(\), \{ run: runStep \}\)/);
    expect(SRC).toMatch(/return runSteps\(\[guardTestsStep\(files, \{ width: joinTestRun\(\) \}\)\], \{ run: runStep \}\)/);
    expect(SRC).toMatch(/return runPhases\(\{ runPhase: spawnPhase, runGuards, log: logRow \}\)/);
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['test:guards']).toBe('node scripts/test-phases.mjs --guards');
  });

  it('at most 4 guard files at once, fewer on a small machine, and the slowest file starts first', () => {
    const files = fs.readdirSync(path.join(ROOT, 'tests', 'guards')).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join('tests', 'guards', f));
    const width = (cores) => guardTestsStep(files, { cores }).args.filter((a) => a.startsWith('--test-concurrency='));
    expect([64, 8, 5, 4, 2, 1].map(width)).toEqual([4, 4, 4, 3, 1, 1].map((n) => [`--test-concurrency=${n}`]));
    // TEST-WIDTH-1: a lower width of this run wins, a higher one never gives more; the whole script joins before it starts anything.
    const shared = (w, cores = 8) => guardTestsStep(files, { cores, width: w }).args.find((a) => a.startsWith('--test-concurrency='));
    expect([4, 3, 2, 1].map((w) => shared(w))).toEqual([4, 3, 2, 1].map((n) => `--test-concurrency=${n}`));
    expect(shared(4, 3)).toBe('--test-concurrency=2');
    expect(SRC).toMatch(/async function main\(argv\) \{\s*(?:\/\/.*\s*)*joinTestRun\(\);/);
    // node --test sorts the files it is given by name, so that order is the one that counts.
    const given = (list) => guardTestsStep(list).args.filter((a) => a.endsWith('.test.mjs'));
    const run = given(files).sort();
    expect(run[0]).toBe(path.join(ROOT, 'tests', 'guards', 'gate-40.test.mjs'));
    expect(run.map((f) => path.relative(ROOT, path.resolve(ROOT, f))).sort()).toEqual([...files].sort());
    // Node reads the arguments as glob patterns: a checkout path with a glob character would match nothing, so GATE-40 stays
    // relative there and still runs.
    for (const name of ['a[1]', 'a{b,c}', 'a (2)', 'a*', 'a?', '!a', 'a+b', '@a']) expect(guardTestsStep(files, { root: path.join(ROOT, name) }).args.filter((a) => a.endsWith('.test.mjs')).sort(), name).toEqual([...files].sort());
    // A backslash is an escape in a pattern where a folder name can hold one; on Windows it is the separator.
    const slash = (platform) => guardTestsStep(files, { root: `${ROOT}\\a`, platform }).args.filter((a) => a.endsWith('.test.mjs'));
    expect(slash('linux').sort()).toEqual([...files].sort());
    expect(slash('win32')[0]).toBe(path.resolve(`${ROOT}\\a`, 'tests', 'guards', 'gate-40.test.mjs'));
    // Without GATE-40 the rest still runs.
    const rest = files.filter((f) => !f.endsWith('gate-40.test.mjs'));
    expect(given(rest)).toEqual(rest);
  });
});

// GUARDS-STALL-1: a step of test:guards that writes nothing for its silence limit is stopped and run once more.
describe('test:guards: a step that stands still (GUARDS-STALL-1)', () => {
  const still = (over = {}) => ({ code: null, redIn: null, stalled: { sec: 120, where: 'still running: tests/a.test.mjs', ended: true, ...over } });
  const green = { code: 0, redIn: null, stalled: null };
  /** runSteps over one step with the given results, one per start. */
  async function go(...results) {
    const lines = [];
    let starts = 0;
    const code = await runSteps([{ name: 'the fake step', args: [] }], { run: async () => results[starts++], now: () => 0, say: (l) => lines.push(l) });
    return { code, starts, lines, text: lines.join('\n') };
  }

  it('once: it runs once more, a green second run is green, and the output says which step, where and for how long (red first)', async () => {
    const r = await go(still(), green);
    expect(r).toMatchObject({ code: 0, starts: 2 });
    expect(r.lines).toEqual([
      'test:guards: the fake step started',
      'test:guards: the fake step stood still, no output for 120 s (still running: tests/a.test.mjs): stopped, and it runs once more (it may have been working without output)',
      'test:guards: the fake step green in 0.0 s, on its second run: the first stood still for 120 s',
    ]);
  });

  it('twice: no verdict (exit 3, STALLED), never green, never red, and no third run', async () => {
    const r = await go(still(), still());
    expect(r).toMatchObject({ code: STALLED_EXIT, starts: 2 });
    expect(STALLED_EXIT).toBe(3);
    expect(r.lines.at(-1)).toMatch(/^test:guards: STALLED: the fake step stood still twice, no output for 120 s \(still running: tests\/a\.test\.mjs\)\. No verdict: /);
    expect(r.text).not.toMatch(/\bRED\b|\bgreen in\b/);
  });

  it('a red step never runs again, whatever its exit code (a step that exits 3 is red too, not stalled)', async () => {
    for (const code of [1, 3]) expect(await go({ code, redIn: null, stalled: null }, green)).toMatchObject({ code: 1, starts: 1 });
  });

  it('a second run that is red is red', async () => {
    const r = await go(still(), { code: 1, redIn: null, stalled: null });
    expect(r).toMatchObject({ code: 1, starts: 2 });
    expect(r.lines.at(-1)).toMatch(/RED in 0\.0 s/);
  });

  it('its processes cannot be ended: stalled at once, never a second copy at the same time', async () => {
    const r = await go(still({ ended: false }), green);
    expect(r).toMatchObject({ code: STALLED_EXIT, starts: 1 });
    expect(r.lines.at(-1)).toMatch(/STALLED: the fake step stood still, .*its processes could not be ended, so it was not run again/);
  });

  it('it stood still after a red test: red, never run again (a green second run would hide it)', async () => {
    const r = await go({ ...still(), redIn: 'tests/a.test.mjs' }, green);
    expect(r).toMatchObject({ code: 1, starts: 1 });
    expect(r.lines.at(-1)).toMatch(/RED in 0\.0 s: a red test in tests\/a\.test\.mjs, then no output for 120 s/);
  });

  it('the second run stands still after a red test: red, and the line tells of both runs', async () => {
    const r = await go(still(), { ...still(), redIn: 'tests/b.test.mjs' });
    expect(r).toMatchObject({ code: 1, starts: 2 });
    expect(r.lines.at(-1)).toMatch(/RED in 0\.0 s, on its second run: the first stood still for 120 s: a red test in tests\/b\.test\.mjs, then no output for 120 s/);
  });

  it('the first run was ended, the second one cannot be: stalled twice, and it never says that it was not run again', async () => {
    const r = await go(still(), still({ ended: false }));
    expect(r).toMatchObject({ code: STALLED_EXIT, starts: 2 });
    expect(r.lines.at(-1)).toMatch(/STALLED: the fake step stood still twice, .*; its processes could not be ended\. No verdict/);
  });

  /** A fake child process and a fake clock for runStep. `onKill(child, take)`: what the kill does; `take(ms)`: its time. */
  function fakeStep({ onKill = (c) => c.emit('close', null) } = {}) {
    const child = Object.assign(new EventEmitter(), { pid: 4711, stdout: new EventEmitter(), stderr: new EventEmitter() });
    for (const s of [child.stdout, child.stderr]) Object.assign(s, { setEncoding() {}, destroy() {} });
    let clock = 0;
    const due = new Set();
    const timers = { set: (fn, ms) => { const t = { fn, at: clock + ms }; due.add(t); return t; }, clear: (t) => due.delete(t) };
    const wait = (ms) => {
      clock += ms;
      for (const t of [...due]) if (t.at <= clock && due.delete(t)) t.fn();
    };
    const killed = [];
    const written = [];
    const started = [];
    const result = runStep({ name: 'x', args: ['a.mjs'], env: { EXTRA: '1' } }, {
      start: (...a) => (started.push(a), child),
      kill: (pid) => (killed.push(pid), onKill(child, (ms) => (clock += ms))),
      timers, now: () => clock, write: (s, d) => written.push(d),
    });
    /** The whole limit without output, and the one turn after it in which waiting output would be read. */
    const silence = () => (wait(SILENCE_MS), wait(0));
    return { child, wait, silence, killed, written, started, result };
  }

  it('runStep: four files at once and two hang: the stop names both, and not the two that are done', async () => {
    const f = fakeStep();
    for (const n of ['a', 'b', 'c', 'd']) f.child.stdout.emit('data', `${fileLine('started', `tests/guards/${n}.test.mjs`)}\n`);
    for (const n of ['a', 'c']) f.child.stdout.emit('data', `${fileLine('done', `tests/guards/${n}.test.mjs`)}\n`);
    f.silence();
    expect((await f.result).stalled.where).toBe('still running: tests/guards/b.test.mjs, tests/guards/d.test.mjs');
  });

  it('runStep: a red guard file among four gives a red step with its name', async () => {
    const f = fakeStep();
    for (const n of ['a', 'b', 'c', 'd']) f.child.stdout.emit('data', `${fileLine('started', `tests/guards/${n}.test.mjs`)}\n`);
    f.child.stdout.emit('data', `${fileLine('red', 'tests/guards/c.test.mjs')}\n`);
    f.child.emit('exit', 1);
    f.child.emit('close', 1);
    expect(await f.result).toEqual({ code: 1, redIn: 'tests/guards/c.test.mjs', stalled: null });
  });

  it('runStep: output re-arms the limit; at the limit of silence it ends the process tree it started and names the files still running', async () => {
    const f = fakeStep();
    f.wait(SILENCE_MS - 1);
    f.child.stdout.emit('data', `${fileLine('started', 'tests/a.test.mjs')}\n${fileLine('started', 'tests/b.test.mjs')}\n`);
    f.wait(SILENCE_MS - 1);
    f.child.stderr.emit('data', `${fileLine('done', 'tests/a.test.mjs')}\r\nsome text without an end`);
    f.wait(SILENCE_MS - 1);
    expect(f.killed).toEqual([]);
    f.wait(1);
    f.wait(0);
    expect(f.killed).toEqual([4711]);
    expect(await f.result).toEqual({ code: null, redIn: null, stalled: { sec: SILENCE_MS / 1000, where: 'still running: tests/b.test.mjs', ended: true } });
    expect(f.written.join('')).toContain('some text without an end');
    expect(SILENCE_MS).toBeLessThanOrEqual(120_000);
    const [, args, options] = f.started[0];
    // under lib/treeRun.js's guard, in its own group, so the kill reaches the whole tree and nothing outlives this script
    expect(args.slice(-1)).toEqual(['a.mjs']);
    expect(args).toContain('guard');
    expect(options).toMatchObject({ detached: true, windowsHide: true, env: { EXTRA: '1' } });
  });

  it('runStep: no file named: the last line it wrote; a red test is remembered; the pipes that stay open mean the tree was not ended', async () => {
    const f = fakeStep({ onKill: () => {} });
    f.child.stdout.emit('data', `${fileLine('started', 'a')}\n${fileLine('red', 'a')}\n${fileLine('done', 'a')}\nlast words\n`);
    f.silence();
    f.wait(60_000);
    expect(await f.result).toMatchObject({ redIn: 'a', stalled: { where: 'last line: last words', ended: false } });
  });

  it('runStep: a kill slower than the grace time is still a kill that worked: the grace time starts after it', async () => {
    const f = fakeStep({ onKill: (c, take) => void take(12_000) });
    f.silence();
    f.wait(0); // the timers that are due come before the pipes' close is read
    f.child.emit('close', null);
    expect((await f.result).stalled).toMatchObject({ ended: true });
  });

  it('a kill that did not work means not ended, also when the pipes close (a process of it may live on without them)', async () => {
    const f = fakeStep({ onKill: (c) => (c.emit('close', null), false) });
    f.silence();
    expect((await f.result).stalled).toMatchObject({ ended: false });
    const taskkill = (status) => endTree(4711, { platform: 'win32', run: () => ({ status }) });
    // 128: the process was not found, so it had already ended (STALL-NOT-RED-1).
    expect([taskkill(0), taskkill(128), taskkill(1), taskkill(null)]).toEqual([true, true, false, false]);
  });

  // STALL-NOT-RED-1: node --test names every file the stop itself killed as failed.
  it('runStep: a file that fails only because the stop killed it is not red: stalled, no verdict (red first)', async () => {
    const f = fakeStep({
      onKill: (c) => {
        c.stdout.emit('data', `${fileLine('red', 'tests/b.test.mjs')}\n${fileLine('done', 'tests/b.test.mjs')}\n`);
        c.emit('close', 1);
      },
    });
    f.child.stdout.emit('data', `${fileLine('started', 'tests/b.test.mjs')}\n`);
    f.silence();
    const r = await f.result;
    expect(r).toMatchObject({ code: null, redIn: null, stalled: { ended: true } });
    expect(await go(r, r)).toMatchObject({ code: STALLED_EXIT, starts: 2 });
  });

  it('runStep: a red test before the stall stays red with its own file, not one the stop killed', async () => {
    const f = fakeStep({
      onKill: (c) => {
        c.stdout.emit('data', `${fileLine('red', 'tests/b.test.mjs')}\n`);
        c.emit('close', 1);
      },
    });
    f.child.stdout.emit('data', `${fileLine('started', 'tests/b.test.mjs')}\n${fileLine('red', 'tests/a.test.mjs')}\n`);
    f.silence();
    const r = await f.result;
    expect(r.redIn).toBe('tests/a.test.mjs');
    const said = await go(r, green);
    expect(said).toMatchObject({ code: 1, starts: 1 });
    expect(said.lines.at(-1)).toMatch(/RED in .*: a red test in tests\/a\.test\.mjs, then no output/);
  });

  /** The lines guardFileLines gives for these events, as one text. */
  async function linesOf(events) {
    let text = '';
    for await (const l of guardFileLines(events)) text += l;
    return text;
  }
  /** A red event of tests/guards/<f>.test.mjs: of the file itself, or of the test `name` in it. */
  const redEvent = (type, f, failureType, name = `tests/guards/${f}.test.mjs`) => ({ type, data: { name, nesting: 0, file: path.join(ROOT, 'tests', 'guards', `${f}.test.mjs`), details: { passed: false, error: { failureType } } } });
  /** runStep with these events' lines coming after the stop. */
  async function afterStop(events) {
    const text = await linesOf(events);
    const f = fakeStep({ onKill: (c) => (c.stdout.emit('data', text), c.emit('close', 1)) });
    f.silence();
    return f.result;
  }

  it('runStep: a named test that node --test held back and gives only after the stop is red with its file (red first)', async () => {
    // The order measured on Node 24: the files the kill ended first, then the results held back behind the hanging one.
    const r = await afterStop([redEvent('test:complete', 'b', 'subtestsFailed'), redEvent('test:complete', 'a', 'testCodeFailure'), redEvent('test:fail', 'a', 'testCodeFailure'), redEvent('test:complete', 'b', 'testCodeFailure', 'a real one')]);
    expect(r).toMatchObject({ redIn: 'tests/guards/b.test.mjs', stalled: { ended: true } });
    expect(await go(r, green)).toMatchObject({ code: 1, starts: 1 });
  });

  it('runStep: after the stop, a file or a named test that only the kill cut off is not red', async () => {
    const cut = ['cancelledByParent', 'testAborted', 'subtestsFailed'].map((t) => redEvent('test:fail', 'b', t, `cut: ${t}`));
    expect(await afterStop([redEvent('test:complete', 'a', 'testCodeFailure'), ...cut])).toMatchObject({ redIn: null, stalled: { ended: true } });
    // Before the stop the same events are red, as ever.
    for (const e of [redEvent('test:complete', 'a', 'testCodeFailure'), cut[0]]) {
      const f = fakeStep();
      f.child.stdout.emit('data', await linesOf([e]));
      f.silence();
      expect((await f.result).redIn).toMatch(/^tests\/guards\/[ab]\.test\.mjs$/);
    }
  });

  it('a phase that ends with exit 3 by itself is red (1): only the guard tests say STALLED_EXIT (red first)', async () => {
    const say = () => {};
    expect(await runPhases({ ...fakeRunner({ consistency: 3, main: 0 }), say })).toBe(1);
    expect(await runPhases({ ...fakeRunner({ consistency: 0, main: 3 }), say })).toBe(1);
    // The rerun after a main run that was red only on worker RPC timeouts.
    const exits = [0, 1, 3];
    const counts = { failed: 0, failedFiles: 0, unhandled: 1, rpc: 1 };
    expect(await runPhases({ runPhase: async () => ({ exit: exits.shift(), sec: 1, counts }), say })).toBe(1);
    expect(exits).toEqual([]);
  });

  it('runStep: output or an exit code that waited unread at the limit (this process stood still itself) counts: no kill', async () => {
    const f = fakeStep();
    f.wait(SILENCE_MS);
    f.child.stdout.emit('data', 'it was working\n');
    f.wait(0);
    expect(f.killed).toEqual([]);
    f.wait(SILENCE_MS);
    f.child.emit('exit', 1);
    f.child.emit('close', 1);
    f.wait(0);
    expect(await f.result).toEqual({ code: 1, redIn: null, stalled: null });
    expect(f.killed).toEqual([]);
  });

  it('runStep: a red test is seen also after text without a newline', async () => {
    const f = fakeStep();
    f.child.stdout.emit('data', 'dots without an end...');
    f.child.stdout.emit('data', fileText('red', 'tests/a.test.mjs'));
    f.silence();
    expect(await f.result).toMatchObject({ redIn: 'tests/a.test.mjs' });
  });

  it('runStep: a file that starts or is done after text without a newline is seen, so the stall names the right one', async () => {
    const f = fakeStep();
    for (const [what, file] of [['started', 'tests/a.test.mjs'], ['done', 'tests/a.test.mjs'], ['started', 'tests/b.test.mjs']]) {
      f.child.stdout.emit('data', 'no newline');
      f.child.stdout.emit('data', fileText(what, file));
    }
    f.silence();
    expect((await f.result).stalled.where).toBe('still running: tests/b.test.mjs');
  });

  it('runStep: a step that ends by itself gives its exit code, and one that cannot start is red', async () => {
    const f = fakeStep();
    f.child.emit('close', 7);
    expect(await f.result).toEqual({ code: 7, redIn: null, stalled: null });
    // Over, but something it left behind holds the pipes: its exit code counts, it did not stand still.
    const h = fakeStep();
    h.child.emit('exit', 0);
    h.wait(SILENCE_MS);
    expect(await h.result).toEqual({ code: 0, redIn: null, stalled: null });
    expect(h.killed).toEqual([]);
    const g = fakeStep();
    g.child.emit('error', new Error('ENOENT'));
    expect(await g.result).toMatchObject({ code: 1, stalled: null });
    expect(g.written.join('')).toMatch(/ENOENT/);
  });

  it('the full run says no verdict, not RED, when the guard tests stood still twice, and starts nothing after it', async () => {
    const r = fakeRunner({ consistency: 0, main: 0 });
    const lines = [];
    expect(await runPhases({ runPhase: r.runPhase, runGuards: async () => STALLED_EXIT, say: (l) => lines.push(l) })).toBe(STALLED_EXIT);
    expect(r.ran).toEqual([]);
    expect(lines.join('\n')).toMatch(/no verdict/);
    // gates.mjs guardsStall reads the last `test:guards: ` line, so nothing said after the STALLED line may start so.
    expect(lines.filter((l) => l.startsWith('test:guards: '))).toEqual([]);
    expect(lines.join('\n')).not.toMatch(/\bRED\b/);
  });

  it('the node --test reporter names each guard file when it starts and when it is done, and the one with a red test once', async () => {
    const file = path.join(ROOT, 'tests', 'guards', 'a.test.mjs');
    const at = (type, name, more = {}) => ({ type, data: { name, nesting: 0, file, ...more } });
    const events = [at('test:enqueue', 'tests/guards/a.test.mjs'), at('test:dequeue', 'tests/guards/a.test.mjs'), at('test:dequeue', 'a test in it'), at('test:fail', 'todo case', { todo: true }), at('test:fail', 'a test in it'), at('test:fail', 'tests/guards/a.test.mjs'), at('test:complete', 'a test in it'), at('test:complete', 'tests/guards/a.test.mjs')];
    const out = [];
    for await (const l of guardFileLines(events)) out.push(l);
    const [started, red, done] = ['started', 'red', 'done'].map((what) => fileText(what, 'tests/guards/a.test.mjs'));
    // The red test is one of its own, not the file's end, so its own line follows (STALL-NOT-RED-1).
    expect(out).toEqual([started, red, '\ntest:guards: red by a test of its own: tests/guards/a.test.mjs\n', done]);
    const args = guardTestsStep(['tests/guards/a.test.mjs']).args;
    expect(args[0]).toBe('--test');
    expect(args.some((a) => a.startsWith('--test-reporter=file:') && a.endsWith('test-phases.mjs'))).toBe(true);
  });

  it('a red file behind one that hangs: node --test holds its test:fail back, so its end with passed false is the red line', async () => {
    const at = (type, f, more = {}) => ({ type, data: { name: `tests/guards/${f}.test.mjs`, nesting: 0, file: path.join(ROOT, 'tests', 'guards', `${f}.test.mjs`), ...more } });
    const end = (f, passed, more = {}) => at('test:complete', f, { details: { passed }, ...more });
    const out = [];
    // The order of a real run (a hangs, b is red): testLoad.test.mjs runs one.
    for await (const l of guardFileLines([at('test:dequeue', 'a'), at('test:dequeue', 'b'), end('b', false)])) out.push(l);
    expect(out).toEqual([fileText('started', 'tests/guards/a.test.mjs'), fileText('started', 'tests/guards/b.test.mjs'), fileText('red', 'tests/guards/b.test.mjs'), fileText('done', 'tests/guards/b.test.mjs')]);
    out.length = 0;
    for await (const l of guardFileLines([end('a', true), end('b', false, { name: 'a todo', todo: true }), end('b', false, { name: 'a skip', skip: true })])) out.push(l);
    expect(out).toEqual([fileText('done', 'tests/guards/a.test.mjs')]);
  });
});

describe('vitest.config.mjs reads the test files in parallel, before the lists that need them (GUARDS-STALL-1)', () => {
  it('the parallel read of every test file stands before the unit list', () => {
    const config = fs.readFileSync(path.join(ROOT, 'vitest.config.mjs'), 'utf8');
    const read = config.indexOf('await Promise.all(Array.from({ length: READERS }');
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(config.indexOf('const UNIT_FILES ='));
  });

  it('the parallel read names the files as testFilesIn looks them up (folder/file), so none falls back to a read of its own', () => {
    const read = new Set(e2eCandidates(ROOT));
    for (const dir of [...SIGN_DIRS, RULE_TESTS, LIB_TESTS])
      for (const f of fs.readdirSync(path.join(ROOT, dir)).filter((x) => /\.test\.(ts|mjs)$/.test(x))) expect(read.has(`${dir}/${f}`), `${dir}/${f}`).toBe(true);
  });
});

describe('the store register check in the precheck (PRECHECK-REGISTER-1)', () => {
  const LIB_FILE = 'plugin/scripts/orchestrator/lib/tidy.js';
  const planted = { file: path.join(ORCH, 'lib', 'planted.js'), text: "fs.writeFileSync(path.join(dataFolder(), 'planted-state.json'), '{}');" };
  const DRIFT = 'planted-state.json (lib/planted.js): written in the data folder but not in the register; add a family with a trust mark';

  it('finds a data folder file missing from the register, without vitest or a child process', async () => {
    const scan = async () => storeRegisterOnce({ texts: [...readScripts(), planted] });
    const out = await checkStoreRegister([LIB_FILE], { scan });
    expect(out[0]).toBe(`store register: ${DRIFT}`);
    expect(out).toHaveLength(2);
    expect(out[1]).toContain('lib/store/families.js');
    for (const f of ['precheck-guards.mjs', 'lib/storeRegisterScan.mjs'])
      expect(fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8'), f).not.toMatch(/from 'vitest'|child_process/);
  });

  it('runs on an orchestrator file, the scan or its test, and with the test:guards flag; not on another file', async () => {
    let ran = 0;
    const scan = async () => (ran++, { problems: [], reused: false });
    for (const f of [LIB_FILE, 'scripts/lib/storeRegisterScan.mjs', 'tests/orchestrator/lib/__tests__/storeRegister.test.ts']) expect(await checkStoreRegister([f], { scan }), f).toEqual([]);
    expect(ran).toBe(3);
    await checkStoreRegister(['scripts/test-phases.mjs'], { scan });
    expect(ran).toBe(3);
    await checkStoreRegister([], { scan, always: true });
    expect(ran).toBe(4);
  });

  it('fails closed: a scan that cannot load or read is a problem line', async () => {
    const scan = async () => {
      throw new Error('EACCES: no read');
    };
    expect(await checkStoreRegister([LIB_FILE], { scan })).toEqual(['store register: cannot scan: EACCES: no read']);
  });

  it('once per precheck, also when a guard file changed: the test:guards start finds the green mark in the temp folder of the run', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'store-once-'));
    try {
      const run = path.join(base, 'ravenseat-gate-run-1-abc');
      const next = path.join(base, 'ravenseat-gate-run-2-def');
      for (const d of [run, next]) fs.mkdirSync(d);
      const texts = [{ file: 'a.js', text: 'one' }];
      let ran = 0;
      let problems = [];
      const once = (tmp, t = texts) => storeRegisterOnce({ texts: t, tmp, check: () => (ran++, problems) });
      expect(once(run)).toEqual({ problems: [], reused: false }); // the repo-guards entry
      expect(once(run)).toEqual({ problems: [], reused: true }); // npm run test:guards, same precheck
      expect(ran).toBe(1);
      once(run, [{ file: 'a.js', text: 'two' }]); // a changed byte: checked again
      expect(ran).toBe(2);
      once(next); // another gate run: its own check
      expect(ran).toBe(3);
      once(base); // outside a gate run: never a mark
      once(base);
      expect(ran).toBe(5);
      // A red check leaves no mark.
      problems = ['x'];
      const red = [{ file: 'a.js', text: 'red' }];
      expect([once(run, red), once(run, red)]).toEqual([{ problems, reused: false }, { problems, reused: false }]);
      expect(ran).toBe(7);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('a test run leaves no detached gate worker behind (TESTRAM-2)', () => {
  it('inside a vitest run QUEUE_GATE_DETACH is off unless the caller set it', () => {
    // vitest.config.mjs sets the default before any test file loads, so a test that runs receive or merge and fails or
    // times out never leaves a live detached `gates.mjs --quick --evidence --track` tree. The config drops every QUEUE_*
    // value the run was started with (TSTL-3), so it is always off here; a test that wants the detached run sets 'on' in
    // its own child's env (hermeticTestEnv.test.mjs pins the planted value and cleanEnv).
    expect(process.env.QUEUE_GATE_DETACH).toBe('off');
    const GQ = createRequire(import.meta.url)('../../plugin/scripts/orchestrator/lib/gateQueue.js');
    const args = ['--quick', '--evidence', '--track', 'A'];
    expect(GQ.detachWanted({ args, env: process.env })).toBe(false);
    expect(GQ.detachWanted({ args, env: { ...process.env, [GQ.DETACH_ENV]: 'on' } })).toBe(true);
  });
});

describe('longestFirst: the main suite order from the measured times', () => {
  it('measured files longest first, then unmeasured by size, ties by path', () => {
    const times = { a: 1000, b: 5000, c: null, d: 5000, e: undefined };
    const sizes = { a: 1, b: 1, c: 10, d: 1, e: 99 };
    expect(longestFirst(['a', 'b', 'c', 'd', 'e'], (f) => times[f], (f) => sizes[f])).toEqual(['b', 'd', 'a', 'e', 'c']);
  });

  it('measuredTime: the results cache first, then the slow list median in ms, else null', () => {
    const slow = slowTimes(JSON.stringify({ files: [{ file: 'x.test.ts', medianSec: 200 }, { file: 'bad' }] }));
    expect([...slow]).toEqual([['x.test.ts', 200]]);
    expect(measuredTime('x.test.ts', { cached: { duration: 1234 }, slow })).toBe(1234);
    expect(measuredTime('x.test.ts', { cached: null, slow })).toBe(200000);
    expect(measuredTime('y.test.ts', { slow })).toBeNull();
    expect(slowTimes('not json').size).toBe(0);
  });
});

// TEST-FAST-1: the CI shards are packed by the measured seconds in scripts/shard-times.json.
describe('the shard split reads its own time table', () => {
  const NAMES = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `tests/${n}.test.ts`);

  /** A small repo with the test files (sizes in KB) and the table's text (null: no table). */
  function repo(table, sizes = [60, 50, 40, 30, 20, 10]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-times-'));
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.mkdirSync(path.join(root, 'tests'));
    NAMES.forEach((f, i) => fs.writeFileSync(path.join(root, f), 'x'.repeat(sizes[i] * 1000)));
    fs.writeFileSync(path.join(root, SLOW_LIST), '{"files":[]}');
    if (table !== null) fs.writeFileSync(path.join(root, SHARD_TIMES), table);
    return root;
  }

  /** What each of `count` shards runs, through the sequencer vitest itself calls. */
  async function shards(root, count) {
    const Seq = sequencerClass(class { constructor(ctx) { this.ctx = ctx; } }, { root });
    const specs = NAMES.map((f) => ({ moduleId: path.join(root, f) }));
    const out = [];
    for (let index = 1; index <= count; index++) {
      const mine = await new Seq({ config: { root, shard: { index, count } } }).shard(specs);
      out.push(mine.map((s) => path.relative(root, s.moduleId).split(path.sep).join('/')).sort());
    }
    return out;
  }

  async function withRepo(table, fn) {
    const root = repo(table);
    try {
      return await fn(root);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it('the measured seconds decide the split, not the file size', async () => {
    const table = JSON.stringify({ files: Object.fromEntries(NAMES.map((f, i) => [f, i === 5 ? 100 : 1])) });
    await withRepo(table, async (root) => expect(await shards(root, 2)).toEqual([[NAMES[5]], NAMES.slice(0, 5)]));
  });

  it('every test file lands in exactly one shard, also one that is not in the table', async () => {
    const table = JSON.stringify({ files: { [NAMES[0]]: 3, [NAMES[3]]: 90, 'tests/gone.test.ts': 500 } });
    await withRepo(table, async (root) => {
      for (const count of [1, 2, 3]) expect((await shards(root, count)).flat().sort()).toEqual(NAMES);
    });
    // the same for the real files and the real table, with a new file the table cannot know
    const real = parseShardTimes(fs.readFileSync(path.join(ROOT, SHARD_TIMES), 'utf8'));
    expect(real.size).toBeGreaterThan(500);
    const files = [...e2eCandidates(ROOT), 'tests/new.test.ts'];
    expect(real.has('tests/new.test.ts')).toBe(false);
    const split = splitShards(files, 3, (f) => shardTime(f, 5000, { table: real }), () => 'e2e');
    expect(split.flat().sort()).toEqual([...files].sort());
  });

  it('a missing or broken table: the estimate of today, and the run goes on', async () => {
    const today = await withRepo(null, (root) => shards(root, 3));
    expect(today).toEqual([[NAMES[0], NAMES[5]], [NAMES[1], NAMES[4]], [NAMES[2], NAMES[3]]]);
    for (const broken of ['', '{ broken', 'null', '[]', '{"files":null}', `{"files":{"${NAMES[5]}":"100"}}`])
      expect(await withRepo(broken, (root) => shards(root, 3)), broken).toEqual(today);
  });

  it('shardTime: the table in ms, else shardEstimate', () => {
    const slow = new Map([['b', 7]]);
    const table = new Map([['a', 0.2]]);
    expect(shardTime('a', 90_000, { table, slow })).toBe(200);
    expect(shardTime('b', 90_000, { table, slow })).toBe(shardEstimate('b', 90_000, slow));
    expect(shardTime('c', 90_000, { table, slow })).toBe(9000);
  });

  it('what the quick gate skips comes from slow-e2e.json alone', () => {
    const files = new Map([
      ['a.test.ts', ''],
      ['b.test.ts', ''],
      [SLOW_LIST, JSON.stringify({ files: [{ file: 'a.test.ts', medianSec: 50 }] })],
      [SHARD_TIMES, JSON.stringify({ files: { 'b.test.ts': 900 } })],
    ]);
    expect(SLOW_LIST).toBe('scripts/slow-e2e.json');
    expect(slowSkips({ slow: readSlow(files.get(SLOW_LIST)), changed: [], files })).toEqual(['a.test.ts']);
    expect(fs.readFileSync(path.join(ROOT, 'scripts', 'test-changed.mjs'), 'utf8')).not.toMatch(/shard-times|SHARD_TIMES/);
  });
});

describe('shard-times.mjs makes the table from the shard reports', () => {
  const report = (rows) => ({ startTime: 1000, testResults: rows.map(([name, ms]) => ({ name: `D:/a/r/r/${name}`, startTime: 1000, endTime: 1000 + ms })) });

  it('repoPath finds the repo path in another machine\'s absolute path', () => {
    const exists = (p) => p === 'tests/a.test.ts';
    expect(repoPath('D:\\a\\r\\r\\tests\\a.test.ts', exists)).toBe('tests/a.test.ts');
    expect(repoPath('/home/r/tests/gone.test.ts', exists)).toBeNull();
  });

  it('measure: seconds per file (a file run by two projects is added up), wall time per shard, files no longer here', () => {
    const r = measure([{ file: '1', json: report([['a', 2000], ['a', 500], ['gone', 4000]]) }], (p) => p === 'a');
    expect([...r.times]).toEqual([['a', 2.5]]);
    expect(r.walls).toEqual([4]);
    expect(r.gone).toEqual(['D:/a/r/r/gone']);
    expect(() => measure([{ file: 'vitest-shard-2.json', json: { startTime: 1, testResults: [] } }], () => true)).toThrow('vitest-shard-2.json has no test results');
  });

  it('groupOf names the vitest project, and each project is packed on its own', () => {
    expect(groupOf('tests/orchestrator/__tests__/x.test.ts', 'vi.setConfig({ maxConcurrency: 4 })')).toBe('e2e-concurrent');
    expect(groupOf('tests/orchestrator/__tests__/x.test.ts', '')).toBe('e2e');
    expect(splitShards(['u1', 'u2', 'e1', 'e2'], 2, (f) => (f === 'u1' ? 9000 : 1000), (f) => f[0])).toEqual([['u1', 'e1'], ['u2', 'e2']]);
  });

  it('main: --write saves the table and prints both numbers; a broken report writes nothing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-times-cli-'));
    try {
      fs.mkdirSync(path.join(root, 'scripts'));
      fs.writeFileSync(path.join(root, SLOW_LIST), '{"files":[]}');
      const put = (i, text) => {
        fs.mkdirSync(path.join(root, 'reports', `vitest-shard-${i}-attempt-1`), { recursive: true });
        fs.writeFileSync(path.join(root, 'reports', `vitest-shard-${i}-attempt-1`, `vitest-shard-${i}.json`), text);
      };
      for (const f of ['a', 'b', 'c', 'd']) fs.writeFileSync(path.join(root, `${f}.test.ts`), '');
      put(1, JSON.stringify(report([['a.test.ts', 60_000], ['c.test.ts', 40_000]])));
      put(2, '{ broken');
      const said = [];
      const run = (...more) => shardTimesMain(['--reports', path.join(root, 'reports'), '--run', '7', ...more], { root, say: (l) => said.push(l) });
      expect(run('--write')).toBe(1);
      expect(said.at(-1)).toMatch(/^shard-times: nothing written: /);
      expect(fs.existsSync(path.join(root, SHARD_TIMES))).toBe(false);
      put(2, JSON.stringify(report([['b.test.ts', 2000], ['d.test.ts', 4]])));
      expect(run('--write')).toBe(0);
      expect(said.join('\n')).toMatch(/slowest shard: 60 s measured; simulated \d+ s with the estimate, \d+ s with the table \(\d+ s shorter\)/);
      expect(JSON.parse(fs.readFileSync(path.join(root, SHARD_TIMES), 'utf8'))).toMatchObject({ run: 7, files: { 'a.test.ts': 60, 'b.test.ts': 2, 'c.test.ts': 40, 'd.test.ts': 0.1 } });
      expect(shardTimesMain([], { root, say: () => {} })).toBe(2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the output says which phase was red', () => {
  it('verdict lines: a red consistency phase is never read as a full-suite result', () => {
    const red = { exit: 1, sec: 12.3, counts: { failed: 2 } };
    expect(verdictLine('consistency', red)).toBe(
      'test-phases: RED in the consistency phase (2 failed tests, 12.3 s); the main suite was not started, so this is not a full-suite result',
    );
    expect(verdictLine('main', red)).toBe('test-phases: RED in the main suite (2 failed tests, 12.3 s), after a green consistency phase');
    const green = { exit: 0, sec: 5, counts: { modules: 10, tests: 127 } };
    expect(verdictLine('consistency', green, { last: true })).toBe('test-phases: consistency phase green (10 files, 127 tests, 5 s)');
    expect(verdictLine('consistency', green)).toBe('test-phases: consistency phase green (10 files, 127 tests, 5 s); the main suite starts next');
    expect(verdictLine('main', green)).toMatch(/main suite green/);
    // never a line the gate reads as a vitest summary or a FAIL line
    for (const l of [verdictLine('consistency', red), verdictLine('main', red)]) expect(l).not.toMatch(/^\s*(Test Files|FAIL|×)/);
  });

  // DEVTEST-LOG-1 (owner 12.12): a full gate red with exit 1 and 0 failed tests named no cause.
  it('a red phase names the other causes vitest exits 1 on: unhandled errors and failed files', () => {
    const both = { exit: 1, sec: 40, counts: { failed: 0, unhandled: 2, failedFiles: 1 } };
    expect(verdictLine('main', both)).toBe(
      'test-phases: RED in the main suite (0 failed tests, 2 unhandled errors, 1 failed file (import, setup or hook error), 40 s), after a green consistency phase',
    );
    const one = { exit: 1, sec: 3, counts: { failed: 1, unhandled: 1, failedFiles: 0 } };
    expect(verdictLine('consistency', one)).toMatch(/\(1 failed tests, 1 unhandled error, 3 s\); the main suite was not started/);
    // nothing counted, still red: the exit code and where to look, never a bare "0 failed tests"
    const none = { exit: 1, sec: 9, counts: { failed: 0, unhandled: 0, failedFiles: 0, exitCode: 1 } };
    expect(verdictLine('main', none)).toMatch(/0 failed tests, no failed test, unhandled error or failed file: vitest exit 1 \(exit code 1 set during the run\), see the output above, 9 s/);
    // counts not known (the child died first): the line as before
    expect(redCauseText({ failed: 2 }, 1)).toBe('');
    expect(redCauseText(undefined, 1)).toBe('');
  });

  it('phaseCounts reads unhandled errors and files with an error of their own or of a nested suite', () => {
    const file = (errors, tasks = []) => ({ type: 'suite', result: { errors }, tasks });
    const state = {
      getUnhandledErrors: () => [new Error('a'), new Error('b')],
      getFiles: () => [
        file([{ message: 'import failed' }]),
        file(undefined, [{ type: 'suite', result: { errors: [{ message: 'beforeAll' }] }, tasks: [] }]),
        file(undefined, [{ type: 'test', result: { state: 'fail', errors: [{ message: 'assert' }] } }]),
        file([]),
      ],
    };
    expect(phaseCounts(state, 1)).toMatchObject({ unhandled: 2, failedFiles: 2, exitCode: 1 });
    expect(phaseCounts({ getUnhandledErrors: () => { throw new Error('x'); } }, undefined)).toMatchObject({ unhandled: 0, failedFiles: 0, exitCode: 0 });
  });

  // TEST-EFF-3: the light red-team files ran in the main suite and again in npm run redteam (gates.full).
  it('the main suite leaves out the files npm run redteam names, unless RAVENSEAT_REDTEAM=1', () => {
    const pkg = JSON.stringify({ scripts: { redteam: 'vitest run tests/orchestrator/__tests__/redteam/ghCli.test.ts tests\\orchestrator\\__tests__\\redteam\\x.test.mjs --reporter dot' } });
    expect(redteamScriptFiles(pkg)).toEqual(['tests/orchestrator/__tests__/redteam/ghCli.test.ts', 'tests\\orchestrator\\__tests__\\redteam\\x.test.mjs']);
    expect(redteamScriptFiles('{ broken')).toEqual([]);
    // the real list: every light file it names is left out of the main suite
    const real = redteamScriptFiles();
    for (const light of ['ghCli', 'mergeTrackGaps', 'reviewGaps2'])
      expect(real).toContain(`tests/orchestrator/__tests__/redteam/${light}.test.ts`);
    expect(SRC).toMatch(/cliExclude: \[\.\.\.consistency, \.\.\.redteam\]/);
    expect(SRC).toMatch(/RAVENSEAT_REDTEAM === '1' \? \[\] : redteamScriptFiles\(\)/);
  });

  it('a whole main suite writes its per-file times for the slow list proposal', () => {
    expect(SRC).toMatch(/if \(name === 'main' && !extra\.length\) \{[\s\S]{0,200}appendFileTimes\(/);
  });

  it('the phase child writes the cause counts and the parent merges them into the verdict', () => {
    expect(SRC).toMatch(/RAVENSEAT_TEST_PHASE_OUT: causeOut/);
    expect(SRC).toMatch(/phaseCounts\(ctx\.state, process\.exitCode(?:, ROOT)?\)/);
  });

  it('a green phase that another follows leaves its summary out: one vitest summary in the whole output', () => {
    const f = phaseOutput({ label: CONSISTENCY_LABEL });
    const out = [' ✓ |consistency-phase| a.test.ts (1 test) 1ms', ' Test Files  1 passed (1)', '      Tests  1 passed (1)'].flatMap((l) => f.line(l));
    out.push(...f.end('verdict', { summary: false }));
    expect(out).toEqual([' ✓ |consistency-phase| a.test.ts (1 test) 1ms', 'verdict']);
  });

  it('the gate follows it as a declared wrapper: the file rerun is `--files <red files>`', () => {
    const require = createRequire(import.meta.url);
    const TF = require('../../plugin/scripts/orchestrator/lib/trackFlaky.js');
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    expect(TF.declaredWrapper('node scripts/test-phases.mjs', read)).toBe('--files');
    expect(TF.fileRerunCommand('node scripts/test-phases.mjs', ['scripts/__tests__/testPhases.test.mjs'], null, read)).toBe(
      'node scripts/test-phases.mjs --files scripts/__tests__/testPhases.test.mjs',
    );
    expect(SRC).toMatch(/if \(argv\[0\] === '--files'\) return argv\.length > 1 \? plainVitest\(argv\.slice\(1\)\) : 2;/);
  });

  it('phaseOutput: a failed test line gets the label, and the verdict goes before the summary block, which stays last', () => {
    const f = phaseOutput({ label: CONSISTENCY_LABEL });
    const input = [
      ' ❯ |consistency-phase| a/x.test.ts (2 tests | 1 failed) 9ms',
      '   × fails here 3ms',
      '   ✓ passes 1ms',
      ' FAIL  |consistency-phase| a/x.test.ts > fails here',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed | 1 passed (2)',
      '   Duration  1.00s',
    ];
    const out = input.flatMap((l) => f.line(l));
    out.push(...f.end('test-phases: RED in the consistency phase'));
    expect(out).toEqual([input[0], '   × |consistency-phase| fails here 3ms', input[2], input[3], 'test-phases: RED in the consistency phase', ...input.slice(4)]);
  });

  it('phaseOutput without a label leaves the lines as they are; no summary: the verdict alone', () => {
    const f = phaseOutput();
    expect(f.line('   × fails 1ms')).toEqual(['   × fails 1ms']);
    expect(f.end('v')).toEqual(['v']);
  });
});
