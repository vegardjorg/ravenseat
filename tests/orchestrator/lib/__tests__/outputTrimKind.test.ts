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
