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

describe('reportVerdict: the report route reads the report, not the reply (CLW-2 fix round 1, M1)', () => {
  it("takes the report's own RESULT line, or the explicit --result as the override", async () => {
    const { reportVerdict } = await receive();
    const partial = 'RESULT status=PARTIAL branch=queue/U1 commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-';
    expect(reportVerdict({ reportText: partial }).result?.status).toBe('PARTIAL');
    expect(reportVerdict({ reportText: partial }).source).toBe('track-result.md');
    // No RESULT line in the report: no verdict, whatever the track said elsewhere.
    expect(reportVerdict({ reportText: '# notes only' })).toEqual({ result: null, source: 'track-result.md' });
    expect(reportVerdict({ reportText: null })).toEqual({ result: null, source: 'track-result.md' });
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

  it('the receive summary copies the closing line', async () => {
    const { reportDoneLine } = await record();
    const { summaryKeeps } = await receive();
    expect(summaryKeeps(reportDoneLine('U1'))).toBe(true);
  });
});
