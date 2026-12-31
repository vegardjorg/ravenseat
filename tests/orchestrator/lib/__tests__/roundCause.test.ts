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

describe('inferCause: a timeout setting is not a time-out (ROUND-CAUSE-REST-1)', () => {
  it("a tail line 'timeout 0' with no other infra sign is gate-red, not gate-infra", () => {
    expect(cause({ exit: 1, tail: ['timeout 0'] })).toBe('gate-red');
    expect(RC.infraFailure({ exit: 1, tail: ['timeout 0'] })).toBe(false);
  });
  it('other timeout settings are not time-outs either', () => {
    for (const l of ['--timeout 0', 'timeout=0', 'testTimeout: 30000', 'hookTimeout 10000', 'TIMEOUT 0']) {
      expect(RC.infraFailure({ exit: 1, tail: [l] }), l).toBe(false);
    }
  });
  it('a real time-out stays gate-infra', () => {
    for (const l of ['TIMEOUT', 'quick gate: TIMEOUT after 600 s', 'check lint TIMEOUT (exit 3)', 'Error: TIMEOUT', 'connect ETIMEDOUT 1.2.3.4:443']) {
      expect(cause({ exit: 1, tail: [l] }), l).toBe('gate-infra');
    }
  });
});

describe('an unchanged failed batch is not repeated as an environment failure (after BATCH-LOCK-1)', () => {
  it('the same red batch check gives gate-red each time, so it is not retried unchanged as gate-infra', () => {
    const batch = { exit: null, tail: ['timeout 0', ' FAIL  tests/a.test.ts > merges once', 'EBUSY: resource busy'] };
    const first = RC.inferCause({ reason: 'fix', gateCheck: batch });
    const second = RC.inferCause({ reason: 'fix', gateCheck: { ...batch, tail: [...batch.tail] } });
    expect(first.cause).toBe('gate-red');
    expect(second).toEqual(first);
  });
  it('a batch red only on a timeout setting is gate-red too', () => {
    expect(cause({ exit: 1, tail: ['vitest run --testTimeout 0', 'lint: 2 problems'] })).toBe('gate-red');
  });
});

describe('review item ids with a role prefix (ROUND-CAUSE-REST-1)', () => {
  it('parseFindingId reads reviewer-gap#1:M1 with its role prefix', () => {
    expect(RC.parseFindingId('reviewer-gap#1:M1')).toEqual({ id: 'reviewer-gap#1:M1', role: 'reviewer-gap', index: 1, severity: 'M', n: 1 });
    expect(RC.parseFindingId('reviewer-security:H2')).toEqual({ id: 'reviewer-security:H2', role: 'reviewer-security', index: null, severity: 'H', n: 2 });
    expect(RC.parseFindingId('L3')).toEqual({ id: 'L3', role: null, index: null, severity: 'L', n: 3 });
  });
  it('parseFindingId refuses what is not a finding id', () => {
    for (const s of ['', 'HIGH', 'reviewer-gap#1:', 'reviewer-gap#1:X1', 'M1x', null, 7]) {
      expect(RC.parseFindingId(s), String(s)).toBeNull();
    }
  });
  it('severityCounts counts role-prefixed finding lines', () => {
    const text = [
      'reviewer-gap#1:M1 the error is not checked',
      '- reviewer-gap#2:H1 access is not checked',
      '**reviewer-security#1:L1** a log line',
      '- M2 plain id still counts',
      'Summary: nothing here',
    ].join('\n');
    expect(RC.severityCounts(text)).toEqual({ H: 1, M: 2, L: 1 });
  });
});

describe('inferCause: a track that says a context stop ended it', () => {
  const at = (reportText: string) => RC.inferCause({ reason: 'context', reportText }).cause;
  const NOT_OWNED = '- The error text is locked by pluginManifest.test.ts, which is not owned.';

  it('is context, also when the report names a file it does not own', () => {
    expect(at(`Stopped because the context guard asked for a handover after two compactions.\n${NOT_OWNED}`)).toBe('context');
  });

  it('is ownership when it stopped for the file, and when compaction is only what the task is about', () => {
    expect(at(`Stopped: the fix needs a file that is not owned.\nThe compaction text is unchanged.`)).toBe('ownership');
    expect(at(NOT_OWNED)).toBe('ownership');
  });
});
