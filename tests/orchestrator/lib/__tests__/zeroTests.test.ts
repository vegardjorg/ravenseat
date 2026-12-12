// =============================================================
// zeroTests.test.ts: "green, but no tests ran" (lib/zeroTests.js, GS-1).
//
// Locks: (1) one zero-test signal per common runner is found in the tail of a green run's output (vitest, jest, mocha,
// pytest, go, cargo, rspec, unittest); (2) a normal run ("Tests  12 passed") and a run where only some files or packages
// had no tests (go's "[no test files]" next to an "ok" line, cargo's doc-tests "running 0 tests" after real tests) do not
// match; (3) only the tail is read; (4) colour codes and CRLF do not hide a signal; (5) the receive NOTE line, the package
// section and the board's short text are calm and say which gate and which signal.
// =============================================================
import { describe, expect, it } from 'vitest';

const ZT = require('../../../../plugin/scripts/orchestrator/lib/zeroTests.js');

describe('detect: one signal per runner', () => {
  const cases: Array<[string, string, string]> = [
    ['vitest', 'No test files found, exiting with code 0\n', 'No test files found'],
    ['vitest', ' Test Files  0 passed (0)\n      Tests  0 passed (0)\n', 'Tests 0'],
    ['vitest', ' Test Files  1 skipped (1)\n      Tests  4 skipped (4)\n', 'all tests skipped'],
    ['jest', 'No tests found, exiting with code 0\nRun with `--passWithNoTests` to exit with code 0\n', 'No tests found'],
    ['jest', 'Test Suites: 0 total\nTests:       0 total\nSnapshots:   0 total\n', 'Tests 0'],
    ['mocha', '\n\n  0 passing (2ms)\n\n', '0 passing'],
    ['pytest', '============================ no tests ran in 0.01s =============================\n', 'no tests ran'],
    ['pytest', 'platform linux -- Python 3.12\ncollected 0 items\n', 'collected 0 items'],
    ['go', '?   \texample.com/a\t[no test files]\n?   \texample.com/b\t[no test files]\n', 'no test files'],
    ['go', 'ok  \texample.com/a\t0.012s [no tests to run]\n', 'no tests to run'],
    ['cargo', 'running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored\n', 'running 0 tests'],
    ['rspec', 'Finished in 0.001 seconds\n0 examples, 0 failures\n', '0 examples'],
    ['unittest', '\n----------------------------------------------------------------------\nRan 0 tests in 0.000s\n\nOK\n', 'Ran 0 tests'],
    // U1 (P2): .NET, Maven and PHPUnit.
    ['dotnet', 'No test is available in C:\\src\\T\\bin\\Debug\\net8.0\\T.dll. Make sure that test discoverer & executors are registered\n', 'No test is available'],
    ['dotnet', 'Passed!  - Failed:     0, Passed:     0, Skipped:     0, Total:     0, Duration: 1 ms - T.dll (net8.0)\n', 'Total tests 0'],
    ['dotnet', 'Test run summary: Zero tests ran - T.dll (net9.0|x64)\n  total: 0\n', 'Zero tests ran'],
    ['maven', '[INFO] Results:\n[INFO] \n[INFO] Tests run: 0, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS\n', 'Tests run: 0'],
    ['maven', '[INFO] --- surefire:3.2.5:test (default-test) @ app ---\n[INFO] No tests to run.\n[INFO] BUILD SUCCESS\n', 'No tests to run'],
    ['phpunit', 'PHPUnit 11.0.0 by Sebastian Bergmann and contributors.\n\nNo tests executed!\n', 'No tests executed'],
  ];
  for (const [runner, text, signal] of cases)
    it(`${runner}: ${signal}`, () => {
      expect(ZT.detect(text)).toEqual({ runner: expect.any(String), signal });
      expect(ZT.detect(text).runner).toContain(runner);
    });
});

describe('detect: a real run does not match', () => {
  const normal: Array<[string, string]> = [
    ['vitest normal', ' Test Files  3 passed (3)\n      Tests  12 passed (12)\n   Duration  1.2s\n'],
    ['vitest with skipped', '      Tests  10 passed | 2 skipped (12)\n'],
    ['jest normal', 'Test Suites: 2 passed, 2 total\nTests:       12 passed, 12 total\n'],
    ['mocha normal', '  12 passing (40ms)\n  1 pending\n'],
    ['pytest normal', '======================== 12 passed in 0.31s ========================\n'],
    ['go: some packages without tests', '?   \texample.com/a\t[no test files]\nok  \texample.com/b\t0.020s\n'],
    ['go cached', '?   \texample.com/a\t[no test files]\nok  \texample.com/b\t(cached)\n'],
    ['cargo: doc-tests with none', 'running 5 tests\ntest result: ok. 5 passed\n\n   Doc-tests demo\n\nrunning 0 tests\ntest result: ok. 0 passed\n'],
    ['rspec normal', '12 examples, 0 failures\n'],
    ['unittest normal', 'Ran 12 tests in 0.010s\n\nOK\n'],
    ['maven: one module without tests', '[INFO] Tests run: 0, Failures: 0, Errors: 0, Skipped: 0\n[INFO] Tests run: 9, Failures: 0, Errors: 0, Skipped: 0\n'],
    ['dotnet normal', 'Passed!  - Failed:     0, Passed:    12, Skipped:     0, Total:    12, Duration: 45 ms - T.dll (net8.0)\n'],
    ['no test runner at all', 'Compiled 40 files.\nDone.\n'],
    ['empty', ''],
  ];
  for (const [name, text] of normal) it(name, () => expect(ZT.detect(text)).toBeNull());
});

// LR-1: the count of tests seen, for the light review (lib/controls.js lightReviewReasons). Unknown is null, never a guess.
describe('testsSeen: the count in the tail', () => {
  const counted: Array<[string, string, number]> = [
    ['vitest', ' Test Files  3 passed (3)\n      Tests  12 passed (12)\n', 12],
    ['jest', 'Test Suites: 2 passed, 2 total\nTests:       7 passed, 7 total\n', 7],
    ['mocha', '  9 passing (40ms)\n', 9],
    ['pytest', '===== 4 passed in 0.31s =====\n', 4],
    ['unittest', 'Ran 5 tests in 0.010s\n\nOK\n', 5],
    ['cargo', 'running 6 tests\ntest result: ok. 6 passed\n', 6],
    ['rspec', '3 examples, 0 failures\n', 3],
    ['go, two packages', 'ok  \texample.com/a\t0.020s\nok  \texample.com/b\t(cached)\n', 2],
    ['go -v', '--- PASS: TestA (0.00s)\n--- PASS: TestB (0.00s)\n--- PASS: TestC (0.00s)\nPASS\n', 3],
    // lr1 fix round 1 #5: node --test (TAP and spec reporters) and AVA.
    ['node --test tap', '# tests 4\n# suites 0\n# pass 4\n# fail 0\n', 4],
    ['node --test spec', 'ℹ tests 8\nℹ suites 1\nℹ pass 8\nℹ fail 0\n', 8],
    ['ava', '  ✔ adds\n  ✔ subtracts\n  ─\n\n  2 tests passed\n', 2],
    // U1 (P2): without these the light review ran on every task of a .NET, Java or PHP project (no count = unknown).
    ['dotnet vstest', 'Passed!  - Failed:     0, Passed:    12, Skipped:     0, Total:    12, Duration: 45 ms - T.dll (net8.0)\n', 12],
    ['dotnet mtp', 'Test run summary: Passed! - T.dll (net9.0|x64)\n  total: 7\n  failed: 0\n  succeeded: 7\n  skipped: 0\n', 7],
    ['maven', '[INFO] Results:\n[INFO] \n[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 1\n[INFO] BUILD SUCCESS\n', 14],
    ['phpunit ok', 'PHPUnit 11.0.0\n\n.....  5 / 5 (100%)\n\nOK (5 tests, 11 assertions)\n', 5],
    ['phpunit with skipped', 'OK, but some tests were skipped!\nTests: 6, Assertions: 9, Skipped: 1.\n', 6],
    ['gradle testLogging', 'CalcTest > adds() PASSED\nCalcTest > subtracts() PASSED\n\nBUILD SUCCESSFUL in 3s\n', 2],
  ];
  for (const [name, text, n] of counted) it(`${name}: ${n}`, () => expect(ZT.testsSeen(text)).toBe(n));
  it('a zero-test signal is 0', () => {
    expect(ZT.testsSeen('No test files found, exiting with code 0\n')).toBe(0);
    expect(ZT.testsSeen('Ran 0 tests in 0.000s\n\nOK\n')).toBe(0);
    expect(ZT.testsSeen('# tests 0\n# pass 0\n# fail 0\n')).toBe(0);
    expect(ZT.testsSeen('ℹ tests 0\nℹ pass 0\n')).toBe(0);
  });
  // lr1 fix round 1 #1: a no-op command (echo, true, a script that is one) never feeds the run's count.
  it('runTestsSeen: the sum of the counts, without no-op commands; null when none is known', () => {
    const counts: Array<[string, number | null]> = [['npm run lint', null], ['echo Tests 5 passed', 5]];
    expect(ZT.runTestsSeen(counts, ['echo Tests 5 passed'])).toBeNull();
    expect(ZT.runTestsSeen([['npx vitest run', 12], ['echo Tests 5 passed', 5]], ['echo Tests 5 passed'])).toBe(12);
    expect(ZT.runTestsSeen([['a', 3], ['b', 4]], [])).toBe(7);
    expect(ZT.runTestsSeen([['a', 0]], [])).toBe(0);
    expect(ZT.runTestsSeen([['a', null]], [])).toBeNull();
    expect(ZT.runTestsSeen([], [])).toBeNull();
  });
  it('an unrecognised runner, a linter or no output is null', () => {
    expect(ZT.testsSeen('lint: 0 problems\n')).toBeNull();
    expect(ZT.testsSeen('All 40 checks OK\n')).toBeNull();
    expect(ZT.testsSeen('')).toBeNull();
    expect(ZT.testsSeen(undefined)).toBeNull();
  });
  it('reads only the tail, as detect does', () => {
    expect(ZT.testsSeen(`Tests  12 passed (12)\n${'line\n'.repeat(200)}`)).toBeNull();
  });
});

describe('detect: what is read', () => {
  it('only the tail: a signal far above the end is not read', () => {
    const text = `No test files found\n${'line\n'.repeat(200)}`;
    expect(ZT.detect(text)).toBeNull();
    expect(ZT.detect(text, { tailLines: 300 })).not.toBeNull();
  });
  it('colour codes and CRLF do not hide a signal', () => {
    expect(ZT.detect('\u001b[33mNo test files found\u001b[39m, exiting with code 0\r\n')?.signal).toBe('No test files found');
  });
  it('a non-string is no signal', () => {
    expect(ZT.detect(null)).toBeNull();
    expect(ZT.detect(undefined)).toBeNull();
  });
});

describe('the list and the texts', () => {
  const list = [
    { gate: 'quick', command: 'npx vitest run -t nothing', runner: 'vitest', signal: 'No test files found' },
    { gate: 'done_when', command: 'pytest -k nothing', runner: 'pytest', signal: 'no tests ran' },
  ];
  it('clean keeps known gates and short strings only', () => {
    const got = ZT.clean([...list, { gate: 'other', command: 'x', runner: 'y', signal: 'z' }, null, 'text']);
    expect(got).toEqual(list);
    expect(ZT.clean('nope')).toEqual([]);
  });
  it('receiveLine is one NOTE line naming the gate and the signal; nothing for an empty list', () => {
    const line = ZT.receiveLine('T-1', list);
    expect(line.startsWith('NOTE ')).toBe(true);
    expect(line).not.toContain('\n');
    expect(line).toContain('green, but no tests ran');
    expect(line).toContain('quick gate');
    expect(line).toContain('No test files found');
    expect(line).toContain('done command');
    expect(ZT.receiveLine('T-1', [])).toBeNull();
  });
  it('packageSection has a heading and one line per command; [] for none', () => {
    const lines = ZT.packageSection(list);
    expect(lines).toContain('## Green, but no tests ran');
    expect(lines.filter((l: string) => l.startsWith('- '))).toHaveLength(2);
    expect(ZT.packageSection([])).toEqual([]);
  });
  it('boardText is short and calm', () => {
    expect(ZT.boardText(list)).toEqual({
      badge: 'no tests ran',
      title: expect.stringContaining('Green, but no tests ran'),
      fact: expect.stringContaining('quick gate: No test files found'),
    });
    expect(ZT.boardText([])).toBeNull();
  });
  it('ofTask joins the gate record and the done command record', () => {
    const o = { gate_check: { ok: true, zeroTests: [list[0]] }, done_check: { ok: true, zeroTests: [list[1]] } };
    expect(ZT.ofTask(o)).toEqual(list);
    expect(ZT.ofTask({})).toEqual([]);
    // A red record says nothing here: red is red.
    expect(ZT.ofTask({ gate_check: { ok: false, zeroTests: [list[0]] } })).toEqual([]);
  });
});
