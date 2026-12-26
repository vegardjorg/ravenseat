// =============================================================
// trackFlaky.test.ts: the pure part of the flaky check on a track's gate (lib/trackFlaky.js): the switch, when a red
// run may rerun its red commands, the outcome of the rerun (with lib/baseHealth.js flakyResult), how often a command was
// flaky on the same track, and the lines receive and the review package show.
//
// Why: one flaky red on a track's quick gate cost a whole fix round with a new agent, without anything wrong in the code.
// The rerun must never turn a real red, another commit or a dirty tree into green, and it runs at most once.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TF = require('../../../../plugin/scripts/orchestrator/lib/trackFlaky.js');

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

describe('setup', () => {
  it('on by default; gates.flakyRerun false turns it off', () => {
    expect(TF.setup({})).toEqual({ enabled: true });
    expect(TF.setup({ gates: { quick: ['x'] } })).toEqual({ enabled: true });
    expect(TF.setup({ gates: { flakyRerun: true } })).toEqual({ enabled: true });
    expect(TF.setup({ gates: { flakyRerun: false } })).toEqual({ enabled: false });
  });
});

describe('rerunPlan', () => {
  const base = { enabled: true, mainTree: false, failed: ['lint', 'test'], startSha: SHA, startClean: true };

  it('only the red commands, once each, in their order', () => {
    expect(TF.rerunPlan(base)).toEqual({ commands: ['lint', 'test'], reason: null });
    expect(TF.rerunPlan({ ...base, failed: ['test', 'test', ' '] })).toEqual({ commands: ['test'], reason: null });
  });

  it('nothing red: nothing to rerun and nothing to say', () => {
    expect(TF.rerunPlan({ ...base, failed: [] })).toEqual({ commands: [], reason: null });
  });

  it('no rerun when off, in the main checkout, without a commit or on a dirty tree, with the reason', () => {
    expect(TF.rerunPlan({ ...base, enabled: false })).toMatchObject({ commands: [], reason: expect.stringContaining('gates.flakyRerun') });
    expect(TF.rerunPlan({ ...base, mainTree: true })).toMatchObject({ commands: [], reason: expect.stringContaining('main checkout') });
    expect(TF.rerunPlan({ ...base, startSha: null })).toMatchObject({ commands: [], reason: expect.stringContaining('commit') });
    expect(TF.rerunPlan({ ...base, startClean: false })).toMatchObject({ commands: [], reason: expect.stringContaining('uncommitted') });
    expect(TF.rerunPlan({ ...base, startClean: undefined })).toMatchObject({ commands: [] });
  });

  it('a command stopped at the time budget: no rerun at all (a fresh full budget would usually stop again)', () => {
    const r = TF.rerunPlan({ ...base, timedOut: ['test'] });
    expect(r.commands).toEqual([]);
    expect(r.reason).toContain('time budget');
    // Only red commands that did not time out: the rerun goes on as before.
    expect(TF.rerunPlan({ ...base, timedOut: [] })).toEqual({ commands: ['lint', 'test'], reason: null });
  });
});

describe('outcome', () => {
  const first = { failed: ['test'], durationSec: 2 };

  it('green on the rerun, same commit, clean: green with flaky = the commands red the first time', () => {
    const r = TF.outcome({ first, rerun: { failed: [], durationSec: 1.5 }, startSha: SHA, after: { sha: SHA, clean: true } });
    expect(r).toMatchObject({ ok: true, flaky: ['test'], reason: null });
    expect(r.durationSec).toBe(3.5);
  });

  it('red again: red, never flaky', () => {
    const r = TF.outcome({ first, rerun: { failed: ['test'], durationSec: 1 }, startSha: SHA, after: { sha: SHA, clean: true } });
    expect(r.ok).toBe(false);
    expect(r.flaky).toBeUndefined();
    expect(r.reason).toContain('red again');
  });

  it('stopped at the time budget on the rerun: not green, and the reason says time-out, never "red again"', () => {
    const r = TF.outcome({ first, rerun: { failed: ['test'], timedOut: ['test'], durationSec: 9 }, startSha: SHA, after: { sha: SHA, clean: true } });
    expect(r.ok).toBe(false);
    expect(r.flaky).toBeUndefined();
    expect(r.reason).toContain('stopped at the time budget on the rerun: test');
    expect(r.reason).not.toContain('red again');
    const mixed = TF.outcome({ first: { failed: ['lint', 'test'], durationSec: 2 }, rerun: { failed: ['lint', 'test'], timedOut: ['test'], durationSec: 9 }, startSha: SHA, after: { sha: SHA, clean: true } });
    expect(mixed.reason).toContain('red again on the rerun: lint');
    expect(mixed.reason).toContain('stopped at the time budget on the rerun: test');
  });

  it('a green rerun on another commit or a dirty tree is red', () => {
    const moved = TF.outcome({ first, rerun: { failed: [], durationSec: 1 }, startSha: SHA, after: { sha: OTHER, clean: true } });
    expect(moved).toMatchObject({ ok: false, reason: expect.stringContaining('commit') });
    const dirty = TF.outcome({ first, rerun: { failed: [], durationSec: 1 }, startSha: SHA, after: { sha: SHA, clean: false } });
    expect(dirty).toMatchObject({ ok: false, reason: expect.stringContaining('uncommitted') });
    const unknown = TF.outcome({ first, rerun: { failed: [], durationSec: 1 }, startSha: SHA, after: { sha: null, clean: true } });
    expect(unknown.ok).toBe(false);
  });
});

describe('timesOnTrack', () => {
  const e = (track: string, flaky: string[], extra: Record<string, unknown> = {}) => ({
    id: `ge-${Math.random()}`,
    writer: 'orchestrator',
    track,
    kind: 'quick',
    ok: true,
    flaky,
    ...extra,
  });

  it('counts the trusted entries of the same track that name the command', () => {
    const entries = [e('A', ['test']), e('A', ['lint']), e('B', ['test']), e('A', ['test', 'lint']), e('A', ['test'], { writer: 'track' })];
    expect(TF.timesOnTrack(entries, { track: 'A', command: 'test' })).toBe(2);
    expect(TF.timesOnTrack(entries, { track: 'A', command: 'lint' })).toBe(2);
    expect(TF.timesOnTrack(entries, { track: 'B', command: 'lint' })).toBe(0);
    expect(TF.timesOnTrack([], { track: 'A', command: 'test' })).toBe(0);
  });
});

describe('the lines', () => {
  const record = { ok: true, tip: SHA, flaky: ['npm test'], flaky_times: { 'npm test': 2 } };

  it('receive: one FLAKY line per command, with the commit and how often on this track', () => {
    const lines = TF.summaryLines('A', record, { finding: 'F-3' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('FLAKY A: `npm test`');
    expect(lines[0]).toContain(SHA.slice(0, 12));
    expect(lines[0]).toContain('2 times on this track');
    expect(lines[0]).toContain('F-3');
    expect(TF.summaryLines('A', { ok: true, tip: SHA })).toEqual([]);
    expect(TF.summaryLines('A', null)).toEqual([]);
  });

  it('the package section names the commands; none when nothing was flaky', () => {
    const s = TF.packageSection(record);
    expect(s).toContain('## Flaky gate commands');
    expect(s.join('\n')).toContain('`npm test`: red, then green on a rerun');
    expect(s.join('\n')).toContain('2 times on this track');
    expect(TF.packageSection({ ok: true, tip: SHA })).toEqual([]);
    expect(TF.packageSection(null)).toEqual([]);
  });
});

// ---- rf1: the file rerun of a red full run ----------------------------------------------------------------------------
// Why (owner 06.12): four 35-45 minute full runs in a row for 1-4 red tests that passed alone. A red full run reruns only
// its failing test files, never the suite, and never turns a real red, another commit or a dirty tree green.
describe('fileSetup', () => {
  it('on by default with a cap of 10; false turns it off; a bad cap falls back to 10', () => {
    expect(TF.fileSetup({})).toEqual({ enabled: true, maxFiles: 10 });
    expect(TF.fileSetup({ gates: { flakyRerunFiles: false } })).toEqual({ enabled: false, maxFiles: 10 });
    expect(TF.fileSetup({ gates: { flakyRerunMaxFiles: 3 } })).toEqual({ enabled: true, maxFiles: 3 });
    for (const bad of [0, -1, 2.5, '4', null]) expect(TF.fileSetup({ gates: { flakyRerunMaxFiles: bad } }).maxFiles).toBe(10);
  });
});

describe('fileRerunCommand', () => {
  const files = ['lib/a.test.ts', 'lib/b.test.ts'];
  it('the gate command plus the files: npm takes `--`, vitest takes them directly', () => {
    expect(TF.fileRerunCommand('npm test', files, { test: 'vitest run' })).toBe('npm test -- lib/a.test.ts lib/b.test.ts');
    expect(TF.fileRerunCommand('npm run unit', files, { unit: 'vitest run' })).toBe('npm run unit -- lib/a.test.ts lib/b.test.ts');
    expect(TF.fileRerunCommand('pnpm test', files, { test: 'vitest run' })).toBe('pnpm test lib/a.test.ts lib/b.test.ts');
    expect(TF.fileRerunCommand('npx vitest run', files)).toBe('npx vitest run lib/a.test.ts lib/b.test.ts');
    expect(TF.fileRerunCommand('vitest run --passWithNoTests', files)).toBe('vitest run --passWithNoTests lib/a.test.ts lib/b.test.ts');
    // {base} is left out, as a full run leaves it out.
    expect(TF.fileRerunCommand('npx vitest run --changed {base} --passWithNoTests', ['a.test.ts'])).toBe('npx vitest run --passWithNoTests a.test.ts');
  });
  it('null for another runner, no files or a file name a command line cannot carry plainly', () => {
    expect(TF.fileRerunCommand('npx jest', files)).toBeNull();
    expect(TF.fileRerunCommand('npm test', files, { test: 'jest' })).toBeNull();
    expect(TF.fileRerunCommand('npm run lint', files, { lint: 'eslint .' })).toBeNull();
    expect(TF.fileRerunCommand('npx vitest run', [])).toBeNull();
    const amp = String.fromCharCode(38);
    for (const bad of [`a${amp}b.test.ts`, 'a;b.test.ts', '--config=x.test.ts', '../up.test.ts', 'a b.test.ts', 'a$(x).test.ts'])
      expect(TF.fileRerunCommand('npx vitest run', [bad]), bad).toBeNull();
  });
});

describe('filePlan', () => {
  const files: Record<string, string[] | null> = { 'npm test': ['lib/a.test.ts', 'lib/b.test.ts'], lint: null };
  const base = {
    enabled: true,
    maxFiles: 10,
    failed: ['npm test'],
    filesOf: (c: string) => files[c] ?? null,
    commandFor: (c: string, f: string[]) => `${c} -- ${f.join(' ')}`,
    startSha: SHA,
    startClean: true,
  };
  it('the red files of each red command, with the command for only them', () => {
    expect(TF.filePlan(base)).toEqual({
      runs: [{ command: 'npm test', files: ['lib/a.test.ts', 'lib/b.test.ts'], rerun: 'npm test -- lib/a.test.ts lib/b.test.ts' }],
      files: ['lib/a.test.ts', 'lib/b.test.ts'],
      reason: null,
    });
    expect(TF.filePlan({ ...base, failed: [] })).toEqual({ runs: [], files: [], reason: null });
  });
  it('no rerun, with the reason, when it could prove nothing', () => {
    const why = (x: object) => TF.filePlan({ ...base, ...x }).reason as string;
    expect(why({ enabled: false })).toContain('gates.flakyRerunFiles is false');
    expect(why({ refused: true })).toContain('database guard');
    expect(why({ timedOut: ['npm test'] })).toContain('stopped at the time budget');
    expect(why({ startSha: null })).toContain('not known');
    expect(why({ startClean: false })).toContain('uncommitted');
    expect(why({ failed: ['npm test', 'lint'] })).toContain('failing test files of `lint` are not known');
    expect(why({ maxFiles: 1 })).toContain('too many red files to call it flaky');
    expect(why({ commandFor: () => null })).toContain('has no command for only its files');
    for (const x of [{ enabled: false }, { timedOut: ['npm test'] }, { maxFiles: 1 }]) expect(TF.filePlan({ ...base, ...x }).runs).toEqual([]);
  });
});

describe('fileOutcome', () => {
  const runs = [{ command: 'npm test', files: ['lib/a.test.ts', 'lib/b.test.ts'], rerun: 'npm test -- lib/a.test.ts lib/b.test.ts' }];
  const pass = ' ✓ lib/a.test.ts (2 tests) 5ms\n √ lib/b.test.ts (1 test | 1 skipped) 3ms\n Test Files  2 passed (2)\n';
  const after = { sha: SHA, clean: true };
  it('green only when every file is shown as passed, on the same commit and a clean tree', () => {
    expect(TF.passedFiles(pass)).toEqual(['lib/a.test.ts', 'lib/b.test.ts']);
    expect(TF.fileOutcome({ runs, results: [{ status: 0, out: pass }], startSha: SHA, after })).toMatchObject({ ok: true, flaky: ['lib/a.test.ts', 'lib/b.test.ts'], reason: null });
    expect(TF.fileOutcome({ runs, results: [{ status: 0, out: pass }], startSha: SHA, after: { sha: OTHER, clean: true } })).toMatchObject({ ok: false });
    expect(TF.fileOutcome({ runs, results: [{ status: 0, out: pass }], startSha: SHA, after: { sha: SHA, clean: false } })).toMatchObject({ ok: false });
  });
  it('rf1-L1: an unbound rerun (a clean archive copy) is never flaky-green and accounts for nothing, with its reason', () => {
    const unbound = { sha: null, clean: undefined, unbound: 'an archive clean copy has no git, so the rerun cannot be bound to the commit' };
    const green = TF.fileOutcome({ runs, results: [{ status: 0, out: pass }], startSha: SHA, after: unbound });
    expect(green).toMatchObject({ ok: false, accounted: false, passed: [] });
    expect(green.reason).toBe(unbound.unbound);
    // Even a sha and a clean flag beside `unbound` do not bind it.
    const half = ' ✓ lib/a.test.ts (2 tests) 5ms\n ❯ lib/b.test.ts (1 test | 1 failed) 4ms\n FAIL  lib/b.test.ts > x\n Test Files  1 failed | 1 passed (2)\n';
    const red = TF.fileOutcome({ runs, results: [{ status: 1, out: half }], startSha: SHA, after: { ...unbound, sha: SHA, clean: true } });
    expect(red).toMatchObject({ ok: false, accounted: false, passed: [] });
    expect(red.reason).toContain('an archive clean copy has no git');
  });
  it('red again names every red file; exit 0 without the files is red; red outside the files is red', () => {
    const half = ' ✓ lib/a.test.ts (2 tests) 5ms\n ❯ lib/b.test.ts (1 test | 1 failed) 4ms\n FAIL  lib/b.test.ts > x\n Test Files  1 failed | 1 passed (2)\n';
    const r = TF.fileOutcome({ runs, results: [{ status: 1, out: half }], startSha: SHA, after });
    expect(r).toMatchObject({ ok: false, red: ['lib/b.test.ts'], accounted: true, passed: ['lib/a.test.ts'] });
    // SEC-M2: the files that passed are flaky only on the same commit with a clean tree; fix round 2: an unbound rerun
    // accounts for nothing either, so the caller keeps every first-run file as failing.
    for (const moved of [{ sha: OTHER, clean: true }, { sha: SHA, clean: false }])
      expect(TF.fileOutcome({ runs, results: [{ status: 1, out: half }], startSha: SHA, after: moved })).toMatchObject({ accounted: false, passed: [] });
    expect(r.reason).toContain('red again on the rerun: lib/b.test.ts');
    const nothing = TF.fileOutcome({ runs, results: [{ status: 0, out: 'No test files found, exiting with code 0' }], startSha: SHA, after });
    expect(nothing).toMatchObject({ ok: false, red: ['lib/a.test.ts', 'lib/b.test.ts'] });
    expect(nothing.reason).toContain('did not show');
    const outside = TF.fileOutcome({ runs, results: [{ status: 1, out: pass }], startSha: SHA, after });
    expect(outside).toMatchObject({ ok: false, accounted: false });
    expect(outside.reason).toContain('red outside the files');
    const stopped = TF.fileOutcome({ runs, results: [{ status: null, out: '', timedOut: true }], startSha: SHA, after });
    expect(stopped).toMatchObject({ ok: false, accounted: false });
    expect(stopped.reason).toContain('stopped at the time budget on the rerun');
  });
  it('AUD-B2-3: a rerun the watchdog stalled or stopped for too much output is never green, even when it exited 0', () => {
    for (const cut of [{ stalled: true }, { overflow: true }]) {
      const r = { status: 0, out: pass, timedOut: false, ...cut };
      expect(TF.runGreen(r)).toBe(false);
      expect(TF.fileOutcome({ runs, results: [r], startSha: SHA, after })).toMatchObject({ ok: false, accounted: false, passed: [] });
    }
    expect(TF.runGreen({ status: 0, out: pass, timedOut: false, stalled: false, overflow: false })).toBe(true);
    expect(TF.runGreen({ status: 0, timedOut: true })).toBe(false);
    expect(TF.runGreen({ status: 1 })).toBe(false);
  });
  it('REV-M1: a red rerun whose output does not name exactly the files it did not show as passed accounts for nothing', () => {
    // a passed, b not shown, and the output names no failing file it can account for (an unhandled error).
    const unplaced = ' ✓ lib/a.test.ts (2 tests) 5ms\n Unhandled Rejection\n Test Files  1 failed | 1 passed (2)\n';
    const r = TF.fileOutcome({ runs, results: [{ status: 1, out: unplaced }], startSha: SHA, after });
    expect(r).toMatchObject({ ok: false, accounted: false, red: ['lib/a.test.ts', 'lib/b.test.ts'], passed: [] });
    expect(r.reason).toContain('does not account for which files failed');
    // The output names another file than the one not shown: not exact either.
    const other = ' ✓ lib/a.test.ts (2 tests) 5ms\n ❯ lib/c.test.ts (1 test | 1 failed) 4ms\n FAIL  lib/c.test.ts > x\n Test Files  1 failed | 1 passed (2)\n';
    expect(TF.fileOutcome({ runs, results: [{ status: 1, out: other }], startSha: SHA, after })).toMatchObject({ accounted: false, passed: [] });
  });
  // The label forms of vitest 3 (formatProjectName): `|name|` without colour, ` name ` on a background in colour.
  const E = String.fromCharCode(27);
  const inColour = (name: string) => `${E}[30m${E}[46m ${name} ${E}[49m${E}[39m`;
  const labels = ['unit', '@org/pkg', 'my unit'].flatMap((n) => [inColour(n), `|${n}|`]);
  const okLine = (label: string, file: string) => ` ${E}[32m✓${E}[39m ${label} ${file} ${E}[2m(${E}[22m${E}[2m2 tests${E}[22m${E}[2m)${E}[22m${E}[32m 5${E}[2mms${E}[22m${E}[39m`;
  const redLine = (label: string, file: string) => ` ${E}[31m❯${E}[39m ${label} ${file} ${E}[2m(${E}[22m${E}[2m2 tests${E}[22m${E}[2m | ${E}[22m${E}[31m1 failed${E}[39m${E}[2m)${E}[22m 5ms`;
  const failLine = (label: string, file: string) => `${E}[41m${E}[1m FAIL ${E}[22m${E}[49m ${label} ${file}${E}[2m > ${E}[22mx`;
  it.each(labels)('a green rerun in colour is green with the project label %j', (label) => {
    const out = [okLine(label, 'lib/a.test.ts'), okLine(label, 'lib/b.test.ts'), ' Test Files  2 passed (2)'].join('\n');
    expect(TF.passedFiles(out)).toEqual(['lib/a.test.ts', 'lib/b.test.ts']);
    expect(TF.fileOutcome({ runs, results: [{ status: 0, out }], startSha: SHA, after })).toMatchObject({ ok: true, flaky: ['lib/a.test.ts', 'lib/b.test.ts'] });
  });
  it.each(labels)('a red rerun in colour is never green with the project label %j', (label) => {
    const out = [okLine(label, 'lib/a.test.ts'), redLine(label, 'lib/b.test.ts'), failLine(label, 'lib/b.test.ts'), ' Test Files  1 failed | 1 passed (2)'].join('\n');
    expect(TF.passedFiles(out)).toEqual(['lib/a.test.ts']);
    expect(TF.fileOutcome({ runs, results: [{ status: 1, out }], startSha: SHA, after })).toMatchObject({ ok: false, red: ['lib/b.test.ts'], accounted: true, passed: ['lib/a.test.ts'] });
    // Even with exit 0 the file shown as failed stays red.
    expect(TF.fileOutcome({ runs, results: [{ status: 0, out }], startSha: SHA, after })).toMatchObject({ ok: false, red: ['lib/b.test.ts'] });
  });
  it('a passed test whose name ends in two spaces and a file line is no file line', () => {
    const out = [redLine(inColour('unit'), 'lib/b.test.ts'), '   ✓ reads  lib/b.test.ts (1 test) 5ms', '   ✓ group > reads  lib/b.test.ts (1 test) 5ms'].join('\n');
    expect(TF.passedFiles(out)).toEqual([]);
  });
  it('SEC-M1: a check mark line a test printed (a console block) does not count as passed', () => {
    const fake = [' ✓ lib/a.test.ts (2 tests) 5ms', 'stdout | lib/a.test.ts > prints', ` ${String.fromCharCode(0x2713)} lib/b.test.ts (1 test) 1ms`, ''].join('\n');
    expect(TF.passedFiles(fake)).toEqual(['lib/a.test.ts']);
  });
  it('FLK-2: a flaky file the track itself changed says so, and that a fix round should look at it', () => {
    // A fixture diff of the track against its base (git diff --name-only <fork>), Windows and ./ forms included.
    const diff = ['lib\\a.test.ts', './src/other.js'];
    expect(TF.changedByTrack(['lib/a.test.ts', 'lib/b.test.ts'], diff)).toEqual(['lib/a.test.ts']);
    expect(TF.changedByTrack(['lib/a.test.ts'], null)).toEqual([]);
    const at = SHA.slice(0, 12);
    const own = TF.fileFlakyLine('lib/a.test.ts', { at, changed: diff });
    expect(own).toContain('FLAKY: lib/a.test.ts (changed by this track) was red, then green on a rerun of only the red files on the same commit');
    expect(own).toContain('a fix round should look at it');
    expect(own).toContain('counted as green');
    const other = TF.fileFlakyLine('lib/b.test.ts', { at, changed: diff });
    expect(other).not.toContain('changed by this track');
    expect(other).toBe(`FLAKY: lib/b.test.ts was red, then green on a rerun of only the red files on the same commit ${at}; counted as green.`);
    expect(TF.fileFlakyLine('lib/a.test.ts', { at, partial: true, changed: diff })).toContain('the run stays red for the other files');
    expect(TF.fileFlakyLine('lib/a.test.ts', { at })).not.toContain('changed by this track');
  });
  // FIXUSER-5 (FR-112, FR-55): two runs of one commit red on different files, each passing alone, is load, not code.
  it('loadRedVerdict: other files on the same commit are load; a file red twice stays a code red', () => {
    const load = TF.loadRedVerdict({ before: { sha: SHA, files: ['lib/a.test.ts'] }, now: { sha: SHA, files: ['lib\\b.test.ts'] } });
    expect(load).toMatchObject({ load: true, files: ['lib/a.test.ts', 'lib/b.test.ts'] });
    expect(load.reason).toContain('failed on different test files');
    const code = TF.loadRedVerdict({ before: { sha: SHA, files: ['lib/a.test.ts'] }, now: { sha: SHA, files: ['lib/a.test.ts', 'lib/c.test.ts'] } });
    expect(code).toMatchObject({ load: false });
    expect(code.reason).toContain('lib/a.test.ts failed in both runs of the same commit: a code red');
    expect(TF.loadRedVerdict({ before: { sha: SHA, files: ['a'] }, now: { sha: OTHER, files: ['b'] } }).load).toBe(false);
    expect(TF.loadRedVerdict({ before: { sha: SHA, files: null }, now: { sha: SHA, files: ['b'] } }).load).toBe(false);
    expect(TF.loadRedVerdict({}).load).toBe(false);
    expect(TF.loadLine('A', load, SHA)).toMatch(/^LOAD: A's quick gate is red from load, not code: .*No fix round is written/);
  });
  it('logFailingFiles reads a gates.mjs log: the last section per command, past the lines gates.mjs adds', () => {
    const vt = (red: string, green: string) => [
      ` ❯ ${red} (1 test | 1 failed) 4ms`, ` ✓ ${green} (1 test) 2ms`, ` FAIL  ${red} > adds`,
      ' Test Files  1 failed | 1 passed (2)', '      Tests  1 failed | 1 passed (2)', '   Start at  10:00:00', '   Duration  1.00s',
    ];
    const log = [
      'gates --quick in /x', '', '===== npm run lint (exit 0, 5 s) =====', 'ok', '',
      '===== node t.cjs (exit 1, 2 s) =====', ...vt('lib/a.test.ts', 'lib/b.test.ts'), '',
      '===== node t.cjs --files lib/a.test.ts (rerun, exit 1, 1 s) =====', ...vt('lib/a.test.ts', 'lib/c.test.ts'), '',
      'Not flaky: red again on the rerun: node t.cjs. The run stays red.', '',
      '===== red gate digest: node t.cjs (lib/outputTrim.js) =====', 'FAIL lib/a.test.ts > adds',
    ].join('\n');
    expect(TF.logFailingFiles(log)).toEqual(['lib/a.test.ts']);
    // A red section whose files are not known: unknown for the whole run; nothing red: null.
    expect(TF.logFailingFiles(log.replace(' FAIL  lib/a.test.ts > adds\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 1 passed (2)\n   Start at  10:00:00\n   Duration  1.00s\n\nNot', '\nNot'))).toBeNull();
    expect(TF.logFailingFiles('===== npm run lint (exit 0, 5 s) =====\nok\n')).toBeNull();
    // FIXUSER-5 review: a header a test printed (a second section of one command, a second rerun, a rerun of a command
    // not seen, or a command the run does not have) makes the answer unknown, so the red stands.
    const forged = (at: number, header: string) => {
      const l = log.split('\n');
      l.splice(at, 0, header, ...vt('lib/b.test.ts', 'lib/a.test.ts'));
      return l.join('\n');
    };
    expect(TF.logFailingFiles(forged(6, '===== node t.cjs (exit 0, 2 s) ====='))).toBeNull();
    expect(TF.logFailingFiles(forged(14, '===== node t.cjs --files lib/b.test.ts (rerun, exit 0, 1 s) ====='))).toBeNull();
    expect(TF.logFailingFiles(forged(3, '===== other --files x (rerun, exit 0, 1 s) ====='))).toBeNull();
    expect(TF.logFailingFiles(log, { commands: ['npm run lint', 'node t.cjs'] })).toEqual(['lib/a.test.ts']);
    expect(TF.logFailingFiles(log, { commands: ['node t.cjs'] })).toBeNull();
  });
  it('GATE-LOWS-S24-1: a green rerun header without gates.mjs trailer is unknown, never passed', () => {
    const vt = (red: string) => [
      ` ❯ ${red} (1 test | 1 failed) 4ms`, ` FAIL  ${red} > adds`, ' Test Files  1 failed (1)', '      Tests  1 failed (1)', '   Duration  1.00s',
    ];
    const commands = ['node t.cjs', 'node u.cjs'];
    const two = [
      '===== node t.cjs (exit 1, 2 s) =====', ...vt('lib/a.test.ts'), '',
      '===== node u.cjs (exit 1, 2 s) =====', ...vt('lib/b.test.ts'),
    ];
    expect(TF.logFailingFiles(two.join('\n'), { commands })).toEqual(['lib/a.test.ts', 'lib/b.test.ts']);
    // u's test prints a green rerun header for t at the end of its output (no rerun ran): t's files are hidden without
    // the check; now the answer is unknown.
    const forged = [...two, '===== node t.cjs --files lib/a.test.ts (rerun, exit 0, 1 s) =====', 'ok'];
    expect(TF.logFailingFiles(forged.join('\n'), { commands })).toBeNull();
    // The same forged header before another command's section: unknown too.
    const before = [...two.slice(0, 6), '===== node t.cjs --files lib/a.test.ts (rerun, exit 0, 1 s) =====', 'ok', '', ...two.slice(6)];
    expect(TF.logFailingFiles(before.join('\n'), { commands })).toBeNull();
    // A forged trailer and header before the real reruns: a rerun header after the trailer is unknown.
    const early = [...two, 'Not flaky: x. The run stays red.', '===== node u.cjs --files lib/b.test.ts (rerun, exit 1, 1 s) =====', ...vt('lib/b.test.ts')];
    expect(TF.logFailingFiles(early.join('\n'), { commands })).toBeNull();
    // A real run: t green on its rerun, u red again, then gates.mjs's own trailer: only u's files.
    const real = [
      ...two, '',
      '===== node t.cjs --files lib/a.test.ts (rerun, exit 0, 1 s) =====', 'ok', '',
      '===== node u.cjs --files lib/b.test.ts (rerun, exit 1, 1 s) =====', ...vt('lib/b.test.ts'), '',
      'Not flaky: red again on the rerun: node u.cjs. The run stays red.', '',
      '===== red gate digest: node u.cjs (lib/outputTrim.js) =====', 'FAIL lib/b.test.ts > adds',
    ];
    expect(TF.logFailingFiles(real.join('\n'), { commands })).toEqual(['lib/b.test.ts']);
    // The file rerun's other trailer (AFTER THE FILE RERUN, then the skipped commands' sections) counts as well.
    const after = [...real.slice(0, 15),'AFTER THE FILE RERUN: node v.cjs', '', '===== node v.cjs (exit 1, 1 s) =====', ...vt('lib/c.test.ts')];
    expect(TF.logFailingFiles(after.join('\n'), { commands: [...commands, 'node v.cjs'] })).toEqual(['lib/b.test.ts', 'lib/c.test.ts']);
    expect(TF.logFailingFiles(after.filter((l) => !l.startsWith('AFTER')).join('\n'), { commands: [...commands, 'node v.cjs'] })).toBeNull();
  });
  it('filesText names every file up to ten, then the count of the rest', () => {
    expect(TF.filesText(['a', 'b'])).toBe('a, b');
    const many = Array.from({ length: 13 }, (_, i) => `f${i}`);
    expect(TF.filesText(many)).toBe(`${many.slice(0, 10).join(', ')} (+3 more)`);
  });
});
