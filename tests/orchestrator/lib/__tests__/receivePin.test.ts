// =============================================================
// receivePin.test.ts: lib/receivePin.js (RECEIVE-SNAPSHOT-1). The pin receive takes at its start and the check before
// it records: a moved branch, a switched active attempt or a replaced report is a superseded receive; a field the
// caller leaves out is not compared. Pure, no git and no process; the flow is in __tests__/queueGateEvidence-done.test.ts.
// =============================================================
import { describe, expect, it, vi } from 'vitest';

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

// AUD-B6-5 (verify-B 3.5): grantByRule's write (cli/merge/receive.mjs ruleGrantEdit) checks the pin under the lock before
// its first field, as receive's other writes do. `stop` stands in for stopOnMovedPin (which exits the process): here it
// throws the same SUPERSEDED line when the branch tip moved since the pin. The real wiring is the one call in grantByRule,
// `stop: (o) => stopOnMovedPin(o0.id, pin, { task: o })`; the stub checks that it gets the locked task, as that call
// passes it on. Running stopOnMovedPin itself needs a process (it exits), so it stays out of this unit file.
describe('the pin under the lock of the text-edit grant (ruleGrantEdit, AUD-B6-5)', () => {
  const grant = { path: 'CLAUDE.md', reason: 'text-edit: one pointer line', lines: 1 };
  const setup = () => {
    const queue = { tasks: [{ id: 'X', status: 'running', owned_files: ['lib/x.js'], remarks: ['old'] }] };
    const o0 = { id: 'X', owned_files: ['lib/x.js'], remarks: ['old'] };
    const pending = vi.fn(() => ({ grants: [grant], broken: [] }));
    return { queue, o0, pending };
  };
  const stopAt = (tipNow: string) => (o: unknown) => {
    expect(o).toMatchObject({ id: 'X' }); // the locked task, not o0
    const problem = RP.pinProblem(pin, { tip: tipNow });
    if (problem) throw new Error(RP.supersededMessage('X', problem, { cli: 'ravenseat' }));
  };
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');

  it('a pin that moved during grantByRule stops the edit: nothing is granted or written', async () => {
    const R = await load();
    const { queue, o0, pending } = setup();
    expect(() => R.ruleGrantEdit(queue, o0, { pending, stop: stopAt(B) })).toThrow(/^SUPERSEDED: X: branch moved during receive/);
    expect(pending).not.toHaveBeenCalled();
    expect(queue.tasks[0]).toEqual({ id: 'X', status: 'running', owned_files: ['lib/x.js'], remarks: ['old'] });
    expect(o0).toEqual({ id: 'X', owned_files: ['lib/x.js'], remarks: ['old'] });
  });

  it('the pinned delivery is granted as before, on the locked task and on o0', async () => {
    const R = await load();
    const { queue, o0, pending } = setup();
    const applied = R.ruleGrantEdit(queue, o0, { pending, stop: stopAt(A) });
    expect(applied).toEqual({ grants: [grant], broken: [] });
    expect(queue.tasks[0].owned_files).toEqual(['lib/x.js', 'CLAUDE.md']);
    expect(queue.tasks[0].remarks).toHaveLength(2);
    expect(o0.owned_files).toEqual(['lib/x.js', 'CLAUDE.md']);
    expect(R.ruleGrantEdit({ tasks: [] }, o0, { pending, stop: stopAt(B) })).toBeNull();
  });
});

// AUD-B6-5 (verify-A 1.4): dealtWith, the time up to which a task's reports were dealt with (cli/merge/receive.mjs).
describe('dealtWith (AUD-B6-5)', () => {
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');

  it('is the later of report_received and the last resume, and 0 with neither', async () => {
    const R = await load();
    expect(R.dealtWith({})).toBe(0);
    expect(R.dealtWith(null)).toBe(0);
    expect(R.dealtWith({ report_received: 5000 })).toBe(5000);
    const t = '2026-12-17T08:00:00.000Z';
    expect(R.dealtWith({ report_received: 5000, resumed: [{ time: t }] })).toBe(Date.parse(t));
    expect(R.dealtWith({ report_received: Date.parse(t) + 1, resumed: [{ time: t }] })).toBe(Date.parse(t) + 1);
  });

  it('counts the last start too: a report from before a restart is old', async () => {
    const R = await load();
    const started = '2026-12-17T09:00:00.000Z';
    expect(R.dealtWith({ started })).toBe(Date.parse(started));
    expect(R.dealtWith({ report_received: 5000, started, resumed: [{ time: '2026-12-17T08:00:00.000Z' }] })).toBe(Date.parse(started));
    expect(R.dealtWith({ started: 'not a date' })).toBe(0);
  });

  it('leaves report_seen out, and an unreadable resume time or report_received counts as 0', async () => {
    const R = await load();
    expect(R.dealtWith({ report_seen: 9000 })).toBe(0);
    expect(R.dealtWith({ report_received: 'x', resumed: [{ time: 'not a date' }, null, {}] })).toBe(0);
    expect(R.dealtWith({ resumed: 'not a list' })).toBe(0);
  });
});
