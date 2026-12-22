// CLW-2B: what merge and pick say about a class U report delivery (no commits). Unit level: the pure rule
// (cli/merge/mergeChecks.mjs reportMergeStop) and the pick text (cli/run.mjs pickDoneLines, handRunDoneLine). No process
// is started; the CLI path of merge is in __tests__/receiveEndedQuestion.test.ts (CLW-2 block).
import { describe, expect, it } from 'vitest';

const checks = () => import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
const run = () => import('../../../../plugin/scripts/orchestrator/cli/run.mjs');

const received = { id: 'U1', class: 'U', status: 'review', branch: 'queue/U1', report_received: 1, result: { status: 'DONE', commits: 0 } };

describe('reportMergeStop: merge of a report delivery (CLW-2B)', () => {
  it('says it is a report delivery with nothing to merge, and names set done', async () => {
    const { reportMergeStop } = await checks();
    const l = reportMergeStop(received, { commits: 0, cli: 'rs' });
    expect(l).toMatch(/^REPORT DELIVERY: U1 /);
    expect(l).toContain('nothing to merge');
    expect(l).toContain('Next: rs set U1 done');
    expect(l).not.toContain('already merged');
    // Reviewers were chosen for it: set done comes after their review.
    expect(reportMergeStop({ ...received, review_reviewers: ['reviewer-core'] }, { commits: 0, cli: 'rs' })).toContain('after an approved review, rs set U1 done');
  });

  it('a RESULT line without a commit count (a hand run) is a report delivery too', async () => {
    const { reportMergeStop } = await checks();
    expect(reportMergeStop({ ...received, result: { status: 'DONE' } }, { commits: 0 })).toContain('nothing to merge');
  });

  it("the count receive measured wins over the track's own: a report that says 2 on a branch with none is a report delivery", async () => {
    const { reportMergeStop } = await checks();
    expect(reportMergeStop({ ...received, received_commits: 0, result: { status: 'DONE', commits: 2 } }, { commits: 0 })).toContain('nothing to merge');
  });

  it.each([
    ['a code class', { class: 'K' }, {}],
    ['a branch with commits', {}, { commits: 1 }],
    ['a commit count that could not be read', {}, { commits: undefined }],
    ['another status', { status: 'running' }, {}],
    ['no received report', { report_received: undefined }, {}],
    ['an unfinished report', { result: { status: 'PARTIAL', commits: 0 } }, {}],
    ['no result', { result: undefined }, {}],
    ['a report that counts commits', { result: { status: 'DONE', commits: 2 } }, {}],
    ['commits receive counted under a report that says 0', { received_commits: 2 }, {}],
    ['a partial delivery', { delivered_partial: true }, {}],
    ['a recorded merge commit', { merge_commit: 'abc' }, {}],
    ['a cut-off merge', {}, { state: { steps_done: ['merge'] } }],
  ])('%s keeps the old merge path', async (_name, fields, facts) => {
    const { reportMergeStop } = await checks();
    expect(reportMergeStop({ ...received, ...fields }, { commits: 0, ...facts })).toBeNull();
  });
});

describe('the delivery field decides over the class (DELIVERY-KIND-1 wiring)', () => {
  it('a class K report task is a report delivery at merge and in the pick text', async () => {
    const { reportMergeStop } = await checks();
    const { pickDoneLines, handRunDoneLine } = await run();
    const o = { ...received, class: 'K', delivery: 'report' };
    expect(reportMergeStop(o, { commits: 0, cli: 'rs' })).toMatch(/^REPORT DELIVERY: U1 /);
    expect(pickDoneLines(o, { cli: 'rs' }).join('\n')).not.toContain('deliver U1');
    expect(handRunDoneLine(o, { attempt: 'a1', cli: 'rs' })).toContain('rs receive U1, then rs set U1 done');
  });

  it.each(['code', 'code-and-report'])('a class U task with delivery %s takes the code path', async (delivery) => {
    const { reportMergeStop } = await checks();
    const { pickDoneLines, handRunDoneLine } = await run();
    const o = { ...received, delivery };
    expect(reportMergeStop(o, { commits: 0, cli: 'rs' })).toBeNull();
    expect(pickDoneLines(o, { cli: 'rs' }).join('\n')).toContain('rs deliver U1');
    expect(handRunDoneLine(o, { attempt: 'a1', cli: 'rs' })).toContain('rs deliver U1');
  });
});

describe('the pick text for class U (CLW-2B)', () => {
  it('class U ends with the report, receive and set done, never deliver or merge', async () => {
    const { pickDoneLines } = await run();
    const text = pickDoneLines({ id: 'U1', class: 'U', branch: 'queue/U1' }, { cli: 'rs' }).join('\n');
    expect(text).toContain('RESULT status=DONE');
    expect(text).toContain('track-result.md');
    expect(text.indexOf('rs receive U1')).toBeGreaterThan(text.indexOf('track-result.md'));
    expect(text.indexOf('rs set U1 done')).toBeGreaterThan(text.indexOf('rs receive U1'));
    expect(text).not.toContain('deliver U1');
    expect(text).not.toContain('merge-track.mjs');
    expect(text).not.toContain('attempt=');
    // A task with an attempt: receive takes no report that names another one.
    expect(pickDoneLines({ id: 'U1', class: 'U', branch: 'queue/U1' }, { attempt: 'a2' }).join('\n')).toContain('RESULT status=DONE attempt=a2');
  });

  it('a code class keeps deliver, merge and the migration push', async () => {
    const { pickDoneLines } = await run();
    const o = { id: 'K1', class: 'K', branch: 'queue/K1' };
    const text = pickDoneLines(o, { migrations: true }).join('\n');
    expect(text).toContain('ravenseat deliver K1 (it merges)');
    expect(text).toContain('(merge-track.mjs queue/K1), push the migrations, then ravenseat set K1 done.');
    expect(pickDoneLines(o).join('\n')).not.toContain('push the migrations');
  });

  it('a class U hand run names its attempt and report, then receive and set done; a code class keeps deliver', async () => {
    const { handRunDoneLine } = await run();
    const l = handRunDoneLine({ id: 'U1', class: 'U' }, { attempt: 'a2', report: '/s/U1/a2/track-result.md', cli: 'rs' });
    expect(l).toContain('/s/U1/a2/track-result.md');
    expect(l).toContain('RESULT status=DONE attempt=a2');
    expect(l).toContain('rs receive U1, then rs set U1 done');
    expect(l).toContain('rs release U1');
    expect(l).not.toContain('deliver');
    expect(handRunDoneLine({ id: 'K1', class: 'K' }, { attempt: 'a1', cli: 'rs' })).toContain('rs deliver K1');
  });
});
