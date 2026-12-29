// =============================================================
// deltaReview.test.ts: the review after a fix round sees only the commits since the last review (lib/deltaReview.js).
//
// Locks: (1) when receive makes a delta package (an earlier review on this branch, a fix round since, the reviewed
// commit an ancestor of the tip, the same merge base) and why it falls back to the whole package otherwise; (2) the
// record receive saves for the next round; (3) the package section and the reviewer line for a delta review.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const DR = require('../../../../plugin/scripts/orchestrator/lib/deltaReview.js') as any;
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js') as any;
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const o = {
  id: 'A',
  class: 'D',
  review_sha: 'aaa111',
  review_base: 'bbb222',
  review_at: '2026-11-13T10:00:00.000Z',
  review_reviewers: ['reviewer', 'reviewer-tests'],
  resumed: [
    { round: 1, reason: 'fix', time: '2026-11-13T10:30:00.000Z', findings: 'scratch/findings-A-r1.md' },
  ],
};
const yes = () => true;
const R = ['reviewer', 'reviewer-tests'];
/** A report of reviewer `type` for commit `sha` and review round `round`, as reviewReportsFor gives it. */
const said = (type: string, sha: string | null, round: number, text = 'FINDINGS H=0 M=0 L=0') => ({
  type, time: '2026-11-13T23:00:00.000Z', report: RES.reportFindings(text), bound: { sha, round },
});
/** deltaScope as receive asks it: each reviewer of the last package reported on it, unless the test gives `reports`. */
const scopeOf = (x: { o: { review_reviewers?: string[] } } & Record<string, unknown>) => {
  const { sha, round } = RI.gateOf(x.o);
  return DR.deltaScope({ reports: (x.o.review_reviewers ?? []).map((type) => said(type, sha, round)), ...x });
};

describe('deltaScope', () => {
  it('a fix round after a review on the same base gives the delta from the reviewed commit to the tip', () => {
    expect(scopeOf({ o, tip: 'ccc333', mergeBase: 'bbb222', isAncestor: yes, reviewers: R })).toEqual({
      delta: { from: 'aaa111', to: 'ccc333', round: 1, findings: 'scratch/findings-A-r1.md' },
      why: null,
    });
  });

  it('falls back to the whole package, with the reason', () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ full: true }, /--full-review/],
      [{ o: { ...o, review_sha: undefined } }, /no earlier review/],
      [{ tip: 'aaa111' }, /no commits since the last review/],
      [{ mergeBase: 'other' }, /base was merged/],
      [{ isAncestor: () => false }, /not an ancestor/],
      [{ o: { ...o, resumed: [{ round: 1, reason: 'fix', time: '2026-11-13T09:00:00.000Z' }] } }, /no fix round since the last review/],
      [{ o: { ...o, resumed: [{ round: 1, reason: 'context', time: '2026-11-13T11:00:00.000Z' }] } }, /no fix round since the last review/],
      // A reviewer that did not review the earlier commits must see the whole track, or those commits go unreviewed.
      [{ reviewers: ['reviewer', 'reviewer-tests', 'reviewer-security'] }, /reviewer-security.*did not see the earlier commits/],
      [{ o: { ...o, review_reviewers: undefined } }, /no reviewer saw the earlier commits/],
      [{ o: { ...o, review_reviewers: [] } }, /no reviewer saw the earlier commits/],
      [{ reviewers: undefined }, /no reviewers given/],
      [{ reviewers: [] }, /no reviewers run now/],
    ];
    for (const [change, why] of cases) {
      const r = scopeOf({ o, tip: 'ccc333', mergeBase: 'bbb222', isAncestor: yes, reviewers: R, ...change });
      expect(r.delta, JSON.stringify(change)).toBeNull();
      expect(r.why).toMatch(why);
    }
  });

  it('the newest fix round after the review gives the findings; a round without a findings file gives null', () => {
    const two = {
      ...o,
      resumed: [...o.resumed, { round: 2, reason: 'fix', time: '2026-11-13T11:00:00.000Z' }],
    };
    expect(scopeOf({ o: two, tip: 'c', mergeBase: 'bbb222', isAncestor: yes, reviewers: R }).delta).toMatchObject({ round: 2, findings: null });
  });
});

// DELTA-UNSEEN-1: receive saves review_sha when it makes the package, so a fix round may start before anyone has read it.
// The whole way through receive is in __tests__/reviewItemsFlow.test.ts and __tests__/queueFixContinue.test.ts.
describe('deltaScope when a fix round started before the reviewers reported', () => {
  // Round 1 reviewed aaa111, fix round 1, the package of bbb111 (round 2), fix round 2.
  const task = {
    ...o,
    review_sha: 'bbb111',
    review_at: '2026-11-13T11:00:00.000Z',
    resumed: [...o.resumed, { round: 2, reason: 'fix', time: '2026-11-13T11:30:00.000Z', findings: 'scratch/findings-A-r2.md' }],
    review_rounds: [{ sha: 'aaa111', round: 1 }, { sha: 'bbb111', round: 2 }],
  };
  const both = (sha: string, round: number, text?: string) => R.map((type) => said(type, sha, round, text));
  const scope = (reports: unknown, over: Record<string, unknown> = {}) =>
    scopeOf({ o: task, tip: 'ccc333', mergeBase: 'bbb222', isAncestor: yes, reviewers: R, forkOf: () => 'bbb222', reports, ...over });
  const FROM_LAST = { from: 'bbb111', to: 'ccc333' };

  it('starts at the last commit every reviewer reported on, so the unreviewed commits are in it too', () => {
    const r2 = { round: 2, findings: 'scratch/findings-A-r2.md' };
    const expected = { delta: { from: 'aaa111', to: 'ccc333', unanswered: 'bbb111', ...r2 }, why: null, sinceLast: FROM_LAST };
    expect(scope(both('aaa111', 1))).toEqual(expected);
    // One of two reported on the last package: the other has not read its commits.
    expect(scope([...both('aaa111', 1), said('reviewer', 'bbb111', 2)])).toEqual(expected);
    const text = DR.packageSection(expected.delta).join('\n');
    expect(text).toContain('`git diff aaa111..ccc333`');
    expect(text).toMatch(/Not every reviewer reported on the package of commit `bbb111`.*review them all/);
  });

  it('gives the small delta when they all reported, open findings or not', () => {
    const small = { delta: { ...FROM_LAST, round: 2, findings: 'scratch/findings-A-r2.md' }, why: null };
    expect(scope(both('bbb111', 2))).toEqual(small);
    expect(scope(both('bbb111', 2, 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ src/a.ts:3 | no check'))).toEqual(small);
    expect(DR.packageSection(small.delta).join('\n')).not.toMatch(/Not every reviewer/);
  });

  it('gives the whole package without an earlier review by them all, or when it cannot start there', () => {
    const cases: [string, unknown, Record<string, unknown>, RegExp][] = [
      ['nobody ever reported', [], {}, /not every reviewer reported on the last package, and there is no earlier review/],
      ['one never reported', [said('reviewer', 'aaa111', 1)], {}, /no earlier review/],
      ['a report with no binding', both('aaa111', 1).map((r) => ({ ...r, bound: null })), {}, /no earlier review/],
      ['no noted review', both('aaa111', 1), { o: { ...task, review_rounds: undefined } }, /no earlier review/],
      ['the commit is gone', both('aaa111', 1), { isAncestor: (a: string) => a !== 'aaa111' }, /not an ancestor of the tip/],
      ['git gives no fork point', both('aaa111', 1), { forkOf: () => null }, /the base was merged into the branch/],
    ];
    for (const [name, reports, over, why] of cases) {
      const r = scope(reports, over);
      expect(r, name).toMatchObject({ delta: null, why: expect.stringMatching(why), sinceLast: FROM_LAST });
    }
  });

  it('gives the whole package when the reports cannot be read, never a smaller one', () => {
    const noCounts = { ...said('reviewer', 'bbb111', 2, 'FINDINGS H=0'), incomplete: true, problem: 'no M, L count' };
    const noFindings = { ...said('reviewer', 'bbb111', 2), report: null, problem: 'no FINDINGS line' };
    for (const reports of [null, undefined, 'broken', [...both('aaa111', 1), noCounts], [...both('aaa111', 1), noFindings]]) {
      const r = DR.deltaScope({ o: task, tip: 'ccc333', mergeBase: 'bbb222', isAncestor: yes, reviewers: R, forkOf: () => 'bbb222', reports });
      expect(r, JSON.stringify(reports)).toMatchObject({ delta: null, why: 'the reports of the last review could not be read' });
    }
  });

  it('starts at the newest of two earlier reviews they all reported on', () => {
    // Round 1 reviewed 999000, round 2 aaa111, round 3 is the package of bbb111 that nobody answered.
    const three = {
      ...task,
      review_at: '2026-11-13T12:00:00.000Z',
      resumed: [...task.resumed, { round: 3, reason: 'fix', time: '2026-11-13T12:30:00.000Z', findings: 'scratch/findings-A-r3.md' }],
      review_rounds: [{ sha: '999000', round: 1 }, { sha: 'aaa111', round: 2 }, { sha: 'bbb111', round: 3 }],
    };
    const old = both('999000', 1);
    expect(scope([...old, ...both('aaa111', 2)], { o: three }).delta).toMatchObject({ from: 'aaa111', round: 3, unanswered: 'bbb111' });
    expect(scope([...old, said('reviewer', 'aaa111', 2)], { o: three }).delta).toMatchObject({ from: '999000', unanswered: 'bbb111' });
  });

  it('after a red gate, the earlier start keeps the gate brief apart from the findings of the review before it', () => {
    const red = { round: 2, reason: 'fix', cause: 'gate-red', time: '2026-11-13T11:30:00.000Z', findings: 'scratch/gate-A-r2.md' };
    const { delta, sinceLast } = scope(both('aaa111', 1), { o: { ...task, resumed: [...o.resumed, red] } });
    expect(delta).toEqual({
      from: 'aaa111', to: 'ccc333', round: 2, unanswered: 'bbb111', findings: 'scratch/findings-A-r1.md', gate: 'scratch/gate-A-r2.md',
    });
    expect(sinceLast).toEqual(FROM_LAST);
    const text = DR.packageSection(delta, { previousFindings: true, previousGate: true }).join('\n');
    expect(text).toMatch(/Not every reviewer reported on the package of commit `bbb111`[\s\S]*`previous-findings\.md`[\s\S]*`previous-gate\.md`/);
  });

  // Fix round 1 (M1): a receive that stops on a red gate deletes the package folder with the file reports of other clients.
  it('a review answered in files counts when the files are gone, as the last one and as the earlier one', () => {
    const files = (reports: object[]) => reports.map((r) => ({ ...r, file: 'review-x-codex.md' }));
    const noted = (reports: unknown) => {
      const x = { ...task };
      const changed = RI.noteAnswered(x, reports);
      return { o: x, changed };
    };
    const last = noted(files(both('bbb111', 2)));
    expect(last.changed).toBe(true);
    expect(task.review_rounds[1]).toEqual({ sha: 'bbb111', round: 2 });
    expect(scope([], last)).toMatchObject({ delta: { ...FROM_LAST, round: 2 }, why: null });
    expect(RI.noteAnswered(last.o, files(both('bbb111', 2)))).toBe(false);
    expect(scope([], noted(files(both('aaa111', 1)))).delta).toMatchObject({ from: 'aaa111', unanswered: 'bbb111' });
    // One in a file, the other in a transcript; and one that never answered.
    const one = noted(files([said('reviewer', 'bbb111', 2)]));
    expect(scope([said('reviewer-tests', 'bbb111', 2)], one).delta).toMatchObject(FROM_LAST);
    expect(scope([], one).delta).toBeNull();
    // Reports that cannot be read still give the whole package.
    expect(scope(null, last)).toMatchObject({ delta: null, why: 'the reports of the last review could not be read' });
  });

  it('notes no answer for a transcript, a report that does not count, or reports that cannot be read', () => {
    const inFile = { ...said('reviewer', 'bbb111', 2), file: 'review-reviewer-codex.md' };
    const cases: [string, unknown][] = [
      ['a transcript stays where it is', both('bbb111', 2)],
      ['a count is missing', [{ ...inFile, incomplete: true, problem: 'no M, L count' }]],
      ['no FINDINGS line', [{ ...inFile, report: null, problem: 'no FINDINGS line' }]],
      ['no binding', [{ ...inFile, bound: null }]],
      ['another round', [{ ...inFile, bound: { sha: 'bbb111', round: 1 } }]],
      ['before the package', [{ ...inFile, time: '2026-11-13T10:59:00.000Z' }]],
      ['not read', null],
    ];
    for (const [name, reports] of cases) {
      const x = { ...task };
      expect(RI.noteAnswered(x, reports), name).toBe(false);
      expect(x.review_rounds, name).toEqual(task.review_rounds);
    }
  });

  it('a file does not answer for a reviewer whose own transcript does not count, as in the merge gate', () => {
    const inFile = { ...said('reviewer', 'bbb111', 2), file: 'review-reviewer-codex.md' };
    const noCounts = { ...said('reviewer', 'bbb111', 2, 'FINDINGS H=0'), incomplete: true, problem: 'no M, L count' };
    const tests = said('reviewer-tests', 'bbb111', 2);
    const x = { ...task };
    expect(RI.reviewGate({ ...RI.gateOf(x), reports: [noCounts, inFile, tests] }).missing).toEqual(['reviewer']);
    expect(RI.noteAnswered(x, [noCounts, inFile, tests])).toBe(false);
    // The folder with the file is gone at the next receive: the whole package, not the small one.
    expect(scope([noCounts, tests], { o: x }).delta).toBeNull();
    // A transcript that counts, or one of the review before, takes nothing from the file.
    for (const other of [said('reviewer', 'bbb111', 2), said('reviewer', 'aaa111', 1)]) {
      const y = { ...task };
      expect(RI.noteAnswered(y, [other, inFile, tests])).toBe(true);
      expect(y.review_rounds[1]).toEqual({ sha: 'bbb111', round: 2, answered: ['reviewer'] });
    }
  });

  it('leaves the base out when it was merged in after that earlier review, and waits for the light reviewer when it is alone', () => {
    const asked: object[] = [];
    const baseSync = (x: object) => (asked.push(x), { own: 2, merges: [] });
    expect(scope(both('aaa111', 1), { forkOf: () => 'old000', baseSync }).delta).toMatchObject({ from: 'aaa111', sync: { base: 'bbb222', own: 2 } });
    expect(asked).toEqual([{ from: 'aaa111', to: 'ccc333', base: 'bbb222', reviewedBase: 'old000' }]);
    const light = ['reviewer-light'];
    const alone = { o: { ...task, review_reviewers: light }, reviewers: light };
    expect(scope([], alone).delta).toBeNull();
    expect(scope([said('reviewer-light', 'bbb111', 2)], alone).delta).toMatchObject(FROM_LAST);
  });

  it('a commit without a fix round after an unanswered package starts at the earlier review too', () => {
    const noFix = { o: { ...task, resumed: o.resumed } };
    expect(scope(both('aaa111', 1), noFix).delta).toMatchObject({ from: 'aaa111', round: 1, unanswered: 'bbb111' });
    expect(scope([], noFix)).toEqual({ delta: null, why: expect.stringMatching(/the last review is not done/) });
  });
});

// BASE-SYNC-DELTA-1: the base merged into the branch since the review. The real git side (what the package holds) is in
// __tests__/queueFixContinue.test.ts; here git is a table of answers.
describe('deltaScope after the base was merged in', () => {
  const [FROM, TIP, OLD, NEW, FIX, MERGE] = ['a', 'c', 'b', 'd', 'e', 'f'].map((x) => x.repeat(40));
  const task = { ...o, review_sha: FROM, review_base: OLD };
  const CONFLICT = 'diff --git a/src/x.ts b/src/x.ts\nremerge CONFLICT (content): Merge conflict in src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-<<<<<<< a\n+x\n';
  type Answers = { inBase?: string | null; oldBase?: string | null; list?: string | null; merge?: string | null };
  const git = ({ inBase = OLD, oldBase = OLD, list = `${FIX} ${FROM}\n${MERGE} ${FIX} ${NEW}\n`, merge = '' }: Answers = {}) => (args: string[]) => {
    if (args[0] === 'merge-base') return args[1] === FROM ? inBase : oldBase;
    if (args[0] === 'rev-list') return list;
    if (args[0] === 'show') return merge;
    throw new Error(`not expected: git ${args.join(' ')}`);
  };
  const scope = (answers: Answers = {}, over: object = {}) =>
    scopeOf({ o: task, tip: TIP, mergeBase: NEW, isAncestor: yes, reviewers: R, baseSync: (x: object) => DR.readBaseSync({ ...x, git: git(answers) }), ...over });

  it('gives a delta that names the merge and what it changed itself, in a fix round and after a done review', () => {
    expect(scope({ merge: CONFLICT })).toEqual({
      delta: { from: FROM, to: TIP, round: 1, findings: 'scratch/findings-A-r1.md', sync: { base: NEW, own: 1, merges: [{ sha: MERGE, files: ['src/x.ts'] }] } },
      why: null,
    });
    const settled = scope({ list: `${MERGE} ${FROM} ${NEW}\n` }, { o: { ...task, resumed: [] }, reviewed: true });
    expect(settled.delta).toMatchObject({ stale: true, sync: { base: NEW, own: 0, merges: [{ sha: MERGE, files: [] }] } });
    // The other rules still decide: a new reviewer, or a last review that is not done, gives the whole package.
    expect(scope({}, { reviewers: [...R, 'reviewer-security'] }).delta).toBeNull();
    expect(scope({}, { o: { ...task, resumed: [] }, reviewed: false }).delta).toBeNull();
  });

  it('every case git cannot answer gives the whole package, with the reason', () => {
    const cases: [Answers, RegExp][] = [
      [{ merge: null }, /git could not redo merge ffffffffffff/],
      [{ list: null }, /git could not list the commits/],
      [{ list: 'not a commit list\n' }, /git could not list the commits/],
      [{ list: `${MERGE} ${FROM} ${NEW} ${FIX}\n` }, /merges more than two branches/],
      [{ list: `${FIX}\n${MERGE} ${FROM} ${NEW}\n` }, /has no parent/],
      [{ list: `${FIX} ${FROM}\n` }, /no merge commit brought it in/],
      [{ list: '' }, /no merge commit brought it in/],
      [{ inBase: FROM }, /the reviewed commit is in the base already/],
      [{ inBase: null }, /git could not compare the reviewed commit with the base/],
      [{ oldBase: null }, /the base history was rewritten/],
      [{ oldBase: FIX }, /the base history was rewritten/],
    ];
    for (const [answers, why] of cases) {
      const r = scope(answers);
      expect(r.delta, JSON.stringify(answers)).toBeNull();
      expect(r.why).toMatch(/^the base was merged into the branch since the last review/);
      expect(r.why).toMatch(why);
    }
    // No merge base, no saved one, a rebase, a caller that cannot ask git, and an answer without merges.
    expect(scope({}, { mergeBase: null }).delta).toBeNull();
    expect(scope({}, { o: { ...task, review_base: undefined } }).delta).toBeNull();
    expect(scope({}, { isAncestor: () => false })).toMatchObject({ delta: null, why: expect.stringMatching(/not an ancestor/) });
    expect(scope({}, { baseSync: undefined }).delta).toBeNull();
    expect(scope({}, { baseSync: () => null }).delta).toBeNull();
  });

  it('readDelta: one text git cannot read is no delta; a file has one status, and a conflict file is always listed', () => {
    const sync = { base: NEW, own: 1, merges: [{ sha: MERGE, files: ['src/x.ts', 'bin.dat'] }] };
    const d = { from: FROM, to: TIP, sync };
    const answer = (args: string[]) => (args.includes('--name-status') ? 'A\tsrc/new.ts\nM\tsrc/x.ts\nM\tsrc/gone.ts\nM\tsrc/new.ts\nD\tsrc/gone.ts\n' : 'text');
    expect(DR.readDelta(d, answer)).toEqual({ names: 'A\tsrc/new.ts\nM\tsrc/x.ts\nD\tsrc/gone.ts\nM\tbin.dat\n', counts: 'text', stat: 'text', diff: 'text' });
    for (const flag of ['--name-status', '--numstat', '--stat', '-p'])
      expect(DR.readDelta(d, (args: string[]) => (args.includes(flag) ? null : 'text')), flag).toBeNull();
    // Without a merged base the plain diff is read, as before.
    const asked: string[] = [];
    expect(DR.readDelta({ from: 'a', to: 'c' }, (args: string[]) => (asked.push(args.join(' ')), 'M\tx\n'))).toMatchObject({ names: 'M\tx\n' });
    expect(asked).toEqual(['diff --name-status --no-renames a..c', 'diff --numstat --no-renames a..c', 'diff --stat a..c', 'diff a..c'].map((x) => `-c core.quotepath=off ${x}`));
    // The changed lines, over every commit of the delta; a binary file and a failed read count as none.
    expect(DR.deltaLines(d, () => '2\t1\tsrc/x.ts\n-\t-\tbin.dat\n1\t0\tsrc/x.ts\n')).toBe(4);
    expect(DR.deltaLines(d, () => null)).toBe(0);
  });

  it('deltaNames keeps the old path of a file renamed in one commit and edited, renamed or deleted in a later one', () => {
    const d = { from: FROM, to: TIP, sync: { base: NEW, own: 2, merges: [] } };
    const names = (...lines: string[]) => DR.deltaNames(d, ['-M'], () => `${lines.join('\n')}\n`);
    expect(names('R100\ta.ts\tb.ts', 'M\tb.ts')).toBe('R100\ta.ts\tb.ts\n');
    expect(names('R100\ta.ts\tb.ts', 'R090\tb.ts\tc.ts')).toBe('R100\ta.ts\tb.ts\nR090\tb.ts\tc.ts\n');
    expect(names('R100\ta.ts\tb.ts', 'D\tb.ts').split('\n').filter(Boolean).sort()).toEqual(['D\ta.ts', 'D\tb.ts']);
    // A new file at the old path keeps its own line.
    expect(names('R100\ta.ts\tb.ts', 'A\ta.ts', 'D\tb.ts')).toBe('D\tb.ts\nA\ta.ts\n');
  });

  it('the package section and the reviewer line say what the merge changed, or that no conflict was solved', () => {
    const merged = (files: string[], own = 1, over: object = {}) => ({ from: FROM, to: TIP, round: 1, findings: 'f.md', sync: { base: NEW, own, merges: [{ sha: MERGE, files }] }, ...over });
    for (const over of [{}, { stale: true, round: null, findings: null }]) {
      const solved = DR.packageSection(merged(['src/x.ts'], 1, over)).join('\n');
      expect(solved).toMatch(/none of the base's changes/);
      expect(solved).toMatch(/merge `ffffffffffff`: .*`src\/x\.ts`/i);
      expect(solved).not.toMatch(/no conflict was solved/);
      expect(DR.reviewerLine(merged(['src/x.ts'], 1, over))).toMatch(/none of the base's changes.*solved in the merge \(1 file\)/);
      const clean = DR.packageSection(merged([], 0, over)).join('\n');
      expect(clean).toMatch(/merge `ffffffffffff`: no conflict was solved/i);
      expect(clean).toMatch(/no other new commit: diff\.patch is empty/);
      expect(DR.reviewerLine(merged([], 0, over))).toMatch(/no conflict was solved.*no other new commit/);
      expect(DR.packageSection(merged([], 2, over)).join('\n')).not.toMatch(/diff\.patch is empty/);
    }
    // No merged base: not a word of it.
    const plain = { from: FROM, to: TIP, round: 1, findings: null };
    expect(DR.packageSection(plain).join('\n') + DR.reviewerLine(plain)).not.toMatch(/conflict|the base's changes/);
  });
});

// REVIEW-SHA-1 acceptance 3: commits after a done review (merge said "review stale") get a delta of only the new commits.
describe('deltaScope after a stale review', () => {
  const noFix = { ...o, resumed: [] };
  const base = { o: noFix, tip: 'ccc333', mergeBase: 'bbb222', isAncestor: yes, reviewers: R };

  it('a done review and commits after it, with no fix round: the delta covers only the new commits', () => {
    expect(scopeOf({ ...base, reviewed: () => true })).toEqual({
      delta: { from: 'aaa111', to: 'ccc333', round: null, findings: null, stale: true },
      why: null,
    });
    expect(scopeOf({ ...base, reviewed: true }).delta).toMatchObject({ stale: true });
  });

  it('a review that is not done gives the whole package, so the commits before it are reviewed too', () => {
    for (const reviewed of [undefined, false, () => false]) {
      const r = scopeOf({ ...base, reviewed });
      expect(r.delta).toBeNull();
      expect(r.why).toMatch(/no fix round since the last review, and the last review is not done/);
    }
  });

  // REVIEW-DELTA-RULED-1 (FR-236): asked the way receive asks, with the real reviewComplete on the task and its reports.
  it('a HIGH closed as a review item gives a delta; an open one, a missing reviewer or unreadable items the whole package', () => {
    const bound = { sha: 'aaa111', round: 1 };
    const high = said('reviewer', bound.sha, bound.round, 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ src/a.ts:3 | no check');
    const reports = [high, said('reviewer-tests', bound.sha, bound.round)];
    const open = RI.itemsFromReport(high.report, { reviewer: 'reviewer', round: 1, sha: 'aaa111' });
    const closed = open.map((x: object) => ({ ...x, status: 'closed', disposition: { kind: 'rejected', ref: 'wont-fix', note: 'the owner said so' } }));
    const scope = (review_items: unknown, got = reports) => {
      const task = { ...noFix, review_items };
      return scopeOf({ ...base, o: task, reviewed: () => RI.reviewComplete(task, got) });
    };
    expect(scope(closed)).toEqual({ delta: { from: 'aaa111', to: 'ccc333', round: null, findings: null, stale: true }, why: null });
    for (const whole of [scope(open), scope(closed, [high]), scope(undefined), scope('broken')]) {
      expect(whole.delta).toBeNull();
      expect(whole.why).toMatch(/the last review is not done \(a reviewer missing or an open HIGH\)/);
    }
  });

  // Fix round 1 (M1): the fix of a closed HIGH is often the commit after the review, so the reviewer is told to check it.
  it('the HIGHs of the reviewed round closed as fixed go in the delta, the package section and the reviewer line; no others', () => {
    const it1 = (key: string, over: object = {}) => ({
      key,
      severity: 'H',
      mark: 'fix-round',
      file: 'src/a.ts',
      line: 3,
      text: `text of ${key}`,
      reviewer: key.split('#')[0],
      round: Number(key.split('#')[1].split(':')[0]),
      status: 'closed',
      disposition: { kind: 'fixed', ref: 'ddd444' },
      ...over,
    });
    const review_items = [
      it1('reviewer#1:H1'),
      it1('reviewer#1:H2', { disposition: { kind: 'rejected', ref: 'wont-fix' } }),
      it1('reviewer#1:H3', { disposition: { kind: 'task', ref: 'T-9' } }),
      it1('reviewer#1:M1', { severity: 'M' }),
      it1('reviewer#0:H1'),
      it1('reviewer#0:H4', { also: ['reviewer#1:H4'] }),
    ];
    const d = scopeOf({ ...base, o: { ...noFix, review_items }, reviewed: true }).delta;
    expect(d.fixed.map((x: { key: string }) => x.key)).toEqual(['reviewer#1:H1', 'reviewer#0:H4']);
    const section = DR.packageSection(d).join('\n');
    expect(section).toMatch(/closed as fixed: verify each is fixed/);
    expect(section).toContain('reviewer#1:H1 H fix-round src/a.ts:3: text of reviewer#1:H1');
    const line = DR.reviewerLine(d);
    expect(line).toMatch(/closed as fixed: verify each is fixed.*reviewer#1:H1 \(src\/a\.ts:3\), reviewer#0:H4 \(src\/a\.ts:3\)/);
    // The finding's text is data: it stays in the package, never in the prompt.
    expect(line).not.toContain('text of');
    for (const text of [section, line]) expect(text).not.toMatch(/:H2|:H3|:M1|#0:H1/);
    // The real reviewer prompt carries the line.
    const task = { id: 'A', class: 'K', title: 'T', branch: 'queue/A' };
    expect(L.reviewerPrompt({ o: task, type: 'reviewer', folder: 'scratch/rev-A', delta: d })).toContain(line);
    // Nothing closed as fixed: no field and the text as before.
    const none = scopeOf({ ...base, o: { ...noFix, review_items: review_items.slice(1, 5) }, reviewed: true }).delta;
    expect(none.fixed).toBeUndefined();
    expect(DR.packageSection(none).join('\n') + DR.reviewerLine(none)).not.toMatch(/verify each/);
  });

  it('a HIGH of an earlier round closed as fixed after the review is listed; one closed before it, or by the review itself, is not', () => {
    const item = (n: number, closed: string | undefined, over: object = {}) => ({
      key: `reviewer#1:H${n}`, severity: 'H', file: 'src/a.ts', line: n, text: 't', reviewer: 'reviewer', round: 1, status: 'closed', closed,
      disposition: { kind: 'fixed', ref: 'ddd444', note: null, ...over },
    });
    const later = '2026-11-13T11:00:00.000Z';
    const task = {
      ...o,
      review_at: '2026-11-13T10:45:00.000Z', // after the fix round of 10:30: the review of round 2
      review_items: [
        item(1, later),
        item(2, '2026-11-13T10:40:00.000Z'),
        item(3, later, { ref: 'aaa111', note: 'green delta review by reviewer (round 2)' }),
        item(4, later, { ref: 'aaa111', note: 'named fixed in the green delta review by reviewer (round 2)' }),
        item(5, later, { ref: 'aaa111', note: 'named fixed by its own reviewer (round 2)' }),
        item(6, later, { kind: 'rejected', ref: 'wont-fix' }),
        item(7, undefined),
        item(8, later, { ref: 'aaa111' }), // closed by hand with the reviewed commit: no reviewer said it is fixed
      ],
    };
    expect(RI.gateOf(task).round).toBe(2);
    const d = scopeOf({ ...base, o: task, reviewed: true }).delta;
    expect((d.fixed ?? []).map((x: { key: string }) => x.key)).toEqual(['reviewer#1:H1', 'reviewer#1:H8']);
    expect(DR.reviewerLine(d)).toContain('reviewer#1:H1 (src/a.ts:1)');
  });

  // REVIEW-DELTA-1: a PARTIAL delivery, resumed with an owner answer (reason context), asked the way receive asks.
  it('a second PARTIAL delivery gets a delta once every reviewer reported on the first; else the whole package', () => {
    // As receive leaves it: a PARTIAL delivery has no review_sha, review_at or review_reviewers, only its noted commit and round.
    const task = { id: 'A', class: 'D', resumed: [{ reason: 'context', time: '2026-11-13T11:00:00.000Z' }], review_rounds: [{ sha: 'aaa111', round: 1 }] };
    const all = R.map((type) => said(type, 'aaa111', 1));
    const scope = (reports: unknown, over: Record<string, unknown> = {}) =>
      scopeOf({ ...base, o: task, forkOf: () => 'bbb222', reports, reviewed: (x: object) => RI.reviewComplete(x, reports), ...over });
    expect(scope(all)).toEqual({ delta: { from: 'aaa111', to: 'ccc333', round: null, findings: null, stale: true }, why: null });
    const high = said('reviewer', 'aaa111', 1, 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round other @ src/a.ts:3 | half is missing');
    const whole: [string, unknown, Record<string, unknown>, RegExp][] = [
      ['a first delivery', [], { o: { id: 'A' } }, /no earlier review/],
      ['one did not report', [all[0]], {}, /no earlier review/],
      ['nobody reported', [], {}, /no earlier review/],
      ['a report on another commit', [all[0], said('reviewer-tests', '999000', 1)], {}, /no earlier review/],
      ['reports that cannot be read', null, {}, /no earlier review/],
      ['rewritten history', all, { isAncestor: () => false }, /not an ancestor of the tip/],
      ['a reviewer that runs for the first time', all, { reviewers: [...R, 'reviewer-security'] }, /no earlier review/],
      ['the light reviewer has not read it', all, { reviewers: [...R, 'reviewer-light'] }, /no earlier review/],
      ['git gives no fork point', all, { forkOf: () => null }, /the base was merged into the branch/],
      // Nothing on the task tells a HIGH about unfinished work from another HIGH.
      ['an open HIGH', [high, all[1]], {}, /an open HIGH/],
    ];
    for (const [name, reports, over, why] of whole) expect(scope(reports, over), name).toMatchObject({ delta: null, why: expect.stringMatching(why) });
    // After a fix round: the delta too, open findings or not.
    expect(scope([high, all[1]], { o: { ...task, resumed: o.resumed } }).delta).toMatchObject({ from: 'aaa111', round: 1 });
    // A third PARTIAL: from the second when they all read it, else from the first, with the second's commits in it.
    const third = { o: { ...task, review_rounds: [...task.review_rounds, { sha: 'bbb111', round: 1 }] } };
    const second = R.map((type) => said(type, 'bbb111', 1));
    expect(scope([...all, ...second], third).delta).toMatchObject({ from: 'bbb111' });
    expect(scope([...all, second[0]], third).delta).toMatchObject({ from: 'aaa111' });
    // The same after a finished review of an older commit, and in the round after a fix.
    const done = { ...task, ...noFix, review_sha: '999000', resumed: o.resumed, review_rounds: [{ sha: '999000', round: 1 }, { sha: 'aaa111', round: 2 }] };
    expect(scope(R.map((type) => said(type, 'aaa111', 2)), { o: done }).delta).toMatchObject({ from: 'aaa111', stale: true });
    expect(scope(R.map((type) => said(type, '999000', 1)), { o: done }).delta).toMatchObject({ from: '999000', round: 1 });
  });

  // `reviewed` judges only the reports on the picked commit, from the reviewers that run now: the task's items know the rest.
  it('an open HIGH item gives the whole package without a fix round, whoever reported it and on whichever commit; a fix round keeps its delta', () => {
    const high = (key: string, over: object = {}) => ({ key, severity: 'H', file: 'src/a.ts', line: 3, text: 't', reviewer: key.split('#')[0], round: 1, sha: 'aaa111', status: 'open', ...over });
    const on = (sha: string) => R.map((type) => said(type, sha, 1));
    const twice = { id: 'A', class: 'D', resumed: [], review_rounds: [{ sha: 'aaa111', round: 1 }, { sha: 'bbb111', round: 1 }] };
    const scope = (task: object, reports: unknown) =>
      scopeOf({ ...base, o: task as typeof o, forkOf: () => 'bbb222', reports, reviewed: (x: object) => RI.reviewComplete(x, reports) }).delta;
    const rows: [string, object, unknown, object | null][] = [
      ['on an earlier commit than the last answered one', { ...twice, review_items: [high('reviewer#1:H1')] }, on('bbb111'), null],
      ['from a reviewer that does not run now', { ...noFix, review_items: [high('reviewer-security#1:H1')] }, on('aaa111'), null],
      ['the same HIGH closed', { ...twice, review_items: [high('reviewer#1:H1', { status: 'closed', disposition: { kind: 'rejected', ref: 'x' } })] }, on('bbb111'), { from: 'bbb111', stale: true }],
      ['open, after a fix round', { ...o, review_items: [high('reviewer#1:H1')] }, on('aaa111'), { from: 'aaa111', round: 1 }],
    ];
    for (const [name, task, reports, delta] of rows) {
      const got = scope(task, reports);
      if (delta) expect(got, name).toMatchObject(delta);
      else expect(got, name).toBeNull();
    }
  });

  it('open findings are listed for a delta without a fix round: the file, the package section and the reviewer line', () => {
    const item = (key: string, over: object = {}) => ({ key, severity: 'M', file: 'src/a.ts', line: 3, text: `text of ${key}`, status: 'open', ...over });
    const review_items = [item('reviewer#1:M1'), item('reviewer#1:L1', { severity: 'L' }), item('reviewer#1:M2', { status: 'closed', disposition: { kind: 'rejected', ref: 'x' } })];
    const d = scopeOf({ ...base, o: { ...noFix, review_items }, reviewed: true }).delta;
    expect(d.open).toBe(2);
    const file = DR.openFindingsText(RI.openItems({ review_items }));
    expect(file).toContain('reviewer#1:M1 M src/a.ts:3: text of reviewer#1:M1');
    expect(file).toContain('reviewer#1:L1 L src/a.ts:3');
    expect(file).not.toContain('reviewer#1:M2');
    for (const text of [DR.packageSection(d).join('\n'), DR.reviewerLine(d)]) {
      expect(text).toMatch(/previous-findings\.md.*2 open finding.*FIXED line closes only a finding of an earlier review round/);
      expect(text).not.toContain('text of');
    }
    expect(DR.openFindingsText([])).toBeNull();
    const none = scopeOf({ ...base, reviewed: true }).delta;
    expect(DR.packageSection(none).join('\n') + DR.reviewerLine(none)).not.toContain('previous-findings.md');
  });

  it('the reports are read only when they decide: a fix round, a rewritten history or the same tip never ask', () => {
    let asked = 0;
    const reviewed = () => {
      asked += 1;
      return true;
    };
    expect(scopeOf({ ...base, o, reviewed }).delta).toMatchObject({ round: 1 });
    expect(scopeOf({ ...base, isAncestor: () => false, reviewed }).delta).toBeNull();
    expect(scopeOf({ ...base, tip: 'aaa111', reviewed }).delta).toBeNull();
    expect(asked).toBe(0);
  });

  it('the stale delta has its own package section and reviewer line', () => {
    const d = { from: 'aaa1112223334445', to: 'ccc3334445556667', round: null, findings: null, stale: true };
    const text = DR.packageSection(d).join('\n');
    expect(text).toContain('## Delta review (commits after the last review)');
    expect(text).toContain('`git diff aaa111222333..ccc333444555`');
    expect(text).not.toContain('fix round ?');
    expect(DR.reviewerLine(d)).toMatch(/the last review is done, and diff\.patch holds only the commits after it/);
  });
});

describe('reviewRecord keeps review_at only for the same review round (REVIEW-SHA-1)', () => {
  const prev = { review_sha: 't', review_at: '2026-11-13T10:00:00.000Z', review_reviewers: ['reviewer', 'reviewer-tests'], resumed: [] as object[] };
  const now = '2026-11-13T12:00:00.000Z';
  const rec = (p: object, tip = 't', reviewers = ['reviewer-tests', 'reviewer']) => DR.reviewRecord({ tip, mergeBase: 'm', now, reviewers, prev: p });

  it('the same tip and reviewers with no fix round since keeps the time; a fix round, a new tip or other reviewers is new', () => {
    expect(rec(prev).review_at).toBe(prev.review_at);
    expect(rec({ ...prev, resumed: [{ reason: 'fix', time: '2026-11-13T11:00:00.000Z' }] }).review_at).toBe(now);
    expect(rec({ ...prev, resumed: [{ reason: 'context', time: '2026-11-13T11:00:00.000Z' }] }).review_at).toBe(prev.review_at);
    expect(rec(prev, 'u').review_at).toBe(now);
    expect(rec(prev, 't', ['reviewer']).review_at).toBe(now);
    expect(rec({ ...prev, review_at: 'garbage' }).review_at).toBe(now);
    expect(rec(null).review_at).toBe(now);
  });
});

describe('reviewRecord, packageSection and the reviewer prompt', () => {
  it('reviewRecord is what receive saves after it made reviewer prompts', () => {
    expect(DR.reviewRecord({ tip: 't', mergeBase: 'm', now: '2026-11-13T12:00:00.000Z', reviewers: ['reviewer'] })).toEqual({
      review_sha: 't',
      review_base: 'm',
      review_at: '2026-11-13T12:00:00.000Z',
      review_reviewers: ['reviewer'],
    });
  });

  it('a round where a subset of the earlier reviewers runs still gets the delta', () => {
    expect(scopeOf({ o, tip: 'ccc333', mergeBase: 'bbb222', isAncestor: yes, reviewers: ['reviewer'] }).delta).not.toBeNull();
  });

  it('no reviewer ran: there is no record, so the next round is not a delta of an unreviewed one', () => {
    expect(DR.reviewRecord({ tip: 't', mergeBase: 'm', now: 'n', reviewers: [] })).toBeNull();
  });

  it('the package section says what the delta holds and where the rest is', () => {
    const lines = DR.packageSection({ from: 'aaa1112223334445', to: 'ccc3334445556667', round: 1 }, { previousFindings: true });
    const text = lines.join('\n');
    expect(text).toContain('## Delta review (after fix round 1)');
    expect(text).toContain('`git diff aaa111222333..ccc333444555`');
    expect(text).toContain('previous-findings.md');
    expect(text).toContain('diff-full.patch');
    const without = DR.packageSection({ from: 'a', to: 'c', round: 2 }, { previousFindings: false }).join('\n');
    expect(without).toContain('The last review left no findings');
    expect(without).not.toMatch(/check/i);
  });

  it('a delta with findings to check asks for the FIXED line, in the package and the prompt; one without does not (FR-157)', () => {
    const d = { from: 'a', to: 'c', round: 1 };
    const ASK = /`FIXED: <key>, <key>`.*Leave out every finding you did not verify/;
    expect(DR.packageSection(d, { previousFindings: true }).join('\n')).toMatch(ASK);
    expect(DR.packageSection(d, { findingsUnavailable: true }).join('\n')).toMatch(ASK);
    expect(DR.reviewerLine({ ...d, findings: 'findings.md' })).toMatch(ASK);
    expect(DR.reviewerLine({ ...d, findingsUnavailable: true })).toMatch(ASK);
    for (const none of [DR.packageSection(d).join('\n'), DR.reviewerLine(d), DR.packageSection({ ...d, stale: true }).join('\n'), DR.reviewerLine({ ...d, stale: true })])
      expect(none).not.toMatch(/FIXED:/);
  });

  it('reviewPackageIndex and reviewerPrompt keep the whole-package text without delta and say delta with it', () => {
    const task = { id: 'A', class: 'K', title: 'T', branch: 'queue/A' };
    const full = L.reviewPackageIndex({ o: task, branch: 'queue/A', stat: '1 file', base: 'develop', migrFolder: null });
    expect(full).toContain('the whole diff (`git diff develop...<branch>`)');
    const delta = L.reviewPackageIndex({
      o: task,
      branch: 'queue/A',
      stat: '1 file',
      base: 'develop',
      migrFolder: null,
      delta: { from: 'aaa111', to: 'ccc333', round: 1 },
      deltaSection: DR.packageSection({ from: 'aaa111', to: 'ccc333', round: 1 }, { previousFindings: true }),
    });
    expect(delta).toContain('the commits since the last review (`git diff aaa111..ccc333`)');
    expect(delta).toContain('## Delta review (after fix round 1)');
    expect(delta).not.toContain('the whole diff');
    const p = L.reviewerPrompt({ o: task, type: 'reviewer', folder: 'scratch/rev-A' });
    expect(p).not.toMatch(/delta/i);
    const pd = L.reviewerPrompt({ o: task, type: 'reviewer', folder: 'scratch/rev-A', delta: { from: 'a', to: 'c', round: 1, findings: 'scratch/findings-A-r1.md' } });
    expect(pd).toMatch(/delta review after fix round 1/i);
    expect(pd).toContain('previous-findings.md');
  });
});

// TOKEN-19: previous-findings.md holds the last review's findings, never a gate brief; the package files are not the
// reviewers' output.
describe('TOKEN-19: the delta after a gate-red round, no findings, and the package files', () => {
  const review = { round: 1, reason: 'fix', cause: 'review-H', time: '2026-11-13T09:30:00.000Z', findings: 'scratch/findings-A-r1.md' };
  const gate = { round: 2, reason: 'fix', cause: 'gate-red', time: '2026-11-13T10:30:00.000Z', findings: 'scratch/findings-A-r2.md' };
  const args = { tip: 'ccc333', mergeBase: 'bbb222', isAncestor: yes, reviewers: R };

  it('a delta after a gate-red round gets the review findings of the round before it, and the gate brief on its own', () => {
    // The review round came before review_at: the receive that ended in the red gate saved a new review record.
    expect(scopeOf({ ...args, o: { ...o, resumed: [review, gate] } }).delta).toEqual({
      from: 'aaa111',
      to: 'ccc333',
      round: 2,
      findings: 'scratch/findings-A-r1.md',
      gate: 'scratch/findings-A-r2.md',
    });
    const infra = { ...gate, cause: 'gate-infra' };
    expect(scopeOf({ ...args, o: { ...o, resumed: [review, infra] } }).delta).toMatchObject({ findings: 'scratch/findings-A-r1.md' });
  });

  it('a gate-red round with no review round before it has no findings, never the gate log', () => {
    const d = scopeOf({ ...args, o: { ...o, resumed: [gate] } }).delta;
    expect(d.findings).toBeNull();
    expect(d.gate).toBe('scratch/findings-A-r2.md');
  });

  it('a review round after the gate round, and rounds without a cause, keep their own findings', () => {
    const later = { ...review, round: 3, time: '2026-11-13T11:00:00.000Z', findings: 'scratch/findings-A-r3.md' };
    expect(scopeOf({ ...args, o: { ...o, resumed: [gate, later] } }).delta).toEqual({
      from: 'aaa111', to: 'ccc333', round: 3, findings: 'scratch/findings-A-r3.md',
    });
    expect(DR.isGateRound({ cause: undefined })).toBe(false);
    expect(DR.isGateRound({ cause: 'review-M' })).toBe(false);
  });

  it('no findings: the one-line file text, no check instruction, and the gate file named only when it exists', () => {
    expect(DR.NO_FINDINGS_LINE.split('\n')).toHaveLength(1);
    const d = { from: 'a', to: 'c', round: 2, findings: null };
    expect(DR.reviewerLine(d)).not.toMatch(/check/i);
    expect(DR.reviewerLine(d)).toMatch(/left no findings/);
    const text = DR.packageSection(d, { previousFindings: false }).join('\n');
    expect(text).not.toMatch(/check/i);
    expect(text).not.toContain('previous-gate.md');
    expect(DR.packageSection(d, { previousFindings: false, previousGate: true }).join('\n')).toContain('previous-gate.md');
  });

  it('PREV-FINDINGS-1: a recorded findings file that cannot be read is unavailable, with the open items, never no findings', () => {
    const items = [
      { key: 'R1', severity: 'H', mark: 'before-merge', file: 'src/a.js', line: 12, text: 'unchecked error', status: 'open' },
      { key: 'R2', severity: 'M', file: 'src/b.js', text: 'missing test', status: 'open' },
    ];
    const r = DR.previousFindingsText({ recorded: true, readable: false, items });
    expect(r.state).toBe('unavailable');
    expect(r.text).toContain(DR.UNAVAILABLE_LINE);
    expect(r.text).toContain('R1 H before-merge src/a.js:12: unchecked error');
    expect(r.text).toContain('R2 M src/b.js: missing test');
    expect(r.text).not.toContain(DR.NO_FINDINGS_LINE);
    expect(DR.UNAVAILABLE_LINE.split('\n')).toHaveLength(1);
    const none = DR.previousFindingsText({ recorded: true, readable: false, items: [] });
    expect(none.state).toBe('unavailable');
    expect(none.text).toContain(DR.UNAVAILABLE_LINE);
    expect(none.text).toMatch(/no recorded review items/i);
    expect(none.text).not.toContain(DR.NO_FINDINGS_LINE);
  });

  it('PREV-FINDINGS-1: no recorded findings file is still "no findings"; a readable one is copied', () => {
    expect(DR.previousFindingsText({ recorded: false, readable: false, items: [{ key: 'R1' }] })).toEqual({ state: 'none', text: DR.NO_FINDINGS_LINE });
    expect(DR.previousFindingsText({ recorded: true, readable: true, items: [] }).state).toBe('copied');
  });

  it('AUD-B6-1: no recorded findings but an open H gives the open-items list, never "no findings"', () => {
    const items = [
      { key: 'reviewer#1:H1', severity: 'H', mark: 'fix-round', file: 'src/a.js', line: 3, text: 'window too long', status: 'open' },
      { key: 'reviewer#1:L1', severity: 'L', mark: 'defer', file: 'src/b.js', line: 4, text: 'naming', status: 'open' },
    ];
    const r = DR.previousFindingsText({ recorded: false, readable: false, items });
    expect(r.state).toBe('unavailable');
    expect(r.text).not.toContain(DR.NO_FINDINGS_LINE);
    expect(r.text).toContain(DR.NO_FILE_OPEN_LINE);
    expect(r.text).toContain('reviewer#1:H1 H fix-round src/a.js:3: window too long');
    // Only open LOWs (a green delta never closes them): still the one "no findings" line.
    expect(DR.previousFindingsText({ recorded: false, readable: false, items: [items[1]] })).toEqual({ state: 'none', text: DR.NO_FINDINGS_LINE });
  });

  it('AUD-B6-1: a recorded findings file gets the open keys it does not name appended', () => {
    const items = [
      { key: 'gap#4:H1', severity: 'H', mark: 'fix-round', file: 'src/push.js', line: 693, text: '90 min window', status: 'open' },
      { key: 'gap#5:H1', severity: 'H', mark: 'fix-round', file: 'src/push.js', line: 700, text: 'A2', status: 'open' },
      { key: 'tests#5:M1', severity: 'M', mark: 'mechanical', file: null, line: null, text: 'hook e2e', status: 'open', also: ['gap#5:M9'] },
      { key: 'gap#5:L1', severity: 'L', mark: 'defer', file: null, line: null, text: 'style', status: 'open' },
    ];
    const content = '# Fix brief\n- GAP#5:H1 keep the window\n- gap#5:M9 revoke list\n';
    const r = DR.previousFindingsText({ recorded: true, readable: true, items, content });
    expect(r.state).toBe('copied');
    expect(r.text).toBeNull();
    expect(r.append).toContain(DR.OPEN_NOT_NAMED_LINE);
    expect(r.append).toContain('gap#4:H1');
    expect(r.append).not.toContain('gap#5:H1 ');
    expect(r.append).not.toContain('tests#5:M1');
    // PL-FINDING-504: an open LOW too, under its own heading, so the reviewer has its key for the FIXED line.
    expect(r.append.split(DR.OPEN_LOW_NOT_NAMED_LINE)).toEqual([expect.stringContaining('gap#4:H1'), '\n- gap#5:L1 L defer -: style\n']);
    // Every open item named, or no content given: nothing to append.
    expect(DR.previousFindingsText({ recorded: true, readable: true, items, content: `${content} gap#4:H1 gap#5:L1` })).toEqual({ state: 'copied', text: null });
    expect(DR.previousFindingsText({ recorded: true, readable: true, items })).toEqual({ state: 'copied', text: null });
  });

  it('CDX-FIXED-CLOSE-1: an open H or M that could not be parsed is listed with its key, with and without a findings file', () => {
    const unread = { key: 'reviewer#1:X1', severity: 'M', mark: null, file: null, line: null, text: 'M1 M the check is gone', status: 'open', invalid: 'no " @ " after the class' };
    const line = '- reviewer#1:X1 M (not parsed: no " @ " after the class): M1 M the check is gone';
    // The only open item and no findings file: never "no findings".
    const none = DR.previousFindingsText({ recorded: false, readable: false, items: [unread] });
    expect(none.state).toBe('unavailable');
    expect(none.text).toContain(DR.NO_FILE_OPEN_LINE);
    expect(none.text).toContain(line);
    // A findings file without its key gets it appended; one that has the key does not.
    const read = (content: string, item: object = unread) => DR.previousFindingsText({ recorded: true, readable: true, items: [item], content });
    expect(read('# Findings\n- the check is gone\n').append).toContain(line);
    expect(read('- reviewer#1:X1 the check is gone')).toEqual({ state: 'copied', text: null });
    // An unparsed LOW, or one with no severity, is appended too, as a LOW: not one the reviewer must verify.
    for (const severity of ['L', undefined]) {
      const { append } = read('# Findings\n', { ...unread, severity });
      expect(append).toContain('- reviewer#1:X1 ');
      expect(append).toContain(DR.OPEN_LOW_NOT_NAMED_LINE);
      expect(append).not.toContain(DR.OPEN_NOT_NAMED_LINE);
    }
  });

  it('AUD-B6-1: a key is named only as a whole key: gap#5:H10 or xgap#5:H1 does not name gap#5:H1', () => {
    const items = [{ key: 'gap#5:H1', severity: 'H', mark: 'fix-round', file: 'a.js', line: 1, text: 't', status: 'open' }];
    // A hyphen before the key is part of a longer reviewer name (reviewer-tests#1:M1 never names tests#1:M1).
    for (const content of ['- gap#5:H10 other', '- xgap#5:H1 other', '- reviewer-gap#5:H1 other'])
      expect(DR.previousFindingsText({ recorded: true, readable: true, items, content }).append).toContain('gap#5:H1');
    for (const content of ['- gap#5:H1: fixed', '(GAP#5:H1)', 'gap#5:H1'])
      expect(DR.previousFindingsText({ recorded: true, readable: true, items, content })).toEqual({ state: 'copied', text: null });
  });

  it('PREV-FINDINGS-1: a delta marked unavailable never says "left no findings" in the package or the reviewer line', () => {
    const d = { from: 'a', to: 'c', round: 2, findings: null, findingsUnavailable: true };
    const line = DR.reviewerLine(d);
    expect(line).not.toMatch(/left no findings/);
    expect(line).toMatch(/unavailable/);
    expect(line).toContain('previous-findings.md');
    const text = DR.packageSection(d, { previousFindings: false, findingsUnavailable: true }).join('\n');
    expect(text).not.toMatch(/left no findings/);
    expect(text).toMatch(/unavailable/);
    expect(text).toContain('previous-findings.md');
    // The delta mark alone is enough for the package section too.
    expect(DR.packageSection(d).join('\n')).toMatch(/unavailable/);
  });

  it('the package files (diff-index.md, diffs/, the delta files) never count as reviewer output', () => {
    const names = [
      '00-package.md', 'mission.md', 'diff.patch', 'diff-index.md', 'diffs', 'files', 'trackReply.md', 'trackReport.md',
      'handover.md', 'diff-full.patch', 'previous-findings.md', 'previous-gate.md', 'reviewer-tests.md',
      'findings-reviewer.md', 'notes.md',
    ];
    expect(DR.reviewerOutputFiles(names)).toEqual(['findings-reviewer.md', 'notes.md']);
    expect(DR.reviewerOutputFiles(undefined)).toEqual([]);
  });

  // Fix round 1 (L1): the list cannot drift from what receive writes, and run.mjs (the fix-round prompt's "reviewers'
  // files") reads it instead of a hand list of its own. Source reads only, no process.
  it('PACKAGE_FILES holds every file receive writes into the package, and run.mjs uses it', () => {
    const ORCH = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator');
    const MERGE = path.join(ORCH, 'cli', 'merge');
    const written = new Set<string>();
    for (const f of fs.readdirSync(MERGE).filter((n) => n.endsWith('.mjs')))
      for (const m of fs.readFileSync(path.join(MERGE, f), 'utf8').matchAll(/path\.join\(folder, '([^']+)'/g)) written.add(m[1]);
    expect(written.size).toBeGreaterThan(5);
    for (const name of written) expect(DR.PACKAGE_FILES, name).toContain(name);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewIndex.js');
    expect(DR.PACKAGE_FILES).toContain(RI.INDEX_FILE);
    expect(DR.PACKAGE_FILES).toContain(RI.DIFFS_DIR);
    const run = fs.readFileSync(path.join(ORCH, 'cli', 'run.mjs'), 'utf8');
    expect(run).toMatch(/require\('\.\/lib\/deltaReview\.js'\)\.reviewerOutputFiles\(fs\.readdirSync\(reviewFolder\)\)/);
    expect(run).not.toMatch(/'00-package\.md',\s*\n\s*'mission\.md'/);
  });
});
