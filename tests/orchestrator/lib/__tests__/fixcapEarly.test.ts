// FIXCAP-EARLY-1 (FR-203): the fix round question is registered when the last reviewer report of the round is in, so the
// orchestrator asks the owner once, with its id. Unit level: no process and no file. The way through the CLI and the stop
// hook's child is in tests/orchestrator/__tests__/reviewItemsFlow.test.ts (FIXCAP-EARLY-1).
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { capQuestionFromStop, startCapCheck } from '../../../../plugin/scripts/orchestrator/hook-time.mjs';
import { chosenReviewersDone, itemsAfterReview, settleRoundQuestions } from '../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs';

const require = createRequire(import.meta.url);
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');
const M = require('../../../../plugin/scripts/orchestrator/lib/logic/monitor.js');
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');
const ER = require('../../../../plugin/scripts/orchestrator/lib/errorRoute.js');
const TF = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js');
const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');

type Any = Record<string, unknown>;
const SHA = 'a'.repeat(40);
const REVIEW_AT = '2026-12-26T01:43:00.000Z';
const finding = (cls: string, more: Any = {}) => ({
  key: 'reviewer#1:M1', code: 'M1', severity: 'M', mark: 'fix-round', class: cls, text: 'The refusal is too wide.', status: 'open', reviewer: 'reviewer', round: 1, ...more,
});
const task = (more: Any = {}) => ({
  id: 'T-1', title: 'Task T-1', class: 'D', status: 'review', review_at: REVIEW_AT, review_sha: SHA, review_reviewers: ['reviewer', 'reviewer-security'], review_items: [finding('security-design')], ...more,
});
const report = (type: string, more: Any = {}) => ({
  type, time: '2026-12-26T01:46:00.000Z', bound: { sha: SHA, round: 1 }, report: { counts: { H: 0, M: 1, L: 0 }, items: [], note: null }, ...more,
});
const BOTH = [report('reviewer'), report('reviewer-security')];
const queueOf = (o: Any, more: Any = {}) => ({ tasks: [o], resolved: [], question: {}, ...more }) as Any & { question: Record<string, Any> };
const capOf = (o: Any, { queue = queueOf(o), reports = BOTH as unknown, cfg = {} }: { queue?: Any; reports?: unknown; cfg?: Any } = {}) =>
  DC.capToAsk(o, queue, cfg, { reports, causes: ER.resumeCauses(o) });

describe('capToAsk: when the next fix round needs the owner', () => {
  it('asks once the last reviewer report is in, not before', () => {
    expect(capOf(task(), { reports: [report('reviewer')] })).toBeNull();
    expect(capOf(task(), { reports: null })).toBeNull();
    expect(capOf(task())).toMatchObject({ allowed: false, questionId: 'T-1.fixcap0', reason: 'owner-call' });
  });

  it('a report for another commit or round is not in', () => {
    expect(capOf(task(), { reports: [report('reviewer'), report('reviewer-security', { bound: { sha: 'b'.repeat(40), round: 1 } })] })).toBeNull();
  });

  it('a round that needs no owner registers no question', () => {
    expect(capOf(task({ review_items: [finding('correctness')] }))).toBeNull();
    expect(capOf(task({ review_items: [] }))).toBeNull();
    expect(capOf(task({ review_items: [finding('security-design', { status: 'fixed' })] }))).toBeNull();
    expect(capOf(task({ review_items: [finding('security-design', { mark: 'defer', severity: 'L' })] }))).toBeNull();
  });

  it('a mechanical design finding asks nothing next to a code one, and the question about another finding leaves it out (FIXCAP-MECH-1)', async () => {
    const mech = finding('security-design', { key: 'reviewer#1:M2', code: 'M2', mark: 'mechanical', text: 'One path still lets it through.' });
    expect(capOf(task({ review_items: [finding('correctness'), mech] }))).toBeNull();
    const o = task({ review_items: [finding('security-design'), mech] }) as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }));
    const text = queue.question['T-1.fixcap0'].text as string;
    expect(text).toContain('reviewer#1:M1');
    expect(text).not.toContain('reviewer#1:M2');
    // The pulse then reads its OWNER CALL line as asked: the mechanical one is no part of it.
    const { ownerOnlyLines } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
    expect(ownerOnlyLines(queue, ["OWNER CALL T-1: an open finding needs the owner's call (security-design)."]).size).toBe(1);
  });

  it('a LOW design finding asks nothing next to a code one, and the question about another finding leaves it out (ERR-ROUTE-LOW-1)', () => {
    const low = finding('security-design', { key: 'reviewer#1:L1', code: 'L1', severity: 'L', mark: 'before-merge', text: 'The list line should show more text.' });
    expect(capOf(task({ review_items: [finding('correctness'), low] }))).toBeNull();
    const o = task({ review_items: [finding('security-design'), low] }) as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }));
    const text = queue.question['T-1.fixcap0'].text as string;
    expect(text).toContain('reviewer#1:M1');
    expect(text).not.toContain('reviewer#1:L1');
  });

  it('a round whose newest reports have no HIGH or MEDIUM registers no question, also with an older finding open', () => {
    const clean = { report: { counts: { H: 0, M: 0, L: 1 }, items: [], note: null } };
    expect(capOf(task(), { reports: [report('reviewer', clean), report('reviewer-security', clean)] })).toBeNull();
    // A reviewer that ran again: its newest report counts, in any order.
    const again = report('reviewer', { ...clean, time: '2026-12-26T01:48:00.000Z' });
    expect(capOf(task(), { reports: [again, report('reviewer'), report('reviewer-security', clean)] })).toBeNull();
    expect(capOf(task(), { reports: [report('reviewer', clean), report('reviewer-security')] })).toMatchObject({ questionId: 'T-1.fixcap0' });
    const high = { report: { counts: { H: 1, M: 0, L: 0 }, items: [], note: null } };
    expect(capOf(task(), { reports: [report('reviewer', high), report('reviewer-security', clean)] })).toMatchObject({ questionId: 'T-1.fixcap0' });
  });

  it('a task that is not waiting for its next round registers no question', () => {
    expect(capOf(task({ status: 'running' }))).toBeNull();
    expect(capOf(task({ review_reviewers: [] }))).toBeNull();
    // The round has started: the task is still in review until its agent runs.
    expect(capOf(task({ resumed: [{ round: 1, reason: 'fix', time: '2026-12-26T01:47:00.000Z' }] }))).toBeNull();
    expect(capOf(task({ attempts: [{ state: 'reserved', round: 1 }] }))).toBeNull();
    // The owner holds the task, and at the hard limit a review with nothing left to fix (reviewer-tests#3:L1).
    expect(capOf(task({ hold: { reason: 'wait for me' } }))).toBeNull();
    expect(capOf(task({ review_items: [] }), { cfg: { maxFixRounds: 0, errorRoute: { mode: 'ask' } } })).toBeNull();
  });

  it('at the hard limit code findings ask too, as resume does', () => {
    const o = task({ review_items: [finding('correctness')] });
    expect(capOf(o, { cfg: { maxFixRounds: 0, errorRoute: { mode: 'ask' } } })).toMatchObject({ questionId: 'T-1.fixcap0', reason: 'mode-ask' });
  });

  it('an answered question is not asked again, yes or no', () => {
    const o = task();
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }));
    for (const answer of ['Keep the guard as it is today', 'Take it over']) {
      const said = { ...queue, resolved: ['T-1.fixcap0'], resolutions: { 'T-1.fixcap0': { answer, by: 'owner', time: '2026-12-26T01:50:00.000Z' } } };
      expect(capOf(o, { queue: said })).toBeNull();
    }
  });
});

describe('askCapQuestion: the one way to register it', () => {
  it('twice (the last report and resume) is one question with the same id, text and time', () => {
    const o = task() as Any;
    const queue = queueOf(o);
    expect(DC.askCapQuestion(queue, o, capOf(o, { queue })).error).toEqual([]);
    const first = structuredClone(queue.question);
    expect(DC.askCapQuestion(queue, o, DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) })).error).toEqual([]);
    expect(queue.question).toEqual(first);
    expect(Object.keys(queue.question)).toEqual(['T-1.fixcap0']);
    expect(o.waiting_on).toEqual(['T-1.fixcap0']);
    expect(o.blocks).toMatchObject([{ code: 'owner-question', registered: ['T-1.fixcap0'] }]);
  });

  it('capQuestionLines prints the whole question and asks for the id in the question sentence', () => {
    const o = task();
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }));
    const text = DC.capQuestionLines(queue, 'T-1.fixcap0', { cli: 'ravenseat' }).join('\n');
    const q = queue.question['T-1.fixcap0'] as { text: string; choices: string[]; context: string };
    for (const part of [q.text, q.context, ...q.choices]) expect(text).toContain(part);
    expect(text).toContain('T-1.fixcap0 in the sentence that ends in "?"');
  });
});

// ASK-ONCE-1 (FR-235): the owner got the track's own question and a fix round question about the same gap. The second is
// registered at once and shown when the first is answered (logic/questions.js questionHidden, trackAsksFirst).
describe("a fix round question about a design finding is shown after the track's own question", () => {
  const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js');
  const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js');
  const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js');
  const NOW = Date.parse('2026-12-26T02:00:00.000Z');
  const OWN = { type: 'question', text: 'Accept the gap?', track: 'T-1', added_at: '2026-12-26T01:40:00.000Z' };
  const ANSWERED = { resolved: ['Q-OWN'], resolutions: { 'Q-OWN': { answer: 'Accept it', by: 'owner', time: '2026-12-26T01:50:00.000Z' } } };
  const CAP = 'T-1.fixcap0';
  /** Task T-1 with the fix round question registered early beside `question`. */
  const asked = (question: Any, { cls = 'security-design', more = {} as Any, cfg = {} as Any } = {}) => {
    const o = task({ review_items: [finding(cls)], ...more }) as Any;
    const queue = queueOf(o, { question: { ...question } });
    expect(DC.askCapQuestion(queue, o, capOf(o, { queue, cfg }), { early: true }).error).toEqual([]);
    expect(queue.question[CAP]).toBeTruthy();
    return { o, queue };
  };
  /** The question ids decide, the board, and the pulse show. */
  const shown = async (queue: Any) => {
    const { ownerLine } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/format.mjs');
    const box = B.board(queue, { now: NOW }).inbox;
    const board = box.question.map((x: Any) => x.sp).sort();
    expect(D.decisions(box).filter((x: Any) => x.verb === 'decide').map((x: Any) => x.id).sort()).toEqual(board);
    expect(OW.waitingOnYouLine(queue).split('\n')[0]).toContain(`${board.length} waiting on you: `);
    for (const id of [CAP, 'Q-OWN']) expect(OW.waitingOnYouLine(queue).includes(id), id).toBe(board.includes(id));
    expect(ownerLine(queue, [])).toContain(`${board.length} open question(s)`);
    return board;
  };

  it.each(['security-design', 'architecture'])('a %s finding: registered at once, shown by itself once the first is answered', async (cls) => {
    const { o, queue } = asked({ 'Q-OWN': OWN }, { cls });
    expect(o.waiting_on).toEqual([CAP]);
    expect(await shown(queue)).toEqual(['Q-OWN']);
    expect(DC.capQuestionLines(queue, CAP)).toEqual([
      `OWNER QUESTION ${CAP} is registered. Do not ask ${CAP} yet: the task's own track asks first (Q-OWN). It is shown by itself when that is answered.`,
    ]);
    // Only the answer: no other call opens it.
    expect(Q.resolve(queue, ['Q-OWN'], { answer: 'Accept it', by: 'owner' }).error).toEqual([]);
    expect(await shown(queue)).toEqual([CAP]);
    expect(DC.capQuestionLines(queue, CAP).join('\n')).toContain('Ask the owner once');
  });

  it('the orchestrator cannot close the finding around it while it waits (reviewer-security#1:M1)', () => {
    // Also in the first review-item call, before any line about it is printed (reviewer-security#2:L1).
    const { o, queue } = asked({ 'Q-OWN': OWN });
    expect(queue.question[CAP]).not.toHaveProperty('early');
    o.review_items = [finding('security-design', { status: 'rejected' })];
    expect(DC.capNotNeeded(queue, o)).toBe(false);
    o.review_items = [finding('security-design', { status: 'closed', disposition: { kind: 'fixed', ref: SHA } })];
    expect(DC.capNotNeeded(queue, o)).toBe(true);
  });

  it.each(['H', 'M'])('a finding with severity %s stays open meanwhile, and the merge names it', (severity) => {
    const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
    const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');
    const { o, queue } = asked({ 'Q-OWN': OWN }, { more: { review_items: [finding('security-design', { severity })] } });
    for (const more of [{}, ANSWERED]) {
      Object.assign(queue, more);
      expect(RI.refusalLines(o).join('\n')).toContain(`reviewer#1:M1 ${severity} fix-round`);
      // By default an open M is a warning at merge that names it, and an H is the stop above.
      if (severity === 'M') expect(MG.reviewItemsSoft(o, {})).toContain('(reviewer#1:M1)');
      else expect(MG.reviewItemsSoft(o, {})).toBeNull();
      expect(DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) }).allowed).toBe(false);
    }
  });

  it("only an open question of type question from this task's own track hides it, from any round", () => {
    const attempts = [
      { id: 'a1', role: 'track', round: 0, state: 'ended', reserved: '2026-12-26T00:00:00.000Z' },
      { id: 'a2', role: 'track', round: 1, state: 'ended', reserved: '2026-12-26T01:30:00.000Z' },
    ];
    const hidden = (question: Any, more: Any = { attempts, review_items: [finding('security-design', { round: 1 })] }) => Q.questionHidden(asked(question, { more }).queue, CAP);
    expect(hidden({ 'Q-OWN': OWN })).toBe(true);
    // Asked in round 0 and still open: resume does not wait for it, so decide still shows it (reviewer#2:H1).
    expect(hidden({ 'Q-OWN': { ...OWN, added_at: '2026-12-26T01:00:00.000Z' } })).toBe(true);
    const others: Any[] = [
      {}, { 'Q-OWN': null }, { 'Q-2': { ...OWN, track: 'T-2' } }, { 'Q-3': { ...OWN, track: undefined } }, { 'CP-1': { ...OWN, after: ['T-9'] } },
      ...['condition', 'lawyer', 'owner-task'].map((type) => ({ 'Q-OWN': { ...OWN, type } })),
    ];
    for (const question of others) expect(hidden(question), JSON.stringify(question)).toBe(false);
  });

  // reviewer-security#3:L1: with the task's id on it, a fix round question waited for itself and nobody saw it.
  it("a round question of the task that carries the track's id hides neither itself nor another one", () => {
    const { queue } = asked({});
    queue.question[CAP].track = 'T-1';
    expect(Q.questionHidden(queue, CAP)).toBe(false);
    queue.question['T-1.plateau1'] = { type: 'question', text: 'Stuck?', source: 'fix-round plateau (T-1)', track: 'T-1' };
    queue.question['T-1.fixcap3'] = { ...queue.question[CAP] };
    expect(Q.trackAsksFirst(queue, CAP)).toEqual([]);
    queue.question['Q-OWN'] = OWN;
    expect(Q.trackAsksFirst(queue, CAP)).toEqual(['Q-OWN']);
  });

  it('another question is never hidden: the hard limit for code findings, a plateau, a list that cannot be read', () => {
    const cfg = { maxFixRounds: 0, errorRoute: { mode: 'ask' } };
    expect(Q.questionHidden(asked({ 'Q-OWN': OWN }, { cls: 'correctness', cfg }).queue, CAP)).toBe(false);
    const { queue } = asked({ 'Q-OWN': OWN });
    queue.question['T-1.plateau0'] = { type: 'question', text: 'Stuck?', source: 'fix-round plateau (T-1)' };
    for (const id of ['T-1.plateau0', 'Q-OWN', 'Q-GONE']) expect(Q.questionHidden(queue, id), id).toBe(false);
    for (const question of [undefined, null, 'damaged']) expect(Q.questionHidden({ ...queue, question }, CAP)).toBe(false);
    expect(Q.questionHidden({ ...queue, tasks: undefined }, CAP)).toBe(false);
  });
});

describe('capNotNeeded: the question goes away with the finding it asked about', () => {
  const asked = () => {
    const o = task() as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
    return { o, queue };
  };
  const idle = (o: Any, queue: Any) => DC.capNotNeeded(queue, o);

  it('kept while the finding is open, withdrawn when it is closed, never when it is answered', () => {
    const { o, queue } = asked();
    expect(idle(o, queue)).toBe(false);
    o.review_items = [finding('security-design', { status: 'rejected' })];
    expect(idle(o, queue)).toBe(true);
    expect(idle(o, { ...queue, resolved: ['T-1.fixcap0'] })).toBe(false);
  });

  it('withdrawn when its finding is mechanical by now, kept while it is HIGH, tagged or without a severity (FIXCAP-MECH-1)', () => {
    const { o, queue } = asked();
    for (const more of [{ severity: 'H' }, { text: '[security-design] The refusal is too wide.' }, { severity: undefined }]) {
      o.review_items = [finding('security-design', { mark: 'mechanical', ...more })];
      expect(idle(o, queue), JSON.stringify(more)).toBe(false);
    }
    o.review_items = [finding('security-design', { mark: 'mechanical' })];
    expect(idle(o, queue)).toBe(true);
  });

  it('withdrawn when its finding is a LOW by now, whatever its mark (ERR-ROUTE-LOW-1)', () => {
    const { o, queue } = asked();
    for (const mark of ['before-merge', 'fix-round']) {
      o.review_items = [finding('security-design', { severity: 'L', mark })];
      expect(idle(o, queue), mark).toBe(true);
    }
  });

  it('a plateau question of the task is never taken away with it', () => {
    const { o, queue } = asked();
    queue.question['T-1.plateau1'] = { text: 'T-1 (x): stuck?', source: 'fix-round plateau (T-1)' };
    o.review_items = [];
    expect(idle(o, queue)).toBe(false);
  });

  it('a question resume asked stays for the owner, whatever closes the finding: about a finding and at the hard limit', () => {
    for (const [cls, cfg] of [['security-design', {}], ['correctness', { maxFixRounds: 0, errorRoute: { mode: 'ask' } }]] as [string, Any][])
      for (const [early, gone] of [[true, true], [false, false]]) {
        const o = task({ review_items: [finding(cls)] }) as Any;
        const queue = queueOf(o);
        DC.askCapQuestion(queue, o, capOf(o, { queue, cfg }), { early: true });
        if (!early) DC.askCapQuestion(queue, o, DC.fixCap(o, queue, cfg, { causes: ER.resumeCauses(o) }));
        expect(idle(o, queue)).toBe(false);
        o.review_items = [finding(cls, { status: 'rejected' })];
        expect(idle(o, queue), `${cls} early=${early}`).toBe(gone);
      }
  });

  // Fix round 2 (reviewer-security#2:L1): a question printed for the owner went away with an orchestrator's --reject.
  it('a question about a finding that was printed for the owner stays; one nobody has seen, or without a finding, does not', () => {
    for (const [cls, cfg, shown, gone] of [
      ['security-design', {}, 'T-1.fixcap0', false],
      ['security-design', {}, null, true],
      ['correctness', { maxFixRounds: 0, errorRoute: { mode: 'ask' } }, 'T-1.fixcap0', true],
    ] as [string, Any, string | null, boolean][]) {
      const o = task({ review_items: [finding(cls)] }) as Any;
      const queue = queueOf(o);
      DC.askCapQuestion(queue, o, capOf(o, { queue, cfg }), { early: true });
      expect(DC.capQuestionSeen(queue, o, shown)).toBe(true);
      expect((o.blocks as Any[])[0]).not.toHaveProperty('early');
      expect(DC.capQuestionSeen(queue, o, shown), 'the second time nothing changes').toBe(false);
      o.review_items = [finding(cls, { status: 'rejected' })];
      expect(idle(o, queue), `${cls} shown=${shown}`).toBe(gone);
    }
  });

  // OWNER-ASK-FIX-1 (FR-213): the question held a task whose findings were all fixed.
  it.each([['resume asked', false], ['printed', true]])('a question %s is withdrawn when every finding it names is fixed, not when one was only rejected or moved', (_name, printed) => {
    const two = (a: Any, b: Any) => [finding('security-design', a), finding('security-design', { key: 'reviewer#1:M2', code: 'M2', text: 'The refusal is too narrow.', ...b })];
    const closed = (kind: string) => ({ status: 'closed', disposition: { kind, ref: SHA } });
    const o = task({ review_items: two({}, {}) }) as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: printed });
    if (printed) expect(DC.capQuestionSeen(queue, o, 'T-1.fixcap0')).toBe(true);
    for (const [a, b] of [[closed('fixed'), {}], [closed('fixed'), closed('rejected')], [closed('fixed'), closed('task')], [closed('fixed'), closed('batch')]]) {
      o.review_items = two(a, b);
      expect(idle(o, queue), JSON.stringify(b)).toBe(false);
    }
    o.review_items = two(closed('fixed'), closed('fixed'));
    expect(idle(o, queue)).toBe(true);
    expect(DC.withdrawRoundQuestions(queue, o)).toEqual(['T-1.fixcap0']);
    expect(o.waiting_on).toEqual([]);
    expect((o.blocks as Any[]).filter((b) => !b.to)).toEqual([]);
  });

  it('an early question leaves a blocker of another kind open', () => {
    const o = task({ blocks: [{ code: 'gate-red', from: REVIEW_AT }] }) as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
    expect(Object.keys(queue.question)).toEqual(['T-1.fixcap0']);
    expect(o.blocks).toEqual([{ code: 'gate-red', from: REVIEW_AT }]);
  });
});

// FIXCAP-MOOT-1 (FR-267): a question the owner had seen stayed open until the task was done, also with nothing left to ask.
// Fix round 1 (reviewer-security#1:M1): a MEDIUM or HIGH the orchestrator closed without a fix keeps it.
describe('settleRoundQuestions: a question the owner has seen closes when each finding it names is fixed or a closed LOW', () => {
  const ID = 'T-1.fixcap0';
  const M2 = { key: 'reviewer#1:M2', code: 'M2', text: 'The refusal is too narrow.' };
  const closedAs = (kind: string, more: Any = {}) => ({ status: 'closed', disposition: { kind, ref: kind === 'fixed' ? SHA : 'x' }, ...more });
  const lowClosed = closedAs('rejected', { severity: 'L' });
  const two = (a: Any, b: Any) => [finding('security-design', a), finding('security-design', { ...M2, ...b })];
  const causes = (o: Any) => ({ causes: ER.resumeCauses(o) });
  /** Task T-1 with the question resume asked about `items`, so the owner has seen it. */
  const asked = (items: Any[] = [finding('security-design')], cfg: Any = {}) => {
    const o = task({ review_items: items }) as Any;
    const queue = queueOf(o) as Any & { question: Record<string, Any>; resolved: string[]; resolutions?: Record<string, Any> };
    expect(DC.askCapQuestion(queue, o, DC.fixCap(o, queue, cfg, causes(o))).error).toEqual([]);
    expect(Object.keys(queue.question)).toEqual([ID]);
    return { o, queue };
  };
  const settle = (queue: Any) => settleRoundQuestions(queue, 'T-1');
  const NOTHING = { withdrawn: [], closed: [], opened: [] };
  const openBlocks = (o: Any) => (o.blocks as Any[]).filter((b) => !b.to);

  it('closed by the system with a note of why, never as an answer from the owner, and the task waits for it no more', () => {
    const { o, queue } = asked(two({}, {}));
    o.review_items = two(closedAs('fixed'), { severity: 'L' });
    expect(settle(queue), 'one named finding is still open').toEqual(NOTHING);
    expect(queue.resolved).toEqual([]);
    o.review_items = two(closedAs('fixed'), closedAs('task', { severity: 'L' }));
    expect(settle(queue)).toEqual({ ...NOTHING, closed: [ID] });
    expect(queue.resolved).toEqual([ID]);
    expect(queue.resolutions?.[ID]).toEqual({ time: expect.any(String), answer: 'no answer needed: reviewer#1:M1, reviewer#1:M2 closed', by: 'system', logged: true });
    expect(o.waiting_on).toEqual([]);
    expect(openBlocks(o)).toEqual([]);
    expect(settle(queue), 'the second time nothing changes').toEqual(NOTHING);
  });

  it.each(['rejected', 'task', 'batch'])('a named MEDIUM or HIGH closed as %s keeps the question and its hold until the owner answers', (kind) => {
    // No severity, and an L that may be another finding's (`invalid`), count as more than a LOW.
    for (const more of [{}, { severity: 'H' }, { severity: undefined }, { severity: 'L', invalid: 'no line' }])
      for (const first of [lowClosed, closedAs('fixed')]) {
        const { o, queue } = asked(two({}, {}));
        const before = structuredClone(queue.question);
        o.review_items = two(first, closedAs(kind, more));
        expect(settle(queue), JSON.stringify(more)).toEqual(NOTHING);
        expect(queue.question).toEqual(before);
        expect(queue.resolved).toEqual([]);
        expect(o.waiting_on).toEqual([ID]);
        expect(openBlocks(o)).toMatchObject([{ code: 'owner-question', registered: [ID] }]);
        expect(Q.resolve(queue, [ID], { choice: '1', by: 'owner' }).error).toEqual([]);
        expect(openBlocks(o)).toEqual([]);
      }
  });

  it('it stays closed at the next resume, and is no yes to that round or a later one', () => {
    const { o, queue } = asked();
    o.review_items = [finding('security-design', lowClosed)];
    settle(queue);
    expect(DC.systemClosedRounds(queue, o)).toEqual([]);
    expect(DC.answerAllowsRound(queue, ID)).toBe(false);
    // Another finding for the owner in the same round, and in the next one: each gets a question of its own.
    o.review_items = [finding('security-design', lowClosed), finding('security-design', M2)];
    expect(DC.fixCap(o, queue, {}, causes(o))).toMatchObject({ allowed: false, questionId: 'T-1.fixcap0.2', openText: null });
    o.resumed = [{ round: 1, reason: 'fix', time: '2026-12-26T01:59:00.000Z' }];
    expect(DC.fixCap(o, queue, {}, causes(o))).toMatchObject({ allowed: false, questionId: 'T-1.fixcap1' });
    // The round limit names no finding: it asks too, and does not read the closed question as a no.
    o.resumed = [];
    o.review_items = [finding('security-design', lowClosed), finding('correctness', M2)];
    expect(DC.fixCap(o, queue, { maxFixRounds: 0, errorRoute: { mode: 'ask' } }, causes(o))).toMatchObject({ allowed: false, questionId: 'T-1.fixcap0.2' });
  });

  it('opened again with one of its findings, in its own round; in a later round that round asks', () => {
    const { o, queue } = asked(two({}, {}));
    const before = structuredClone(queue.question);
    o.review_items = two(closedAs('fixed'), lowClosed);
    settle(queue);
    o.review_items = two({}, lowClosed);
    const later = structuredClone(queue) as typeof queue;
    expect(settle(queue)).toEqual({ ...NOTHING, opened: [ID] });
    expect(queue.question).toEqual(before);
    expect(queue.resolved).toEqual([]);
    expect(queue.resolutions).toEqual({});
    expect(o.waiting_on).toEqual([ID]);
    expect(openBlocks(o)).toMatchObject([{ code: 'owner-question', registered: [ID] }]);
    expect(DC.fixCap(o, queue, {}, causes(o))).toMatchObject({ allowed: false, questionId: ID, openText: before[ID].text });
    expect(Q.resolve(queue, [ID], { choice: '1', by: 'owner' }).error).toEqual([]);
    expect(openBlocks(o)).toEqual([]);

    const x = (later as unknown as { tasks: Any[] }).tasks[0];
    x.resumed = [{ round: 1, reason: 'fix', time: '2026-12-26T01:59:00.000Z' }];
    expect(settle(later)).toEqual(NOTHING);
    expect(DC.fixCap(x, later, {}, causes(x))).toMatchObject({ allowed: false, questionId: 'T-1.fixcap1' });
  });

  it('left alone: answered, about the number of rounds, a plateau, and a named finding the task no longer has', () => {
    const answered = asked();
    Q.resolve(answered.queue, [ID], { choice: '1', by: 'owner' });
    const said = structuredClone(answered.queue.resolutions);
    answered.o.review_items = [finding('security-design', lowClosed)];
    expect(settle(answered.queue)).toEqual(NOTHING);
    expect(answered.queue.resolutions).toEqual(said);

    const cap = asked([finding('correctness')], { maxFixRounds: 0, errorRoute: { mode: 'ask' } });
    cap.o.review_items = [finding('correctness', lowClosed)];
    expect(settle(cap.queue)).toEqual(NOTHING);

    const gone = asked();
    gone.o.review_items = [];
    expect(settle(gone.queue)).toEqual(NOTHING);
    expect(settleRoundQuestions(gone.queue, 'T-2'), 'an unknown task').toEqual(NOTHING);
  });

  it('several questions on one task: only the one whose findings are all closed', () => {
    const { o, queue } = asked();
    queue.question['T-1.plateau1'] = { type: 'question', text: 'T-1 (x): stuck?', source: 'fix-round plateau (T-1)' };
    queue.question['T-1.fixcap0.2'] = { ...queue.question[ID], text: String(queue.question[ID].text).replaceAll('reviewer#1:M1', 'reviewer#1:M2') };
    o.waiting_on = [ID, 'T-1.fixcap0.2', 'T-1.plateau1'];
    (o.blocks as Any[])[0].registered = [...(o.waiting_on as string[])];
    o.review_items = two(lowClosed, {});
    expect(settle(queue)).toEqual({ ...NOTHING, closed: [ID] });
    expect(queue.resolved).toEqual([ID]);
    expect(o.waiting_on).toEqual(['T-1.fixcap0.2', 'T-1.plateau1']);
    expect(openBlocks(o)).toMatchObject([{ registered: ['T-1.fixcap0.2', 'T-1.plateau1'] }]);
  });

  it('every finding fixed: the question is withdrawn, as before', () => {
    const { o, queue } = asked();
    o.review_items = [finding('security-design', { status: 'closed', disposition: { kind: 'fixed', ref: SHA } })];
    expect(settle(queue)).toEqual({ ...NOTHING, withdrawn: [ID] });
    expect(queue.question).toEqual({});
  });
});

// Fix round 2 (reviewer-security#2:M1): the next question of the round got the id of the withdrawn one, so an owner line
// that named the old question passed as an answer to the new one.
describe('a withdrawn question id is never used again in the same round', () => {
  const ALLOW = finding('security-design', { key: 'reviewer-security#1:M1', text: 'Lets the guard allow a push.', reviewer: 'reviewer-security' });
  const ask = (queue: Any, o: Any, early = true, cfg: Any = {}) => {
    const cap = DC.fixCap(o, queue, cfg, { causes: ER.resumeCauses(o) });
    expect(DC.askCapQuestion(queue, o, cap, { early }).error).toEqual([]);
    return cap.questionId as string;
  };
  const withdrawn = () => {
    const o = task() as Any;
    const queue = queueOf(o);
    expect(ask(queue, o)).toBe('T-1.fixcap0');
    expect(DC.withdrawRoundQuestions(queue, o)).toEqual(['T-1.fixcap0']);
    o.review_items = [ALLOW];
    return { o, queue };
  };

  it('the early question and resume both take the next id, every time', () => {
    for (const early of [true, false]) {
      const { o, queue } = withdrawn();
      expect(capOf(o, { queue })).toMatchObject({ questionId: 'T-1.fixcap0.2' });
      expect(ask(queue, o, early)).toBe('T-1.fixcap0.2');
      expect(ask(queue, o, false), 'still open: the same question').toBe('T-1.fixcap0.2');
      expect(Object.keys(queue.question)).toEqual(['T-1.fixcap0.2']);
      DC.withdrawRoundQuestions(queue, o);
      expect(ask(queue, o, early)).toBe('T-1.fixcap0.3');
    }
  });

  it('a question about the cap alone, and the rule without causes, skip it too', () => {
    const { o, queue } = withdrawn();
    o.review_items = [finding('correctness')];
    expect(ask(queue, o, true, { maxFixRounds: 0, errorRoute: { mode: 'ask' } })).toBe('T-1.fixcap0.2');
    expect(DC.fixCap(o, queue, { maxFixRounds: 0 })).toMatchObject({ allowed: false, questionId: 'T-1.fixcap0.2' });
  });

  it('an owner line that named the withdrawn question is late for the new one', () => {
    const line = { text: 'T-1.fixcap0: keep it', at: Date.parse('2026-12-26T01:48:50.000Z'), asked: 'T-1.fixcap0: keep the guard?' };
    const late = (id: string) => OC.lateQuestions({ name: 'resolve', args: [id, '--choice', '1', '--by', 'owner'] }, line, () => ({ added_at: '2026-12-26T01:48:57.000Z' }));
    const { o, queue } = withdrawn();
    expect(late(ask(queue, o))).toEqual(['T-1.FIXCAP0.2']);
  });

  it('its answer allows the round, and lasts in the next one', () => {
    const { o, queue } = withdrawn();
    ask(queue, o);
    expect(Q.resolve(queue, ['T-1.fixcap0.2'], { choice: '1', by: 'owner' }).error).toEqual([]);
    expect(DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) })).toMatchObject({ allowed: true, byOwner: true, questionId: 'T-1.fixcap0.2' });
    o.resumed = [{ round: 1, reason: 'fix', time: '2026-12-26T01:59:00.000Z' }];
    expect(DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) })).toMatchObject({ allowed: true, carried: true, questionId: 'T-1.fixcap0.2' });
  });

  it('only the queue sets the record, never a new task or a track', () => {
    expect(TF.queueOwned('track')).toContain('withdrawn_questions');
    expect(TF.dropQueueOwned({ id: 'T-1', withdrawn_questions: [] })).toEqual(['withdrawn_questions']);
  });
});

// Fix round 2 (reviewer#2:L1): the first look left out what a green delta review closes, so the hook registered the items
// of a round that needs no owner and the pulse then took the reports for read.
describe('itemsAfterReview: the items as registration will leave them', () => {
  it('a design finding its own reviewer found fixed asks nothing, also when another reviewer has a code finding', () => {
    const o = task({
      review_at: '2026-12-26T02:43:00.000Z', resumed: [{ round: 1, reason: 'fix', time: '2026-12-26T02:00:00.000Z' }], review_rounds: [{ sha: SHA, round: 2 }],
      review_items: [finding('security-design', { key: 'reviewer-security#1:M1', reviewer: 'reviewer-security' })],
    });
    const second = (type: string, M: number, items: Any[]) => report(type, { time: '2026-12-26T02:46:00.000Z', bound: { sha: SHA, round: 2 }, report: { counts: { H: 0, M, L: 0 }, items, note: null } });
    const code = { code: 'M1', severity: 'M', mark: 'fix-round', class: 'correctness', file: 'lib/a.js', line: 1, text: 'The value is wrong.' };
    const open = (security: number) => {
      const reports = [second('reviewer', 1, [code]), second('reviewer-security', security, [])];
      const items = itemsAfterReview(o, reports, []) as Any[];
      return { keys: items.filter((x) => x.status === 'open').map((x) => x.key), cap: capOf({ ...o, review_items: items }, { reports }) };
    };
    expect(open(0)).toEqual({ keys: ['reviewer#2:M1'], cap: null });
    expect(open(1)).toMatchObject({ keys: ['reviewer-security#1:M1', 'reviewer#2:M1'], cap: { questionId: 'T-1.fixcap1' } });
    expect((o.review_items as Any[])[0].status, 'the task itself is not changed').toBe('open');
  });
});

// Fix round 1 (reviewer-security#1:M1): the early question took over an owner-question block someone opened by hand, so
// answering or withdrawing it ended a hold that was about something else.
describe('an owner-question block opened by hand keeps its own hold', () => {
  const HAND = { code: 'owner-question', from: REVIEW_AT, note: 'wait for the pricing answer' };
  const openOf = (o: Any) => (o.blocks as Any[]).filter((b) => !b.to);
  const held = (more: Any = {}, blockMore: Any = {}) => {
    const o = task({ blocks: [{ ...HAND, ...blockMore }], ...more }) as Any;
    return { o, queue: queueOf(o, { question: { Q1: { type: 'question', text: 'Which price?' } } }) };
  };

  it.each([['the last report', [true]], ['resume', [false]], ['both', [true, false]]])('asked by %s: answered or withdrawn, the block stays open with its note', (_name, asks) => {
    for (const end of ['answer', 'withdraw']) {
      const { o, queue } = held();
      for (const early of asks as boolean[]) DC.askCapQuestion(queue, o, DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) }), { early });
      expect(o.waiting_on).toEqual(['T-1.fixcap0']);
      if (end === 'answer') expect(Q.resolve(queue, ['T-1.fixcap0'], { choice: '1', by: 'owner' }).error).toEqual([]);
      else expect(DC.withdrawRoundQuestions(queue, o)).toEqual(['T-1.fixcap0']);
      expect(openOf(o), end).toMatchObject([HAND]);
    }
  });

  it('a question the task already waited on still closes it, and not before that one is answered', () => {
    const { o, queue } = held({ waiting_on: ['Q1'] });
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
    Q.resolve(queue, ['T-1.fixcap0'], { choice: '1', by: 'owner' });
    expect(openOf(o)).toMatchObject([HAND]);
    Q.resolve(queue, ['Q1'], { answer: '10', by: 'owner' });
    expect(openOf(o)).toEqual([]);
  });

  // OWNER-ASK-FIX-1 (459): `ravenseat block` marks the hold, so no question the task waits on stands in for it.
  it.each([['last report', true], ['resume', false]])('a marked hold stays open when every question is answered, with the round question asked by the %s', (_name, early) => {
    const { o, queue } = held({ waiting_on: ['Q1'] }, { by_hand: true });
    expect(Q.closeAnsweredBlocks({ ...queue, resolved: ['Q1'] })).toEqual([]);
    DC.askCapQuestion(queue, o, DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) }), { early });
    Q.resolve(queue, ['T-1.fixcap0'], { choice: '1', by: 'owner' });
    Q.resolve(queue, ['Q1'], { answer: '10', by: 'owner' });
    expect(openOf(o)).toMatchObject([{ ...HAND, by_hand: true }]);
    expect(M.closeBlock(o)).toMatchObject({ code: 'owner-question' });
    expect(openOf(o)).toEqual([]);
  });

  it("another question's block keeps its note and its question, and is not marked early", () => {
    const { o, queue } = held({}, { registered: ['Q1'] });
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
    expect(o.blocks).toEqual([{ ...HAND, registered: ['Q1', 'T-1.fixcap0'] }]);
    DC.withdrawRoundQuestions(queue, o);
    expect(o.blocks).toEqual([{ ...HAND, registered: ['Q1'] }]);
  });

  it('a block whose other question is already answered closes when the fix round question is withdrawn', () => {
    const { o, queue } = held({}, { registered: ['Q1'] });
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
    Q.resolve(queue, ['Q1'], { answer: '10', by: 'owner' });
    expect(openOf(o)).toHaveLength(1);
    DC.withdrawRoundQuestions(queue, o);
    expect(openOf(o)).toEqual([]);
  });

  it('an older open round question is not what the block waits for; a round block from before `registered` still is its own', () => {
    for (const [note, registered] of [[HAND.note, []], ['fix-round plateau after round 1 (T-1.plateau1)', ['T-1.plateau1', 'T-1.fixcap0']]] as [string, string[]][]) {
      const { o, queue } = held({ waiting_on: ['T-1.plateau1'] }, { note });
      queue.question['T-1.plateau1'] = { type: 'question', text: 'T-1 (x): stuck?', source: 'fix-round plateau (T-1)' };
      DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
      expect(openOf(o), note).toMatchObject([{ note, registered }]);
    }
  });

  it('a hold put on by hand over the early block stays when the question is withdrawn', () => {
    const o = task() as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
    M.openBlock(o, 'owner-question', { note: HAND.note });
    DC.withdrawRoundQuestions(queue, o);
    expect(openOf(o)).toMatchObject([{ note: HAND.note, registered: [] }]);
  });
});

describe('chosenReviewersDone: the time log says when the reports may be read (reviewer#1:L4)', () => {
  const row = (type: string, more: Any = {}) => ({ event: 'done', track: 'T-1', agent_id: `a-${type}`, agent_type: `ravenseat:${type}`, time: '2026-12-26T01:46:00.000Z', tokens: { input: 1 }, ...more });
  const done = (rows: Any[], files: Any[] = []) => chosenReviewersDone(task(), rows, files);

  it('true only when each chosen reviewer has a real done row after the review began', () => {
    expect(done([row('reviewer'), row('reviewer-security')])).toBe(true);
    expect(done([row('reviewer')])).toBe(false);
    expect(done([row('reviewer'), row('reviewer-security', { event: 'start', tokens: undefined })])).toBe(false);
    expect(done([row('reviewer'), row('reviewer-security', { killed: true })])).toBe(false);
    expect(done([row('reviewer'), row('reviewer-security', { time: '2026-12-26T01:42:00.000Z' })])).toBe(false);
    expect(done([row('reviewer'), row('reviewer-security', { track: 'T-2' })])).toBe(false);
    expect(done([])).toBe(false);
  });

  it('a reviewer run by hand in another client has a file and no done row', () => {
    expect(done([row('reviewer')], [{ type: 'reviewer-security', time: '2026-12-26T01:46:00.000Z' }])).toBe(true);
  });
});

describe('the owner line check is as strict as before (FR-203)', () => {
  const call = { name: 'resolve', args: ['T-1.fixcap0', '--answer', 'Option B', '--by', 'owner'] };
  const at = Date.parse('2026-12-26T01:48:50.000Z');
  const later = () => ({ added_at: '2026-12-26T01:48:57.000Z' });
  const earlier = () => ({ added_at: '2026-12-26T01:46:40.000Z' });
  // What the orchestrator wrote on 26.12: the id in a line that ends in a colon, the question without it.
  const asked = 'Only T-1 is left, and it is waiting for your answer:\n\n**1. How should we close the gap?**\n- **B.** Fix the refusals.';

  it('an owner line older than the question that does not name it is refused', () => {
    expect(OC.lateQuestions(call, { text: 'The local board. Option b', at, asked }, later)).toEqual(['T-1.FIXCAP0']);
  });

  it('the same line answers a question that was registered before it', () => {
    expect(OC.lateQuestions(call, { text: 'The local board. Option b', at, asked }, earlier)).toEqual([]);
  });

  it('the task id counts only inside the question sentence', () => {
    expect(OC.lateQuestions(call, { text: 'Option b', at, asked: 'How should we close the gap in T-1?' }, later)).toEqual([]);
  });
});

describe('capQuestionFromStop: the reviewer stop starts the check', () => {
  const run = (type: string, o: Any | null = task(), trackId: string | null = 'T-1') => {
    const started: Any[] = [];
    const deps = { main: () => '/main', queue: () => ({ tasks: o ? [o] : [] }), startCheck: (x: Any) => started.push(x) };
    const r = capQuestionFromStop({ agent: { type }, cwd: '/wt' }, { trackId, deps });
    return { r, started };
  };

  it('a chosen reviewer of a task in review starts one child in the main checkout', () => {
    expect(run('ravenseat:reviewer-security')).toMatchObject({ r: { started: true }, started: [{ id: 'T-1', cwd: '/main' }] });
  });

  it.each([
    ['a track agent', 'ravenseat:track', task(), 'T-1'],
    ['a reviewer receive did not choose', 'ravenseat:reviewer-tests', task(), 'T-1'],
    ['a task that is not in review', 'ravenseat:reviewer', task({ status: 'done' }), 'T-1'],
    ['no task', 'ravenseat:reviewer', null, 'T-1'],
    ['no track id', 'ravenseat:reviewer', task(), null],
  ])('%s starts nothing', (_name, type, o, id) => {
    expect(run(type as string, o as Any | null, id as string | null)).toMatchObject({ r: { started: false }, started: [] });
  });

  it('the child is one detached, hidden start of the hook with the task id, and a failed start is a line in its log', () => {
    const runs = mkdtempSync(join(tmpdir(), 'cap-check-'));
    try {
      const seen: Any[] = [];
      const log = startCapCheck({ id: 'T-1', cwd: runs }, {
        runs,
        now: 7,
        spawnFn: (_node: string, args: string[], opts: Any) => {
          seen.push({ args: args.slice(1), detached: opts.detached, windowsHide: opts.windowsHide, cwd: opts.cwd });
          throw new Error('no such program');
        },
      });
      expect(seen).toEqual([{ args: ['--ask-cap', 'T-1'], detached: true, windowsHide: true, cwd: runs }]);
      expect(basename(log)).toBe('cap-check-T-1-7.log');
      expect(readFileSync(log, 'utf8')).toContain('cap check T-1: spawn error');
    } finally {
      rmSync(runs, { recursive: true, force: true });
    }
  });

  it('an error starts nothing and never throws', () => {
    const deps = { main: () => '/main', queue: () => { throw new Error('locked'); }, startCheck: () => undefined };
    expect(capQuestionFromStop({ agent: { type: 'reviewer' } }, { trackId: 'T-1', deps })).toMatchObject({ started: false, reason: 'error: locked' });
  });
});
