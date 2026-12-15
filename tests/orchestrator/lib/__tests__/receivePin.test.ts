// =============================================================
// receivePin.test.ts: lib/receivePin.js (RECEIVE-SNAPSHOT-1). The pin receive takes at its start and the check before
// it records: a moved branch, a switched active attempt or a replaced report is a superseded receive; a field the
// caller leaves out is not compared. Pure, no git and no process; the flow is in __tests__/queueGateEvidence-done.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const RP = require('../../../../plugin/scripts/orchestrator/lib/receivePin.js');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const pin = RP.pinOf({
  branch: 'queue/X',
  tip: A,
  base: 'c'.repeat(40),
  mergeBase: 'd'.repeat(40),
  attempt: { id: 'a2', round: 1, state: 'running' },
  report: { path: '/s/X/track-result.md', mtimeMs: 1000 },
});

describe('receivePin', () => {
  it('keeps the commit ids, the attempt id and round, and the report time', () => {
    expect(pin).toEqual({
      branch: 'queue/X', tip: A, base: 'c'.repeat(40), mergeBase: 'd'.repeat(40), attempt: 'a2', round: 1,
      report: { path: '/s/X/track-result.md', mtimeMs: 1000 },
    });
    expect(RP.pinOf({ branch: 'queue/X', tip: A })).toMatchObject({ attempt: null, round: null, report: null, base: null });
  });

  it('the same delivery is no problem', () => {
    expect(RP.pinProblem(pin, { tip: A, attempt: { id: 'a2', round: 1 }, report: { path: '/s/X/track-result.md', mtimeMs: 1000 } })).toBeNull();
    expect(RP.pinProblem(null, { tip: B })).toBeNull();
  });

  it('a moved or deleted branch is a superseded receive', () => {
    const moved = RP.pinProblem(pin, { tip: B });
    expect(moved.what).toBe('branch');
    expect(moved.why).toContain('branch moved during receive, receive again');
    expect(moved.why).toContain(`${A.slice(0, 12)}`);
    expect(moved.why).toContain(`${B.slice(0, 12)}`);
    expect(RP.pinProblem(pin, { tip: null }).why).toContain('now gone');
  });

  it('a switched active attempt (another id or round, or none) is a superseded receive', () => {
    expect(RP.pinProblem(pin, { tip: A, attempt: { id: 'a3', round: 1 } }).what).toBe('attempt');
    expect(RP.pinProblem(pin, { tip: A, attempt: { id: 'a2', round: 2 } }).what).toBe('attempt');
    expect(RP.pinProblem(pin, { tip: A, attempt: null }).what).toBe('attempt');
  });

  it('a replaced or deleted report is a superseded receive; a field left out is not compared', () => {
    expect(RP.pinProblem(pin, { tip: A, report: { path: '/s/X/track-result.md', mtimeMs: 2000 } }).what).toBe('report');
    expect(RP.pinProblem(pin, { tip: A, report: null }).what).toBe('report');
    expect(RP.pinProblem(pin, { tip: A })).toBeNull();
  });

  it('the stop line names the problem, that nothing was recorded, and the command', () => {
    const line = RP.supersededMessage('X', RP.pinProblem(pin, { tip: B }), { cli: 'ravenseat' });
    expect(line).toMatch(/^SUPERSEDED: X: branch moved during receive, receive again/);
    expect(line).toContain('Nothing was recorded');
    expect(line).toContain('Next: ravenseat receive X.');
  });
});
