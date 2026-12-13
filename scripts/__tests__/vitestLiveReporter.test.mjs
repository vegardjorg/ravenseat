// LOG-FULL-1 (owner 13.12): the live failure log of the full run (scripts/vitest-live-reporter.mjs). A failed test is in
// the log the moment vitest reports it, long before the run ends; an unhandled error with its stack and test file; a
// test over 60 s; and every 60 s the files still running. Driven through the reporter hooks with a fake clock.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import LiveReporter from '../vitest-live-reporter.mjs';

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup({ unhandled = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-live-'));
  dirs.push(dir);
  const file = path.join(dir, 'gate-logs', 'run-live.log');
  let t = 1_000_000;
  const ticks = [];
  const timers = { setInterval: (fn) => (ticks.push(fn), { unref() {} }), clearInterval: () => ticks.splice(0) };
  const rep = new LiveReporter({ file, now: () => t, timers, beatMs: 60_000, pollMs: 5_000 });
  const root = dir;
  rep.onInit({ config: { root }, state: { getUnhandledErrors: () => unhandled } });
  return {
    rep,
    root,
    read: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''),
    advance(ms) {
      t += ms;
      for (const fn of ticks) fn();
    },
    mod: (rel) => ({ moduleId: path.join(root, rel), errors: () => [] }),
  };
}

const testCase = (mod, name, state, extra = {}) => ({
  module: mod,
  fullName: name,
  result: () => ({ state, errors: extra.errors ?? [] }),
  diagnostic: () => ({ duration: extra.duration ?? 5 }),
});

describe('the live failure log', () => {
  it('A1: a failed test is in the log at once, before the run ends (red first)', () => {
    const s = setup();
    const m = s.mod('tests/a.test.ts');
    s.rep.onTestModuleStart(m);
    s.rep.onTestCaseResult(testCase(m, 'suite > passes', 'passed'));
    s.rep.onTestCaseResult(testCase(m, 'suite > breaks', 'failed', { errors: [{ name: 'AssertionError', message: 'expected 1 to be 2\n  more' }] }));
    // No onTestRunEnd yet: the line is already there.
    const log = s.read();
    expect(log).toMatch(/^START /);
    expect(log).toContain('FAIL tests/a.test.ts > suite > breaks | AssertionError: expected 1 to be 2');
    expect(log).not.toContain('passes');
  });

  it('P1-1: a secret in a failure message or a stack never reaches the log in clear text (the gate logs redact, red first)', () => {
    const token = ['Bear', 'er ', 'abcdefghij', '0123456789', 'klmnop'].join('');
    const errs = [];
    const s = setup({ unhandled: errs });
    const m = s.mod('tests/a.test.ts');
    s.rep.onTestCaseResult(testCase(m, 'suite > leaks', 'failed', { errors: [{ name: 'Error', message: `auth failed: ${token}` }] }));
    errs.push({ type: 'Unhandled Rejection', message: `boom ${token}`, stack: `Error: boom\n    at call (headers: Authorization: ${token})` });
    s.rep.onTestRunEnd([], errs, 'failed');
    const log = s.read();
    expect(log).not.toContain('abcdefghij0123456789');
    expect(log).toContain('FAIL tests/a.test.ts > suite > leaks | auth failed: Bearer [REDACTED:bearer]');
    expect(log.match(/\[REDACTED:bearer\]/g)).toHaveLength(3);
  });

  it('A2: an unhandled error is logged with its stack and test file, an RPC timeout marked vitest-rpc', () => {
    const errs = [];
    const s = setup({ unhandled: errs });
    errs.push({ type: 'Unhandled Rejection', name: 'TypeError', message: 'x is undefined', stack: 'TypeError: x is undefined\n    at f (tests/b.test.ts:3:1)', VITEST_TEST_PATH: path.join(s.root, 'tests', 'b.test.ts'), VITEST_TEST_NAME: 'b > it' });
    s.advance(5_000);
    errs.push({ type: 'Unhandled Rejection', message: '[vitest-worker]: Timeout calling "onTaskUpdate"', stack: 'Error: [vitest-worker]: Timeout calling "onTaskUpdate"\n    at onTimeoutError (rpc.js:53:10)' });
    s.rep.onTestRunEnd([], errs, 'failed');
    const log = s.read();
    expect(log).toContain('UNHANDLED tests/b.test.ts Unhandled Rejection: TypeError: x is undefined');
    expect(log).toContain('    latest test: b > it');
    expect(log).toContain('    at f (tests/b.test.ts:3:1)');
    expect(log).toContain('UNHANDLED unknown vitest-rpc Unhandled Rejection: [vitest-worker]: Timeout calling "onTaskUpdate"');
    // each error once
    expect(log.match(/UNHANDLED tests\/b/g)).toHaveLength(1);
    expect(log).toMatch(/END .* failed tests 0, unhandled 2/);
  });

  it('A4: every 60 s the files still running; a test over 60 s is a SLOW line', () => {
    const s = setup();
    const a = s.mod('tests/a.test.ts');
    const b = s.mod('tests/b.test.ts');
    s.rep.onTestModuleStart(a);
    s.rep.onTestModuleStart(b);
    s.advance(30_000);
    expect(s.read()).not.toContain('RUNNING');
    s.advance(30_000);
    expect(s.read()).toContain('RUNNING 2 file(s): tests/a.test.ts (60 s), tests/b.test.ts (60 s)');
    s.rep.onTestCaseResult(testCase(a, 'slow one', 'passed', { duration: 75_000 }));
    s.rep.onTestModuleEnd(a);
    s.advance(60_000);
    expect(s.read()).toContain('SLOW tests/a.test.ts > slow one 75 s');
    expect(s.read()).toContain('RUNNING 1 file(s): tests/b.test.ts (120 s)');
  });

  it('a file-level error is a FAIL line; without a file name the reporter writes nothing', () => {
    const s = setup();
    s.rep.onTestModuleEnd({ moduleId: path.join(s.root, 'tests', 'c.test.ts'), errors: () => [{ message: 'Cannot find module x' }] });
    expect(s.read()).toContain('FAIL tests/c.test.ts (file) | Cannot find module x');
    const quiet = new LiveReporter({ file: null });
    quiet.onInit({ state: { getUnhandledErrors: () => [] } });
    quiet.onTestCaseResult(testCase({ moduleId: 'x' }, 'n', 'failed'));
    expect(quiet.timer).toBeNull();
  });
});
