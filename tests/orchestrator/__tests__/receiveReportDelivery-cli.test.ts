// =============================================================
// receiveReportDelivery-cli.test.ts: CLW-2 (LOG-8, build plan B5.4), end to end. A class U task whose round left only
// track-result.md (a read-only hand run: no commits) is received without --force: status review, no gate, and a closing
// line that says set done instead of merge. A code task with no commits still stops as before. Two smoke tests; the rule
// and its lines are unit tested in lib/__tests__/receiveReportDelivery.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { project, registerTempCleanup, task } from './helpers/queueAttemptProject';

registerTempCleanup();

const report = (id: string) =>
  [`RESULT status=DONE branch=queue/${id} commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-`, '', '## Findings', '', '- The layout is fine.'].join('\n');

/** A running task with a branch at the base (no commits) and this round's report. */
function delivered(cls: string) {
  const p = project([task('A', { class: cls, owned_files: [] })], { gates: { quick: ['node -e "process.exit(1)"'] } });
  p.run(['start', 'A']);
  if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
  p.report('A', report('A'));
  return p;
}

describe('receive takes a class U report with no commits (CLW-2)', () => {
  it('a class U report: review without --force, no gate run, and set done instead of merge', () => {
    const p = delivered('U');
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain('Report delivery: A is class U');
    expect(r.out).toContain('No quick gate for A');
    expect(r.out).toMatch(/^REPORT DELIVERY: A delivered a report and no commits/m);
    expect(r.out).not.toMatch(/^Merge \(/m);
    // The failing quick gate never ran (it would have been red).
    expect(r.out).not.toMatch(/Gates RED/);
    const a = p.find('A') as { status: string; result?: { status?: string }; gate_check?: unknown };
    expect(a.status).toBe('review');
    expect(a.result?.status).toBe('DONE');
    expect(a.gate_check).toBeUndefined();
  });

  it('a code task with no commits still stops with Nothing to receive', () => {
    const p = delivered('K');
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('Nothing to receive');
    expect(r.out).not.toContain('NO REPORT DELIVERY');
    expect(p.find('A').status).toBe('running');
  });
});
