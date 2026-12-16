// =============================================================
// roundCause.test.ts: the fix-round cause of lib/roundCause.js inferCause for a red check (BATCH-LOCK-1, FR-106).
// A failed test in the tail is gate-red, also when the record has no exit code, timed out or names an
// environment error; only a red check without a failed test can be gate-infra.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RC = require('../../../../plugin/scripts/orchestrator/lib/roundCause.js');

const cause = (gateCheck: Record<string, unknown>) => RC.inferCause({ reason: 'fix', gateCheck }).cause;
const ASSERT = 'AssertionError: expected 1 to be 2';

describe('inferCause: a failed test is gate-red', () => {
  it('an AssertionError with exit 1', () => {
    const r = RC.inferCause({ reason: 'fix', gateCheck: { exit: 1, tail: [ASSERT] } });
    expect(r).toEqual({ cause: 'gate-red', why: 'the quick gates was red: a failed test' });
  });
  it('the same with no exit code (the merged-tree gate record of BATCH-S20)', () => {
    expect(cause({ exit: null, tail: [ASSERT] })).toBe('gate-red');
    expect(cause({ tail: [ASSERT] })).toBe('gate-red');
  });
  it('the same when the run timed out', () => {
    expect(cause({ exit: 1, timed_out: true, tail: [ASSERT] })).toBe('gate-red');
    expect(RC.inferCause({ reason: 'fix', doneCheck: { exit: 1, timedOut: true, tail: [ASSERT] } }).cause).toBe('gate-red');
  });
  it('the same with an environment word in the tail too', () => {
    expect(cause({ exit: 1, tail: ['EPERM: operation not permitted, unlink x', ASSERT] })).toBe('gate-red');
  });
  it('a vitest FAIL line or an expected ... to ... message without the word AssertionError', () => {
    expect(cause({ exit: null, tail: [' FAIL  tests/a.test.ts > merges once'] })).toBe('gate-red');
    expect(cause({ exit: null, tail: ['  expected [ 1 ] to deeply equal [ 2 ]'] })).toBe('gate-red');
  });
});

describe('inferCause: gate-infra stays for the environment', () => {
  it('a tail with only ETIMEDOUT and no failed test', () => {
    expect(cause({ exit: 1, tail: ['Error: connect ETIMEDOUT 127.0.0.1:443'] })).toBe('gate-infra');
  });
  it('a timed-out run with no tail', () => {
    expect(cause({ exit: null, timed_out: true, tail: [] })).toBe('gate-infra');
    expect(cause({ exit: 1, timed_out: true })).toBe('gate-infra');
  });
  it('a plain red check without a test failure or an environment word is gate-red as before', () => {
    expect(cause({ exit: 1, tail: ['lint: 3 problems'] })).toBe('gate-red');
  });
  it('testFailure reads only the tail', () => {
    expect(RC.testFailure(null)).toBe(false);
    expect(RC.testFailure({ tail: ['EBUSY: resource busy'] })).toBe(false);
    expect(RC.testFailure({ tail: [ASSERT] })).toBe(true);
  });
});
