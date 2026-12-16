// LOG-FULL-1 / GATE-RPC-1 (owner 13.12): the KIND line of a red run (lib/outputTrim.js kindOf, kindLine, parseKind),
// and the node:test todo failure that is no error line. The first fixture is cut from the 13.12 full run
// (scripts/.queue/merge-batch-gates-2.log): 570/570 files and 9550 tests green, red on one Vitest RPC timeout, and the
// guard tests' todo test F-216 printing 'AssertionError ... removals: []' under "failing tests" while node exits 0.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const T = require('../../../../plugin/scripts/orchestrator/lib/outputTrim.js');

const E = '\u001b';
const RUN_1312 = [
  '✔ removeCopy never removes a record that is not this copy (6.3014ms)',
  '⚠ sweep prunes a stale record by its long path when base is a short alias (8.4715ms) # F-216: sweep compares git paths with a non-canonical base',
  'ℹ fail 0',
  'ℹ todo 1',
  '',
  '✖ failing tests:',
  '',
  'test at tests\\guards\\worktreeCanonicalPath.test.mjs:116:1',
  '⚠ sweep prunes a stale record by its long path when base is a short alias (8.4715ms) # F-216: sweep compares git paths with a non-canonical base',
  '  AssertionError [ERR_ASSERTION]: removals: []',
  '      at TestContext.<anonymous> (file:///C:/x/tests/guards/worktreeCanonicalPath.test.mjs:126:10)',
  "    code: 'ERR_ASSERTION',",
  '  }',
  'test-phases: guard tests green',
  ` ${E}[32m✓${E}[39m tests/a.test.ts (7 tests) 20ms`,
  `${E}[31m⎯⎯⎯⎯⎯⎯${E}[39m${E}[1m${E}[41m Unhandled Errors ${E}[49m${E}[22m${E}[31m⎯⎯⎯⎯⎯⎯${E}[39m`,
  'Vitest caught 1 unhandled error during the test run.',
  `${E}[31m⎯⎯⎯⎯⎯⎯${E}[39m${E}[1m${E}[41m Unhandled Error ${E}[49m${E}[22m${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m`,
  `${E}[31m${E}[1mError${E}[22m: [vitest-worker]: Timeout calling "onTaskUpdate"${E}[39m`,
  ' ❯ Object.onTimeoutError ../node_modules/vitest/dist/chunks/rpc.-pEldfrD.js:53:10',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯',
  'test-phases: RED in the main suite (0 failed tests, 1340.4 s), after a green consistency phase',
  ' Test Files  570 passed (570)',
  '      Tests  9550 passed | 1 skipped | 1 todo (9552)',
  '     Errors  1 error',
].join('\n');

describe('kindOf on the 13.12 full run', () => {
  it('A3: 0 failed tests, the RPC timeout counted as vitest-rpc, infra yes (red first)', () => {
    const k = T.kindOf(RUN_1312);
    expect(k).toEqual({ testsFailed: 0, timeout: 0, unhandled: 0, unhandledFiles: [], rpc: 1, infra: true });
    expect(T.trim(RUN_1312).kindLine).toBe('KIND tests-failed 0 | timeout 0 | unhandled 0 () | vitest-rpc 1 | infra yes');
  });

  it("A4: the todo test's 'removals: []' is kept in the text but is no error line of the digest", () => {
    const r = T.trim(RUN_1312);
    expect(r.errors.map((e) => e.line)).toEqual(['Error: [vitest-worker]: Timeout calling "onTaskUpdate"']);
    expect(r.text).toContain('removals: []');
  });

  it('an assertion in a node:test failure that is NOT todo stays an error line', () => {
    const red = RUN_1312.replace(/\.test\.mjs:116:1\n⚠ (.*) # F-216[^\n]*/, '.test.mjs:116:1\n✖ $1');
    expect(T.trim(red).errors.map((e) => e.line)).toContain('AssertionError [ERR_ASSERTION]: removals: []');
  });
});

describe('kindOf: other kinds', () => {
  it('A2: an unhandled error that is not RPC counts as unhandled, with the test file vitest named', () => {
    const text = [
      ' Unhandled Errors ',
      'Vitest caught 2 unhandled errors during the test run.',
      '⎯⎯⎯ Unhandled Rejection ⎯⎯⎯',
      'TypeError: x is undefined',
      ' ❯ f tests/b.test.ts:3:1',
      'This error originated in "tests/b.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.',
      '⎯⎯⎯ Unhandled Error ⎯⎯⎯',
      'Error: [vitest-worker]: Timeout calling "onCollected"',
      'This error originated in "tests/c.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.',
    ].join('\n');
    expect(T.kindOf(text)).toEqual({ testsFailed: 0, timeout: 0, unhandled: 1, unhandledFiles: ['tests/b.test.ts'], rpc: 1, infra: false });
  });

  it('failed tests and time limits; an RPC timeout that carries another error is unhandled, not rpc', () => {
    const text = [
      ' FAIL  tests/a.test.ts > s > one',
      'Error: Test timed out in 60000ms.',
      ' FAIL  tests/a.test.ts > s > two',
      'AssertionError: expected 1 to be 2',
      '⎯⎯⎯ Unhandled Error ⎯⎯⎯',
      'Error: [vitest-worker]: Timeout calling "onUnhandledError" with "boom"',
    ].join('\n');
    expect(T.kindOf(text)).toEqual({ testsFailed: 2, timeout: 1, unhandled: 1, unhandledFiles: [], rpc: 0, infra: false });
  });

  it("P1-6: a test's console block (stdout | ...) is the test's own output, never the run's kind (red first)", () => {
    const text = [
      'stdout | tests/orchestrator/__tests__/nested.test.ts > runs a nested vitest',
      ' FAIL  tests/inner.test.ts > a',
      'Vitest caught 3 unhandled errors during the test run.',
      '⎯⎯⎯ Unhandled Error ⎯⎯⎯',
      'Error: [vitest-worker]: Timeout calling "onTaskUpdate"',
      'Error: Test timed out in 5000ms.',
      '',
      ' ✓ tests/orchestrator/__tests__/nested.test.ts (1 test) 900ms',
      ' Test Files  1 passed (1)',
    ].join('\n');
    expect(T.kindOf(text)).toEqual({ testsFailed: 0, timeout: 0, unhandled: 0, unhandledFiles: [], rpc: 0, infra: false });
  });

  it('P1-6: an unhandled block ends at its closing rule; a later origin line is not its file', () => {
    const text = [
      '⎯⎯⎯ Unhandled Error ⎯⎯⎯',
      'TypeError: x is undefined',
      '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯',
      'This error originated in "tests/z.test.ts" test file.',
    ].join('\n');
    expect(T.kindOf(text)).toMatchObject({ unhandled: 1, unhandledFiles: [] });
  });

  it('P1-6: "Vitest caught n" counts only as the start of a line, as deltaClass reads it', () => {
    expect(T.kindOf('test-phases: note: Vitest caught 2 unhandled errors in the first run').unhandled).toBe(0);
    expect(T.kindOf('Vitest caught 2 unhandled errors during the test run.').unhandled).toBe(2);
  });

  it('parseKind reads the line back, also after a prefix; null without one', () => {
    const k = { testsFailed: 3, timeout: 1, unhandled: 2, unhandledFiles: ['tests/a.test.ts', 'tests/b.test.ts'], rpc: 4, infra: false };
    expect(T.parseKind(`test-phases: ${T.kindLine(k)}`)).toEqual(k);
    expect(T.parseKind(T.kindLine({ rpc: 1 }))).toMatchObject({ rpc: 1, infra: true, unhandledFiles: [] });
    expect(T.parseKind('no kind here')).toBeNull();
  });
});

// FAILFAST-RERUN-2: gate log 20261213T183158Z-38300-2.log. test-phases went red on one test (conflictPredict.test.ts,
// a load flake, green alone), the digest printed 'Red test files: unknown' and 'No file rerun'. The excerpt below is
// rebuilt from that run's shape (the log itself was pruned): a line on stderr after vitest's summary, so the summary is
// not the last block and lib/deltaClass.js failingTestFiles gives null. The FAIL lines and the KIND line still name it.
const CP = 'tests/orchestrator/lib/__tests__/conflictPredict.test.ts';
const PHASES_1813 = [
  'test-phases: guard tests green',
  'test-phases: phase 1 of 2, the consistency tests (stops before the main suite when red)',
  ` ${E}[32m✓${E}[39m |consistency-phase| tests/consistency/a.test.ts (4 tests) 30ms`,
  'test-phases: consistency phase green (12 files, 80 tests, 14.2 s); the main suite starts next',
  'test-phases: phase 2 of 2, the main suite (never bails: it reports every failure)',
  ' ✓ tests/a.test.ts (7 tests) 20ms',
  ` ❯ ${CP} (24 tests | 1 failed) 61012ms`,
  '   × conflictPredict > predicts a conflict on a shared file 60004ms',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ` ${E}[31mFAIL${E}[39m  ${CP} > conflictPredict > predicts a conflict on a shared file`,
  'Error: Test timed out in 60000ms.',
  '⎯⎯⎯[1/1]⎯',
  '',
  'test-phases: KIND tests-failed 1 | timeout 1 | unhandled 0 () | vitest-rpc 0 | infra no',
  'test-phases: RED in the main suite (1 failed tests, 1712.4 s), after a green consistency phase',
  ' Test Files  1 failed | 569 passed (570)',
  '      Tests  1 failed | 9549 passed (9550)',
  '   Start at  18:31:58',
  '   Duration  1712.40s',
  '(node:38300) Warning: a late line on stderr',
].join('\n');

describe('phaseFailFiles: the red files of a test-phases run (FAILFAST-RERUN-2)', () => {
  it('the 13.12 18:31 excerpt: the old reader gives null, the FAIL and KIND lines name the one red file', () => {
    const DC = require('../../../../plugin/scripts/orchestrator/lib/deltaClass.js');
    expect(DC.failingTestFiles(PHASES_1813)).toBeNull();
    expect(T.phaseFailFiles(PHASES_1813)).toEqual([CP]);
  });

  it('N named files give N files; a test-file-level failure and a named unhandled error count too', () => {
    const text = [
      'test-phases: phase 2 of 2, the main suite (never bails: it reports every failure)',
      ' FAIL  tests/b.test.ts > b > one',
      ' FAIL  tests/b.test.ts > b > two',
      ' FAIL  tests/c.test.ts > c > three',
      ' FAIL  tests/d.test.ts [ tests/d.test.ts ]',
      'test-phases: KIND tests-failed 3 | timeout 0 | unhandled 1 (tests/e.test.ts) | vitest-rpc 0 | infra no',
      'test-phases: RED in the main suite (3 failed tests, 1 unhandled error, 1 failed file (import, setup or hook error), 99 s), after a green consistency phase',
      ' Test Files  3 failed | 10 passed (13)',
    ].join('\n');
    expect(T.phaseFailFiles(text)).toEqual(['tests/b.test.ts', 'tests/c.test.ts', 'tests/d.test.ts', 'tests/e.test.ts']);
  });

  it('a FAIL line inside a test console block is the test output, not the run', () => {
    const text = PHASES_1813.replace('⎯⎯⎯[1/1]⎯', '⎯⎯⎯[1/1]⎯\nstdout | tests/a.test.ts > nested\n FAIL  tests/z.test.ts > z\n');
    expect(T.phaseFailFiles(text)).toEqual([CP]);
  });

  it('when unsure it gives null, so the red stands', () => {
    const swap = (a: string, b: string) => T.phaseFailFiles(PHASES_1813.replace(a, b));
    // no test-phases run, or no KIND line
    expect(T.phaseFailFiles(' FAIL  tests/b.test.ts > x')).toBeNull();
    expect(swap('test-phases: KIND tests-failed 1 | timeout 1 | unhandled 0 () | vitest-rpc 0 | infra no\n', '')).toBeNull();
    // the counts do not match the FAIL lines
    expect(swap('KIND tests-failed 1 |', 'KIND tests-failed 2 |')).toBeNull();
    expect(swap('(1 failed tests,', '(2 failed tests,')).toBeNull();
    expect(swap('(1 failed tests,', '(? failed tests,')).toBeNull();
    expect(swap('Test Files  1 failed', 'Test Files  2 failed')).toBeNull();
    // an unhandled error without its file, an RPC timeout, infra
    expect(swap('unhandled 0 ()', 'unhandled 1 ()')).toBeNull();
    // CIPROOF-PREPUSH-1: an RPC timeout no longer voids the files when the Test Files count matches; with no Test Files
    // line after the verdict it still does.
    expect(swap('unhandled 0 () | vitest-rpc 0', 'unhandled 0 () | vitest-rpc 1')).toEqual([CP]);
    expect(T.phaseFailFiles(PHASES_1813.replace('unhandled 0 () | vitest-rpc 0', 'unhandled 0 () | vitest-rpc 1').replace(/ Test Files[^\n]*\n/, ''))).toBeNull();
    expect(swap('infra no', 'infra yes')).toBeNull();
    // a red consistency phase never ran the main suite: rerunning its files can never make the run green
    const consistency = [
      ' FAIL  |consistency-phase| tests/consistency/a.test.ts > a',
      'test-phases: KIND tests-failed 1 | timeout 0 | unhandled 0 () | vitest-rpc 0 | infra no',
      'test-phases: RED in the consistency phase (1 failed tests, 9 s); the main suite was not started, so this is not a full-suite result',
    ].join('\n');
    expect(T.phaseFailFiles(consistency)).toBeNull();
    // red guard tests (no main suite)
    expect(T.phaseFailFiles('test-phases: RED in the guard tests (npm run test:guards); the consistency phase and the main suite were not started')).toBeNull();
    // a red with no cause named
    expect(T.phaseFailFiles('test-phases: KIND tests-failed 0 | timeout 0 | unhandled 0 () | vitest-rpc 0 | infra no\ntest-phases: RED in the main suite (0 failed tests, no failed test, unhandled error or failed file: vitest exit 1, see the output above, 9 s), after a green consistency phase')).toBeNull();
  });
});

// CIPROOF-PREPUSH-1: gate log 20261216T200042Z-30544-2.log. One test timed out under load (queueGateEvidence-done, a
// colour project label " e2e " with no pipes once the colours are gone), then vitest printed 5 worker RPC timeouts
// ("onTaskUpdate") as unhandled errors. The gate said "No file rerun: the failing test files ... are not known" and
// the 50 min full stayed red. The FAIL line names the file and "Test Files  1 failed" matches, so the file is known.
const QG = 'tests/orchestrator/__tests__/queueGateEvidence-done.test.ts';
const LABEL = `${E}[30m${E}[45m e2e ${E}[49m${E}[39m`;
const RPC_BLOCK = [
  `${E}[31m⎯⎯⎯⎯⎯⎯${E}[39m${E}[1m${E}[41m Unhandled Error ${E}[49m${E}[22m${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m`,
  `${E}[31m${E}[1mError${E}[22m: [vitest-worker]: Timeout calling "onTaskUpdate"${E}[39m`,
  `${E}[90m ${E}[2m❯${E}[22m Object.onTimeoutError node_modules/vitest/dist/chunks/rpc.-pEldfrD.js:${E}[2m53:10${E}[22m${E}[39m`,
  `${E}[90m ${E}[2m❯${E}[22m processTimers node:internal/timers:${E}[2m541:7${E}[22m${E}[39m`,
  '',
  '',
];
const PHASES_1612 = [
  'test-phases: phase 2 of 2, the main suite (never bails: it reports every failure)',
  ` ${E}[33m${E}[2m❯${E}[22m${E}[39m ${LABEL} ${QG} ${E}[2m(${E}[22m${E}[2m13 tests${E}[22m${E}[2m | ${E}[22m${E}[31m1 failed${E}[39m${E}[2m)${E}[22m${E}[33m 231149${E}[2mms${E}[22m${E}[39m`,
  '',
  `${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m${E}[1m${E}[41m Failed Tests 1 ${E}[49m${E}[22m${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m`,
  '',
  `${E}[41m${E}[1m FAIL ${E}[22m${E}[49m ${LABEL} ${QG}${E}[2m > ${E}[22mwhat receive says about the run, and the done command${E}[2m > ${E}[22ma track's own green run is no evidence`,
  `${E}[31m${E}[1mError${E}[22m: Test timed out in 60000ms.`,
  `${E}[31m${E}[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯${E}[22m${E}[39m`,
  '',
  '',
  `${E}[31m⎯⎯⎯⎯⎯⎯${E}[39m${E}[1m${E}[41m Unhandled Errors ${E}[49m${E}[22m${E}[31m⎯⎯⎯⎯⎯⎯${E}[39m`,
  `${E}[31m${E}[1m`,
  'Vitest caught 5 unhandled errors during the test run.',
  `This might cause false positive tests. Resolve unhandled errors to make sure your tests are not affected.${E}[22m${E}[39m`,
  '',
  ...RPC_BLOCK,
  ...RPC_BLOCK,
  ...RPC_BLOCK,
  ...RPC_BLOCK,
  ...RPC_BLOCK,
  `${E}[31m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯${E}[39m`,
  '',
  'test-phases: KIND tests-failed 1 | timeout 1 | unhandled 0 () | vitest-rpc 5 | infra no',
  'test-phases: RED in the main suite (1 failed tests, 5 unhandled errors, 3013.8 s), after a green consistency phase',
  `${E}[2m Test Files ${E}[22m ${E}[1m${E}[31m1 failed${E}[39m${E}[22m${E}[2m | ${E}[22m${E}[1m${E}[32m704 passed${E}[39m${E}[22m${E}[90m (705)${E}[39m`,
  `${E}[2m      Tests ${E}[22m ${E}[1m${E}[31m1 failed${E}[39m${E}[22m${E}[2m | ${E}[22m${E}[1m${E}[32m12046 passed${E}[39m${E}[22m${E}[2m | ${E}[22m${E}[33m1 skipped${E}[39m${E}[2m | ${E}[22m${E}[90m1 todo${E}[39m${E}[90m (12049)${E}[39m`,
  `${E}[2m     Errors ${E}[22m ${E}[1m${E}[31m5 errors${E}[39m${E}[22m`,
  `${E}[2m   Start at ${E}[22m 21:01:03`,
  `${E}[2m   Duration ${E}[22m 3011.18s`,
].join('\n');

describe('phaseFailFiles: worker RPC timeouts beside a named red file (CIPROOF-PREPUSH-1, 16.12)', () => {
  it('the 16.12 shape: the one red file is known despite 5 onTaskUpdate timeouts and the colour project label', () => {
    expect(T.kindOf(PHASES_1612)).toMatchObject({ testsFailed: 1, timeout: 1, unhandled: 0, rpc: 5, infra: false });
    expect(T.phaseFailFiles(PHASES_1612)).toEqual([QG]);
  });

  it('any other unhandled error, a count that does not match or no Test Files line keeps the red standing', () => {
    const swap = (a: string | RegExp, b: string) => T.phaseFailFiles(PHASES_1612.replace(a, b));
    // An unhandled error that is not an RPC timeout (with or without its file named in the KIND line).
    expect(swap('unhandled 0 () | vitest-rpc 5', 'unhandled 1 () | vitest-rpc 4')).toBeNull();
    // The Test Files count does not match the FAIL lines, or there is no Test Files line.
    expect(T.phaseFailFiles(PHASES_1612.replace(/(Test Files .*?)1 failed/, (_m, head: string) => `${head}2 failed`))).toBeNull();
    expect(swap(/\n[^\n]* Test Files [^\n]*/, '')).toBeNull();
    // An RPC-only red (no failed test) is infra, never a file list.
    expect(swap('tests-failed 1 | timeout 1 | unhandled 0 () | vitest-rpc 5 | infra no', 'tests-failed 0 | timeout 0 | unhandled 0 () | vitest-rpc 5 | infra yes')).toBeNull();
  });

  it('a project label without pipes is never read as the file; a plain FAIL line is unchanged', () => {
    const text = (fail: string) =>
      [
        fail,
        'test-phases: KIND tests-failed 1 | timeout 0 | unhandled 0 () | vitest-rpc 0 | infra no',
        'test-phases: RED in the main suite (1 failed tests, 9 s), after a green consistency phase',
        ' Test Files  1 failed | 3 passed (4)',
      ].join('\n');
    expect(T.phaseFailFiles(text(' FAIL   e2e  tests/a.test.ts > s > t'))).toEqual(['tests/a.test.ts']);
    expect(T.phaseFailFiles(text(' FAIL  tests/a.test.ts > s > t'))).toEqual(['tests/a.test.ts']);
    expect(T.phaseFailFiles(text(' FAIL  |unit| tests/a.test.ts > s > t'))).toEqual(['tests/a.test.ts']);
    expect(T.phaseFailFiles(text(' FAIL  a.test.ts > s > t'))).toEqual(['a.test.ts']);
  });
});
