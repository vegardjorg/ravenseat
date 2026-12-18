// =============================================================
// autoParkGrant.test.ts: the owner's answer to a FILE GRANT card for a task the queue parked (AUTO-PARK-3,
// lib/autoUnblock.js grantAnswer, grantStartLines, continuePlan; lib/questionActions.js grantInfoLine), and the park
// rule that only a merge run keeps an idle task from the park (AUTO-PARK-2 review L2, planParks `merging`).
// Approve: the park stays until the next round (resume --reason context) lifts it, and the pulse lists a START GRANT
// line until the agent starts. Decline: the task stays parked with the reason, never continued by itself.
// Pure logic only: no git, no process start.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { pinHardLocks } from './hardLocks';

pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;
const AU = require('../../../../plugin/scripts/orchestrator/lib/autoUnblock') as any;
const QA = require('../../../../plugin/scripts/orchestrator/lib/questionActions') as any;

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const GRANT = {
  type: 'question',
  text: 'Add lib/x.ts to G?',
  context: 'G needs lib/x.ts to finish its fix.',
  recommendation: 'Add the files',
  choices: ['Add the files', 'Leave them out'],
  actions: { 'Add the files': { task: 'G', addFiles: ['lib/x.ts'] } },
  time: ago(20),
};

const parkedTask = (extra: Record<string, unknown> = {}) => ({
  id: 'G',
  title: 'Task G',
  domain: 'd-G',
  class: 'K',
  status: 'review',
  mission: 'Mission for G.',
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: ['g1'],
  owned_files: ['lib/shared.ts', 'lib/G.ts', 'lib/x.ts'],
  project: 'app',
  branch: 'queue/G',
  delivered: ago(60),
  attempts: [{ id: 'a1', state: 'ended', reserved: ago(90), started: ago(89), outcome: 'delivered' }],
  parked: { by: AU.AUTO_BY, at: ago(15), reason: 'waits on the owner', wait_on: ['g1'], wait_kind: 'owner' },
  ...extra,
});

// The queue right after resolve stored the answer (g1 resolved).
const answered = (tasks: any[]) => ({ tasks, resolved: ['g1'], projects: {}, limits: { maxConcurrent: 20, maxPerDomain: 5 }, question: { g1: GRANT } });
const byId = (q: any, id: string) => q.tasks.find((o: any) => o.id === id);
const iso = (ms: number) => new Date(ms).toISOString();

afterEach(() => {
  C.setClaimDiffReader(null);
  C.setMergedReader(null);
});

describe('AUTO-PARK-3: an approved file grant resumes the parked task with no hand step', () => {
  it('approve: the park stays for the next round, the pulse lists START GRANT, a resume lifts the park', () => {
    const q = answered([parkedTask()]);
    const at = iso(NOW - 60_000);
    const g = AU.grantAnswer(q, 'g1', { picked: 'Add the files', applied: true, now: at });
    expect(g).toEqual([{ id: 'G', sp: 'g1', approved: true, files: ['lib/x.ts'], choice: 'Add the files' }]);
    expect(byId(q, 'G').grant_resume).toEqual({ sp: 'g1', at, files: ['lib/x.ts'] });
    expect(AU.grantAnswerLine(g[0])).toMatch(/^GRANT APPROVED G: g1 adds lib\/x\.ts; its next round \(ravenseat resume G --reason context\) lifts the park/);

    // continuePlan (resolve and every pulse) never continues the approved grant by itself.
    const c = AU.continuePlan(q, { now: iso(NOW) });
    expect(c.continued).toEqual([]);
    expect(byId(q, 'G').parked.grant).toMatchObject({ sp: 'g1', answer: 'approved' });

    // No round yet: the START line names the resume.
    expect(AU.grantStartLines(q, { scratch: 'C:/s' })).toEqual([
      'START GRANT G: the owner approved file grant g1 (lib/x.ts); its next round is not prepared yet. Next: ravenseat resume G --reason context --scratchpad C:/s',
    ]);

    // The resume (cli/run.mjs) records the round and reserves its attempt: the park is lifted through it.
    const o = byId(q, 'G');
    o.resumed = [{ time: iso(NOW), round: 2, reason: 'context' }];
    o.attempts.push({ id: 'a2', state: 'reserved', reserved: iso(NOW), round: 2 });
    AU.continuePlan(q, { now: iso(NOW + 1000) });
    expect(o.parked).toBeUndefined();
    expect(AU.grantStartLines(q)).toEqual([
      "START GRANT G: the owner approved file grant g1 (lib/x.ts); round 2 is prepared (resume --reason context). Next: start its agent with that round's prompt.",
    ]);

    // Its agent starts: no START line any more.
    o.attempts[1] = { ...o.attempts[1], state: 'running', started: iso(NOW + 2000) };
    expect(AU.grantStartLines(q)).toEqual([]);
  });

  it('decline: the task stays parked with the reason, also after later pulses', () => {
    const q = answered([parkedTask()]);
    const g = AU.grantAnswer(q, 'g1', { picked: 'Leave them out', applied: false, now: iso(NOW - 60_000) });
    expect(g).toEqual([{ id: 'G', sp: 'g1', approved: false, files: [], choice: 'Leave them out' }]);
    AU.continuePlan(q, { now: iso(NOW) });
    AU.continuePlan(q, { now: iso(NOW + 60_000) });
    const o = byId(q, 'G');
    expect(o.parked).toMatchObject({ by: AU.AUTO_BY, grant: { sp: 'g1', answer: 'declined', choice: 'Leave them out' } });
    expect(o.parked.reason).toMatch(/the owner declined file grant g1 \(Leave them out\); it stays parked/);
    expect(o.grant_resume).toBeUndefined();
    expect(AU.grantStartLines(q)).toEqual([]);
    expect(AU.grantAnswerLine(g[0])).toMatch(/^GRANT DECLINED G: .*stays parked/);
  });

  it('changes nothing for a free answer, or a task not parked on the card', () => {
    const free = answered([parkedTask()]);
    expect(AU.grantAnswer(free, 'g1', { picked: null, applied: false })).toEqual([]);
    const other = answered([parkedTask({ parked: { by: AU.AUTO_BY, at: ago(15), reason: 'x', wait_on: ['h9'], wait_kind: 'owner' } })]);
    expect(AU.grantAnswer(other, 'g1', { picked: 'Leave them out' })).toEqual([]);
    const handPark = answered([parkedTask({ parked: { by: 'orchestrator', at: ago(15), reason: 'x', wait_on: ['g1'] } })]);
    expect(AU.grantAnswer(handPark, 'g1', { picked: 'Leave them out' })).toEqual([]);
  });

  // AUD-B3-5 (B11): a picked grant that granted no file (every file refused, --by not the owner) was skipped here, and
  // continuePlan then unparked the task with no file; a partial grant listed every file as granted.
  // Test change on record (general-RV3, AUD-B3-5 reviewer-tests L2): the old assertion "an approve not applied returns
  // []" was inverted on purpose. That [] was the bug: with no answer row the park was lifted by the next continuePlan.
  // The not-applied answer is now a row ({ approved: false, notApplied: true }) that keeps the park, pinned below.
  it('B11: an approve that granted no file keeps the task parked, also after later pulses', () => {
    const q = answered([parkedTask({ owned_files: ['lib/shared.ts', 'lib/G.ts'] })]);
    const g = AU.grantAnswer(q, 'g1', { picked: 'Add the files', applied: false, granted: [], now: iso(NOW - 60_000) });
    expect(g).toEqual([{ id: 'G', sp: 'g1', approved: false, files: [], choice: 'Add the files', notApplied: true }]);
    AU.continuePlan(q, { now: iso(NOW) });
    AU.continuePlan(q, { now: iso(NOW + 60_000) });
    const o = byId(q, 'G');
    expect(o.parked).toMatchObject({ by: AU.AUTO_BY, grant: { sp: 'g1', answer: 'not-applied' } });
    expect(o.parked.reason).toMatch(/no file was granted; it stays parked/);
    expect(o.grant_resume).toBeUndefined();
    expect(AU.grantAnswerLine(g[0])).toMatch(/^GRANT NOT APPLIED G: g1/);
  });

  it('B11: a partial grant lists only the granted files; a task that already owns them all is approved', () => {
    const card = { ...GRANT, actions: { 'Add the files': { task: 'G', addFiles: ['lib/x.ts', 'lib/y.ts'] } } };
    const q = { ...answered([parkedTask({ owned_files: ['lib/G.ts'] })]), question: { g1: card } };
    const g = AU.grantAnswer(q, 'g1', { picked: 'Add the files', applied: true, granted: ['lib/x.ts'], now: iso(NOW) });
    expect(g).toEqual([{ id: 'G', sp: 'g1', approved: true, files: ['lib/x.ts'], choice: 'Add the files' }]);
    expect(byId(q, 'G').grant_resume.files).toEqual(['lib/x.ts']);
    const owned = answered([parkedTask()]);
    const h = AU.grantAnswer(owned, 'g1', { picked: 'Add the files', applied: false, now: iso(NOW) });
    expect(h).toEqual([{ id: 'G', sp: 'g1', approved: true, files: ['lib/x.ts'], choice: 'Add the files' }]);
  });

  // Review M3: resolve (cli/owner.mjs) reads the action result and --by through these two, then calls grantAnswer.
  it('B11: resolve with a full refusal, a partial grant and --by Owner (grantResultOf, isOwnerAnswerBy, grantAnswer)', () => {
    const task = () => parkedTask({ owned_files: ['lib/G.ts'] });
    const card = { ...GRANT, actions: { 'Add the files': { task: 'G', addFiles: ['lib/x.ts', 'lib/y.ts'] } } };
    const run = (result: unknown) => {
      const q = { ...answered([task()]), question: { g1: card } };
      const { granted, applied } = AU.grantResultOf(result);
      return { q, g: AU.grantAnswer(q, 'g1', { picked: 'Add the files', applied, granted, now: iso(NOW) }) };
    };
    // Full refusal: nothing granted, the task stays parked through later pulses.
    const refused = run({ task: 'G', error: null, add: [], already: [], refused: [{ path: 'lib/x.ts', reason: 'protected' }, { path: 'lib/y.ts', reason: 'protected' }] });
    expect(refused.g[0]).toMatchObject({ approved: false, notApplied: true });
    AU.continuePlan(refused.q, { now: iso(NOW + 60_000) });
    expect(byId(refused.q, 'G').parked).toMatchObject({ grant: { answer: 'not-applied' } });
    // An error result grants nothing either.
    expect(AU.grantResultOf({ error: 'unknown task G', add: ['lib/x.ts'], already: [] })).toEqual({ granted: [], applied: false });
    expect(AU.grantResultOf(undefined)).toEqual({ granted: [], applied: false });
    // Partial grant: only the granted file is listed.
    const partial = run({ task: 'G', error: null, add: ['lib/x.ts'], already: [], refused: [{ path: 'lib/y.ts', reason: 'protected' }] });
    expect(partial.g[0]).toMatchObject({ approved: true, files: ['lib/x.ts'] });
    expect(byId(partial.q, 'G').grant_resume.files).toEqual(['lib/x.ts']);
    // --by Owner and the board in any case are the owner; anyone else is not.
    expect(['owner', 'Owner', ' OWNER ', 'theBoard', 'theboard'].map((b) => AU.isOwnerAnswerBy(b))).toEqual([true, true, true, true, true]);
    expect(['orchestrator', '', null, 'owner2'].map((b) => AU.isOwnerAnswerBy(b))).toEqual([false, false, false, false]);
  });

  // general-RV3 (AUD-B3-5 reviewer-tests L1): B13's goal, end to end in pure logic: an operational answer (ask-<n>,
  // Q-<id>-FILES) is logged at resolve, so the archive pass takes its resolution; an unlogged product answer stays.
  it('B13: the archive takes a resolved ask-3 and Q-T-1-FILES; an unlogged product answer stays in the queue', () => {
    const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
    const QAR = require('../../../../plugin/scripts/orchestrator/lib/queueArchive') as any;
    const old = iso(NOW - 30 * 86_400_000);
    const queue: any = { tasks: [], resolved: [], resolutions: {}, question: {} };
    for (const id of ['ask-3', 'Q-T-1-FILES', 'Q-9']) expect(L.resolve(queue, [id], { answer: 'yes', by: 'owner', now: old }).error).toEqual([]);
    expect(['ask-3', 'Q-T-1-FILES', 'Q-9'].map((id) => queue.resolutions[id].logged)).toEqual([true, true, false]);
    // Only resolutions here (no question text), so a candidate is a resolution that moves.
    expect(QAR.questionCandidates(queue, { days: 7, now: NOW }).sort()).toEqual(['Q-T-1-FILES', 'ask-3']);
    // The control: once the product answer is logged, it moves too.
    queue.resolutions['Q-9'].logged = true;
    expect(QAR.questionCandidates(queue, { days: 7, now: NOW }).sort()).toEqual(['Q-9', 'Q-T-1-FILES', 'ask-3']);
  });

  it('grantInfoLine names the files, why and the recommendation; null without a grant', () => {
    expect(QA.grantInfoLine(GRANT)).toBe(
      'File grant: lib/x.ts to G; why: G needs lib/x.ts to finish its fix.; recommended: Add the files (your answer applies it; approve resumes the parked task).',
    );
    expect(QA.grantInfoLine({ type: 'question', text: 'x', choices: ['a', 'b'] })).toBeNull();
  });
});

describe('AUTO-PARK-3 (AUTO-PARK-2 review L2): only a merge run keeps an idle task from the park', () => {
  const holder = () => ({
    ...parkedTask({ parked: undefined, waiting_on: [], merge_waiting_on: ['h1'] }),
    id: 'H',
    owned_files: ['lib/shared.ts'],
  });
  const waiter = { id: 'W', title: 'W', domain: 'd-W', class: 'K', status: 'waiting', mission: 'm', value: 5, content_min: 30, depends_on: [], waiting_on: [], owned_files: ['lib/shared.ts'], project: 'app' };
  const q = () => ({ tasks: [holder(), { ...waiter }], resolved: [], projects: {}, limits: { maxConcurrent: 20, maxPerDomain: 5 }, question: { h1: { type: 'question', text: 'x', time: ago(60) } } });
  const plan = (facts: Record<string, unknown>) => {
    C.setClaimDiffReader(() => null);
    C.setMergedReader(() => null);
    return AU.parkPlan(q(), { now: NOW, unmerged: () => [], ...facts }).map((p: any) => p.id);
  };

  it('a receive run (busy, not merging) no longer keeps it; a merge run does; without merging busy still does', () => {
    expect(plan({ busy: ['H'], merging: [] })).toEqual(['H']);
    expect(plan({ busy: ['H'], merging: ['H'] })).toEqual([]);
    expect(plan({ busy: ['H'] })).toEqual([]);
  });
});
