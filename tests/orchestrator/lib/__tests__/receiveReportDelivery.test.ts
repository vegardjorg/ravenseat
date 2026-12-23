// CLW-2 (LOG-8, build plan B5.4): a class U task's delivery is its report, not commits. Unit level: the pure rule
// (cli/merge/receive.mjs reportDelivery) and its lines (reportTakenLine, reportNotTakenLine, receiveRecord.mjs
// reportDoneLine). No process is started; the CLI path is in __tests__/receiveEndedQuestion.test.ts (CLW-2 block).
import { describe, expect, it } from 'vitest';

const receive = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
const record = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receiveRecord.mjs');

const DONE = { status: 'DONE', line: 'RESULT status=DONE branch=queue/U1 commits=0 attempt=a1' };

describe('reportDelivery: what a delivery with no commits is (CLW-2)', () => {
  it('takes a class U report of this round with RESULT status=DONE', async () => {
    const { reportDelivery } = await receive();
    expect(reportDelivery({ cls: 'U', commits: 0, hasReport: true, fresh: true, result: DONE })).toEqual({ take: true });
    // The status word is read as the RESULT parser gives it; a lower-case done is the same verdict.
    expect(reportDelivery({ cls: 'U', commits: 0, hasReport: true, fresh: true, result: { status: 'done' } })).toEqual({ take: true });
  });

  it('does not apply to a code class or to a branch with commits (the old paths stay)', async () => {
    const { reportDelivery } = await receive();
    for (const cls of ['K', 'D', 'D+', null, undefined, ''])
      expect(reportDelivery({ cls, commits: 0, hasReport: true, fresh: true, result: DONE })).toBeNull();
    expect(reportDelivery({ cls: 'U', commits: 1, hasReport: true, fresh: true, result: DONE })).toBeNull();
    expect(reportDelivery({ cls: 'U', commits: Number.NaN, hasReport: true, fresh: true, result: DONE })).toBeNull();
    expect(reportDelivery()).toBeNull();
  });

  it('keeps a missing, an old, a RESULT-less and an unfinished report as separate refusals', async () => {
    const { reportDelivery } = await receive();
    expect(reportDelivery({ cls: 'U', commits: 0, hasReport: false, fresh: true, result: DONE })).toEqual({ take: false, why: 'missing' });
    expect(reportDelivery({ cls: 'U', commits: 0, hasReport: true, fresh: false, result: DONE })).toEqual({ take: false, why: 'old' });
    expect(reportDelivery({ cls: 'U', commits: 0, hasReport: true, fresh: true, result: null })).toEqual({ take: false, why: 'no-result' });
    expect(reportDelivery({ cls: 'U', commits: 0, hasReport: true, fresh: true, result: { status: '' } })).toEqual({ take: false, why: 'no-result' });
    expect(reportDelivery({ cls: 'U', commits: 0, hasReport: true, fresh: true, result: { status: 'PARTIAL' } })).toEqual({
      take: false,
      why: 'unfinished',
      status: 'PARTIAL',
    });
  });
});

// DELIVERY-KIND-1: the task's delivery field decides, whatever the class.
describe('receive follows the delivery field for every class', () => {
  const CLASSES = ['K', 'D', 'D+', 'U'];

  it('report: the report is the delivery; code and code-and-report: no commits is no delivery', async () => {
    const { reportDelivery } = await receive();
    for (const cls of CLASSES) {
      const v = { cls, commits: 0, hasReport: true, fresh: true, result: DONE };
      expect(reportDelivery({ ...v, delivery: 'report' }), cls).toEqual({ take: true });
      expect(reportDelivery({ ...v, delivery: 'report', hasReport: false }), cls).toEqual({ take: false, why: 'missing' });
      expect(reportDelivery({ ...v, delivery: 'code' }), cls).toBeNull();
      expect(reportDelivery({ ...v, delivery: 'code-and-report' }), cls).toBeNull();
    }
  });

  it('a report task with commits gets a plain line; the others none', async () => {
    const { reportCommitsLine } = await receive();
    const o = { id: 'A', class: 'K', delivery: 'report' };
    const l = reportCommitsLine(o, { commits: 2, branch: 'queue/A' });
    expect(l).toMatch(/^REPORT TASK WITH COMMITS: A hands in a report \(delivery report\), but queue\/A has 2 commit\(s\)/);
    expect(l).toContain('Nothing is lost');
    expect(reportCommitsLine(o, { commits: 0, branch: 'queue/A' })).toBeNull();
    for (const delivery of ['code', 'code-and-report']) expect(reportCommitsLine({ ...o, delivery }, { commits: 2, branch: 'b' })).toBeNull();
    expect(reportCommitsLine({ id: 'A', class: 'K' }, { commits: 2, branch: 'b' })).toBeNull();
  });

  it('code-and-report without a report is PARTIAL, whatever the RESULT line says; with one, or for code, unchanged', async () => {
    const { withoutReport } = await receive();
    const o = { id: 'A', class: 'K', delivery: 'code-and-report' };
    expect(withoutReport(o, DONE, { hasReport: false })).toEqual({ ...DONE, status: 'PARTIAL' });
    expect(withoutReport(o, null, { hasReport: false })).toEqual({ status: 'PARTIAL' });
    expect(withoutReport(o, DONE, { hasReport: true })).toBe(DONE);
    for (const delivery of ['code', 'report', undefined]) expect(withoutReport({ ...o, delivery }, DONE, { hasReport: false })).toBe(DONE);
  });

  it('the lines name the field when the task has it, never a class it is not', async () => {
    const { reportTakenLine, reportNotTakenLine } = await receive();
    const o = { id: 'A', class: 'K', delivery: 'report' };
    for (const l of [reportTakenLine('A', DONE, { task: o }), reportNotTakenLine('A', { take: false, why: 'missing' }, { task: o })]) {
      expect(l).toContain('A has delivery report');
      expect(l).not.toContain('class U');
    }
  });
});

describe('reportVerdict: the report route reads the report, not the reply (CLW-2 fix round 1, M1)', () => {
  it("takes the report's own RESULT line, or the explicit --result as the override", async () => {
    const { reportVerdict } = await receive();
    const partial = 'RESULT status=PARTIAL branch=queue/U1 commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-';
    expect(reportVerdict({ reportText: partial }).result?.status).toBe('PARTIAL');
    expect(reportVerdict({ reportText: partial }).source).toBe('report');
    // No RESULT line in the report: no verdict, whatever the track said elsewhere.
    expect(reportVerdict({ reportText: '# notes only' })).toEqual({ result: null, source: 'report' });
    expect(reportVerdict({ reportText: null })).toEqual({ result: null, source: 'report' });
    expect(reportVerdict({ explicit: DONE, reportText: partial })).toEqual({ result: DONE, source: '--result' });
  });
});

describe('the report delivery lines (CLW-2)', () => {
  it('the intake line names the RESULT line, its source, and says there is no gate and no merge', async () => {
    const { reportTakenLine } = await receive();
    const l = reportTakenLine('U1', DONE);
    expect(l).toContain("this round's track-result.md says");
    expect(reportTakenLine('U1', DONE, { source: '--result' })).toContain("the orchestrator's --result says");
    expect(l).toContain('U1 is class U');
    expect(l).toContain(DONE.line);
    expect(l).toContain('without --force');
    expect(l).toContain('no merge');
  });

  it('each refusal has its own line, and a taken or non-U delivery has none', async () => {
    const { reportNotTakenLine } = await receive();
    expect(reportNotTakenLine('U1', null)).toBeNull();
    expect(reportNotTakenLine('U1', { take: true })).toBeNull();
    const missing = reportNotTakenLine('U1', { take: false, why: 'missing' });
    const old = reportNotTakenLine('U1', { take: false, why: 'old' }, { file: 'C:/s/U1/track-result.md', cli: 'rs' });
    const none = reportNotTakenLine('U1', { take: false, why: 'no-result' }, { file: 'C:/s/U1/track-result.md', cli: 'rs' });
    const part = reportNotTakenLine('U1', { take: false, why: 'unfinished', status: 'PARTIAL' });
    for (const l of [missing, old, none, part]) expect(l).toMatch(/^NO REPORT DELIVERY: U1 is class U/);
    expect(missing).toContain('no track-result.md was found');
    expect(old).toContain('C:/s/U1/track-result.md was received already');
    expect(old).toContain('last rs resume');
    expect(none).toContain('has no RESULT line');
    expect(none).toContain('rs receive U1 again');
    expect(part).toContain('status=PARTIAL: unfinished');
    expect(new Set([missing, old, none, part]).size).toBe(4);
  });

  it('the closing line replaces the merge line and points at set done, after the review when one runs', async () => {
    const { reportDoneLine } = await record();
    const plain = reportDoneLine('U1', { cli: 'rs' });
    expect(plain).toMatch(/^REPORT DELIVERY: U1 /);
    expect(plain).toContain('nothing to merge');
    expect(plain).toContain('rs set U1 done');
    expect(plain).not.toContain('after an approved review');
    expect(reportDoneLine('U1', { reviewed: true, cli: 'rs' })).toContain('after an approved review, rs set U1 done');
  });

  // PLUGIN-DECIDE-2: reviewer-light is no review the merge gate waits for, so its task is never said to be reviewed.
  it('the merge stop says "after an approved review" only when a full reviewer runs', async () => {
    const { reportMergeStop } = await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
    const stop = (more: object) =>
      reportMergeStop({ id: 'U1', class: 'U', status: 'review', report_received: '2026-12-23T12:00:00.000Z', result: { status: 'DONE', commits: 0 }, ...more }, { commits: 0, cli: 'rs' });
    expect(stop({ review_reviewers: ['reviewer-light', 'reviewer'] })).toContain('after an approved review, rs set U1 done');
    for (const more of [{ review_reviewers: ['reviewer-light'] }, { review_reviewers: [] }, {}]) {
      expect(stop(more)).toContain('rs set U1 done');
      expect(stop(more)).not.toContain('after an approved review');
    }
  });

  it('the receive summary copies the closing line', async () => {
    const { reportDoneLine } = await record();
    const { summaryKeeps } = await receive();
    expect(summaryKeeps(reportDoneLine('U1'))).toBe(true);
  });
});
