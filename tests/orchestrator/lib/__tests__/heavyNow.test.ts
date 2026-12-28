// =============================================================
// heavyNow.test.ts: TOKEN-16, `ravenseat heavy --now` for targeted runs (lib/heavyCommand.js nowFlag and nowPlan, the
// targeted rule of lib/gateQueue.js isTargetedRun, and the short view of lib/outputTrim.js trim on stored output).
//
// Locks: --now counts only before `--`; a targeted vitest run (1 to TARGETED_MAX test files, no chain or pipe) starts at
// once with one NO SLOT line; --now on any other line is refused with exit 2 and nothing runs. The stored outputs the
// direct runs gave (plans/tokenoptimalisering-arkitektur-2026-12-13.md L09) keep, in the short view, what decides the
// run: failing test names, counts, time, the exit code and the log path, the zero-test and skip lines, a crash, a
// timeout, and unknown output as it is. Pure: no process starts here (the smoke runs are in __tests__/heavyFlow.test.ts).
// =============================================================
import { describe, expect, it } from 'vitest';

const HC = require('../../../../plugin/scripts/orchestrator/lib/heavyCommand.js') as {
  TARGETED_MAX: number;
  nowFlag: (args: string[]) => boolean;
  nowPlan: (x: { now: boolean; targeted: boolean; max?: number; stop?: string | null }) => {
    now?: boolean;
    line?: string;
    refused?: { code: number; line: string };
  };
};
const GQ = require('../../../../plugin/scripts/orchestrator/lib/gateQueue.js') as {
  isTargetedRun: (words: string[], maxFiles: number) => boolean;
  targetedStop: (words: string[], maxFiles: number) => string | null;
};
const T = require('../../../../plugin/scripts/orchestrator/lib/outputTrim.js') as {
  trim: (text: string, o?: { exitCode?: number | null; logPath?: string | null }) => { text: string; failNames: string[]; summary: string };
};

describe('nowFlag and nowPlan', () => {
  it('--now counts only before --', () => {
    expect(HC.nowFlag(['--now', '--', 'npx', 'vitest', 'run', 'a.test.ts'])).toBe(true);
    expect(HC.nowFlag(['--verbose', '--now', '--', 'x'])).toBe(true);
    expect(HC.nowFlag(['--', 'npx', 'vitest', 'run', '--now'])).toBe(false);
    expect(HC.nowFlag(['--', 'npm', 'test'])).toBe(false);
  });

  it('a targeted run starts at once with one DIRECT RUN line; no --now stays in the queue', () => {
    const p = HC.nowPlan({ now: true, targeted: true });
    expect(p.now).toBe(true);
    expect(p.line).toMatch(/^DIRECT RUN \(--now\): a targeted run of at most 10 test files starts at once/);
    expect(HC.nowPlan({ now: false, targeted: true })).toEqual({ now: false });
    expect(HC.nowPlan({ now: false, targeted: false })).toEqual({ now: false });
  });

  it('--now on a line that is not a targeted run is refused with exit 2', () => {
    const p = HC.nowPlan({ now: true, targeted: false });
    expect(p.now).toBeUndefined();
    expect(p.refused?.code).toBe(2);
    expect(p.refused?.line).toMatch(/nothing ran\. Drop --now to run it in the machine queue\.$/);
  });

  it('the targeted rule heavy uses: vitest run with 1 to TARGETED_MAX test files, nothing chained', () => {
    const t = (line: string | string[]) => GQ.isTargetedRun(Array.isArray(line) ? line : [line], HC.TARGETED_MAX);
    expect(t(['npx', 'vitest', 'run', 'a.test.ts', 'b.test.ts'])).toBe(true);
    expect(t('npx vitest run tests/x/a.test.ts --bail=1')).toBe(true);
    // AUD-B3-6 (log review 17.12, owner mark om-9c36718e2b9c): a name filter's value is skipped; the test files still
    // bound the run. A name filter with no test file is the whole suite, so it is no targeted run.
    expect(t('npx vitest run tests/x/a.test.ts -t name')).toBe(true);
    expect(t('npx vitest run -t name')).toBe(false);
    expect(t(['node', 'node_modules/vitest/vitest.mjs', 'run', 'a.test.js'])).toBe(true);
    const ten = Array.from({ length: 10 }, (_, i) => `t${i}.test.ts`);
    expect(t(['npx', 'vitest', 'run', ...ten])).toBe(true);
    expect(t(['npx', 'vitest', 'run', ...ten, 'eleven.test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run'])).toBe(false); // the whole suite
    expect(t(['npm', 'test'])).toBe(false);
    expect(t('npx vitest run a.test.ts | tail -5')).toBe(false);
    expect(t('npx vitest run a.test.ts && npm test')).toBe(false);
    expect(t(['npx', 'vitest', 'run', '--watch', 'a.test.ts'])).toBe(false);
  });

  // FRICTION-CUT-1: lines refused in the week before 2026-12-28.
  it.each([
    'node --test tests/guards/pluginPayload.test.mjs tests/guards/gate-36.test.mjs',
    'npx vitest run tests/a.e2e.test.ts -t explore --reporter=verbose --disable-console-intercept',
    'npx vitest run --silent --reporter=dot tests/a.test.ts tests/b.test.ts',
    'npx vitest run tests/a.test.ts -t cap --silent',
    'npx vitest run --silent=true tests/a.test.ts',
    'npx vitest run --testTimeout=300000 tests/a.test.ts',
  ])('is targeted: %s', (line) => {
    expect(GQ.targetedStop(line.split(' '), HC.TARGETED_MAX)).toBeNull();
  });

  it.each([
    ['npx vitest run a.test.ts pluginPayload', '`pluginPayload`'],
    ['npx vitest run a.test.ts --retry 0', '`--retry`'],
    ['npx vitest run a.test.ts --testTimeout=x', '`--testTimeout=x`'],
    // vitest reads the file as the value of --silent.
    ['npx vitest run --silent a.test.ts', '`--silent`'],
    ['npx vitest list a.test.ts', '`list`'],
    ['node C:/tmp/as-ci.mjs a.test.ts', '`C:/tmp/as-ci.mjs`'],
    ['node --test', 'no test file'],
    ['node --test --import ./x.mjs a.test.mjs', '`--import`'],
    ['node --test tests', '`tests`'],
    ['node --import ./x.mjs --test a.test.mjs', '`--import`'],
    ['node --test *.test.mjs', '`*.test.mjs`'],
    ['npx jest a.test.ts', '`--runTestsByPath`'],
    ['npm test', '`test`'],
    ['npx vitest run a.test.ts | tail', '`|`'],
    ['npx vitest run', 'no test file'],
  ])('the refusal names what stopped %s', (line, word) => {
    const stop = GQ.targetedStop(line.split(' '), HC.TARGETED_MAX);
    expect(stop).toContain(word);
    const text = HC.nowPlan({ now: true, targeted: false, stop }).refused?.line;
    expect(text).toContain(`this line is not one (${stop}), so nothing ran. Drop --now`);
  });
});

// Stored output of direct targeted runs (plain text, as the log keeps it after ANSI is stripped).
const PASS_LINES = Array.from({ length: 30 }, (_, i) => `   ✓ suite > passing test number ${i} 3ms`);
const RED_ONE = [
  '',
  ' RUN  v3.2.4 C:/repo',
  '',
  ...PASS_LINES,
  ' ❯ tests/a.test.ts (31 tests | 1 failed) 120ms',
  '   × suite > adds wrong 5ms',
  '     → expected 4 to be 5 // Object.is equality',
  '',
  '⎯⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  tests/a.test.ts > suite > adds wrong',
  'AssertionError: expected 4 to be 5 // Object.is equality',
  '',
  ' ❯ tests/a.test.ts:12:20',
  '',
  '⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 30 passed (31)',
  '   Start at  22:10:01',
  '   Duration  1.52s (transform 80ms, setup 0ms, collect 90ms, tests 120ms)',
  '',
].join('\n');

describe('the short view of stored targeted output keeps the decision (L09 control)', () => {
  it('one failure: the FAIL name, the error, counts, time, exit code and log path; no pass lines', () => {
    const r = T.trim(RED_ONE, { exitCode: 1, logPath: '/logs/heavy-1.log' });
    expect(r.failNames).toEqual(['tests/a.test.ts > suite > adds wrong']);
    expect(r.text).toContain('FAIL  tests/a.test.ts > suite > adds wrong');
    expect(r.text).toContain('AssertionError: expected 4 to be 5');
    expect(r.summary).toMatch(/^ravenseat heavy: command exit 1; /);
    expect(r.summary).toContain('1 failed | 30 passed (31)');
    expect(r.summary).toContain('1.52s');
    expect(r.summary).toContain('full log: /logs/heavy-1.log');
    expect(r.text).not.toContain('passing test number');
    expect(r.text.length).toBeLessThan(RED_ONE.length / 2);
  });

  it('green: one summary line with exit 0', () => {
    const green = [' RUN  v3.2.4 C:/repo', ...PASS_LINES, '', ' Test Files  1 passed (1)', '      Tests  30 passed (30)', '   Duration  1.1s', ''].join('\n');
    const r = T.trim(green, { exitCode: 0, logPath: '/l.log' });
    expect(r.text.trim().split('\n')).toHaveLength(1);
    expect(r.summary).toMatch(/command exit 0; .*30 passed \(30\)/);
  });

  it('zero tests, skips, a crash, a timeout and unknown output stay visible', () => {
    const none = T.trim('No test files found, exiting with code 1\n\nfilter: x.test.ts\n', { exitCode: 1 });
    expect(none.text).toContain('No test files found, exiting with code 1');
    expect(none.summary).toContain('command exit 1');

    const skipped = T.trim([' Test Files  1 passed | 1 skipped (2)', '      Tests  3 passed | 2 skipped (5)', '   Duration  0.9s', ''].join('\n'), { exitCode: 0 });
    expect(skipped.summary).toContain('3 passed | 2 skipped (5)');

    const crash = ['node:internal/modules/cjs/loader:1228', '  throw err;', "Error: Cannot find module 'x'", '    at Module._resolveFilename (node:internal)', ''].join('\n');
    const c = T.trim(crash, { exitCode: 1 });
    expect(c.text).toContain("Error: Cannot find module 'x'");
    expect(c.text).toContain('at Module._resolveFilename');

    const timeout = [' FAIL  tests/s.test.ts > slow one', 'Error: Test timed out in 5000ms.', ' Test Files  1 failed (1)', '      Tests  1 failed (1)', ''].join('\n');
    const to = T.trim(timeout, { exitCode: 1 });
    expect(to.text).toContain('Error: Test timed out in 5000ms.');
    expect(to.failNames).toEqual(['tests/s.test.ts > slow one']);

    const unknown = 'some other runner said: 3 ok, 1 not ok\nnot ok 4 - thing\n';
    expect(T.trim(unknown, { exitCode: 1 }).text).toContain('not ok 4 - thing');
    expect(T.trim(unknown, { exitCode: 1 }).text).toContain('some other runner said: 3 ok, 1 not ok');
  });
});
