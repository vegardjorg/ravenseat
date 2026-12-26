// =============================================================
// testRegression.test.ts: the pure part of the regression check (lib/testRegression.js, RG-1): which files run, the
// command and the budget, how a run's output is read, the "Test changes" line, the receive lines, the package section
// and the finding row. check() runs here with a fake copy, git and runner (no process starts), also on a fixture repo
// whose old test files are loaded in this process.
//
// Why: a track that owns an existing test file can change an expected value and stay green. Running the OLD test on the
// NEW code (regression testing) shows it: green means the change was tidying, red means the behaviour changed.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const TR = require('../../../../plugin/scripts/orchestrator/lib/testRegression.js');

const dirs: string[] = [];
/** Can this machine make a file symlink (Windows needs developer mode or admin)? */
const CAN_LINK = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-ln-'));
  try {
    fs.writeFileSync(path.join(d, 't'), '');
    fs.symlinkSync(path.join(d, 't'), path.join(d, 'l'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
})();
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const VITEST_RED = [
  ' ❯ tests/sum.test.ts (1 test | 1 failed) 4ms',
  '   × sum > adds two numbers 3ms',
  '     → expected 3 to be 2 // Object.is equality',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  tests/sum.test.ts > sum > adds two numbers',
  'AssertionError: expected 3 to be 2 // Object.is equality',
  '',
  ' Test Files  1 failed (1)',
].join('\n');

describe('pickModified', () => {
  it('only modified runnable test files: added, deleted, helpers and code never run; an unsafe path is set aside', () => {
    const ns = [
      'M\ttests/sum.test.ts',
      'A\ttests/new.test.ts',
      'D\ttests/old.test.ts',
      'M\tsrc/sum.ts',
      'M\ttests/__tests__/fixtures/helper.ts',
      'M\ttests/odd$name.test.ts',
      'M\tpy/test_calc.py',
    ].join('\n');
    expect(TR.pickModified(ns)).toEqual({ files: ['tests/sum.test.ts', 'py/test_calc.py'], unsafe: ['tests/odd$name.test.ts'] });
    expect(TR.pickModified('')).toEqual({ files: [], unsafe: [] });
  });
});

describe('commandOf and budgetSecOf', () => {
  it('tests.runFiles first, then gates.redOnBase, else null; the budget is 60 s, or a shorter baseGate.timeoutSec', () => {
    expect(TR.commandOf({ tests: { runFiles: 'npx vitest run {files}' }, gates: { redOnBase: 'node --test {files}' } })).toBe('npx vitest run {files}');
    expect(TR.commandOf({ tests: { runFiles: null }, gates: { redOnBase: 'node --test {files}' } })).toBe('node --test {files}');
    expect(TR.commandOf({})).toBeNull();
    expect(TR.budgetSecOf({ baseGate: { timeoutSec: 3600 } })).toBe(60);
    expect(TR.budgetSecOf({ baseGate: { timeoutSec: 30 } })).toBe(30);
    expect(TR.budgetSecOf({ baseGate: { timeoutSec: 0 } })).toBe(60);
    expect(TR.budgetSecOf({})).toBe(60);
  });
});

describe('failuresOf and classify', () => {
  it('a changed expected value: red, with the test name and its first assertion line', () => {
    const c = TR.classify({ status: 1, output: VITEST_RED });
    expect(c.result).toBe('red');
    expect(c.failures).toEqual([{ name: 'sum > adds two numbers', assertion: 'expected 3 to be 2 // Object.is equality' }]);
  });

  it('jest and node:test forms are read too', () => {
    expect(TR.failuresOf('  ● sum › adds\n\n    expect(received).toBe(expected)\n')[0]).toEqual({ name: 'sum > adds', assertion: 'expect(received).toBe(expected)' });
    expect(TR.failuresOf('not ok 1 - adds\n  error: \'Expected values to be strictly equal\'\n')[0].name).toBe('adds');
  });

  it('a FAIL line with a project label gives the test name, also when the label has a space in it', () => {
    for (const label of ['  unit  ', '  my unit  ', ' |my unit| ', ' '])
      expect(TR.failuresOf(` FAIL ${label}tests/sum.test.ts > sum > adds\nAssertionError: x\n`), label).toEqual([{ name: 'sum > adds', assertion: 'AssertionError: x' }]);
  });

  it('green is green; a load error, the budget and a command that cannot start are not run, never red', () => {
    expect(TR.classify({ status: 0, output: 'ok' })).toEqual({ result: 'green', reason: null, failures: [] });
    const load = TR.classify({ status: 1, output: ' FAIL  tests/sum.test.ts [ tests/sum.test.ts ]\nError: Failed to resolve import "./helper" from "tests/sum.test.ts".' });
    expect(load.result).toBe('not-run');
    expect(load.reason).toMatch(/cannot load: .*Failed to resolve import/);
    expect(TR.classify({ status: null, timedOut: true, output: '' })).toMatchObject({ result: 'not-run', reason: "stopped at the regression check's total limit of 60 s" });
    expect(TR.classify({ status: 127, output: 'sh: vitest: command not found' }).result).toBe('not-run');
    expect(TR.classify({ status: null, error: new Error('spawn ENOENT'), output: '' }).result).toBe('not-run');
  });

  it('red with no test name still names the first error line', () => {
    const c = TR.classify({ status: 1, output: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n3 !== 2\n' });
    expect(c.result).toBe('red');
    expect(c.failures[0]).toEqual({ name: null, assertion: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:' });
  });
});

describe('FRICTION-FLOW-1 (FR-177): a test time limit is no changed expectation', () => {
  const FAIL = (name: string, error: string) => [` FAIL  tests/a.test.ts > ${name}`, error, ''];
  const LIMIT = 'Error: Test timed out in 60000ms.';
  const out = (failed: number, ...blocks: string[][]) =>
    [`⎯⎯⎯⎯⎯⎯⎯ Failed Tests ${failed} ⎯⎯⎯⎯⎯⎯⎯`, '', ...blocks.flat(), ' Test Files  1 failed (1)', `      Tests  ${failed} failed | 3 passed (${failed + 3})`].join('\n');
  const ONE = out(1, FAIL('slow > one', LIMIT));
  const REAL = 'AssertionError: expected 3 to be 2 // Object.is equality';

  /** check() on one file whose runs give `outputs` in turn (null: exit 0); each run takes `sec`. */
  const check = (outputs: (string | null)[], sec = 1) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    let ms = 0;
    let runs = 0;
    const r = TR.check({
      root: '/repo', base: '/copies', mergeBase: 'mb', tip: 't', files: ['a.test.ts'], command: 'x {files}', now: () => ms,
      copies: { make: () => ({ ok: true, folder, name: 'copy-1' }), removeCopy: () => ({ removed: true }) },
      git: () => ({ status: 0, stdout: 'the base text' }),
      run: () => {
        const output = outputs[runs++];
        ms += sec * 1000;
        return output === null ? { status: 0, output: 'ok' } : { status: 1, output };
      },
    });
    return { r, runs, file: r.files[0] };
  };

  it('a base test that only times out, twice, is not run: no warning, no finding row, no extra reviewer', () => {
    const c = check([ONE, ONE]);
    expect(c.runs).toBe(2);
    expect(c.file).toMatchObject({ result: 'not-run', reason: 'only timed out (1 test), and the second run did not finish either: only timed out (1 test)', failures: [] });
    expect(TR.needsReviewer(c.r)).toBe(false);
    expect(TR.findingRow({ id: 'T-1', rec: c.r })).toBeNull();
    const lines = TR.receiveLines('T-1', c.r).join('\n');
    expect(lines).toContain('not run: a.test.ts (only timed out');
    expect(lines).not.toMatch(/WARNING|what the test expects changed/);
  });

  it('the second run decides when it finishes: green is tidying, a real failure is red', () => {
    expect(check([ONE, null]).file).toMatchObject({ result: 'green', reason: null });
    expect(check([ONE, out(1, FAIL('slow > one', REAL))]).file).toMatchObject({ result: 'red', failures: [{ name: 'slow > one', assertion: REAL }] });
  });

  it('no time left in the total limit: not run, and no second run', () => {
    const c = check([ONE, null], 60);
    expect(c.runs).toBe(1);
    expect(c.file).toMatchObject({ result: 'not-run', reason: "only timed out (1 test), and the regression check's total limit of 60 s left no time to run it again" });
  });

  it('jest and node:test time limits, a hook, and tests that share one error block count too', () => {
    const jest = ['  ● slow › one', '', '    thrown: "Exceeded timeout of 5000 ms for a test.', '', 'Tests:       1 failed, 2 passed, 3 total'].join('\n');
    const node = ['✖ slow one (100.5ms)', "  'test timed out after 100ms'", 'ℹ fail 1'].join('\n');
    const shared = out(2, [' FAIL  tests/a.test.ts > slow > one'], FAIL('slow > two', LIMIT));
    // A run with test projects, as this repo's own: the project's name stands before the file.
    const project = ONE.replace('FAIL  tests', 'FAIL   unit  tests');
    for (const output of [jest, node, shared, project, out(1, FAIL('slow > one', 'Error: Hook timed out in 60000ms.'))]) expect(TR.classify({ status: 1, output }).result).toBe('not-run');
  });

  it('anything else beside the time-out stays red, and only the real failure is named', () => {
    const both = TR.classify({ status: 1, output: out(2, FAIL('slow > one', LIMIT), FAIL('sum > adds', REAL)) });
    expect(both).toMatchObject({ result: 'red', failures: [{ name: 'sum > adds', assertion: REAL }] });
    expect(both.failures).toHaveLength(1);
    // More failed tests than names read, a cut output with no count, an unhandled error, the words in an assertion.
    const cut = [...Array(TR.TAIL_LINES).fill('noise'), ...FAIL('slow > one', LIMIT)].join('\n');
    const unhandled = `${ONE}\n⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯\nTypeError: x is not a function\n⎯⎯⎯⎯⎯⎯⎯⎯`;
    for (const output of [out(2, FAIL('slow > one', LIMIT)), cut, unhandled, out(1, FAIL('slow > one', `AssertionError: expected '${LIMIT}' to be ''`))])
      expect(TR.classify({ status: 1, output }).result).toBe('red');
  });

  it('a timeout is never green, and the changed test itself keeps asking for its Test changes line', () => {
    for (const status of [1, null]) expect(TR.classify({ status, output: ONE }).result).not.toBe('green');
    expect(TR.packageSection(check([ONE, ONE]).r).join('\n')).toMatch(/- `a\.test\.ts`: `only timed out .*No Test changes line in the report: ask for it/);
  });
});

describe('explained', () => {
  it('a Test changes line or a list item under a Test changes heading names the file', () => {
    expect(TR.explained('tests/sum.test.ts', 'Test changes: tests/sum.test.ts | sum now counts the carry')).toBe(true);
    expect(TR.explained('tests/sum.test.ts', '- Test changes: sum.test.ts | new rule')).toBe(true);
    expect(TR.explained('tests/sum.test.ts', '## Test changes\n\n- tests/sum.test.ts: the expected value follows the new rule\n')).toBe(true);
    expect(TR.explained('tests/sum.test.ts', '## Assumptions\n\n- tests/sum.test.ts: changed\n')).toBe(false);
    expect(TR.explained('tests/sum.test.ts', 'Test changes: tests/other.test.ts | x')).toBe(false);
    expect(TR.explained('tests/sum.test.ts', null)).toBe(false);
  });
});

const rec = (files: object[], extra = {}) => ({ at: 'now', tip: 'abc', command: 'npx vitest run {files}', files, skipped: [], error: null, removed: true, ...extra });
const RED = { path: 'tests/sum.test.ts', result: 'red', reason: null, failures: [{ name: 'sum > adds', assertion: 'expected 3 to be 2' }], explained: false };
const GREEN = { path: 'tests/tidy.test.ts', result: 'green', reason: null, failures: [], explained: false };

describe('receiveLines, packageSection, findingRow, needsReviewer', () => {
  it('a red old test: the warning with the name and assertion, a Regression section, a finding row and reviewer-tests', () => {
    const r = rec([RED]);
    const lines = TR.receiveLines('T-1', r);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^WARNING regression T-1: the base version of tests\/sum\.test\.ts fails on the delivered code/);
    expect(lines[0]).toContain('sum > adds: expected 3 to be 2');
    expect(lines[0]).toContain('reviewer-tests is added');
    const section = TR.packageSection(r);
    expect(section).toContain('## Regression');
    expect(section.join('\n')).toContain('`tests/sum.test.ts` (no Test changes line in the report)');
    expect(TR.findingRow({ id: 'T-1', rec: r })).toMatchObject({
      caught_by: 'test-weakening',
      severity: 'M',
      files: ['tests/sum.test.ts'],
      task: 'T-1',
      rule_hints: { event: 'test-weakening' },
    });
    expect(TR.findingRow({ id: 'T-1', rec: r }).excerpt).toMatch(/^regression: /);
    expect(TR.needsReviewer(r)).toBe(true);
    expect(TR.needsReviewer(rec([{ ...RED, explained: true }]))).toBe(false);
    expect(TR.receiveLines('T-1', rec([{ ...RED, explained: true }]))[0]).toContain('has a Test changes line');
  });

  it('a tidy-only change: one INFO line, no section, no row', () => {
    const r = rec([GREEN]);
    expect(TR.receiveLines('T-1', r)).toEqual([
      'INFO regression T-1: the base version of tests/tidy.test.ts passes on the delivered code, so the change to it is tidying.',
    ]);
    expect(TR.packageSection(r)).toEqual([]);
    expect(TR.findingRow({ id: 'T-1', rec: r })).toBeNull();
    expect(TR.needsReviewer(r)).toBe(false);
  });

  it('no modified test file prints nothing; not run is one INFO line, never a warning', () => {
    expect(TR.receiveLines('T-1', rec([]))).toEqual([]);
    expect(TR.receiveLines('T-1', null)).toEqual([]);
    const lines = TR.receiveLines('T-1', rec([{ path: 'a.test.ts', result: 'not-run', reason: 'the old file cannot load: x', failures: [], explained: false }]));
    expect(lines).toEqual(['INFO regression T-1: not run: a.test.ts (the old file cannot load: x).']);
  });

  // KS-S35 (example-RV33 security L2): names and assertion lines come from output the track controls.
  it('track-controlled failure text: escapes and control characters are dropped, markdown stays text in an inline code span', () => {
    const out = [' FAIL  tests/x.test.ts > evil \u001b]8;;http://x.invalid\u0007[click](http://x.invalid)\u001b]8;;\u0007 <img src=x>', '→ expected `a` to be ‮b\u0007'].join('\n');
    const failures = TR.failuresOf(out);
    expect(failures).toHaveLength(1);
    expect(failures[0].name).not.toMatch(/[\u0000-\u001f‮]/);
    expect(failures[0].assertion).not.toMatch(/[\u0000-\u001f‮]/);
    const section = TR.packageSection(rec([{ ...RED, failures }])).join('\n');
    expect(section).toContain("  - `evil [click](http://x.invalid) <img src=x>: expected 'a' to be b`");
  });
});

describe('check with a fake copy, git and runner', () => {
  const fakeCopies = (folder: string, removed: string[]) => ({
    make: () => ({ ok: true, folder, name: 'copy-1' }),
    linkShared: () => ({ ok: true, made: [] }),
    removeCopy: ({ name }: { name: string }) => {
      removed.push(name);
      return { removed: true };
    },
  });

  it('writes the base text in the copy, runs each file alone, and removes the copy', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    fs.mkdirSync(path.join(folder, 'tests'));
    const removed: string[] = [];
    const ran: string[] = [];
    const r = TR.check({
      root: '/repo',
      base: '/copies',
      mergeBase: 'mb1',
      tip: 'tip1',
      files: ['tests/sum.test.ts', 'tests/tidy.test.ts'],
      command: 'npx vitest run {files}',
      budgetSec: 60,
      report: 'Test changes: tests/sum.test.ts | the carry rule',
      copies: fakeCopies(folder, removed),
      git: (args: string[]) => ({ status: 0, stdout: `// base of ${args[1]}\n` }),
      run: (command: string, o: { cwd: string }) => {
        ran.push(command);
        expect(o.cwd).toBe(folder);
        return command.includes('sum') ? { status: 1, output: VITEST_RED } : { status: 0, output: 'ok' };
      },
    });
    expect(ran).toEqual(['npx vitest run "tests/sum.test.ts"', 'npx vitest run "tests/tidy.test.ts"']);
    expect(fs.readFileSync(path.join(folder, 'tests', 'sum.test.ts'), 'utf8')).toBe('// base of mb1:tests/sum.test.ts\n');
    expect(r.files.map((f: { result: string }) => f.result)).toEqual(['red', 'green']);
    expect(r.files[0].explained).toBe(true);
    expect(removed).toEqual(['copy-1']);
    expect(r.removed).toBe(true);
  });

  // KS-S35 (example-RV33 security L1): a test file that is a symlink in the copy is never written through.
  // skip-ok: Windows without the symlink right cannot make the link
  it.skipIf(!CAN_LINK)('a symlinked test file in the copy is not run, and the link target is left alone', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    fs.mkdirSync(path.join(folder, 'tests'));
    const outside = path.join(folder, 'outside.txt');
    fs.writeFileSync(outside, 'keep\n');
    fs.symlinkSync(outside, path.join(folder, 'tests', 'link.test.ts'), 'file');
    const ran: string[] = [];
    const r = TR.check({
      root: '/repo',
      base: '/copies',
      mergeBase: 'mb1',
      tip: 'tip1',
      files: ['tests/link.test.ts'],
      command: 'npx vitest run {files}',
      copies: fakeCopies(folder, []),
      git: () => ({ status: 0, stdout: 'overwritten\n' }),
      run: (command: string) => {
        ran.push(command);
        return { status: 0, output: 'ok' };
      },
    });
    expect(ran).toEqual([]);
    expect(r.files[0]).toMatchObject({ result: 'not-run', reason: 'the file is a symlink in the delivered code' });
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep\n');
  });

  // example-RV34 L3: the file symlink above needs developer mode or admin on Windows, so it skips there. A directory
  // junction needs neither (and is a plain directory symlink on POSIX), and lstat calls it a link too, so the isLink
  // guard is verified on every machine: the base text is never written through it.
  it('a test file that is a junction (a link any user can make) is not run, and the folder it points to is left alone', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    fs.mkdirSync(path.join(folder, 'tests'));
    const outside = path.join(folder, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(folder, 'tests', 'link.test.ts'), 'junction');
    const ran: string[] = [];
    const r = TR.check({
      root: '/repo',
      base: '/copies',
      mergeBase: 'mb1',
      tip: 'tip1',
      files: ['tests/link.test.ts'],
      command: 'npx vitest run {files}',
      copies: fakeCopies(folder, []),
      git: () => ({ status: 0, stdout: 'overwritten\n' }),
      run: (command: string) => {
        ran.push(command);
        return { status: 0, output: 'ok' };
      },
    });
    expect(ran).toEqual([]);
    expect(r.files[0]).toMatchObject({ result: 'not-run', reason: 'the file is a symlink in the delivered code' });
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  // The fixture repo: a track changes sum() to add one more and the test's expected value from 2 to 3 to match
  // (behaviour changed), tidies another test (a comment only), and edits a third test whose helper it deleted (the old
  // file cannot load). The copy holds the tip's files; the runner loads a test file in this process (vm, no child
  // process) with a require that reads the copy, as `node <file>` would.
  it('fixture repo: a changed expected value goes red, a tidy change stays green, a removed helper is not run', () => {
    const base: Record<string, string> = {
      'sum.js': 'module.exports = (a, b) => a + b;\n',
      'double.js': 'module.exports = (a) => a * 2;\n',
      'helper.js': 'module.exports = { two: 2 };\n',
      'sum.test.js': "const assert = require('node:assert');\nconst sum = require('./sum.js');\nassert.strictEqual(sum(1, 1), 2);\n",
      'tidy.test.js': "const assert = require('node:assert');\nconst double = require('./double.js');\nassert.strictEqual(double(2), 4);\n",
      'loads.test.js': "const assert = require('node:assert');\nconst { two } = require('./helper.js');\nassert.strictEqual(two, 2);\n",
    };
    const tip: Record<string, string> = {
      'sum.js': 'module.exports = (a, b) => a + b + 1;\n',
      'double.js': base['double.js'],
      'sum.test.js': "const assert = require('node:assert');\nconst sum = require('./sum.js');\nassert.strictEqual(sum(1, 1), 3);\n",
      'tidy.test.js': `// doubles a number\n${base['tidy.test.js']}`,
      'loads.test.js': "const assert = require('node:assert');\nassert.strictEqual(1 + 1, 2);\n",
    };
    const nameStatus = Object.keys({ ...base, ...tip })
      .map((p) => `${!(p in base) ? 'A' : !(p in tip) ? 'D' : base[p] === tip[p] ? '' : 'M'}\t${p}`)
      .filter((l) => !l.startsWith('\t'))
      .join('\n');
    const { files } = TR.pickModified(nameStatus);
    expect(files.sort()).toEqual(['loads.test.js', 'sum.test.js', 'tidy.test.js']);
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-fx-'));
    dirs.push(folder);
    const removed: string[] = [];
    const copies = {
      make: () => {
        for (const [p, text] of Object.entries(tip)) fs.writeFileSync(path.join(folder, p), text);
        return { ok: true, folder, name: 'copy-fx' };
      },
      linkShared: () => ({ ok: true, made: [] }),
      removeCopy: ({ name }: { name: string }) => {
        removed.push(name);
        return { removed: true };
      },
    };
    const run = (command: string, o: { cwd: string }) => {
      const file = /"([^"]+)"/.exec(command)![1];
      const load = (rel: string): unknown => {
        const p = path.join(o.cwd, rel);
        if (!fs.existsSync(p)) throw Object.assign(new Error(`Cannot find module '${rel}'`), { code: 'MODULE_NOT_FOUND' });
        const mod = { exports: {} as unknown };
        const req = (x: string) => (x === 'node:assert' ? assert : load(x.replace(/^\.\//, '')));
        vm.compileFunction(fs.readFileSync(p, 'utf8'), ['require', 'module'])(req, mod);
        return mod.exports;
      };
      try {
        load(file);
        return { status: 0, output: '' };
      } catch (e) {
        const err = e as Error & { code?: string };
        const head = err.code === 'ERR_ASSERTION' ? `AssertionError [ERR_ASSERTION]: ${err.message.split('\n')[0]}` : `Error: ${err.message}`;
        return { status: 1, output: `${head}\n    at ${file}:3:8\n` };
      }
    };
    const rec = TR.check({
      root: '/repo',
      base: '/copies',
      mergeBase: 'mb',
      tip: 'tip',
      files,
      command: 'node {files}',
      budgetSec: 60,
      report: 'RESULT status=DONE\n',
      copies,
      git: (args: string[]) => {
        const p = args[1].replace(/^mb:/, '');
        return p in base ? { status: 0, stdout: base[p] } : { status: 128, stdout: '' };
      },
      run,
    });
    const by = Object.fromEntries(rec.files.map((x: { path: string }) => [x.path, x]));
    expect(by['sum.test.js'].result).toBe('red');
    expect(by['sum.test.js'].failures[0].assertion).toMatch(/^AssertionError \[ERR_ASSERTION\]: Expected values to be strictly equal/);
    expect(by['tidy.test.js'].result).toBe('green');
    expect(by['loads.test.js'].result).toBe('not-run');
    expect(by['loads.test.js'].reason).toMatch(/cannot load: .*Cannot find module/);
    expect(removed).toEqual(['copy-fx']);
    const lines = TR.receiveLines('T-1', rec);
    expect(lines.filter((l: string) => l.startsWith('WARNING regression T-1'))).toHaveLength(1);
    expect(lines.find((l: string) => l.startsWith('WARNING'))).toContain('sum.test.js');
    expect(lines.filter((l: string) => l.startsWith('INFO regression T-1: the base version of tidy.test.js passes'))).toHaveLength(1);
    expect(lines.find((l: string) => l.includes('not run: loads.test.js'))).toBeTruthy();
    expect(TR.packageSection(rec)).toContain('## Regression');
    expect(TR.findingRow({ id: 'T-1', rec })).toMatchObject({ caught_by: 'test-weakening', files: ['sum.test.js'] });
    expect(TR.needsReviewer(rec)).toBe(true);
  });

  it('no command: every file is not run with the reason, and no copy is made', () => {
    let made = 0;
    const r = TR.check({
      root: '/repo', base: '/copies', mergeBase: 'mb', tip: 't', files: ['a.test.ts'], command: null,
      copies: { make: () => { made += 1; return { ok: false, error: 'x' }; } },
    });
    expect(made).toBe(0);
    expect(r.files).toEqual([{ path: 'a.test.ts', result: 'not-run', reason: 'no test command for named files (tests.runFiles)', failures: [], explained: false }]);
  });

  it('the copy gets the check\'s own limit, and a copy stopped at it leaves every file not run', () => {
    const got: number[] = [];
    const copies = { make: (x: { timeoutMs: number }) => { got.push(x.timeoutMs); return { ok: false, error: 'git worktree add failed (ETIMEDOUT)' }; } };
    const r = TR.check({ root: '/repo', base: '/copies', mergeBase: 'mb', tip: 't', files: ['a.test.ts'], command: 'x {files}', budgetSec: 7, copies });
    expect(got).toEqual([7000]);
    expect(r.files[0]).toMatchObject({ result: 'not-run', reason: 'the temporary copy could not be made: git worktree add failed (ETIMEDOUT)' });
  });

  it('over the file cap: the rest are skipped with the reason; a spent budget is not run', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    let t = 0;
    const r = TR.check({
      root: '/repo', base: '/copies', mergeBase: 'mb', tip: 't', files: ['a.test.ts', 'b.test.ts', 'c.test.ts'], command: 'x {files}',
      maxFiles: 2, budgetSec: 1, copies: fakeCopies(folder, []), git: () => ({ status: 0, stdout: '' }),
      now: () => (t += 600),
      run: () => ({ status: 0, output: '' }),
    });
    expect(r.skipped).toEqual([{ path: 'c.test.ts', reason: 'over the cap of 2 files', explained: false }]);
    expect(r.files[0].result).toBe('green');
    expect(r.files[1]).toMatchObject({ result: 'not-run', reason: "not started: the regression check's total limit of 1 s was used up" });
  });

  // RECEIVE-REGRESS-FAST-1: receive stood for minutes on the old version of slow test files. A fake clock and runner:
  // `takes` is how long each file's run would last; the runner stops at the time it is given, as treeRun.js does.
  const timed = (o: { files: string[]; takes?: Record<string, number>; measured?: Record<string, number>; copySec?: number; budgetSec?: number; maxFiles?: number; report?: string }) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    let ms = 0;
    let copies = 0;
    const ran: string[] = [];
    const r = TR.check({
      root: '/repo', base: '/copies', mergeBase: 'mb', tip: 't', files: o.files, command: 'x {files}', budgetSec: o.budgetSec, maxFiles: o.maxFiles, report: o.report,
      measured: o.measured ? new Map(Object.entries(o.measured)) : null,
      copies: { ...fakeCopies(folder, []), make: () => ((copies += 1), (ms += (o.copySec ?? 0) * 1000), { ok: true, folder, name: 'copy-1' }) },
      git: () => ({ status: 0, stdout: '' }),
      now: () => ms,
      run: (command: string, x: { timeoutMs: number }) => {
        const p = /"([^"]+)"/.exec(command)![1];
        ran.push(p);
        const need = (o.takes?.[p] ?? 1) * 1000;
        ms += Math.min(need, x.timeoutMs);
        return need > x.timeoutMs ? { status: null, timedOut: true, output: '' } : { status: 0, output: 'ok' };
      },
    });
    const by = Object.fromEntries(r.files.map((f: { path: string }) => [f.path, f]));
    return { r, by, ran, copies, sec: ms / 1000 };
  };

  it('a total limit of 60 s for the copy and every file together: the file it cuts and the ones after are not run, never green', () => {
    const t = timed({ files: ['a.test.ts', 'slow.test.ts', 'z.test.ts'], takes: { 'slow.test.ts': 500 }, copySec: 10 });
    expect(t.sec).toBe(60);
    expect(t.ran).toEqual(['a.test.ts', 'slow.test.ts']);
    expect(t.by['a.test.ts'].result).toBe('green');
    expect(t.by['slow.test.ts']).toMatchObject({ result: 'not-run', reason: "stopped at the regression check's total limit of 60 s" });
    expect(t.by['z.test.ts']).toMatchObject({ result: 'not-run', reason: "not started: the regression check's total limit of 60 s was used up" });
    const lines = TR.receiveLines('T-1', t.r);
    expect(lines.find((l: string) => l.includes('passes on the delivered code'))).not.toMatch(/slow\.test\.ts|z\.test\.ts/);
    expect(lines.find((l: string) => l.includes('not run: slow.test.ts (stopped at'))).toBeTruthy();
  });

  it('a file measured over the limit is not started and named with its time; alone, no copy is made', () => {
    const t = timed({ files: ['slow.test.ts', 'quick.test.ts'], measured: { 'slow.test.ts': 155.8, 'quick.test.ts': 2 } });
    expect(t.ran).toEqual(['quick.test.ts']);
    expect(t.by['slow.test.ts']).toMatchObject({ result: 'not-run', reason: "not started: measured at 155.8 s, over the regression check's limit of 60 s" });
    expect(TR.receiveLines('T-1', t.r).join('\n')).toContain('not run: slow.test.ts (not started: measured at 155.8 s');
    const alone = timed({ files: ['slow.test.ts'], measured: { 'slow.test.ts': 61 } });
    expect(alone.copies).toBe(0);
    expect(alone.sec).toBe(0);
    expect(alone.by['slow.test.ts'].result).toBe('not-run');
    // Exactly at the limit still runs.
    expect(timed({ files: ['edge.test.ts'], measured: { 'edge.test.ts': 60 } }).ran).toEqual(['edge.test.ts']);
  });

  it('the quickest measured files run first, a slow one takes no place under the file cap, and one that no longer fits is not started', () => {
    const t = timed({
      files: ['slow.test.ts', 'unknown.test.ts', 'mid.test.ts', 'quick.test.ts'],
      measured: { 'slow.test.ts': 300, 'mid.test.ts': 50, 'quick.test.ts': 2 },
      takes: { 'quick.test.ts': 20 },
      maxFiles: 3,
    });
    expect(t.r.skipped).toEqual([]);
    expect(t.ran).toEqual(['quick.test.ts', 'unknown.test.ts']);
    expect(t.by['mid.test.ts']).toMatchObject({ result: 'not-run', reason: "not started: measured at 50 s, and 40 s of the regression check's limit of 60 s was left" });
  });

  it('a check that throws part way names every file left as not run', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    const r = TR.check({
      root: '/repo', base: '/copies', mergeBase: 'mb', tip: 't', files: ['a.test.ts', 'b.test.ts'], command: 'x {files}', copies: fakeCopies(folder, []),
      git: () => { throw new Error('git is gone'); },
      run: () => ({ status: 0, output: '' }),
    });
    expect(r.files.map((f: { path: string; result: string; reason: string }) => [f.path, f.result, f.reason])).toEqual([
      ['a.test.ts', 'not-run', 'the check stopped (git is gone)'],
      ['b.test.ts', 'not-run', 'the check stopped (git is gone)'],
    ]);
  });

  it('the review package names each file that was not run, with the reason, and asks for its Test changes line', () => {
    const t = timed({
      files: ['slow.test.ts', 'told.test.ts', 'a.test.ts', 'b.test.ts'],
      measured: { 'slow.test.ts': 155.8, 'told.test.ts': 90, 'a.test.ts': 1 },
      maxFiles: 1,
      report: 'Test changes: told.test.ts | the new rule',
    });
    const text = TR.packageSection(t.r).join('\n');
    expect(text).toContain('## Regression');
    expect(text).not.toContain('fails on the delivered code');
    expect(text).toContain("- `slow.test.ts`: `not started: measured at 155.8 s, over the regression check's limit of 60 s`. No Test changes line in the report: ask for it (`Test changes: slow.test.ts | <why>`).");
    expect(text).toContain("- `told.test.ts`: `not started: measured at 90 s, over the regression check's limit of 60 s`. The report has a Test changes line: check it against the diff.");
    expect(text).toContain('- `b.test.ts`: `over the cap of 1 files`. No Test changes line in the report: ask for it');
    expect(text).not.toMatch(/tidying.*(?:slow|told|b)\.test\.ts/);
    // Beside a red file: one heading, both lists.
    const both = TR.packageSection(rec([RED, { path: 'a.test.ts', result: 'not-run', reason: 'x', failures: [], explained: false }]));
    expect(both.filter((l: string) => l === '## Regression')).toHaveLength(1);
    expect(both.join('\n')).toMatch(/`tests\/sum\.test\.ts`[\s\S]*- `a\.test\.ts`: `x`/);
  });
});

describe('the warm-up read of a new copy', () => {
  const withWarm = (o: object) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rg-'));
    dirs.push(folder);
    const steps: string[] = [];
    let ms = 0;
    const r = TR.check({
      root: '/repo', base: '/copies', mergeBase: 'mb', tip: 't', files: ['a.test.ts'], command: 'x {files}',
      copies: { make: () => ({ ok: true, folder, name: 'copy-1' }), linkShared: () => ({ ok: true }), removeCopy: () => ({ removed: true }) },
      git: () => ({ status: 0, stdout: '' }),
      now: () => ms,
      warm: (x: { folder: string; timeoutMs: number }) => {
        steps.push(`warm ${x.folder === folder} ${x.timeoutMs}`);
        ms += 5000;
        return { error: null };
      },
      run: (_c: string, x: { timeoutMs: number }) => (steps.push(`run ${x.timeoutMs}`), { status: 0, output: '' }),
      ...o,
    });
    return { r, steps };
  };

  it('runs once in the copy before the first file, inside the total limit and at most 15 s', () => {
    expect(withWarm({ files: ['a.test.ts', 'b.test.ts'] }).steps).toEqual(['warm true 15000', 'run 55000', 'run 55000']);
    expect(withWarm({ budgetSec: 8 }).steps).toEqual(['warm true 8000', 'run 3000']);
    expect(withWarm({ measured: new Map([['a.test.ts', 90]]) }).steps).toEqual([]);
  });

  it('a failed warm-up is one INFO line and the files still run', () => {
    const { r, steps } = withWarm({ warm: () => ({ error: 'spawn ETIMEDOUT' }) });
    expect(steps).toEqual(['run 60000']);
    expect(r.files[0].result).toBe('green');
    expect(TR.receiveLines('T-1', r)).toContain('INFO regression T-1: the warm-up read of the copy did not finish (spawn ETIMEDOUT); the first file may start slowly.');
  });

  it('warmCopy hands the tracked test files to one child, never a symlink or another file', () => {
    const calls: { input: string; cwd: string; timeout: number }[] = [];
    const listed = ['100644 aa 0\ttests/a.test.ts', '120000 bb 0\ttests/link.test.ts', '100644 cc 0\tsrc/a.ts', '100644 dd 0\ttests/helper.ts', ''].join('\0');
    const o = { folder: '/copy', timeoutMs: 900, git: () => ({ status: 0, stdout: listed }) };
    expect(TR.warmCopy({ ...o, spawn: (_n: string, _a: string[], x: { input: string; cwd: string; timeout: number }) => (calls.push(x), { status: 0 }) })).toEqual({ error: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ input: '["tests/a.test.ts"]', cwd: '/copy', timeout: 900 });
    expect(TR.warmCopy({ ...o, spawn: () => ({ status: null, error: new Error('spawn ETIMEDOUT') }) })).toEqual({ error: 'spawn ETIMEDOUT' });
    expect(TR.warmCopy({ ...o, spawn: () => ({ status: 1 }) })).toEqual({ error: 'exit 1' });
    expect(TR.warmCopy({ ...o, git: () => ({ status: 128, stdout: '' }), spawn: () => { throw new Error('not started'); } })).toEqual({ error: 'the test files could not be listed' });
  });
});

describe('measuredTimes (the times the E2E-GROWTH line reads)', () => {
  const read = (o: object) => TR.measuredTimes({ root: '/main', files: ['a.test.ts', 'b.test.ts'], exists: () => true, ...o });

  it('asks the main tree for the files and keeps the ones with a time', () => {
    const calls: { args: string[]; cwd: string }[] = [];
    const r = read({
      spawn: (_node: string, args: string[], o: { cwd: string }) => {
        calls.push({ args, cwd: o.cwd });
        return { status: 0, stdout: '[["a.test.ts",155.8],["b.test.ts",null]]\n', stderr: '' };
      },
    });
    expect([...r.times]).toEqual([['a.test.ts', 155.8]]);
    expect(r.error).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].cwd).toBe('/main');
    expect(calls[0].args.slice(-2)).toEqual(['a.test.ts', 'b.test.ts']);
  });

  it('a project without the scripts has no times and starts nothing; a failed read says why, with no times', () => {
    let started = 0;
    expect(read({ exists: () => false, spawn: () => ((started += 1), {}) })).toEqual({ times: new Map(), error: null });
    expect(started).toBe(0);
    expect(read({ spawn: () => ({ status: 1, stdout: '', stderr: 'node:internal\nSyntaxError: bad\n' }) })).toEqual({ times: new Map(), error: 'SyntaxError: bad' });
    expect(read({ spawn: () => ({ status: null, stdout: '', stderr: '', error: new Error('spawn ETIMEDOUT') }) })).toEqual({ times: new Map(), error: 'spawn ETIMEDOUT' });
    expect(read({ spawn: () => ({ status: 0, stdout: 'not json', stderr: '' }) }).error).toBeTruthy();
  });
});
