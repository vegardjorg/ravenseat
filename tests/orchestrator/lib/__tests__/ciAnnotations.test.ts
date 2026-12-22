// =============================================================
// ciAnnotations.test.ts: ECO-7, lib/ciAnnotations.js. A red gate row's output read into GitHub's
// `::error file=<path>,line=<n>::<message>` lines, so a failure shows inline on the PR and the commit.
//
// Locks: the shapes (vitest and jest failure locations, tsc in both formats, eslint stylish and unix), one line per
// failure, repo-relative paths, the escapes GitHub needs (% CR LF; also : and , in a property), a message cut to 200
// characters, at most 50 lines, one line without a file for output it cannot read, and emit(): nothing printed without
// GITHUB_ACTIONS=true, and never a throw (the gate's exit code is set before and after it, never by it). Pure: no process.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const CA = require('../../../../plugin/scripts/orchestrator/lib/ciAnnotations.js') as any;

const ROOT = '/work/repo';

const VITEST = [
  '',
  ' RUN  v3.2.4 /work/repo',
  '',
  ' ❯ tests/a.test.ts (2 tests | 1 failed) 12ms',
  '   × group > adds 4ms',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  tests/a.test.ts > group > adds',
  'AssertionError: expected 1 to be 2 // Object.is equality',
  '',
  '- Expected',
  '+ Received',
  '',
  ' ❯ tests/a.test.ts:12:15',
  '     10|   it("adds", () => {',
  '',
  ' FAIL  tests/b.test.ts > reads the file',
  "Error: ENOENT: no such file or directory, open 'x'",
  ' ❯ readIt src/read.js:3:10',
  ' ❯ tests/b.test.ts:7:5',
  '',
  ' Test Files  2 failed (2)',
].join('\n');

const JEST = [
  ' FAIL  tests/c.test.js',
  '  ● sum › adds',
  '',
  '    expect(received).toBe(expected) // Object.is equality',
  '',
  '      at Object.<anonymous> (/work/repo/tests/c.test.js:9:17)',
].join('\n');

const TSC = [
  "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
  "src/b.ts:3:1 - error TS2304: Cannot find name 'foo'.",
  'Found 2 errors in 2 files.',
].join('\n');

const STYLISH = [
  '',
  '/work/repo/src/x.js',
  "  12:5  error    'y' is defined but never used  no-unused-vars",
  '  14:1  warning  Unexpected console statement    no-console',
  '',
  'C:\\work\\repo\\src\\w.js',
  '  2:3  error  Missing semicolon  semi',
  '',
  '✖ 3 problems (2 errors, 1 warning)',
].join('\n');

const UNIX = "/work/repo/src/z.js:4:2: 'q' is not defined. [Error/no-undef]\n/work/repo/src/z.js:5:1: Unexpected console statement. [Warning/no-console]";

describe('ECO-7: parse, one finding per failure', () => {
  it('vitest: the test file and line of each failed test, with the test name and the first error line', () => {
    const f = CA.parse(VITEST, { roots: [ROOT] });
    expect(f).toEqual([
      { file: 'tests/a.test.ts', line: 12, message: 'group > adds: AssertionError: expected 1 to be 2 // Object.is equality' },
      { file: 'tests/b.test.ts', line: 7, message: "reads the file: Error: ENOENT: no such file or directory, open 'x'" },
    ]);
  });

  it('jest: the location in the stack frame, made repo-relative', () => {
    expect(CA.parse(JEST, { roots: [ROOT] })).toEqual([
      { file: 'tests/c.test.js', line: 9, message: 'sum › adds: expect(received).toBe(expected) // Object.is equality' },
    ]);
  });

  it('tsc: both the plain and the pretty format', () => {
    expect(CA.parse(TSC, { roots: [ROOT] })).toEqual([
      { file: 'src/a.ts', line: 12, message: "TS2322: Type 'string' is not assignable to type 'number'." },
      { file: 'src/b.ts', line: 3, message: "TS2304: Cannot find name 'foo'." },
    ]);
  });

  it('eslint stylish: errors only, the file from the header line (a Windows path too)', () => {
    expect(CA.parse(STYLISH, { roots: [ROOT, 'C:\\work\\repo'] })).toEqual([
      { file: 'src/x.js', line: 12, message: "'y' is defined but never used (no-unused-vars)" },
      { file: 'src/w.js', line: 2, message: 'Missing semicolon (semi)' },
    ]);
  });

  it('eslint unix: errors only', () => {
    expect(CA.parse(UNIX, { roots: [ROOT] })).toEqual([{ file: 'src/z.js', line: 4, message: "'q' is not defined. (no-undef)" }]);
  });

  it('vitest with a project label, a suite that failed to load, and file:// locations', () => {
    const out = [
      ' FAIL  unit  tests/d.test.ts > x > y',
      'Error: fake-boom',
      ' ❯ file:///work/repo/tests/d.test.ts:4:1',
      ' FAIL  unit  tests/e.test.ts [ tests/e.test.ts ]',
      "Error: Cannot find module './gone.js'",
      ' ❯ tests/e.test.ts:2:12',
    ].join('\n');
    expect(CA.parse(out, { roots: [ROOT] })).toEqual([
      { file: 'tests/d.test.ts', line: 4, message: 'x > y: Error: fake-boom' },
      { file: 'tests/e.test.ts', line: 2, message: "Error: Cannot find module './gone.js'" },
    ]);
  });

  it('a failure with no location in its own file is still named, at the file', () => {
    expect(CA.parse(' FAIL  tests/f.test.ts > z\nError: timeout\n Test Files  1 failed (1)', { roots: [ROOT] })).toEqual([
      { file: 'tests/f.test.ts', line: null, message: 'z: Error: timeout' },
    ]);
    expect(CA.formatLine({ file: 'tests/f.test.ts', line: null, message: 'm' })).toBe('::error file=tests/f.test.ts::m');
  });

  it('colour codes are stripped before reading', () => {
    const coloured = "\u001b[31msrc/a.ts(1,2): error TS1005: ';' expected.\u001b[39m";
    expect(CA.parse(coloured, { roots: [ROOT] })).toEqual([{ file: 'src/a.ts', line: 1, message: "TS1005: ';' expected." }]);
  });

  it('a path outside every root is not named as a file (GitHub could not place it)', () => {
    expect(CA.parse('/elsewhere/a.ts(3,1): error TS1: bad', { roots: [ROOT] })).toEqual([{ file: null, line: 3, message: 'TS1: bad' }]);
  });
});

describe('ECO-7: the ::error lines', () => {
  it('a failing vitest, tsc and eslint row each give one ::error line per failure with file and line', () => {
    const lines = CA.annotationLines(
      [
        { row: 'npx vitest run', output: VITEST },
        { row: 'npx tsc --noEmit', output: TSC },
        { row: 'npm run lint', output: STYLISH },
      ],
      { roots: [ROOT, 'C:\\work\\repo'] },
    );
    expect(lines).toEqual([
      '::error file=tests/a.test.ts,line=12::group > adds: AssertionError: expected 1 to be 2 // Object.is equality',
      "::error file=tests/b.test.ts,line=7::reads the file: Error: ENOENT: no such file or directory, open 'x'",
      "::error file=src/a.ts,line=12::TS2322: Type 'string' is not assignable to type 'number'.",
      "::error file=src/b.ts,line=3::TS2304: Cannot find name 'foo'.",
      "::error file=src/x.js,line=12::'y' is defined but never used (no-unused-vars)",
      '::error file=src/w.js,line=2::Missing semicolon (semi)',
    ]);
  });

  it('output it cannot read gives one ::error without a file that names the gate row', () => {
    expect(CA.annotationLines([{ row: 'npm run build', output: 'Killed\n' }], { roots: [ROOT] })).toEqual([
      '::error::Gate row "npm run build" failed; no file location in its output (see the gate log)',
    ]);
    expect(CA.annotationLines([{ row: 'x', output: undefined }], {})).toHaveLength(1);
  });

  it('escapes %, CR and LF in the message, and : and , in the file property', () => {
    const line = CA.formatLine({ file: 'src/a,b:c.ts', line: 2, message: '100% sure\r\nnext' });
    expect(line).toBe('::error file=src/a%2Cb%3Ac.ts,line=2::100%25 sure%0D%0Anext');
  });

  it('a message is cut to 200 characters before the escapes', () => {
    const line = CA.formatLine({ file: 'a.ts', line: 1, message: 'x'.repeat(500) });
    expect(line).toBe(`::error file=a.ts,line=1::${'x'.repeat(200)}`);
  });

  it('at most 50 lines in all, and the same finding once', () => {
    const many = Array.from({ length: 80 }, (_, i) => `src/a.ts(${i + 1},1): error TS1: bad`).join('\n');
    const lines = CA.annotationLines([{ row: 'tsc', output: many }, { row: 'tsc again', output: many }], { roots: [ROOT] });
    expect(lines).toHaveLength(CA.MAX_LINES);
    expect(CA.MAX_LINES).toBe(50);
    expect(CA.annotationLines([{ row: 'tsc', output: 'src/a.ts(1,1): error TS1: bad\nsrc/a.ts(1,1): error TS1: bad' }], {})).toHaveLength(1);
  });
});

describe('ECO-7: emit, only under GitHub Actions and never in the way of the exit code', () => {
  const failed = ['npx tsc --noEmit'];
  const outputOf = () => TSC;

  it('GITHUB_ACTIONS=true prints the lines', () => {
    const out: string[] = [];
    const n = CA.emit({ failed, outputOf, roots: [ROOT], env: { GITHUB_ACTIONS: 'true' }, print: (l: string) => out.push(l) });
    expect(n).toBe(2);
    expect(out[0]).toBe("::error file=src/a.ts,line=12::TS2322: Type 'string' is not assignable to type 'number'.");
  });

  it('without GITHUB_ACTIONS, or with another value, nothing is printed', () => {
    for (const env of [{}, { GITHUB_ACTIONS: 'false' }, { GITHUB_ACTIONS: '1' }, { CI: 'true' }]) {
      const out: string[] = [];
      expect(CA.emit({ failed, outputOf, roots: [ROOT], env, print: (l: string) => out.push(l) })).toBe(0);
      expect(out).toEqual([]);
    }
  });

  it('nothing red prints nothing, and a failure inside never throws', () => {
    const out: string[] = [];
    expect(CA.emit({ failed: [], outputOf, env: { GITHUB_ACTIONS: 'true' }, print: (l: string) => out.push(l) })).toBe(0);
    const boom = () => {
      throw new Error('fake-boom');
    };
    expect(() => CA.emit({ failed, outputOf: boom, env: { GITHUB_ACTIONS: 'true' }, print: (l: string) => out.push(l) })).not.toThrow();
    expect(() => CA.emit({ failed, outputOf, env: { GITHUB_ACTIONS: 'true' }, print: boom })).not.toThrow();
    expect(out).toEqual([]);
  });

  it('never prints an environment value: a secret-named variable in the output is masked', () => {
    const out: string[] = [];
    const env = { GITHUB_ACTIONS: 'true', SECRET_TOKEN: 'fake-token-value', API_KEY: 'fake-key-1234' };
    CA.emit({ failed: ['row'], outputOf: () => 'Killed', env, print: (l: string) => out.push(l) });
    CA.emit({ failed: ['tsc'], outputOf: () => 'src/a.ts(1,1): error TS1: token fake-token-value and fake-key-1234', env, print: (l: string) => out.push(l) });
    expect(out.join('\n')).not.toMatch(/fake-token-value|fake-key-1234/);
    expect(out[1]).toBe('::error file=src/a.ts,line=1::TS1: token *** and ***');
  });
});
